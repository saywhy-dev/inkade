import {
  buildCompactDiffPreview,
  DOCUMENT_KINDS,
  extractPendingBlocks,
  extractToc,
  extractTypedFenceBlocks,
  InkadeError,
  parseInkadeTaskPayload,
  parseInkadeViewBlock,
  patchMarkdownSection,
  replacePendingBlock,
  scanMarkdownCodeStructure,
  type DocumentId,
  type DocumentRecord,
  type ParsedMarkdownDocument,
  type PatchDocumentSectionInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import { resolveEffectiveDocumentTags } from "./write-validation.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import { applyInlineBlobRefs, prepareInlineBlobRefs } from "../inline-blob-refs.ts";
import { resolveUpdatedTrustTier } from "./trust-and-props.ts";
import { publishDocumentChangeAfterCommit, type DocumentServiceDeps } from "./types.ts";

function mergeFenceBlockIntervals(
  markdown: string,
): Array<{ readonly start: number; readonly end: number }> {
  const { protectedRanges } = scanMarkdownCodeStructure(markdown);
  const intervals: Array<{ start: number; end: number }> = [];
  for (const range of protectedRanges) {
    if (range.kind !== "fence") continue;
    const prev = intervals.at(-1);
    if (prev && range.start <= prev.end + 2) {
      prev.end = Math.max(prev.end, range.end);
    } else {
      intervals.push({ start: range.start, end: range.end });
    }
  }
  return intervals;
}

function findFenceContainingOffset(
  markdown: string,
  offset: number,
): boolean {
  const intervals = mergeFenceBlockIntervals(markdown);
  if (intervals.some((range) => range.start < offset && offset < range.end)) {
    return true;
  }
  const typedFences = [
    ...extractTypedFenceBlocks(markdown, "task", (ctx) => ctx),
    ...extractTypedFenceBlocks(markdown, "view", (ctx) => ctx),
  ];
  return typedFences.some((fence) => fence.startOffset < offset && offset < fence.endOffset);
}

function assertInkadeTypedFencesValid(patchMarkdown: string): void {
  const taskBlocks = extractTypedFenceBlocks(patchMarkdown, "task", ({ rawBody }) =>
    parseInkadeTaskPayload(rawBody),
  );
  if (taskBlocks.some((block) => !block.id.trim())) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Patch markdown contains an ```inkade-task fence block without a valid task id",
    );
  }
  const viewBlocks = extractTypedFenceBlocks(patchMarkdown, "view", ({ rawBody }) =>
    parseInkadeViewBlock(rawBody),
  );
  const invalidView = viewBlocks.find((parsed) => !parsed.ok);
  if (invalidView && !invalidView.ok) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Patch markdown contains an invalid \`\`\`inkade-view fence block: ${invalidView.error}`,
    );
  }
}

function assertFencedCodeBlocksIntact(
  currentMarkdown: string,
  patchMarkdown: string,
  nextMarkdown: string,
  headingPath?: string | readonly string[],
): void {
  if (scanMarkdownCodeStructure(patchMarkdown).openFenceAtEnd !== null) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Patch markdown contains an unclosed or unpaired fenced code block",
    );
  }
  assertInkadeTypedFencesValid(patchMarkdown);
  const before = scanMarkdownCodeStructure(currentMarkdown);
  const after = scanMarkdownCodeStructure(nextMarkdown);
  if (before.openFenceAtEnd === null && after.openFenceAtEnd !== null) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Section patch would break or truncate fenced code block pairing",
    );
  }
  if (headingPath) {
    const sections = extractToc(currentMarkdown);
    const rawSegments = typeof headingPath === "string" ? headingPath.split(">") : headingPath;
    const segments = rawSegments
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const matched = sections.find((section) => {
      if (section.path.length < segments.length) return false;
      const tail = section.path.slice(-segments.length);
      return tail.every((seg, i) => seg.toLowerCase() === segments[i]) ||
        (segments.length === 1 && section.slug.toLowerCase() === segments[0]);
    });
    if (
      matched &&
      (findFenceContainingOffset(currentMarkdown, matched.startOffset) ||
        findFenceContainingOffset(currentMarkdown, matched.endOffset))
    ) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Section boundary intersects a protected fenced code block",
      );
    }
  }
}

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
    const targetLabel =
      typeof input.headingPath === "string"
        ? input.headingPath
        : input.headingPath.join(" > ");
    return { nextMarkdown, targetLabel };
  }

  throw new InkadeError(
    "VALIDATION_ERROR",
    "Either targetPendingId or headingPath must be provided",
  );
}

export interface PreparedPatchSection {
  readonly baseVersion: number;
  readonly markdown: string;
  readonly parsed: ParsedMarkdownDocument;
}

/**
 * Lock-free preparation for `patch_document_section`: computes the patched Markdown and parses
 * large bodies via `ComputeJobRunner` outside SQLite's write lock.
 */
export async function preparePatchDocumentSectionOp(
  deps: Pick<DocumentServiceDeps, "kernel" | "computeJobRunner">,
  principal: Principal,
  documentId: DocumentId,
  input: PatchDocumentSectionInput,
): Promise<PreparedPatchSection | undefined> {
  if (!deps.computeJobRunner) return undefined;
  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (!current || current.trashedAt !== null || current.kind === DOCUMENT_KINDS.byKey.Outline) return undefined;
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  if (
    !hasScopeAccess(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: current.spaceId,
        tags: current.tags,
        trustTier: current.trustTier,
      },
      allSpaces,
    )
  ) {
    return undefined;
  }
  let nextMarkdown: string;
  try {
    nextMarkdown = resolvePatchedSectionMarkdown(current, input).nextMarkdown;
  } catch (err) {
    if (err instanceof InkadeError) return undefined;
    throw err;
  }
  const parsed = await deps.computeJobRunner.parseDocument(nextMarkdown, { priority: "interactive" });
  return { baseVersion: current.version, markdown: nextMarkdown, parsed };
}

export async function patchDocumentSectionOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input: PatchDocumentSectionInput,
  ctx?: ExecutionContext,
  preparedPatch?: PreparedPatchSection,
): Promise<DocumentRecord> {
  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  if (current.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" is in trash and must be restored before patching`,
    );
  }
  if (current.kind === DOCUMENT_KINDS.byKey.Outline) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents do not support markdown section patching",
    );
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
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
  const parsedNext =
    preparedPatch &&
    preparedPatch.baseVersion === current.version &&
    preparedPatch.markdown === nextMarkdown
      ? preparedPatch.parsed
      : undefined;
  assertDocumentFinalStateLimits({
    contentMarkdown: nextMarkdown,
    tags: resolveEffectiveDocumentTags(current.tags, nextMarkdown, parsedNext?.inlineTags),
  });
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    [nextMarkdown],
    allSpaces,
    [],
    [current.contentMarkdown],
  );
  assertFencedCodeBlocksIntact(
    current.contentMarkdown,
    input.markdown,
    nextMarkdown,
    input.headingPath,
  );

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const beforeRev = await deps.kernel.proseTree.getLatestRevision(documentId);
  const updated = await deps.kernel.proseTree.updateDocument(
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
      trustTier: resolveUpdatedTrustTier(current, principal.actorType, {
        isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal),
      }),
      batchId: batchCtx?.batchId,
      executionMode: batchCtx?.executionMode,
      ...(parsedNext !== undefined ? { parsedDocument: parsedNext } : {}),
    },
  );

  await applyInlineBlobRefs(deps.kernel, {
    workspaceId: principal.workspaceId,
    objectType: CORE_ENTITY_TYPES.byKey.Document,
    objectId: documentId,
    prepared,
    spaceId: updated.spaceId,
    callerActorKey: resolvePrincipalActorKey(principal),
  });

  if (updated.version !== current.version) {
    const afterRev = await deps.kernel.proseTree.getRevision(updated.id, updated.version);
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
