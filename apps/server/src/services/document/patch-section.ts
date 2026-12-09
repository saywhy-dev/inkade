import {
  buildCompactDiffPreview,
  extractPendingBlocks,
  InkadeError,
  patchMarkdownSection,
  replacePendingBlock,
  type DocumentId,
  type DocumentRecord,
  type PatchDocumentSectionInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { resolveUpdatedTrustTier } from "./trust-and-props.ts";
import type { DocumentServiceDeps } from "./types.ts";

function resolvePatchedSectionMarkdown(
  current: DocumentRecord,
  input: PatchDocumentSectionInput,
): { readonly nextMarkdown: string; readonly targetLabel: string } {
  const targetPendingId =
    typeof input.targetPendingId === "string" && input.targetPendingId.trim().length > 0
      ? input.targetPendingId.trim()
      : undefined;

  if (targetPendingId) {
    const replaced = replacePendingBlock(current.contentMarkdown, targetPendingId, input.markdown);
    if (!replaced.ok) {
      throw new InkadeError(
        "CONFLICT",
        `Pending block "${targetPendingId}" was not found in document "${current.id}" (it may have been removed or converted to prose by a human)`,
        {
          reason: replaced.reason,
          targetPendingId,
          remainingPendingIds: extractPendingBlocks(current.contentMarkdown).map((b) => b.id),
        },
      );
    }
    return { nextMarkdown: replaced.markdown, targetLabel: `pending:${targetPendingId}` };
  }

  if (input.headingPath) {
    const nextMarkdown = patchMarkdownSection(
      current.contentMarkdown,
      input.headingPath,
      input.mode ?? "replace",
      input.markdown,
      { createIfMissing: input.createIfMissing },
    );
    const targetLabel = Array.isArray(input.headingPath)
      ? input.headingPath.join(" > ")
      : input.headingPath;
    return { nextMarkdown, targetLabel };
  }

  throw new InkadeError(
    "VALIDATION_ERROR",
    "Either targetPendingId or headingPath must be provided",
  );
}

export async function patchDocumentSectionOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input: PatchDocumentSectionInput,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const current = await deps.repos.documentRepo.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  if (current.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" is in trash and must be restored before patching`,
    );
  }
  if (current.kind === "outline") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents do not support markdown section patching",
    );
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  try {
    assertScope(
      principal.scope,
      "write",
      { spaceId: current.spaceId, kind: current.kind, tags: current.tags },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${documentId}" not found`);
  }

  if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Version mismatch for document "${documentId}": expected ${input.expectedVersion}, actual ${current.version}`,
      { expectedVersion: input.expectedVersion, actualVersion: current.version },
    );
  }

  const { nextMarkdown, targetLabel } = resolvePatchedSectionMarkdown(current, input);

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const beforeRev = await deps.repos.revisionLinkRepo.getLatestRevision(documentId);
  const updated = await deps.repos.documentRepo.updateDocument(
    principal.workspaceId,
    documentId,
    {
      contentMarkdown: nextMarkdown,
      expectedVersion: input.expectedVersion ?? current.version,
      changeSummary: input.changeSummary ?? `Patched section (${targetLabel})`,
    },
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      trustTier: resolveUpdatedTrustTier(current, principal.actorType),
      batchId: batchCtx?.batchId,
      executionMode: batchCtx?.executionMode,
    },
  );

  if (updated.version !== current.version) {
    const afterRev = await deps.repos.revisionLinkRepo.getRevision(updated.id, updated.version);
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
        summary: input.changeSummary ?? `Patched section "${targetLabel}"`,
        fallbackAction: "document.patch_section",
        fallbackResource: `document:${updated.id}`,
      },
      ctx,
    );
  }

  publishDocumentEntityChanged(deps.sseHub, principal, updated, {
    entity: "document",
    action: "updated",
    entityId: updated.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, updated.id);
  await deps.wakeService?.claimUnownedForDocumentWrite(
    principal,
    updated.id,
    ctx?.bridgeContext,
  );

  return updated;
}
