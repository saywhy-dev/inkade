import type { Query, QueryClient } from "@tanstack/react-query";
import type {
  DocumentId,
  DocumentKind,
  EntityCommentId,
  ProjectId,
  ProjectWithTaskStats,
  Space,
  SpaceId,
} from "@inkade/core";
import { isPlainRecord } from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  syncCommentCachesFromReplica,
  type CacheSyncSetOptions,
} from "./replica-cache-sync.ts";
import { readReplicaProjectsWithTaskStats } from "./replica-project-stats.ts";
import {
  readReplicaProjectMilestones,
  readReplicaPropertySchemas,
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
  readReplicaWorkflowStates,
  type ReadReplicaPropertySchemasParams,
  type ReadReplicaWorkflowStatesParams,
} from "./replica-readers.ts";
import { readReplicaWorkspaceSummary } from "./replica-summary.ts";
import type { ResolvedDirtyDelta } from "./synced-entity-registry.ts";

export interface ActiveDeltaTargets {
  readonly tokens: ReadonlySet<string>;
  readonly docDetailIds: ReadonlySet<DocumentId>;
  readonly outlineDocIds: ReadonlySet<DocumentId>;
  readonly dailyEntries: readonly { readonly queryKey: readonly unknown[]; readonly date: string }[];
  readonly spaceQueries: readonly Query[];
  readonly projectQueries: readonly Query[];
  readonly projectMilestoneQueries: readonly Query[];
  readonly workflowStateQueries: readonly Query[];
  readonly commentQueries: readonly Query[];
}

export function isTemplateListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "templates", { readonly kind?: DocumentKind | undefined }] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "templates" &&
    isPlainRecord(queryKey[2])
  );
}

function getCollectionToken(queryKey: readonly unknown[]): string | null {
  return Array.isArray(queryKey) && queryKey[0] === "inkade" && typeof queryKey[1] === "string"
    ? queryKey[1]
    : null;
}

export function collectActiveDeltaTargets(activeQueries: readonly Query[]): ActiveDeltaTargets {
  const tokens = new Set<string>();
  const docDetailIds = new Set<DocumentId>();
  const outlineDocIds = new Set<DocumentId>();
  const dailyEntries: { readonly queryKey: readonly unknown[]; readonly date: string }[] = [];
  const spaceQueries: Query[] = [];
  const projectQueries: Query[] = [];
  const projectMilestoneQueries: Query[] = [];
  const workflowStateQueries: Query[] = [];
  const commentQueries: Query[] = [];

  for (const q of activeQueries) {
    const token = getCollectionToken(q.queryKey);
    if (!token) continue;
    tokens.add(token);
    if (token === "document" && typeof q.queryKey[2] === "string") {
      docDetailIds.add(q.queryKey[2] as DocumentId);
    } else if (token === "outline-nodes" && typeof q.queryKey[2] === "string") {
      outlineDocIds.add(q.queryKey[2] as DocumentId);
    } else if (token === "daily" && typeof q.queryKey[2] === "string") {
      dailyEntries.push({ queryKey: q.queryKey, date: q.queryKey[2] });
    } else if (token === "space" || token === "spaces") {
      spaceQueries.push(q);
    } else if (token === "project" || token === "projects") {
      projectQueries.push(q);
    } else if (token === "project-milestones") {
      projectMilestoneQueries.push(q);
    } else if (token === "workflow-state") {
      workflowStateQueries.push(q);
    } else if (
      token === "entity-comment" ||
      token === "entity-comment-threads" ||
      token === "entity-comments"
    ) {
      commentQueries.push(q);
    }
  }

  return {
    tokens,
    docDetailIds,
    outlineDocIds,
    dailyEntries,
    spaceQueries,
    projectQueries,
    projectMilestoneQueries,
    workflowStateQueries,
    commentQueries,
  };
}

function setActiveCollectionSafely<T>(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  value: T,
  isOffline: boolean,
  forceReplace: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
): void {
  if (isOffline) {
    queryClient.setQueryData(queryKey, value, setDataOpts);
    return;
  }
  if (queryClient.getQueryState(queryKey)?.status === "error") return;
  if (forceReplace || queryClient.getQueryData(queryKey) !== undefined) {
    queryClient.setQueryData(queryKey, value, setDataOpts);
  }
}

interface ActiveSpaceProjectContext {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly targets: ActiveDeltaTargets;
  readonly dirty: ResolvedDirtyDelta;
  readonly allowEmpty: boolean;
  readonly isOffline: boolean;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
}

async function reconcileActiveSpaceQueries(ctx: ActiveSpaceProjectContext): Promise<void> {
  if (ctx.targets.spaceQueries.length === 0) return;
  const [activeSpaces, allSpaces] = await Promise.all([
    readReplicaSpaces(ctx.replicaStore, { includeArchived: false }),
    readReplicaSpaces(ctx.replicaStore, { includeArchived: true }),
  ]);
  const byId = new Map<SpaceId, Space>(allSpaces.map((s) => [s.id, s]));
  for (const q of ctx.targets.spaceQueries) {
    const token = getCollectionToken(q.queryKey);
    if (token === "spaces") {
      const filter = isPlainRecord(q.queryKey[2]) ? q.queryKey[2] : {};
      const rows = filter.includeArchived === true ? allSpaces : activeSpaces;
      if (ctx.allowEmpty || rows.length > 0) {
        setActiveCollectionSafely(ctx.queryClient, q.queryKey, rows, ctx.isOffline, true, ctx.setDataOpts);
      }
    } else if (token === "space" && typeof q.queryKey[2] === "string") {
      const spaceId = q.queryKey[2] as SpaceId;
      const found = byId.get(spaceId);
      if (found) setActiveCollectionSafely(ctx.queryClient, q.queryKey, found, ctx.isOffline, true, ctx.setDataOpts);
      else if (ctx.dirty.deletedSpaceIds.has(spaceId) || ctx.dirty.reset) {
        ctx.queryClient.removeQueries({ queryKey: q.queryKey, exact: true });
      }
    }
  }
}

async function reconcileActiveProjectQueries(ctx: ActiveSpaceProjectContext): Promise<void> {
  if (ctx.targets.projectQueries.length === 0) return;
  const projects = await readReplicaProjectsWithTaskStats(ctx.replicaStore);
  const byId = new Map<ProjectId, ProjectWithTaskStats>(projects.map((p) => [p.id, p]));
  for (const q of ctx.targets.projectQueries) {
    const token = getCollectionToken(q.queryKey);
    if (token === "projects") {
      if (!ctx.allowEmpty && projects.length === 0) continue;
      const filter = isPlainRecord(q.queryKey[2]) ? q.queryKey[2] : {};
      const filtered = projects.filter((p) => {
        if (typeof filter.spaceId === "string" && p.spaceId !== filter.spaceId) return false;
        if (typeof filter.status === "string" && p.status !== filter.status) return false;
        return filter.includeArchived === true || p.archivedAt === null;
      });
      setActiveCollectionSafely(ctx.queryClient, q.queryKey, filtered, ctx.isOffline, true, ctx.setDataOpts);
    } else if (token === "project" && typeof q.queryKey[2] === "string") {
      const projectId = q.queryKey[2] as ProjectId;
      const found = byId.get(projectId);
      if (found) setActiveCollectionSafely(ctx.queryClient, q.queryKey, found, ctx.isOffline, true, ctx.setDataOpts);
      else if (ctx.dirty.deletedProjectIds.has(projectId) || ctx.dirty.deletedSpaceIds.size > 0 || ctx.dirty.reset) {
        ctx.queryClient.removeQueries({ queryKey: q.queryKey, exact: true });
      }
    }
  }
}

async function reconcileActiveMilestoneQueries(ctx: ActiveSpaceProjectContext): Promise<void> {
  if (ctx.targets.projectMilestoneQueries.length === 0) return;
  const allowEmptyMilestones = ctx.allowEmpty || ctx.dirty.deletedIdsByType.has("project_milestone");
  for (const q of ctx.targets.projectMilestoneQueries) {
    if (typeof q.queryKey[2] !== "string") continue;
    const projectId = q.queryKey[2] as ProjectId;
    if (ctx.dirty.deletedProjectIds.has(projectId) || ctx.dirty.deletedSpaceIds.size > 0 || ctx.dirty.reset) {
      ctx.queryClient.removeQueries({ queryKey: q.queryKey, exact: true });
      continue;
    }
    const milestones = await readReplicaProjectMilestones(ctx.replicaStore, projectId);
    if (allowEmptyMilestones || milestones.length > 0) {
      setActiveCollectionSafely(ctx.queryClient, q.queryKey, milestones, ctx.isOffline, true, ctx.setDataOpts);
    }
  }
}

export async function reconcileActiveSpacesAndProjects(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly targets: ActiveDeltaTargets;
  readonly dirty: ResolvedDirtyDelta;
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
}): Promise<void> {
  const ctx: ActiveSpaceProjectContext = {
    queryClient: params.queryClient,
    replicaStore: params.replicaStore,
    targets: params.targets,
    dirty: params.dirty,
    allowEmpty:
      params.hasBootstrap ||
      params.dirty.reset ||
      params.dirty.deletedSpaceIds.size > 0 ||
      params.dirty.deletedProjectIds.size > 0,
    isOffline: params.isOffline,
    setDataOpts: params.setDataOpts,
  };
  await reconcileActiveSpaceQueries(ctx);
  await reconcileActiveProjectQueries(ctx);
  await reconcileActiveMilestoneQueries(ctx);
}

export async function reconcileActiveMetadataCollections(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly targets: ActiveDeltaTargets;
  readonly dirty: ResolvedDirtyDelta;
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, targets, dirty, hasBootstrap, isOffline, setDataOpts } = params;
  const allowEmpty = hasBootstrap || dirty.reset || dirty.deletedSpaceIds.size > 0;

  if (targets.tokens.has("workflow-states")) {
    const allowEmptyWorkflows = allowEmpty || dirty.deletedIdsByType.has("workflow_state");
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.workflowStatesPrefix(), type: "active" })) {
      const filter = isPlainRecord(q.queryKey[2])
        ? (q.queryKey[2] as ReadReplicaWorkflowStatesParams)
        : {};
      const workflowStates = await readReplicaWorkflowStates(replicaStore, filter);
      if (allowEmptyWorkflows || workflowStates.length > 0) {
        setActiveCollectionSafely(queryClient, q.queryKey, workflowStates, isOffline, true, setDataOpts);
      }
    }
  }

  if (targets.workflowStateQueries.length > 0) {
    const deletedWorkflowIds = dirty.deletedIdsByType.get("workflow_state");
    for (const q of targets.workflowStateQueries) {
      if (typeof q.queryKey[2] !== "string") continue;
      const stateId = q.queryKey[2];
      const found = await replicaStore.getEntity("workflow_state", stateId);
      if (found) {
        setActiveCollectionSafely(queryClient, q.queryKey, found.data, isOffline, true, setDataOpts);
      } else if (
        deletedWorkflowIds?.has(stateId) ||
        dirty.deletedSpaceIds.size > 0 ||
        dirty.reset
      ) {
        queryClient.removeQueries({ queryKey: q.queryKey, exact: true });
      }
    }
  }

  if (targets.tokens.has("property-schemas")) {
    const allowEmptySchemas = allowEmpty || dirty.deletedIdsByType.has("entity_property_schema");
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.propertySchemasPrefix(), type: "active" })) {
      const filter = isPlainRecord(q.queryKey[2])
        ? (q.queryKey[2] as ReadReplicaPropertySchemasParams)
        : {};
      const propertySchemas = await readReplicaPropertySchemas(replicaStore, filter);
      if (allowEmptySchemas || propertySchemas.length > 0) {
        setActiveCollectionSafely(queryClient, q.queryKey, propertySchemas, isOffline, true, setDataOpts);
      }
    }
  }

  if (targets.tokens.has("saved-views")) {
    const allowEmptyViews = allowEmpty || dirty.deletedIdsByType.has("saved_view");
    const savedViews = await readReplicaSavedViews(replicaStore);
    if (allowEmptyViews || savedViews.length > 0) {
      for (const q of queryClient
        .getQueryCache()
        .findAll({ queryKey: inkadeQueryKeys.savedViews(), type: "active" })) {
        setActiveCollectionSafely(queryClient, q.queryKey, savedViews, isOffline, true, setDataOpts);
      }
    }
  }

  if (targets.tokens.has("templates")) {
    const templates = await readReplicaTemplates(replicaStore);
    if (allowEmpty || templates.length > 0) {
      for (const q of queryClient
        .getQueryCache()
        .findAll({ queryKey: inkadeQueryKeys.templatesPrefix(), type: "active" })) {
        if (!isTemplateListQueryKey(q.queryKey)) continue;
        const kind = q.queryKey[2].kind;
        const rows = kind !== undefined ? templates.filter((t) => t.kind === kind) : templates;
        setActiveCollectionSafely(queryClient, q.queryKey, rows, isOffline, true, setDataOpts);
      }
    }
  }

  if (targets.tokens.has("workspace-summary")) {
    const summary = await readReplicaWorkspaceSummary(replicaStore);
    if (summary !== null) {
      setActiveCollectionSafely(
        queryClient,
        inkadeQueryKeys.workspaceSummary(),
        summary,
        isOffline,
        true,
        setDataOpts,
      );
    }
  }
}

export async function reconcileActiveComments(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly targets: ActiveDeltaTargets;
  readonly dirty: ResolvedDirtyDelta;
  readonly isOffline: boolean;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, targets, dirty, isOffline, setDataOpts } = params;
  if (targets.commentQueries.length === 0) return;

  const isCascadeDelete =
    dirty.reset || dirty.deletedSpaceIds.size > 0 || dirty.deletedDocumentIds.size > 0;
  const syncOpts: CacheSyncSetOptions = {
    ...(setDataOpts ?? {}),
    ...(!isOffline && !isCascadeDelete ? { skipUnsettled: true } : {}),
    activeOnly: true,
  };
  await syncCommentCachesFromReplica(queryClient, replicaStore, undefined, syncOpts);

  const deletedCommentIds = dirty.deletedIdsByType.get("entity_comment");
  for (const q of targets.commentQueries) {
    const token = getCollectionToken(q.queryKey);
    if (token === "entity-comment" && typeof q.queryKey[2] === "string") {
      const commentId = q.queryKey[2] as EntityCommentId;
      const entity = await replicaStore.getEntity("entity_comment", commentId);
      if (entity) {
        queryClient.setQueryData(q.queryKey, entity.data, setDataOpts);
      } else if (isCascadeDelete || deletedCommentIds?.has(commentId)) {
        queryClient.removeQueries({ queryKey: q.queryKey, exact: true });
      }
    } else if (token === "entity-comment-threads") {
      const targetId = typeof q.queryKey[3] === "string" ? (q.queryKey[3] as DocumentId) : null;
      const targetDeleted =
        dirty.reset ||
        dirty.deletedSpaceIds.size > 0 ||
        (targetId !== null && dirty.deletedDocumentIds.has(targetId));
      if (targetDeleted) {
        queryClient.removeQueries({ queryKey: q.queryKey, exact: true });
      } else if (!isOffline) {
        void queryClient.invalidateQueries(
          { queryKey: q.queryKey, exact: true },
          { cancelRefetch: false },
        );
      }
    }
  }
}
