import {
  asDocumentId,
  InkadeError,
  type AuditLogId,
  type AuditLogRecord,
  type DocumentRecord,
  type EntityCascadePreview,
  type EntityRef,
  type OutlineNode,
  type RevisionId,
  type Space,
} from "@inkade/core";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { PurgedDocumentResources } from "../document-service.ts";
import {
  assertAdminPrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  type AuthorizedDocument,
} from "../scope-guard.ts";
import { loadWriteAuthorizedDocument } from "./access.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import {
  isCreatedEntityAction,
  isReversibleEntityRollbackEntry,
  resolveAuditEntryTarget,
  type AuditRollbackServiceDeps,
  type PendingSseEvent,
} from "./contracts.ts";
import {
  applyEntityUndoInTx,
  inspectAndAuthorizeEntityUndo,
  type InspectedEntityUndoTarget,
} from "./entity-restore.ts";
import {
  auditRolledBackEvent,
  documentChangedEvent,
  outlineBatchMutatedEvent,
} from "./events.ts";
import { computeTargetEntityCascade } from "./ledger.ts";
import { purgeCreatedDocumentInTx } from "./purge.ts";
import { restoreOneDocumentInTx } from "./restore.ts";
import {
  authorizeSpaceRollbackEntries,
  resolveSpaceIdForAuditEntry,
  rollbackCreatedSpacesInTx,
} from "./space-entries.ts";

export type SingleRollbackTarget =
  | {
      readonly kind: "document_restore";
      readonly record: AuditLogRecord;
      readonly target: EntityRef;
      readonly doc: AuthorizedDocument<"write">;
      readonly targetRevision: { readonly id: RevisionId; readonly version: number };
      readonly cascade: EntityCascadePreview;
    }
  | {
      readonly kind: "document_purge";
      readonly record: AuditLogRecord;
      readonly target: EntityRef;
      readonly doc: AuthorizedDocument<"write">;
      readonly cascade: EntityCascadePreview;
    }
  | {
      readonly kind: "entity_undo";
      readonly record: AuditLogRecord;
      readonly inspected: InspectedEntityUndoTarget;
      readonly cascade: EntityCascadePreview;
    }
  | {
      readonly kind: "space_delete";
      readonly record: AuditLogRecord;
      readonly target: EntityRef;
      readonly space: Space;
      readonly cascade: EntityCascadePreview;
    };

export interface SingleRollbackOutcome {
  readonly target: EntityRef;
  readonly restoredRevisionId?: RevisionId | null | undefined;
  readonly restoredVersion?: number | null | undefined;
  readonly rollbackAuditLog: AuditLogRecord;
  readonly affectedAuditIds: readonly AuditLogId[];
  readonly document?: DocumentRecord | undefined;
  readonly nodes?: readonly OutlineNode[] | undefined;
  readonly purgedResources?: PurgedDocumentResources | undefined;
  readonly pendingEvents: readonly PendingSseEvent[];
  readonly changedDocId?: DocumentRecord["id"] | undefined;
}

function assertNoVersionConflict(
  target: EntityRef,
  cascade: EntityCascadePreview,
  force: boolean,
): void {
  if (force || !cascade.versionConflict) return;
  throw new InkadeError(
    "VERSION_CONFLICT",
    `Entity ${target.entityType} "${target.entityId}" has newer changes or a version mismatch (${cascade.currentEntityVersion ?? "unknown"} vs expected ${cascade.expectedVersionAfter ?? "unknown"})`,
    {
      target,
      expectedVersionAfter: cascade.expectedVersionAfter,
      currentEntityVersion: cascade.currentEntityVersion,
      expectedRevisionAfter: cascade.expectedRevisionAfter,
      currentDocumentRevisionId: cascade.currentDocumentRevisionId,
      conflictingAuditIds: cascade.affectedAuditIds,
    },
  );
}

async function computeAndVerifyCascade(
  deps: AuditRollbackServiceDeps,
  workspaceId: Principal["workspaceId"],
  target: EntityRef,
  record: AuditLogRecord,
  force: boolean,
  options?: {
    readonly currentEntityVersion?: number | null | undefined;
    readonly currentDocumentRevisionId?: RevisionId | null | undefined;
  },
): Promise<EntityCascadePreview> {
  const cascade = await computeTargetEntityCascade(deps.auditRepo, workspaceId, target, record, {
    ...options,
    missingMessage: `Audit log "${record.id}" could not be verified in entity ledger; refusing rollback`,
  });
  assertNoVersionConflict(target, cascade, force);
  return cascade;
}

async function resolveDocumentRollbackTarget(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  allSpaces: readonly Space[],
  force: boolean,
): Promise<SingleRollbackTarget> {
  const docId = record.documentId ?? (record.entityId ? asDocumentId(record.entityId) : null);
  if (!docId) {
    throw new InkadeError("VALIDATION_ERROR", `Audit log "${record.id}" is missing target documentId`);
  }
  const doc = await loadWriteAuthorizedDocument(deps, principal, docId, allSpaces);
  if (record.spaceId && record.spaceId !== doc.spaceId) {
    assertScope(principal.scope, "write", { entityType: "space", spaceId: record.spaceId }, allSpaces);
  }
  const target: EntityRef = { entityType: "document", entityId: doc.id };
  const isCreated = !record.beforeRevisionId && isCreatedEntityAction(record.action);
  if (isCreated) {
    if (principal.scope.denyHardDelete) {
      throw new InkadeError("HARD_DELETE_BLOCKED", "hard_delete is blocked by token policy");
    }
    assertScope(
      principal.scope,
      "hard_delete",
      { entityType: "document", spaceId: doc.spaceId, tags: doc.tags },
      allSpaces,
    );
    const latestRev = await deps.revisionRepo.getLatestRevision(doc.id);
    const cascade = await computeAndVerifyCascade(deps, principal.workspaceId, target, record, force, {
      currentEntityVersion: doc.version,
      currentDocumentRevisionId: latestRev?.id ?? null,
    });
    return { kind: "document_purge", record, target, doc, cascade };
  }

  if (!record.beforeRevisionId) {
    throw new InkadeError("VALIDATION_ERROR", `Audit log "${record.id}" has no beforeRevisionId to restore`);
  }
  if (doc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${doc.id}" is trashed; restore it from trash before rolling back revisions`,
    );
  }
  const [targetRevision, latestRev] = await Promise.all([
    deps.revisionRepo.getRevisionById(record.beforeRevisionId),
    deps.revisionRepo.getLatestRevision(doc.id),
  ]);
  if (!targetRevision || targetRevision.documentId !== doc.id) {
    throw new InkadeError("NOT_FOUND", `Revision "${record.beforeRevisionId}" not found for document "${doc.id}"`);
  }
  const cascade = await computeAndVerifyCascade(deps, principal.workspaceId, target, record, force, {
    currentEntityVersion: doc.version,
    currentDocumentRevisionId: latestRev?.id ?? null,
  });
  return { kind: "document_restore", record, target, doc, targetRevision, cascade };
}

export async function resolveSingleRollbackTarget(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  auditLogId: AuditLogId,
  force = false,
): Promise<SingleRollbackTarget> {
  const record = await deps.auditRepo.getAuditLogById(principal.workspaceId, auditLogId);
  if (!record) {
    throw new InkadeError("NOT_FOUND", `Audit log "${auditLogId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  if (!record.reversible || record.reversedByAuditId != null) {
    if (record.reversedByAuditId != null) {
      throw new InkadeError("CONFLICT", `Audit log "${auditLogId}" was already reversed`);
    }
    throw new InkadeError(
      "CONFLICT",
      record.irreversibleReason ?? `Audit log "${auditLogId}" is not reversible`,
    );
  }
  if (!isReversibleEntityRollbackEntry(record)) {
    throw new InkadeError(
      "CONFLICT",
      record.irreversibleReason ?? `Audit log "${auditLogId}" action "${record.action}" is not an explicitly reversible mutation`,
    );
  }

  const targetRef = resolveAuditEntryTarget(record);
  if (!targetRef) {
    assertAdminPrincipal(principal, allSpaces);
    throw new InkadeError("VALIDATION_ERROR", `Audit log "${auditLogId}" has no rollback target`);
  }
  if (targetRef.entityType === "document" && !record.undoPayload) {
    return resolveDocumentRollbackTarget(deps, principal, record, allSpaces, force);
  }
  if (targetRef.entityType === "space") {
    authorizeSpaceRollbackEntries(principal, [record], allSpaces);
    const spaceId = resolveSpaceIdForAuditEntry(record);
    const space = spaceId ? await deps.spaceRepo.getSpaceById(principal.workspaceId, spaceId) : null;
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${targetRef.entityId}" not found`);
    }
    const cascade = await computeAndVerifyCascade(deps, principal.workspaceId, targetRef, record, force);
    return { kind: "space_delete", record, target: targetRef, space, cascade };
  }

  const inspected = await inspectAndAuthorizeEntityUndo(deps, principal, record, allSpaces);
  const cascade = await computeAndVerifyCascade(deps, principal.workspaceId, inspected.target, record, force, {
    currentEntityVersion: inspected.currentVersion,
  });
  return { kind: "entity_undo", record, inspected, cascade };
}

export async function runSingleRollbackTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  resolved: SingleRollbackTarget,
  ctx: ExecutionContext | undefined,
): Promise<SingleRollbackOutcome> {
  const suppressedCtx = withSuppressedAudit(ctx, { suppressSse: true });
  return deps.tx.runInTx(async () => {
    if (resolved.kind === "document_purge") {
      const purged = await purgeCreatedDocumentInTx(deps, principal, ctx, {
        action: "audit.rollback",
        resource: `audit:${resolved.record.id}`,
        summary: `Rolled back creation of "${resolved.doc.title}"`,
        doc: resolved.doc,
        reversedAuditIds: [resolved.record.id],
        reversedRevisionIds: resolved.record.afterRevisionId ? [resolved.record.afterRevisionId] : [],
      });
      const rolledEvent = auditRolledBackEvent(
        { spaceId: resolved.doc.spaceId, target: resolved.target, tags: resolved.doc.tags },
        principal,
        {
          restoredRevisionId: null,
          restoredVersion: null,
          rollbackAuditLog: purged.rollbackAuditLog,
          affectedAuditIds: resolved.cascade.affectedAuditIds,
        },
      );
      return {
        target: resolved.target,
        restoredRevisionId: null,
        restoredVersion: null,
        rollbackAuditLog: purged.rollbackAuditLog,
        affectedAuditIds: resolved.cascade.affectedAuditIds,
        purgedResources: purged.purged,
        pendingEvents: [purged.event, rolledEvent],
      };
    }

    if (resolved.kind === "document_restore") {
      const outcome = await restoreOneDocumentInTx(deps, principal, {
        doc: resolved.doc,
        targetRevision: resolved.targetRevision,
        changeSummary: `Rolled back "${resolved.record.action}" (${resolved.record.id}) to v${resolved.targetRevision.version}`,
        suppressedCtx,
        markAgentUpdateRead: false,
      });
      const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, ctx, {
        event: {
          action: "audit.rollback",
          resource: `audit:${resolved.record.id}`,
          spaceId: outcome.restoredDoc.spaceId,
          documentId: outcome.restoredDoc.id,
          entityType: "document",
          entityId: outcome.restoredDoc.id,
          entityVersionBefore: resolved.doc.version,
          entityVersionAfter: outcome.restoredDoc.version,
          summary: `Rolled back "${resolved.record.action}" to revision v${resolved.targetRevision.version}`,
          beforeRevisionId: outcome.beforeRevId,
          afterRevisionId: outcome.afterRevId,
          diffPreview: outcome.diffPreview,
          reversible: Boolean(outcome.beforeRevId && outcome.afterRevId),
        },
        reversedAuditIds: [resolved.record.id],
        reversedRevisionIds: resolved.record.afterRevisionId ? [resolved.record.afterRevisionId] : [],
      });
      const events: PendingSseEvent[] = [
        documentChangedEvent(outcome.restoredDoc, principal),
        ...(outcome.restoredNodes ? [outlineBatchMutatedEvent(outcome.restoredDoc, principal)] : []),
        auditRolledBackEvent(
          { spaceId: outcome.restoredDoc.spaceId, target: resolved.target, document: outcome.restoredDoc },
          principal,
          {
            restoredRevisionId: resolved.targetRevision.id,
            restoredVersion: outcome.restoredDoc.version,
            rollbackAuditLog,
            affectedAuditIds: resolved.cascade.affectedAuditIds,
            ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
          },
        ),
      ];
      return {
        target: resolved.target,
        restoredRevisionId: resolved.targetRevision.id,
        restoredVersion: outcome.restoredDoc.version,
        rollbackAuditLog,
        affectedAuditIds: resolved.cascade.affectedAuditIds,
        document: outcome.restoredDoc,
        ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
        pendingEvents: events,
        changedDocId: outcome.restoredDoc.id,
      };
    }

    if (resolved.kind === "space_delete") {
      const spaceOutcome = await rollbackCreatedSpacesInTx(deps, principal, ctx, {
        action: "audit.rollback",
        resource: `audit:${resolved.record.id}`,
        entries: [resolved.record],
      });
      const refreshed = await deps.auditRepo.getAuditLogById(
        principal.workspaceId,
        spaceOutcome.lastRollbackAuditId ?? resolved.record.id,
      );
      const rollbackAuditLog = refreshed ?? resolved.record;
      const rolledEvent = auditRolledBackEvent(
        { spaceId: resolved.space.id, target: resolved.target },
        principal,
        {
          restoredRevisionId: null,
          restoredVersion: null,
          rollbackAuditLog,
          affectedAuditIds: resolved.cascade.affectedAuditIds,
        },
      );
      return {
        target: resolved.target,
        rollbackAuditLog,
        affectedAuditIds: resolved.cascade.affectedAuditIds,
        pendingEvents: [...spaceOutcome.events, rolledEvent],
      };
    }

    const applied = await applyEntityUndoInTx(deps, principal, resolved.inspected);
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, ctx, {
      event: {
        action: "audit.rollback",
        resource: `audit:${resolved.record.id}`,
        spaceId: applied.spaceId,
        entityType: applied.target.entityType,
        entityId: applied.target.entityId,
        entityVersionBefore: resolved.inspected.currentVersion,
        entityVersionAfter: applied.restoredVersion,
        summary: applied.summary,
        reversible: false,
      },
      reversedAuditIds: [resolved.record.id],
      reversedRevisionIds: [],
    });
    const rolledEvent = auditRolledBackEvent(
      { spaceId: applied.spaceId, target: applied.target, tags: resolved.inspected.tags },
      principal,
      { restoredRevisionId: null, restoredVersion: applied.restoredVersion, rollbackAuditLog, affectedAuditIds: resolved.cascade.affectedAuditIds },
    );
    return {
      target: applied.target,
      restoredVersion: applied.restoredVersion,
      rollbackAuditLog,
      affectedAuditIds: resolved.cascade.affectedAuditIds,
      pendingEvents: [...applied.events, rolledEvent],
    };
  });
}
