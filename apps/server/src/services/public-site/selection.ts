import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  evaluateViewQueryOnDocuments,
  extractExcerpt,
  FILTER_RULE_OPERATORS,
  fnv1a32,
  InkadeError,
  isDocumentSavedView,
  isSystemInternalDocument,
  markdownToPlainText,
  parseMarkdownWithFrontmatter,
  PUBLIC_SITE_SOURCE_TYPES,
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
  type SavedViewFilterRule,
  type Space,
} from "@inkade/core";
import { collectSpaceSubtreeIds } from "../../lib/space-tree-utils.ts";
import {
  buildPublicWikilinkKeySet,
  degradeArtifactBlocksInMarkdown,
  evaluateEmbeddedInkadeViews,
  excerptMayLeakPrivateKey,
  extractValidInkadeViewBlocks,
  indexSpaceSchemaFields,
  mergeSpacePropertySchemaFields,
  rewritePublicAttachmentUrls,
  sanitizePublicDocumentProperties,
  sanitizePublicWikilinksInText,
  type PublicWikilinkKeySet,
} from "../public-view-renderer.ts";
import {
  resolvePublicBasePath,
  toPublicMeta,
  type GardenDocsSelection,
  type PublicSiteCacheSet,
  type PublicSiteServiceKernel,
  type ResolvedGardenContext,
} from "./types.ts";

/** How many recent/pinned summaries back the cheap garden-selection invalidation key. */
const GARDEN_SELECTION_SAMPLE_SIZE = 50;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Wikilink key sets are cached alongside the `selectionCache` entry object and invalidated whenever
 * a new selection is computed (its `docsWatermark` includes the full workspace-summary digest).
 */
const wikilinkKeySetBySelection = new WeakMap<GardenDocsSelection, PublicWikilinkKeySet>();

function normalizeRuleLookupValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim().toLowerCase();
  if (typeof value === "number" || typeof value === "boolean") return String(value).toLowerCase();
  return "";
}

function readSavedViewRuleFieldValue(doc: DocumentSummary, dimId: string): unknown {
  switch (dimId) {
    case "kind":
      return doc.kind;
    case "space":
    case "spaceId":
      return doc.spaceId;
    case "title":
      return doc.title;
    case "slug":
      return doc.slug;
    case "dailyDate":
      return doc.dailyDate;
    case "sourceUrl":
      return doc.sourceUrl;
    case "createdAt":
      return doc.createdAt;
    case "updatedAt":
      return doc.updatedAt;
    default:
      return doc.properties?.[dimId];
  }
}

function matchesSavedViewRuleValue(actual: unknown, values: readonly string[]): boolean {
  const wanted = values.map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (wanted.length === 0) return false;
  if (Array.isArray(actual)) {
    return actual.some((item) =>
      wanted.includes(normalizeRuleLookupValue(item)),
    );
  }
  return wanted.includes(normalizeRuleLookupValue(actual));
}

/** Evaluates one canonical filter rule strictly; unknown or malformed rules fail closed. */
function matchesSavedViewRule(
  doc: DocumentSummary,
  rule: SavedViewFilterRule,
): boolean {
  const values = rule.values;
  if (!Array.isArray(values) || values.length === 0) return false;
  const operator = rule.operator;
  if (operator !== FILTER_RULE_OPERATORS.byKey.Is && operator !== FILTER_RULE_OPERATORS.byKey.IsAnyOf && operator !== FILTER_RULE_OPERATORS.byKey.IsNot) {
    return false;
  }
  let hit: boolean;
  switch (rule.dimId) {
    case "kind":
      hit = matchesSavedViewRuleValue(doc.kind, values);
      break;
    case "space":
    case "spaceId":
      hit = matchesSavedViewRuleValue(doc.spaceId, values);
      break;
    case "tag": {
      const wanted = values
        .map((value) => value.trim().replace(/^#/u, "").toLowerCase())
        .filter(Boolean);
      hit = doc.tags.some((tag) => {
        const normalized = tag.trim().toLowerCase();
        return wanted.some(
          (value) => normalized === value || normalized.startsWith(`${value}/`),
        );
      });
      break;
    }
    case "pinned":
      hit = matchesSavedViewRuleValue(doc.pinned ? "pinned" : "unpinned", values);
      break;
    case "unread": {
      const isUnread = doc.unreadAgentUpdate || doc.triage?.markedUnread === true;
      hit = matchesSavedViewRuleValue(isUnread ? "unread" : null, values);
      break;
    }
    case "ade":
      // Public gardens do not load ADE thread bindings; fail closed instead of silently widening.
      return false;
    default:
      hit = matchesSavedViewRuleValue(
        readSavedViewRuleFieldValue(doc, rule.dimId),
        values,
      );
      break;
  }
  return operator === FILTER_RULE_OPERATORS.byKey.IsNot ? !hit : hit;
}

function matchesSavedViewFilter(
  doc: DocumentSummary,
  filter: SavedViewFilter,
  activeSpaces: readonly Space[],
  allSchemaFields: readonly PropertyFieldDefinition[],
): boolean {
  if (filter.spaceId) {
    if (!activeSpaces.some((space) => space.id === filter.spaceId)) return false;
  }
  const matchingSpaceIds = filter.spaceId
    ? collectSpaceSubtreeIds(filter.spaceId, activeSpaces, { excludeArchived: true })
    : new Set(activeSpaces.map((space) => space.id));
  if (filter.spaceId && matchingSpaceIds.size === 0) return false;
  const rules = filter.rules ?? [];
  for (const rule of rules) {
    if (!matchesSavedViewRule(doc, rule)) return false;
  }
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
  return evaluated.totalCount > 0;
}

async function loadAllWorkspaceSummaries(
  kernel: PublicSiteServiceKernel,
  workspaceId: PublicSite["workspaceId"],
): Promise<readonly DocumentSummary[]> {
  return kernel.proseTree.listDocumentSummaries(workspaceId, {
    includeTrashed: true,
    includeSystem: true,
    limit: null,
  });
}

async function selectGardenDocsOp(
  kernel: PublicSiteServiceKernel,
  site: PublicSite,
): Promise<GardenDocsSelection> {
  const allSpaces = (await kernel.getCachedWorkspaceSpaces(site.workspaceId)).filter(
    (space) => space.archivedAt === null,
  );
  const activeSpaces = allSpaces;

  let schemas: GardenDocsSelection["schemas"] = null;
  let matchingDocs: DocumentSummary[] = [];
  const allWorkspaceDocs = await loadAllWorkspaceSummaries(kernel, site.workspaceId);

  if (site.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space) {
    const targetSpaceExists = activeSpaces.some((s) => s.id === site.sourceId);
    if (targetSpaceExists) {
      const spaceIds = collectSpaceSubtreeIds(asSpaceId(site.sourceId), activeSpaces, {
        excludeArchived: true,
      });
      const spaceDocs = await kernel.proseTree.listDocumentSummaries(site.workspaceId, {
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
    const [loadedSchemas, savedView] = await Promise.all([
      kernel.object.listPropertySchemas(site.workspaceId, "document"),
      kernel.object.getSavedViewById(site.workspaceId, site.sourceId),
    ]);
    schemas = loadedSchemas;
    if (savedView && isDocumentSavedView(savedView)) {
      const allSchemaFields = loadedSchemas.flatMap((s) => s.fields);
      const activeSpaceIds = new Set(activeSpaces.map((space) => space.id));
      matchingDocs = allWorkspaceDocs.filter(
        (doc) =>
          doc.trashedAt === null &&
          !isSystemInternalDocument(doc) &&
          activeSpaceIds.has(doc.spaceId) &&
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
  let workspaceDocsDigest = 0x811c9dc5;
  let workspaceVersionSum = 0;
  let workspaceMaxUpdatedAt = "";
  for (const doc of allWorkspaceDocs) {
    if (doc.updatedAt > workspaceMaxUpdatedAt) workspaceMaxUpdatedAt = doc.updatedAt;
    workspaceVersionSum += doc.version;
    workspaceDocsDigest =
      (workspaceDocsDigest ^ fnv1a32(`${doc.id}:${doc.version}:${doc.updatedAt}:${doc.title}:${doc.slug}`)) >>> 0;
  }
  let spaceDigest = 0x811c9dc5;
  for (const space of activeSpaces) {
    spaceDigest = (spaceDigest ^ fnv1a32(`${space.id}:${space.name}:${space.slug}:${space.updatedAt}`)) >>> 0;
  }
  const docsWatermark = [
    matchingDocs.length,
    maxUpdatedAt,
    versionSum,
    docsDigest.toString(36),
    spaceDigest.toString(36),
    allWorkspaceDocs.length,
    workspaceMaxUpdatedAt,
    workspaceVersionSum,
    workspaceDocsDigest.toString(36),
  ].join(":");

  const wikilinkKeySet = buildPublicWikilinkKeySet(matchingDocs, allWorkspaceDocs);
  let wikilinkKeySetBytes = 64;
  for (const key of wikilinkKeySet.publicDocKeys) wikilinkKeySetBytes += 32 + key.length * 2;
  for (const key of wikilinkKeySet.privateDocKeys) wikilinkKeySetBytes += 32 + key.length * 2;
  const selection: GardenDocsSelection = {
    activeSpaces,
    schemas,
    matchingDocs,
    docsWatermark,
    wikilinkKeySetBytes,
  };
  wikilinkKeySetBySelection.set(selection, wikilinkKeySet);
  return selection;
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
  kernel: PublicSiteServiceKernel,
  site: PublicSite,
): Promise<string> {
  const [allSpaces, recentDocs, docCount, savedView] = await Promise.all([
    kernel.getCachedWorkspaceSpaces(site.workspaceId),
    kernel.proseTree.listDocumentSummaries(site.workspaceId, {
      includeTrashed: false,
      includeSystem: false,
      limit: GARDEN_SELECTION_SAMPLE_SIZE,
    }),
    kernel.proseTree.countDocumentSummaries(site.workspaceId, {
      includeTrashed: false,
      includeSystem: false,
    }),
    site.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.SavedView
      ? kernel.object.getSavedViewById(site.workspaceId, site.sourceId)
      : Promise.resolve(null),
  ]);
  const spaces = allSpaces.filter((space) => space.archivedAt === null);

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

  const savedViewFingerprint =
    site.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.SavedView
      ? savedView && isDocumentSavedView(savedView)
        ? `${savedView.updatedAt}:${fnv1a32(JSON.stringify(savedView.filter)).toString(36)}`
        : "missing"
      : "space";

  return [
    site.updatedAt,
    site.enabled ? "1" : "0",
    docCount,
    recentDocs.length,
    maxUpdatedAt,
    versionSum,
    docsDigest.toString(36),
    spaceDigest.toString(36),
    savedViewFingerprint,
  ].join(":");
}

/**
 * Cache-aware selection: a warm garden resolves its documents without any full-table scan, and a
 * cold one pays the scan exactly once per change to the cheap index key.
 */
export async function selectGardenDocsCachedOp(
  kernel: PublicSiteServiceKernel,
  caches: Pick<PublicSiteCacheSet, "selectionCache">,
  site: PublicSite,
): Promise<GardenDocsSelection> {
  const indexKey = await computeGardenSelectionIndexKey(kernel, site);
  const cacheKey = `selection:${site.id}:${indexKey}`;
  const cached = caches.selectionCache.get(cacheKey)?.value;
  if (cached) return cached;
  const selection = await selectGardenDocsOp(kernel, site);
  caches.selectionCache.set(cacheKey, { siteId: site.id, value: selection });
  return selection;
}

export async function resolveGardenContextOp(
  kernel: PublicSiteServiceKernel,
  site: PublicSite,
  preselected?: GardenDocsSelection,
): Promise<ResolvedGardenContext> {
  const meta = toPublicMeta(site);
  const allowedFieldSet = new Set(meta.exposedFields);
  const selection = preselected ?? (await selectGardenDocsOp(kernel, site));
  const activeSpaces = selection.activeSpaces;
  const schemas =
    selection.schemas ??
    (await kernel.object.listPropertySchemas(site.workspaceId, "document"));
  const matchingDocs = selection.matchingDocs;

  const schemaBySpaceId = indexSpaceSchemaFields(schemas);

  const visibleSpaceIds = new Set(matchingDocs.map((d) => d.spaceId));
  if (site.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space) {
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

  let wikilinkKeySet = wikilinkKeySetBySelection.get(selection);
  if (wikilinkKeySet === undefined) {
    const allWorkspaceDocs = await loadAllWorkspaceSummaries(kernel, site.workspaceId);
    wikilinkKeySet = buildPublicWikilinkKeySet(matchingDocs, allWorkspaceDocs);
    wikilinkKeySetBySelection.set(selection, wikilinkKeySet);
  }

  const mappedSummaries = await mapWithConcurrency(matchingDocs, 2, async (doc) => {
    const safeProps = sanitizePublicDocumentProperties(doc.properties, allowedFieldSet);
    const resolvedTitle = resolveDocumentDisplayTitle(doc);
    let safeExcerpt = doc.excerpt;
    if (excerptMayLeakPrivateKey(doc.excerpt, wikilinkKeySet)) {
      const fullDoc = await kernel.proseTree.getDocumentById(site.workspaceId, doc.id);
      if (fullDoc) {
        const { bodyMarkdown } = parseMarkdownWithFrontmatter(fullDoc.contentMarkdown);
        const degraded = await degradeArtifactBlocksInMarkdown(
          kernel.blob,
          site.workspaceId,
          fullDoc.id,
          bodyMarkdown,
        );
        const sanitizedMd = sanitizePublicWikilinksInText(degraded, wikilinkKeySet, {
          preservePublicWikilink: false,
        });
        safeExcerpt = extractExcerpt(sanitizedMd);
      } else {
        safeExcerpt = "";
      }
    }
    return {
      sanitized: {
        ...doc,
        triage: null,
        title: resolvedTitle,
        excerpt: safeExcerpt,
        properties: safeProps,
        pinned: false,
        unreadAgentUpdate: false,
      } satisfies DocumentSummary,
      visible: {
        id: doc.id,
        spaceId: doc.spaceId,
        kind: doc.kind,
        slug: doc.slug,
        title: resolvedTitle,
        tags: doc.tags,
        excerpt: safeExcerpt,
        sourceUrl: doc.sourceUrl ?? undefined,
        properties: safeProps,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      } satisfies PublicSiteDocSummary,
    };
  });
  const sanitizedSummaryDocs: DocumentSummary[] = mappedSummaries.map((item) => item.sanitized);
  const visibleSummaries: PublicSiteDocSummary[] = mappedSummaries.map((item) => item.visible);

  return {
    site,
    meta,
    spaces: exposedSpaces,
    schemaFields,
    visibleDocs: matchingDocs,
    visibleSummaries,
    sanitizedSummaryDocs,
    wikilinkKeySet,
  };
}

export async function resolvePublicDocDetailOp(
  kernel: PublicSiteServiceKernel,
  ctx: ResolvedGardenContext,
  docSummary: DocumentSummary,
  options?: { readonly basePath?: string | null | undefined },
): Promise<{
  readonly detail: PublicSiteDocDetail;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
}> {
  const doc = await kernel.proseTree.getDocumentById(ctx.site.workspaceId, docSummary.id);
  if (!doc || doc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${docSummary.id}" not found`);
  }
  const visibleById = new Map(ctx.visibleSummaries.map((d) => [d.id, d]));
  const allowedFieldSet = new Set(ctx.meta.exposedFields);
  const { bodyMarkdown: rawBodyMarkdown } = parseMarkdownWithFrontmatter(doc.contentMarkdown);
  const basePath = resolvePublicBasePath(options?.basePath);
  const buildPublicSiteAttachmentUrl = (attachmentId: string): string =>
    `${basePath}/api/v1/public/sites/${encodeURIComponent(ctx.meta.slug)}/docs/${encodeURIComponent(doc.slug)}/attachments/${encodeURIComponent(attachmentId)}`;
  const degradedBodyMarkdown = await degradeArtifactBlocksInMarkdown(
    kernel.blob,
    ctx.site.workspaceId,
    doc.id,
    rawBodyMarkdown,
  );
  const sanitizedBodyMarkdown = sanitizePublicWikilinksInText(
    degradedBodyMarkdown,
    ctx.wikilinkKeySet,
    { preservePublicWikilink: true },
  );
  const bodyMarkdown = rewritePublicAttachmentUrls(
    sanitizedBodyMarkdown,
    buildPublicSiteAttachmentUrl,
  );

  const [rawOutlineNodes, rawBacklinks] = await Promise.all([
    doc.kind === DOCUMENT_KINDS.byKey.Outline ? kernel.proseTree.listOutlineNodes(doc.id) : Promise.resolve(undefined),
    kernel.object.listBacklinks(ctx.site.workspaceId, "document", doc.id),
  ]);
  const outlineNodes = rawOutlineNodes
    ?.filter((node) => node.deletedAt === null)
    .map((node) => {
      const safeContentMarkdown = rewritePublicAttachmentUrls(
        sanitizePublicWikilinksInText(node.contentMarkdown, ctx.wikilinkKeySet, {
          preservePublicWikilink: true,
        }),
        buildPublicSiteAttachmentUrl,
      );
      const safeNoteMarkdown = rewritePublicAttachmentUrls(
        sanitizePublicWikilinksInText(node.noteMarkdown, ctx.wikilinkKeySet, {
          preservePublicWikilink: true,
        }),
        buildPublicSiteAttachmentUrl,
      );
      const safeContentText = markdownToPlainText(
        sanitizePublicWikilinksInText(node.contentMarkdown, ctx.wikilinkKeySet, {
          preservePublicWikilink: false,
        }),
      );
      const safeNoteText = markdownToPlainText(
        sanitizePublicWikilinksInText(node.noteMarkdown, ctx.wikilinkKeySet, {
          preservePublicWikilink: false,
        }),
      );
      return {
        id: node.id,
        documentId: node.documentId,
        parentNodeId: node.parentNodeId,
        orderKey: node.orderKey,
        contentMarkdown: safeContentMarkdown,
        contentText: safeContentText,
        noteMarkdown: safeNoteMarkdown,
        noteText: safeNoteText,
        checked: node.checked,
        collapsed: node.collapsed,
        authorType: node.authorType,
        authorId: null,
        sourceBindingId: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        deletedAt: null,
      };
    });

  const backlinkSeen = new Set<DocumentId>();
  const backlinks: PublicSiteBacklinkRef[] = [];
  for (const link of rawBacklinks) {
    const srcDocId =
      link.srcType === CORE_ENTITY_TYPES.byKey.Document
        ? asDocumentId(link.srcId)
        : link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode
          ? await kernel.proseTree.findDocumentIdByNodeId(
              ctx.site.workspaceId,
              asOutlineNodeId(link.srcId),
            )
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

  const safeExcerpt = extractExcerpt(
    sanitizePublicWikilinksInText(degradedBodyMarkdown, ctx.wikilinkKeySet, {
      preservePublicWikilink: false,
    }),
  );

  const detail: PublicSiteDocDetail = {
    id: doc.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    slug: doc.slug,
    title: resolveDocumentDisplayTitle(doc),
    tags: doc.tags,
    excerpt: safeExcerpt,
    sourceUrl: doc.sourceUrl ?? undefined,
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

export { selectGardenDocsOp };

/**
 * Counts unique active non-comment attachments bound to a set of documents (document asset rows,
 * direct document bindings, and active outline-node bindings).
 */
export async function countPublicSiteAttachmentsOp(
  kernel: PublicSiteServiceKernel,
  workspaceId: PublicSite["workspaceId"],
  docs: readonly DocumentSummary[],
): Promise<number> {
  const uniqueBlobIds = new Set<string>();
  for (const doc of docs) {
    const [asset, direct] = await Promise.all([
      kernel.blob.getDocumentAssetByDocumentId(workspaceId, doc.id),
      kernel.blob.listObjectBlobs(workspaceId, "document", doc.id, { sourceRefId: "" }),
    ]);
    if (asset?.attachmentId) uniqueBlobIds.add(asset.attachmentId);
    for (const binding of direct) uniqueBlobIds.add(binding.blobId);
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
      const nodes = await kernel.proseTree.listOutlineNodes(doc.id);
      for (const node of nodes) {
        if (node.deletedAt !== null) continue;
        const bound = await kernel.blob.listObjectBlobs(workspaceId, "outline_node", node.id, {
          sourceRefId: "",
        });
        for (const binding of bound) uniqueBlobIds.add(binding.blobId);
      }
    }
  }
  return uniqueBlobIds.size;
}
