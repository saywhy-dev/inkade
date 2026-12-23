import {
  asWorkspaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  type CreateSavedViewInput,
  type SavedView,
  type SavedViewId,
  type Space,
  type UpdateSavedViewInput,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import { inkadeInvalidations, inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import { buildReplicaEntityRecord, useOptionalSyncEngine } from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

function resolveSavedViewWorkspaceId(queryClient: QueryClient): WorkspaceId {
  const whoami = queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami());
  if (whoami?.workspaceId) return whoami.workspaceId;
  const spaces = queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
  if (spaces?.[0]?.workspaceId) return spaces[0].workspaceId;
  return asWorkspaceId("ws_default");
}

function upsertSavedViewInCache(queryClient: QueryClient, view: SavedView): void {
  queryClient.setQueryData<readonly SavedView[]>(inkadeQueryKeys.savedViews(), (prev) => {
    const list = prev ?? [];
    const idx = list.findIndex((item) => item.id === view.id);
    if (idx === -1) return [...list, view];
    return list.map((item) => (item.id === view.id ? view : item));
  });
}

function removeSavedViewFromCache(queryClient: QueryClient, viewId: SavedViewId): void {
  queryClient.setQueryData<readonly SavedView[]>(inkadeQueryKeys.savedViews(), (prev) =>
    (prev ?? []).filter((item) => item.id !== viewId),
  );
}

/**
 * Local-first SavedView mutations (`create`, `update`, `remove`).
 * Routes atomically through `SyncEngine.enqueueMutationWithProjection` when mounted,
 * and falls back directly to online REST when degraded (`!syncCtx?.engine`).
 */
export function useLocalFirstSavedViewMutations() {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();

  const create = useMutation({
    networkMode: "always",
    mutationFn: async (input: CreateSavedViewInput): Promise<SavedView> => {
      if (!syncCtx?.engine) {
        const created = await client.savedViews.create(input);
        upsertSavedViewInCache(queryClient, created);
        await Promise.all(inkadeInvalidations.savedViewChanged(queryClient));
        return created;
      }
      const viewId = createClientDeterministicId(ID_PREFIXES.savedView);
      const nowIso = new Date().toISOString();
      const workspaceId = resolveSavedViewWorkspaceId(queryClient);
      const optimistic: SavedView = {
        id: viewId,
        workspaceId,
        targetEntityType: input.targetEntityType ?? "document",
        name: input.name,
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        filter: input.filter ?? {},
        displayMode: input.displayMode ?? "grid",
        groupByField: input.groupByField ?? null,
        visibleColumns: input.visibleColumns ?? null,
        columnWidths: input.columnWidths ?? null,
        sortRules: input.sortRules
          ? input.sortRules.map((rule) => ({ field: rule.field, dir: rule.dir ?? "desc" }))
          : null,
        sortOrder: input.sortOrder ?? 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const replicaStore = syncCtx.replicaStore;
      await syncCtx.engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: viewId,
          payload: input,
        },
        ...(replicaStore
          ? {
              projection: {
                puts: [
                  buildReplicaEntityRecord("saved_view", viewId, optimistic, {
                    spaceId: null,
                    scopeRootType: CORE_ENTITY_TYPES.byKey.SavedView,
                    scopeRootId: viewId,
                    version: null,
                    updatedAt: nowIso,
                  }),
                ],
              },
            }
          : {}),
      });
      upsertSavedViewInCache(queryClient, optimistic);
      return optimistic;
    },
  });

  const update = useMutation({
    networkMode: "always",
    mutationFn: async (params: {
      readonly view: SavedView;
      readonly patch: UpdateSavedViewInput;
    }): Promise<SavedView> => {
      const { view, patch } = params;
      if (!syncCtx?.engine) {
        const updated = await client.savedViews.update(view.id, patch);
        upsertSavedViewInCache(queryClient, updated);
        await Promise.all(inkadeInvalidations.savedViewChanged(queryClient));
        return updated;
      }
      const nowIso = new Date().toISOString();
      const optimistic: SavedView = {
        ...view,
        ...(patch.targetEntityType !== undefined ? { targetEntityType: patch.targetEntityType } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon ?? undefined } : {}),
        ...(patch.color !== undefined ? { color: patch.color ?? undefined } : {}),
        ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
        ...(patch.displayMode !== undefined ? { displayMode: patch.displayMode } : {}),
        ...(patch.groupByField !== undefined ? { groupByField: patch.groupByField } : {}),
        ...(patch.visibleColumns !== undefined ? { visibleColumns: patch.visibleColumns } : {}),
        ...(patch.columnWidths !== undefined ? { columnWidths: patch.columnWidths } : {}),
        ...(patch.sortRules !== undefined ? { sortRules: patch.sortRules } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: nowIso,
      };
      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<SavedView>("saved_view", view.id)
        : null;
      await syncCtx.engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: view.id,
          payload: patch,
        },
        ...(replicaStore
          ? {
              projection: {
                puts: [
                  buildReplicaEntityRecord("saved_view", view.id, optimistic, {
                    existing: existingEntity,
                    spaceId: null,
                    scopeRootType: CORE_ENTITY_TYPES.byKey.SavedView,
                    scopeRootId: view.id,
                    version: null,
                    updatedAt: nowIso,
                  }),
                ],
              },
            }
          : {}),
      });
      upsertSavedViewInCache(queryClient, optimistic);
      return optimistic;
    },
  });

  const remove = useMutation({
    networkMode: "always",
    mutationFn: async (viewId: SavedViewId): Promise<void> => {
      if (!syncCtx?.engine) {
        await client.savedViews.delete(viewId);
        removeSavedViewFromCache(queryClient, viewId);
        await Promise.all(inkadeInvalidations.savedViewChanged(queryClient));
        return;
      }
      const replicaStore = syncCtx.replicaStore;
      await syncCtx.engine.enqueueMutationWithProjection({
        op: {
          op: "object.lifecycle",
          entityType: "saved_view",
          entityId: viewId,
          transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete,
        },
        ...(replicaStore
          ? { projection: { deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.SavedView, entityId: viewId }] } }
          : {}),
      });
      removeSavedViewFromCache(queryClient, viewId);
    },
  });

  return useMemo(() => ({ create, update, remove }), [create, remove, update]);
}
