import {
  asDocumentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  ignoreExpectedError,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type AuditBatchId,
  type DocumentId,
  type LinkId,
  type OpenEntityType,
  type ProjectId,
  type PropertyFieldDefinition,
  type PropertySchemaScopeType,
  type SpaceId,
  type TaskId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { PostCommitFlushDeps, PostCommitQueue } from "../../../application/post-commit.ts";
import type { Principal } from "../../../types.ts";
import type { AttachmentService } from "../../attachment-service.ts";
import { resolvePrincipalActorKey } from "../../scope-guard.ts";

export interface ImportSchemaRollbackEntry {
  readonly entityType: OpenEntityType;
  readonly scopeType: PropertySchemaScopeType;
  readonly scopeId: SpaceId | null;
  readonly priorFields: readonly PropertyFieldDefinition[];
}

/**
 * In-memory ledger capturing exact resource IDs created across import Stages 1–8 so a mid-stage
 * runtime failure can compensate in strict reverse dependency order (even for commands whose audit
 * rows do not encode the created entity ID in `resource`).
 */
export interface ImportRollbackLedger {
  readonly createdLinkIds: LinkId[];
  readonly createdTaskIds: TaskId[];
  readonly createdProjectIds: ProjectId[];
  readonly createdObjectIds: string[];
  readonly createdObjectTypeIds: OpenEntityType[];
  readonly updatedSchemas: ImportSchemaRollbackEntry[];
}

export function createImportRollbackLedger(): ImportRollbackLedger {
  return {
    createdLinkIds: [],
    createdTaskIds: [],
    createdProjectIds: [],
    createdObjectIds: [],
    createdObjectTypeIds: [],
    updatedSchemas: [],
  };
}

function isPropertyFieldArray(value: unknown): value is readonly PropertyFieldDefinition[] {
  return Array.isArray(value);
}

function extractSchemaUndoFromAudit(undoPayload: unknown): ImportSchemaRollbackEntry | null {
  if (!undoPayload || typeof undoPayload !== "object") return null;
  const payload = undoPayload as Record<string, unknown>;
  if (payload["kind"] !== "entity_property_schema_restore") return null;
  const entityType = payload["entityType"];
  const scopeType = payload["scopeType"];
  const priorFields = payload["priorFields"];
  if (typeof entityType !== "string" || typeof scopeType !== "string") return null;
  if (!isPropertyFieldArray(priorFields)) return null;
  const rawScopeId = payload["scopeId"];
  const scopeId =
    scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && typeof rawScopeId === "string"
      ? asSpaceId(rawScopeId)
      : null;
  return {
    entityType: entityType as OpenEntityType,
    scopeType: scopeType as PropertySchemaScopeType,
    scopeId,
    priorFields,
  };
}

async function runBestEffortCleanup(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
}

/**
 * Reverses an aborted import batch in strict dependency order:
 * links -> tasks -> projects -> standalone objects -> object types -> property schemas ->
 * created documents -> created empty spaces.
 *
 * Blob deletion safety: if ANY existing document was overwritten (`import.document.update`) during
 * the aborted batch, newly uploaded storage keys are deliberately kept so surviving overwritten
 * documents never dangle with 404 attachment links.
 */
export async function rollbackImportBatch(input: {
  readonly kernel: InkadeDbKernel;
  readonly attachmentService: AttachmentService;
  readonly principal: Principal;
  readonly batchId: AuditBatchId;
  readonly ledger: ImportRollbackLedger;
  readonly writtenStorageKeys: readonly string[];
  readonly committedDocumentCount: number;
  readonly postCommit: PostCommitQueue;
  readonly flushDeps: PostCommitFlushDeps;
}): Promise<void> {
  const {
    kernel,
    attachmentService,
    principal,
    batchId,
    ledger,
    writtenStorageKeys,
    committedDocumentCount,
    postCommit,
    flushDeps,
  } = input;
  const workspaceId = principal.workspaceId;

  const batchLogs = await kernel.syncAudit
    .listAuditLogsByBatch(workspaceId, batchId)
    .catch((logErr: unknown) => {
      ignoreExpectedError(logErr, "cleanup_best_effort");
      return [];
    });

  const createdDocIds: DocumentId[] = [
    ...new Set(
      batchLogs
        .filter(
          (log) =>
            log.action === "import.document.create" &&
            typeof log.resource === "string" &&
            log.resource.startsWith("document:"),
        )
        .map((log) => asDocumentId(log.resource.slice("document:".length))),
    ),
  ];
  const hasDocumentUpdates = batchLogs.some((log) => log.action === "import.document.update");
  const createdSpaceIds: SpaceId[] = [
    ...new Set(
      batchLogs
        .filter(
          (log) =>
            log.action === "import.space.create" &&
            typeof log.resource === "string" &&
            log.resource.startsWith("space:"),
        )
        .map((log) => asSpaceId(log.resource.slice("space:".length))),
    ),
  ];

  // Reverse dependency order: child links & work rows first.
  for (const linkId of [...new Set(ledger.createdLinkIds)].reverse()) {
    await runBestEffortCleanup(() => kernel.object.deleteLink(workspaceId, linkId));
  }
  for (const taskId of [...new Set(ledger.createdTaskIds)].reverse()) {
    await runBestEffortCleanup(() => kernel.work.hardDeleteTaskTree(workspaceId, taskId));
  }
  for (const projectId of [...new Set(ledger.createdProjectIds)].reverse()) {
    await runBestEffortCleanup(() => kernel.work.deleteProject(workspaceId, projectId));
  }
  for (const objectId of [...new Set(ledger.createdObjectIds)].reverse()) {
    await runBestEffortCleanup(() => kernel.object.hardDeleteObject(workspaceId, objectId));
  }
  for (const typeId of [...new Set(ledger.createdObjectTypeIds)].reverse()) {
    await runBestEffortCleanup(() => kernel.object.softDeleteObjectType(workspaceId, typeId));
  }

  // Restore property schemas touched by standalone object types and document schema plans.
  const schemaRestores: ImportSchemaRollbackEntry[] = [...ledger.updatedSchemas];
  for (const log of batchLogs) {
    if (log.action !== "import.schema.update") continue;
    const extracted = extractSchemaUndoFromAudit(log.undoPayload);
    if (extracted) schemaRestores.push(extracted);
  }
  for (const entry of schemaRestores.reverse()) {
    await runBestEffortCleanup(() =>
      kernel.object.upsertPropertySchema(workspaceId, {
        entityType: entry.entityType ?? CORE_ENTITY_TYPES.byKey.Document,
        scopeType: entry.scopeType,
        ...(entry.scopeId ? { scopeId: entry.scopeId, spaceId: entry.scopeId } : {}),
        fields: [...entry.priorFields],
      }),
    );
  }

  let remainingDocs = 0;
  for (const docId of [...createdDocIds].reverse()) {
    try {
      await kernel.proseTree.hardDeleteDocument(workspaceId, docId);
    } catch (cleanupErr) {
      remainingDocs += 1;
      ignoreExpectedError(cleanupErr, "cleanup_best_effort");
    }
  }
  for (const spaceId of [...createdSpaceIds].reverse()) {
    await runBestEffortCleanup(() => kernel.workspaceAuth.deleteSpaceIfEmpty(workspaceId, spaceId));
  }

  await postCommit.flush(flushDeps);
  if (
    remainingDocs === 0 &&
    !hasDocumentUpdates &&
    (createdDocIds.length > 0 || committedDocumentCount === 0)
  ) {
    await attachmentService.deleteBlobsByStorageKeys([...writtenStorageKeys], {
      actorKey: resolvePrincipalActorKey(principal),
    });
  }
}
