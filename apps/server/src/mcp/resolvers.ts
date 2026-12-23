import {
  asDocumentId,
  asSpaceId,
  ID_PREFIXES,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  isPrefixedId,
  normalizeDocumentSlug,
  slugifyTitle,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { VerifiedParsedDocument } from "../services/document-service.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";
import { buildSpacePathIndex } from "../lib/space-tree-utils.ts";

/**
 * Resolves a semantic Space reference (`spc_*`, slug, or slash path like `research/01-board`)
 * strictly within the caller's authorized TokenScope.
 */
export async function resolveSpaceRefForMcp(
  services: InkadeServices,
  principal: Principal,
  rawRef: string,
): Promise<SpaceId> {
  const trimmed = rawRef.trim();
  if (!trimmed) {
    throw new InkadeError("VALIDATION_ERROR", "Space reference must not be empty");
  }
  if (isPrefixedId(ID_PREFIXES.space, trimmed)) {
    return asSpaceId(trimmed);
  }

  const visibleSpaces = await services.space.listSpaces(principal, { includeArchived: false });
  const pathById = buildSpacePathIndex(visibleSpaces);
  const normalized = trimmed.replace(/^\/+|\/+$/g, "").toLowerCase();

  // 1. Exact slash path match (by slug path or display name path)
  const byId = new Map<SpaceId, Space>(visibleSpaces.map((s) => [s.id, s]));
  const namePathOf = (space: Space): string => {
    const parts: string[] = [];
    const seen = new Set<SpaceId>();
    let cursor: Space | undefined = space;
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      parts.unshift(cursor.name.trim().toLowerCase());
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return parts.join("/");
  };

  for (const space of visibleSpaces) {
    if ((pathById.get(space.id) ?? "").toLowerCase() === normalized) {
      return space.id;
    }
    if (namePathOf(space) === normalized) {
      return space.id;
    }
  }

  // 2. Exact slug match
  const slugMatches = visibleSpaces.filter((s) => s.slug.toLowerCase() === normalized);
  if (slugMatches.length === 1 && slugMatches[0]) {
    return slugMatches[0].id;
  }
  if (slugMatches.length > 1) {
    throw new InkadeError(
      "CONFLICT",
      `Ambiguous space slug "${trimmed}". Disambiguate using full path or spc_* ID from list_spaces.`,
    );
  }

  // 3. Exact display name match
  const nameMatches = visibleSpaces.filter((s) => s.name.trim().toLowerCase() === normalized);
  if (nameMatches.length === 1 && nameMatches[0]) {
    return nameMatches[0].id;
  }
  if (nameMatches.length > 1) {
    throw new InkadeError(
      "CONFLICT",
      `Ambiguous space name "${trimmed}". Disambiguate using full path or spc_* ID from list_spaces.`,
    );
  }

  throw new InkadeError(
    "NOT_FOUND",
    `Space "${trimmed}" not found within your authorized TokenScope.`,
  );
}

/**
 * Resolves a semantic Document reference (`doc_*`, `spaceRef/docSlug`, or unique `docSlug`)
 * strictly within the caller's authorized TokenScope.
 */
export async function resolveDocumentRefForMcp(
  services: InkadeServices,
  principal: Principal,
  rawRef: string,
): Promise<DocumentId> {
  const trimmed = rawRef.trim();
  if (!trimmed) {
    throw new InkadeError("VALIDATION_ERROR", "Document reference must not be empty");
  }
  if (isPrefixedId(ID_PREFIXES.document, trimmed)) {
    return asDocumentId(trimmed);
  }

  const normalized = trimmed.replace(/^\/+|\/+$/g, "");
  const lastSlash = normalized.lastIndexOf("/");
  let spaceId: SpaceId | undefined;
  let docSlug = normalized;

  if (lastSlash > 0) {
    const spacePart = normalized.slice(0, lastSlash);
    docSlug = normalized.slice(lastSlash + 1);
    spaceId = await resolveSpaceRefForMcp(services, principal, spacePart);
  }

  const exactMatches = await services.document.findActiveDocumentsBySlug(
    principal,
    docSlug,
    spaceId,
  );

  if (exactMatches.length === 1 && exactMatches[0]) {
    return exactMatches[0].id;
  }
  if (exactMatches.length > 1) {
    throw new InkadeError(
      "CONFLICT",
      `Ambiguous document slug "${docSlug}" matched ${exactMatches.length} docs. Pass "spaceSlug/${docSlug}" or an explicit doc_* ID.`,
    );
  }

  throw new InkadeError(
    "NOT_FOUND",
    `Document "${trimmed}" not found within your authorized TokenScope.`,
  );
}

export interface EnsureSpacePathArgs {
  readonly path: readonly string[];
  readonly parentId?: string | null | undefined;
  readonly slug?: string | undefined;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly defaultKind?: DocumentKind | undefined;
  readonly guidanceDocId?: DocumentRecord["id"] | null | undefined;
  readonly sortOrder?: number | undefined;
}

/**
 * Idempotently ensures a 1-to-N level Space hierarchy exists, strictly enforcing
 * SpaceService write scope checks at every newly created level.
 */
export async function executeEnsureSpacePath(
  services: InkadeServices,
  principal: Principal,
  args: EnsureSpacePathArgs,
  ctx?: ExecutionContext,
): Promise<{
  readonly leafSpace: Space;
  readonly spaces: readonly Space[];
  readonly allVisibleSpaces: readonly Space[];
  readonly createdCount: number;
}> {
  let currentParentId: SpaceId | null = null;
  if (args.parentId !== undefined && args.parentId !== null) {
    currentParentId = await resolveSpaceRefForMcp(services, principal, args.parentId);
  }

  let visibleSpaces = await services.space.listSpaces(principal, { includeArchived: false });
  const chain: Space[] = [];
  let createdCount = 0;

  for (let idx = 0; idx < args.path.length; idx += 1) {
    const rawSegment = args.path[idx];
    if (rawSegment === undefined) continue;
    const segmentName = rawSegment.trim();
    const isLeaf = idx === args.path.length - 1;
    const segmentLower = segmentName.toLowerCase();
    const segmentSlug = (isLeaf && args.slug ? args.slug : slugifyTitle(segmentName)).toLowerCase();

    const existing = visibleSpaces.find(
      (space) =>
        space.parentId === currentParentId &&
        (space.name.trim().toLowerCase() === segmentLower ||
          space.slug.toLowerCase() === segmentSlug ||
          space.slug.toLowerCase() === segmentLower),
    );

    if (existing) {
      chain.push(existing);
      currentParentId = existing.id;
      continue;
    }

    const created = await services.space.createSpace(
      principal,
      {
        parentId: currentParentId,
        name: segmentName,
        ...(isLeaf && args.slug ? { slug: args.slug } : {}),
        ...(isLeaf && args.icon ? { icon: args.icon } : {}),
        ...(isLeaf && args.color ? { color: args.color } : {}),
        ...(args.defaultKind ? { defaultKind: args.defaultKind } : {}),
        ...(isLeaf && args.guidanceDocId !== undefined
          ? { guidanceDocId: args.guidanceDocId }
          : {}),
        ...(isLeaf && args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
      },
      ctx,
    );

    chain.push(created);
    visibleSpaces = [...visibleSpaces, created];
    currentParentId = created.id;
    createdCount += 1;
  }

  const leafSpace = chain[chain.length - 1];
  if (!leafSpace) {
    throw new InkadeError("VALIDATION_ERROR", "Space path must contain at least one segment");
  }
  return {
    leafSpace,
    spaces: chain,
    allVisibleSpaces: visibleSpaces,
    createdCount,
  };
}

export interface UpsertDocumentArgs {
  readonly documentId?: DocumentId | undefined;
  readonly spaceId?: string | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly title?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentRecord["docStatus"] | undefined;
  readonly slug?: string | undefined;
  readonly dailyDate?: string | null | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
  readonly changeSummary?: string | null | undefined;
  readonly syncBacklinks?: boolean | undefined;
}

function buildUpsertUpdatePatch(
  args: UpsertDocumentArgs,
  options: { readonly includeSpaceId: boolean; readonly includeSlug: boolean; readonly spaceId?: SpaceId | undefined },
) {
  return {
    ...(options.includeSpaceId && options.spaceId ? { spaceId: options.spaceId } : {}),
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.icon !== undefined ? { icon: args.icon } : {}),
    ...(args.docStatus !== undefined ? { docStatus: args.docStatus } : {}),
    ...(options.includeSlug && args.slug !== undefined ? { slug: args.slug } : {}),
    ...(args.contentMarkdown !== undefined ? { contentMarkdown: args.contentMarkdown } : {}),
    ...(args.tags !== undefined ? { tags: [...args.tags] } : {}),
    ...(args.sourceUrl !== undefined ? { sourceUrl: args.sourceUrl } : {}),
    ...(args.properties !== undefined ? { properties: args.properties } : {}),
    ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
    ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
    ...(args.changeSummary !== undefined ? { changeSummary: args.changeSummary } : {}),
    ...(args.syncBacklinks !== undefined ? { syncBacklinks: args.syncBacklinks } : {}),
  };
}

async function resolveDefaultDocumentKind(
  services: InkadeServices,
  principal: Principal,
  spaceId: SpaceId,
  explicitKind: DocumentKind | undefined,
): Promise<DocumentKind> {
  if (explicitKind) return explicitKind;
  const spaces = await services.space.listSpaces(principal, { includeArchived: false });
  const targetSpace = spaces.find((s) => s.id === spaceId);
  return targetSpace?.defaultKind ?? "article";
}

function buildUpsertCreateInput(
  args: UpsertDocumentArgs,
  spaceId: SpaceId,
  kind: DocumentKind,
  normalizedSlug: string | undefined,
) {
  return {
    spaceId,
    kind,
    title: args.title ?? "",
    ...(args.icon !== undefined ? { icon: args.icon } : {}),
    ...(args.docStatus !== undefined ? { docStatus: args.docStatus } : {}),
    ...(normalizedSlug !== undefined ? { slug: normalizedSlug } : {}),
    ...(args.dailyDate !== undefined ? { dailyDate: args.dailyDate } : {}),
    contentMarkdown: args.contentMarkdown ?? "",
    tags: args.tags ? [...args.tags] : [],
    ...(args.sourceUrl ? { sourceUrl: args.sourceUrl } : {}),
    ...(args.properties !== undefined ? { properties: args.properties } : {}),
    pinned: args.pinned ?? false,
  };
}

function isRetryableSlugConflict(err: unknown, normalizedSlug: string | undefined): boolean {
  return (
    normalizedSlug !== undefined &&
    isInkadeError(err) &&
    err.code === INKADE_ERROR_CODES.byKey.Conflict &&
    !err.message.toLowerCase().includes("daily outline")
  );
}

/**
 * Idempotently creates or updates a document:
 * 1. If `documentId` is given -> updates that document directly.
 * 2. Else resolves `spaceId` (required). If `slug` is given and matches an existing
 *    non-trashed doc in that Space -> updates it in place (`action: "updated"`).
 * 3. Otherwise creates a new document (`action: "created"`).
 */
export async function executeUpsertDocument(
  services: InkadeServices,
  principal: Principal,
  args: UpsertDocumentArgs,
  ctx: ExecutionContext,
  preparedMarkdown?: VerifiedParsedDocument,
): Promise<{ readonly action: "created" | "updated"; readonly document: DocumentRecord }> {
  const resolvedSpaceId = args.spaceId
    ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
    : undefined;

  if (args.documentId) {
    const patch = buildUpsertUpdatePatch(args, {
      includeSpaceId: true,
      includeSlug: true,
      spaceId: resolvedSpaceId,
    });
    const preparedUpdate = await services.document.prepareUpdateDocument(
      principal,
      args.documentId,
      patch,
      preparedMarkdown,
    );
    const document = await services.document.updateDocument(
      principal,
      args.documentId,
      patch,
      ctx,
      preparedMarkdown,
      preparedUpdate,
    );
    return { action: "updated", document };
  }

  if (!resolvedSpaceId) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Either `documentId` (for direct update) or `spaceId` (for create / slug upsert) is required.",
    );
  }

  const updateMatchedDocument = async (documentId: DocumentId) => {
    const patch = buildUpsertUpdatePatch(args, { includeSpaceId: false, includeSlug: false });
    const preparedUpdate = await services.document.prepareUpdateDocument(
      principal,
      documentId,
      patch,
      preparedMarkdown,
    );
    return services.document.updateDocument(
      principal,
      documentId,
      patch,
      ctx,
      preparedMarkdown,
      preparedUpdate,
    );
  };

  let normalizedSlug: string | undefined;
  if (args.slug !== undefined) {
    const parsedSlug = normalizeDocumentSlug(args.slug);
    if (parsedSlug === null) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Document slug must contain at least one URL-safe character",
      );
    }
    normalizedSlug = parsedSlug;
    const matched = await services.document.findActiveDocumentsBySlug(
      principal,
      normalizedSlug,
      resolvedSpaceId,
    );
    if (matched.length === 1 && matched[0]) {
      return { action: "updated", document: await updateMatchedDocument(matched[0].id) };
    }
    if (matched.length > 1) {
      throw new InkadeError("CONFLICT", "Document slug is already in use in this space");
    }
  }

  const effectiveKind = await resolveDefaultDocumentKind(services, principal, resolvedSpaceId, args.kind);

  try {
    const document = await services.document.createDocument(
      principal,
      buildUpsertCreateInput(args, resolvedSpaceId, effectiveKind, normalizedSlug),
      ctx,
      preparedMarkdown?.parsed,
    );
    return { action: "created", document };
  } catch (err) {
    if (isRetryableSlugConflict(err, normalizedSlug) && normalizedSlug !== undefined) {
      // Single bounded retry to resolve concurrent upsert race without leaking invisible occupants.
      const retryMatched = await services.document.findActiveDocumentsBySlug(
        principal,
        normalizedSlug,
        resolvedSpaceId,
      );
      if (retryMatched.length === 1 && retryMatched[0]) {
        return { action: "updated", document: await updateMatchedDocument(retryMatched[0].id) };
      }
      throw new InkadeError("CONFLICT", "Document slug is already in use in this space");
    }
    throw err;
  }
}
