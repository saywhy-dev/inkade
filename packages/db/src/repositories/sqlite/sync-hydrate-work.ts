import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  WORKFLOW_SCOPE_TYPES,
  type SyncEntityType,
} from "@inkade/core";
import {
  adeThreadBindings,
  focusSessions,
  projectMilestones,
  projects,
  taskReminders,
  tasks,
  workflowStates,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "./stores/sync-audit/types.ts";
import { loadTagsForEntitiesSync, loadThreadTokenScopeSummariesSync } from "./helpers/index.ts";
import { mapThreadBindingRow } from "./mappers/automation.ts";
import {
  mapFocusSessionRow,
  mapProjectMilestoneRow,
  mapProjectRow,
  mapTaskReminderRow,
  mapTaskRow,
  mapWorkflowStateRow,
} from "./mappers/work-items.ts";
import { loadAllowedTargetRoots, loadRowsByIds, type SyncHydrateContext, type SyncSeqMap } from "./sync-hydrate-core.ts";
import { isEntitySpaceAllowed, isEntityTypeAllowed, isTagsAllowed, isTrustTierAllowed } from "./sync-hydrate-scope.ts";

function hydrateParentedRows<TRow extends { readonly id: string }>(
  hydrate: SyncHydrateContext,
  seqMap: SyncSeqMap | undefined,
  entityType: SyncEntityType,
  fetchRows: (chunk: readonly string[]) => readonly TRow[],
  parentType: typeof CORE_ENTITY_TYPES.byKey.Project | typeof CORE_ENTITY_TYPES.byKey.Task,
  getParentId: (row: TRow) => string,
  mapData: (row: TRow) => unknown,
): SyncHydratedEntityItem[] {
  if (!seqMap || seqMap.size === 0 || !isEntityTypeAllowed(entityType, null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...seqMap.keys()], fetchRows);
  const allowedParents = loadAllowedTargetRoots(
    hydrate,
    rows.map((r) => ({ entityType: parentType, entityId: getParentId(r) })),
  );
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = seqMap.get(row.id);
    if (syncSeq === undefined) continue;
    const parentId = getParentId(row);
    const root = allowedParents.get(`${parentType}:${parentId}`);
    if (!root) continue;
    results.push({ entityType, entityId: row.id, syncSeq, scopeRootType: parentType, scopeRootId: parentId, spaceId: root.spaceId, data: mapData(row) });
  }
  return results;
}

export function hydrateWorkflowStateEntities(hydrate: SyncHydrateContext, wsMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!wsMap || wsMap.size === 0 || !isEntityTypeAllowed("workflow_state", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...wsMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(workflowStates).where(and(eq(workflowStates.workspaceId, hydrate.workspaceId), inArray(workflowStates.id, chunk))).all(),
  );
  const allowedProjects = loadAllowedTargetRoots(
    hydrate,
    rows.flatMap((r) => (r.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && r.scopeId !== null ? [{ entityType: "project" as const, entityId: r.scopeId }] : [])),
  );

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = wsMap.get(row.id);
    if (syncSeq === undefined) continue;
    if (row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && !isEntitySpaceAllowed(row.scopeId, hydrate.scope)) continue;
    if (row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && (!row.scopeId || !allowedProjects.has(`project:${row.scopeId}`))) continue;
    const projInfo = row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && row.scopeId ? allowedProjects.get(`project:${row.scopeId}`) : undefined;
    const scopeRootType = row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space || row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project ? row.scopeType : "workflow_state";
    const spaceId = row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && row.scopeId ? asSpaceId(row.scopeId) : projInfo ? projInfo.spaceId : null;
    results.push({ entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, entityId: row.id, syncSeq, scopeRootType, scopeRootId: row.scopeId ?? row.id, spaceId, data: mapWorkflowStateRow(row) });
  }
  return results;
}

export function hydrateProjectEntities(hydrate: SyncHydrateContext, projMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!projMap || projMap.size === 0 || !isEntityTypeAllowed("project", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...projMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(projects).where(and(eq(projects.workspaceId, hydrate.workspaceId), inArray(projects.id, chunk), isNull(projects.archivedAt))).all(),
  );
  const tagsMap = hydrate.scope.tagAllowlist !== undefined ? loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "project", rows.map((r) => r.id)) : new Map<string, readonly string[]>();
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = projMap.get(row.id);
    if (syncSeq === undefined) continue;
    if (!isEntitySpaceAllowed(row.spaceId, hydrate.scope) || !isTagsAllowed(tagsMap.get(row.id) ?? [], hydrate.scope)) continue;
    results.push({ entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: row.id, syncSeq, scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: row.id, spaceId: asSpaceId(row.spaceId), data: mapProjectRow(row) });
  }
  return results;
}

export function hydrateProjectMilestoneEntities(hydrate: SyncHydrateContext, msMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateParentedRows(
    hydrate,
    msMap,
    "project_milestone",
    (chunk) => hydrate.ctx.db.select().from(projectMilestones).where(and(eq(projectMilestones.workspaceId, hydrate.workspaceId), inArray(projectMilestones.id, chunk))).all(),
    "project",
    (r) => r.projectId,
    mapProjectMilestoneRow,
  );
}

export function hydrateTaskEntities(hydrate: SyncHydrateContext, taskMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!taskMap || taskMap.size === 0 || !isEntityTypeAllowed("task", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...taskMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(tasks).where(and(eq(tasks.workspaceId, hydrate.workspaceId), inArray(tasks.id, chunk), isNull(tasks.trashedAt))).all(),
  );
  const tagsMap = loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "task", rows.map((r) => r.id));
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = taskMap.get(row.id);
    if (syncSeq === undefined) continue;
    const tags = tagsMap.get(row.id) ?? [];
    if (!isEntitySpaceAllowed(row.spaceId, hydrate.scope) || !isTagsAllowed(tags, hydrate.scope) || !isTrustTierAllowed("task", row.trustTier, hydrate.scope)) continue;
    results.push({ entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: row.id, syncSeq, scopeRootType: CORE_ENTITY_TYPES.byKey.Task, scopeRootId: row.id, spaceId: asSpaceId(row.spaceId), data: mapTaskRow(row, tags) });
  }
  return results;
}

export function hydrateTaskReminderEntities(hydrate: SyncHydrateContext, remMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateParentedRows(
    hydrate,
    remMap,
    "task_reminder",
    (chunk) => hydrate.ctx.db.select().from(taskReminders).where(and(eq(taskReminders.workspaceId, hydrate.workspaceId), inArray(taskReminders.id, chunk))).all(),
    "task",
    (r) => r.taskId,
    mapTaskReminderRow,
  );
}

export function hydrateFocusSessionEntities(hydrate: SyncHydrateContext, focusMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateParentedRows(
    hydrate,
    focusMap,
    "focus_session",
    (chunk) => hydrate.ctx.db.select().from(focusSessions).where(and(eq(focusSessions.workspaceId, hydrate.workspaceId), inArray(focusSessions.id, chunk))).all(),
    "task",
    (r) => r.taskId,
    mapFocusSessionRow,
  );
}

export function hydrateThreadBindingEntities(hydrate: SyncHydrateContext, bndMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!bndMap || bndMap.size === 0 || !isEntityTypeAllowed("thread_binding", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...bndMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(adeThreadBindings).where(and(eq(adeThreadBindings.workspaceId, hydrate.workspaceId), inArray(adeThreadBindings.id, chunk))).all(),
  );
  const allowedTargets = loadAllowedTargetRoots(hydrate, rows.map((r) => ({ entityType: r.targetType, entityId: r.targetId })));
  const allowedRows = rows.filter((row) => allowedTargets.has(`${row.targetType}:${row.targetId}`));
  const tokenScopeSummaries = loadThreadTokenScopeSummariesSync(
    hydrate.ctx.db,
    hydrate.workspaceId,
    allowedRows.map((row) => row.createdByTokenId),
  );
  return allowedRows.flatMap((row): SyncHydratedEntityItem[] => {
    const root = allowedTargets.get(`${row.targetType}:${row.targetId}`);
    const syncSeq = bndMap.get(row.id);
    if (!root || syncSeq === undefined) return [];
    return [{ entityType: CORE_ENTITY_TYPES.byKey.ThreadBinding, entityId: row.id, syncSeq, scopeRootType: root.scopeRootType, scopeRootId: root.scopeRootId, spaceId: root.spaceId, data: mapThreadBindingRow(row, tokenScopeSummaries) }];
  });
}
