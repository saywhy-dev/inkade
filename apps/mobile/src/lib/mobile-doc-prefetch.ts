import {
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type Space,
  type SpaceId,
  type TokenScope,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  readReplicaDocument,
  readReplicaOutlineNodes,
  readReplicaSpaces,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { useCallback, useContext } from "react";
import { mobileQueryClient } from "../api/mobile-client-factory.ts";
import { useAppStore } from "../store/app-store.ts";

function readCachedSpaces(queryClient: QueryClient): readonly Pick<Space, "id" | "parentId">[] {
  return (
    queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(true)) ??
    queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false)) ??
    []
  );
}

function resolvePreflightAllowlist<T>(
  hint: unknown,
  allowlist: T[] | undefined,
): T[] | undefined {
  if (hint !== undefined) return allowlist;
  if (allowlist !== undefined && allowlist.length === 0) return [];
  return undefined;
}

function isPreflightHintPermitted(
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  hints: {
    readonly spaceIdHint?: SpaceId | null | undefined;
    readonly tagsHint?: readonly string[] | undefined;
    readonly trustTierHint?: ContentTrustTier | undefined;
  },
): boolean {
  const { spaceIdHint, tagsHint, trustTierHint } = hints;
  let effectiveSpaceIds: TokenScope["spaceIds"] = "*";
  if (spaceIdHint !== undefined) {
    effectiveSpaceIds = scope.spaceIds;
  } else if (scope.spaceIds !== "*" && scope.spaceIds.length === 0) {
    effectiveSpaceIds = [];
  }
  const effectiveTagAllowlist = resolvePreflightAllowlist(tagsHint, scope.tagAllowlist);
  const effectiveTrustTiers = resolvePreflightAllowlist(trustTierHint, scope.allowedTrustTiers);

  const preflightScope: TokenScope = {
    permission: scope.permission,
    spaceIds: effectiveSpaceIds,
    includeDescendants: scope.includeDescendants,
    ...(effectiveTagAllowlist !== undefined ? { tagAllowlist: effectiveTagAllowlist } : {}),
    ...(scope.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: scope.allowedEntityTypes }
      : {}),
    ...(effectiveTrustTiers !== undefined ? { allowedTrustTiers: effectiveTrustTiers } : {}),
    denyHardDelete: scope.denyHardDelete,
    ...(scope.allowGovernanceMutation !== undefined
      ? { allowGovernanceMutation: scope.allowGovernanceMutation }
      : {}),
  };

  return evaluateScopeAccess(
    preflightScope,
    "read",
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      spaceId: spaceIdHint ?? null,
      ...(tagsHint !== undefined ? { tags: tagsHint } : {}),
      ...(trustTierHint !== undefined ? { trustTier: trustTierHint } : {}),
    },
    allSpaces,
  ).allowed;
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
  readonly trustTierHint?: ContentTrustTier | undefined;
}

/**
 * Warms TanStack Query caches (`document` and, for outlines, `outlineNodes`) from the local
 * sync replica during press-in / in-stack transitions. Fails closed on connection, scope, or
 * trashed records without navigating, throwing, or surfacing errors to the user.
 */
export async function prefetchMobileDocumentFromReplica(
  options: PrefetchMobileDocumentOptions,
): Promise<boolean> {
  const { queryClient, documentId, replicaStore, spaceIdHint, tagsHint, trustTierHint } = options;
  try {
    const conn = useAppStore.getState().connection;
    if (conn.status !== "connected") {
      return false;
    }
    const scope = conn.whoami.scope;
    let allSpaces = readCachedSpaces(queryClient);
    const canPreflightSpaceCheck =
      allSpaces.length > 0 ||
      scope.spaceIds === "*" ||
      !scope.includeDescendants ||
      spaceIdHint === undefined;
    if (
      canPreflightSpaceCheck &&
      !isPreflightHintPermitted(scope, allSpaces, { spaceIdHint, tagsHint, trustTierHint })
    ) {
      return false;
    }

    const docKey = inkadeQueryKeys.document(documentId);
    const existingDoc = queryClient.getQueryData<DocumentRecord>(docKey);
    const candidateStores = await resolveReplicaStoresForPrefetch(replicaStore);

    if (allSpaces.length === 0 && scope.spaceIds !== "*" && scope.includeDescendants) {
      for (const store of candidateStores) {
        const replicaSpaces = await readReplicaSpaces(store, { includeArchived: true }).catch(() => []);
        if (replicaSpaces.length > 0) {
          allSpaces = replicaSpaces;
          break;
        }
      }
    }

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
    const scopeDecision = evaluateScopeAccess(
      scope,
      "read",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: resolvedDoc.spaceId,
        tags: resolvedDoc.tags,
        ...(resolvedDoc.trustTier !== undefined ? { trustTier: resolvedDoc.trustTier } : {}),
      },
      allSpaces,
    );
    if (!scopeDecision.allowed) {
      return false;
    }

    if (!existingDoc) {
      queryClient.setQueryData<DocumentRecord>(docKey, (prev) => prev ?? resolvedDoc);
    }

    if (resolvedDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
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
  readonly trustTierHint?: ContentTrustTier | undefined;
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
        trustTierHint: target.trustTierHint,
      }),
    [queryClient, replicaStore],
  );
}
