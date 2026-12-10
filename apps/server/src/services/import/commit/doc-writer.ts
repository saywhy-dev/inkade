import { basename, extname } from "node:path";
import {
  serializeMarkdownWithFrontmatter,
  stripControlPlaneProperties,
  asOutlineNodeId,
  type DocumentId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { buildImportedOutlineCreateOps } from "../../../lib/outline-markdown.ts";
import { deriveDocumentTrustTier } from "../../../lib/trust.ts";
import { createFingerprintMatcher, findExistingMatch } from "../matching.ts";
import type { ImportedDocument, ParsedImportDocCandidate } from "../types.ts";
import { rewriteDocxMediaReferences, rewriteRelativeAttachmentReferences } from "./attachments.ts";
import type { ImportCommitContext } from "./context.ts";
import { assertScope } from "../../scope-guard.ts";

const IMPORT_DOC_BATCH_SIZE = 50;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** Rebuilds outline nodes from imported Markdown while preserving hierarchy, check state, and task metadata. */
async function materializeImportedOutline(
  ctx: ImportCommitContext,
  documentId: DocumentId,
  markdown: string,
): Promise<void> {
  const actorType: "human" | "agent" = ctx.principal.actorType === "agent" ? "agent" : "human";
  const ops = buildImportedOutlineCreateOps(
    documentId,
    markdown,
    actorType,
    ctx.principal.actorId,
  );
  const realIdByTempId = new Map<string, string>();
  const resolveRef = (ref: unknown): string | null => {
    if (typeof ref !== "string") return null;
    return realIdByTempId.get(ref) ?? ref;
  };

  for (const op of ops) {
    if (op.op !== "create") continue;
    const parentNodeId = resolveRef(op.parentNodeId);
    const afterNodeId = resolveRef(op.afterNodeId);
    const node = await ctx.deps.outlineRepo.createOutlineNode(
      ctx.principal.workspaceId,
      {
        documentId,
        parentNodeId: parentNodeId ? asOutlineNodeId(parentNodeId) : null,
        ...(afterNodeId ? { afterNodeId: asOutlineNodeId(afterNodeId) } : {}),
        contentMarkdown: op.contentMarkdown,
        ...(op.noteMarkdown ? { noteMarkdown: op.noteMarkdown } : {}),
        checked: op.checked ?? null,
        collapsed: op.collapsed ?? false,
        ...(op.scheduledDate ? { scheduledDate: op.scheduledDate } : {}),
        ...(op.dueDate ? { dueDate: op.dueDate } : {}),
        ...(op.priority ? { priority: op.priority } : {}),
        ...(op.recurrenceRule ? { recurrenceRule: op.recurrenceRule } : {}),
        ...(op.scheduledSlot ? { scheduledSlot: op.scheduledSlot } : {}),
        ...(op.scheduledStartMin !== undefined && op.scheduledStartMin !== null
          ? { scheduledStartMin: op.scheduledStartMin }
          : {}),
        ...(op.durationMin !== undefined && op.durationMin !== null
          ? { durationMin: op.durationMin }
          : {}),
      },
      {
        actorType,
        actorId: ctx.principal.actorId,
        batchId: ctx.batchId,
        executionMode: "autonomous",
      },
    );
    if (op.tempId) realIdByTempId.set(op.tempId, node.id);
  }
}

type EnsureFolderSpace = (segments: readonly string[], rootSlug?: string) => Promise<Space>;
type FingerprintMatcher = ReturnType<typeof createFingerprintMatcher>;

interface DocWriterState {
  readonly createdDocumentIds: DocumentId[];
  readonly updatedDocumentIds: DocumentId[];
  readonly importedDocMap: Map<DocumentId, ImportedDocument>;
  readonly matchFingerprint: FingerprintMatcher;
  skippedCount: number;
}

/**
 * Pass 1 of the commit: writes every parsed document (create, overwrite, or skip per the conflict
 * policy) and records what it wrote so the rebind pass can rewrite links in place.
 */
export async function writeImportedDocuments(
  ctx: ImportCommitContext,
  ensureFolderSpace: EnsureFolderSpace,
): Promise<{
  readonly createdDocumentIds: readonly DocumentId[];
  readonly updatedDocumentIds: readonly DocumentId[];
  readonly importedDocMap: ReadonlyMap<DocumentId, ImportedDocument>;
  readonly skippedCount: number;
}> {
  const state: DocWriterState = {
    createdDocumentIds: [],
    updatedDocumentIds: [],
    importedDocMap: new Map(),
    matchFingerprint: createFingerprintMatcher(
      ctx.deps.documentRepo,
      ctx.principal.workspaceId,
      ctx.existingDocs,
    ),
    skippedCount: 0,
  };

  for (let start = 0; start < ctx.bundle.docs.length; start += IMPORT_DOC_BATCH_SIZE) {
    const batch = ctx.bundle.docs.slice(start, start + IMPORT_DOC_BATCH_SIZE);
    for (const candidate of batch) {
      const effectiveCandidate =
        ctx.titleOverride && ctx.bundle.docs.length === 1
          ? { ...candidate, title: ctx.titleOverride }
          : candidate;
      const resolvedBody = rewriteRelativeAttachmentReferences(
        rewriteDocxMediaReferences(
          effectiveCandidate.markdownBody,
          effectiveCandidate,
          ctx.attachmentDownloadByKey,
        ),
        effectiveCandidate,
        ctx.attachmentDownloadByKey,
      );
      const targetSpace = await ensureFolderSpace(
        effectiveCandidate.folderSegments,
        effectiveCandidate.workspaceRootSlug,
      );
      const existing = await findExistingMatch(
        effectiveCandidate,
        ctx.existingDocs,
        targetSpace.id,
        state.matchFingerprint,
      );

      if (existing && ctx.policy === "skip") {
        state.skippedCount += 1;
        ctx.titleByLookupKey.set(effectiveCandidate.title.toLowerCase(), existing.title);
        ctx.titleByLookupKey.set(effectiveCandidate.sourcePath.toLowerCase(), existing.title);
        continue;
      }
      if (existing && ctx.policy === "overwrite") {
        await overwriteExistingDocument(ctx, state, effectiveCandidate, existing, resolvedBody);
        continue;
      }
      await createImportedDocument(ctx, state, effectiveCandidate, existing, targetSpace, resolvedBody);
    }

    if (start + IMPORT_DOC_BATCH_SIZE < ctx.bundle.docs.length) {
      await yieldEventLoop();
    }
  }

  if (state.createdDocumentIds.length > 0 || state.updatedDocumentIds.length > 0) {
    ctx.deps.sseHub.publish({
      type: "sync.poke",
      workspaceId: ctx.principal.workspaceId,
      spaceId: ctx.rootSpace.id,
      actorType: ctx.principal.actorType,
      payload: {
        syncSeq: 0,
        syncEpoch: "",
        reason: "import.committed",
        entityTypes: ["document"],
      },
    });
  }

  return {
    createdDocumentIds: state.createdDocumentIds,
    updatedDocumentIds: state.updatedDocumentIds,
    importedDocMap: state.importedDocMap,
    skippedCount: state.skippedCount,
  };
}

/** Overwrite policy: keep the existing document, merge frontmatter/tags/properties, audit the revision pair. */
async function overwriteExistingDocument(
  ctx: ImportCommitContext,
  state: DocWriterState,
  candidate: ParsedImportDocCandidate,
  existing: DocumentSummary,
  resolvedBody: string,
): Promise<void> {
  const [preRev, fullExisting] = await Promise.all([
    ctx.deps.revisionLinkRepo.getLatestRevision(existing.id),
    ctx.deps.documentRepo.getDocumentById(ctx.principal.workspaceId, existing.id),
  ]);
  const mergedContent =
    Object.keys(candidate.properties).length > 0
      ? serializeMarkdownWithFrontmatter({
          bodyMarkdown: resolvedBody,
          frontmatter: candidate.properties,
          existingMarkdown: fullExisting?.contentMarkdown,
        })
      : resolvedBody;
  const updated = await ctx.deps.documentService.updateDocument(
    ctx.principal,
    existing.id,
    {
      contentMarkdown: mergedContent,
      tags: [...new Set([...existing.tags, ...candidate.tags])],
      properties: { ...(existing.properties ?? {}), ...candidate.properties },
      ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
      changeSummary: `Imported overwrite (${ctx.format})`,
    },
    { ...ctx.suppressedCtx, suppressSse: true },
  );
  const postRev = await ctx.deps.revisionLinkRepo.getLatestRevision(updated.id);
  await ctx.deps.auditService.recordPrincipalEvent(
    ctx.principal,
    {
      transport: ctx.transport,
      action: "import.document.update",
      resource: `document:${updated.id}`,
      spaceId: updated.spaceId,
      documentId: updated.id,
      decision: "allowed",
      beforeRevisionId: preRev?.id ?? null,
      afterRevisionId: postRev?.id ?? null,
      summary: `Imported overwrite "${updated.title}" (${ctx.format})`,
      reversible: Boolean(preRev),
      batchId: ctx.batchId,
      executionMode: "autonomous",
    },
    ctx.execCtx,
  );
  state.updatedDocumentIds.push(updated.id);
  state.importedDocMap.set(updated.id, { doc: updated, candidate });
  if (candidate.kind === "outline") {
    const existingNodes = await ctx.deps.outlineRepo.listOutlineNodes(existing.id);
    for (const node of existingNodes) {
      if (node.deletedAt !== null) continue;
      await ctx.deps.outlineRepo.softDeleteOutlineNode(
        ctx.principal.workspaceId,
        existing.id,
        node.id,
        {
          actorType: ctx.principal.actorType,
          actorId: ctx.principal.actorId,
          batchId: ctx.batchId,
          executionMode: "autonomous",
        },
      );
    }
    await materializeImportedOutline(ctx, existing.id, resolvedBody);
  }
  registerTitlesForLookup(ctx, candidate, updated.title, false);
}

/** Create path: rename on conflict, sanitize control-plane properties, derive trust tier, audit. */
async function createImportedDocument(
  ctx: ImportCommitContext,
  state: DocWriterState,
  candidate: ParsedImportDocCandidate,
  existing: DocumentSummary | null,
  targetSpace: Space,
  resolvedBody: string,
): Promise<void> {
  const finalTitle = resolveCreateTitle(ctx, candidate, existing);
  const sanitizedProps = stripControlPlaneProperties(
    Object.keys(candidate.properties).length > 0 ? candidate.properties : undefined,
  );
  const bodyWithFrontmatter =
    sanitizedProps && Object.keys(sanitizedProps).length > 0
      ? serializeMarkdownWithFrontmatter({
          bodyMarkdown: resolvedBody,
          frontmatter: sanitizedProps,
        })
      : resolvedBody;
  const trustTier = deriveDocumentTrustTier({
    kind: candidate.kind,
    sourceUrl: candidate.sourceUrl,
    sourceMeta: candidate.sourceMeta,
    properties: sanitizedProps ?? null,
    lastEditedByType: ctx.principal.actorType,
  });

  // Import writes bypass DocumentService, so the same scope contract is enforced here: the target
  // space, document kind, and tags must all be inside the caller's token scope.
  assertScope(
    ctx.principal.scope,
    "write",
    { spaceId: targetSpace.id, kind: candidate.kind, tags: [...candidate.tags] },
    ctx.allSpaces,
  );

  const created = await ctx.deps.documentRepo.createDocument(
    ctx.principal.workspaceId,
    {
      spaceId: targetSpace.id,
      kind: candidate.kind,
      title: finalTitle,
      contentMarkdown: bodyWithFrontmatter,
      tags: [...candidate.tags],
      properties:
        sanitizedProps && Object.keys(sanitizedProps).length > 0 ? sanitizedProps : undefined,
      sourceUrl: candidate.sourceUrl,
      sourceMeta: candidate.sourceMeta,
    },
    {
      actorType: ctx.principal.actorType,
      actorId: ctx.principal.actorId,
      visibility: "user",
      trustTier,
      batchId: ctx.batchId,
      executionMode: "autonomous",
      changeSummary: `Imported (${ctx.format})`,
    },
  );
  if (candidate.createdAt) {
    await ctx.deps.restoreImportedDocumentCreatedAt?.({
      workspaceId: ctx.principal.workspaceId,
      documentId: created.id,
      createdAt: candidate.createdAt,
    });
  }
  if (candidate.kind === "outline") {
    await materializeImportedOutline(ctx, created.id, resolvedBody);
  }
  const afterRev = await ctx.deps.revisionLinkRepo.getRevision(created.id, created.version);
  await ctx.deps.auditService.recordPrincipalEvent(
    ctx.principal,
    {
      transport: ctx.transport,
      action: "import.document.create",
      resource: `document:${created.id}`,
      spaceId: created.spaceId,
      documentId: created.id,
      decision: "allowed",
      beforeRevisionId: null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Imported "${created.title}" (${ctx.format})`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: "autonomous",
    },
    ctx.execCtx,
  );

  state.createdDocumentIds.push(created.id);
  state.importedDocMap.set(created.id, { doc: created, candidate });
  ctx.existingDocs.push(created);
  registerTitlesForLookup(ctx, candidate, created.title, true);
}

/** `rename` policy appends the first free `(n)` suffix; other policies keep the parsed title. */
function resolveCreateTitle(
  ctx: ImportCommitContext,
  candidate: ParsedImportDocCandidate,
  existing: DocumentSummary | null,
): string {
  let finalTitle = candidate.title;
  const titleTaken = ctx.activeTitleSet.has(candidate.title.trim().toLowerCase());
  if ((existing || titleTaken) && ctx.policy === "rename") {
    let counter = 2;
    while (ctx.activeTitleSet.has(`${candidate.title} (${counter})`.toLowerCase())) {
      counter += 1;
    }
    finalTitle = `${candidate.title} (${counter})`;
  }
  ctx.activeTitleSet.add(finalTitle.toLowerCase());
  return finalTitle;
}

/**
 * Records how this source path resolves, so pass 2 can turn `[[file name]]`, `[[path/file]]` and
 * alias links into `[[Actual Title]]`.
 */
function registerTitlesForLookup(
  ctx: ImportCommitContext,
  candidate: ParsedImportDocCandidate,
  finalTitle: string,
  includeAliases: boolean,
): void {
  const cleanStem = basename(candidate.sourcePath, extname(candidate.sourcePath));
  ctx.titleByLookupKey.set(cleanStem.toLowerCase(), finalTitle);
  ctx.titleByLookupKey.set(candidate.sourcePath.toLowerCase(), finalTitle);
  ctx.titleByLookupKey.set(candidate.title.toLowerCase(), finalTitle);
  if (!includeAliases) return;
  ctx.titleByLookupKey.set(
    candidate.sourcePath.replace(/\.(md|markdown)$/i, "").toLowerCase(),
    finalTitle,
  );
  for (const alias of candidate.aliases) {
    ctx.titleByLookupKey.set(alias.toLowerCase(), finalTitle);
  }
}
