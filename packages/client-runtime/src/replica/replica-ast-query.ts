import type { ObjectQueryAST, ObjectQueryScopeFilter } from "@inkade/core";
import { OBJECT_QUERY_MAX_LIMIT } from "@inkade/core/pure";
import type {
  LocalReplicaStore,
  ObjectQueryResult,
  ReplicaQueryEntity,
  StoredSyncEntity,
} from "@inkade/sync-engine";

export type ReplicaAstQueryInput = Omit<ObjectQueryAST, "cursor" | "limit"> & {
  readonly limit?: number | undefined;
};

const EMPTY_SCOPE_FILTER: ObjectQueryScopeFilter = {};

/**
 * Queries all matching entities across `replicaStore.queryEntitiesByAst(...)` keyset pages.
 * Falls back to `fallbackList` only for minimal test stubs that do not implement `queryEntitiesByAst`.
 */
export async function queryAllReplicaEntitiesByAst(
  replicaStore: LocalReplicaStore,
  astInput: ReplicaAstQueryInput,
  fallbackList?: () => Promise<readonly StoredSyncEntity[]>,
): Promise<readonly StoredSyncEntity[]> {
  if (typeof replicaStore.queryEntitiesByAst !== "function") {
    if (fallbackList) {
      return fallbackList();
    }
    const firstType = astInput.entityTypes[0];
    if (firstType && firstType !== "*" && firstType !== "custom:*") {
      return replicaStore.listEntities(firstType);
    }
    return [];
  }

  const pageSize = Math.min(
    OBJECT_QUERY_MAX_LIMIT,
    Math.max(1, astInput.limit ?? OBJECT_QUERY_MAX_LIMIT),
  );
  const collected: StoredSyncEntity[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (;;) {
    const page = await replicaStore.queryEntitiesByAst(
      {
        ...astInput,
        limit: pageSize,
        ...(cursor !== undefined ? { cursor } : {}),
      },
      EMPTY_SCOPE_FILTER,
    );
    collected.push(...page.items);
    if (!page.hasMore || !page.nextCursor || page.items.length === 0) {
      break;
    }
    if (seenCursors.has(page.nextCursor)) {
      break;
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }

  return collected;
}

/** Runs a single-page AST query against `replicaStore`, returning `null` if AST queries are unsupported. */
export async function queryReplicaSinglePageByAst(
  replicaStore: LocalReplicaStore,
  ast: ObjectQueryAST,
  scopeFilter: ObjectQueryScopeFilter = EMPTY_SCOPE_FILTER,
): Promise<ObjectQueryResult<ReplicaQueryEntity> | null> {
  if (typeof replicaStore.queryEntitiesByAst !== "function") {
    return null;
  }
  return replicaStore.queryEntitiesByAst(ast, scopeFilter);
}
