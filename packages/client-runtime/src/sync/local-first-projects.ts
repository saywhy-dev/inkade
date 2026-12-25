import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  CreateMilestoneInput,
  CreateProjectInput,
  ProjectId,
  ProjectMilestoneId,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectWithTaskStats,
  UpdateMilestoneInput,
  UpdateProjectInput,
} from "@inkade/core";
import {
  asUserId,
  createClientDeterministicId,
  EMPTY_PROJECT_TASK_STATS,
  ID_PREFIXES,
  isPlainRecord,
  slugifyTitle,
  CORE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { InkadeClient } from "@inkade/sdk";
import { inkadeInvalidations } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import {
  readReplicaProjectsWithTaskStats,
  readReplicaProjectWithTaskStats,
  withPreservedProjectTaskStats,
} from "../replica/replica-project-stats.ts";
import { buildReplicaEntityRecord } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstCreateProjectInput {
  readonly id?: ProjectId | undefined;
  readonly input: CreateProjectInput;
}

export interface LocalFirstUpdateProjectInput {
  readonly projectId: ProjectId;
  readonly patch: UpdateProjectInput;
  readonly baseVersion?: number | undefined;
}

export interface LocalFirstProjectResult {
  readonly project: ProjectRecord | null;
  readonly mutationId: string | null;
}

export interface LocalFirstUpsertMilestoneInput {
  readonly projectId: ProjectId;
  readonly milestoneId?: ProjectMilestoneId | undefined;
  readonly input: CreateMilestoneInput | UpdateMilestoneInput;
}

export interface LocalFirstDeleteMilestoneInput {
  readonly projectId: ProjectId;
  readonly milestoneId: ProjectMilestoneId;
}

export interface UseLocalFirstProjectMutationsResult {
  readonly create: UseMutationResult<LocalFirstProjectResult, Error, LocalFirstCreateProjectInput>;
  readonly update: UseMutationResult<LocalFirstProjectResult, Error, LocalFirstUpdateProjectInput>;
  readonly remove: UseMutationResult<{ readonly mutationId: string | null }, Error, ProjectId>;
  readonly upsertMilestone: UseMutationResult<
    { readonly milestone: ProjectMilestoneRecord | null; readonly mutationId: string | null },
    Error,
    LocalFirstUpsertMilestoneInput
  >;
  readonly removeMilestone: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteMilestoneInput
  >;
}

interface ProjectRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

function matchesProjectListFilter(
  project: ProjectWithTaskStats,
  filter: Record<string, unknown>,
): boolean {
  if (filter.includeArchived !== true && project.archivedAt !== null) return false;
  if (typeof filter.spaceId === "string" && project.spaceId !== filter.spaceId) return false;
  if (typeof filter.status === "string" && project.status !== filter.status) return false;
  return true;
}

function findCachedProjectById(
  queryClient: QueryClient,
  projectId: ProjectId,
): ProjectRecord | null {
  const direct = queryClient.getQueryData<ProjectRecord>(inkadeQueryKeys.project(projectId));
  if (direct) return direct;
  const listQueries = queryClient.getQueriesData<readonly ProjectWithTaskStats[]>({
    queryKey: inkadeQueryKeys.projectsPrefix(),
  });
  for (const [, list] of listQueries) {
    if (!list) continue;
    const match = list.find((p) => p.id === projectId);
    if (match) {
      const { taskStats: _taskStats, ...record } = match;
      return record;
    }
  }
  return null;
}

async function syncProjectListCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  options?: {
    readonly deletedProjectId?: ProjectId | undefined;
  },
): Promise<void> {
  if (!replicaStore) return;
  const [active, all] = await Promise.all([
    readReplicaProjectsWithTaskStats(replicaStore, { includeArchived: false }),
    readReplicaProjectsWithTaskStats(replicaStore, { includeArchived: true }),
  ]);
  // Remote-archived projects are excluded from Sync V4 replica hydration; merge them
  // deterministically without firing pre-push `invalidateQueries` that race against outbox push.
  const archivedKey = inkadeQueryKeys.projects({ includeArchived: true });
  const activeKey = inkadeQueryKeys.projects({ includeArchived: false });
  const emptyKey = inkadeQueryKeys.projects({});
  const replicaIds = new Set(all.map((p) => p.id));
  const mergeWithPreservedArchived = (
    prev: readonly ProjectWithTaskStats[] | undefined,
  ): readonly ProjectWithTaskStats[] => {
    if (!prev || prev.length === 0) return all;
    const preserved = prev.filter(
      (p) =>
        p.archivedAt !== null &&
        !replicaIds.has(p.id) &&
        p.id !== options?.deletedProjectId,
    );
    return preserved.length > 0 ? [...all, ...preserved] : all;
  };
  const mergedAll = mergeWithPreservedArchived(
    queryClient.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey),
  );
  queryClient.setQueryData(activeKey, active);
  queryClient.setQueryData(archivedKey, mergedAll);
  queryClient.setQueryData(emptyKey, active);

  const canonicalKeys = new Set([
    JSON.stringify(activeKey),
    JSON.stringify(archivedKey),
    JSON.stringify(emptyKey),
  ]);
  const listQueries = queryClient.getQueriesData<readonly ProjectWithTaskStats[]>({
    queryKey: inkadeQueryKeys.projectsPrefix(),
  });
  for (const [queryKey, prev] of listQueries) {
    if (canonicalKeys.has(JSON.stringify(queryKey))) continue;
    const rawFilter = queryKey[2];
    const filter = isPlainRecord(rawFilter) ? rawFilter : {};
    const merged = mergeWithPreservedArchived(prev);
    queryClient.setQueryData(
      queryKey,
      merged.filter((p) => matchesProjectListFilter(p, filter)),
    );
  }
}

async function runCreateProject(
  deps: ProjectRunnerDeps,
  vars: LocalFirstCreateProjectInput,
): Promise<LocalFirstProjectResult> {
  if (!deps.syncCtx?.engine) {
    const created = await requireInkadeClient(deps.client).projects.create(vars.input);
    const enriched: ProjectWithTaskStats = { ...created, taskStats: EMPTY_PROJECT_TASK_STATS };
    deps.queryClient.setQueryData(inkadeQueryKeys.project(created.id), enriched);
    await Promise.all(inkadeInvalidations.projectChanged(deps.queryClient, created.id));
    return { project: enriched, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const projectId = vars.id ?? createClientDeterministicId(ID_PREFIXES.project);
  const workspaceId = await resolveWorkspaceId(replicaStore, deps.queryClient);
  const nowIso = new Date().toISOString();
  const slug = vars.input.slug ?? slugifyTitle(vars.input.name || "project");
  const rawPrefix = slug.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase();
  const keyPrefix = vars.input.keyPrefix ?? (rawPrefix.length >= 2 ? rawPrefix : "PRJ");
  const optimistic: ProjectRecord = {
    id: projectId,
    workspaceId,
    spaceId: vars.input.spaceId,
    slug,
    keyPrefix,
    name: vars.input.name,
    summary: vars.input.summary ?? "",
    icon: vars.input.icon ?? null,
    color: vars.input.color ?? "indigo",
    status: vars.input.status ?? "planned",
    leadId: vars.input.leadId ? asUserId(vars.input.leadId) : null,
    descriptionDocId: vars.input.descriptionDocId ?? null,
    guidanceDocId: vars.input.guidanceDocId ?? null,
    startDate: vars.input.startDate ?? null,
    targetDate: vars.input.targetDate ?? null,
    properties: vars.input.properties ?? null,
    sortOrder: vars.input.sortOrder ?? 0,
    version: 1,
    archivedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.upsert",
      entityType: "project",
      entityId: projectId,
      payload: vars.input,
    },
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("project", projectId, optimistic, {
                spaceId: optimistic.spaceId,
                scopeRootType: CORE_ENTITY_TYPES.byKey.Space,
                scopeRootId: optimistic.spaceId,
                version: 1,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (replicaStore) {
    await syncProjectListCaches(deps.queryClient, replicaStore);
  }
  const optimisticWithStats: ProjectWithTaskStats = {
    ...optimistic,
    taskStats: EMPTY_PROJECT_TASK_STATS,
  };
  deps.queryClient.setQueryData(inkadeQueryKeys.project(projectId), optimisticWithStats);
  if (deps.syncCtx.engine.getState().online) {
    // Wait for server commit when online so immediate navigation to `/projects/:id` hits
    // authoritative unique keyPrefix allocation and avoids 404 races on child sub-queries.
    await deps.syncCtx.engine.syncNow().catch(() => undefined);
    if (replicaStore) {
      const settled = await readReplicaProjectWithTaskStats(replicaStore, projectId);
      await syncProjectListCaches(deps.queryClient, replicaStore);
      if (settled) {
        deps.queryClient.setQueryData(inkadeQueryKeys.project(projectId), settled);
        return { project: settled, mutationId: record.mutationId };
      }
    }
  }
  return { project: optimisticWithStats, mutationId: record.mutationId };
}

const DIRECT_PROJECT_PATCH_KEYS = [
  "spaceId",
  "slug",
  "name",
  "summary",
  "icon",
  "color",
  "status",
  "descriptionDocId",
  "guidanceDocId",
  "startDate",
  "targetDate",
  "properties",
  "sortOrder",
] as const satisfies readonly (keyof UpdateProjectInput & keyof ProjectRecord)[];

function buildOptimisticProjectUpdate(
  existing: ProjectRecord | null,
  patch: UpdateProjectInput,
  nowIso: string,
): ProjectRecord | null {
  if (!existing) return null;
  const patched: Partial<ProjectRecord> = {};
  for (const key of DIRECT_PROJECT_PATCH_KEYS) {
    if (patch[key] !== undefined) {
      Object.assign(patched, { [key]: patch[key] });
    }
  }
  return {
    ...existing,
    ...patched,
    ...(patch.leadId !== undefined
      ? { leadId: patch.leadId ? asUserId(patch.leadId) : null }
      : {}),
    ...(patch.archived !== undefined
      ? { archivedAt: patch.archived ? nowIso : null }
      : {}),
    updatedAt: nowIso,
  };
}

async function refreshUpdatedProjectCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore | null;
  readonly projectId: ProjectId;
  readonly updated: ProjectRecord | null;
}): Promise<ProjectRecord | null> {
  const { queryClient, replicaStore, projectId, updated } = params;
  if (!replicaStore) {
    if (updated) {
      queryClient.setQueryData(
        inkadeQueryKeys.project(projectId),
        withPreservedProjectTaskStats(queryClient, updated),
      );
    }
    return updated;
  }
  await syncProjectListCaches(queryClient, replicaStore);
  const enriched = await readReplicaProjectWithTaskStats(replicaStore, projectId);
  if (enriched) {
    queryClient.setQueryData(inkadeQueryKeys.project(projectId), enriched);
    return enriched;
  }
  if (updated) {
    const fallback = withPreservedProjectTaskStats(queryClient, updated);
    queryClient.setQueryData(inkadeQueryKeys.project(projectId), fallback);
    return fallback;
  }
  return null;
}

async function runUpdateProject(
  deps: ProjectRunnerDeps,
  vars: LocalFirstUpdateProjectInput,
): Promise<LocalFirstProjectResult> {
  if (!deps.syncCtx?.engine) {
    const updated = await requireInkadeClient(deps.client).projects.update(vars.projectId, vars.patch);
    const enriched = withPreservedProjectTaskStats(deps.queryClient, updated);
    deps.queryClient.setQueryData(inkadeQueryKeys.project(updated.id), enriched);
    await Promise.all(inkadeInvalidations.projectChanged(deps.queryClient, updated.id));
    return { project: enriched, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<ProjectRecord>("project", vars.projectId)
    : null;
  const existing =
    (existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null) ??
    findCachedProjectById(deps.queryClient, vars.projectId);
  const nowIso = new Date().toISOString();
  const updated = buildOptimisticProjectUpdate(existing, vars.patch, nowIso);

  const baseVersion = vars.baseVersion ?? existing?.version;
  const optimisticPut =
    updated && replicaStore
      ? buildReplicaEntityRecord("project", vars.projectId, updated, {
          existing: existingEntity,
          spaceId: updated.spaceId,
          scopeRootType: CORE_ENTITY_TYPES.byKey.Space,
          scopeRootId: updated.spaceId,
          version: updated.version,
          updatedAt: nowIso,
        })
      : null;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.patch",
      entityType: "project",
      entityId: vars.projectId,
      ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}),
      patch: vars.patch,
    },
    ...(optimisticPut ? { projection: { puts: [optimisticPut] } } : {}),
  });

  const resultProject = await refreshUpdatedProjectCaches({
    queryClient: deps.queryClient,
    replicaStore,
    projectId: vars.projectId,
    updated,
  });
  if (
    vars.patch.guidanceDocId !== undefined ||
    vars.patch.descriptionDocId !== undefined ||
    vars.patch.spaceId !== undefined
  ) {
    await Promise.all(inkadeInvalidations.guidanceChanged(deps.queryClient, vars.projectId));
  }
  return { project: resultProject, mutationId: record.mutationId };
}

async function runRemoveProject(
  deps: ProjectRunnerDeps,
  projectId: ProjectId,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).projects.delete(projectId);
    await Promise.all(inkadeInvalidations.projectChanged(deps.queryClient, projectId));
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.lifecycle",
      entityType: "project",
      entityId: projectId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete,
    },
    ...(replicaStore
      ? { projection: { deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: projectId }] } }
      : {}),
  });
  if (replicaStore) {
    await syncProjectListCaches(deps.queryClient, replicaStore, {
      deletedProjectId: projectId,
    });
  }
  deps.queryClient.removeQueries({ queryKey: inkadeQueryKeys.project(projectId) });
  return { mutationId: record.mutationId };
}

async function runUpsertMilestone(
  deps: ProjectRunnerDeps,
  vars: LocalFirstUpsertMilestoneInput,
): Promise<{ readonly milestone: ProjectMilestoneRecord | null; readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    const client = requireInkadeClient(deps.client);
    const milestone = vars.milestoneId
      ? await client.projects.updateMilestone(vars.milestoneId, vars.input)
      : await client.projects.createMilestone(vars.projectId, vars.input as CreateMilestoneInput);
    await Promise.all(inkadeInvalidations.projectChanged(deps.queryClient, vars.projectId));
    return { milestone, mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const milestoneId = vars.milestoneId ?? createClientDeterministicId(ID_PREFIXES.projectMilestone);
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<ProjectMilestoneRecord>("project_milestone", milestoneId)
    : null;
  const nowIso = new Date().toISOString();
  const projectEntity = replicaStore
    ? await replicaStore.getEntity<ProjectRecord>("project", vars.projectId)
    : null;
  const workspaceId = await resolveWorkspaceId(replicaStore, deps.queryClient);
  const existing = existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
  const milestone: ProjectMilestoneRecord | null = existing
    ? {
        ...existing,
        ...(vars.input.name !== undefined ? { name: vars.input.name } : {}),
        ...(vars.input.description !== undefined ? { description: vars.input.description } : {}),
        ...(vars.input.targetDate !== undefined ? { targetDate: vars.input.targetDate } : {}),
        ...(vars.input.sortOrder !== undefined ? { sortOrder: vars.input.sortOrder } : {}),
        ...("completed" in vars.input && vars.input.completed !== undefined
          ? { completedAt: vars.input.completed ? nowIso : null }
          : {}),
        updatedAt: nowIso,
      }
    : "name" in vars.input && typeof vars.input.name === "string"
      ? {
          id: milestoneId,
          workspaceId,
          projectId: vars.projectId,
          name: vars.input.name,
          description: vars.input.description ?? "",
          targetDate: vars.input.targetDate ?? null,
          sortOrder: vars.input.sortOrder ?? 0,
          completedAt: null,
          version: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      : null;

  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.upsert",
      entityType: "project_milestone",
      entityId: milestoneId,
      payload: { ...vars.input, projectId: vars.projectId },
    },
    ...(milestone && replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("project_milestone", milestoneId, milestone, {
                existing: existingEntity,
                spaceId: projectEntity?.spaceId ?? null,
                scopeRootType: CORE_ENTITY_TYPES.byKey.Project,
                scopeRootId: vars.projectId,
                version: milestone.version,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });
  if (milestone) {
    deps.queryClient.setQueryData<readonly ProjectMilestoneRecord[]>(
      inkadeQueryKeys.projectMilestones(vars.projectId),
      (prev) => {
        if (!prev) return prev;
        const next = prev.some((m) => m.id === milestone.id)
          ? prev.map((m) => (m.id === milestone.id ? milestone : m))
          : [...prev, milestone];
        return [...next].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
      },
    );
  }
  await Promise.all(
    inkadeInvalidations.projectMilestonesChanged(deps.queryClient, vars.projectId, {
      refetchType: "none",
    }),
  );
  return { milestone, mutationId: record.mutationId };
}

async function runRemoveMilestone(
  deps: ProjectRunnerDeps,
  vars: LocalFirstDeleteMilestoneInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).projects.deleteMilestone(vars.milestoneId);
    await Promise.all(inkadeInvalidations.projectChanged(deps.queryClient, vars.projectId));
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.lifecycle",
      entityType: "project_milestone",
      entityId: vars.milestoneId,
      transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete,
      transitionParams: { projectId: vars.projectId },
    },
    ...(replicaStore
      ? {
          projection: {
            deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.ProjectMilestone, entityId: vars.milestoneId }],
          },
        }
      : {}),
  });
  deps.queryClient.setQueryData<readonly ProjectMilestoneRecord[]>(
    inkadeQueryKeys.projectMilestones(vars.projectId),
    (prev) => (prev ? prev.filter((m) => m.id !== vars.milestoneId) : prev),
  );
  await Promise.all(
    inkadeInvalidations.projectMilestonesChanged(deps.queryClient, vars.projectId, {
      refetchType: "none",
    }),
  );
  return { mutationId: record.mutationId };
}

/** Local-first Sync V3 project and milestone lifecycle mutations. */
export function useLocalFirstProjectMutations(): UseLocalFirstProjectMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: ProjectRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const create = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstCreateProjectInput) => runCreateProject(deps, vars),
  });
  const update = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpdateProjectInput) => runUpdateProject(deps, vars),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (projectId: ProjectId) => runRemoveProject(deps, projectId),
  });
  const upsertMilestone = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpsertMilestoneInput) => runUpsertMilestone(deps, vars),
  });
  const removeMilestone = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteMilestoneInput) => runRemoveMilestone(deps, vars),
  });

  return { create, update, remove, upsertMilestone, removeMilestone };
}
