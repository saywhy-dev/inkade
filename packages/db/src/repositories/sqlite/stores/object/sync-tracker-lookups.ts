import type { Database } from "bun:sqlite";
import type { ContentTrustTier, OpenEntityType } from "@inkade/core";
import { CORE_ENTITY_TYPES } from "@inkade/core";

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
  readonly visibility: string | null;
  readonly trustTier: ContentTrustTier | null;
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
        .query<{ space_id: string; kind: string; visibility: string; trust_tier: string }, [string, string]>(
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
        .query<{ space_id: string; kind: string; visibility: string; trust_tier: string }, [string, string]>(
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
          .query<{ space_id: string | null; visibility: string; trust_tier: string }, [string, string]>(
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
