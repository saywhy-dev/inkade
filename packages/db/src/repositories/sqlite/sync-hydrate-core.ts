import type { Database } from "bun:sqlite";
import { and, eq, inArray } from "drizzle-orm";
import {
  asSpaceId,
  asUserId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isCustomEntityType,
  type DocumentVisibility,
  type OpenEntityType,
  type SpaceId,
  type SyncEntityType,
  type Workspace,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { documents, objects, projects, spaces, tasks, workspaces } from "../../schema/sqlite.ts";
import type { SyncChangeRecordInput, SyncHydratedEntityItem, SyncScopeFilter } from "./stores/sync-audit/types.ts";
import { chunkIdsForInArray, loadTagsForEntitiesSync, nowIso, type SqliteRepoContext } from "./helpers/index.ts";
import { mapSpaceRow } from "./mappers/workspace.ts";
import {
  isEntityOrNullableSpaceAllowed,
  isEntitySpaceAllowed,
  isEntityTypeAllowed,
  isTagsAllowed,
  isTrustTierAllowed,
  loadAllowedDocMetaMap,
  type AllowedDocMetaMap,
  type ScopedDocumentMetaRow,
} from "./sync-hydrate-scope.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export type SyncSeqMap = Map<string, number>;

export interface SyncHydrateContext {
  readonly ctx: SqliteRepoContext;
  readonly workspaceId: string;
  readonly scope: SyncScopeFilter;
}

export interface SyncHydrateItem {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
}

export interface AllowedTargetRootInfo {
  readonly spaceId: SpaceId | null;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
}

export function loadRowsByIds<T>(ids: readonly string[], read: (chunk: readonly string[]) => readonly T[]): T[] {
  return chunkIdsForInArray(ids).flatMap((chunk) => read(chunk));
}

function loadScopedDocumentRows(
  ctx: SqliteRepoContext,
  workspaceId: string,
  ids: readonly string[],
): readonly ScopedDocumentMetaRow[] {
  return chunkIdsForInArray(ids).flatMap((chunk) =>
    ctx.db
      .select({ id: documents.id, spaceId: documents.spaceId, kind: documents.kind, visibility: documents.visibility, trashedAt: documents.trashedAt, trustTier: documents.trustTier })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, chunk)))
      .all(),
  );
}

export function loadAllowedDocumentMeta(hydrate: SyncHydrateContext, docIds: readonly string[]): AllowedDocMetaMap {
  return loadAllowedDocMetaMap(
    hydrate.ctx,
    hydrate.workspaceId,
    docIds,
    hydrate.scope,
    loadScopedDocumentRows,
    (ctx, wsId, ids) => loadTagsForEntitiesSync(ctx.db, wsId, "document", ids),
  );
}

function loadAllowedTaskRoots(
  hydrate: SyncHydrateContext,
  taskIds: readonly string[],
  allowed: Map<string, AllowedTargetRootInfo>,
): void {
  if (taskIds.length === 0) return;
  const rows = loadRowsByIds(taskIds, (chunk) =>
    hydrate.ctx.db
      .select({ id: tasks.id, spaceId: tasks.spaceId, trashedAt: tasks.trashedAt, trustTier: tasks.trustTier })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, hydrate.workspaceId), inArray(tasks.id, chunk)))
      .all(),
  );
  const taskTags =
    hydrate.scope.tagAllowlist !== undefined
      ? loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "task", taskIds)
      : new Map<string, readonly string[]>();
  for (const row of rows) {
    if (
      row.trashedAt === null &&
      isEntitySpaceAllowed(row.spaceId, hydrate.scope) &&
      isTagsAllowed(taskTags.get(row.id) ?? [], hydrate.scope) &&
      isTrustTierAllowed("task", row.trustTier, hydrate.scope)
    ) {
      allowed.set(`task:${row.id}`, { spaceId: asSpaceId(row.spaceId), scopeRootType: CORE_ENTITY_TYPES.byKey.Task, scopeRootId: row.id });
    }
  }
}

function loadAllowedProjectRoots(
  hydrate: SyncHydrateContext,
  projectIds: readonly string[],
  allowed: Map<string, AllowedTargetRootInfo>,
): void {
  if (projectIds.length === 0) return;
  const rows = loadRowsByIds(projectIds, (chunk) =>
    hydrate.ctx.db
      .select({ id: projects.id, spaceId: projects.spaceId, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.workspaceId, hydrate.workspaceId), inArray(projects.id, chunk)))
      .all(),
  );
  const projTags =
    hydrate.scope.tagAllowlist !== undefined
      ? loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "project", projectIds)
      : new Map<string, readonly string[]>();
  for (const row of rows) {
    if (
      row.archivedAt === null &&
      isEntitySpaceAllowed(row.spaceId, hydrate.scope) &&
      isTagsAllowed(projTags.get(row.id) ?? [], hydrate.scope)
    ) {
      allowed.set(`project:${row.id}`, { spaceId: asSpaceId(row.spaceId), scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: row.id });
    }
  }
}

function loadAllowedOutlineNodeRoots(
  hydrate: SyncHydrateContext,
  nodeIds: readonly string[],
  allowed: Map<string, AllowedTargetRootInfo>,
): void {
  if (nodeIds.length === 0) return;
  const nodeRows = loadRowsByIds(nodeIds, (chunk) =>
    hydrate.ctx.sqlite
      .query<{ id: string; document_id: string }, Array<string>>(
        `SELECT n.id, n.document_id FROM outline_nodes n INNER JOIN documents d ON d.id = n.document_id
         WHERE d.workspace_id = ? AND n.deleted_at IS NULL AND n.id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(hydrate.workspaceId, ...chunk),
  );
  const parentDocs = loadAllowedDocumentMeta(hydrate, nodeRows.map((r) => r.document_id));
  for (const node of nodeRows) {
    const parent = parentDocs.get(node.document_id);
    if (parent) {
      allowed.set(`outline_node:${node.id}`, {
        spaceId: asSpaceId(parent.spaceId),
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: node.document_id,
      });
    }
  }
}

function loadAllowedCustomObjectRoots(
  hydrate: SyncHydrateContext,
  entityType: OpenEntityType,
  ids: readonly string[],
  allowed: Map<string, AllowedTargetRootInfo>,
): void {
  if (!isCustomEntityType(entityType) || ids.length === 0) return;
  if (!isEntityTypeAllowed(entityType, null, hydrate.scope)) return;
  const rows = loadRowsByIds(ids, (chunk) =>
    hydrate.ctx.db
      .select({
        id: objects.id,
        spaceId: objects.spaceId,
        visibility: objects.visibility,
        deletedAt: objects.deletedAt,
        trustTier: objects.trustTier,
      })
      .from(objects)
      .where(
        and(
          eq(objects.workspaceId, hydrate.workspaceId),
          eq(objects.typeId, entityType),
          inArray(objects.id, chunk),
        ),
      )
      .all(),
  );
  const objTags =
    hydrate.scope.tagAllowlist !== undefined
      ? loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, entityType, ids)
      : new Map<string, readonly string[]>();
  for (const row of rows) {
    if (
      row.deletedAt === null &&
      row.visibility === DOCUMENT_VISIBILITIES.byKey.User &&
      isEntitySpaceAllowed(row.spaceId, hydrate.scope) &&
      isTagsAllowed(objTags.get(row.id) ?? [], hydrate.scope) &&
      isTrustTierAllowed(entityType, row.trustTier, hydrate.scope)
    ) {
      allowed.set(`${entityType}:${row.id}`, {
        spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
        scopeRootType: entityType,
        scopeRootId: row.id,
      });
    }
  }
}

export function loadAllowedTargetRoots(
  hydrate: SyncHydrateContext,
  targets: ReadonlyArray<{ readonly entityType: OpenEntityType; readonly entityId: string }>,
): Map<string, AllowedTargetRootInfo> {
  const allowed = new Map<string, AllowedTargetRootInfo>();
  if (targets.length === 0) return allowed;

  const byType = new Map<OpenEntityType, string[]>();
  for (const t of targets) {
    const arr = byType.get(t.entityType) ?? [];
    arr.push(t.entityId);
    byType.set(t.entityType, arr);
  }

  for (const [id, meta] of loadAllowedDocumentMeta(hydrate, byType.get("document") ?? []).entries()) {
    allowed.set(`document:${id}`, { spaceId: asSpaceId(meta.spaceId), scopeRootType: CORE_ENTITY_TYPES.byKey.Document, scopeRootId: id });
  }
  loadAllowedTaskRoots(hydrate, byType.get("task") ?? [], allowed);
  loadAllowedProjectRoots(hydrate, byType.get("project") ?? [], allowed);
  loadAllowedOutlineNodeRoots(hydrate, byType.get("outline_node") ?? [], allowed);
  for (const [entityType, ids] of byType.entries()) {
    loadAllowedCustomObjectRoots(hydrate, entityType, ids, allowed);
  }

  return allowed;
}

export function groupItemsByEntityType(items: readonly SyncHydrateItem[]): Map<OpenEntityType, SyncSeqMap> {
  const byType = new Map<OpenEntityType, SyncSeqMap>();
  for (const item of items) {
    const map = byType.get(item.entityType) ?? new Map<string, number>();
    map.set(item.entityId, item.syncSeq);
    byType.set(item.entityType, map);
  }
  return byType;
}

function mapWorkspaceToSyncData(row: typeof workspaces.$inferSelect): Workspace {
  return { id: asWorkspaceId(row.id), slug: row.slug, name: row.name, ownerUserId: asUserId(row.ownerUserId), createdAt: row.createdAt, updatedAt: row.updatedAt };
}

export function hydrateWorkspaceEntity(hydrate: SyncHydrateContext, wsMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!wsMap?.has(hydrate.workspaceId) || !isEntityTypeAllowed("workspace", null, hydrate.scope)) return [];
  const row = hydrate.ctx.db.select().from(workspaces).where(eq(workspaces.id, hydrate.workspaceId)).get();
  if (!row) return [];
  return [{ entityType: CORE_ENTITY_TYPES.byKey.Workspace, entityId: row.id, syncSeq: wsMap.get(hydrate.workspaceId)!, scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace, scopeRootId: row.id, spaceId: null, data: mapWorkspaceToSyncData(row) }];
}

export function hydrateSpaceEntities(hydrate: SyncHydrateContext, spaceMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!spaceMap || spaceMap.size === 0 || !isEntityTypeAllowed("space", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...spaceMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(spaces).where(and(eq(spaces.workspaceId, hydrate.workspaceId), inArray(spaces.id, chunk))).all(),
  );
  return rows
    .filter((row) => isEntityOrNullableSpaceAllowed(row.id, hydrate.scope))
    .map((row) => ({ entityType: "space", entityId: row.id, syncSeq: spaceMap.get(row.id)!, scopeRootType: "space", scopeRootId: row.id, spaceId: asSpaceId(row.id), data: mapSpaceRow(row) }));
}

interface RawBackfillRow {
  readonly entity_id: string;
  readonly scope_root_type: OpenEntityType | null;
  readonly scope_root_id: string | null;
  readonly space_id: string | null;
  readonly entity_subtype: string | null;
  readonly visibility: DocumentVisibility | null;
}

interface RawCustomBackfillRow {
  readonly entity_type: OpenEntityType;
  readonly entity_id: string;
  readonly scope_root_type: OpenEntityType;
  readonly scope_root_id: string;
  readonly space_id: string | null;
  readonly visibility: DocumentVisibility | null;
}

const SPACE_OR_PROJECT_TYPES = [
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.Project,
] as const;
const SPACE_OR_PROJECT_PH = SPACE_OR_PROJECT_TYPES.map(() => "?").join(", ");

const ACTIVE_OBJECT_ROOT_SQL =
  `((er.type_id >= 'custom:' AND er.type_id < 'custom;' AND er.deleted_at IS NULL AND er.visibility = '${DOCUMENT_VISIBILITIES.byKey.User}') OR (NOT (er.type_id >= 'custom:' AND er.type_id < 'custom;') AND er.trashed_at IS NULL AND er.deleted_at IS NULL))`;

const BACKFILL_SOURCES: ReadonlyArray<{
  readonly entityType: SyncEntityType;
  readonly sql: string;
  readonly params?: readonly string[] | undefined;
}> = [
  { entityType: CORE_ENTITY_TYPES.byKey.Workspace, sql: `SELECT w.id AS entity_id, 'workspace' AS scope_root_type, w.id AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM workspaces w WHERE w.id = ?` },
  { entityType: CORE_ENTITY_TYPES.byKey.ObjectType, sql: `SELECT ot.type_id AS entity_id, 'object_type' AS scope_root_type, ot.type_id AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM object_types ot WHERE ot.workspace_id = ? AND ot.built_in = 0 AND ot.deleted_at IS NULL` },
  { entityType: CORE_ENTITY_TYPES.byKey.Space, sql: `SELECT s.id AS entity_id, 'space' AS scope_root_type, s.id AS scope_root_id, s.id AS space_id, NULL AS entity_subtype, NULL AS visibility FROM spaces s WHERE s.workspace_id = ?` },
  {
    entityType: CORE_ENTITY_TYPES.byKey.WorkflowState,
    sql: `SELECT ws.id AS entity_id, CASE WHEN ws.scope_type IN (${SPACE_OR_PROJECT_PH}) THEN ws.scope_type ELSE 'workflow_state' END AS scope_root_type,
                 COALESCE(ws.scope_id, ws.id) AS scope_root_id,
                 CASE WHEN ws.scope_type = 'space' THEN ws.scope_id WHEN ws.scope_type = 'project' THEN p.space_id ELSE NULL END AS space_id,
                 NULL AS entity_subtype, NULL AS visibility
          FROM workflow_states ws LEFT JOIN projects p ON ws.scope_type = 'project' AND p.id = ws.scope_id WHERE ws.workspace_id = ?`,
    params: SPACE_OR_PROJECT_TYPES,
  },
  { entityType: CORE_ENTITY_TYPES.byKey.Project, sql: `SELECT p.id AS entity_id, 'project' AS scope_root_type, p.id AS scope_root_id, p.space_id, NULL AS entity_subtype, NULL AS visibility FROM projects p WHERE p.workspace_id = ? AND p.archived_at IS NULL` },
  { entityType: CORE_ENTITY_TYPES.byKey.ProjectMilestone, sql: `SELECT pm.id AS entity_id, 'project' AS scope_root_type, pm.project_id AS scope_root_id, p.space_id, NULL AS entity_subtype, NULL AS visibility FROM project_milestones pm INNER JOIN projects p ON p.id = pm.project_id WHERE pm.workspace_id = ? AND p.archived_at IS NULL` },
  { entityType: CORE_ENTITY_TYPES.byKey.Document, sql: `SELECT d.id AS entity_id, 'document' AS scope_root_type, d.id AS scope_root_id, d.space_id, d.kind AS entity_subtype, d.visibility FROM documents d WHERE d.workspace_id = ? AND d.trashed_at IS NULL AND d.visibility = '${DOCUMENT_VISIBILITIES.byKey.User}'` },
  { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, sql: `SELECT n.id AS entity_id, 'document' AS scope_root_type, d.id AS scope_root_id, d.space_id, d.kind AS entity_subtype, d.visibility FROM outline_nodes n INNER JOIN documents d ON d.id = n.document_id WHERE d.workspace_id = ? AND d.trashed_at IS NULL AND d.visibility = '${DOCUMENT_VISIBILITIES.byKey.User}' AND n.deleted_at IS NULL` },
  { entityType: CORE_ENTITY_TYPES.byKey.Task, sql: `SELECT t.id AS entity_id, 'task' AS scope_root_type, t.id AS scope_root_id, t.space_id, NULL AS entity_subtype, NULL AS visibility FROM tasks t WHERE t.workspace_id = ? AND t.trashed_at IS NULL` },
  { entityType: CORE_ENTITY_TYPES.byKey.EntityTag, sql: `SELECT et.id AS entity_id, et.entity_type AS scope_root_type, et.entity_id AS scope_root_id, et.space_id, NULL AS entity_subtype, NULL AS visibility FROM entity_tags et INNER JOIN objects er ON er.type_id = et.entity_type AND er.id = et.entity_id WHERE et.workspace_id = ? AND et.deleted_at IS NULL AND ${ACTIVE_OBJECT_ROOT_SQL}` },
  { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, sql: `SELECT ec.id AS entity_id, ec.target_type AS scope_root_type, ec.target_id AS scope_root_id, ec.space_id, ec.anchor_kind AS entity_subtype, NULL AS visibility FROM entity_comments ec INNER JOIN objects er ON er.type_id = ec.target_type AND er.id = ec.target_id WHERE ec.workspace_id = ? AND ec.deleted_at IS NULL AND ${ACTIVE_OBJECT_ROOT_SQL}` },
  { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, sql: `SELECT el.id AS entity_id, el.src_type AS scope_root_type, el.src_id AS scope_root_id, el.src_space_id AS space_id, el.relation_kind AS entity_subtype, NULL AS visibility FROM entity_links el INNER JOIN objects er ON er.type_id = el.src_type AND er.id = el.src_id WHERE el.workspace_id = ? AND ${ACTIVE_OBJECT_ROOT_SQL}` },
  { entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, sql: `SELECT ea.id AS entity_id, ea.object_type AS scope_root_type, ea.object_id AS scope_root_id, ea.space_id, ea.role AS entity_subtype, NULL AS visibility FROM object_blobs ea INNER JOIN objects er ON er.type_id = ea.object_type AND er.id = ea.object_id WHERE ea.workspace_id = ? AND ea.deleted_at IS NULL AND ${ACTIVE_OBJECT_ROOT_SQL}` },
  {
    entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema,
    sql: `SELECT eps.id AS entity_id, CASE WHEN eps.scope_type IN (${SPACE_OR_PROJECT_PH}) THEN eps.scope_type ELSE 'entity_property_schema' END AS scope_root_type,
                 COALESCE(eps.scope_id, eps.id) AS scope_root_id,
                 COALESCE(eps.space_id, CASE WHEN eps.scope_type = 'space' THEN eps.scope_id WHEN eps.scope_type = 'project' THEN p.space_id ELSE NULL END) AS space_id,
                 eps.entity_type AS entity_subtype, NULL AS visibility
          FROM entity_property_schemas eps LEFT JOIN projects p ON eps.scope_type = 'project' AND p.id = eps.scope_id WHERE eps.workspace_id = ?`,
    params: SPACE_OR_PROJECT_TYPES,
  },
  { entityType: CORE_ENTITY_TYPES.byKey.DocumentTemplate, sql: `SELECT t.id AS entity_id, 'document_template' AS scope_root_type, t.id AS scope_root_id, NULL AS space_id, t.kind AS entity_subtype, NULL AS visibility FROM document_templates t WHERE t.workspace_id = ?` },
  {
    entityType: CORE_ENTITY_TYPES.byKey.SavedView,
    sql: `SELECT v.id AS entity_id, 'saved_view' AS scope_root_type, v.id AS scope_root_id,
                 CASE WHEN json_valid(v.filter_json) THEN COALESCE(
                   CASE WHEN json_type(v.filter_json, '$.spaceId') = 'text' THEN NULLIF(json_extract(v.filter_json, '$.spaceId'), '') ELSE NULL END,
                   CASE WHEN json_type(v.filter_json, '$.taskFilter.spaceId') = 'text' THEN NULLIF(json_extract(v.filter_json, '$.taskFilter.spaceId'), '') ELSE NULL END
                 ) ELSE NULL END AS space_id,
                 v.target_entity_type AS entity_subtype, NULL AS visibility
          FROM saved_views v WHERE v.workspace_id = ?`,
  },
  { entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, sql: `SELECT wt.tag_key AS entity_id, 'workspace_tag' AS scope_root_type, wt.tag_key AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM workspace_tags wt WHERE wt.workspace_id = ?` },
  { entityType: CORE_ENTITY_TYPES.byKey.UserPreferences, sql: `SELECT up.principal_key AS entity_id, 'user_preferences' AS scope_root_type, up.principal_key AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM user_preferences up WHERE up.workspace_id = ?` },
  { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, sql: `SELECT a.id AS entity_id, 'attachment_meta' AS scope_root_type, a.id AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM blobs a WHERE a.workspace_id = ? AND a.deleted_at IS NULL` },
  {
    entityType: CORE_ENTITY_TYPES.byKey.DocumentAsset,
    sql: `SELECT da.id AS entity_id, CASE WHEN d.id IS NOT NULL THEN 'document' ELSE 'document_asset' END AS scope_root_type,
                 COALESCE(d.id, da.id) AS scope_root_id, d.space_id, d.kind AS entity_subtype, d.visibility
          FROM document_assets da LEFT JOIN documents d ON d.id = da.companion_document_id AND d.trashed_at IS NULL WHERE da.workspace_id = ?`,
  },
  { entityType: CORE_ENTITY_TYPES.byKey.DocumentArtifact, sql: `SELECT art.id AS entity_id, 'document' AS scope_root_type, d.id AS scope_root_id, d.space_id, d.kind AS entity_subtype, d.visibility FROM document_artifacts art INNER JOIN documents d ON d.id = art.document_id WHERE art.workspace_id = ? AND art.deleted_at IS NULL AND d.trashed_at IS NULL AND d.visibility = 'user'` },
  { entityType: CORE_ENTITY_TYPES.byKey.ThreadBinding, sql: `SELECT tb.id AS entity_id, tb.target_type AS scope_root_type, tb.target_id AS scope_root_id, tb.space_id, NULL AS entity_subtype, NULL AS visibility FROM ade_thread_bindings tb INNER JOIN objects er ON er.type_id = tb.target_type AND er.id = tb.target_id WHERE tb.workspace_id = ? AND ${ACTIVE_OBJECT_ROOT_SQL}` },
  { entityType: CORE_ENTITY_TYPES.byKey.CalendarEvent, sql: `SELECT ce.id AS entity_id, 'calendar_event' AS scope_root_type, ce.id AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM calendar_events_cache ce WHERE ce.workspace_id = ?` },
  { entityType: CORE_ENTITY_TYPES.byKey.ContextPack, sql: `SELECT cp.id AS entity_id, 'context_pack' AS scope_root_type, cp.id AS scope_root_id, NULL AS space_id, NULL AS entity_subtype, NULL AS visibility FROM context_packs cp WHERE cp.workspace_id = ?` },
  { entityType: CORE_ENTITY_TYPES.byKey.TaskReminder, sql: `SELECT tr.id AS entity_id, 'task' AS scope_root_type, t.id AS scope_root_id, t.space_id, NULL AS entity_subtype, NULL AS visibility FROM task_reminders tr INNER JOIN tasks t ON t.id = tr.task_id WHERE tr.workspace_id = ? AND t.trashed_at IS NULL` },
  { entityType: CORE_ENTITY_TYPES.byKey.FocusSession, sql: `SELECT fs.id AS entity_id, 'task' AS scope_root_type, t.id AS scope_root_id, t.space_id, NULL AS entity_subtype, NULL AS visibility FROM focus_sessions fs INNER JOIN tasks t ON t.id = fs.task_id WHERE fs.workspace_id = ? AND t.trashed_at IS NULL` },
];

export interface SyncChecksumReconcileResult {
  readonly added: number;
  readonly removed: number;
}

/**
 * Idempotent per-workspace set reconciliation between the authoritative business tables and
 * `sync_entity_checksums`. Missing rows are re-indexed with a `put`; ghost checksums whose
 * business row no longer exists are removed with a `del`. Both directions are emitted in one
 * transaction so a second consecutive run always reports a strictly empty diff.
 */
export function reconcileSyncChecksumsSync(
  sqlite: Database,
  workspaceId: string,
): SyncChecksumReconcileResult {
  const ts = nowIso();
  const entries: SyncChangeRecordInput[] = [];
  let added = 0;
  let removed = 0;

  for (const spec of BACKFILL_SOURCES) {
    const missingRows = sqlite
      .query<RawBackfillRow, string[]>(
        `SELECT src.* FROM (${spec.sql}) src
         WHERE NOT EXISTS (SELECT 1 FROM sync_entity_checksums c
                           WHERE c.workspace_id = ? AND c.entity_type = ? AND c.entity_id = src.entity_id)`,
      )
      .all(...(spec.params ?? []), workspaceId, workspaceId, spec.entityType);

    for (const row of missingRows) {
      entries.push({
        entityType: spec.entityType,
        entityId: row.entity_id,
        op: SYNC_CHANGELOG_OPS.byKey.Put,
        scopeRootType: row.scope_root_type ?? spec.entityType,
        scopeRootId: row.scope_root_id ?? row.entity_id,
        spaceId: row.space_id ? asSpaceId(row.space_id) : null,
        entitySubtype: row.entity_subtype,
        visibility: row.visibility,
        occurredAt: ts,
      });
      added += 1;
    }

    const ghostRows = sqlite
      .query<{ entity_id: string }, string[]>(
        `SELECT c.entity_id FROM sync_entity_checksums c
         WHERE c.workspace_id = ? AND c.entity_type = ?
           AND NOT EXISTS (SELECT 1 FROM (${spec.sql}) src WHERE src.entity_id = c.entity_id)`,
      )
      .all(workspaceId, spec.entityType, ...(spec.params ?? []), workspaceId);

    for (const row of ghostRows) {
      // A ghost has no authoritative business row, so its lifecycle tombstone (if any) was
      // already emitted by the original write. Drop only the stale index row here: emitting a
      // second `del` would leak a phantom tombstone into every subsequent delta page.
      sqlite
        .query(
          `DELETE FROM sync_entity_checksums
           WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
        )
        .run(workspaceId, spec.entityType, row.entity_id);
      removed += 1;
    }
  }

  const missingCustomRows = sqlite
    .query<RawCustomBackfillRow, [string, string]>(
      `SELECT o.type_id AS entity_type, o.id AS entity_id, o.type_id AS scope_root_type,
              o.id AS scope_root_id, o.space_id, o.visibility
       FROM objects o
       WHERE o.workspace_id = ?
         AND o.type_id >= 'custom:' AND o.type_id < 'custom;'
         AND o.deleted_at IS NULL
         AND o.visibility = 'user'
         AND NOT EXISTS (
           SELECT 1 FROM sync_entity_checksums c
           WHERE c.workspace_id = ? AND c.entity_type = o.type_id AND c.entity_id = o.id
         )`,
    )
    .all(workspaceId, workspaceId);

  for (const row of missingCustomRows) {
    entries.push({
      entityType: row.entity_type,
      entityId: row.entity_id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: row.scope_root_type,
      scopeRootId: row.scope_root_id,
      spaceId: row.space_id ? asSpaceId(row.space_id) : null,
      entitySubtype: null,
      visibility: row.visibility,
      occurredAt: ts,
    });
    added += 1;
  }

  const ghostCustomRows = sqlite
    .query<{ entity_type: string; entity_id: string }, [string, string]>(
      `SELECT c.entity_type, c.entity_id
       FROM sync_entity_checksums c
       WHERE c.workspace_id = ?
         AND c.entity_type >= 'custom:' AND c.entity_type < 'custom;'
         AND NOT EXISTS (
           SELECT 1 FROM objects o
           WHERE o.workspace_id = ? AND o.type_id = c.entity_type AND o.id = c.entity_id
             AND o.deleted_at IS NULL AND o.visibility = 'user'
         )`,
    )
    .all(workspaceId, workspaceId);

  for (const row of ghostCustomRows) {
    sqlite
      .query(
        `DELETE FROM sync_entity_checksums
         WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
      )
      .run(workspaceId, row.entity_type, row.entity_id);
    removed += 1;
  }

  if (entries.length > 0) {
    recordSyncChangeSync(sqlite, workspaceId, entries, ts, { skipSchemaVersionBump: true });
  }
  return { added, removed };
}

export function backfillSyncChecksumsIfEmptySync(sqlite: Database, workspaceId: string): number {
  return reconcileSyncChecksumsSync(sqlite, workspaceId).added;
}
