import type { Database } from "bun:sqlite";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  type DocumentVisibility,
  type OpenEntityType,
  type SpaceId,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import type { SyncChangeRecordInput } from "../stores/sync-audit/types.ts";
import { recordSyncChangeSync } from "../sync-tracker.ts";
import { chunkIdsForInArray, type SqliteRepoContext } from "./common.ts";

const SPACE_MIGRATE_EXCLUDED_TYPES = [
  CORE_ENTITY_TYPES.byKey.EntityTag,
  CORE_ENTITY_TYPES.byKey.EntityComment,
  CORE_ENTITY_TYPES.byKey.EntityLink,
  CORE_ENTITY_TYPES.byKey.ObjectBlob,
] as const;

const SPACE_MIGRATE_EXCLUDED_PH = SPACE_MIGRATE_EXCLUDED_TYPES.map(() => "?").join(", ");

interface ActiveRootVisibilityClause {
  readonly joinSql: string;
  readonly whereCond: string;
}

function resolveRootVisibilityClause(
  entityType: OpenEntityType,
  entityIdExpr: string,
): ActiveRootVisibilityClause {
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return {
      joinSql: `INNER JOIN documents d_vis ON d_vis.id = ${entityIdExpr}`,
      whereCond: " AND d_vis.visibility = 'user'",
    };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    return {
      joinSql: `INNER JOIN outline_nodes on_vis ON on_vis.id = ${entityIdExpr} INNER JOIN documents d_vis ON d_vis.id = on_vis.document_id`,
      whereCond: " AND on_vis.deleted_at IS NULL AND d_vis.visibility = 'user'",
    };
  }
  return { joinSql: "", whereCond: "" };
}

function updatePolymorphicSpaceChunkSync(
  sqlite: Database,
  workspaceId: string,
  entityType: OpenEntityType,
  chunk: readonly string[],
  nextSpaceId: string,
): void {
  const ph = chunk.map(() => "?").join(", ");
  sqlite.query(`UPDATE objects SET space_id = ? WHERE workspace_id = ? AND type_id = ? AND id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE entity_tags SET space_id = ? WHERE workspace_id = ? AND entity_type = ? AND entity_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE entity_comments SET space_id = ? WHERE workspace_id = ? AND target_type = ? AND target_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE entity_links SET src_space_id = ? WHERE workspace_id = ? AND src_type = ? AND src_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE entity_links SET dst_space_id = ? WHERE workspace_id = ? AND dst_type = ? AND dst_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE object_blobs SET space_id = ? WHERE workspace_id = ? AND object_type = ? AND object_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE entity_property_index SET space_id = ? WHERE workspace_id = ? AND entity_type = ? AND entity_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE entity_chunks SET space_id = ? WHERE workspace_id = ? AND ((entity_type = ? AND entity_id IN (${ph})) OR (scope_root_type = ? AND scope_root_id IN (${ph})))`).run(nextSpaceId, workspaceId, entityType, ...chunk, entityType, ...chunk);
  sqlite.query(`UPDATE ade_thread_bindings SET space_id = ? WHERE workspace_id = ? AND target_type = ? AND target_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE search_index SET space_id = ? WHERE workspace_id = ? AND entity_type = ? AND entity_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  sqlite.query(`UPDATE pending_index_jobs SET space_id = ? WHERE workspace_id = ? AND entity_type = ? AND entity_id IN (${ph})`).run(nextSpaceId, workspaceId, entityType, ...chunk);
  const ftsRows = sqlite
    .query<{ fts_rowid: number }, Array<string>>(
      `SELECT fts_rowid FROM search_fts_rowid_map WHERE workspace_id = ? AND entity_type = ? AND entity_id IN (${ph})`,
    )
    .all(workspaceId, entityType, ...chunk);
  if (ftsRows.length > 0) {
    const updateFtsStmt = sqlite.prepare("UPDATE search_fts SET space_id = ? WHERE rowid = ?");
    try {
      for (const row of ftsRows) {
        updateFtsStmt.run(nextSpaceId, row.fts_rowid);
      }
    } finally {
      updateFtsStmt.finalize();
    }
  }
  sqlite.query(`UPDATE sync_entity_checksums SET space_id = ? WHERE workspace_id = ? AND ((entity_type = ? AND entity_id IN (${ph})) OR (scope_root_type = ? AND scope_root_id IN (${ph})))`).run(nextSpaceId, workspaceId, entityType, ...chunk, entityType, ...chunk);
}

function collectLinkSpaceMoveEntriesSync(
  sqlite: Database,
  workspaceId: string,
  entityType: OpenEntityType,
  chunk: readonly string[],
  nextSpaceId: SpaceId,
  occurredAt: string,
): SyncChangeRecordInput[] {
  const ph = chunk.map(() => "?").join(", ");
  const entries: SyncChangeRecordInput[] = [];
  const emittedLinkIds = new Set<string>();
  const outVis = resolveRootVisibilityClause(entityType, "el.src_id");
  const outLinks = sqlite
    .query<{ id: string; src_id: string; src_space_id: string; relation_kind: string }, Array<string>>(
      `SELECT el.id, el.src_id, el.src_space_id, el.relation_kind FROM entity_links el
       INNER JOIN objects er ON er.type_id = el.src_type AND er.id = el.src_id
       ${outVis.joinSql}
       WHERE el.workspace_id = ? AND el.src_type = ? AND el.src_id IN (${ph})
         AND er.trashed_at IS NULL${outVis.whereCond}`,
    )
    .all(workspaceId, entityType, ...chunk);
  for (const r of outLinks) {
    emittedLinkIds.add(r.id);
    entries.push({
      entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
      entityId: r.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: entityType,
      scopeRootId: r.src_id,
      spaceId: nextSpaceId,
      ...(r.src_space_id !== nextSpaceId ? { prevSpaceId: asSpaceId(r.src_space_id) } : {}),
      entitySubtype: r.relation_kind,
      occurredAt,
    });
  }

  const inLinks = sqlite
    .query<
      { id: string; src_type: OpenEntityType; src_id: string; src_space_id: string; relation_kind: string },
      Array<string>
    >(
      `SELECT el.id, el.src_type, el.src_id, el.src_space_id, el.relation_kind FROM entity_links el
       INNER JOIN objects er ON er.type_id = el.src_type AND er.id = el.src_id
       LEFT JOIN documents d_src ON el.src_type = 'document' AND d_src.id = el.src_id
       WHERE el.workspace_id = ? AND el.dst_type = ? AND el.dst_id IN (${ph})
         AND er.trashed_at IS NULL
         AND (d_src.id IS NULL OR d_src.visibility = 'user')`,
    )
    .all(workspaceId, entityType, ...chunk);
  for (const r of inLinks) {
    if (emittedLinkIds.has(r.id)) continue;
    entries.push({
      entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
      entityId: r.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: r.src_type,
      scopeRootId: r.src_id,
      spaceId: asSpaceId(r.src_space_id),
      entitySubtype: r.relation_kind,
      occurredAt,
    });
  }
  return entries;
}

function collectClassASpaceMoveEntriesSync(
  sqlite: Database,
  workspaceId: string,
  entityType: OpenEntityType,
  chunk: readonly string[],
  nextSpaceId: SpaceId,
  occurredAt: string,
): SyncChangeRecordInput[] {
  const ph = chunk.map(() => "?").join(", ");
  const entries: SyncChangeRecordInput[] = [];
  const tagVis = resolveRootVisibilityClause(entityType, "et.entity_id");
  const tagRows = sqlite
    .query<{ id: string; entity_id: string; space_id: string }, Array<string>>(
      `SELECT et.id, et.entity_id, et.space_id FROM entity_tags et
       INNER JOIN objects er ON er.type_id = et.entity_type AND er.id = et.entity_id
       ${tagVis.joinSql}
       WHERE et.workspace_id = ? AND et.entity_type = ? AND et.entity_id IN (${ph})
         AND et.deleted_at IS NULL AND er.trashed_at IS NULL${tagVis.whereCond}`,
    )
    .all(workspaceId, entityType, ...chunk);
  for (const r of tagRows) {
    entries.push({
      entityType: CORE_ENTITY_TYPES.byKey.EntityTag,
      entityId: r.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: entityType,
      scopeRootId: r.entity_id,
      spaceId: nextSpaceId,
      ...(r.space_id !== nextSpaceId ? { prevSpaceId: asSpaceId(r.space_id) } : {}),
      occurredAt,
    });
  }

  const cmtVis = resolveRootVisibilityClause(entityType, "ec.target_id");
  const cmtRows = sqlite
    .query<{ id: string; target_id: string; space_id: string; anchor_kind: string }, Array<string>>(
      `SELECT ec.id, ec.target_id, ec.space_id, ec.anchor_kind FROM entity_comments ec
       INNER JOIN objects er ON er.type_id = ec.target_type AND er.id = ec.target_id
       ${cmtVis.joinSql}
       WHERE ec.workspace_id = ? AND ec.target_type = ? AND ec.target_id IN (${ph})
         AND ec.deleted_at IS NULL AND er.trashed_at IS NULL${cmtVis.whereCond}`,
    )
    .all(workspaceId, entityType, ...chunk);
  for (const r of cmtRows) {
    entries.push({
      entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
      entityId: r.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: entityType,
      scopeRootId: r.target_id,
      spaceId: nextSpaceId,
      ...(r.space_id !== nextSpaceId ? { prevSpaceId: asSpaceId(r.space_id) } : {}),
      entitySubtype: r.anchor_kind,
      occurredAt,
    });
  }

  const attVis = resolveRootVisibilityClause(entityType, "ea.object_id");
  const attRows = sqlite
    .query<{ id: string; entity_id: string; space_id: string; role: string }, Array<string>>(
      `SELECT ea.id, ea.object_id AS entity_id, ea.space_id, ea.role FROM object_blobs ea
       INNER JOIN objects er ON er.type_id = ea.object_type AND er.id = ea.object_id
       ${attVis.joinSql}
       WHERE ea.workspace_id = ? AND ea.object_type = ? AND ea.object_id IN (${ph})
         AND ea.deleted_at IS NULL AND er.trashed_at IS NULL${attVis.whereCond}`,
    )
    .all(workspaceId, entityType, ...chunk);
  for (const r of attRows) {
    entries.push({
      entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob,
      entityId: r.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: entityType,
      scopeRootId: r.entity_id,
      spaceId: nextSpaceId,
      ...(r.space_id !== nextSpaceId ? { prevSpaceId: asSpaceId(r.space_id) } : {}),
      entitySubtype: r.role,
      occurredAt,
    });
  }

  entries.push(
    ...collectLinkSpaceMoveEntriesSync(sqlite, workspaceId, entityType, chunk, nextSpaceId, occurredAt),
  );
  return entries;
}

function collectRootOwnedChildSpaceMoveEntriesSync(
  sqlite: Database,
  workspaceId: string,
  entityType: OpenEntityType,
  chunk: readonly string[],
  nextSpaceId: SpaceId,
  occurredAt: string,
): SyncChangeRecordInput[] {
  const ph = chunk.map(() => "?").join(", ");
  const vis = resolveRootVisibilityClause(entityType, "c.scope_root_id");
  const rows = sqlite
    .query<
      {
        entity_type: OpenEntityType;
        entity_id: string;
        scope_root_id: string;
        space_id: string | null;
        entity_subtype: string | null;
        visibility: DocumentVisibility | null;
      },
      Array<string>
    >(
      `SELECT c.entity_type, c.entity_id, c.scope_root_id, c.space_id, c.entity_subtype, c.visibility
       FROM sync_entity_checksums c
       INNER JOIN objects er ON er.type_id = c.scope_root_type AND er.id = c.scope_root_id
       ${vis.joinSql}
       WHERE c.workspace_id = ?
         AND c.scope_root_type = ?
         AND c.scope_root_id IN (${ph})
         AND NOT (c.entity_type = ? AND c.entity_id IN (${ph}))
         AND c.entity_type NOT IN (${SPACE_MIGRATE_EXCLUDED_PH})
         AND er.trashed_at IS NULL${vis.whereCond}`,
    )
    .all(workspaceId, entityType, ...chunk, entityType, ...chunk, ...SPACE_MIGRATE_EXCLUDED_TYPES);
  return rows.map((r) => ({
    entityType: r.entity_type,
    entityId: r.entity_id,
    op: "put" as const,
    scopeRootType: entityType,
    scopeRootId: r.scope_root_id,
    spaceId: nextSpaceId,
    ...(r.space_id && r.space_id !== nextSpaceId ? { prevSpaceId: asSpaceId(r.space_id) } : {}),
    entitySubtype: r.entity_subtype,
    visibility: r.visibility,
    occurredAt,
  }));
}

export function migrateEntitySpaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  entityType: OpenEntityType,
  entityIds: readonly string[],
  nextSpaceId: SpaceId,
  occurredAt: string,
): void {
  const uniqueIds = [...new Set(entityIds)];
  if (uniqueIds.length === 0) return;
  const syncEntries: SyncChangeRecordInput[] = [];
  for (const chunk of chunkIdsForInArray(uniqueIds)) {
    syncEntries.push(
      ...collectClassASpaceMoveEntriesSync(ctx.sqlite, workspaceId, entityType, chunk, nextSpaceId, occurredAt),
      ...collectRootOwnedChildSpaceMoveEntriesSync(ctx.sqlite, workspaceId, entityType, chunk, nextSpaceId, occurredAt),
    );
    updatePolymorphicSpaceChunkSync(ctx.sqlite, workspaceId, entityType, chunk, nextSpaceId);
  }
  const validEntries = syncEntries.filter((entry) => entry.scopeRootId != null && entry.scopeRootId !== "");
  if (validEntries.length > 0) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, validEntries, occurredAt);
  }
}

/**
 * Migrates project-scoped workflow states, property schemas, and active milestones
 * when a project moves across spaces.
 */
export function migrateProjectScopedMetadataSpaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  projectId: string,
  nextSpaceId: SpaceId,
  isArchived: boolean,
  occurredAt: string,
): void {
  ctx.sqlite
    .query(
      `UPDATE entity_property_schemas
       SET space_id = ?, updated_at = ?
       WHERE workspace_id = ? AND scope_type = 'project' AND scope_id = ?`,
    )
    .run(nextSpaceId, occurredAt, workspaceId, projectId);

  const schemaRows = ctx.sqlite
    .query<{ id: string; entity_type: string }, [string, string]>(
      `SELECT id, entity_type FROM entity_property_schemas
       WHERE workspace_id = ? AND scope_type = 'project' AND scope_id = ?`,
    )
    .all(workspaceId, projectId);
  const stateRows = ctx.sqlite
    .query<{ id: string }, [string, string]>(
      `SELECT id FROM workflow_states
       WHERE workspace_id = ? AND scope_type = 'project' AND scope_id = ?`,
    )
    .all(workspaceId, projectId);
  const milestoneRows = isArchived
    ? []
    : ctx.sqlite
        .query<{ id: string }, [string, string]>(
          `SELECT id FROM project_milestones WHERE workspace_id = ? AND project_id = ?`,
        )
        .all(workspaceId, projectId);

  const entries: SyncChangeRecordInput[] = [
    ...schemaRows.map((r) => ({
      entityType: "entity_property_schema" as const,
      entityId: r.id,
      op: "put" as const,
      scopeRootType: "project" as const,
      scopeRootId: projectId,
      spaceId: nextSpaceId,
      entitySubtype: r.entity_type,
      occurredAt,
    })),
    ...stateRows.map((r) => ({
      entityType: "workflow_state" as const,
      entityId: r.id,
      op: "put" as const,
      scopeRootType: "project" as const,
      scopeRootId: projectId,
      spaceId: nextSpaceId,
      occurredAt,
    })),
    ...milestoneRows.map((r) => ({
      entityType: "project_milestone" as const,
      entityId: r.id,
      op: "put" as const,
      scopeRootType: "project" as const,
      scopeRootId: projectId,
      spaceId: nextSpaceId,
      occurredAt,
    })),
  ];
  if (entries.length > 0) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, entries, occurredAt);
  }
}
