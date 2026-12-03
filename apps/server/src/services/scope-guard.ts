import {
  evaluateScopeAccess,
  InkadeError,
  isSystemInternalDocument,
  resolveAllowedSpaceIds,
  type DocumentId,
  type DocumentKind,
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
import type { WorkspaceSpacesCache } from "../cache/workspace-spaces-cache.ts";
import type { Principal } from "../types.ts";

export type WorkspaceSpacesSource = WorkspaceSpacesCache | SpaceRepo;

export async function getAllWorkspaceSpaces(
  source: WorkspaceSpacesSource,
  workspaceId: WorkspaceId,
): Promise<readonly Space[]> {
  if ("getAll" in source) {
    return source.getAll(workspaceId);
  }
  return source.listSpaces(workspaceId, { includeArchived: true });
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
  readonly spacesCache?: WorkspaceSpacesCache | undefined;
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
    (await getAllWorkspaceSpaces(deps.spacesCache ?? deps.spaceRepo, principal.workspaceId));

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
