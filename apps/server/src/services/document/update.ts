import {
  buildCompactDiffPreview,
  DOCUMENT_KINDS,
  InkadeError,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type RevisionId,
  type UpdateDocumentInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  assertPreparedDocumentUpdateBrand,
  type PreparedDocumentUpdate,
  type VerifiedParsedDocument,
} from "../../application/pre-write-guards.ts";
import type { Principal } from "../../types.ts";
import {
  getAllWorkspaceSpaces,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
  type PreparedInlineBlobRefs,
} from "../inline-blob-refs.ts";
import { assertMergedOutlineDocumentLimits } from "../outline/types.ts";
import { syncRenamedDocumentBacklinks } from "./backlinks.ts";
import { publishDocumentChangeAfterCommit, type DocumentServiceDeps } from "./types.ts";
import { resolveEffectiveDocumentTags } from "./write-validation.ts";

export type { VerifiedParsedDocument };

function tagsMatch(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function assertPreparedUpdateMatchesInput(
  preparedUpdate: PreparedDocumentUpdate,
  documentId: DocumentId,
  input: UpdateDocumentInput,
): void {
  if (
    preparedUpdate.documentId !== documentId ||
    preparedUpdate.contentMarkdown !== input.contentMarkdown ||
    !tagsMatch(preparedUpdate.tags, input.tags)
  ) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "PreparedDocumentUpdate does not match document update input",
    );
  }
}

async function recordDocumentUpdateAudit(
  deps: Pick<DocumentServiceDeps, "kernel" | "auditService">,
  principal: Principal,
  current: DocumentRecord,
  updated: DocumentRecord,
  beforeRevId: RevisionId | null,
  changeSummary: string | null | undefined,
  ctx?: ExecutionContext,
): Promise<void> {
  if (updated.version !== current.version) {
    const afterRevId = await deps.kernel.proseTree.getRevisionId(updated.id, updated.version);
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: updated.spaceId,
        documentId: updated.id,
        beforeRevisionId: beforeRevId,
        afterRevisionId: afterRevId,
        diffPreview: buildCompactDiffPreview(current.contentMarkdown, updated.contentMarkdown),
        reversible: Boolean(beforeRevId && afterRevId),
        irreversibleReason:
          beforeRevId && afterRevId ? null : "Missing before/after revision snapshot",
        summary: changeSummary ?? `Updated "${resolveDocumentDisplayTitle(updated)}" (v${updated.version})`,
        fallbackAction: "document.update",
        fallbackResource: `document:${updated.id}`,
      },
      ctx,
    );
    return;
  }

  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: updated.spaceId,
      documentId: updated.id,
      beforeRevisionId: null,
      afterRevisionId: null,
      diffPreview: null,
      reversible: false,
      irreversibleReason: "Metadata update did not create a content revision",
      summary: `Updated metadata on "${resolveDocumentDisplayTitle(updated)}"`,
      fallbackAction: "document.update",
      fallbackResource: `document:${updated.id}`,
    },
    ctx,
  );
}

export async function updateDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input: UpdateDocumentInput,
  preparedUpdate: PreparedDocumentUpdate,
  ctx?: ExecutionContext,
  preparedInlineBlobs?: PreparedInlineBlobRefs,
): Promise<DocumentRecord> {
  assertPreparedDocumentUpdateBrand(preparedUpdate);
  assertPreparedUpdateMatchesInput(preparedUpdate, documentId, input);

  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  if (current.trashedAt !== null || current.version !== preparedUpdate.expectedVersion) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" changed before update could commit (expected v${preparedUpdate.expectedVersion}, actual v${current.version})`,
      { expectedVersion: preparedUpdate.expectedVersion, currentVersion: current.version },
    );
  }
  const targetSpaceId = preparedUpdate.targetSpaceId;
  if (targetSpaceId !== (input.spaceId ?? current.spaceId)) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "PreparedDocumentUpdate targetSpaceId does not match update input",
    );
  }
  const parsedNext = input.contentMarkdown !== undefined ? preparedUpdate.parsedDocument : undefined;
  if (input.contentMarkdown !== undefined && parsedNext === undefined) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "PreparedDocumentUpdate is missing parsedDocument for contentMarkdown update",
    );
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const shouldValidateTags = input.tags !== undefined || input.contentMarkdown !== undefined;
  const effectiveTags = shouldValidateTags
    ? resolveEffectiveDocumentTags(
        input.tags ?? current.tags,
        input.contentMarkdown ?? current.contentMarkdown,
        parsedNext?.inlineTags,
      )
    : undefined;
  assertDocumentFinalStateLimits({
    title: input.title,
    contentMarkdown: input.contentMarkdown,
    tags: effectiveTags,
    triageNoteMarkdown: input.triage?.noteMarkdown,
  });
  if (shouldValidateTags && current.kind === DOCUMENT_KINDS.byKey.Outline) {
    const existingNodes = await deps.kernel.proseTree.listOutlineNodes(current.id);
    assertMergedOutlineDocumentLimits(
      { kind: DOCUMENT_KINDS.byKey.Outline, tags: effectiveTags ?? current.tags },
      existingNodes
        .filter((node) => node.deletedAt === null)
        .map((node) => ({
          contentMarkdown: node.contentMarkdown,
          noteMarkdown: node.noteMarkdown,
        })),
    );
  }

  const prepared =
    preparedInlineBlobs ??
    (await prepareInlineBlobRefs(
      deps.kernel,
      principal,
      [input.contentMarkdown ?? current.contentMarkdown],
      allSpaces,
      [],
      [current.contentMarkdown],
    ));
  const updatePayload: UpdateDocumentInput = {
    ...input,
    ...(preparedUpdate.properties !== undefined ? { properties: preparedUpdate.properties } : {}),
    ...(preparedUpdate.sourceMeta !== undefined ? { sourceMeta: preparedUpdate.sourceMeta } : {}),
  };

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const { beforeRevId, updated, updatedBacklinkSources } = await deps.kernel.tx.runInTx(async () => {
    const preRevId = await deps.kernel.proseTree.getLatestRevisionId(documentId);
    const nextDoc = await deps.kernel.proseTree.updateDocument(
      principal.workspaceId,
      documentId,
      updatePayload,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        trustTier: preparedUpdate.trustTier,
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
        ...(parsedNext !== undefined ? { parsedDocument: parsedNext } : {}),
      },
    );
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.Document,
      objectId: documentId,
      prepared,
      spaceId: targetSpaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    const touchedSources =
      input.syncBacklinks && input.title && input.title !== current.title
        ? await syncRenamedDocumentBacklinks(
            deps,
            principal,
            documentId,
            current,
            input.title,
            allSpaces,
          )
        : [];
    return { beforeRevId: preRevId, updated: nextDoc, updatedBacklinkSources: touchedSources };
  });

  for (const afterSrc of updatedBacklinkSources) {
    publishDocumentChangeAfterCommit(
      deps,
      principal,
      afterSrc,
      { entity: "document", action: "updated", entityId: afterSrc.id },
      ctx,
    );
  }

  await recordDocumentUpdateAudit(
    deps,
    principal,
    current,
    updated,
    beforeRevId,
    input.changeSummary,
    ctx,
  );

  publishDocumentChangeAfterCommit(
    deps,
    principal,
    updated,
    { entity: "document", action: "updated", entityId: updated.id },
    ctx,
  );
  await deps.wakeService?.claimUnownedForDocumentWrite(principal, updated.id, ctx);

  return updated;
}
