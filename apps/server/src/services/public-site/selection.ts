import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  evaluateViewQueryOnDocuments,
  fnv1a32,
  InkadeError,
  isDocumentSavedView,
  isSystemInternalDocument,
  parseMarkdownWithFrontmatter,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type OutlineNode,
  type PropertyFieldDefinition,
  type PublicSite,
  type PublicSiteBacklinkRef,
  type PublicSiteDocDetail,
  type PublicSiteDocSummary,
  type PublicSiteSpaceInfo,
  type SavedViewFilter,
  type Space,
} from "@inkade/core";
import type { EntityPropertyRepo } from "@inkade/db";
import { collectSpaceSubtreeIds } from "../../lib/space-tree-utils.ts";
import {
  degradeArtifactBlocksInMarkdown,
  evaluateEmbeddedInkadeViews,
  extractValidInkadeViewBlocks,
  indexSpaceSchemaFields,
  mergeSpacePropertySchemaFields,
  rewritePublicAttachmentUrls,
  sanitizePublicDocumentProperties,
} from "../public-view-renderer.ts";
import {
  toPublicMeta,
  type GardenDocsSelection,
  type PublicSiteCacheSet,
  type PublicSiteServiceRepos,
  type ResolvedGardenContext,
} from "./types.ts";

/** How many recent/pinned summaries back the cheap garden-selection invalidation key. */
const GARDEN_SELECTION_SAMPLE_SIZE = 50;

function matchesSavedViewFilter(
  doc: DocumentSummary,
  filter: SavedViewFilter,
  allSpaces: readonly Space[],
  allSchemaFields: readonly PropertyFieldDefinition[],
): boolean {
  const matchingSpaceIds = filter.spaceId
    ? collectSpaceSubtreeIds(filter.spaceId, allSpaces, { excludeArchived: true })
    : null;
  const evaluated = evaluateViewQueryOnDocuments(
    [doc],
    allSchemaFields,
    {
      spaceId: filter.spaceId,
      kind: filter.kind,
      tag: filter.tag,
      pinnedOnly: filter.pinnedOnly,
      unreadOnly: filter.unreadOnly,
      query: filter.query,
      filter: filter.propertyFilter,
      limit: 1,
      offset: 0,
    },
    { matchingSpaceIds },
  );
  if (evaluated.totalCount > 0) return true;
  if (filter.query && filter.query.trim()) {
    const q = filter.query.trim().toLowerCase();
    return (
      doc.title.toLowerCase().includes(q) ||
      doc.excerpt.toLowerCase().includes(q)
    );
  }
  return false;
}

export async function selectGardenDocsOp(
  repos: PublicSiteServiceRepos,
  site: PublicSite,
): Promise<GardenDocsSelection> {
  const allSpaces = await repos.spaceRepo.listSpaces(site.workspaceId, {
    includeArchived: false,
  });
  const activeSpaces = allSpaces.filter((s) => s.archivedAt === null);

  let schemas: Awaited<ReturnType<EntityPropertyRepo["listPropertySchemas"]>> | null = null;
  let matchingDocs: DocumentSummary[] = [];

  if (site.sourceType === "space") {
    const targetSpaceExists = activeSpaces.some((s) => s.id === site.sourceId);
    if (targetSpaceExists) {
      const spaceIds = collectSpaceSubtreeIds(asSpaceId(site.sourceId), activeSpaces, {
        excludeArchived: true,
      });
      const spaceDocs = await repos.documentRepo.listDocumentSummaries(site.workspaceId, {
        spaceIds: [...spaceIds],
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      });
      matchingDocs = spaceDocs.filter(
        (doc) =>
          doc.trashedAt === null &&
          !isSystemInternalDocument(doc) &&
          spaceIds.has(doc.spaceId),
      );
    }
  } else {
    const [loadedSchemas, workspaceDocs, savedView] = await Promise.all([
      repos.entityPropertyRepo.listPropertySchemas(site.workspaceId, "document"),
      repos.documentRepo.listDocumentSummaries(site.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      }),
      repos.savedViewRepo.getSavedViewById(site.workspaceId, site.sourceId),
    ]);
    schemas = loadedSchemas;
    if (savedView && isDocumentSavedView(savedView)) {
      const allSchemaFields = loadedSchemas.flatMap((s) => s.fields);
      matchingDocs = workspaceDocs.filter(
        (doc) =>
          doc.trashedAt === null &&
          !isSystemInternalDocument(doc) &&
          matchesSavedViewFilter(doc, savedView.filter, activeSpaces, allSchemaFields),
      );
    }
  }

  matchingDocs.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title),
  );

  let maxUpdatedAt = "";
  let versionSum = 0;
  let docsDigest = 0x811c9dc5;
  for (const doc of matchingDocs) {
    if (doc.updatedAt > maxUpdatedAt) {
      maxUpdatedAt = doc.updatedAt;
    }
    versionSum += doc.version;
    docsDigest = (docsDigest ^ fnv1a32(`${doc.id}:${doc.version}:${doc.updatedAt}`)) >>> 0;
  }
  let spaceDigest = 0x811c9dc5;
  for (const space of activeSpaces) {
    spaceDigest = (spaceDigest ^ fnv1a32(`${space.id}:${space.name}:${space.slug}:${space.updatedAt}`)) >>> 0;
  }
  const docsWatermark = `${matchingDocs.length}:${maxUpdatedAt}:${versionSum}:${docsDigest.toString(36)}:${spaceDigest.toString(36)}`;

  return {
    activeSpaces,
    schemas,
    matchingDocs,
    docsWatermark,
  };
}

/**
 * Cheap invalidation index for a garden's document selection. It samples only the most recently
 * updated (and pinned) summaries plus a table-wide count and the active-space digest, so a warm
 * garden never materializes the full summary set, let alone document bodies.
 *
 * An edit always stamps `updatedAt = now`, which moves the document into this sample (the only way
 * to fall outside it is a workspace with more than 50 pinned documents). Trash/restore changes the
 * count, and space renames change the digest.
 */
async function computeGardenSelectionIndexKey(
  repos: PublicSiteServiceRepos,
  site: PublicSite,
): Promise<string> {
  const [spaces, recentDocs, docCount] = await Promise.all([
    repos.spaceRepo.listSpaces(site.workspaceId, { includeArchived: false }),
    repos.documentRepo.listDocumentSummaries(site.workspaceId, {
      includeTrashed: false,
      includeSystem: false,
      limit: GARDEN_SELECTION_SAMPLE_SIZE,
    }),
    repos.documentRepo.countDocumentSummaries(site.workspaceId, {
      includeTrashed: false,
      includeSystem: false,
    }),
  ]);

  let maxUpdatedAt = "";
  let versionSum = 0;
  let docsDigest = 0x811c9dc5;
  for (const doc of recentDocs) {
    if (doc.updatedAt > maxUpdatedAt) maxUpdatedAt = doc.updatedAt;
    versionSum += doc.version;
    docsDigest = (docsDigest ^ fnv1a32(`${doc.id}:${doc.version}:${doc.updatedAt}`)) >>> 0;
  }

  let spaceDigest = 0x811c9dc5;
  for (const space of spaces) {
    spaceDigest =
      (spaceDigest ^ fnv1a32(`${space.id}:${space.name}:${space.slug}:${space.updatedAt}`)) >>> 0;
  }

  return [
    site.updatedAt,
    site.enabled ? "1" : "0",
    docCount,
    recentDocs.length,
    maxUpdatedAt,
    versionSum,
    docsDigest.toString(36),
    spaceDigest.toString(36),
  ].join(":");
}

/**
 * Cache-aware selection: a warm garden resolves its documents without any full-table scan, and a
 * cold one pays the scan exactly once per change to the cheap index key.
 */
export async function selectGardenDocsCachedOp(
  repos: PublicSiteServiceRepos,
  caches: Pick<PublicSiteCacheSet, "selectionCache">,
  site: PublicSite,
): Promise<GardenDocsSelection> {
  const indexKey = await computeGardenSelectionIndexKey(repos, site);
  const cacheKey = `selection:${site.id}:${indexKey}`;
  const cached = caches.selectionCache.get(cacheKey)?.value;
  if (cached) return cached;
  const selection = await selectGardenDocsOp(repos, site);
  caches.selectionCache.set(cacheKey, { siteId: site.id, value: selection });
  return selection;
}

export async function resolveGardenContextOp(
  repos: PublicSiteServiceRepos,
  site: PublicSite,
  preselected?: GardenDocsSelection,
): Promise<ResolvedGardenContext> {
  const meta = toPublicMeta(site);
  const allowedFieldSet = new Set(meta.exposedFields);
  const selection = preselected ?? (await selectGardenDocsOp(repos, site));
  const activeSpaces = selection.activeSpaces;
  const schemas =
    selection.schemas ??
    (await repos.entityPropertyRepo.listPropertySchemas(site.workspaceId, "document"));
  const matchingDocs = selection.matchingDocs;

  const schemaBySpaceId = indexSpaceSchemaFields(schemas);

  const visibleSpaceIds = new Set(matchingDocs.map((d) => d.spaceId));
  if (site.sourceType === "space") {
    for (const sid of collectSpaceSubtreeIds(asSpaceId(site.sourceId), activeSpaces, {
      excludeArchived: true,
    })) {
      visibleSpaceIds.add(sid);
    }
  }
  const exposedSpaces: PublicSiteSpaceInfo[] = activeSpaces
    .filter((space) => visibleSpaceIds.has(space.id))
    .map((space) => ({
      id: space.id,
      parentId: space.parentId && visibleSpaceIds.has(space.parentId) ? space.parentId : null,
      name: space.name,
      slug: space.slug,
    }));

  const schemaFields = mergeSpacePropertySchemaFields(
    schemaBySpaceId,
    visibleSpaceIds,
    allowedFieldSet,
  );

  const sanitizedSummaryDocs: DocumentSummary[] = [];
  const visibleSummaries: PublicSiteDocSummary[] = matchingDocs.map((doc) => {
    const safeProps = sanitizePublicDocumentProperties(doc.properties, allowedFieldSet);
    const { triage: _omitTriage, ...docWithoutTriage } = doc;
    const resolvedTitle = resolveDocumentDisplayTitle(doc);
    sanitizedSummaryDocs.push({
      ...docWithoutTriage,
      title: resolvedTitle,
      properties: safeProps,
      pinned: false,
      unreadAgentUpdate: false,
    });
    return {
      id: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      slug: doc.slug,
      title: resolvedTitle,
      tags: doc.tags,
      excerpt: doc.excerpt,
      sourceUrl: doc.sourceUrl,
      properties: safeProps,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  });

  return {
    site,
    meta,
    spaces: exposedSpaces,
    schemaFields,
    visibleDocs: matchingDocs,
    visibleSummaries,
    sanitizedSummaryDocs,
  };
}

export async function resolvePublicDocDetailOp(
  repos: PublicSiteServiceRepos,
  ctx: ResolvedGardenContext,
  docSummary: DocumentSummary,
): Promise<{
  readonly detail: PublicSiteDocDetail;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
}> {
  const doc = await repos.documentRepo.getDocumentById(ctx.site.workspaceId, docSummary.id);
  if (!doc || doc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${docSummary.id}" not found`);
  }
  const visibleById = new Map(ctx.visibleSummaries.map((d) => [d.id, d]));
  const allowedFieldSet = new Set(ctx.meta.exposedFields);
  const { bodyMarkdown: rawBodyMarkdown } = parseMarkdownWithFrontmatter(doc.contentMarkdown);
  const buildPublicSiteAttachmentUrl = (attachmentId: string): string =>
    `/api/v1/public/sites/${encodeURIComponent(ctx.meta.slug)}/docs/${encodeURIComponent(doc.slug)}/attachments/${encodeURIComponent(attachmentId)}`;
  const degradedBodyMarkdown = await degradeArtifactBlocksInMarkdown(
    repos.attachmentRepo,
    ctx.site.workspaceId,
    doc.id,
    rawBodyMarkdown,
  );
  const bodyMarkdown = rewritePublicAttachmentUrls(
    degradedBodyMarkdown,
    buildPublicSiteAttachmentUrl,
  );

  const [rawOutlineNodes, rawBacklinks] = await Promise.all([
    doc.kind === "outline" ? repos.outlineRepo.listOutlineNodes(doc.id) : Promise.resolve(undefined),
    repos.entityLinkRepo.listBacklinks(ctx.site.workspaceId, "document", doc.id),
  ]);
  const outlineNodes = rawOutlineNodes?.map((node) => ({
    ...node,
    contentMarkdown: rewritePublicAttachmentUrls(node.contentMarkdown, buildPublicSiteAttachmentUrl),
    noteMarkdown:
      node.noteMarkdown !== undefined
        ? rewritePublicAttachmentUrls(node.noteMarkdown, buildPublicSiteAttachmentUrl)
        : undefined,
  }));

  const backlinkSeen = new Set<DocumentId>();
  const backlinks: PublicSiteBacklinkRef[] = [];
  for (const link of rawBacklinks) {
    const srcDocId =
      link.srcType === "document"
        ? asDocumentId(link.srcId)
        : link.srcType === "outline_node"
          ? await repos.outlineRepo.findDocumentIdByNodeId(ctx.site.workspaceId, asOutlineNodeId(link.srcId))
          : null;
    if (!srcDocId) continue;
    const src = visibleById.get(srcDocId);
    if (!src || src.id === doc.id || backlinkSeen.has(src.id)) continue;
    backlinkSeen.add(src.id);
    backlinks.push({ id: src.id, slug: src.slug, title: resolveDocumentDisplayTitle(src), excerpt: src.excerpt });
  }

  const validBlocks = extractValidInkadeViewBlocks(bodyMarkdown);
  const embeddedViews = evaluateEmbeddedInkadeViews({
    blocks: validBlocks,
    docs: ctx.sanitizedSummaryDocs,
    resolveSchemaFields: () => ctx.schemaFields,
  });

  const detail: PublicSiteDocDetail = {
    id: doc.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    slug: doc.slug,
    title: resolveDocumentDisplayTitle(doc),
    tags: doc.tags,
    excerpt: doc.excerpt,
    sourceUrl: doc.sourceUrl,
    properties: sanitizePublicDocumentProperties(doc.properties, allowedFieldSet),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    contentMarkdown: bodyMarkdown,
    ...(outlineNodes ? { outlineNodes } : {}),
    backlinks,
    ...(embeddedViews ? { embeddedViews } : {}),
  };

  return { detail, outlineNodes };
}
