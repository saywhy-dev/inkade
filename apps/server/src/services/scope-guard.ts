import {
  assertGovernanceAllowed,
  evaluateScopeAccess,
  InkadeError,
  isInkadeError,
  isSystemInternalDocument,
  resolveAllowedSpaceIds,
  WORKSPACE_ROLE_RANK,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNodeId,
  type ScopeAction,
  type ScopeTarget,
  type Space,
  type SpaceId,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  ListDocumentsOptions,
  OutlineRepo,
  SpaceRepo,
} from "@inkade/db";
import type { Principal } from "../types.ts";

declare const AUTHORIZED_SCOPE_BRAND: unique symbol;

/**
 * Compile-time proof that a loaded DocumentRecord passed `assertScope` for `Action`.
 */
export type AuthorizedDocument<A extends ScopeAction = ScopeAction> = DocumentRecord & {
  readonly [AUTHORIZED_SCOPE_BRAND]: A;
};

export interface LoadAuthorizedDocumentDeps {
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
}

export interface LoadAuthorizedDocumentOptions {
  readonly allowTrashed?: boolean | undefined;
  readonly allSpaces?: readonly Space[] | undefined;
  /** Treat workspace-internal documents (tasks inbox, system notes) as not found. */
  readonly excludeSystemInternal?: boolean | undefined;
}

export interface LoadAuthorizedDocumentResult<A extends ScopeAction = ScopeAction> {
  readonly doc: AuthorizedDocument<A>;
  readonly allSpaces: readonly Space[];
}

export async function getAllWorkspaceSpaces(
  spaceRepo: SpaceRepo,
  workspaceId: WorkspaceId,
): Promise<readonly Space[]> {
  return spaceRepo.listSpaces(workspaceId, { includeArchived: true });
}

export function resolvePrincipalActorKey(principal: Principal): string {
  return principal.kind === "user" ? `user:${principal.userId}` : `token:${principal.tokenId}`;
}

export function isUnrestrictedAdmin(principal: Principal): boolean {
  return (
    principal.scope.permission === "admin" &&
    principal.scope.spaceIds === "*" &&
    // `tagAllowlist: []` is the documented deny-all scope, never "unrestricted".
    principal.scope.tagAllowlist === undefined &&
    principal.scope.allowedKinds === undefined
  );
}

export function hasEmptyWriteScope(principal: Principal): boolean {
  return (
    (principal.scope.spaceIds !== "*" && principal.scope.spaceIds.length === 0) ||
    (principal.scope.allowedKinds !== undefined && principal.scope.allowedKinds.length === 0)
  );
}

/**
 * Enforces that a non-document-bound write/upload action cannot be executed by a read-only
 * or zero-scope (`spaceIds: []` / `allowedKinds: []`) principal.
 */
export function assertNonEmptyWritePrincipal(
  principal: Principal,
  actionDescription: string,
): void {
  if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", `token permission "read" cannot ${actionDescription}`);
  }
  if (hasEmptyWriteScope(principal)) {
    throw new InkadeError("FORBIDDEN", `Zero-scope token cannot ${actionDescription}`);
  }
}

export function buildScopeFilter(principal: Principal, allSpaces: readonly Space[]): {
  readonly spaceIds: SpaceId[] | undefined;
  readonly allowedKinds: readonly DocumentKind[] | undefined;
  readonly tagAllowlist: readonly string[] | undefined;
  readonly isEmpty: boolean;
} {
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  const allowedKinds = principal.scope.allowedKinds;
  const tagAllowlist = principal.scope.tagAllowlist;
  const isEmpty =
    (spaceIds !== undefined && spaceIds.length === 0) ||
    (allowedKinds !== undefined && allowedKinds.length === 0) ||
    // Empty tag allowlist means "deny every document", so the scan must short-circuit to zero rows.
    (tagAllowlist !== undefined && tagAllowlist.length === 0);
  return { spaceIds, allowedKinds, tagAllowlist, isEmpty };
}

export async function loadDocumentMapByIds(
  documentRepo: DocumentRepo,
  workspaceId: WorkspaceId,
  rawDocIds: readonly (DocumentId | null | undefined)[],
): Promise<Map<DocumentId, DocumentRecord | null>> {
  const uniqueIds = [...new Set(rawDocIds.filter((id): id is DocumentId => Boolean(id)))];
  const map = new Map<DocumentId, DocumentRecord | null>();
  if (uniqueIds.length === 0) return map;
  await Promise.all(
    uniqueIds.map(async (docId) => {
      map.set(docId, await documentRepo.getDocumentById(workspaceId, docId));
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

/**
 * Normalizes any downstream NOT_FOUND into the same per-resource message used for genuinely
 * absent rows, so route handlers cannot leak whether a hidden resource exists.
 */
export function rethrowAsResourceNotFound(err: unknown, message: string): never {
  if (
    isInkadeError(err) &&
    (err.code === "NOT_FOUND" || err.details?.hiddenResource === true)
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
    deps.documentRepo.getDocumentById(principal.workspaceId, documentId),
    options.allSpaces
      ? Promise.resolve(options.allSpaces)
      : getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);

  if (
    !doc ||
    (!options.allowTrashed && doc.trashedAt !== null) ||
    (options.excludeSystemInternal === true && isSystemInternalDocument(doc))
  ) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }

  const target: ScopeTarget = { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags };
  // Existence-oracle guard: a restricted token that cannot even read the document must not be
  // able to distinguish "exists but hidden" (previously 403) from "does not exist" (404).
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  assertScope(principal.scope, action, target, allSpaces);

  return {
    doc: doc as AuthorizedDocument<A>,
    allSpaces,
  };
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

export function assertScope(
  scope: TokenScope,
  action: ScopeAction,
  target: ScopeTarget,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  options: { readonly hideUnseen?: boolean | undefined } = {},
): void {
  const decision = evaluateScopeAccess(scope, action, target, allSpaces);
  if (!decision.allowed) {
    const hideUnseen = options.hideUnseen === true;
    // Only concrete resources can be probed for existence. Wildcard targets (e.g. "create a
    // new space") keep their original 403 semantics and never disclose an entity.
    if (target.spaceId !== "*") {
      // Existence hiding is about *space* visibility: an out-of-scope space makes any resource it
      // holds unknowable. Kind/tag narrowing is a policy answer for a space the caller can already
      // see, so it keeps the explicit 403 reason (and never turns a denied create into a 404).
      const spaceVisibleForRead = evaluateScopeAccess(
        scope,
        "read",
        { spaceId: target.spaceId, resourceType: "space" },
        allSpaces,
      ).allowed;
      if (!spaceVisibleForRead) {
        if (hideUnseen) {
          throw new InkadeError("NOT_FOUND", "Resource not found");
        }
        // Mark hidden-resource denials so REST/MCP boundary normalizers can turn them into
        // 404s, while non-HTTP consumers (e.g. sync push) keep their existing 403 contract.
        // `hiddenResourceType` lets the REST boundary hide *resource* existence (document and its
        // child rows) without changing the established 403 contract for write denials that name a
        // space the caller already knows about.
        throw new InkadeError("FORBIDDEN", "Resource not found", {
          hiddenResource: true,
          hiddenResourceType: target.resourceType ?? "document",
        });
      }
    }
    if (action === "hard_delete" && scope.denyHardDelete) {
      throw new InkadeError(
        "HARD_DELETE_BLOCKED",
        decision.reason ?? "hard_delete is blocked by token policy",
      );
    }
    throw new InkadeError("FORBIDDEN", decision.reason ?? `Access denied for "${action}"`);
  }
}

/**
 * Enforces unrestricted workspace administration. Mirrors `isUnrestrictedAdmin` exactly: an admin
 * token that is narrowed by `tagAllowlist` (including the deny-all `[]`) or `allowedKinds` is NOT
 * unrestricted and must fail closed, otherwise admin-only read surfaces (audit logs, token list,
 * orphan attachments) would leak out-of-scope document bodies and metadata.
 */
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
  assertScope(principal.scope, "admin", { spaceId: "*", resourceType: "space" }, allSpaces);
}

/**
 * Enforces governance mutation privileges for both API tokens and workspace user roles
 * (rejects non-governance API tokens as well as `editor`/`viewer` workspace members).
 */
export function assertPrincipalGovernanceAllowed(principal: Principal, action: string): void {
  assertGovernanceAllowed(principal.kind, principal.scope, action);
  if (
    principal.kind === "user" &&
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
  outlineRepo: OutlineRepo,
  workspaceId: WorkspaceId,
  nodeId: OutlineNodeId,
): Promise<DocumentId> {
  const documentId = await outlineRepo.findDocumentIdByNodeId(workspaceId, nodeId);
  if (!documentId) {
    throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
  }
  return documentId;
}

const DEFAULT_SUMMARY_BATCH_SIZE = 200;
const DEFAULT_MAX_AUTHORIZED_SUMMARY_SCAN = 10_000;

export interface IterateDocumentSummaryBatchesOptions
  extends Omit<ListDocumentsOptions, "limit" | "offset"> {
  readonly batchSize?: number | undefined;
  readonly maxDocuments?: number | undefined;
  readonly startOffset?: number | undefined;
  readonly onTruncated?: (() => void) | undefined;
}

/**
 * Paginates `DocumentRepo.listDocumentSummaries` in bounded SQL batches so callers never issue
 * unbounded `limit: null` full-table scans.
 */
export async function* iterateDocumentSummaryBatches(
  documentRepo: DocumentRepo,
  workspaceId: WorkspaceId,
  options: IterateDocumentSummaryBatchesOptions = {},
): AsyncGenerator<readonly DocumentSummary[], void, undefined> {
  const batchSize = Math.max(1, Math.min(options.batchSize ?? DEFAULT_SUMMARY_BATCH_SIZE, 500));
  const maxDocuments =
    options.maxDocuments !== undefined
      ? Math.max(0, options.maxDocuments)
      : DEFAULT_MAX_AUTHORIZED_SUMMARY_SCAN;
  if (maxDocuments === 0) return;

  const {
    batchSize: _bs,
    maxDocuments: _md,
    startOffset,
    onTruncated,
    ...repoOptions
  } = options;
  let offset = Math.max(0, startOffset ?? 0);
  const seenIds = new Set<DocumentId>();
  let yieldedCount = 0;

  while (true) {
    const remaining = maxDocuments - yieldedCount;
    if (remaining <= 0) {
      onTruncated?.();
      return;
    }
    const pageLimit = Math.min(batchSize, remaining);
    const batch = await documentRepo.listDocumentSummaries(workspaceId, {
      ...repoOptions,
      limit: pageLimit,
      offset,
    });
    if (batch.length === 0) {
      return;
    }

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

    if (batch.length < pageLimit) {
      return;
    }
    offset += batch.length;
    if (yieldedCount >= maxDocuments) {
      if (onTruncated) {
        const probe = await documentRepo.listDocumentSummaries(workspaceId, {
          ...repoOptions,
          limit: 1,
          offset,
        });
        if (probe.length > 0) {
          onTruncated();
        }
      }
      return;
    }
  }
}

export interface ListAuthorizedSummariesDeps {
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
}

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
  readonly offset?: number | undefined;
  readonly batchSize?: number | undefined;
  readonly maxDocuments?: number | undefined;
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
    query.allSpaces ??
    (await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId));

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

  const isEmpty =
    (resolvedSpaceIds !== undefined && resolvedSpaceIds.length === 0) ||
    scopeFilter.isEmpty;

  return {
    allSpaces,
    resolvedSpaceIds,
    allowedKinds: scopeFilter.allowedKinds,
    tagAllowlist: scopeFilter.tagAllowlist,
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
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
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
    return {
      allSpaces: prepared.allSpaces,
      spaceIds: prepared.resolvedSpaceIds,
      documents: [],
      truncated: false,
    };
  }

  let truncated = false;
  const documents: DocumentSummary[] = [];
  for await (const batch of iterateDocumentSummaryBatches(
    deps.documentRepo,
    principal.workspaceId,
    {
      spaceIds: prepared.resolvedSpaceIds,
      ...(query.kind !== undefined ? { kind: query.kind } : {}),
      allowedKinds: prepared.allowedKinds,
      ...(query.tag !== undefined ? { tag: query.tag } : {}),
      tagAllowlist: prepared.tagAllowlist,
      ...(query.pinnedOnly !== undefined ? { pinnedOnly: query.pinnedOnly } : {}),
      includeTrashed: query.includeTrashed ?? false,
      includeSystem: query.includeSystem ?? false,
      ...(query.offset !== undefined ? { startOffset: query.offset } : {}),
      batchSize:
        explicitLimit !== undefined
          ? Math.max(1, Math.min(explicitLimit, query.batchSize ?? DEFAULT_SUMMARY_BATCH_SIZE))
          : query.batchSize,
      ...(query.maxDocuments !== undefined ? { maxDocuments: query.maxDocuments } : {}),
      ...(options.detectTruncation
        ? {
            onTruncated: () => {
              truncated = true;
            },
          }
        : {}),
    },
  )) {
    const authorized = filterAuthorizedBatch(batch, principal, prepared.allSpaces, query);
    documents.push(...authorized);
    if (explicitLimit !== undefined && documents.length >= explicitLimit) {
      return {
        allSpaces: prepared.allSpaces,
        spaceIds: prepared.resolvedSpaceIds,
        documents: documents.slice(0, explicitLimit),
        truncated,
      };
    }
  }

  return {
    allSpaces: prepared.allSpaces,
    spaceIds: prepared.resolvedSpaceIds,
    documents,
    truncated,
  };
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
  const { allSpaces, spaceIds, documents } = await collectAuthorizedSummaries(
    deps,
    principal,
    query,
    { detectTruncation: false },
  );
  return { allSpaces, spaceIds, documents };
}
