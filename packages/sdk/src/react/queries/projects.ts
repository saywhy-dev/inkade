import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  ProjectId,
  ProjectMilestoneRecord,
  ProjectRecord,
  ResolvedHierarchicalGuidance,
} from "@inkade/core";
import type { InkadeClient, ListProjectsParams } from "../../client.ts";
import { inkadeQueryKeys, type ProjectListFilter } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeQueryWithReplicaFallback,
  requireInkadeClient,
  usePrimeQueryFromReplica,
} from "../replica/replica-fallback.ts";
import { readReplicaProjects } from "../replica/replica-readers.ts";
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
): UseQueryResult<readonly ProjectRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const filter = pickDefinedProjectFilter(params);
  const queryKey = inkadeQueryKeys.projects(filter);
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaProjects(replicaStore, filter),
    shouldSeed: (projects, hasBootstrap) => hasBootstrap || projects.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<readonly ProjectRecord[]>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).projects.list(params),
        readReplica: (replicaStore) => readReplicaProjects(replicaStore, filter),
      }),
    ...applyBaseOptions(options),
  });
}

export function useInkadeProject(
  projectId: ProjectId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<ProjectRecord> {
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

  const readSingle = async (replicaStore: NonNullable<typeof syncCtx>["replicaStore"]): Promise<ProjectRecord | null> => {
    if (!replicaStore || !projectId) return null;
    const all = await readReplicaProjects(replicaStore, { includeArchived: true });
    return all.find((p) => p.id === projectId) ?? null;
  };

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readSingle(replicaStore),
  });

  return useQuery<ProjectRecord>({
    queryKey,
    queryFn: () => {
      if (!projectId) {
        return Promise.reject(new Error("projectId is required"));
      }
      return executeQueryWithReplicaFallback<ProjectRecord>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).projects.get(projectId),
        readReplica: (replicaStore) => readSingle(replicaStore),
        emptyErrorMessage: `Project ${projectId} is not available offline`,
      });
    },
    ...applyBaseOptions(options, Boolean(projectId)),
  });
}

export function useInkadeProjectMilestones(
  projectId: ProjectId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly ProjectMilestoneRecord[]> {
  const client = useInkadeClient();
  return useQuery<readonly ProjectMilestoneRecord[]>(
    nullableIdQuery<readonly ProjectMilestoneRecord[], ProjectId>(
      projectId,
      ["inkade", "project-milestones"],
      "projectId is required",
      (id) => projectQueryOptions.projectMilestones(client, id),
      options,
    ),
  );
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
