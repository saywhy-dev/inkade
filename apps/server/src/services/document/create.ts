import {
  buildCompactDiffPreview,
  buildScaffoldMarkdown,
  evaluateScopeAccess,
  extractPendingBlocks,
  InkadeError,
  parseDocumentOnceCached,
  resolveDocumentDisplayTitle,
  scaffoldDocumentInputSchema,
  type CreateDocumentInput,
  type DocumentRecord,
  type DocumentVisibility,
  type ScaffoldDocumentInput,
  type SpaceId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { resolveFallbackSpace } from "../../lib/default-space-resolver.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { normalizePropertiesInput } from "./trust-and-props.ts";
import type { DocumentServiceDeps } from "./types.ts";

const LARGE_DOCUMENT_YIELD_THRESHOLD = 256 * 1024;

async function yieldForLargeDocument(contentMarkdown: string | undefined): Promise<void> {
  if ((contentMarkdown?.length ?? 0) >= LARGE_DOCUMENT_YIELD_THRESHOLD) {
    await Bun.sleep(0);
  }
}

export interface CreateDocumentAuditMeta {
  readonly changeSummary?: string | undefined;
  readonly auditSummary?: string | undefined;
  readonly fallbackAction?: string | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly requiredAction?: "write" | "append" | undefined;
}

export async function createDocumentInternalOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  input: CreateDocumentInput,
  auditMeta?: CreateDocumentAuditMeta,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  await yieldForLargeDocument(input.contentMarkdown);
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const inlineTags = parseDocumentOnceCached(input.contentMarkdown ?? "").inlineTags;
  const effectiveTags = [...new Set([...(input.tags ?? []), ...inlineTags])];
  assertScope(
    principal.scope,
    auditMeta?.requiredAction ?? "write",
    { spaceId: input.spaceId, kind: input.kind, tags: effectiveTags },
    allSpaces,
  );

  const normalizedInput = await normalizePropertiesInput(
    deps,
    principal.workspaceId,
    input.spaceId,
    input.properties,
  );
  const createPayload: CreateDocumentInput =
    normalizedInput !== undefined ? { ...input, properties: normalizedInput } : input;
  const trustTier = deriveDocumentTrustTier({
    kind: input.kind,
    sourceUrl: input.sourceUrl,
    sourceMeta: input.sourceMeta,
    properties: normalizedInput ?? null,
    lastEditedByType: principal.actorType,
  });

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  await yieldForLargeDocument(input.contentMarkdown);
  const created = await deps.repos.documentRepo.createDocument(principal.workspaceId, createPayload, {
    actorType: principal.actorType,
    actorId: principal.actorId,
    visibility: auditMeta?.visibility ?? "user",
    trustTier,
    unreadAgentUpdate: principal.actorType === "agent",
    changeSummary: auditMeta?.changeSummary,
    batchId: batchCtx?.batchId,
    executionMode: batchCtx?.executionMode,
  });

  await yieldForLargeDocument(created.contentMarkdown);
  const afterRev = await deps.repos.revisionLinkRepo.getRevision(created.id, created.version);
  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: created.spaceId,
      documentId: created.id,
      beforeRevisionId: null,
      afterRevisionId: afterRev?.id ?? null,
      diffPreview: buildCompactDiffPreview("", created.contentMarkdown),
      reversible: false,
      irreversibleReason: "Initial document creation has no prior revision",
      summary:
        auditMeta?.auditSummary ??
        `Created ${created.kind} "${resolveDocumentDisplayTitle(created)}"`,
      fallbackAction: auditMeta?.fallbackAction ?? "document.create",
      fallbackResource: `document:${created.id}`,
    },
    ctx,
  );

  publishDocumentEntityChanged(deps.sseHub, principal, created, {
    entity: "document",
    action: "created",
    entityId: created.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, created.id);

  return created;
}

export async function getOrCreateTasksInboxDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  requestedSpaceId?: SpaceId,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const activeSpaces = allSpaces.filter((s) => s.archivedAt === null);

  const outlineDocs = await deps.repos.documentRepo.listDocuments(principal.workspaceId, {
    ...(requestedSpaceId ? { spaceId: requestedSpaceId } : {}),
    kind: "outline",
    visibility: "tasks_inbox",
    includeTrashed: false,
    includeSystem: true,
    limit: 50,
    offset: 0,
  });
  const existingInbox = outlineDocs.find(
    (d) =>
      d.visibility === "tasks_inbox" &&
      evaluateScopeAccess(
        principal.scope,
        "append",
        { spaceId: d.spaceId, kind: d.kind, tags: d.tags },
        allSpaces,
      ).allowed,
  );
  if (existingInbox) {
    return existingInbox;
  }

  const writablePool = activeSpaces.filter(
    (s) =>
      (!requestedSpaceId || s.id === requestedSpaceId) &&
      evaluateScopeAccess(
        principal.scope,
        "append",
        { spaceId: s.id, kind: "outline", tags: [] },
        allSpaces,
      ).allowed,
  );
  const targetSpace = resolveFallbackSpace(writablePool, {
    preferredSpaceId: requestedSpaceId,
    preferredPresets: requestedSpaceId ? [] : ["inbox", "daily"],
  });
  if (!targetSpace) {
    throw new InkadeError("FORBIDDEN", "No writable space available for tasks inbox");
  }

  return createDocumentInternalOp(
    deps,
    principal,
    {
      spaceId: targetSpace.id,
      kind: "outline",
      title: "Tasks Inbox",
      contentMarkdown: "",
      tags: [],
      pinned: false,
      properties: null,
    },
    {
      visibility: "tasks_inbox",
      requiredAction: "append",
      auditSummary: "Created Tasks Inbox outline",
      fallbackAction: "document.create",
    },
    ctx,
  );
}

export async function scaffoldDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  rawInput: ScaffoldDocumentInput,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const input = scaffoldDocumentInputSchema.parse(rawInput);
  const contentMarkdown = buildScaffoldMarkdown({
    title: input.title,
    introMarkdown: input.introMarkdown,
    sections: input.sections,
    bindingId: input.bindingId,
    status: "generating",
  });
  const pendingCount = extractPendingBlocks(contentMarkdown).length;
  return createDocumentInternalOp(
    deps,
    principal,
    {
      spaceId: input.spaceId,
      kind: "article",
      title: input.title,
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      contentMarkdown,
      tags: input.tags,
      ...(input.properties !== undefined ? { properties: input.properties } : {}),
      pinned: input.pinned,
    },
    {
      changeSummary: `Initial scaffold (${pendingCount} pending block${pendingCount === 1 ? "" : "s"})`,
      auditSummary: `Scaffolded article "${input.title}" (${pendingCount} pending block${pendingCount === 1 ? "" : "s"})`,
      fallbackAction: "document.scaffold",
    },
    ctx,
  );
}
