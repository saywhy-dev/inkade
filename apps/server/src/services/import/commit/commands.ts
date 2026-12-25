import { basename, extname } from "node:path";
import {
  ACTOR_TYPES,
  asDocumentId,
  asOutlineNodeId,
  DOCUMENT_KINDS,
  IMPORT_CONFLICT_POLICIES,
  InkadeError,
  normalizeDocumentSlug,
  parseDocumentOnceCached,
  serializeMarkdownWithFrontmatter,
  stripControlPlaneProperties,
  type ApiTokenId,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type HumanAgentActorType,
  type OutlineBatchOperation,
  type ParsedMarkdownDocument,
  type Space,
  type SpaceId,
  type UserId,
  AUDIT_DECISIONS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  EXECUTION_MODES,
} from "@inkade/core";
import {
  assertDocumentFinalStateLimits,
  assertOutlineNodeLimits,
  DOCUMENT_TITLE_MAX_LENGTH,
} from "@inkade/core/validators";
import {
  authorizeDocumentCreatePreflight,
  resolveEffectiveDocumentTags,
} from "../../document/write-validation.ts";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandCommitContext } from "../../../application/command-contract.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
  type PreparedInlineBlobRefs,
} from "../../inline-blob-refs.ts";
import { defineCommand } from "../../../application/command-contract.ts";
import type { ExecutionContext } from "../../../application/execution-context.ts";
import type { PostCommitQueue } from "../../../application/post-commit.ts";
import {
  assertOutlineInlineTagsForWrite,
  prepareDocumentCreateWrite,
  prepareDocumentUpdateWrite,
  type PreparedDocumentUpdate,
} from "../../../application/pre-write-guards.ts";
import { buildImportedOutlineCreateOps } from "../../../lib/outline-markdown.ts";
import type { Principal } from "../../../types.ts";
import { assertScope, assertTrustTierAllowedForWrite } from "../../scope-guard.ts";
import { pickMinimumTrustTier } from "../../task/types.ts";
import { findExistingMatch, type FingerprintMatcher } from "../matching.ts";
import type { ImportedDocument, ParsedImportDocCandidate } from "../types.ts";
import type { ImportCommitContext } from "./context.ts";

/**
 * Plan-time stand-in for the document id. `buildImportedOutlineCreateOps` stamps an id onto every
 * op it emits, but for a fresh document that id only exists once `commit` has inserted the row, so
 * the plan is built against this placeholder and `materializeImportedOutline` always writes the id
 * the commit actually created.
 */
const OUTLINE_PLAN_DOCUMENT_ID = asDocumentId("doc_import_outline_plan");

function isImportedIsoTimestamp(value: string | undefined): value is string {
  if (!value) return false;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

export type ImportedOutlineCreateOp = Extract<
  OutlineBatchOperation,
  { readonly op: "create" }
>;

/** One document write, with its target Space already resolved (folder Spaces are pre-warmed). */
export interface ImportDocumentWriteInput {
  readonly candidate: ParsedImportDocCandidate;
  /** Body whose attachment references already point at the uploaded download URLs. */
  readonly markdownBody: string;
  readonly targetSpaceId: SpaceId;
}

interface ImportDocumentSkipPlan {
  readonly action: "skip";
  readonly existing: DocumentSummary;
}

interface ImportDocumentCreatePlan {
  readonly action: "create";
  /** Dedupe match from `prepare`, only used by the `rename` policy's title suffix. */
  readonly matched: DocumentSummary | null;
  readonly markdown: string;
  readonly properties: Record<string, unknown> | undefined;
  readonly trustTier: ContentTrustTier;
  /** The exact bytes `commit` persists, parsed once here. */
  readonly parsedDocument: ParsedMarkdownDocument;
  readonly outline: readonly ImportedOutlineCreateOp[];
  readonly inlineRefs: PreparedInlineBlobRefs;
}

interface ImportDocumentOverwritePlan {
  readonly action: "overwrite";
  readonly existing: DocumentRecord;
  readonly markdown: string;
  readonly tags: readonly string[];
  readonly update: PreparedDocumentUpdate;
  readonly outline: readonly ImportedOutlineCreateOp[];
  readonly inlineRefs: PreparedInlineBlobRefs;
}

export type ImportDocumentWritePlan =
  | ImportDocumentSkipPlan
  | ImportDocumentCreatePlan
  | ImportDocumentOverwritePlan;

export interface ImportDocumentWriteOutcome {
  readonly action: "created" | "updated" | "skipped";
  readonly documentId: DocumentId | null;
}

/**
 * Run-level ledger of documents whose chunk actually committed. Entries are queued on the chunk's
 * post-commit queue, which only merges into the import queue after that chunk's transaction
 * commits — so a rolled-back chunk can never inflate the count and the failure path never mistakes
 * a referenced blob for an orphan.
 */
export interface ImportCommitProgress {
  committedDocumentCount: number;
}

/** Everything the two passes accumulate for one import run; only `commit` may mutate it. */
export interface ImportDocumentWriteState {
  readonly createdDocumentIds: DocumentId[];
  readonly updatedDocumentIds: DocumentId[];
  readonly importedDocMap: Map<DocumentId, ImportedDocument>;
  readonly matchFingerprint: FingerprintMatcher;
  readonly progress: ImportCommitProgress;
  skippedCount: number;
}

/**
 * Plans every outline node a document body would materialize. Line-based outline parsing is the
 * canonical outline reader, so the plan (and therefore the inline `#tag` guard) sees exactly the
 * rows `commit` persists — including notes and bodies the Markdown AST reads as headings or code.
 */
export function planImportedOutline(
  markdown: string,
  actorType: HumanAgentActorType,
  actorId: UserId | ApiTokenId,
): readonly ImportedOutlineCreateOp[] {
  return buildImportedOutlineCreateOps(
    OUTLINE_PLAN_DOCUMENT_ID,
    markdown,
    actorType,
    actorId,
  ).filter((op): op is ImportedOutlineCreateOp => op.op === "create");
}

/**
 * Unified inline `#tag` guard for every outline node row an import would persist. Each node is
 * checked on its own `contentMarkdown` + `noteMarkdown` pair, exactly like
 * `syncOutlineNodeContentEffectsSync` joins them: joining the whole document into one Markdown
 * string would let a fenced block turn the nodes it contains back into `code`, hiding a `#tag`
 * that is stored verbatim in `outline_nodes`.
 */
export function assertPlannedOutlineInlineTags(
  ctx: { readonly allSpaces: readonly Space[] },
  principal: Principal,
  ops: readonly ImportedOutlineCreateOp[],
  doc: Pick<DocumentRecord, "spaceId" | "tags" | "trustTier">,
): void {
  for (const op of ops) {
    assertOutlineInlineTagsForWrite(principal, "write", doc, ctx.allSpaces, [
      op.contentMarkdown,
      op.noteMarkdown,
    ]);
  }
}

/**
 * Pass 1 of the commit: one chunked, audited command per imported document. `prepare` settles the
 * whole write contract lock-free (dedupe match, single Markdown parse, outline inline `#tag` guard)
 * and `commit` only inserts rows for the branch it picked.
 */
export function importDocumentWriteCommand(
  ctx: ImportCommitContext,
  state: ImportDocumentWriteState,
) {
  return defineCommand<ImportDocumentWriteInput, ImportDocumentWritePlan, ImportDocumentWriteOutcome>({
    kind: "import.document.write",
    mutating: true,
    mutatesSync: (_input, _plan, outcome) => outcome.action !== "skipped",
    pokeReason: "import.committed",
    prepare: ({ kernel, principal, input }) =>
      planImportDocumentWrite(ctx, kernel, principal, input, state),
    commit: (commitCtx) => commitImportDocumentWrite(ctx, state, commitCtx),
  });
}

async function planImportDocumentWrite(
  ctx: ImportCommitContext,
  kernel: InkadeDbKernel,
  principal: Principal,
  input: ImportDocumentWriteInput,
  state: ImportDocumentWriteState,
): Promise<ImportDocumentWritePlan> {
  const candidate = input.candidate;
  const matched = await findExistingMatch(
    candidate,
    ctx.existingDocs,
    input.targetSpaceId,
    state.matchFingerprint,
    ctx.matchScope,
  );
  if (matched !== null && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Skip) {
    return { action: "skip", existing: matched };
  }
  const outline =
    candidate.kind === DOCUMENT_KINDS.byKey.Outline
      ? planImportedOutline(input.markdownBody, outlineActorType(principal), principal.actorId)
      : [];
  if (matched !== null && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite) {
    return planImportOverwrite(ctx, kernel, principal, input, matched, outline);
  }
  return planImportCreate(ctx, kernel, principal, input, matched, outline);
}

/** Validates final serialized document markdown, merged tags, title, and outline nodes. */
export function assertImportedCandidateFinalLimits(input: {
  readonly title?: string | undefined;
  readonly markdown: string;
  readonly explicitTags: readonly string[];
  readonly outline?: readonly ImportedOutlineCreateOp[] | undefined;
  readonly parsedInlineTags?: readonly string[] | undefined;
}): void {
  assertDocumentFinalStateLimits(
    {
      title: input.title,
      contentMarkdown: input.markdown,
      tags: resolveEffectiveDocumentTags(input.explicitTags, input.markdown, input.parsedInlineTags),
    },
    "Imported document contentMarkdown",
  );
  if (input.outline && input.outline.length > 0) {
    for (const op of input.outline) {
      assertOutlineNodeLimits({
        contentMarkdown: op.contentMarkdown,
        noteMarkdown: op.noteMarkdown,
      });
    }
    const outlineBody = input.outline
      .map((op) => `${op.contentMarkdown}\n${op.noteMarkdown ?? ""}`.trim())
      .filter((segment) => segment.length > 0)
      .join("\n");
    assertDocumentFinalStateLimits(
      {
        contentMarkdown: outlineBody,
        tags: resolveEffectiveDocumentTags(input.explicitTags, outlineBody),
      },
      "Imported outline contentMarkdown",
    );
  }
}

/** Projects the exact serialized Markdown string that `commitCreate` will persist. */
export function serializeImportedCreateMarkdown(
  markdownBody: string,
  rawProperties: Record<string, unknown> | null | undefined,
): string {
  const sanitized = stripControlPlaneProperties(rawProperties);
  const properties = nonEmptyProperties(sanitized);
  return properties === undefined
    ? markdownBody
    : serializeMarkdownWithFrontmatter({
        bodyMarkdown: markdownBody,
        frontmatter: properties,
      });
}

/**
 * Resolves the trust tier of a restored document conservatively: exported metadata can downgrade
 * trust (e.g. preserving `external_clip` when `sourceUrl` is absent), never elevate it above the
 * server-derived tier.
 */
export function resolveRestoredDocumentTrustTier(
  derivedTier: ContentTrustTier,
  candidateTrustTier?: ContentTrustTier,
): ContentTrustTier {
  if (!candidateTrustTier) return derivedTier;
  return pickMinimumTrustTier(derivedTier, candidateTrustTier);
}

async function planImportCreate(
  ctx: ImportCommitContext,
  kernel: InkadeDbKernel,
  principal: Principal,
  input: ImportDocumentWriteInput,
  matched: DocumentSummary | null,
  outline: readonly ImportedOutlineCreateOp[],
): Promise<ImportDocumentCreatePlan> {
  const candidate = input.candidate;
  const previewMarkdown = serializeImportedCreateMarkdown(input.markdownBody, candidate.properties);
  assertDocumentFinalStateLimits(
    { title: candidate.title, contentMarkdown: previewMarkdown },
    "Imported document contentMarkdown",
  );
  await authorizeDocumentCreatePreflight(
    kernel,
    principal,
    {
      spaceId: input.targetSpaceId,
      kind: candidate.kind,
      title: candidate.title,
      tags: candidate.tags,
      properties: candidate.properties,
      sourceUrl: candidate.sourceUrl,
      sourceMeta: candidate.sourceMeta,
      actorType: principal.actorType,
      allSpaces: ctx.allSpaces,
    },
    { deferInlineOnlyTags: input.markdownBody.length > 0 },
  );
  const parseAsync = async (md: string): Promise<ParsedMarkdownDocument | undefined> =>
    md.length > 0 && ctx.deps.computeJobRunner && !kernel.tx.isInTransaction()
      ? await ctx.deps.computeJobRunner.parseDocument(md, { priority: "background" })
      : undefined;
  const preParsedBody = await parseAsync(input.markdownBody);
  const preParsedPreview =
    previewMarkdown === input.markdownBody ? preParsedBody : await parseAsync(previewMarkdown);
  assertImportedCandidateFinalLimits({
    title: candidate.title,
    markdown: previewMarkdown,
    explicitTags: candidate.tags,
    outline,
    parsedInlineTags: preParsedPreview?.inlineTags,
  });
  const guarded = await prepareDocumentCreateWrite(kernel, principal, {
    spaceId: input.targetSpaceId,
    kind: candidate.kind,
    tags: candidate.tags,
    contentMarkdown: input.markdownBody,
    properties: candidate.properties,
    sourceUrl: candidate.sourceUrl,
    sourceMeta: candidate.sourceMeta,
    allSpaces: ctx.allSpaces,
    ...(preParsedBody !== undefined ? { parsedDocument: preParsedBody } : {}),
  });
  const trustTier = resolveRestoredDocumentTrustTier(guarded.trustTier, candidate.trustTier);
  if (trustTier !== guarded.trustTier) {
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: input.targetSpaceId,
        tags: guarded.effectiveTags,
        trustTier,
      },
      ctx.allSpaces,
    );
    assertTrustTierAllowedForWrite(principal.scope, "document", trustTier);
  }
  assertOutlineTags(ctx, principal, outline, {
    spaceId: input.targetSpaceId,
    tags: [...candidate.tags],
    trustTier,
  });
  const properties = nonEmptyProperties(guarded.properties);
  const markdown =
    properties === undefined
      ? input.markdownBody
      : serializeMarkdownWithFrontmatter({
          bodyMarkdown: input.markdownBody,
          frontmatter: properties,
        });
  let parsedDocument: ParsedMarkdownDocument;
  if (markdown === previewMarkdown && preParsedPreview !== undefined) {
    parsedDocument = preParsedPreview;
  } else if (markdown === input.markdownBody) {
    parsedDocument = guarded.parsedDocument;
  } else {
    parsedDocument = (await parseAsync(markdown)) ?? parseDocumentOnceCached(markdown);
  }
  assertImportedCandidateFinalLimits({
    title: candidate.title,
    markdown,
    explicitTags: candidate.tags,
    outline,
    parsedInlineTags: parsedDocument.inlineTags,
  });
  // Lock-free pre-authorization of every `att_*` in the imported Markdown.
  const inlineRefs = await prepareInlineBlobRefs(
    kernel,
    principal,
    [markdown],
    ctx.allSpaces,
  );
  return {
    action: "create",
    matched,
    markdown,
    properties,
    trustTier,
    parsedDocument,
    outline,
    inlineRefs,
  };
}

async function planImportOverwrite(
  ctx: ImportCommitContext,
  kernel: InkadeDbKernel,
  principal: Principal,
  input: ImportDocumentWriteInput,
  matched: DocumentSummary,
  outline: readonly ImportedOutlineCreateOp[],
): Promise<ImportDocumentOverwritePlan> {
  const existing = await kernel.proseTree.getDocumentById(principal.workspaceId, matched.id);
  if (existing === null) {
    throw new InkadeError("NOT_FOUND", `Document "${matched.id}" not found`);
  }
  const write = await planImportOverwriteWrite({
    allSpaces: ctx.allSpaces,
    kernel,
    principal,
    existing,
    candidate: input.candidate,
    markdownBody: input.markdownBody,
    outline,
  });
  // Lock-free pre-authorization of every `att_*`, including retiring removed refs from `existing`.
  const inlineRefs = await prepareInlineBlobRefs(
    kernel,
    principal,
    [write.markdown],
    ctx.allSpaces,
    [],
    [existing.contentMarkdown],
  );
  return { action: "overwrite", ...write, outline, inlineRefs };
}

/** The overwrite branch's full write contract, shared by commit planning and the pre-flight pass. */
export interface ImportOverwriteWritePlan {
  readonly existing: DocumentRecord;
  readonly markdown: string;
  readonly tags: readonly string[];
  readonly update: PreparedDocumentUpdate;
}

/**
 * Settles everything an `overwrite` persists against the *existing* document's space, tags, and
 * trust tier. `scope-preflight.ts` runs it before chunk 1 so an unauthorized overwrite cannot land
 * after earlier chunks already committed.
 */
export async function planImportOverwriteWrite(input: {
  readonly allSpaces: readonly Space[];
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly existing: DocumentRecord;
  readonly candidate: ParsedImportDocCandidate;
  readonly markdownBody: string;
  readonly outline: readonly ImportedOutlineCreateOp[];
}): Promise<ImportOverwriteWritePlan> {
  const { allSpaces, kernel, principal, existing, candidate, markdownBody, outline } = input;
  const hasProperties = Object.keys(candidate.properties).length > 0;
  const markdown = hasProperties
    ? serializeMarkdownWithFrontmatter({
        bodyMarkdown: markdownBody,
        frontmatter: candidate.properties,
        existingMarkdown: existing.contentMarkdown,
      })
    : markdownBody;
  // Ordered first: an outline whose node Markdown carries a disallowed `#tag` must fail closed as
  // FORBIDDEN, not as the generic "outline bodies are node-mutated" validation error.
  assertOutlineTags({ allSpaces }, principal, outline, {
    spaceId: existing.spaceId,
    tags: existing.tags,
    trustTier: existing.trustTier,
  });
  const tags = [...new Set([...existing.tags, ...candidate.tags])];
  assertImportedCandidateFinalLimits({
    markdown,
    explicitTags: tags,
    outline,
  });
  const update = await prepareDocumentUpdateWrite(
    kernel,
    principal,
    existing,
    {
      contentMarkdown: markdown,
      tags,
      properties: { ...(existing.properties ?? {}), ...candidate.properties },
      ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
    },
    allSpaces,
  );
  return { existing, markdown, tags, update };
}

function assertOutlineTags(
  ctx: { readonly allSpaces: readonly Space[] },
  principal: Principal,
  outline: readonly ImportedOutlineCreateOp[],
  doc: Pick<DocumentRecord, "spaceId" | "tags" | "trustTier">,
): void {
  if (outline.length === 0) return;
  assertPlannedOutlineInlineTags(ctx, principal, outline, doc);
}

async function commitImportDocumentWrite(
  ctx: ImportCommitContext,
  state: ImportDocumentWriteState,
  commitCtx: CommandCommitContext<ImportDocumentWriteInput, ImportDocumentWritePlan>,
): Promise<ImportDocumentWriteOutcome> {
  const { input, prepared } = commitCtx;
  if (prepared.action === "skip") {
    state.skippedCount += 1;
    ctx.titleByLookupKey.set(input.candidate.title.toLowerCase(), prepared.existing.title);
    ctx.titleByLookupKey.set(input.candidate.sourcePath.toLowerCase(), prepared.existing.title);
    markAuditRecorded(commitCtx.execCtx);
    return { action: "skipped", documentId: null };
  }
  if (prepared.action === "overwrite") {
    return commitOverwrite(ctx, state, commitCtx, prepared);
  }
  return commitCreate(ctx, state, commitCtx, prepared);
}

async function commitOverwrite(
  ctx: ImportCommitContext,
  state: ImportDocumentWriteState,
  commitCtx: CommandCommitContext<ImportDocumentWriteInput, ImportDocumentWritePlan>,
  prepared: ImportDocumentOverwritePlan,
): Promise<ImportDocumentWriteOutcome> {
  const { kernel, principal, input, execCtx, postCommit } = commitCtx;
  const preRev = await kernel.proseTree.getLatestRevision(prepared.existing.id);
  const overwriteSlug = resolveImportDocumentSlug(ctx, prepared.existing.spaceId, input.candidate, {
    matched: prepared.existing,
    renamed: false,
    excludeSlug: prepared.existing.slug,
  });
  const updated = await kernel.proseTree.updateDocument(
    principal.workspaceId,
    prepared.existing.id,
    {
      contentMarkdown: prepared.markdown,
      tags: [...prepared.tags],
      ...(prepared.update.properties !== undefined
        ? { properties: prepared.update.properties }
        : {}),
      ...(input.candidate.sourceUrl ? { sourceUrl: input.candidate.sourceUrl } : {}),
      ...(input.candidate.icon ? { icon: input.candidate.icon } : {}),
      ...(input.candidate.docStatus ? { docStatus: input.candidate.docStatus } : {}),
      ...(overwriteSlug ? { slug: overwriteSlug } : {}),
      ...(input.candidate.dailyDate ? { dailyDate: input.candidate.dailyDate } : {}),
      changeSummary: `Imported overwrite (${ctx.format})`,
    },
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      trustTier: prepared.update.trustTier,
      batchId: ctx.batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
      ...(prepared.update.parsedDocument !== undefined
        ? { parsedDocument: prepared.update.parsedDocument }
        : {}),
    },
  );
  await reconcileInlineBlobRefsInTx(kernel, {
    workspaceId: principal.workspaceId,
    objectType: CORE_ENTITY_TYPES.byKey.Document,
    objectId: updated.id,
    prepared: prepared.inlineRefs,
    spaceId: updated.spaceId,
  });
  if (isImportedIsoTimestamp(input.candidate.updatedAt)) {
    await kernel.proseTree.restoreDocumentUpdatedAt(
      principal.workspaceId,
      updated.id,
      input.candidate.updatedAt,
    );
  }
  const postRev = await kernel.proseTree.getLatestRevision(updated.id);
  await ctx.deps.auditService.recordPrincipalEvent(
    principal,
    {
      transport: ctx.transport,
      action: "import.document.update",
      resource: `document:${updated.id}`,
      spaceId: updated.spaceId,
      documentId: updated.id,
      decision: AUDIT_DECISIONS.byKey.Allowed,
      beforeRevisionId: preRev?.id ?? null,
      afterRevisionId: postRev?.id ?? null,
      summary: `Imported overwrite "${updated.title}" (${ctx.format})`,
      reversible: Boolean(preRev),
      batchId: ctx.batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    execCtx,
  );
  markAuditRecorded(execCtx);
  state.updatedDocumentIds.push(updated.id);
  state.importedDocMap.set(updated.id, { doc: updated, candidate: input.candidate });
  ctx.activeSlugBySpace.delete(
    `${prepared.existing.spaceId}\0${prepared.existing.slug.trim().toLowerCase()}`,
  );
  ctx.activeSlugBySpace.add(`${updated.spaceId}\0${updated.slug.trim().toLowerCase()}`);
  postCommit.enqueueDocumentIndex(principal.workspaceId, updated.id);
  if (prepared.outline.length > 0) {
    await replaceImportedOutline(ctx, updated.id, prepared.outline, input.candidate);
  }
  registerTitlesForLookup(ctx, input.candidate, updated.title, false);
  recordCommittedDocument(postCommit, state.progress);
  return { action: "updated", documentId: updated.id };
}

async function commitCreate(
  ctx: ImportCommitContext,
  state: ImportDocumentWriteState,
  commitCtx: CommandCommitContext<ImportDocumentWriteInput, ImportDocumentWritePlan>,
  prepared: ImportDocumentCreatePlan,
): Promise<ImportDocumentWriteOutcome> {
  const { kernel, principal, input, execCtx, postCommit } = commitCtx;
  const candidate = input.candidate;
  const dailyDateAvailable = candidate.dailyDate
    ? (await kernel.proseTree.findActiveDailyDocumentId(
        principal.workspaceId,
        candidate.dailyDate,
      )) === null
    : false;
  const finalTitle = resolveCreateTitle(ctx, candidate, prepared.matched);
  const createSlug = resolveImportDocumentSlug(ctx, input.targetSpaceId, candidate, {
    matched: prepared.matched,
    renamed: finalTitle !== candidate.title,
  });
  const created = await kernel.proseTree.createDocument(
    principal.workspaceId,
    {
      spaceId: input.targetSpaceId,
      kind: candidate.kind,
      title: finalTitle,
      ...(candidate.icon ? { icon: candidate.icon } : {}),
      ...(candidate.docStatus ? { docStatus: candidate.docStatus } : {}),
      ...(createSlug ? { slug: createSlug } : {}),
      ...(dailyDateAvailable && candidate.dailyDate
        ? { dailyDate: candidate.dailyDate }
        : {}),
      contentMarkdown: prepared.markdown,
      tags: [...candidate.tags],
      ...(prepared.properties !== undefined ? { properties: prepared.properties } : {}),
      ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
      ...(candidate.sourceMeta ? { sourceMeta: candidate.sourceMeta } : {}),
    },
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      visibility: DOCUMENT_VISIBILITIES.byKey.User,
      trustTier: prepared.trustTier,
      batchId: ctx.batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
      changeSummary: `Imported (${ctx.format})`,
      parsedDocument: prepared.parsedDocument,
    },
  );
  await reconcileInlineBlobRefsInTx(kernel, {
    workspaceId: principal.workspaceId,
    objectType: CORE_ENTITY_TYPES.byKey.Document,
    objectId: created.id,
    prepared: prepared.inlineRefs,
    spaceId: created.spaceId,
  });
  if (isImportedIsoTimestamp(candidate.createdAt)) {
    await kernel.proseTree.restoreDocumentCreatedAt(
      principal.workspaceId,
      created.id,
      candidate.createdAt,
    );
  }
  if (isImportedIsoTimestamp(candidate.updatedAt)) {
    await kernel.proseTree.restoreDocumentUpdatedAt(
      principal.workspaceId,
      created.id,
      candidate.updatedAt,
    );
  }
  if (prepared.outline.length > 0) {
    await materializeImportedOutline(ctx, created.id, prepared.outline, candidate);
  }
  const afterRev = await kernel.proseTree.getRevision(created.id, created.version);
  await ctx.deps.auditService.recordPrincipalEvent(
    principal,
    {
      transport: ctx.transport,
      action: "import.document.create",
      resource: `document:${created.id}`,
      spaceId: created.spaceId,
      documentId: created.id,
      decision: AUDIT_DECISIONS.byKey.Allowed,
      beforeRevisionId: null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Imported "${created.title}" (${ctx.format})`,
      reversible: true,
      batchId: ctx.batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    execCtx,
  );
  markAuditRecorded(execCtx);
  state.createdDocumentIds.push(created.id);
  state.importedDocMap.set(created.id, { doc: created, candidate });
  ctx.existingDocs.push(created);
  ctx.activeSlugBySpace.add(`${created.spaceId}\0${created.slug.trim().toLowerCase()}`);
  postCommit.enqueueDocumentIndex(principal.workspaceId, created.id);
  registerTitlesForLookup(ctx, candidate, created.title, true);
  recordCommittedDocument(postCommit, state.progress);
  return { action: "created", documentId: created.id };
}

/**
 * Counts one document only once its chunk is durable: the chunk queue merges into the import queue
 * after the chunk transaction commits, so a rolled-back chunk never counts. The failure path reads
 * this ledger to decide whether uploaded blobs may already be referenced by committed documents.
 */
function recordCommittedDocument(
  postCommit: PostCommitQueue,
  progress: ImportCommitProgress,
): void {
  postCommit.enqueueCleanup("import.commit-progress", () => {
    progress.committedDocumentCount += 1;
  });
}

/**
 * The branch above recorded its own batch-scoped audit row (or persisted nothing), so the pipeline
 * must not add a generic `import.document.write` entry on top of it.
 */
function markAuditRecorded(execCtx: ExecutionContext): void {
  if (execCtx.auditSink !== undefined) execCtx.auditSink.recorded = true;
}

function nonEmptyProperties(
  properties: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (properties === undefined || properties === null) return undefined;
  return Object.keys(properties).length > 0 ? properties : undefined;
}

function outlineActorType(principal: Principal): HumanAgentActorType {
  return principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human";
}

/** Rebuilds an overwritten outline: retire the live nodes, then materialize the imported tree. */
async function replaceImportedOutline(
  ctx: ImportCommitContext,
  documentId: DocumentId,
  ops: readonly ImportedOutlineCreateOp[],
  candidate: ParsedImportDocCandidate,
): Promise<void> {
  const existingNodes = await ctx.deps.kernel.proseTree.listOutlineNodes(documentId);
  for (const node of existingNodes) {
    await ctx.deps.kernel.proseTree.softDeleteOutlineNode(
      ctx.principal.workspaceId,
      documentId,
      node.id,
      {
        actorType: ctx.principal.actorType,
        actorId: ctx.principal.actorId,
        batchId: ctx.batchId,
        executionMode: EXECUTION_MODES.byKey.Autonomous,
      },
    );
  }
  await materializeImportedOutline(ctx, documentId, ops, candidate);
}

/** Rebuilds outline nodes from the planned ops while preserving hierarchy and task metadata. */
async function materializeImportedOutline(
  ctx: ImportCommitContext,
  documentId: DocumentId,
  ops: readonly ImportedOutlineCreateOp[],
  candidate: ParsedImportDocCandidate,
): Promise<void> {
  const actorType = outlineActorType(ctx.principal);
  const realIdByTempId = new Map<string, string>();
  for (let opIndex = 0; opIndex < ops.length; opIndex += 1) {
    const op = ops[opIndex];
    if (!op) continue;
    const parentNodeId = resolveOutlineRef(realIdByTempId, op.parentNodeId ?? null);
    const afterNodeId = resolveOutlineRef(realIdByTempId, op.afterNodeId ?? null);
    const node = await ctx.deps.kernel.proseTree.createOutlineNode(
      ctx.principal.workspaceId,
      {
        documentId,
        parentNodeId: parentNodeId ? asOutlineNodeId(parentNodeId) : null,
        ...(afterNodeId ? { afterNodeId: asOutlineNodeId(afterNodeId) } : {}),
        contentMarkdown: op.contentMarkdown,
        ...(op.noteMarkdown ? { noteMarkdown: op.noteMarkdown } : {}),
        checked: op.checked ?? null,
        collapsed: op.collapsed ?? false,
      },
      {
        actorType,
        actorId: ctx.principal.actorId,
        batchId: ctx.batchId,
        executionMode: EXECUTION_MODES.byKey.Autonomous,
      },
    );
    if (op.tempId) realIdByTempId.set(op.tempId, node.id);
    const originalNodeId = candidate.outlineNodeIds?.[opIndex];
    if (originalNodeId) {
      ctx.outlineNodeIdBySourceId.set(originalNodeId, node.id);
      const originalTimestamps = candidate.outlineNodeTimestamps?.[originalNodeId];
      if (originalTimestamps) {
        await ctx.deps.kernel.proseTree.restoreOutlineNodeTimestamps(
          ctx.principal.workspaceId,
          documentId,
          node.id,
          originalTimestamps.createdAt,
          originalTimestamps.updatedAt,
        );
      }
    }
  }
}

function resolveOutlineRef(
  realIdByTempId: ReadonlyMap<string, string>,
  ref: string | null,
): string | null {
  if (ref === null) return null;
  return realIdByTempId.get(ref) ?? ref;
}

/**
 * Preserves valid exported slugs when free in the target space, and omits colliding or invalid
 * slugs (or renamed duplicates) so `createDocument` derives a collision-free suffix without 409.
 */
function resolveImportDocumentSlug(
  ctx: ImportCommitContext,
  targetSpaceId: SpaceId,
  candidate: ParsedImportDocCandidate,
  options: {
    readonly matched: DocumentSummary | null;
    readonly renamed: boolean;
    readonly excludeSlug?: string | undefined;
  },
): string | undefined {
  if (!candidate.slug) return undefined;
  const normalized = normalizeDocumentSlug(candidate.slug);
  if (normalized === null) return undefined;
  if (options.excludeSlug && options.excludeSlug.trim().toLowerCase() === normalized) {
    return normalized;
  }
  const slugKey = `${targetSpaceId}\0${normalized}`;
  if (ctx.activeSlugBySpace.has(slugKey)) {
    return undefined;
  }
  if (ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Rename && (options.matched !== null || options.renamed)) {
    return undefined;
  }
  return normalized;
}

/** `rename` policy appends the first free `(n)` suffix; other policies keep the parsed title. */
function resolveCreateTitle(
  ctx: ImportCommitContext,
  candidate: ParsedImportDocCandidate,
  matched: DocumentSummary | null,
): string {
  let finalTitle = candidate.title;
  const titleTaken = ctx.activeTitleSet.has(candidate.title.trim().toLowerCase());
  if ((matched !== null || titleTaken) && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Rename) {
    let counter = 2;
    while (ctx.activeTitleSet.has(`${candidate.title} (${counter})`.toLowerCase())) {
      counter += 1;
    }
    finalTitle = `${candidate.title} (${counter})`;
  }
  if (finalTitle.trim().length > DOCUMENT_TITLE_MAX_LENGTH) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Document title length (${finalTitle.trim().length}) exceeds maximum ${DOCUMENT_TITLE_MAX_LENGTH} characters`,
    );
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