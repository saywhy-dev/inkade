import {
  buildCompactDiffPreview,
  DOCUMENT_KINDS,
  InkadeError,
  parseDocumentOnceCached,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type ParsedMarkdownDocument,
  type RevisionId,
  type Space,
  type UpdateDocumentInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import { prepareInlineBlobRefs, reconcileInlineBlobRefsInTx } from "../inline-blob-refs.ts";
import { assertMergedOutlineDocumentLimits } from "../outline/types.ts";
import { syncRenamedDocumentBacklinks } from "./backlinks.ts";
import { resolveUpdatedTrustTier } from "./trust-and-props.ts";
import { publishDocumentChangeAfterCommit, type DocumentServiceDeps } from "./types.ts";
import {
  assertExplicitTagsAllowed,
  assertNewInlineTagsAllowed,
  normalizeControlledDocumentSourceMeta,
  resolveEffectiveDocumentTags,
  validateAndNormalizeDocumentProperties,
} from "./write-validation.ts";

function validateDocumentUpdateScopes(
  principal: Principal,
  current: DocumentRecord,
  input: UpdateDocumentInput,
  allSpaces: readonly Space[],
  parsedInlineTags?: readonly string[],
): void {
  if (current.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${current.id}" is in trash and must be restored before updating`,
    );
  }
  if (
    current.kind === DOCUMENT_KINDS.byKey.Outline &&
    input.contentMarkdown !== undefined &&
    input.contentMarkdown !== current.contentMarkdown
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents must be mutated via outline node operations",
    );
  }

  // A document hidden by scope must be indistinguishable from an absent one, and the error must
  // name the requested document id only.
  const documentNotFound = `Document "${current.id}" not found`;
  const targetSpaceId =
    input.spaceId && input.spaceId !== current.spaceId ? input.spaceId : undefined;
  const targetSpace =
    targetSpaceId !== undefined
      ? allSpaces.find((space) => space.id === targetSpaceId)
      : undefined;
  try {
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: current.spaceId,
        tags: current.tags,
        trustTier: current.trustTier,
      },
      allSpaces,
    );

    if (targetSpaceId !== undefined) {
      assertScope(
        principal.scope,
        "write",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: targetSpaceId,
          tags: input.tags ?? current.tags,
          trustTier: current.trustTier,
        },
        allSpaces,
      );
    }

    if (input.tags !== undefined) {
      assertExplicitTagsAllowed(
        principal,
        input.spaceId ?? current.spaceId,
        input.tags,
        allSpaces,
        { trustTier: current.trustTier },
      );
      assertScope(
        principal.scope,
        "write",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: input.spaceId ?? current.spaceId,
          tags: input.tags,
          trustTier: current.trustTier,
        },
        allSpaces,
      );
    }

    if (input.contentMarkdown !== undefined) {
      assertNewInlineTagsAllowed(
        principal,
        input.spaceId ?? current.spaceId,
        current.tags,
        input.contentMarkdown,
        allSpaces,
        { trustTier: current.trustTier, parsedInlineTags },
      );
    }
  } catch (err) {
    rethrowAsResourceNotFound(err, documentNotFound);
  }
  // Missing target space is a genuine "Space not found" (not the document-hidden mask, which
  // assertScope already raised inside the try above when the target is outside token scope).
  if (targetSpaceId !== undefined) {
    if (!targetSpace) {
      throw new InkadeError("NOT_FOUND", `Space "${targetSpaceId}" not found`);
    }
    if (targetSpace.archivedAt !== null) {
      throw new InkadeError("CONFLICT", `Target space "${targetSpaceId}" is archived`);
    }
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

export interface VerifiedParsedDocument {
  readonly markdown: string;
  readonly parsed: ParsedMarkdownDocument;
}

export async function updateDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input: UpdateDocumentInput,
  ctx?: ExecutionContext,
  preparedMarkdown?: VerifiedParsedDocument,
): Promise<DocumentRecord> {
  if (
    input.contentMarkdown !== undefined &&
    preparedMarkdown !== undefined &&
    preparedMarkdown.markdown !== input.contentMarkdown
  ) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "Prepared parsedDocument does not match input.contentMarkdown",
    );
  }
  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const parsedNext =
    input.contentMarkdown !== undefined
      ? (preparedMarkdown?.parsed ?? parseDocumentOnceCached(input.contentMarkdown))
      : undefined;
  validateDocumentUpdateScopes(principal, current, input, allSpaces, parsedNext?.inlineTags);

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

  const targetSpaceId = input.spaceId ?? current.spaceId;
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    [input.contentMarkdown ?? current.contentMarkdown],
    allSpaces,
    [],
    [current.contentMarkdown],
  );
  const normalizedProperties = await validateAndNormalizeDocumentProperties(
    deps.kernel.object,
    principal.workspaceId,
    targetSpaceId,
    input.properties,
  );
  const normalizedSourceMeta = normalizeControlledDocumentSourceMeta(input.sourceMeta);
  const updatePayload: UpdateDocumentInput = {
    ...input,
    ...(normalizedProperties !== undefined ? { properties: normalizedProperties } : {}),
    ...(normalizedSourceMeta !== undefined ? { sourceMeta: normalizedSourceMeta } : {}),
  };
  const nextTrustTier = resolveUpdatedTrustTier(current, principal.actorType, {
    sourceUrl: input.sourceUrl,
    sourceMeta: normalizedSourceMeta,
    properties: normalizedProperties,
    isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal),
  });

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
        trustTier: nextTrustTier,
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
