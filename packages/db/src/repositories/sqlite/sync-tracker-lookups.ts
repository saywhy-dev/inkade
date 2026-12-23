import type { Database } from "bun:sqlite";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  getEntitySyncMetadata,
  type ContentTrustTier,
  type DocumentVisibility,
  type OpenEntityType,
  type SpaceId,
  type SyncEntityType,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import type { SyncChangeRecordInput } from "./stores/sync-audit/types.ts";

export interface PreviousSyncSnapshotRow {
  readonly space_id: string | null;
  readonly entity_subtype: string | null;
  readonly prev_space_ids_json: string | null;
  readonly prev_subtypes_json: string | null;
  readonly prev_tags_json: string | null;
  readonly prev_trust_tiers_json: string | null;
}

export interface EntitySyncMetaSnapshot {
  readonly exists: boolean;
  readonly spaceId: string | null;
  readonly entitySubtype: string | null;
  readonly visibility: DocumentVisibility | null;
  readonly trustTier: ContentTrustTier | null;
}

export interface SyncRestoreScopeRoot {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId: SpaceId | null;
  readonly entitySubtype?: string | null | undefined;
  readonly visibility?: DocumentVisibility | null | undefined;
}

export function lookupPreviousSyncSnapshotStmt(sqlite: Database) {
  return sqlite.query<PreviousSyncSnapshotRow, [string, string, string]>(
    `SELECT space_id, entity_subtype, prev_space_ids_json, prev_subtypes_json, prev_tags_json,
            prev_trust_tiers_json
     FROM sync_changelog
     WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
  );
}

export function lookupEntityTagsStmt(sqlite: Database) {
  return sqlite.query<{ tag_key: string }, [string, string, string]>(
    `SELECT tag_key FROM entity_tags
     WHERE workspace_id = ? AND entity_type = ? AND entity_id = ? AND deleted_at IS NULL
     ORDER BY tag_key ASC`,
  );
}

export function lookupEntityMetaForSync(
  sqlite: Database,
  workspaceId: string,
  entityType: OpenEntityType,
  entityId: string,
): EntitySyncMetaSnapshot {
  switch (entityType) {
    case CORE_ENTITY_TYPES.byKey.Document: {
      const row = sqlite
        .query<{ space_id: string; kind: string; visibility: DocumentVisibility; trust_tier: string }, [string, string]>(
          `SELECT space_id, kind, visibility, trust_tier FROM documents WHERE workspace_id = ? AND id = ?`,
        )
        .get(workspaceId, entityId);
      return row
        ? { exists: true, spaceId: row.space_id, entitySubtype: row.kind, visibility: row.visibility, trustTier: row.trust_tier as ContentTrustTier }
        : { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
    }
    case CORE_ENTITY_TYPES.byKey.Task: {
      const row = sqlite
        .query<{ space_id: string; trust_tier: string }, [string, string]>(
          `SELECT space_id, trust_tier FROM tasks WHERE workspace_id = ? AND id = ?`,
        )
        .get(workspaceId, entityId);
      return row
        ? { exists: true, spaceId: row.space_id, entitySubtype: null, visibility: null, trustTier: row.trust_tier as ContentTrustTier }
        : { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
    }
    case CORE_ENTITY_TYPES.byKey.Project: {
      const row = sqlite
        .query<{ space_id: string }, [string, string]>(
          `SELECT space_id FROM projects WHERE workspace_id = ? AND id = ?`,
        )
        .get(workspaceId, entityId);
      return row
        ? { exists: true, spaceId: row.space_id, entitySubtype: null, visibility: null, trustTier: null }
        : { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
    }
    case CORE_ENTITY_TYPES.byKey.EntityComment: {
      const row = sqlite
        .query<{ space_id: string; anchor_kind: string; trust_tier: string }, [string, string]>(
          `SELECT space_id, anchor_kind, trust_tier FROM entity_comments WHERE workspace_id = ? AND id = ?`,
        )
        .get(workspaceId, entityId);
      return row
        ? { exists: true, spaceId: row.space_id, entitySubtype: row.anchor_kind, visibility: null, trustTier: row.trust_tier as ContentTrustTier }
        : { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
    }
    case CORE_ENTITY_TYPES.byKey.OutlineNode: {
      const row = sqlite
        .query<{ space_id: string; kind: string; visibility: DocumentVisibility; trust_tier: string }, [string, string]>(
          `SELECT d.space_id, d.kind, d.visibility, d.trust_tier
           FROM outline_nodes n
           INNER JOIN documents d ON d.id = n.document_id
           WHERE d.workspace_id = ? AND n.id = ?`,
        )
        .get(workspaceId, entityId);
      return row
        ? { exists: true, spaceId: row.space_id, entitySubtype: row.kind, visibility: row.visibility, trustTier: row.trust_tier as ContentTrustTier }
        : { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
    }
    default: {
      if (entityType.startsWith("custom:")) {
        const row = sqlite
          .query<{ space_id: string | null; visibility: DocumentVisibility; trust_tier: string }, [string, string]>(
            `SELECT space_id, visibility, trust_tier FROM objects WHERE workspace_id = ? AND id = ?`,
          )
          .get(workspaceId, entityId);
        return row
          ? {
              exists: true,
              spaceId: row.space_id,
              entitySubtype: null,
              visibility: row.visibility,
              trustTier: row.trust_tier as ContentTrustTier,
            }
          : { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
      }
      return { exists: false, spaceId: null, entitySubtype: null, visibility: null, trustTier: null };
    }
  }
}

export function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    // intentional-fallback: corrupt historical snapshot degrades to empty so null guards stay fail-closed.
    return [];
  }
}

export function serializeSortedSet(values: ReadonlySet<string>): string {
  return JSON.stringify([...values].sort());
}

type ChildCollector = (
  sqlite: Database,
  workspaceId: string,
  root: SyncRestoreScopeRoot,
  ts: string,
) => SyncChangeRecordInput[];

function makeChildEntry(
  root: SyncRestoreScopeRoot,
  entityType: SyncEntityType,
  entityId: string,
  ts: string,
  overrides?: {
    readonly spaceId?: SpaceId | null | undefined;
    readonly entitySubtype?: string | null | undefined;
    readonly visibility?: DocumentVisibility | null | undefined;
  },
): SyncChangeRecordInput {
  return {
    entityType,
    entityId,
    op: SYNC_CHANGELOG_OPS.byKey.Put,
    scopeRootType: root.entityType,
    scopeRootId: root.entityId,
    spaceId: overrides?.spaceId !== undefined ? overrides.spaceId : root.spaceId,
    entitySubtype:
      overrides?.entitySubtype !== undefined ? overrides.entitySubtype : (root.entitySubtype ?? null),
    visibility:
      overrides?.visibility !== undefined ? overrides.visibility : (root.visibility ?? null),
    occurredAt: ts,
  };
}

const CHILD_COLLECTORS: Partial<Record<SyncEntityType, ChildCollector>> = {
  workflow_state: (sqlite, workspaceId, root, ts) => {
    const scopeType = root.entityType === CORE_ENTITY_TYPES.byKey.Project ? "project" : "space";
    return sqlite
      .query<{ id: string }, [string, string, string]>(
        `SELECT id FROM workflow_states WHERE workspace_id = ? AND scope_type = ? AND scope_id = ?`,
      )
      .all(workspaceId, scopeType, root.entityId)
      .map((r) => makeChildEntry(root, "workflow_state", r.id, ts));
  },
  project: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string }, [string, string]>(
        `SELECT id, space_id FROM projects WHERE workspace_id = ? AND space_id = ? AND archived_at IS NULL`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "project", r.id, ts, { spaceId: asSpaceId(r.space_id) })),
  project_milestone: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM project_milestones WHERE workspace_id = ? AND project_id = ?`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "project_milestone", r.id, ts)),
  document: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string; kind: string; visibility: DocumentVisibility }, [string, string]>(
        `SELECT id, space_id, kind, visibility FROM documents
         WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND visibility != 'system_hidden'`,
      )
      .all(workspaceId, root.entityId)
      .map((r) =>
        makeChildEntry(root, "document", r.id, ts, {
          spaceId: asSpaceId(r.space_id),
          entitySubtype: r.kind,
          visibility: r.visibility,
        }),
      ),
  task: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string }, [string, string]>(
        `SELECT id, space_id FROM tasks WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "task", r.id, ts, { spaceId: asSpaceId(r.space_id) })),
  outline_node: (sqlite, _workspaceId, root, ts) =>
    sqlite
      .query<{ id: string }, [string]>(
        `SELECT id FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL`,
      )
      .all(root.entityId)
      .map((r) => makeChildEntry(root, "outline_node", r.id, ts)),
  entity_tag: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string }, [string, string, string]>(
        `SELECT id, space_id FROM entity_tags
         WHERE workspace_id = ? AND entity_type = ? AND entity_id = ? AND deleted_at IS NULL`,
      )
      .all(workspaceId, root.entityType, root.entityId)
      .map((r) => makeChildEntry(root, "entity_tag", r.id, ts, { spaceId: asSpaceId(r.space_id) })),
  entity_comment: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string; anchor_kind: string }, [string, string, string]>(
        `SELECT id, space_id, anchor_kind FROM entity_comments
         WHERE workspace_id = ? AND target_type = ? AND target_id = ? AND deleted_at IS NULL`,
      )
      .all(workspaceId, root.entityType, root.entityId)
      .map((r) =>
        makeChildEntry(root, "entity_comment", r.id, ts, {
          spaceId: asSpaceId(r.space_id),
          entitySubtype: r.anchor_kind,
        }),
      ),
  entity_link: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; src_space_id: string; relation_kind: string }, [string, string, string]>(
        `SELECT id, src_space_id, relation_kind FROM entity_links
         WHERE workspace_id = ? AND src_type = ? AND src_id = ?`,
      )
      .all(workspaceId, root.entityType, root.entityId)
      .map((r) =>
        makeChildEntry(root, "entity_link", r.id, ts, {
          spaceId: asSpaceId(r.src_space_id),
          entitySubtype: r.relation_kind,
        }),
      ),
  object_blob: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string | null; role: string }, [string, string, string]>(
        `SELECT id, space_id, role FROM object_blobs
         WHERE workspace_id = ? AND object_type = ? AND object_id = ? AND deleted_at IS NULL`,
      )
      .all(workspaceId, root.entityType, root.entityId)
      .map((r) =>
        makeChildEntry(root, "object_blob", r.id, ts, {
          spaceId: r.space_id ? asSpaceId(r.space_id) : null,
          entitySubtype: r.role,
        }),
      ),
  entity_property_schema: (sqlite, workspaceId, root, ts) => {
    const scopeType = root.entityType === CORE_ENTITY_TYPES.byKey.Project ? "project" : "space";
    return sqlite
      .query<{ id: string; space_id: string | null }, [string, string, string]>(
        `SELECT id, space_id FROM entity_property_schemas
         WHERE workspace_id = ? AND scope_type = ? AND scope_id = ?`,
      )
      .all(workspaceId, scopeType, root.entityId)
      .map((r) =>
        makeChildEntry(root, "entity_property_schema", r.id, ts, {
          spaceId: r.space_id ? asSpaceId(r.space_id) : root.spaceId,
        }),
      );
  },
  document_asset: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM document_assets WHERE workspace_id = ? AND companion_document_id = ?`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "document_asset", r.id, ts)),
  document_artifact: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM document_artifacts
         WHERE workspace_id = ? AND document_id = ? AND deleted_at IS NULL`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "document_artifact", r.id, ts)),
  thread_binding: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string; space_id: string }, [string, string, string]>(
        `SELECT id, space_id FROM ade_thread_bindings
         WHERE workspace_id = ? AND target_type = ? AND target_id = ?`,
      )
      .all(workspaceId, root.entityType, root.entityId)
      .map((r) =>
        makeChildEntry(root, "thread_binding", r.id, ts, { spaceId: asSpaceId(r.space_id) }),
      ),
  task_reminder: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM task_reminders WHERE workspace_id = ? AND task_id = ?`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "task_reminder", r.id, ts)),
  focus_session: (sqlite, workspaceId, root, ts) =>
    sqlite
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM focus_sessions WHERE workspace_id = ? AND task_id = ?`,
      )
      .all(workspaceId, root.entityId)
      .map((r) => makeChildEntry(root, "focus_session", r.id, ts)),
};

export function collectRestoredChildEntriesSync(
  sqlite: Database,
  workspaceId: string,
  scopeRoot: SyncRestoreScopeRoot,
  ts: string,
): SyncChangeRecordInput[] {
  if (scopeRoot.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
    return [];
  }
  const childScopes = getEntitySyncMetadata(scopeRoot.entityType)?.restoreChildScopes ?? [];
  const entries: SyncChangeRecordInput[] = [];
  for (const childScope of childScopes) {
    const collector = CHILD_COLLECTORS[childScope as SyncEntityType];
    if (collector) {
      entries.push(...collector(sqlite, workspaceId, scopeRoot, ts));
    }
  }
  return entries;
}
