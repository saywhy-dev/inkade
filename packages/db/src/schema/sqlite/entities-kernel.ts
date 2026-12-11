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
  CORE_ENTITY_TYPES,
  ENTITY_ATTACHMENT_ROLES,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { attachments, spaces } from "./documents.ts";

export const entityRoots = sqliteTable(
  "entity_roots",
  {
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    trashedAt: text("trashed_at"),
  },
  (table) => [
    primaryKey({ columns: [table.entityType, table.entityId] }),
    index("idx_entity_roots_ws").on(table.workspaceId, table.entityType, table.trashedAt),
    index("idx_entity_roots_space").on(table.workspaceId, table.spaceId, table.entityType),
  ],
);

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
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    tagKey: text("tag_key").notNull(),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_tags_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [entityRoots.entityType, entityRoots.entityId],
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
    srcType: text("src_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    srcId: text("src_id").notNull(),
    srcSpaceId: text("src_space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    dstType: text("dst_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    dstId: text("dst_id"),
    dstSpaceId: text("dst_space_id"),
    dstUnresolvedKey: text("dst_unresolved_key"),
    relationKind: text("relation_kind", { enum: ENTITY_LINK_RELATION_KINDS })
      .notNull()
      .default("relates_to"),
    anchorJson: text("anchor_json"),
    reanchorStatus: text("reanchor_status", { enum: ENTITY_LINK_REANCHOR_STATUSES })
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
      foreignColumns: [entityRoots.entityType, entityRoots.entityId],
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

export const entityAttachments = sqliteTable(
  "entity_attachments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    attachmentId: text("attachment_id")
      .notNull()
      .references(() => attachments.id, { onDelete: "cascade" }),
    role: text("role", { enum: ENTITY_ATTACHMENT_ROLES }).notNull().default("inline"),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_attachments_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [entityRoots.entityType, entityRoots.entityId],
    }).onDelete("cascade"),
    check("chk_entity_attachments_role", sql`role IN ('inline', 'cover', 'source_pdf', 'companion')`),
    uniqueIndex("idx_entity_attachments_unique")
      .on(table.workspaceId, table.entityType, table.entityId, table.attachmentId, table.role)
      .where(sql`deleted_at IS NULL`),
    index("idx_entity_attachments_att").on(table.workspaceId, table.attachmentId),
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
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    scopeType: text("scope_type", { enum: PROPERTY_SCHEMA_SCOPE_TYPES })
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
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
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
      foreignColumns: [entityRoots.entityType, entityRoots.entityId],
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
    scopeRootType: text("scope_root_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    headingPath: text("heading_path"),
    tokenCount: integer("token_count").notNull(),
    snippet: text("snippet").notNull().default(""),
    contentText: text("content_text").notNull(),
    contentHash: text("content_hash").notNull(),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS })
      .notNull()
      .default("owner_authored"),
    trashedAt: text("trashed_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_chunks_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [entityRoots.entityType, entityRoots.entityId],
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
    entityType: text("entity_type", { enum: CORE_ENTITY_TYPES }).notNull(),
    entitySubtype: text("entity_subtype"),
    entityId: text("entity_id").notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    projectId: text("project_id"),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS })
      .notNull()
      .default("owner_authored"),
    trashedAt: text("trashed_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_search_index_root",
      columns: [table.entityType, table.entityId],
      foreignColumns: [entityRoots.entityType, entityRoots.entityId],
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
