import type { DocumentId, DocumentRecord, OutlineNode, SpaceId } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { readReplicaDocument, readReplicaOutlineNodes, useOptionalSyncEngine } from "@inkade/sdk/react";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { useCallback, useContext } from "react";
import { mobileQueryClient } from "../api/mobile-client-factory.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";

function isSpaceAllowed(
  allowedSpaces: "*" | readonly SpaceId[],
  targetSpaceId: SpaceId | null | undefined,
): boolean {
  if (allowedSpaces === "*") return true;
  if (allowedSpaces.length === 0) return false;
  if (!targetSpaceId) return false;
  return allowedSpaces.includes(targetSpaceId);
}

function isDocumentScopePermitted(
  conn: ConnectionState,
  spaceId: SpaceId | null | undefined,
  tags?: readonly string[],
): boolean {
  if (conn.status !== "connected") return false;
  const scope = conn.whoami.scope;
  if (scope.allowedEntityTypes !== undefined && scope.allowedEntityTypes !== null) {
    if (
      scope.allowedEntityTypes.length === 0 ||
      (!scope.allowedEntityTypes.includes("*") && !scope.allowedEntityTypes.includes("document"))
    ) {
      return false;
    }
  }
  if (spaceId !== undefined && !isSpaceAllowed(scope.spaceIds, spaceId)) {
    return false;
  }
  if (scope.tagAllowlist !== undefined && scope.tagAllowlist !== null) {
    if (scope.tagAllowlist.length === 0) return false;
    if (tags !== undefined && !tags.some((tag) => scope.tagAllowlist?.includes(tag))) {
      return false;
    }
  }
  return true;
}

async function resolveReplicaStoresForPrefetch(
  explicitStore: LocalReplicaStore | null | undefined,
): Promise<readonly LocalReplicaStore[]> {
  const stores: LocalReplicaStore[] = [];
  if (explicitStore) stores.push(explicitStore);
  try {
    const { getActiveMobileSyncStores } = await import("../api/client.ts");
    const active = await getActiveMobileSyncStores();
    if (active.replicaStore && active.replicaStore !== explicitStore) {
      stores.push(active.replicaStore);
    }
  } catch {
    // intentional-fallback: mobile sync stores may not be booted in disconnected/test shells.
  }
  return stores;
}

export interface PrefetchMobileDocumentOptions {
  readonly queryClient: QueryClient;
  readonly documentId: DocumentId;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly spaceIdHint?: SpaceId | null | undefined;
  readonly tagsHint?: readonly string[] | undefined;
}

/**
 * Warms TanStack Query caches (`document` and, for outlines, `outlineNodes`) from the local
 * sync replica during press-in / in-stack transitions. Fails closed on connection, scope, or
 * trashed records without navigating, throwing, or surfacing errors to the user.
 */
export async function prefetchMobileDocumentFromReplica(
  options: PrefetchMobileDocumentOptions,
): Promise<boolean> {
  const { queryClient, documentId, replicaStore, spaceIdHint, tagsHint } = options;
  try {
    const conn = useAppStore.getState().connection;
    if (!isDocumentScopePermitted(conn, spaceIdHint, tagsHint)) {
      return false;
    }

    const docKey = inkadeQueryKeys.document(documentId);
    const existingDoc = queryClient.getQueryData<DocumentRecord>(docKey);
    const candidateStores = await resolveReplicaStoresForPrefetch(replicaStore);

    let resolvedDoc: DocumentRecord | null = existingDoc ?? null;
    let sourceStore: LocalReplicaStore | null = null;

    if (!resolvedDoc) {
      for (const store of candidateStores) {
        const record = await readReplicaDocument(store, documentId).catch(() => null);
        if (record) {
          resolvedDoc = record;
          sourceStore = store;
          break;
        }
      }
    }

    if (!resolvedDoc || resolvedDoc.trashedAt !== null) {
      return false;
    }
    if (!isDocumentScopePermitted(conn, resolvedDoc.spaceId, resolvedDoc.tags)) {
      return false;
    }

    if (!existingDoc) {
      queryClient.setQueryData<DocumentRecord>(docKey, (prev) => prev ?? resolvedDoc);
    }

    if (resolvedDoc.kind === "outline") {
      const outlineKey = inkadeQueryKeys.outlineNodes(documentId);
      if (queryClient.getQueryData(outlineKey) === undefined) {
        const storeOrder = sourceStore
          ? [sourceStore, ...candidateStores.filter((s) => s !== sourceStore)]
          : candidateStores;
        for (const store of storeOrder) {
          const nodes = await readReplicaOutlineNodes(store, documentId).catch(() => []);
          if (nodes.length > 0) {
            queryClient.setQueryData<readonly OutlineNode[]>(outlineKey, (prev) => prev ?? nodes);
            break;
          }
        }
      }
    }

    return true;
  } catch {
    // intentional-fallback: prewarm is opportunistic and must never surface errors or block navigation.
    return false;
  }
}

export interface MobileDocumentPrefetchTarget {
  readonly documentId: DocumentId;
  readonly spaceIdHint?: SpaceId | null | undefined;
  readonly tagsHint?: readonly string[] | undefined;
}

/**
 * Returns an opportunistic `onPressIn` callback that warms local replica document/outline caches
 * into the active `QueryClient`, safely falling back to `mobileQueryClient` outside providers.
 */
export function usePrefetchMobileDocument(): (target: MobileDocumentPrefetchTarget) => Promise<boolean> {
  const queryClient = useContext(QueryClientContext) ?? mobileQueryClient;
  const syncCtx = useOptionalSyncEngine();
  const replicaStore = syncCtx?.replicaStore;

  return useCallback(
    (target: MobileDocumentPrefetchTarget) =>
      prefetchMobileDocumentFromReplica({
        queryClient,
        documentId: target.documentId,
        replicaStore,
        spaceIdHint: target.spaceIdHint,
        tagsHint: target.tagsHint,
      }),
    [queryClient, replicaStore],
  );
}
