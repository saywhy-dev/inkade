import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  InkadeError,
  type AuditLogId,
  type AuditLogRecord,
  type BatchRollbackCompensationMode,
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
  hasScopeAccess,
  type AuthorizedDocument,
} from "../scope-guard.ts";
import {
  assertAuditEntryReadableForRollback,
  loadWriteAuthorizedDocument,
} from "./access.ts";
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
import {
  collectCascadeReversedIds,
  computeAndVerifyCascade,
} from "./ledger.ts";
import { purgeCreatedDocumentInTx, trashCreatedDocumentInTx } from "./purge.ts";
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
      readonly kind: "document_trash";
      readonly record: AuditLogRecord;
      readonly target: EntityRef;
      readonly doc: AuthorizedDocument<"write">;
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
  readonly trashedDocumentId?: DocumentRecord["id"] | undefined;
  readonly compensationMode?: BatchRollbackCompensationMode | undefined;
  readonly rollbackAuditLog: AuditLogRecord;
  readonly affectedAuditIds: readonly AuditLogId[];
  readonly document?: DocumentRecord | undefined;
  readonly nodes?: readonly OutlineNode[] | undefined;
  readonly purgedResources?: PurgedDocumentResources | undefined;
  readonly pendingEvents: readonly PendingSseEvent[];
  readonly changedDocId?: DocumentRecord["id"] | undefined;
}

async function resolveDocumentRollbackTarget(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  allSpaces: readonly Space[],
  force: boolean,
  purgeCreated: boolean,
): Promise<SingleRollbackTarget> {
  const docId = record.documentId ?? (record.entityId ? asDocumentId(record.entityId) : null);
  if (!docId) {
    throw new InkadeError("VALIDATION_ERROR", `Audit log "${record.id}" is missing target documentId`);
  }
  const isCreated = !record.beforeRevisionId && isCreatedEntityAction(record.action);
  if (isCreated) {
    const rawDoc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, docId);
    if (!rawDoc) {
      throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
    }
    const scopeTarget = {
      entityType: "document" as const,
      spaceId: rawDoc.spaceId,
      tags: rawDoc.tags,
      ...(rawDoc.trustTier !== undefined ? { trustTier: rawDoc.trustTier } : {}),
    };
    if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
      throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
    }
    if (record.spaceId && record.spaceId !== rawDoc.spaceId) {
      assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: record.spaceId }, allSpaces);
    }
    if (purgeCreated) {
      assertScope(principal.scope, "hard_delete", scopeTarget, allSpaces);
    }
  }
  const doc = await loadWriteAuthorizedDocument(deps.kernel, principal, docId, allSpaces);
  if (!isCreated && record.spaceId && record.spaceId !== doc.spaceId) {
    assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: record.spaceId }, allSpaces);
  }
  const target: EntityRef = { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id };
  if (isCreated) {
    const latestRev = await deps.kernel.proseTree.getLatestRevision(doc.id);
    const cascade = await computeAndVerifyCascade(deps.kernel.syncAudit, principal.workspaceId, target, record, force, {
      allowAuditedCascade: true,
      currentEntityVersion: doc.version,
      currentDocumentRevisionId: latestRev?.id ?? null,
    });
    return {
      kind: purgeCreated ? "document_purge" : "document_trash",
      record,
      target,
      doc,
      cascade,
    };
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
    deps.kernel.proseTree.getRevisionById(record.beforeRevisionId),
    deps.kernel.proseTree.getLatestRevision(doc.id),
  ]);
  if (!targetRevision || targetRevision.documentId !== doc.id) {
    throw new InkadeError("NOT_FOUND", `Revision "${record.beforeRevisionId}" not found for document "${doc.id}"`);
  }
  const cascade = await computeAndVerifyCascade(deps.kernel.syncAudit, principal.workspaceId, target, record, force, {
    allowAuditedCascade: true,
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
  purgeCreated = false,
): Promise<SingleRollbackTarget> {
  const record = await deps.kernel.syncAudit.getAuditLogById(principal.workspaceId, auditLogId);
  if (!record) {
    throw new InkadeError("NOT_FOUND", `Audit log "${auditLogId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  await assertAuditEntryReadableForRollback(deps.kernel.proseTree, principal, record, allSpaces);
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
  if (targetRef.entityType === CORE_ENTITY_TYPES.byKey.Document && !record.undoPayload) {
    return resolveDocumentRollbackTarget(deps, principal, record, allSpaces, force, purgeCreated);
  }
  if (targetRef.entityType === CORE_ENTITY_TYPES.byKey.Space) {
    authorizeSpaceRollbackEntries(principal, [record], allSpaces);
    const spaceId = resolveSpaceIdForAuditEntry(record);
    const space = spaceId ? await deps.kernel.workspaceAuth.getSpaceById(principal.workspaceId, spaceId) : null;
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${targetRef.entityId}" not found`);
    }
    const cascade = await computeAndVerifyCascade(deps.kernel.syncAudit, principal.workspaceId, targetRef, record, force);
    return { kind: "space_delete", record, target: targetRef, space, cascade };
  }

  const inspected = await inspectAndAuthorizeEntityUndo(deps, principal, record, allSpaces);
  const cascade = await computeAndVerifyCascade(deps.kernel.syncAudit, principal.workspaceId, inspected.target, record, force, {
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
  return deps.kernel.tx.runInTx(async () => {
    if (resolved.kind === "document_trash") {
      const { reversedAuditIds, reversedRevisionIds } = collectCascadeReversedIds(resolved.record, resolved.cascade);
      const trashed = await trashCreatedDocumentInTx(deps, principal, ctx, {
        action: "audit.rollback",
        resource: `audit:${resolved.record.id}`,
        summary: `Rolled back creation of "${resolved.doc.title}" (moved to trash)`,
        doc: resolved.doc,
        reversedAuditIds,
        reversedRevisionIds,
      });
      const rolledEvent = auditRolledBackEvent(
        { spaceId: trashed.trashedDoc.spaceId, target: resolved.target, tags: trashed.trashedDoc.tags },
        principal,
        {
          restoredRevisionId: null,
          restoredVersion: trashed.trashedDoc.version,
          rollbackAuditLog: trashed.rollbackAuditLog,
          affectedAuditIds: resolved.cascade.affectedAuditIds,
        },
      );
      return {
        target: resolved.target,
        restoredRevisionId: null,
        restoredVersion: trashed.trashedDoc.version,
        trashedDocumentId: trashed.trashedDoc.id,
        compensationMode: "move_to_trash",
        rollbackAuditLog: trashed.rollbackAuditLog,
        affectedAuditIds: resolved.cascade.affectedAuditIds,
        pendingEvents: [trashed.event, rolledEvent],
      };
    }

    if (resolved.kind === "document_purge") {
      const { reversedAuditIds, reversedRevisionIds } = collectCascadeReversedIds(resolved.record, resolved.cascade);
      const purged = await purgeCreatedDocumentInTx(deps, principal, ctx, {
        action: "audit.rollback",
        resource: `audit:${resolved.record.id}`,
        summary: `Rolled back creation of "${resolved.doc.title}"`,
        doc: resolved.doc,
        reversedAuditIds,
        reversedRevisionIds,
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
        compensationMode: "purge_created",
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
      const { reversedAuditIds, reversedRevisionIds } = collectCascadeReversedIds(resolved.record, resolved.cascade);
      const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, ctx, {
        event: {
          action: "audit.rollback",
          resource: `audit:${resolved.record.id}`,
          spaceId: outcome.restoredDoc.spaceId,
          documentId: outcome.restoredDoc.id,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          entityId: outcome.restoredDoc.id,
          entityVersionBefore: resolved.doc.version,
          entityVersionAfter: outcome.restoredDoc.version,
          summary: `Rolled back "${resolved.record.action}" to revision v${resolved.targetRevision.version}`,
          beforeRevisionId: outcome.beforeRevId,
          afterRevisionId: outcome.afterRevId,
          diffPreview: outcome.diffPreview,
          reversible: Boolean(outcome.beforeRevId && outcome.afterRevId),
        },
        reversedAuditIds,
        reversedRevisionIds,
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
      const refreshed = await deps.kernel.syncAudit.getAuditLogById(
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
