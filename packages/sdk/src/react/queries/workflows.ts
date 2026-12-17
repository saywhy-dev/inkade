import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import type { InkadeClient, ListWorkflowStatesParams } from "../../client.ts";
import { inkadeQueryKeys, type WorkflowStateListFilter } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import { readReplicaWorkflowStates } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedFields,
  type BaseQueryOptions,
} from "./query-helpers.ts";

const WORKFLOW_FILTER_KEYS = [
  "scopeType",
  "scopeId",
] as const satisfies readonly (keyof WorkflowStateListFilter)[];

function pickDefinedWorkflowFilter(params: ListWorkflowStatesParams = {}): WorkflowStateListFilter {
  return pickDefinedFields(params, WORKFLOW_FILTER_KEYS);
}

export const workflowQueryOptions = {
  workflowStates: (client: InkadeClient, params: ListWorkflowStatesParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workflowStates(pickDefinedWorkflowFilter(params)),
      queryFn: () => client.workflows.listStates(params),
    }),

  workflowState: (client: InkadeClient, stateId: WorkflowStateId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workflowState(stateId),
      queryFn: () => client.workflows.getState(stateId),
    }),
};

export function useInkadeWorkflowStates(
  params: ListWorkflowStatesParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly WorkflowStateRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const filter = pickDefinedWorkflowFilter(params);
  const queryKey = inkadeQueryKeys.workflowStates(filter);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaWorkflowStates(replicaStore, filter),
    shouldSeed: (states, hasBootstrap) => hasBootstrap || states.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<readonly WorkflowStateRecord[]>({
        syncCtx,
        entityType: "workflow_state",
        fetchRemote: () => requireInkadeClient(client).workflows.listStates(params),
        readReplica: (replicaStore) => readReplicaWorkflowStates(replicaStore, filter),
      }),
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "workflow_state"),
    ),
  });
}

export function useInkadeWorkflowState(
  stateId: WorkflowStateId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<WorkflowStateRecord> {
  const client = useInkadeClient();
  return useQuery<WorkflowStateRecord>(
    nullableIdQuery<WorkflowStateRecord, WorkflowStateId>(
      stateId,
      inkadeQueryKeys.workflowStatePrefix(),
      "stateId is required",
      (id) => workflowQueryOptions.workflowState(client, id),
      options,
    ),
  );
}
