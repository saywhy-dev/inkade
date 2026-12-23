import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  CreateSpaceInput,
  Space,
  SpaceId,
  SyncUpsertSpaceInput,
} from "@inkade/core";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  isPlainRecord,
  slugifyTitle,
  CORE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { hydrateDocumentListsFromReplica } from "../replica/replica-hydrate.ts";
import { buildReplicaEntityRecord, readReplicaSpaces } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstUpsertSpaceInput {
  readonly spaceId?: SpaceId | undefined;
  readonly input: SyncUpsertSpaceInput;
}

export interface LocalFirstSpaceResult {
  readonly space: Space;
  readonly mutationId: string | null;
}

export interface LocalFirstArchiveSpaceInput {
  readonly spaceId: SpaceId;
  readonly archived?: boolean | undefined;
}

export interface LocalFirstDeleteSpaceInput {
  readonly spaceId: SpaceId;
}

export interface UseLocalFirstSpaceMutationsResult {
  readonly upsert: UseMutationResult<LocalFirstSpaceResult, Error, LocalFirstUpsertSpaceInput>;
  readonly archive: UseMutationResult<
    { readonly space: Space | null; readonly mutationId: string | null },
    Error,
    LocalFirstArchiveSpaceInput
  >;
  readonly remove: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteSpaceInput
  >;
}

interface SpaceRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

async function syncSpaceCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  if (!replicaStore) return;
  const [activeSpaces, allSpaces] = await Promise.all([
    readReplicaSpaces(replicaStore, { includeArchived: false }),
    readReplicaSpaces(replicaStore, { includeArchived: true }),
  ]);
  queryClient.setQueryData(inkadeQueryKeys.spaces(false), activeSpaces);
  queryClient.setQueryData(inkadeQueryKeys.spaces(true), allSpaces);
}

function assertNoSpaceParentCycle(
  spaceId: SpaceId,
  parentId: SpaceId | null | undefined,
  spaces: readonly Space[],
): void {
  if (!parentId) return;
  if (parentId === spaceId) {
    throw new InkadeError("INVALID_PARENT_CYCLE", "Space cannot be its own parent");
  }
  const parentById = new Map(spaces.map((s) => [s.id, s.parentId]));
  const visited = new Set<SpaceId>([spaceId]);
  let cursor: SpaceId | null | undefined = parentId;
  while (cursor) {
    if (visited.has(cursor)) {
      throw new InkadeError("INVALID_PARENT_CYCLE", "Space parent hierarchy cannot form a cycle");
    }
    visited.add(cursor);
    cursor = parentById.get(cursor);
  }
}

async function runUpsertSpace(
  deps: SpaceRunnerDeps,
  vars: LocalFirstUpsertSpaceInput,
): Promise<LocalFirstSpaceResult> {
  const { syncCtx, client, queryClient } = deps;
  if (!syncCtx?.engine) {
    if (vars.spaceId && vars.input.parentId !== undefined) {
      const cachedSpaces =
        queryClient.getQueryData<Space[]>(inkadeQueryKeys.spaces(true)) ??
        queryClient.getQueryData<Space[]>(inkadeQueryKeys.spaces(false)) ??
        [];
      assertNoSpaceParentCycle(vars.spaceId, vars.input.parentId, cachedSpaces);
    }
    const resolvedClient = requireInkadeClient(client);
    const space = vars.spaceId
      ? await resolvedClient.spaces.update(vars.spaceId, vars.input)
      : await resolvedClient.spaces.create(vars.input as CreateSpaceInput);
    queryClient.setQueryData(inkadeQueryKeys.space(space.id), space);
    await Promise.all(inkadeInvalidations.spaceChanged(queryClient, space.id));
    return { space, mutationId: null };
  }

  const replicaStore = syncCtx.replicaStore;
  const spaceId = vars.spaceId ?? createClientDeterministicId(ID_PREFIXES.space);
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<Space>("space", spaceId)
    : null;
  const existingSpace =
    existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
  const currentSpaces = replicaStore
    ? await readReplicaSpaces(replicaStore, { includeArchived: true })
    : [];
  const nextParentId = vars.input.parentId !== undefined ? vars.input.parentId : existingSpace?.parentId;
  assertNoSpaceParentCycle(spaceId, nextParentId, currentSpaces);
  const nowIso = new Date().toISOString();

  let optimisticSpace: Space;
  if (existingSpace) {
    const patch = vars.input;
    optimisticSpace = {
      ...existingSpace,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
      ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.defaultKind !== undefined ? { defaultKind: patch.defaultKind } : {}),
      ...(patch.guidanceDocId !== undefined ? { guidanceDocId: patch.guidanceDocId } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
      updatedAt: nowIso,
    };
  } else {
    const createInput = vars.input as CreateSpaceInput;
    const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
    const name = createInput.name ?? "";
    optimisticSpace = {
      id: spaceId,
      workspaceId,
      parentId: createInput.parentId ?? null,
      slug: createInput.slug ?? slugifyTitle(name || "space"),
      name,
      icon: createInput.icon ?? null,
      color: createInput.color ?? null,
      defaultKind: createInput.defaultKind ?? null,
      guidanceDocId: createInput.guidanceDocId ?? null,
      sortOrder: createInput.sortOrder ?? currentSpaces.length,
      archivedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const { record } = await syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.upsert",
      entityType: "space",
      entityId: spaceId,
      payload: vars.input,
    },
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("space", spaceId, optimisticSpace, {
                existing: existingEntity,
                spaceId,
                scopeRootType: CORE_ENTITY_TYPES.byKey.Space,
                scopeRootId: spaceId,
                version: null,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (replicaStore) {
    await syncSpaceCaches(queryClient, replicaStore);
  }
  queryClient.setQueryData(inkadeQueryKeys.space(spaceId), optimisticSpace);
  return { space: optimisticSpace, mutationId: record.mutationId };
}

async function runArchiveSpace(
  deps: SpaceRunnerDeps,
  vars: LocalFirstArchiveSpaceInput,
): Promise<{ readonly space: Space | null; readonly mutationId: string | null }> {
  const { syncCtx, client, queryClient } = deps;
  const archived = vars.archived ?? true;
  if (!syncCtx?.engine) {
    const space = await requireInkadeClient(client).spaces.archive(vars.spaceId);
    await Promise.all(inkadeInvalidations.spaceChanged(queryClient, vars.spaceId));
    return { space, mutationId: null };
  }

  const replicaStore = syncCtx.replicaStore;
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<Space>("space", vars.spaceId)
    : null;
  const existingSpace =
    existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
  const nowIso = new Date().toISOString();

  const updatedSpace: Space | null = existingSpace
    ? { ...existingSpace, archivedAt: archived ? nowIso : null, updatedAt: nowIso }
    : null;

  const { record } = await syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.lifecycle",
      entityType: "space",
      entityId: vars.spaceId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive,
      transitionParams: { archived },
    },
    ...(updatedSpace && replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("space", vars.spaceId, updatedSpace, {
                existing: existingEntity,
                spaceId: vars.spaceId,
                scopeRootType: CORE_ENTITY_TYPES.byKey.Space,
                scopeRootId: vars.spaceId,
                version: null,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (updatedSpace) {
    if (replicaStore) {
      await syncSpaceCaches(queryClient, replicaStore);
    }
    queryClient.setQueryData(inkadeQueryKeys.space(vars.spaceId), updatedSpace);
  }
  return { space: updatedSpace, mutationId: record.mutationId };
}

async function runRemoveSpace(
  deps: SpaceRunnerDeps,
  vars: LocalFirstDeleteSpaceInput,
): Promise<{ readonly mutationId: string | null }> {
  const { syncCtx, queryClient } = deps;
  if (!syncCtx?.engine) {
    throw new Error("Direct space deletion requires an active SyncEngine instance");
  }
  const replicaStore = syncCtx.replicaStore;
  const { record } = await syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.lifecycle",
      entityType: "space",
      entityId: vars.spaceId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete,
    },
    ...(replicaStore
      ? { projection: { deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: vars.spaceId }] } }
      : {}),
  });
  if (replicaStore) {
    await syncSpaceCaches(queryClient, replicaStore);
    await hydrateDocumentListsFromReplica(queryClient, replicaStore);
  }
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.space(vars.spaceId) });
  return { mutationId: record.mutationId };
}

/**
 * Local-first space lifecycle mutations (`upsert`, `archive`, `remove`) writing optimistically
 * to `LocalReplicaStore` + `QueryClient` and enqueueing into `SyncEngine`.
 */
export function useLocalFirstSpaceMutations(): UseLocalFirstSpaceMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: SpaceRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const upsert = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpsertSpaceInput) => runUpsertSpace(deps, vars),
  });
  const archive = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstArchiveSpaceInput) => runArchiveSpace(deps, vars),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteSpaceInput) => runRemoveSpace(deps, vars),
  });

  return { upsert, archive, remove };
}
