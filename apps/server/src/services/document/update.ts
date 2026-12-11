import {
  buildCompactDiffPreview,
  InkadeError,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentRevision,
  type Space,
  type UpdateDocumentInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { syncRenamedDocumentBacklinks } from "./backlinks.ts";
import { normalizePropertiesInput, resolveUpdatedTrustTier } from "./trust-and-props.ts";
import type { DocumentServiceDeps } from "./types.ts";

function validateDocumentUpdateScopes(
  principal: Principal,
  current: DocumentRecord,
  input: UpdateDocumentInput,
  allSpaces: readonly Space[],
): void {
  if (current.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${current.id}" is in trash and must be restored before updating`,
    );
  }
  if (
    current.kind === "outline" &&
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
  try {
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: current.spaceId, tags: current.tags },
      allSpaces,
    );

    if (input.spaceId && input.spaceId !== current.spaceId) {
      assertScope(
        principal.scope,
        "write",
        { entityType: "document", spaceId: input.spaceId, tags: input.tags ?? current.tags },
        allSpaces,
      );
    }

    if (input.tags !== undefined) {
      assertScope(
        principal.scope,
        "write",
        {
          entityType: "document",
          spaceId: input.spaceId ?? current.spaceId,
          tags: input.tags,
        },
        allSpaces,
      );
    }
  } catch (err) {
    rethrowAsResourceNotFound(err, documentNotFound);
  }
}

async function recordDocumentUpdateAudit(
  deps: Pick<DocumentServiceDeps, "repos" | "auditService">,
  principal: Principal,
  current: DocumentRecord,
  updated: DocumentRecord,
  beforeRev: DocumentRevision | null,
  changeSummary: string | null | undefined,
  ctx?: ExecutionContext,
): Promise<void> {
  if (updated.version !== current.version) {
    const afterRev = await deps.repos.revisionRepo.getRevision(updated.id, updated.version);
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: updated.spaceId,
        documentId: updated.id,
        beforeRevisionId: beforeRev?.id ?? null,
        afterRevisionId: afterRev?.id ?? null,
        diffPreview: buildCompactDiffPreview(current.contentMarkdown, updated.contentMarkdown),
        reversible: Boolean(beforeRev && afterRev),
        irreversibleReason:
          beforeRev && afterRev ? null : "Missing before/after revision snapshot",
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
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const current = await deps.repos.documentRepo.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  validateDocumentUpdateScopes(principal, current, input, allSpaces);

  const targetSpaceId = input.spaceId ?? current.spaceId;
  const normalizedProperties = await normalizePropertiesInput(
    deps,
    principal.workspaceId,
    targetSpaceId,
    input.properties,
  );
  const updatePayload: UpdateDocumentInput =
    normalizedProperties !== undefined ? { ...input, properties: normalizedProperties } : input;
  const nextTrustTier = resolveUpdatedTrustTier(current, principal.actorType, {
    sourceUrl: input.sourceUrl,
    sourceMeta: input.sourceMeta,
    properties: normalizedProperties,
    isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal),
  });

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const { beforeRev, updated, updatedBacklinkSources } = await deps.repos.tx.runInTx(async () => {
    const preRev = await deps.repos.revisionRepo.getLatestRevision(documentId);
    const nextDoc = await deps.repos.documentRepo.updateDocument(
      principal.workspaceId,
      documentId,
      updatePayload,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        trustTier: nextTrustTier,
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );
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
    return { beforeRev: preRev, updated: nextDoc, updatedBacklinkSources: touchedSources };
  });

  for (const afterSrc of updatedBacklinkSources) {
    publishDocumentEntityChanged(deps.sseHub, principal, afterSrc, {
      entity: "document",
      action: "updated",
      entityId: afterSrc.id,
    });
    deps.onDocumentChanged?.(principal.workspaceId, afterSrc.id);
  }

  await recordDocumentUpdateAudit(
    deps,
    principal,
    current,
    updated,
    beforeRev,
    input.changeSummary,
    ctx,
  );

  publishDocumentEntityChanged(deps.sseHub, principal, updated, {
    entity: "document",
    action: "updated",
    entityId: updated.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, updated.id);
  await deps.wakeService?.claimUnownedForDocumentWrite(principal, updated.id, ctx?.bridgeContext);

  return updated;
}
