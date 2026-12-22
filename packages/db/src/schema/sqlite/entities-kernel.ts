import { sql } from "drizzle-orm";
import {
  sqliteTable,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  CONTENT_TRUST_TIERS,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type OpenEntityType,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { blobs, objects, spaces } from "./documents.ts";

export const entityTags = sqliteTable(
  "entity_tags",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entityId: text("entity_id").notNull(),
    tagKey: text("tag_key").notNull(),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_tags_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    uniqueIndex("idx_entity_tags_active")
      .on(table.workspaceId, table.entityType, table.entityId, table.tagKey)
      .where(sql`deleted_at IS NULL`),
    index("idx_entity_tags_lookup")
      .on(table.workspaceId, table.tagKey, table.entityType, table.entityId)
      .where(sql`deleted_at IS NULL`),
    index("idx_entity_tags_space").on(table.workspaceId, table.spaceId, table.tagKey),
  ],
);

export const entityLinks = sqliteTable(
  "entity_links",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    srcType: text("src_type").$type<OpenEntityType>().notNull(),
    srcId: text("src_id").notNull(),
    srcSpaceId: text("src_space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    dstType: text("dst_type").$type<OpenEntityType>().notNull(),
    dstId: text("dst_id"),
    dstSpaceId: text("dst_space_id"),
    dstUnresolvedKey: text("dst_unresolved_key"),
    relationKind: text("relation_kind", { enum: ENTITY_LINK_RELATION_KINDS.values })
      .notNull()
      .default("relates_to"),
    anchorJson: text("anchor_json"),
    reanchorStatus: text("reanchor_status", { enum: ENTITY_LINK_REANCHOR_STATUSES.values })
      .notNull()
      .default("anchored"),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_links_src_root",
      columns: [table.srcType, table.srcId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check(
      "chk_entity_links_reanchor_status",
      sql`reanchor_status IN ('anchored', 'reanchored', 'orphaned')`,
    ),
    index("idx_entity_links_src").on(table.workspaceId, table.srcType, table.srcId, table.relationKind),
    index("idx_entity_links_dst").on(table.workspaceId, table.dstType, table.dstId, table.relationKind),
    index("idx_entity_links_unresolved").on(
      table.workspaceId,
      table.srcSpaceId,
      table.dstUnresolvedKey,
    ),
  ],
);

export const entityPropertySchemas = sqliteTable(
  "entity_property_schemas",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    scopeType: text("scope_type", { enum: PROPERTY_SCHEMA_SCOPE_TYPES.values })
      .notNull()
      .default("workspace"),
    scopeId: text("scope_id"),
    fieldsJson: text("fields_json").notNull().default("[]"),
    schemaVersion: integer("schema_version").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "chk_eps_scope_pair",
      sql`(scope_type = 'workspace' AND scope_id IS NULL) OR (scope_type IN ('space', 'project', 'template') AND scope_id IS NOT NULL)`,
    ),
    uniqueIndex("idx_eps_ws")
      .on(table.workspaceId, table.entityType)
      .where(sql`scope_id IS NULL`),
    uniqueIndex("idx_eps_scope")
      .on(table.workspaceId, table.entityType, table.scopeType, table.scopeId)
      .where(sql`scope_id IS NOT NULL`),
  ],
);

export const entityPropertyIndex = sqliteTable(
  "entity_property_index",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entityId: text("entity_id").notNull(),
    fieldKey: text("field_key").notNull(),
    valueIndex: integer("value_index").notNull().default(0),
    valueText: text("value_text"),
    valueNum: real("value_num"),
    valueNumInt: integer("value_num_int"),
    valueDate: text("value_date"),
    valueBool: integer("value_bool", { mode: "boolean" }),
    schemaVersion: integer("schema_version").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.entityType,
        table.entityId,
        table.fieldKey,
        table.valueIndex,
      ],
    }),
    foreignKey({
      name: "fk_entity_property_index_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check("chk_epi_value_date", sql`value_date IS NULL OR value_date GLOB '????-??-??*'`),
    check("chk_epi_value_bool", sql`value_bool IS NULL OR value_bool IN (0, 1)`),
    index("idx_epi_text").on(table.workspaceId, table.entityType, table.fieldKey, table.valueText),
    index("idx_epi_num").on(table.workspaceId, table.entityType, table.fieldKey, table.valueNumInt),
    index("idx_epi_date").on(table.workspaceId, table.entityType, table.fieldKey, table.valueDate),
  ],
);

export const entityChunks = sqliteTable(
  "entity_chunks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    scopeRootType: text("scope_root_type").$type<OpenEntityType>().notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entityId: text("entity_id").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    headingPath: text("heading_path"),
    tokenCount: integer("token_count").notNull(),
    snippet: text("snippet").notNull().default(""),
    contentText: text("content_text").notNull(),
    contentHash: text("content_hash").notNull(),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS.values })
      .notNull()
      .default("owner_authored"),
    trashedAt: text("trashed_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_chunks_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check(
      "chk_entity_chunks_trust_tier",
      sql`trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')`,
    ),
    index("idx_entity_chunks_ws_entity").on(
      table.workspaceId,
      table.entityType,
      table.entityId,
      table.trashedAt,
    ),
    index("idx_entity_chunks_ws_scope").on(
      table.workspaceId,
      table.spaceId,
      table.trustTier,
      table.trashedAt,
    ),
    uniqueIndex("idx_entity_chunks_entity_idx").on(table.entityType, table.entityId, table.chunkIndex),
  ],
);

export const searchIndex = sqliteTable(
  "search_index",
  {
    entityKey: text("entity_key").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entitySubtype: text("entity_subtype"),
    entityId: text("entity_id").notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    projectId: text("project_id"),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS.values })
      .notNull()
      .default("owner_authored"),
    trashedAt: text("trashed_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_search_index_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check(
      "chk_search_index_trust_tier",
      sql`trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')`,
    ),
    index("idx_si_scope_recent").on(
      table.workspaceId,
      table.entityType,
      table.projectId,
      table.trashedAt,
      sql`${table.updatedAt} DESC`,
      table.entityKey,
    ),
    index("idx_si_ws_space_trashed").on(table.workspaceId, table.spaceId, table.trashedAt),
  ],
);

export const pendingIndexJobs = sqliteTable(
  "pending_index_jobs",
  {
    entityKey: text("entity_key").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entityId: text("entity_id").notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    spaceId: text("space_id").notNull(),
    targetVersion: integer("target_version").notNull(),
    trashedAt: text("trashed_at"),
    updatedAt: text("updated_at").notNull(),
    status: text("status", { enum: ["pending", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    enqueuedAt: text("enqueued_at").notNull(),
    nextRetryAt: text("next_retry_at").notNull(),
    leaseOwner: text("lease_owner"),
    leaseToken: text("lease_token"),
    leaseUntil: text("lease_until"),
  },
  (table) => [
    foreignKey({
      name: "fk_pending_index_jobs_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check("chk_pending_index_jobs_status", sql`status IN ('pending', 'failed')`),
    index("idx_pending_index_jobs_due").on(table.status, table.nextRetryAt),
    index("idx_pending_index_jobs_ws_entity").on(
      table.workspaceId,
      table.entityType,
      table.entityId,
    ),
    index("idx_pending_index_jobs_lease").on(table.status, table.leaseUntil),
  ],
);

/**
 * Durable queue for every non-FTS background job (`fts_tokenize` is rejected at the store layer so
 * it can never be double-scheduled alongside `pending_index_jobs`).
 *
 * `lease_*` columns are only populated for `status = 'leased'`; the DB-level
 * `chk_worker_jobs_lease_cols` check makes an inconsistent lease unrepresentable. `attempts` is
 * incremented exclusively by `claim`, so a failed attempt never double-counts retries.
 */
export const workerJobs = sqliteTable(
  "worker_jobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    priority: integer("priority").notNull().default(0),
    blobId: text("blob_id").references(() => blobs.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>(),
    entityId: text("entity_id"),
    targetVersion: integer("target_version"),
    status: text("status", { enum: ["pending", "leased", "completed", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    leaseOwner: text("lease_owner"),
    leaseToken: text("lease_token"),
    leaseUntil: text("lease_until"),
    nextRetryAt: text("next_retry_at").notNull(),
    payloadJson: text("payload_json").notNull(),
    progressJson: text("progress_json"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_worker_jobs_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check("chk_worker_jobs_type_nonempty", sql`length(job_type) > 0`),
    check(
      "chk_worker_jobs_status",
      sql`status IN ('pending', 'leased', 'completed', 'failed')`,
    ),
    check("chk_worker_jobs_attempts", sql`attempts >= 0 AND max_attempts >= 1`),
    check(
      "chk_worker_jobs_entity_pair",
      sql`(entity_type IS NULL) = (entity_id IS NULL)`,
    ),
    check(
      "chk_worker_jobs_blob_prefix",
      sql`lower(substr(job_type, 1, 5)) != 'blob_' OR blob_id IS NOT NULL`,
    ),
    check("chk_worker_jobs_no_fts", sql`job_type != 'fts_tokenize'`),
    check("chk_worker_jobs_payload_size", sql`length(payload_json) <= 16384`),
    check(
      "chk_worker_jobs_progress_size",
      sql`progress_json IS NULL OR length(progress_json) <= 4096`,
    ),
    check("chk_worker_jobs_error_size", sql`last_error IS NULL OR length(last_error) <= 2000`),
    check(
      "chk_worker_jobs_lease_cols",
      sql`(status = 'leased' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_until IS NOT NULL) OR (status != 'leased' AND lease_owner IS NULL AND lease_token IS NULL AND lease_until IS NULL)`,
    ),
    uniqueIndex("ux_worker_jobs_ws_type_dedupe").on(
      table.workspaceId,
      table.jobType,
      table.dedupeKey,
    ),
    index("idx_worker_jobs_claim").on(
      table.status,
      sql`${table.priority} DESC`,
      table.nextRetryAt,
    ),
    index("idx_worker_jobs_lease").on(table.status, table.leaseUntil),
    index("idx_worker_jobs_ws_type").on(table.workspaceId, table.jobType, table.status),
  ],
);
