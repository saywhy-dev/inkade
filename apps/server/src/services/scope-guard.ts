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
import type { DocumentRepo, OutlineRepo, SpaceRepo } from "@inkade/db";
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
}

export interface ListAuthorizedSummariesResult {
  readonly allSpaces: readonly Space[];
  readonly spaceIds: readonly SpaceId[] | undefined;
  readonly documents: readonly DocumentSummary[];
}

export async function listAuthorizedSummaries(
  deps: ListAuthorizedSummariesDeps,
  principal: Principal,
  query: ListAuthorizedSummariesQuery = {},
): Promise<ListAuthorizedSummariesResult> {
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

  if (isEmpty) {
    return {
      allSpaces,
      spaceIds: resolvedSpaceIds,
      documents: [],
    };
  }

  const candidates = await deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
    spaceIds: resolvedSpaceIds,
    ...(query.kind !== undefined ? { kind: query.kind } : {}),
    allowedKinds,
    ...(query.tag !== undefined ? { tag: query.tag } : {}),
    tagAllowlist,
    ...(query.pinnedOnly !== undefined ? { pinnedOnly: query.pinnedOnly } : {}),
    includeTrashed: query.includeTrashed ?? false,
    includeSystem: query.includeSystem ?? false,
    limit: query.limit !== undefined ? query.limit : null,
    ...(query.offset !== undefined ? { offset: query.offset } : {}),
  });

  const documents = candidates.filter((doc) => {
    if (!query.includeTrashed && doc.trashedAt !== null) return false;
    if (!query.includeSystem && isSystemInternalDocument(doc)) return false;
    return evaluateScopeAccess(
      principal.scope,
      "read",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    ).allowed;
  });

  return {
    allSpaces,
    spaceIds: resolvedSpaceIds,
    documents,
  };
}
