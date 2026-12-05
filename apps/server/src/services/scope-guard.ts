import {
  evaluateScopeAccess,
  InkadeError,
  isSystemInternalDocument,
  resolveAllowedSpaceIds,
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
  TransactionRunner,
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

export interface SlidingWindowRateLimiterOptions {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly now?: (() => number) | undefined;
  readonly message?: string | undefined;
}

/**
 * Bounded per-key sliding-window rate limiter shared across server security gates.
 */
export class SlidingWindowRateLimiter {
  private readonly hitsByKey = new Map<string, number[]>();
  private maxRequests: number;
  private windowMs: number;
  private now: () => number;
  private readonly message: string;

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.maxRequests = Math.max(1, options.maxRequests);
    this.windowMs = Math.max(100, options.windowMs);
    this.now = options.now ?? (() => Date.now());
    this.message = options.message ?? "Rate limit exceeded. Please wait before retrying.";
  }

  configure(options: {
    readonly maxRequests?: number | undefined;
    readonly windowMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  }): void {
    if (options.maxRequests !== undefined) {
      this.maxRequests = Math.max(1, options.maxRequests);
    }
    if (options.windowMs !== undefined) {
      this.windowMs = Math.max(100, options.windowMs);
    }
    if (options.now !== undefined) {
      this.now = options.now;
    }
    this.hitsByKey.clear();
  }

  consume(key: string): void {
    const nowMs = this.now();
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hitsByKey.get(key) ?? []).filter((ts) => ts >= cutoff);

    if (recent.length >= this.maxRequests) {
      this.hitsByKey.set(key, recent);
      throw new InkadeError("RATE_LIMITED", this.message, {
        limit: this.maxRequests,
        windowMs: this.windowMs,
      });
    }

    recent.push(nowMs);
    this.hitsByKey.set(key, recent);

    if (this.hitsByKey.size > 2000) {
      for (const [k, timestamps] of this.hitsByKey) {
        if (timestamps.every((ts) => ts < cutoff)) {
          this.hitsByKey.delete(k);
        }
      }
    }
  }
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

  assertScope(
    principal.scope,
    action,
    { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
    allSpaces,
  );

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
): void {
  const decision = evaluateScopeAccess(scope, action, target, allSpaces);
  if (!decision.allowed) {
    if (action === "hard_delete" && scope.denyHardDelete) {
      throw new InkadeError(
        "HARD_DELETE_BLOCKED",
        decision.reason ?? "hard_delete is blocked by token policy",
      );
    }
    throw new InkadeError("FORBIDDEN", decision.reason ?? `Access denied for "${action}"`);
  }
}

export function assertAdminPrincipal(
  principal: Principal,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): void {
  if (principal.scope.permission !== "admin" || principal.scope.spaceIds !== "*") {
    throw new InkadeError("FORBIDDEN", "Admin permission across all spaces is required");
  }
  assertScope(principal.scope, "admin", { spaceId: "*", resourceType: "space" }, allSpaces);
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

export const DEFAULT_SUMMARY_BATCH_SIZE = 200;
export const DEFAULT_MAX_AUTHORIZED_SUMMARY_SCAN = 10_000;

export function resolveTransactionRunner(
  explicitTx: TransactionRunner | undefined,
  ...repos: readonly unknown[]
): TransactionRunner | undefined {
  if (explicitTx) return explicitTx;
  for (const repo of repos) {
    if (!repo || typeof repo !== "object") continue;
    const ctx = (repo as { readonly ctx?: unknown }).ctx;
    if (!ctx || typeof ctx !== "object") continue;
    const tx = (ctx as { readonly tx?: unknown }).tx;
    if (
      tx &&
      typeof tx === "object" &&
      typeof (tx as TransactionRunner).runInTx === "function" &&
      typeof (tx as TransactionRunner).runAtomic === "function"
    ) {
      return tx as TransactionRunner;
    }
  }
  return undefined;
}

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
    resolvedSpaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  }

  const allowedKinds = principal.scope.allowedKinds;
  const tagAllowlist = principal.scope.tagAllowlist;
  const isEmpty =
    (resolvedSpaceIds !== undefined && resolvedSpaceIds.length === 0) ||
    (allowedKinds !== undefined && allowedKinds.length === 0);

  return {
    allSpaces,
    resolvedSpaceIds,
    allowedKinds,
    tagAllowlist,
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

export async function scanAuthorizedSummaries(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: Omit<ListAuthorizedSummariesQuery, "limit"> = {},
): Promise<ScanAuthorizedSummariesResult> {
  const prepared = await prepareAuthorizedSummaryQuery(deps, principal, query);
  if (prepared.isEmpty) {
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
      ...(query.batchSize !== undefined ? { batchSize: query.batchSize } : {}),
      ...(query.maxDocuments !== undefined ? { maxDocuments: query.maxDocuments } : {}),
      onTruncated: () => {
        truncated = true;
      },
    },
  )) {
    const authorized = filterAuthorizedBatch(batch, principal, prepared.allSpaces, query);
    documents.push(...authorized);
  }

  return {
    allSpaces: prepared.allSpaces,
    spaceIds: prepared.resolvedSpaceIds,
    documents,
    truncated,
  };
}

export async function listAuthorizedSummaries(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: ListAuthorizedSummariesQuery = {},
): Promise<ListAuthorizedSummariesResult> {
  const prepared = await prepareAuthorizedSummaryQuery(deps, principal, query);
  if (prepared.isEmpty || query.limit === 0) {
    return {
      allSpaces: prepared.allSpaces,
      spaceIds: prepared.resolvedSpaceIds,
      documents: [],
    };
  }

  const explicitLimit =
    query.limit !== undefined && query.limit !== null ? Math.max(0, query.limit) : undefined;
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
    },
  )) {
    const authorized = filterAuthorizedBatch(batch, principal, prepared.allSpaces, query);
    documents.push(...authorized);
    if (explicitLimit !== undefined && documents.length >= explicitLimit) {
      return {
        allSpaces: prepared.allSpaces,
        spaceIds: prepared.resolvedSpaceIds,
        documents: documents.slice(0, explicitLimit),
      };
    }
  }

  return {
    allSpaces: prepared.allSpaces,
    spaceIds: prepared.resolvedSpaceIds,
    documents,
  };
}
