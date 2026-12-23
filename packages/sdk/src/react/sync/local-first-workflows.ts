import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  CreateWorkflowStateInput,
  SyncUpsertWorkflowStateInput,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  isPrefixedId,
  WORKFLOW_SCOPE_TYPES,
  CORE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaWorkflowStates } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstUpsertWorkflowStateInput {
  readonly stateId?: WorkflowStateId | undefined;
  readonly input: SyncUpsertWorkflowStateInput;
}

export interface LocalFirstDeleteWorkflowStateInput {
  readonly stateId: WorkflowStateId;
  readonly fallbackStateId: WorkflowStateId;
}

export interface LocalFirstWorkflowStateResult {
  readonly state: WorkflowStateRecord | null;
  readonly mutationId: string | null;
}

export interface UseLocalFirstWorkflowMutationsResult {
  readonly upsertState: UseMutationResult<
    LocalFirstWorkflowStateResult,
    Error,
    LocalFirstUpsertWorkflowStateInput
  >;
  readonly removeState: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteWorkflowStateInput
  >;
}

interface WorkflowRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

async function syncWorkflowCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  if (!replicaStore) return;
  const states = await readReplicaWorkflowStates(replicaStore);
  queryClient.setQueryData(inkadeQueryKeys.workflowStates({}), states);
}

async function runUpsertWorkflowState(
  deps: WorkflowRunnerDeps,
  vars: LocalFirstUpsertWorkflowStateInput,
): Promise<LocalFirstWorkflowStateResult> {
  if (!deps.syncCtx?.engine) {
    const client = requireInkadeClient(deps.client);
    const state = vars.stateId
      ? await client.workflows.updateState(vars.stateId, vars.input)
      : await client.workflows.createState(vars.input as CreateWorkflowStateInput);
    deps.queryClient.setQueryData(inkadeQueryKeys.workflowState(state.id), state);
    await Promise.all(inkadeInvalidations.workflowStateChanged(deps.queryClient));
    return { state, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const stateId = vars.stateId ?? createClientDeterministicId(ID_PREFIXES.workflowState);
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<WorkflowStateRecord>("workflow_state", stateId)
    : null;
  const existing = existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
  const nowIso = new Date().toISOString();

  let optimistic: WorkflowStateRecord | null = null;
  if (existing) {
    const patch = vars.input;
    optimistic = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
      ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
      updatedAt: nowIso,
    };
  } else if ("category" in vars.input && vars.input.category) {
    const createInput = vars.input as CreateWorkflowStateInput;
    const workspaceId = await resolveWorkspaceId(replicaStore, deps.queryClient);
    optimistic = {
      id: stateId,
      workspaceId,
      scopeType: createInput.scopeType ?? "workspace",
      scopeId: createInput.scopeId ?? null,
      name: createInput.name,
      category: createInput.category,
      color: createInput.color ?? "slate",
      position: createInput.position ?? 0,
      isDefault: createInput.isDefault ?? false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.upsert",
      entityType: "workflow_state",
      entityId: stateId,
      payload: vars.input,
    },
    ...(optimistic && replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("workflow_state", stateId, optimistic, {
                existing: existingEntity,
                spaceId:
                  optimistic.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space &&
                  isPrefixedId(ID_PREFIXES.space, optimistic.scopeId)
                    ? optimistic.scopeId
                    : null,
                scopeRootType: optimistic.scopeType,
                scopeRootId: optimistic.scopeId ?? optimistic.workspaceId,
                version: null,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (optimistic && replicaStore) {
    await syncWorkflowCaches(deps.queryClient, replicaStore);
  }
  if (optimistic) deps.queryClient.setQueryData(inkadeQueryKeys.workflowState(stateId), optimistic);
  return { state: optimistic, mutationId: record.mutationId };
}

async function runRemoveWorkflowState(
  deps: WorkflowRunnerDeps,
  vars: LocalFirstDeleteWorkflowStateInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).workflows.deleteState(vars.stateId, {
      fallbackStateId: vars.fallbackStateId,
    });
    await Promise.all(inkadeInvalidations.workflowStateChanged(deps.queryClient));
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.lifecycle",
      entityType: "workflow_state",
      entityId: vars.stateId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete,
      transitionParams: { fallbackStateId: vars.fallbackStateId },
    },
    ...(replicaStore
      ? {
          projection: {
            deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, entityId: vars.stateId }],
          },
        }
      : {}),
  });
  if (replicaStore) {
    await syncWorkflowCaches(deps.queryClient, replicaStore);
  }
  deps.queryClient.removeQueries({ queryKey: inkadeQueryKeys.workflowState(vars.stateId) });
  return { mutationId: record.mutationId };
}

/** Local-first Sync V3 workflow state mutations (`upsertState`, `removeState`). */
export function useLocalFirstWorkflowMutations(): UseLocalFirstWorkflowMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: WorkflowRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const upsertState = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpsertWorkflowStateInput) => runUpsertWorkflowState(deps, vars),
  });
  const removeState = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteWorkflowStateInput) => runRemoveWorkflowState(deps, vars),
  });

  return { upsertState, removeState };
}
