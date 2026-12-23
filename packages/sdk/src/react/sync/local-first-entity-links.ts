import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  CreateEntityLinkInput,
  DocumentId,
  EntityLinkRecord,
  LinkId,
  UpdateEntityLinkInput,
} from "@inkade/core";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  ENTITY_LINK_REANCHOR_STATUSES,
} from "@inkade/core/pure";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { syncEntityLinkCachesFromReplica } from "../replica/replica-cache-sync.ts";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, toReplicaSyncEntityType } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstCreateEntityLinkInput {
  readonly id?: LinkId | undefined;
  readonly input: CreateEntityLinkInput;
}

export interface LocalFirstUpdateEntityLinkInput {
  readonly linkId: LinkId;
  readonly patch: UpdateEntityLinkInput;
  readonly baseVersion?: number | undefined;
  readonly targetDocumentId?: DocumentId | undefined;
}

export interface LocalFirstDeleteEntityLinkInput {
  readonly linkId: LinkId;
  readonly targetDocumentId?: DocumentId | undefined;
}

export interface LocalFirstEntityLinkResult {
  readonly link: EntityLinkRecord | null;
  readonly mutationId: string | null;
}

export interface UseLocalFirstEntityLinkMutationsResult {
  readonly create: UseMutationResult<LocalFirstEntityLinkResult, Error, LocalFirstCreateEntityLinkInput>;
  readonly update: UseMutationResult<LocalFirstEntityLinkResult, Error, LocalFirstUpdateEntityLinkInput>;
  readonly remove: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteEntityLinkInput
  >;
}

interface LinkRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

const DEFAULT_SPACE_ID = asSpaceId("spc_default");

async function runCreateLink(
  deps: LinkRunnerDeps,
  vars: LocalFirstCreateEntityLinkInput,
): Promise<LocalFirstEntityLinkResult> {
  if (!deps.syncCtx?.engine) {
    const link = await requireInkadeClient(deps.client).links.create(vars.input);
    await Promise.all(
      inkadeInvalidations.entityLinkChanged(
        deps.queryClient,
        link.dstType === CORE_ENTITY_TYPES.byKey.Document && link.dstId ? (link.dstId as DocumentId) : undefined,
      ),
    );
    return { link, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const linkId = vars.id ?? createClientDeterministicId(ID_PREFIXES.link);
  const nowIso = new Date().toISOString();
  const srcSyncType = toReplicaSyncEntityType(vars.input.srcType);
  const dstSyncType = toReplicaSyncEntityType(vars.input.dstType);
  const [workspaceId, srcEntity, dstEntity] = await Promise.all([
    resolveWorkspaceId(replicaStore, deps.queryClient),
    replicaStore && srcSyncType
      ? replicaStore.getEntity(srcSyncType, vars.input.srcId)
      : Promise.resolve(null),
    replicaStore && dstSyncType && vars.input.dstId
      ? replicaStore.getEntity(dstSyncType, vars.input.dstId)
      : Promise.resolve(null),
  ]);

  const srcSpaceId = srcEntity?.spaceId ?? DEFAULT_SPACE_ID;
  const optimistic: EntityLinkRecord = {
    id: linkId,
    workspaceId,
    srcType: vars.input.srcType,
    srcId: vars.input.srcId,
    srcSpaceId,
    dstType: vars.input.dstType,
    dstId: vars.input.dstId ?? null,
    dstSpaceId: dstEntity?.spaceId ?? null,
    dstUnresolvedKey: vars.input.dstUnresolvedKey ?? null,
    relationKind: vars.input.relationKind ?? "relates_to",
    anchor: vars.input.anchor ?? null,
    reanchorStatus: ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: linkId,
      input: vars.input,
    },
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("entity_link", linkId, optimistic, {
                spaceId: srcSpaceId,
                scopeRootType: toReplicaSyncEntityType(optimistic.srcType),
                scopeRootId: optimistic.srcId,
                version: 1,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (replicaStore) {
    await syncEntityLinkCachesFromReplica(deps.queryClient, replicaStore);
  }
  return { link: optimistic, mutationId: record.mutationId };
}

async function runUpdateLink(
  deps: LinkRunnerDeps,
  vars: LocalFirstUpdateEntityLinkInput,
): Promise<LocalFirstEntityLinkResult> {
  if (!deps.syncCtx?.engine) {
    const link = await requireInkadeClient(deps.client).links.update(vars.linkId, vars.patch);
    await Promise.all(
      inkadeInvalidations.entityLinkChanged(
        deps.queryClient,
        vars.targetDocumentId ??
          (link.dstType === CORE_ENTITY_TYPES.byKey.Document && link.dstId ? (link.dstId as DocumentId) : undefined),
      ),
    );
    return { link, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<EntityLinkRecord>("entity_link", vars.linkId)
    : null;
  const existing = existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
  const nowIso = new Date().toISOString();
  const updated: EntityLinkRecord | null = existing
    ? {
        ...existing,
        ...(vars.patch.dstId !== undefined ? { dstId: vars.patch.dstId } : {}),
        ...(vars.patch.dstUnresolvedKey !== undefined
          ? { dstUnresolvedKey: vars.patch.dstUnresolvedKey }
          : {}),
        ...(vars.patch.relationKind !== undefined ? { relationKind: vars.patch.relationKind } : {}),
        ...(vars.patch.anchor !== undefined ? { anchor: vars.patch.anchor } : {}),
        ...(vars.patch.reanchorStatus !== undefined
          ? { reanchorStatus: vars.patch.reanchorStatus }
          : {}),
        updatedAt: nowIso,
      }
    : null;

  const baseVersion = vars.baseVersion ?? existing?.version;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: vars.linkId,
      ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}),
      patch: vars.patch,
    },
    ...(updated && replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("entity_link", vars.linkId, updated, {
                existing: existingEntity,
                spaceId: updated.srcSpaceId,
                scopeRootType: toReplicaSyncEntityType(updated.srcType),
                scopeRootId: updated.srcId,
                version: updated.version,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (updated && replicaStore) {
    await syncEntityLinkCachesFromReplica(deps.queryClient, replicaStore);
  }
  return { link: updated, mutationId: record.mutationId };
}

async function runRemoveLink(
  deps: LinkRunnerDeps,
  vars: LocalFirstDeleteEntityLinkInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).links.delete(vars.linkId);
    await Promise.all(inkadeInvalidations.entityLinkChanged(deps.queryClient, vars.targetDocumentId));
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_link",
      action: "delete",
      entityId: vars.linkId,
    },
    ...(replicaStore
      ? {
          projection: {
            deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.EntityLink, entityId: vars.linkId }],
          },
        }
      : {}),
  });
  await syncEntityLinkCachesFromReplica(deps.queryClient, replicaStore ?? null);
  return { mutationId: record.mutationId };
}

/** Local-first Sync V3 entity link mutations (`create`, `update`, `remove`). */
export function useLocalFirstEntityLinkMutations(): UseLocalFirstEntityLinkMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: LinkRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const create = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstCreateEntityLinkInput) => runCreateLink(deps, vars),
  });
  const update = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpdateEntityLinkInput) => runUpdateLink(deps, vars),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteEntityLinkInput) => runRemoveLink(deps, vars),
  });

  return { create, update, remove };
}
