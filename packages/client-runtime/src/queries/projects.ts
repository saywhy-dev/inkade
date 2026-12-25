import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  ProjectId,
  ProjectMilestoneRecord,
  ProjectWithTaskStats,
  ResolvedHierarchicalGuidance,
} from "@inkade/core";
import type { InkadeClient, ListProjectsParams } from "@inkade/sdk";
import { inkadeQueryKeys, type ProjectListFilter } from "@inkade/sdk";
import { useInkadeClient, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  DEFAULT_REPLICA_FALLBACK_STALE_TIME,
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import {
  readReplicaProjectWithTaskStats,
  readReplicaProjectsWithTaskStats,
} from "../replica/replica-project-stats.ts";
import { readReplicaProjectMilestones } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedFields,
  type BaseQueryOptions,
} from "./query-helpers.ts";

const PROJECT_FILTER_KEYS = [
  "spaceId",
  "status",
  "includeArchived",
] as const satisfies readonly (keyof ProjectListFilter)[];

function pickDefinedProjectFilter(params: ListProjectsParams = {}): ProjectListFilter {
  return pickDefinedFields(params, PROJECT_FILTER_KEYS);
}

export const projectQueryOptions = {
  projects: (client: InkadeClient, params: ListProjectsParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.projects(pickDefinedProjectFilter(params)),
      queryFn: () => client.projects.list(params),
    }),

  project: (client: InkadeClient, projectId: ProjectId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.project(projectId),
      queryFn: () => client.projects.get(projectId),
    }),

  projectMilestones: (client: InkadeClient, projectId: ProjectId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.projectMilestones(projectId),
      queryFn: () => client.projects.listMilestones(projectId),
    }),

  projectGuidance: (client: InkadeClient, projectId: ProjectId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.projectGuidance(projectId),
      queryFn: () => client.projects.getGuidance(projectId),
    }),
};

export function useInkadeProjects(
  params: ListProjectsParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly ProjectWithTaskStats[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const filter = pickDefinedProjectFilter(params);
  const includeArchived = filter.includeArchived === true;
  const queryKey = inkadeQueryKeys.projects(filter);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled: enabled && !includeArchived,
    syncCtx,
    readReplica: (replicaStore) => readReplicaProjectsWithTaskStats(replicaStore, filter),
    shouldSeed: (projects, hasBootstrap) => hasBootstrap || projects.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<readonly ProjectWithTaskStats[]>({
        syncCtx,
        entityType: "project",
        forceRemote: includeArchived,
        fetchRemote: () => requireInkadeClient(client).projects.list(params),
        readReplica: (replicaStore) => readReplicaProjectsWithTaskStats(replicaStore, filter),
      }),
    ...applyBaseOptions(
      options,
      true,
      includeArchived
        ? DEFAULT_REPLICA_FALLBACK_STALE_TIME
        : resolveReplicaFirstStaleTime(isReplicaFresh, "project"),
    ),
  });
}

export function useInkadeProject(
  projectId: ProjectId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<ProjectWithTaskStats> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = projectId
    ? inkadeQueryKeys.project(projectId)
    : [...inkadeQueryKeys.projectPrefix(), null];
  const enabled = Boolean(projectId) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  const readSingle = async (replicaStore: NonNullable<typeof syncCtx>["replicaStore"]): Promise<ProjectWithTaskStats | null> => {
    if (!replicaStore || !projectId) return null;
    return readReplicaProjectWithTaskStats(replicaStore, projectId);
  };

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readSingle(replicaStore),
  });

  return useQuery<ProjectWithTaskStats>({
    queryKey,
    queryFn: () => {
      if (!projectId) {
        return Promise.reject(new Error("projectId is required"));
      }
      return executeReplicaFirstQuery<ProjectWithTaskStats>({
        syncCtx,
        entityType: "project",
        fetchRemote: () => requireInkadeClient(client).projects.get(projectId),
        readReplica: (replicaStore) => readSingle(replicaStore),
        emptyErrorMessage: `Project ${projectId} is not available offline`,
      });
    },
    ...applyBaseOptions(
      options,
      Boolean(projectId),
      resolveReplicaFirstStaleTime(isReplicaFresh, "project"),
    ),
  });
}

export function useInkadeProjectMilestones(
  projectId: ProjectId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly ProjectMilestoneRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = projectId
    ? inkadeQueryKeys.projectMilestones(projectId)
    : [...inkadeQueryKeys.projectMilestonesPrefix(), null];
  const enabled = Boolean(projectId) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      projectId ? readReplicaProjectMilestones(replicaStore, projectId) : Promise.resolve([]),
    shouldSeed: (items, hasBootstrap) => hasBootstrap || items.length > 0,
  });

  return useQuery<readonly ProjectMilestoneRecord[]>({
    queryKey,
    queryFn: () => {
      if (!projectId) {
        return Promise.reject(new Error("projectId is required"));
      }
      return executeReplicaFirstQuery<readonly ProjectMilestoneRecord[]>({
        syncCtx,
        entityType: "project_milestone",
        fetchRemote: () => requireInkadeClient(client).projects.listMilestones(projectId),
        readReplica: (replicaStore) => readReplicaProjectMilestones(replicaStore, projectId),
      });
    },
    ...applyBaseOptions(
      options,
      Boolean(projectId),
      resolveReplicaFirstStaleTime(isReplicaFresh, "project_milestone"),
    ),
  });
}

export function useInkadeProjectGuidance(
  projectId: ProjectId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<ResolvedHierarchicalGuidance> {
  const client = useInkadeClient();
  return useQuery<ResolvedHierarchicalGuidance>(
    nullableIdQuery<ResolvedHierarchicalGuidance, ProjectId>(
      projectId,
      ["inkade", "project-guidance"],
      "projectId is required",
      (id) => projectQueryOptions.projectGuidance(client, id),
      options,
    ),
  );
}
