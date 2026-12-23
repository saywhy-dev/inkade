import { and, eq, isNull } from "drizzle-orm";
import {
  ACTOR_TYPES,
  asSpaceId,
  asWorkspaceId,
  createId,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  InkadeError,
  isSystemSpaceId,
  isValidDailyDate,
  parseDocumentOnceCached,
  resolveDocumentDisplayTitle,
  type ActorType,
  type ContentTrustTier,
  type CreateDocumentInput,
  type DocumentRecord,
  type DocumentStatus,
  type DocumentVisibility,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
} from "@inkade/core";
import { documents } from "../../../../schema/sqlite.ts";
import type { CreateDocumentOptions } from "./types.ts";
import {
  finalizeCreatedDocumentSync,
  mergeReadingMinutesIntoSourceMetaJson,
  requireSpaceSync,
} from "./document-helpers.ts";
import { hydrateDocumentRowSync } from "./document-hydrate.ts";
import { upsertObjectRootSync } from "../../helpers/objects-root.ts";
import {
  assertExplicitDocumentSlugAvailableSync,
  computeAutoDocumentSlugSync,
  nowIso,
  replaceEntityTagsSync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";

/** Finds the live (non-trashed) daily outline for a workspace + date, if any. */
export function findActiveDailyRowSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  dailyDate: string,
): typeof documents.$inferSelect | null {
  return (
    ctx.db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, workspaceId),
          eq(documents.dailyDate, dailyDate),
          isNull(documents.trashedAt),
        ),
      )
      .get() ?? null
  );
}

function assertDailyDateValid(dailyDate: string): void {
  if (!isValidDailyDate(dailyDate)) {
    throw new InkadeError("VALIDATION_ERROR", `Invalid dailyDate "${dailyDate}"`);
  }
}

function buildDocumentInsertRow(params: {
  readonly workspaceId: string;
  readonly docId: string;
  readonly spaceId: string;
  readonly kind: CreateDocumentInput["kind"];
  readonly title: string;
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
  readonly slug: string;
  readonly dailyDate: string | null;
  readonly visibility: DocumentVisibility;
  readonly trustTier: ContentTrustTier;
  readonly contentMarkdown: string;
  readonly contentText: string;
  readonly excerpt: string;
  readonly sourceUrl: string | null;
  readonly sourceMetaJson: string | null;
  readonly propertiesJson: string | null;
  readonly pinned: boolean;
  readonly unreadAgentUpdate: boolean;
  readonly lastEditedByType: ActorType;
  readonly ts: string;
}): typeof documents.$inferSelect {
  return {
    id: params.docId,
    workspaceId: params.workspaceId,
    spaceId: params.spaceId,
    kind: params.kind,
    title: params.title,
    icon: params.icon ?? null,
    docStatus: params.docStatus ?? null,
    slug: params.slug,
    dailyDate: params.dailyDate,
    visibility: params.visibility,
    trustTier: params.trustTier,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    contentMarkdown: params.contentMarkdown,
    contentText: params.contentText,
    excerpt: params.excerpt,
    sourceUrl: params.sourceUrl,
    sourceMetaJson: params.sourceMetaJson,
    propertiesJson: params.propertiesJson,
    version: 1,
    pinned: params.pinned,
    unreadAgentUpdate: params.unreadAgentUpdate,
    lastEditedByType: params.lastEditedByType,
    trashedAt: null,
    trashGeneration: null,
    createdAt: params.ts,
    updatedAt: params.ts,
  };
}

function resolveCreateSlugSeed(
  docId: string,
  normalizedTitle: string,
  parsed: ReturnType<typeof parseDocumentOnceCached>,
): string {
  return (
    normalizedTitle.trim() ||
    resolveDocumentDisplayTitle(
      { title: normalizedTitle, excerpt: parsed.excerpt, contentText: parsed.plainText },
      `draft-${docId.slice(-8)}`,
    )
  );
}

/** Idempotent daily-outline creation: returns the existing active row when one exists. */
export function getOrCreateDailyOutlineSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  dailySpaceId: string,
  dailyDate: string,
  title?: string,
): { readonly document: DocumentRecord; readonly created: boolean } {
  assertDailyDateValid(dailyDate);
  const existing = findActiveDailyRowSync(ctx, workspaceId, dailyDate);
  if (existing) {
    return { document: hydrateDocumentRowSync(ctx, existing), created: false };
  }
  requireSpaceSync(ctx, workspaceId, dailySpaceId);

  const docId = createId(ID_PREFIXES.document);
  const ts = nowIso();
  const row = buildDocumentInsertRow({
    workspaceId,
    docId,
    spaceId: dailySpaceId,
    kind: DOCUMENT_KINDS.byKey.Outline,
    title: title ?? `Daily · ${dailyDate}`,
    slug: computeAutoDocumentSlugSync(
      ctx.sqlite,
      workspaceId,
      dailySpaceId,
      `daily-${dailyDate}`,
      docId,
    ),
    dailyDate,
    visibility: DOCUMENT_VISIBILITIES.byKey.User,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    sourceUrl: null,
    sourceMetaJson: null,
    propertiesJson: null,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: ACTOR_TYPES.byKey.System,
    ts,
  });
  upsertObjectRootSync(ctx.db, {
    workspaceId: asWorkspaceId(workspaceId), entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId,
    spaceId: asSpaceId(dailySpaceId), trashedAt: null, title: row.title, summary: row.excerpt, icon: row.icon,
    trustTier: row.trustTier, visibility: row.visibility,
    ownerAttestedAt: row.ownerAttestedAt, ownerAttestedBy: row.ownerAttestedBy, ownerAttestedHash: row.ownerAttestedHash,
    version: row.version, createdAt: ts, updatedAt: ts,
  });
  ctx.db.insert(documents).values(row).run();
  const document = finalizeCreatedDocumentSync(ctx, {
    workspaceId,
    row,
    tags: [],
    changeSummary: "Initialized daily outline",
    actorType: ACTOR_TYPES.byKey.System,
    actorId: null,
    outlineSnapshotJson: "[]",
  });
  return { document, created: true };
}

function assertDailyDateAvailable(
  ctx: SqliteRepoContext,
  workspaceId: string,
  dailyDate: string,
): void {
  if (findActiveDailyRowSync(ctx, workspaceId, dailyDate)) {
    throw new InkadeError(
      "CONFLICT",
      `Active daily outline for "${dailyDate}" already exists`,
    );
  }
}

/** Creates a document with revision 1, entity root, tags, links, FTS + sync changelog bookkeeping. */
export function createDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateDocumentInput,
  options?: CreateDocumentOptions,
): DocumentRecord {
  requireSpaceSync(ctx, workspaceId, input.spaceId);
  if (input.dailyDate) assertDailyDateAvailable(ctx, workspaceId, input.dailyDate);

  const docId = options?.id ?? createId(ID_PREFIXES.document);
  const normalizedTitle = input.title ?? "";
  const contentMarkdown = input.contentMarkdown ?? "";
  const actorType: ActorType = options?.actorType ?? "human";
  // Single-parse passthrough: CommandPipeline `prepare` already parsed the body, so reuse it
  // instead of paying for a second Markdown parse inside the SQLite write lock.
  const parsed = options?.parsedDocument ?? parseDocumentOnceCached(contentMarkdown);
  const ts = nowIso();
  const row = buildDocumentInsertRow({
    workspaceId,
    docId,
    spaceId: input.spaceId,
    kind: input.kind ?? "article",
    title: normalizedTitle,
    icon: input.icon ?? null,
    docStatus: input.docStatus ?? null,
    slug:
      input.slug !== undefined
        ? assertExplicitDocumentSlugAvailableSync(ctx.sqlite, workspaceId, input.spaceId, input.slug)
        : computeAutoDocumentSlugSync(
            ctx.sqlite,
            workspaceId,
            input.spaceId,
            resolveCreateSlugSeed(docId, normalizedTitle, parsed),
            docId,
          ),
    dailyDate: input.dailyDate ?? null,
    visibility: options?.visibility ?? (isSystemSpaceId(input.spaceId) ? "system_hidden" : "user"),
    trustTier: options?.trustTier ?? "owner_authored",
    contentMarkdown,
    contentText: parsed.plainText,
    excerpt: parsed.excerpt,
    sourceUrl: input.sourceUrl ?? null,
    sourceMetaJson: mergeReadingMinutesIntoSourceMetaJson(
      input.kind ?? "article",
      contentMarkdown,
      input.sourceMeta ? JSON.stringify(input.sourceMeta) : null,
    ),
    propertiesJson: input.properties ? JSON.stringify(input.properties) : null,
    pinned: input.pinned ?? false,
    unreadAgentUpdate: options?.unreadAgentUpdate ?? actorType === ACTOR_TYPES.byKey.Agent,
    lastEditedByType: actorType,
    ts,
  });
  upsertObjectRootSync(ctx.db, {
    workspaceId: asWorkspaceId(workspaceId),
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: docId,
    spaceId: asSpaceId(input.spaceId),
    trashedAt: null,
    title: row.title,
    summary: row.excerpt,
    icon: row.icon,
    trustTier: row.trustTier,
    visibility: row.visibility,
    ownerAttestedAt: row.ownerAttestedAt,
    ownerAttestedBy: row.ownerAttestedBy,
    ownerAttestedHash: row.ownerAttestedHash,
    version: row.version,
    createdAt: ts,
    updatedAt: ts,
  });
  ctx.db.insert(documents).values(row).run();
  const savedTags = replaceEntityTagsSync(ctx, {
    workspaceId,
    spaceId: input.spaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: docId,
    tags: [...(input.tags ?? []), ...parsed.inlineTags],
  });
  return finalizeCreatedDocumentSync(ctx, {
    workspaceId,
    row,
    tags: savedTags,
    changeSummary: options?.changeSummary ?? "Initial version",
    actorType,
    actorId: options?.actorId ?? null,
    outlineSnapshotJson: input.kind === DOCUMENT_KINDS.byKey.Outline ? "[]" : null,
    batchId: options?.batchId ?? null,
    executionMode: options?.executionMode ?? "autonomous",
    extractedWikilinks: parsed.wikilinks,
  });
}
