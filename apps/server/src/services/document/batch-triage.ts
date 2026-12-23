import {
  batchTriageDocumentsInputSchema,
  InkadeError,
  isInkadeError,
  isSystemInternalDocument,
  matchesEntityTypePattern,
  resolveAllowedSpaceIds,
  TOKEN_PERMISSIONS,
  type BatchTriageDocumentsInput,
  type BatchTriageDocumentsResponse,
  type DocumentId,
  type DocumentRecord,
  type ParsedBatchTriageDocumentsInput,
  type Space,
  type SpaceId,
  type UpdateDocumentInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "../scope-guard.ts";
import { publishDocumentChangeAfterCommit, type DocumentServiceDeps } from "./types.ts";

export interface PreparedBatchTriageDocuments {
  readonly parsed: ParsedBatchTriageDocumentsInput;
  readonly documents: readonly DocumentRecord[];
  readonly allSpaces: readonly Space[];
}

function validateTargetSpaceForBatchTriage(
  principal: Principal,
  targetSpaceId: SpaceId,
  allSpaces: readonly Space[],
): void {
  const targetSpace = allSpaces.find((space) => space.id === targetSpaceId);
  // Space-level target checks only enforce existence + the spaceIds whitelist. Entity-type,
  // tag, and trust-tier scope stay on each document's `entityType: "document"` assertion so a
  // legitimate `allowedEntityTypes: ["document"]` token can move and archive documents.
  const allowedSpaceIds = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceVisible = allowedSpaceIds === "*" || allowedSpaceIds.has(targetSpaceId);
  if (!targetSpace || !spaceVisible) {
    throw new InkadeError("NOT_FOUND", `Space "${targetSpaceId}" not found`, {
      failedSpaceId: targetSpaceId,
    });
  }
  if (principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Write && principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot perform "write"`,
      { failedSpaceId: targetSpaceId },
    );
  }
  if (targetSpace.archivedAt !== null) {
    throw new InkadeError("CONFLICT", `Target space "${targetSpaceId}" is archived`, {
      failedSpaceId: targetSpaceId,
    });
  }
}

function validateDocumentForBatchTriage(
  principal: Principal,
  documentId: DocumentId,
  doc: DocumentRecord | null,
  targetSpaceId: SpaceId | undefined,
  allSpaces: readonly Space[],
): DocumentRecord {
  if (!doc || doc.trashedAt !== null || isSystemInternalDocument(doc)) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`, {
      failedDocumentId: documentId,
    });
  }

  const currentTarget = {
    entityType: "document" as const,
    spaceId: doc.spaceId,
    tags: doc.tags,
    ...(doc.trustTier !== undefined ? { trustTier: doc.trustTier } : {}),
  };
  if (!hasScopeAccess(principal.scope, "read", currentTarget, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`, {
      failedDocumentId: documentId,
    });
  }

  try {
    assertScope(principal.scope, "write", currentTarget, allSpaces);
    if (targetSpaceId !== undefined && targetSpaceId !== doc.spaceId) {
      assertScope(
        principal.scope,
        "write",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: targetSpaceId,
          tags: doc.tags,
          ...(doc.trustTier !== undefined ? { trustTier: doc.trustTier } : {}),
        },
        allSpaces,
      );
    }
  } catch (err) {
    if (isInkadeError(err) && err.details?.hiddenResource === true) {
      throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`, {
        failedDocumentId: documentId,
      });
    }
    if (isInkadeError(err)) {
      throw new InkadeError(err.code, err.message, {
        ...(err.details ?? {}),
        failedDocumentId: documentId,
        ...(targetSpaceId !== undefined ? { failedSpaceId: targetSpaceId } : {}),
      });
    }
    throw err;
  }

  return doc;
}

function hasBatchTriageChanges(
  current: DocumentRecord,
  parsed: ParsedBatchTriageDocumentsInput,
): boolean {
  if (parsed.spaceId !== undefined && parsed.spaceId !== current.spaceId) return true;
  const patch = parsed.triage;
  if (patch === undefined) return false;
  if (patch.archived !== undefined && patch.archived !== (current.triage?.archived ?? false)) {
    return true;
  }
  if (
    patch.snoozedUntil !== undefined &&
    patch.snoozedUntil !== (current.triage?.snoozedUntil ?? null)
  ) {
    return true;
  }
  if (
    patch.markedUnread !== undefined &&
    patch.markedUnread !== (current.triage?.markedUnread ?? false)
  ) {
    return true;
  }
  if (
    patch.noteMarkdown !== undefined &&
    patch.noteMarkdown !== (current.triage?.noteMarkdown ?? null)
  ) {
    return true;
  }
  return false;
}

/**
 * Lock-free phase 1 (`CommandPipeline.prepare`) for `POST /api/v1/documents/batch-triage`:
 * validates principal write scope, 6-mouth scope pushdown, target space writability, and every
 * requested document before acquiring the SQLite write lock.
 */
export async function prepareBatchTriageDocumentsOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  rawInput: BatchTriageDocumentsInput,
): Promise<PreparedBatchTriageDocuments> {
  assertNonEmptyWritePrincipal(principal, "batch triage documents");
  const parsed = batchTriageDocumentsInputSchema.parse(rawInput);
  const uniqueDocIds = [...new Set(parsed.documentIds)];
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  // Enforce token-level write permission and document entityType before resource lookup (403).
  if (principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Write && principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin) {
    throw new InkadeError("FORBIDDEN", "Token lacks write permission to batch triage documents");
  }
  if (
    principal.scope.allowedEntityTypes !== undefined &&
    !principal.scope.allowedEntityTypes.some((pattern) =>
      matchesEntityTypePattern("document", pattern),
    )
  ) {
    throw new InkadeError("FORBIDDEN", "Token entity type scope does not allow documents");
  }

  const pushdown = buildEntityScopePushdown(principal, allSpaces, "document");
  if (pushdown.isEmpty) {
    throw new InkadeError("NOT_FOUND", `Document "${uniqueDocIds[0]}" not found`, {
      failedDocumentId: uniqueDocIds[0],
    });
  }

  if (parsed.spaceId !== undefined) {
    validateTargetSpaceForBatchTriage(principal, parsed.spaceId, allSpaces);
  }

  const loadedDocs = await Promise.all(
    uniqueDocIds.map((docId) => deps.kernel.proseTree.getDocumentById(principal.workspaceId, docId)),
  );
  const documents: DocumentRecord[] = [];
  for (const [i, docId] of uniqueDocIds.entries()) {
    const validated = validateDocumentForBatchTriage(
      principal,
      docId,
      loadedDocs[i] ?? null,
      parsed.spaceId,
      allSpaces,
    );
    const expectedVersion = parsed.expectedVersions?.[docId];
    if (expectedVersion !== undefined && validated.version !== expectedVersion) {
      throw new InkadeError(
        "VERSION_CONFLICT",
        `Document "${docId}" version mismatch: expected ${expectedVersion}, got ${validated.version}`,
        { failedDocumentId: docId },
      );
    }
    documents.push(validated);
  }

  return {
    parsed: {
      ...parsed,
      documentIds: uniqueDocIds,
    },
    documents,
    allSpaces,
  };
}

/**
 * Transactional phase 2 (`CommandPipeline.commit`) for `POST /api/v1/documents/batch-triage`:
 * re-verifies every document and target space inside one short SQLite transaction so any failure
 * rolls back atomically, then enqueues SSE and index side effects onto `PostCommitQueue`.
 */
export async function commitBatchTriageDocumentsOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  prepared: PreparedBatchTriageDocuments,
  ctx?: ExecutionContext,
): Promise<BatchTriageDocumentsResponse> {
  const { parsed } = prepared;
  const updatePayload: UpdateDocumentInput = {
    ...(parsed.spaceId !== undefined ? { spaceId: parsed.spaceId } : {}),
    ...(parsed.triage !== undefined ? { triage: parsed.triage } : {}),
  };
  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);

  const updatedDocs = await deps.kernel.tx.runInTx(async () => {
    const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
    if (parsed.spaceId !== undefined) {
      validateTargetSpaceForBatchTriage(principal, parsed.spaceId, allSpaces);
    }

    const updatedList: DocumentRecord[] = [];
    for (const preparedDoc of prepared.documents) {
      const current = await deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        preparedDoc.id,
      );
      const validated = validateDocumentForBatchTriage(
        principal,
        preparedDoc.id,
        current,
        parsed.spaceId,
        allSpaces,
      );
      const expectedVersion = parsed.expectedVersions?.[preparedDoc.id];
      if (expectedVersion !== undefined && validated.version !== expectedVersion) {
        throw new InkadeError(
          "VERSION_CONFLICT",
          `Document "${preparedDoc.id}" version mismatch: expected ${expectedVersion}, got ${validated.version}`,
          { failedDocumentId: preparedDoc.id },
        );
      }
      // Idempotent no-op: an already-matching document skips the write so updatedAt/version do
      // not advance and no duplicate SSE/audit/wake noise is emitted.
      if (!hasBatchTriageChanges(validated, parsed)) continue;
      const updated = await deps.kernel.proseTree.updateDocument(
        principal.workspaceId,
        preparedDoc.id,
        expectedVersion !== undefined ? { ...updatePayload, expectedVersion } : updatePayload,
        {
          actorType: principal.actorType,
          actorId: principal.actorId,
          batchId: batchCtx?.batchId,
          executionMode: batchCtx?.executionMode,
        },
      );
      updatedList.push(updated);
    }
    return updatedList;
  });

  if (updatedDocs.length > 0) {
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: parsed.spaceId ?? updatedDocs[0]?.spaceId ?? null,
        documentId: updatedDocs.length === 1 ? (updatedDocs[0]?.id ?? null) : null,
        beforeRevisionId: null,
        afterRevisionId: null,
        diffPreview: null,
        reversible: false,
        irreversibleReason: "Batch triage metadata update did not create content revisions",
        summary: `Batch triaged ${updatedDocs.length} document(s)`,
        fallbackAction: "document.batch_triage",
        fallbackResource: "documents:batch-triage",
      },
      ctx,
    );
  }

  for (const updated of updatedDocs) {
    publishDocumentChangeAfterCommit(
      deps,
      principal,
      updated,
      { entity: "document", action: "updated", entityId: updated.id },
      ctx,
    );
    await deps.wakeService?.claimUnownedForDocumentWrite(principal, updated.id, ctx);
  }

  return {
    documents: updatedDocs,
    updatedCount: updatedDocs.length,
  };
}

export async function batchTriageDocumentsOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  rawInput: BatchTriageDocumentsInput,
  ctx?: ExecutionContext,
): Promise<BatchTriageDocumentsResponse> {
  const prepared = await prepareBatchTriageDocumentsOp(deps, principal, rawInput);
  return commitBatchTriageDocumentsOp(deps, principal, prepared, ctx);
}
