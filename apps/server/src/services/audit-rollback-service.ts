import {
  buildCompactDiffPreview,
  computeLedgerCascade,
  InkadeError,
  isInkadeError,
  type AuditBatchId,
  type AuditLogId,
  type AuditLogRecord,
  type AuditRollbackResult,
  type BatchRollbackConflict,
  type BatchRollbackInput,
  type BatchRollbackItemResult,
  type BatchRollbackResult,
  type DiffPreview,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type PropertyFieldDefinition,
  type RevisionId,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type {
  AuditRepo,
  DocumentRepo,
  PropertySchemaRepo,
  RevisionLinkRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import { withSuppressedAudit, type ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import type { DocumentService, PurgedDocumentResources } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import {
  assertAdminPrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  loadAuthorizedDocument,
  type AuthorizedDocument,
} from "./scope-guard.ts";

export interface AuditRollbackServiceDeps {
  readonly tx: TransactionRunner;
  readonly auditRepo: AuditRepo;
  readonly documentRepo: DocumentRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly spaceRepo: SpaceRepo;
  readonly propertySchemaRepo: PropertySchemaRepo;
  readonly auditService: AuditService;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly sseHub?: SseHub | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
}

type PendingSseEvent = Parameters<SseHub["publish"]>[0];

export class AuditRollbackService {
  constructor(private readonly deps: AuditRollbackServiceDeps) {}

  private async listAllLaterAuditLogs(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    afterCreatedAt: string,
    excludeBatchId: AuditBatchId | null,
  ): Promise<readonly AuditLogRecord[] | null> {
    if (typeof this.deps.auditRepo.listLaterExternalAuditLogs !== "function") {
      return null;
    }
    const collected: AuditLogRecord[] = [];
    let cursor = afterCreatedAt;
    const pageLimit = 1000;
    for (let pageIndex = 0; pageIndex < 25; pageIndex += 1) {
      const page = await this.deps.auditRepo.listLaterExternalAuditLogs(
        workspaceId,
        documentId,
        cursor,
        excludeBatchId,
        pageLimit,
      );
      collected.push(...page);
      if (page.length < pageLimit) {
        break;
      }
      const lastCreatedAt = page[page.length - 1]?.createdAt;
      if (!lastCreatedAt || lastCreatedAt <= cursor) {
        break;
      }
      cursor = lastCreatedAt;
    }
    return collected;
  }

  async rollback(
    principal: Principal,
    auditLogId: AuditLogId,
    ctx?: ExecutionContext,
  ): Promise<AuditRollbackResult> {
    const record = await this.deps.auditRepo.getAuditLogById(principal.workspaceId, auditLogId);
    if (!record) {
      throw new InkadeError("NOT_FOUND", `Audit log "${auditLogId}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    let doc: AuthorizedDocument<"write"> | null = null;

    if (record.documentId) {
      try {
        const loaded = await loadAuthorizedDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          record.documentId,
          "write",
          { allowTrashed: true, allSpaces },
        );
        doc = loaded.doc;
        if (record.spaceId && record.spaceId !== doc.spaceId) {
          assertScope(
            principal.scope,
            "write",
            { spaceId: record.spaceId, resourceType: "space" },
            allSpaces,
          );
        }
      } catch (err) {
        if (isInkadeError(err) && err.code === "NOT_FOUND") {
          if (record.spaceId) {
            assertScope(
              principal.scope,
              "write",
              { spaceId: record.spaceId, resourceType: "space" },
              allSpaces,
            );
          } else {
            assertAdminPrincipal(principal, allSpaces);
          }
        } else {
          throw err;
        }
      }
    } else {
      assertAdminPrincipal(principal, allSpaces);
    }

    if (!record.reversible) {
      throw new InkadeError(
        "CONFLICT",
        record.irreversibleReason ?? `Audit log "${auditLogId}" is not reversible`,
      );
    }

    if (!record.beforeRevisionId || !record.documentId) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Audit log "${auditLogId}" has no beforeRevisionId to restore`,
      );
    }

    if (!doc) {
      throw new InkadeError("NOT_FOUND", `Document "${record.documentId}" not found`);
    }
    if (doc.trashedAt !== null) {
      throw new InkadeError(
        "CONFLICT",
        `Document "${doc.id}" is trashed; restore it from trash before rolling back revisions`,
      );
    }

    const targetRevision = await this.deps.revisionLinkRepo.getRevisionById(record.beforeRevisionId);
    if (!targetRevision || targetRevision.documentId !== doc.id) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${record.beforeRevisionId}" not found for document "${doc.id}"`,
      );
    }

    const laterLogs = await this.listAllLaterAuditLogs(
      principal.workspaceId,
      doc.id,
      record.createdAt,
      null,
    );
    const cascadeSource =
      laterLogs !== null
        ? [record, ...laterLogs.filter((e) => e.id !== record.id)]
        : await this.deps.auditRepo.listAuditLogs(principal.workspaceId, {
            documentId: doc.id,
            limit: 500,
          });
    const cascade = computeLedgerCascade(cascadeSource, record.id);
    if (!cascade.targetFound) {
      throw new InkadeError(
        "CONFLICT",
        `Audit log "${record.id}" could not be verified in document ledger; refusing rollback`,
      );
    }

    interface RollbackOutcome {
      readonly restoredDoc: DocumentRecord;
      readonly restoredNodes?: readonly OutlineNode[] | undefined;
      readonly beforeRevId: RevisionId | null;
      readonly afterRevId: RevisionId | null;
      readonly diffPreview: DiffPreview | null;
      readonly rollbackAuditLog: AuditRollbackResult["rollbackAuditLog"];
    }

    const suppressedCtx = withSuppressedAudit(ctx, { suppressSse: true });
    const outcome = await this.deps.tx.runInTx<RollbackOutcome>(async () => {
      if (doc.kind === "outline") {
        const res = await this.deps.outlineService.restoreRevisionSnapshot(
          principal,
          doc.id,
          targetRevision.id,
          `Rolled back "${record.action}" (${record.id}) to v${targetRevision.version}`,
          { suppressSse: true },
        );
        const rollbackAuditLog = await this.deps.auditService.recordCapturedEvent(
          principal,
          {
            action: "audit.rollback",
            resource: `audit:${record.id}`,
            spaceId: res.document.spaceId,
            documentId: res.document.id,
            summary: `Rolled back "${record.action}" to revision v${targetRevision.version}`,
            beforeRevisionId: res.beforeRevision?.id ?? null,
            afterRevisionId: res.afterRevision.id,
            diffPreview: buildCompactDiffPreview(
              res.beforeRevision?.contentMarkdown ?? "",
              res.afterRevision.contentMarkdown,
            ),
            reversible: Boolean(res.beforeRevision && res.afterRevision),
          },
          ctx,
        );
        await this.deps.auditRepo.markAuditLogsReversed(
          principal.workspaceId,
          [record.id],
          rollbackAuditLog.id,
        );
        if (record.afterRevisionId) {
          await this.deps.revisionLinkRepo.markRevisionsReversed(
            [record.afterRevisionId],
            rollbackAuditLog.id,
          );
        }
        return {
          restoredDoc: res.document,
          restoredNodes: res.nodes,
          beforeRevId: res.beforeRevision?.id ?? null,
          afterRevId: res.afterRevision.id,
          diffPreview: buildCompactDiffPreview(
            res.beforeRevision?.contentMarkdown ?? "",
            res.afterRevision.contentMarkdown,
          ),
          rollbackAuditLog,
        };
      }

      const preRevision = await this.deps.revisionLinkRepo.getLatestRevision(doc.id);
      const preMarkdown = doc.contentMarkdown;
      const updatedDoc = await this.deps.documentService.restoreRevision(
        principal,
        doc.id,
        targetRevision.version,
        suppressedCtx,
      );
      const postRevision = await this.deps.revisionLinkRepo.getRevision(
        doc.id,
        updatedDoc.version,
      );
      const diffPreview = buildCompactDiffPreview(preMarkdown, updatedDoc.contentMarkdown);
      const rollbackAuditLog = await this.deps.auditService.recordCapturedEvent(
        principal,
        {
          action: "audit.rollback",
          resource: `audit:${record.id}`,
          spaceId: updatedDoc.spaceId,
          documentId: updatedDoc.id,
          summary: `Rolled back "${record.action}" to revision v${targetRevision.version}`,
          beforeRevisionId: preRevision?.id ?? null,
          afterRevisionId: postRevision?.id ?? null,
          diffPreview,
          reversible: Boolean(preRevision && postRevision),
        },
        ctx,
      );
      await this.deps.auditRepo.markAuditLogsReversed(
        principal.workspaceId,
        [record.id],
        rollbackAuditLog.id,
      );
      if (record.afterRevisionId) {
        await this.deps.revisionLinkRepo.markRevisionsReversed(
          [record.afterRevisionId],
          rollbackAuditLog.id,
        );
      }
      return {
        restoredDoc: updatedDoc,
        beforeRevId: preRevision?.id ?? null,
        afterRevId: postRevision?.id ?? null,
        diffPreview,
        rollbackAuditLog,
      };
    });

    const finalDoc = outcome.restoredDoc;
    const rollbackAuditLog = outcome.rollbackAuditLog;

    this.deps.sseHub?.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: finalDoc.spaceId,
      documentId: finalDoc.id,
      documentKind: finalDoc.kind,
      tags: finalDoc.tags,
      actorType: principal.actorType,
      payload: { entity: "document", action: "updated", entityId: finalDoc.id },
    });
    if (outcome.restoredNodes) {
      this.deps.sseHub?.publish({
        type: "entity.changed",
        workspaceId: principal.workspaceId,
        spaceId: finalDoc.spaceId,
        documentId: finalDoc.id,
        documentKind: finalDoc.kind,
        tags: finalDoc.tags,
        actorType: principal.actorType,
        payload: {
          entity: "outline",
          action: "batch_mutated",
          entityId: finalDoc.id,
          relatedDocumentId: finalDoc.id,
        },
      });
    }
    this.deps.onDocumentChanged?.(principal.workspaceId, finalDoc.id);

    this.deps.sseHub?.publish({
      type: "audit.rolled_back",
      workspaceId: principal.workspaceId,
      spaceId: finalDoc.spaceId,
      documentId: finalDoc.id,
      documentKind: finalDoc.kind,
      tags: finalDoc.tags,
      actorType: principal.actorType,
      payload: {
        restoredRevisionId: targetRevision.id,
        rollbackAuditLog,
        affectedAuditIds: cascade.affectedAuditIds,
        document: finalDoc,
        ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
      },
    });

    return {
      restoredRevisionId: targetRevision.id,
      rollbackAuditLog,
      affectedAuditIds: cascade.affectedAuditIds,
      document: finalDoc,
      ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
    };
  }

  /**
   * Atomically rewinds every document touched in a Quiet Autonomy `batchId` back to its
   * pre-batch revision snapshot. When subsequent manual human edits exist and `force` is false,
   * returns ConflictRadar conflicts instead of silently overwriting human changes.
   */
  async rollbackBatch(
    principal: Principal,
    batchId: AuditBatchId,
    input: BatchRollbackInput = {},
    execCtx?: ExecutionContext,
  ): Promise<BatchRollbackResult> {
    const batchEntries = await this.deps.auditRepo.listAuditLogsByBatch(
      principal.workspaceId,
      batchId,
    );
    if (batchEntries.length === 0) {
      throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );

    const reversibleEntries = batchEntries.filter(
      (e) =>
        e.decision === "allowed" &&
        e.reversible &&
        e.documentId != null &&
        e.reversedByAuditId == null &&
        e.action !== "audit.rollback" &&
        e.action !== "audit.batch_rollback" &&
        (e.beforeRevisionId != null ||
          e.action === "import.document.create" ||
          e.action === "briefing.document.create"),
    );
    const reversibleSpaceEntries = batchEntries.filter(
      (e) =>
        e.decision === "allowed" &&
        e.reversible &&
        e.spaceId != null &&
        e.reversedByAuditId == null &&
        (e.action === "import.space.create" || e.action === "import.schema.update"),
    );
    const skippedAlreadyReversedCount = batchEntries.filter(
      (e) => e.reversedByAuditId != null,
    ).length;

    if (reversibleEntries.length === 0 && reversibleSpaceEntries.length === 0) {
      if (skippedAlreadyReversedCount > 0) {
        return {
          batchId,
          rolledBackCount: 0,
          skippedAlreadyReversedCount,
          conflicts: [],
          items: [],
        };
      }
      throw new InkadeError(
        "CONFLICT",
        `Audit batch "${batchId}" has no reversible document mutations`,
      );
    }

    const entriesByDoc = new Map<DocumentRecord["id"], typeof reversibleEntries>();
    for (const entry of reversibleEntries) {
      if (!entry.documentId) continue;
      const list = entriesByDoc.get(entry.documentId);
      if (list) list.push(entry);
      else entriesByDoc.set(entry.documentId, [entry]);
    }

    const docContexts: Array<{
      readonly doc: AuthorizedDocument<"write">;
      readonly earliestEntry: (typeof reversibleEntries)[number];
      readonly docBatchAuditIds: readonly AuditLogId[];
      readonly docBatchAfterRevIds: readonly RevisionId[];
      readonly isCreatedImport: boolean;
    }> = [];
    const conflicts: BatchRollbackConflict[] = [];

    for (const [docId, docBatchEntries] of entriesByDoc.entries()) {
      const earliestEntry = docBatchEntries[0]!;
      const isCreatedImport =
        (earliestEntry.action === "import.document.create" ||
          earliestEntry.action === "briefing.document.create") &&
        earliestEntry.beforeRevisionId == null;
      let doc: AuthorizedDocument<"write">;
      try {
        const loaded = await loadAuthorizedDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          docId,
          "write",
          { allowTrashed: true, allSpaces },
        );
        doc = loaded.doc;
      } catch (err) {
        if (isCreatedImport && isInkadeError(err) && err.code === "NOT_FOUND") {
          continue;
        }
        throw err;
      }
      if (isCreatedImport && principal.scope?.denyHardDelete) {
        throw new InkadeError("FORBIDDEN", "Token scope denies hard deleting imported documents");
      }
      if (!isCreatedImport && doc.trashedAt !== null) {
        throw new InkadeError(
          "CONFLICT",
          `Document "${doc.id}" is trashed; restore it before rolling back batch "${batchId}"`,
        );
      }

      if (!isCreatedImport) {
        const targetRev = await this.deps.revisionLinkRepo.getRevisionById(
          earliestEntry.beforeRevisionId!,
        );
        if (!targetRev || targetRev.documentId !== doc.id) {
          throw new InkadeError(
            "NOT_FOUND",
            `Revision "${earliestEntry.beforeRevisionId}" not found for document "${doc.id}"`,
          );
        }
      }

      const laterLogs = await this.listAllLaterAuditLogs(
        principal.workspaceId,
        doc.id,
        earliestEntry.createdAt,
        batchId,
      );
      const cascadeSource =
        laterLogs !== null
          ? [earliestEntry, ...laterLogs.filter((e) => e.id !== earliestEntry.id)]
          : await this.deps.auditRepo.listAuditLogs(principal.workspaceId, {
              documentId: doc.id,
              limit: 500,
            });
      const cascade = computeLedgerCascade(cascadeSource, earliestEntry.id);
      if (!cascade.targetFound) {
        throw new InkadeError(
          "CONFLICT",
          `Audit entry "${earliestEntry.id}" for batch "${batchId}" was not found in document ledger; refusing rollback`,
        );
      }
      const externalLater = cascade.affectedEntries.filter(
        (entry) => entry.batchId !== batchId && entry.reversedByAuditId == null,
      );

      if (!input.force && externalLater.length > 0) {
        conflicts.push({
          documentId: doc.id,
          documentTitle: doc.title,
          conflictReason: `${externalLater.length} subsequent edit(s) occurred on "${doc.title}" after batch ${batchId}`,
          conflictingAuditIds: externalLater.map((e) => e.id),
          latestHumanEditAt: externalLater[externalLater.length - 1]?.createdAt ?? null,
        });
      }

      docContexts.push({
        doc,
        earliestEntry,
        docBatchAuditIds: docBatchEntries.map((e) => e.id),
        docBatchAfterRevIds: docBatchEntries
          .map((e) => e.afterRevisionId)
          .filter((id): id is RevisionId => id != null),
        isCreatedImport,
      });
    }

    if (conflicts.length > 0 && !input.force) {
      return {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount,
        conflicts,
        items: [],
      };
    }

    const suppressedCtx = withSuppressedAudit(execCtx, { suppressSse: true });
    const {
      batchResult,
      purgedResources,
      pendingEvents,
      changedDocIds,
    } = await this.deps.tx.runInTx(async () => {
      const items: BatchRollbackItemResult[] = [];
      const deletedDocumentIds: DocumentId[] = [];
      const deletedSpaceIds: SpaceId[] = [];
      const restoredSchemaSpaceIds: SpaceId[] = [];
      const purgedResources: PurgedDocumentResources[] = [];
      const pendingEvents: PendingSseEvent[] = [];
      const changedDocIds: DocumentId[] = [];
      let lastRollbackAuditId: AuditLogId | null = null;

      for (const ctx of docContexts) {
        if (ctx.isCreatedImport) {
          const purged = await this.deps.documentService.purgeDocumentWithinTx(
            principal.workspaceId,
            ctx.doc.id,
          );
          purgedResources.push(purged);

          const rollbackAuditLog = await this.deps.auditService.recordCapturedEvent(
            principal,
            {
              action: "audit.batch_rollback",
              resource: `audit-batch:${batchId}`,
              spaceId: ctx.doc.spaceId,
              documentId: ctx.doc.id,
              summary: `Batch-undid imported document "${ctx.doc.title}" (removed)`,
              beforeRevisionId: null,
              afterRevisionId: null,
              reversible: false,
              irreversibleReason: "Imported document creation was undone cleanly",
              batchId: null,
              executionMode: "autonomous",
            },
            execCtx,
          );
          lastRollbackAuditId = rollbackAuditLog.id;

          await this.deps.auditRepo.markAuditLogsReversed(
            principal.workspaceId,
            ctx.docBatchAuditIds,
            rollbackAuditLog.id,
          );
          if (ctx.docBatchAfterRevIds.length > 0) {
            await this.deps.revisionLinkRepo.markRevisionsReversed(
              ctx.docBatchAfterRevIds,
              rollbackAuditLog.id,
            );
          }

          pendingEvents.push({
            type: "entity.changed",
            workspaceId: principal.workspaceId,
            spaceId: ctx.doc.spaceId,
            documentId: ctx.doc.id,
            documentKind: ctx.doc.kind,
            tags: ctx.doc.tags,
            actorType: principal.actorType,
            payload: { entity: "document", action: "deleted", entityId: ctx.doc.id },
          });
          deletedDocumentIds.push(ctx.doc.id);
          continue;
        }

        const targetRevId = ctx.earliestEntry.beforeRevisionId!;
        const targetRevision = await this.deps.revisionLinkRepo.getRevisionById(targetRevId);
        if (!targetRevision) continue;

        let outcome: {
          readonly restoredDoc: DocumentRecord;
          readonly restoredNodes: readonly OutlineNode[] | undefined;
          readonly beforeRevId: RevisionId | null;
          readonly afterRevId: RevisionId | null;
          readonly diffPreview: DiffPreview | null;
        };
        if (ctx.doc.kind === "outline") {
          const res = await this.deps.outlineService.restoreRevisionSnapshot(
            principal,
            ctx.doc.id,
            targetRevision.id,
            `Batch rollback (${batchId}) to v${targetRevision.version}`,
            { suppressSse: true },
          );
          let finalDoc = res.document;
          if (finalDoc.unreadAgentUpdate) {
            finalDoc = await this.deps.documentRepo.markDocumentAgentUpdateRead(
              principal.workspaceId,
              ctx.doc.id,
            );
          }
          outcome = {
            restoredDoc: finalDoc,
            restoredNodes: res.nodes,
            beforeRevId: res.beforeRevision?.id ?? null,
            afterRevId: res.afterRevision.id,
            diffPreview: buildCompactDiffPreview(
              res.beforeRevision?.contentMarkdown ?? "",
              res.afterRevision.contentMarkdown,
            ),
          };
        } else {
          const preRevision = await this.deps.revisionLinkRepo.getLatestRevision(ctx.doc.id);
          const preMarkdown = ctx.doc.contentMarkdown;
          let updatedDoc = await this.deps.documentService.restoreRevision(
            principal,
            ctx.doc.id,
            targetRevision.version,
            suppressedCtx,
          );
          if (updatedDoc.unreadAgentUpdate) {
            updatedDoc = await this.deps.documentRepo.markDocumentAgentUpdateRead(
              principal.workspaceId,
              ctx.doc.id,
            );
          }
          const postRevision = await this.deps.revisionLinkRepo.getRevision(
            ctx.doc.id,
            updatedDoc.version,
          );
          outcome = {
            restoredDoc: updatedDoc,
            restoredNodes: undefined,
            beforeRevId: preRevision?.id ?? null,
            afterRevId: postRevision?.id ?? null,
            diffPreview: buildCompactDiffPreview(preMarkdown, updatedDoc.contentMarkdown),
          };
        }

        const rollbackAuditLog = await this.deps.auditService.recordCapturedEvent(
          principal,
          {
            action: "audit.batch_rollback",
            resource: `audit-batch:${batchId}`,
            spaceId: outcome.restoredDoc.spaceId,
            documentId: outcome.restoredDoc.id,
            summary: `Batch-undid ${ctx.docBatchAuditIds.length} changes on "${outcome.restoredDoc.title}" to v${targetRevision.version}`,
            beforeRevisionId: outcome.beforeRevId,
            afterRevisionId: outcome.afterRevId,
            diffPreview: outcome.diffPreview,
            reversible: Boolean(outcome.beforeRevId && outcome.afterRevId),
            batchId: null,
            executionMode: "autonomous",
          },
          execCtx,
        );
        lastRollbackAuditId = rollbackAuditLog.id;

        await this.deps.auditRepo.markAuditLogsReversed(
          principal.workspaceId,
          ctx.docBatchAuditIds,
          rollbackAuditLog.id,
        );
        if (ctx.docBatchAfterRevIds.length > 0) {
          await this.deps.revisionLinkRepo.markRevisionsReversed(
            ctx.docBatchAfterRevIds,
            rollbackAuditLog.id,
          );
        }

        pendingEvents.push({
          type: "entity.changed",
          workspaceId: principal.workspaceId,
          spaceId: outcome.restoredDoc.spaceId,
          documentId: outcome.restoredDoc.id,
          documentKind: outcome.restoredDoc.kind,
          tags: outcome.restoredDoc.tags,
          actorType: principal.actorType,
          payload: { entity: "document", action: "updated", entityId: outcome.restoredDoc.id },
        });
        if (outcome.restoredNodes) {
          pendingEvents.push({
            type: "entity.changed",
            workspaceId: principal.workspaceId,
            spaceId: outcome.restoredDoc.spaceId,
            documentId: outcome.restoredDoc.id,
            documentKind: outcome.restoredDoc.kind,
            tags: outcome.restoredDoc.tags,
            actorType: principal.actorType,
            payload: {
              entity: "outline",
              action: "batch_mutated",
              entityId: outcome.restoredDoc.id,
              relatedDocumentId: outcome.restoredDoc.id,
            },
          });
        }
        changedDocIds.push(outcome.restoredDoc.id);

        pendingEvents.push({
          type: "audit.rolled_back",
          workspaceId: principal.workspaceId,
          spaceId: outcome.restoredDoc.spaceId,
          documentId: outcome.restoredDoc.id,
          documentKind: outcome.restoredDoc.kind,
          tags: outcome.restoredDoc.tags,
          actorType: principal.actorType,
          payload: {
            restoredRevisionId: targetRevision.id,
            rollbackAuditLog,
            affectedAuditIds: [],
            document: outcome.restoredDoc,
            ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
          },
        });

        items.push({
          auditLogId: ctx.earliestEntry.id,
          documentId: outcome.restoredDoc.id,
          restoredRevisionId: targetRevision.id,
          rollbackAuditLog,
          document: outcome.restoredDoc,
          ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
        });
      }

      // Restore schema updates from structured undoPayload before empty folder-space cleanup
      const schemaEntries = reversibleSpaceEntries.filter(
        (e) => e.action === "import.schema.update",
      );
      for (const entry of schemaEntries) {
        if (!entry.spaceId) continue;
        const priorFields: readonly PropertyFieldDefinition[] =
          entry.undoPayload?.kind === "space_schema_restore" &&
          entry.undoPayload.spaceId === entry.spaceId
            ? entry.undoPayload.priorFields
            : [];
        const restoredSchema = await this.deps.propertySchemaRepo.upsertSpacePropertySchema(
          principal.workspaceId,
          { spaceId: entry.spaceId, fields: priorFields },
        );
        const schemaRollbackLog = await this.deps.auditService.recordCapturedEvent(
          principal,
          {
            action: "audit.batch_rollback",
            resource: `audit-batch:${batchId}`,
            spaceId: entry.spaceId,
            summary: `Restored space property schema after rolling back batch ${batchId}`,
            reversible: false,
            batchId: null,
            executionMode: "autonomous",
          },
          execCtx,
        );
        lastRollbackAuditId = schemaRollbackLog.id;
        await this.deps.auditRepo.markAuditLogsReversed(
          principal.workspaceId,
          [entry.id],
          schemaRollbackLog.id,
        );
        pendingEvents.push({
          type: "entity.changed",
          workspaceId: principal.workspaceId,
          spaceId: entry.spaceId,
          actorType: principal.actorType,
          payload: { entity: "space_schema", action: "updated", entityId: restoredSchema.id },
        });
        restoredSchemaSpaceIds.push(entry.spaceId);
      }

      const createdSpaceEntries = reversibleSpaceEntries
        .filter((e) => e.action === "import.space.create")
        .reverse();
      for (const entry of createdSpaceEntries) {
        if (!entry.spaceId) continue;
        const spaceRecord = await this.deps.spaceRepo.getSpaceById(
          principal.workspaceId,
          entry.spaceId,
        );
        if (!spaceRecord) continue;
        const deleted = await this.deps.spaceRepo.deleteSpaceIfEmpty(
          principal.workspaceId,
          entry.spaceId,
        );
        if (!deleted) continue;
        const spaceRollbackLog = await this.deps.auditService.recordCapturedEvent(
          principal,
          {
            action: "audit.batch_rollback",
            resource: `audit-batch:${batchId}`,
            spaceId: entry.spaceId,
            summary: `Removed imported empty space "${spaceRecord.name}"`,
            reversible: false,
            batchId: null,
            executionMode: "autonomous",
          },
          execCtx,
        );
        lastRollbackAuditId = spaceRollbackLog.id;
        await this.deps.auditRepo.markAuditLogsReversed(
          principal.workspaceId,
          [entry.id],
          spaceRollbackLog.id,
        );
        pendingEvents.push({
          type: "entity.changed",
          workspaceId: principal.workspaceId,
          spaceId: spaceRecord.id,
          actorType: principal.actorType,
          payload: { entity: "space", action: "archived", entityId: spaceRecord.id },
        });
        deletedSpaceIds.push(spaceRecord.id);
      }

      if (lastRollbackAuditId) {
        await this.deps.auditRepo.markMutationBatchReversed(
          principal.workspaceId,
          batchId,
          lastRollbackAuditId,
          "rolled_back",
        );
      }

      const result: BatchRollbackResult = {
        batchId,
        rolledBackCount:
          items.length +
          deletedDocumentIds.length +
          deletedSpaceIds.length +
          restoredSchemaSpaceIds.length,
        skippedAlreadyReversedCount,
        conflicts: [],
        items,
        ...(deletedDocumentIds.length > 0 ? { deletedDocumentIds } : {}),
        ...(deletedSpaceIds.length > 0 ? { deletedSpaceIds } : {}),
        ...(restoredSchemaSpaceIds.length > 0 ? { restoredSchemaSpaceIds } : {}),
      };

      return {
        batchResult: result,
        purgedResources,
        pendingEvents,
        changedDocIds,
      };
    });

    await this.deps.documentService.cleanupPurgedResourcesAfterCommit(purgedResources);
    for (const evt of pendingEvents) {
      this.deps.sseHub?.publish(evt);
    }

    const primaryDoc = batchResult.items[0]?.document;
    this.deps.sseHub?.publish({
      type: "audit.batch_rolled_back",
      workspaceId: principal.workspaceId,
      spaceId: primaryDoc?.spaceId ?? null,
      documentId: primaryDoc?.id,
      documentKind: primaryDoc?.kind,
      tags: primaryDoc?.tags,
      actorType: principal.actorType,
      payload: batchResult,
    });
    for (const docId of changedDocIds) {
      this.deps.onDocumentChanged?.(principal.workspaceId, docId);
    }

    return batchResult;
  }
}
