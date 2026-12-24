import {
  assertGovernanceAllowed,
  AUDIT_PRINCIPAL_KINDS,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  encodeBoundCursor,
  evaluateScopeAccess,
  intersectEntityTypePatterns,
  INKADE_ERROR_CODES,
  InkadeError,
  isEntityTypePattern,
  isInkadeError,
  isSystemInternalDocument,
  isTrustTierScopedEntityType,
  matchesEntityTypePattern,
  resolveAllowedSpaceIds,
  SCOPE_ACTIONS,
  TOKEN_PERMISSIONS,
  WORKSPACE_ROLE_RANK,
  WORKSPACE_ROLES,
  type BoundCursorSortEntry,
  type ContentTrustTier,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type EntityTypePattern,
  type OpenEntityType,
  type OutlineNodeId,
  type ProjectId,
  type ProjectRecord,
  type ScopeAction,
  type ScopeTarget,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type TokenScope,
  type WorkspaceId,
  BOUND_CURSOR_DOMAINS,
  CORE_ENTITY_TYPES,
  SORT_DIRECTIONS,
} from "@inkade/core";
export type { ScopeAction };
import type {
  EntityScopePushdownFilter,
  InkadeDbKernel,
  ListDocumentsOptions,
  ProseTreeStore,
  WorkspaceAuthStore,
} from "@inkade/db";
import type { Principal } from "../types.ts";

declare const AUTHORIZED_SCOPE_BRAND: unique symbol;

/** Compile-time proof that a loaded entity passed `assertScope` for `Action`. */
export type AuthorizedEntity<T, A extends ScopeAction = ScopeAction> = T & {
  readonly [AUTHORIZED_SCOPE_BRAND]: A;
};

/** Compile-time proof that a loaded DocumentRecord passed `assertScope` for `Action`. */
export type AuthorizedDocument<A extends ScopeAction = ScopeAction> = AuthorizedEntity<
  DocumentRecord,
  A
>;

export type AuthorizedTask<A extends ScopeAction = ScopeAction> = AuthorizedEntity<TaskRecord, A>;
export type AuthorizedProject<A extends ScopeAction = ScopeAction> = AuthorizedEntity<
  ProjectRecord,
  A
>;

export type LoadAuthorizedDocumentDeps = Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">;

export type LoadAuthorizedTaskDeps = Pick<InkadeDbKernel, "work" | "getCachedWorkspaceSpaces">;

export type LoadAuthorizedProjectDeps = Pick<
  InkadeDbKernel,
  "work" | "object" | "getCachedWorkspaceSpaces"
>;

export interface LoadAuthorizedDocumentOptions {
  readonly allowTrashed?: boolean | undefined;
  readonly allSpaces?: readonly Space[] | undefined;
  readonly excludeSystemInternal?: boolean | undefined;
}

export interface LoadAuthorizedEntityOptions {
  readonly allowTrashed?: boolean | undefined;
  readonly allSpaces?: readonly Space[] | undefined;
}

export interface LoadAuthorizedDocumentResult<A extends ScopeAction = ScopeAction> {
  readonly doc: AuthorizedDocument<A>;
  readonly allSpaces: readonly Space[];
}

export interface LoadAuthorizedTaskResult<A extends ScopeAction = ScopeAction> {
  readonly task: AuthorizedTask<A>;
  readonly allSpaces: readonly Space[];
}

export interface LoadAuthorizedProjectResult<A extends ScopeAction = ScopeAction> {
  readonly project: AuthorizedProject<A>;
  readonly allSpaces: readonly Space[];
}

export function isWorkspaceOwnerPrincipal(principal: Principal): boolean {
  return principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User && principal.workspaceRole === WORKSPACE_ROLES.byKey.Owner;
}

/**
 * Anything that can answer "every space in this workspace, archived included".
 *
 * A structural union (never a `SpaceRepo` port) so the concrete kernel's instance-scoped
 * space-tree cache is used when available, while the underlying store still works for callers
 * (tests, background jobs) that hold only the workspace-auth store.
 */
export type SpaceLookupSource =
  | Pick<InkadeDbKernel, "getCachedWorkspaceSpaces">
  | Pick<WorkspaceAuthStore, "listSpaces">;

export async function getAllWorkspaceSpaces(
  source: SpaceLookupSource,
  workspaceId: WorkspaceId,
): Promise<readonly Space[]> {
  if ("getCachedWorkspaceSpaces" in source) {
    return source.getCachedWorkspaceSpaces(workspaceId);
  }
  return source.listSpaces(workspaceId, { includeArchived: true });
}

export function resolvePrincipalActorKey(principal: Principal): string {
  return principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? `user:${principal.userId}` : `token:${principal.tokenId}`;
}

export function isUnrestrictedAdmin(principal: Principal): boolean {
  return (
    principal.scope.permission === TOKEN_PERMISSIONS.byKey.Admin &&
    principal.scope.spaceIds === "*" &&
    // `tagAllowlist: []` and `allowedEntityTypes: []` are deny-all scopes, never unrestricted.
    principal.scope.tagAllowlist === undefined &&
    principal.scope.allowedEntityTypes === undefined &&
    principal.scope.allowedTrustTiers === undefined
  );
}

/**
 * True when the principal can read every non-deleted entity in the workspace without space, tag,
 * entity-type, or trust-tier filtering. Used by Sync V3 `hard_delete` to keep absent vs hidden
 * targets indistinguishable for every restricted caller.
 */
export function hasUnrestrictedEntityReadScope(principal: Principal): boolean {
  if (isWorkspaceOwnerPrincipal(principal)) return true;
  return (
    principal.scope.spaceIds === "*" &&
    principal.scope.tagAllowlist === undefined &&
    principal.scope.allowedEntityTypes === undefined &&
    principal.scope.allowedTrustTiers === undefined
  );
}

function hasEmptyWriteScope(principal: Principal): boolean {
  return (
    (principal.scope.spaceIds !== "*" && principal.scope.spaceIds.length === 0) ||
    (principal.scope.allowedEntityTypes !== undefined &&
      principal.scope.allowedEntityTypes.length === 0) ||
    (principal.scope.allowedTrustTiers !== undefined &&
      principal.scope.allowedTrustTiers.length === 0)
  );
}

/**
 * Enforces that a non-entity-bound write/upload action cannot be executed by a read-only
 * or zero-scope (`spaceIds: []` / `allowedEntityTypes: []`) principal.
 */
export function assertNonEmptyWritePrincipal(
  principal: Principal,
  actionDescription: string,
): void {
  if (principal.scope.permission === TOKEN_PERMISSIONS.byKey.Read) {
    throw new InkadeError("FORBIDDEN", `token permission "read" cannot ${actionDescription}`);
  }
  if (hasEmptyWriteScope(principal)) {
    throw new InkadeError("FORBIDDEN", `Zero-scope token cannot ${actionDescription}`);
  }
}

export interface ResolvedScopeFilter {
  readonly spaceIds: SpaceId[] | undefined;
  readonly allowedEntityTypes: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist: readonly string[] | undefined;
  readonly allowedTrustTiers: readonly ContentTrustTier[] | undefined;
  readonly isEmpty: boolean;
}

export function buildScopeFilter(
  principal: Principal,
  allSpaces: readonly Space[],
): ResolvedScopeFilter {
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  const allowedEntityTypes = principal.scope.allowedEntityTypes;
  const tagAllowlist = principal.scope.tagAllowlist;
  const allowedTrustTiers = principal.scope.allowedTrustTiers;
  const isEmpty =
    (spaceIds !== undefined && spaceIds.length === 0) ||
    (allowedEntityTypes !== undefined && allowedEntityTypes.length === 0) ||
    (tagAllowlist !== undefined && tagAllowlist.length === 0) ||
    (allowedTrustTiers !== undefined && allowedTrustTiers.length === 0);
  return { spaceIds, allowedEntityTypes, tagAllowlist, allowedTrustTiers, isEmpty };
}

export function matchesAnyEntityType(
  entityType: OpenEntityType,
  patterns: readonly EntityTypePattern[] | undefined,
): boolean {
  if (patterns === undefined) return true;
  return patterns.some((pattern) => matchesEntityTypePattern(entityType, pattern));
}

export type ScopedEntityPushdownFilter = Omit<EntityScopePushdownFilter, "spaceIds"> & {
  readonly spaceIds?: readonly SpaceId[] | undefined;
};

export function buildEntityScopePushdown(
  principal: Principal,
  allSpaces: readonly Space[],
  entityType: OpenEntityType | "custom:*",
  extra?: Partial<ScopedEntityPushdownFilter>,
): { readonly filter: ScopedEntityPushdownFilter; readonly isEmpty: boolean } {
  const base = buildScopeFilter(principal, allSpaces);
  const entityAllowed =
    base.allowedEntityTypes === undefined ||
    intersectEntityTypePatterns(
      isEntityTypePattern(entityType) ? [entityType] : [],
      base.allowedEntityTypes,
    ).length > 0;
  const isEmpty = base.isEmpty || !entityAllowed;
  const filter: ScopedEntityPushdownFilter = {
    ...(base.spaceIds !== undefined ? { spaceIds: base.spaceIds } : {}),
    ...(base.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: base.allowedEntityTypes }
      : {}),
    ...(base.tagAllowlist !== undefined ? { tagAllowlist: base.tagAllowlist } : {}),
    ...(base.allowedTrustTiers !== undefined && isTrustTierScopedEntityType(entityType)
      ? { allowedTrustTiers: base.allowedTrustTiers }
      : {}),
    ...extra,
  };
  return { filter, isEmpty };
}

export function isTrustTierAllowedForEntity(
  scope: TokenScope,
  entityType: OpenEntityType,
  trustTier: ContentTrustTier,
): boolean {
  if (scope.allowedTrustTiers === undefined) return true;
  if (!isTrustTierScopedEntityType(entityType)) return true;
  return scope.allowedTrustTiers.includes(trustTier);
}

/** Sync push writes derive trust tiers from entity kind/author; never let them widen token scope. */
export function assertTrustTierAllowedForWrite(
  scope: TokenScope,
  entityType: OpenEntityType,
  trustTier: ContentTrustTier,
): void {
  if (!isTrustTierAllowedForEntity(scope, entityType, trustTier)) {
    throw new InkadeError(
      "FORBIDDEN",
      `trust tier "${trustTier}" is not permitted for "${entityType}" by token scope`,
    );
  }
}

export async function loadDocumentMapByIds(
  proseTree: Pick<ProseTreeStore, "getDocumentById">,
  workspaceId: WorkspaceId,
  rawDocIds: readonly (DocumentId | null | undefined)[],
): Promise<Map<DocumentId, DocumentRecord | null>> {
  const uniqueIds = [...new Set(rawDocIds.filter((id): id is DocumentId => Boolean(id)))];
  const map = new Map<DocumentId, DocumentRecord | null>();
  if (uniqueIds.length === 0) return map;
  await Promise.all(
    uniqueIds.map(async (docId) => {
      map.set(docId, await proseTree.getDocumentById(workspaceId, docId));
    }),
  );
  return map;
}

export function hasScopeAccess(
  scope: TokenScope,
  action: ScopeAction,
  target: ScopeTarget,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): boolean {
  return evaluateScopeAccess(scope, action, target, allSpaces).allowed;
}

export function rethrowAsResourceNotFound(err: unknown, message: string): never {
  if (
    isInkadeError(err) &&
    (err.code === INKADE_ERROR_CODES.byKey.NotFound || err.details?.hiddenResource === true)
  ) {
    throw new InkadeError("NOT_FOUND", message);
  }
  throw err;
}

export async function loadAuthorizedDocument<A extends ScopeAction>(
  deps: LoadAuthorizedDocumentDeps,
  principal: Principal,
  documentId: DocumentId,
  action: A,
  options: LoadAuthorizedDocumentOptions = {},
): Promise<LoadAuthorizedDocumentResult<A>> {
  const [doc, allSpaces] = await Promise.all([
    deps.proseTree.getDocumentById(principal.workspaceId, documentId),
    options.allSpaces
      ? Promise.resolve(options.allSpaces)
      : getAllWorkspaceSpaces(deps, principal.workspaceId),
  ]);

  if (
    !doc ||
    (!options.allowTrashed && doc.trashedAt !== null) ||
    (options.excludeSystemInternal === true && isSystemInternalDocument(doc))
  ) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }

  const target: ScopeTarget = {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    spaceId: doc.spaceId,
    tags: doc.tags,
    ...(doc.trustTier !== undefined ? { trustTier: doc.trustTier } : {}),
  };
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  assertScope(principal.scope, action, target, allSpaces);

  return { doc: doc as AuthorizedDocument<A>, allSpaces };
}

export async function loadAuthorizedActiveDocument<A extends ScopeAction>(
  deps: LoadAuthorizedDocumentDeps,
  principal: Principal,
  documentId: DocumentId,
  action: A,
  options: Omit<LoadAuthorizedDocumentOptions, "allowTrashed"> = {},
): Promise<LoadAuthorizedDocumentResult<A>> {
  return loadAuthorizedDocument(deps, principal, documentId, action, {
    ...options,
    allowTrashed: false,
  });
}

export async function loadAuthorizedTask<A extends ScopeAction>(
  deps: LoadAuthorizedTaskDeps,
  principal: Principal,
  taskId: TaskId,
  action: A,
  options: LoadAuthorizedEntityOptions = {},
): Promise<LoadAuthorizedTaskResult<A>> {
  const [task, allSpaces] = await Promise.all([
    deps.work.getTaskById(principal.workspaceId, taskId),
    options.allSpaces
      ? Promise.resolve(options.allSpaces)
      : getAllWorkspaceSpaces(deps, principal.workspaceId),
  ]);
  if (!task || (!options.allowTrashed && task.trashedAt !== null)) {
    throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
  }
  const target: ScopeTarget = {
    entityType: CORE_ENTITY_TYPES.byKey.Task,
    spaceId: task.spaceId,
    tags: task.tags,
    trustTier: task.trustTier,
  };
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
  }
  assertScope(principal.scope, action, target, allSpaces);
  return { task: task as AuthorizedTask<A>, allSpaces };
}

export async function loadAuthorizedProject<A extends ScopeAction>(
  deps: LoadAuthorizedProjectDeps,
  principal: Principal,
  projectId: ProjectId,
  action: A,
  options: LoadAuthorizedEntityOptions = {},
): Promise<LoadAuthorizedProjectResult<A>> {
  const [project, allSpaces] = await Promise.all([
    deps.work.getProjectById(principal.workspaceId, projectId),
    options.allSpaces
      ? Promise.resolve(options.allSpaces)
      : getAllWorkspaceSpaces(deps, principal.workspaceId),
  ]);
  if (!project) {
    throw new InkadeError("NOT_FOUND", `Project "${projectId}" not found`);
  }
  // Tags only matter for tag-scoped tokens, so a tag-unscoped principal skips the extra query.
  const tags =
    principal.scope.tagAllowlist !== undefined
      ? await deps.object.listTagsForEntity(principal.workspaceId, "project", project.id)
      : undefined;
  const target: ScopeTarget = {
    entityType: CORE_ENTITY_TYPES.byKey.Project,
    spaceId: project.spaceId,
    ...(tags !== undefined ? { tags } : {}),
  };
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Project "${projectId}" not found`);
  }
  assertScope(principal.scope, action, target, allSpaces);
  return { project: project as AuthorizedProject<A>, allSpaces };
}

export function assertScope(
  scope: TokenScope,
  action: ScopeAction,
  target: ScopeTarget,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  options: { readonly hideUnseen?: boolean | undefined } = {},
): void {
  const decision = evaluateScopeAccess(scope, action, target, allSpaces);
  if (decision.allowed) return;

  const hideUnseen = options.hideUnseen === true;
  if (target.spaceId !== null) {
    const spaceVisibleForRead = evaluateScopeAccess(
      scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: target.spaceId },
      allSpaces,
    ).allowed;
    if (!spaceVisibleForRead) {
      if (hideUnseen) {
        throw new InkadeError("NOT_FOUND", "Resource not found");
      }
      throw new InkadeError("FORBIDDEN", "Resource not found", {
        hiddenResource: true,
        hiddenResourceType: target.entityType,
      });
    }
  }
  if (action === SCOPE_ACTIONS.byKey.HardDelete && scope.denyHardDelete !== false) {
    throw new InkadeError(
      "HARD_DELETE_BLOCKED",
      "hard_delete is blocked by token policy (denyHardDelete)",
    );
  }
  throw new InkadeError("FORBIDDEN", decision.reason ?? `Access denied for "${action}"`);
}

export function assertAdminPrincipal(
  principal: Principal,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): void {
  if (!isUnrestrictedAdmin(principal)) {
    throw new InkadeError(
      "FORBIDDEN",
      "Unrestricted admin permission across all spaces is required",
    );
  }
  assertScope(principal.scope, "admin", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null }, allSpaces);
}

export function assertPrincipalGovernanceAllowed(principal: Principal, action: string): void {
  assertGovernanceAllowed(principal.kind, principal.scope, action);
  if (
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User &&
    (principal.scope.allowGovernanceMutation === false ||
      WORKSPACE_ROLE_RANK[principal.workspaceRole] < WORKSPACE_ROLE_RANK.admin)
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `Workspace role "${principal.workspaceRole}" cannot perform governance mutation "${action}"`,
    );
  }
}

export async function resolveOutlineNodeDocumentId(
  kernel: Pick<InkadeDbKernel, "proseTree">,
  workspaceId: WorkspaceId,
  nodeId: OutlineNodeId,
): Promise<DocumentId> {
  const documentId = await kernel.proseTree.findDocumentIdByNodeId(workspaceId, nodeId);
  if (!documentId) {
    throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
  }
  return documentId;
}

const DEFAULT_SUMMARY_BATCH_SIZE = 200;
const DEFAULT_MAX_AUTHORIZED_SUMMARY_SCAN = 10_000;

export interface IterateDocumentSummaryBatchesOptions
  extends Omit<ListDocumentsOptions, "limit"> {
  readonly batchSize?: number | undefined;
  readonly maxDocuments?: number | null | undefined;
  readonly onTruncated?: (() => void) | undefined;
}

const SUMMARY_REGULAR_SORT: readonly BoundCursorSortEntry[] = [
  { field: "pinned", dir: SORT_DIRECTIONS.byKey.Desc },
  { field: "updated_at", dir: SORT_DIRECTIONS.byKey.Desc },
  { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
];
const SUMMARY_TRASH_SORT: readonly BoundCursorSortEntry[] = [
  { field: "trashed_at", dir: SORT_DIRECTIONS.byKey.Desc },
  { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
];

function encodeSummaryBatchCursor(
  workspaceId: WorkspaceId,
  repoOptions: Omit<ListDocumentsOptions, "limit" | "cursor">,
  doc: DocumentSummary,
): string {
  const isTrash = repoOptions.trashedOnly === true;
  const sort = isTrash ? SUMMARY_TRASH_SORT : SUMMARY_REGULAR_SORT;
  const scopeHash = computeBoundCursorScopeHash({
    workspaceId,
    spaceIds: repoOptions.spaceIds,
    allowedEntityTypes: repoOptions.allowedEntityTypes,
    tagAllowlist: repoOptions.tagAllowlist,
    allowedTrustTiers: repoOptions.allowedTrustTiers,
    includeSystem: repoOptions.includeSystem,
  });
  const fingerprint = computeDocumentListFingerprint({
    scopeHash,
    spaceId: repoOptions.spaceId,
    kind: repoOptions.kind,
    tag: repoOptions.tag,
    tags: repoOptions.tags,
    pinnedOnly: repoOptions.pinnedOnly,
    includeTrashed: repoOptions.includeTrashed,
    trashedOnly: repoOptions.trashedOnly,
    unreadOnly: repoOptions.unreadOnly,
    captureSource: repoOptions.captureSource,
    captureOriginGroup: repoOptions.captureOriginGroup,
    query: repoOptions.query,
    sort,
  });
  return encodeBoundCursor({
    domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
    fingerprint,
    sort,
    key: isTrash ? [doc.trashedAt ?? "", doc.id] : [doc.pinned ? 1 : 0, doc.updatedAt, doc.id],
  });
}

export async function* iterateDocumentSummaryBatches(
  proseTree: Pick<ProseTreeStore, "listDocumentSummaries">,
  workspaceId: WorkspaceId,
  options: IterateDocumentSummaryBatchesOptions = {},
): AsyncGenerator<readonly DocumentSummary[], void, undefined> {
  const batchSize = Math.max(1, Math.min(options.batchSize ?? DEFAULT_SUMMARY_BATCH_SIZE, 500));
  const maxDocuments =
    options.maxDocuments === null
      ? Number.POSITIVE_INFINITY
      : options.maxDocuments !== undefined
        ? Math.max(0, options.maxDocuments)
        : DEFAULT_MAX_AUTHORIZED_SUMMARY_SCAN;
  if (maxDocuments === 0) return;

  const {
    batchSize: _bs,
    maxDocuments: _md,
    cursor: initialCursor,
    onTruncated,
    ...repoOptions
  } = options;
  let cursor = initialCursor;
  const seenIds = new Set<DocumentId>();
  let yieldedCount = 0;

  while (true) {
    const remaining = maxDocuments - yieldedCount;
    if (remaining <= 0) {
      onTruncated?.();
      return;
    }
    const pageLimit = Math.min(batchSize, remaining);
    const batch = await proseTree.listDocumentSummaries(workspaceId, {
      ...repoOptions,
      limit: pageLimit,
      ...(cursor ? { cursor } : {}),
    });
    if (batch.length === 0) return;

    const fresh: DocumentSummary[] = [];
    for (const doc of batch) {
      if (seenIds.has(doc.id)) continue;
      seenIds.add(doc.id);
      fresh.push(doc);
    }
    if (fresh.length > 0) {
      yieldedCount += fresh.length;
      yield fresh;
    }
    if (batch.length < pageLimit) return;
    const last = batch[batch.length - 1];
    if (!last) return;
    const nextCursor = encodeSummaryBatchCursor(workspaceId, repoOptions, last);
    if (nextCursor === cursor) return;
    cursor = nextCursor;
    if (yieldedCount >= maxDocuments) {
      if (onTruncated) {
        const probe = await proseTree.listDocumentSummaries(workspaceId, {
          ...repoOptions,
          limit: 1,
          cursor,
        });
        if (probe.length > 0) onTruncated();
      }
      return;
    }
  }
}

export type ListAuthorizedSummariesDeps = Pick<
  InkadeDbKernel,
  "proseTree" | "getCachedWorkspaceSpaces"
>;

export interface ListAuthorizedSummariesQuery {
  readonly allSpaces?: readonly Space[] | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | null | undefined;
  readonly cursor?: string | undefined;
  readonly batchSize?: number | undefined;
  readonly maxDocuments?: number | null | undefined;
}

export interface ListAuthorizedSummariesResult {
  readonly allSpaces: readonly Space[];
  readonly spaceIds: readonly SpaceId[] | undefined;
  readonly documents: readonly DocumentSummary[];
}

export interface ScanAuthorizedSummariesResult extends ListAuthorizedSummariesResult {
  readonly truncated: boolean;
}

async function prepareAuthorizedSummaryQuery(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: ListAuthorizedSummariesQuery,
) {
  const allSpaces =
    query.allSpaces ?? (await getAllWorkspaceSpaces(deps, principal.workspaceId));
  const scopeFilter = buildScopeFilter(principal, allSpaces);
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  let resolvedSpaceIds: readonly SpaceId[] | undefined;
  if (query.spaceIds !== undefined) {
    resolvedSpaceIds =
      allowedSpaces === "*"
        ? [...query.spaceIds]
        : query.spaceIds.filter((id) => allowedSpaces.has(id));
  } else if (query.spaceId !== undefined) {
    resolvedSpaceIds =
      allowedSpaces === "*" || allowedSpaces.has(query.spaceId) ? [query.spaceId] : [];
  } else {
    resolvedSpaceIds = scopeFilter.spaceIds;
  }
  const docAllowed = matchesAnyEntityType("document", scopeFilter.allowedEntityTypes);
  const isEmpty =
    (resolvedSpaceIds !== undefined && resolvedSpaceIds.length === 0) ||
    scopeFilter.isEmpty ||
    !docAllowed;

  return {
    allSpaces,
    resolvedSpaceIds,
    allowedEntityTypes: scopeFilter.allowedEntityTypes,
    tagAllowlist: scopeFilter.tagAllowlist,
    allowedTrustTiers: scopeFilter.allowedTrustTiers,
    isEmpty,
  };
}

function filterAuthorizedBatch(
  batch: readonly DocumentSummary[],
  principal: Principal,
  allSpaces: readonly Space[],
  query: Pick<ListAuthorizedSummariesQuery, "includeTrashed" | "includeSystem">,
): DocumentSummary[] {
  return batch.filter((doc) => {
    if (!query.includeTrashed && doc.trashedAt !== null) return false;
    if (!query.includeSystem && isSystemInternalDocument(doc)) return false;
    return evaluateScopeAccess(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
      allSpaces,
    ).allowed;
  });
}

async function collectAuthorizedSummaries(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: ListAuthorizedSummariesQuery,
  options: { readonly detectTruncation: boolean },
): Promise<ScanAuthorizedSummariesResult> {
  const prepared = await prepareAuthorizedSummaryQuery(deps, principal, query);
  const explicitLimit =
    query.limit !== undefined && query.limit !== null ? Math.max(0, query.limit) : undefined;
  if (prepared.isEmpty || explicitLimit === 0) {
    return { allSpaces: prepared.allSpaces, spaceIds: prepared.resolvedSpaceIds, documents: [], truncated: false };
  }

  let truncated = false;
  const documents: DocumentSummary[] = [];
  for await (const batch of iterateDocumentSummaryBatches(
    deps.proseTree,
    principal.workspaceId,
    {
      spaceIds: prepared.resolvedSpaceIds,
      ...(query.kind !== undefined ? { kind: query.kind } : {}),
      allowedEntityTypes: prepared.allowedEntityTypes,
      ...(query.tag !== undefined ? { tag: query.tag } : {}),
      tagAllowlist: prepared.tagAllowlist,
      allowedTrustTiers: prepared.allowedTrustTiers,
      ...(query.pinnedOnly !== undefined ? { pinnedOnly: query.pinnedOnly } : {}),
      includeTrashed: query.includeTrashed ?? false,
      includeSystem: query.includeSystem ?? false,
      ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      batchSize: explicitLimit !== undefined
        ? Math.max(1, Math.min(explicitLimit, query.batchSize ?? DEFAULT_SUMMARY_BATCH_SIZE))
        : query.batchSize,
      ...(query.maxDocuments !== undefined ? { maxDocuments: query.maxDocuments } : {}),
      ...(options.detectTruncation ? { onTruncated: () => { truncated = true; } } : {}),
    },
  )) {
    documents.push(...filterAuthorizedBatch(batch, principal, prepared.allSpaces, query));
    if (explicitLimit !== undefined && documents.length >= explicitLimit) {
      return {
        allSpaces: prepared.allSpaces,
        spaceIds: prepared.resolvedSpaceIds,
        documents: documents.slice(0, explicitLimit),
        truncated,
      };
    }
  }
  return { allSpaces: prepared.allSpaces, spaceIds: prepared.resolvedSpaceIds, documents, truncated };
}

export async function scanAuthorizedSummaries(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: Omit<ListAuthorizedSummariesQuery, "limit"> = {},
): Promise<ScanAuthorizedSummariesResult> {
  return collectAuthorizedSummaries(deps, principal, query, { detectTruncation: true });
}

export async function listAuthorizedSummaries(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: ListAuthorizedSummariesQuery = {},
): Promise<ListAuthorizedSummariesResult> {
  const { allSpaces, spaceIds, documents } = await collectAuthorizedSummaries(deps, principal, query, { detectTruncation: false });
  return { allSpaces, spaceIds, documents };
}
