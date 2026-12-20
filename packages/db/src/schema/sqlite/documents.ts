import { sql } from "drizzle-orm";
import {
  sqliteTable,
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ACTOR_TYPES,
  BLOB_DERIVATIVE_KINDS,
  BLOB_EXTRACTION_ERROR_CODES,
  BLOB_LIFECYCLES,
  CONTENT_TRUST_TIERS,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITIES,
  EXECUTION_MODES,
  OBJECT_BLOB_ROLES,
  OBJECT_BLOB_SOURCES,
  OBJECT_DEFAULT_LAYOUTS,
  type OpenEntityType,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";

const OUTLINE_NODE_AUTHOR_TYPES = ["human", "agent"] as const;

export const spaces = sqliteTable(
  "spaces",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    icon: text("icon"),
    color: text("color"),
    defaultKind: text("default_kind", { enum: DOCUMENT_KINDS.values }),
    guidanceDocId: text("guidance_doc_id").references((): AnySQLiteColumn => documents.id, {
      onDelete: "set null",
    }),
    sortOrder: integer("sort_order").notNull().default(0),
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_spaces_workspace_slug").on(table.workspaceId, table.slug),
    index("idx_spaces_workspace_parent").on(table.workspaceId, table.parentId),
    foreignKey({
      name: "fk_spaces_parent_id",
      columns: [table.parentId],
      foreignColumns: [table.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Governance-protected type registry. Declared BEFORE `objects` so workspace deletion
 * never cascades into `object_types` first and trips `objects` ON DELETE RESTRICT.
 * Custom fields live exclusively in `entity_property_schemas`, never here.
 */
export const objectTypes = sqliteTable(
  "object_types",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    typeId: text("type_id").$type<OpenEntityType>().notNull(),
    name: text("name").notNull(),
    pluralName: text("plural_name").notNull(),
    icon: text("icon").notNull().default("file"),
    description: text("description").notNull().default(""),
    capabilitiesJson: text("capabilities_json").notNull().default("[]"),
    defaultLayout: text("default_layout", { enum: OBJECT_DEFAULT_LAYOUTS.values })
      .notNull()
      .default("table"),
    builtIn: integer("built_in", { mode: "boolean" }).notNull().default(false),
    allowAgentWrite: integer("allow_agent_write", { mode: "boolean" })
      .notNull()
      .default(false),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.typeId] }),
    check(
      "chk_object_types_default_layout",
      sql`default_layout IN ('table', 'cards', 'board')`,
    ),
  ],
);

/** Physical bytes only: no extracted text, no stored reference counts, no shim columns. */
export const blobs = sqliteTable(
  "blobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    lifecycle: text("lifecycle", { enum: BLOB_LIFECYCLES.values }).notNull().default("live"),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    filename: text("filename").notNull(),
    uploadedByActorKey: text("uploaded_by_actor_key"),
    draftLeaseExpiresAt: text("draft_lease_expires_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    check(
      "chk_blobs_lifecycle",
      sql`lifecycle IN ('draft', 'live', 'tombstone', 'quarantine', 'unlink')`,
    ),
    index("idx_blobs_workspace_sha").on(table.workspaceId, table.sha256),
    index("idx_blobs_ws_active_lease")
      .on(table.workspaceId, table.draftLeaseExpiresAt)
      .where(sql`deleted_at IS NULL`),
    index("idx_blobs_ws_storage_key")
      .on(table.workspaceId, table.storageKey)
      .where(sql`deleted_at IS NULL`),
  ],
);

/** Local-only recomputable artifacts; never written to `sync_changelog`. */
export const blobDerivatives = sqliteTable(
  "blob_derivatives",
  {
    id: text("id").primaryKey(),
    blobId: text("blob_id")
      .notNull()
      .references(() => blobs.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: BLOB_DERIVATIVE_KINDS.values }).notNull(),
    payloadJson: text("payload_json"),
    byteSize: integer("byte_size").notNull().default(0),
    errorCode: text("error_code", { enum: BLOB_EXTRACTION_ERROR_CODES.values }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    unique("uq_blob_derivatives_blob_kind").on(table.blobId, table.kind),
    check(
      "chk_blob_derivatives_kind",
      sql`kind IN ('extracted_text', 'metadata', 'pdf_pages', 'transcript')`,
    ),
    check(
      "chk_blob_derivatives_error_code",
      sql`error_code IS NULL OR error_code IN ('EXTRACTION_TIMEOUT', 'EXTRACTION_LIMIT_EXCEEDED', 'EXTRACTION_UNSUPPORTED', 'EXTRACTION_FAILED')`,
    ),
    index("idx_blob_derivatives_blob").on(table.blobId, table.kind),
  ],
);

/** Durable retry ledger for post-commit quarantine unlink failures. */
export const pendingBlobUnlinks = sqliteTable(
  "pending_blob_unlinks",
  {
    storageKey: text("storage_key").primaryKey(),
    quarantinePath: text("quarantine_path").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    failedAt: text("failed_at").notNull(),
    attempts: integer("attempts").notNull().default(1),
    lastErrorCode: text("last_error_code"),
  },
  (table) => [index("idx_pending_blob_unlinks_ws").on(table.workspaceId, table.failedAt)],
);

/** Single root header for every built-in entity and `custom:*` object. */
export const objects = sqliteTable(
  "objects",
  {
    id: text("id").primaryKey(),
    typeId: text("type_id").$type<OpenEntityType>().notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    title: text("title").notNull().default(""),
    summary: text("summary").notNull().default(""),
    icon: text("icon"),
    coverBlobId: text("cover_blob_id").references(() => blobs.id, { onDelete: "set null" }),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS.values })
      .notNull()
      .default("owner_authored"),
    visibility: text("visibility", { enum: DOCUMENT_VISIBILITIES.values }).notNull().default("user"),
    dataJson: text("data_json").notNull().default("{}"),
    ownerAttestedAt: text("owner_attested_at"),
    ownerAttestedBy: text("owner_attested_by"),
    ownerAttestedHash: text("owner_attested_hash"),
    version: integer("version").notNull().default(1),
    syncSeq: integer("sync_seq").notNull().default(0),
    trashedAt: text("trashed_at"),
    deletedAt: text("deleted_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    unique("uq_objects_type_id").on(table.typeId, table.id),
    foreignKey({
      name: "fk_objects_object_type",
      columns: [table.workspaceId, table.typeId],
      foreignColumns: [objectTypes.workspaceId, objectTypes.typeId],
    }).onDelete("restrict"),
    check(
      "chk_objects_trust_tier",
      sql`trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')`,
    ),
    check("chk_objects_visibility", sql`visibility IN ('user', 'system_hidden')`),
    index("idx_objects_ws_type_trashed_updated").on(
      table.workspaceId,
      table.typeId,
      table.trashedAt,
      sql`${table.updatedAt} DESC`,
      table.id,
    ),
    index("idx_objects_ws_space_type_trashed").on(
      table.workspaceId,
      table.spaceId,
      table.typeId,
      table.trashedAt,
    ),
    index("idx_objects_ws_trashed_updated").on(
      table.workspaceId,
      table.trashedAt,
      sql`${table.updatedAt} DESC`,
      table.id,
    ),
    index("idx_objects_ws_cover_blob")
      .on(table.workspaceId, table.coverBlobId)
      .where(sql`cover_blob_id IS NOT NULL`),
  ],
);

/** Authorized semantic binding between an object and a physical blob. */
export const objectBlobs = sqliteTable(
  "object_blobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    objectType: text("object_type").$type<OpenEntityType>().notNull(),
    objectId: text("object_id").notNull(),
    blobId: text("blob_id")
      .notNull()
      .references(() => blobs.id, { onDelete: "cascade" }),
    role: text("role", { enum: OBJECT_BLOB_ROLES.values }).notNull().default("attachment"),
    source: text("source", { enum: OBJECT_BLOB_SOURCES.values }).notNull().default("explicit"),
    sourceRefId: text("source_ref_id").notNull().default(""),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_object_blobs_root",
      columns: [table.objectType, table.objectId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    check(
      "chk_object_blobs_role",
      sql`role IN ('primary', 'inline', 'cover', 'source', 'attachment', 'source_pdf', 'companion')`,
    ),
    check("chk_object_blobs_source", sql`source IN ('explicit', 'inline_ref')`),
    index("idx_object_blobs_blob_active")
      .on(table.blobId, table.objectType, table.objectId)
      .where(sql`deleted_at IS NULL`),
    uniqueIndex("idx_object_blobs_active_unique")
      .on(
        table.workspaceId,
        table.objectType,
        table.objectId,
        table.blobId,
        table.role,
        table.source,
        table.sourceRefId,
      )
      .where(sql`deleted_at IS NULL`),
    uniqueIndex("idx_object_blobs_single_cover")
      .on(table.workspaceId, table.objectType, table.objectId)
      .where(sql`role = 'cover' AND deleted_at IS NULL`),
    uniqueIndex("idx_object_blobs_single_primary")
      .on(table.workspaceId, table.objectType, table.objectId)
      .where(sql`role = 'primary' AND deleted_at IS NULL`),
  ],
);

export const documents = sqliteTable(
  "documents",
  {
    id: text("id")
      .primaryKey()
      .references(() => objects.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references((): AnySQLiteColumn => spaces.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: DOCUMENT_KINDS.values }).notNull(),
    title: text("title").notNull(),
    icon: text("icon"),
    docStatus: text("doc_status", { enum: DOCUMENT_STATUSES.values }),
    slug: text("slug").notNull(),
    dailyDate: text("daily_date"),
    visibility: text("visibility", { enum: DOCUMENT_VISIBILITIES.values }).notNull().default("user"),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS.values }).notNull().default("owner_authored"),
    ownerAttestedAt: text("owner_attested_at"),
    ownerAttestedBy: text("owner_attested_by"),
    ownerAttestedHash: text("owner_attested_hash"),
    contentMarkdown: text("content_markdown").notNull().default(""),
    contentText: text("content_text").notNull().default(""),
    excerpt: text("excerpt").notNull().default(""),
    sourceUrl: text("source_url"),
    sourceMetaJson: text("source_meta_json"),
    propertiesJson: text("properties_json"),
    version: integer("version").notNull().default(1),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    unreadAgentUpdate: integer("unread_agent_update", { mode: "boolean" })
      .notNull()
      .default(false),
    lastEditedByType: text("last_edited_by_type", { enum: ACTOR_TYPES.values }).notNull().default("human"),
    trashedAt: text("trashed_at"),
    trashGeneration: text("trash_generation"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("chk_documents_visibility", sql`visibility IN ('user', 'system_hidden')`),
    check(
      "chk_documents_trust_tier",
      sql`trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')`,
    ),
    index("idx_documents_workspace_space").on(table.workspaceId, table.spaceId, table.trashedAt),
    index("idx_documents_workspace_visibility").on(
      table.workspaceId,
      table.visibility,
      table.trashedAt,
    ),
    index("idx_documents_workspace_trust_tier").on(table.workspaceId, table.trustTier),
    index("idx_documents_workspace_kind").on(table.workspaceId, table.kind, table.updatedAt),
    index("idx_documents_workspace_slug").on(table.workspaceId, table.slug),
    index("idx_documents_workspace_source_url").on(table.workspaceId, table.sourceUrl),
    index("idx_documents_ws_trashed_pinned_updated").on(
      table.workspaceId,
      table.trashedAt,
      sql`${table.pinned} DESC`,
      sql`${table.updatedAt} DESC`,
      table.id,
    ),
    uniqueIndex("idx_documents_workspace_daily_date")
      .on(table.workspaceId, table.dailyDate)
      .where(sql`daily_date IS NOT NULL AND trashed_at IS NULL`),
    index("idx_documents_ws_status").on(table.workspaceId, table.docStatus),
  ],
);

/**
 * Server-written identity + original fingerprint of documents created by the default seed.
 * Never writable through document REST/sync APIs, so a user-authored document cannot forge
 * seed status by copying a title or metadata.
 */
export const documentSeedIdentities = sqliteTable(
  "document_seed_identities",
  {
    documentId: text("document_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    seedKey: text("seed_key").notNull(),
    seedVersion: integer("seed_version").notNull().default(1),
    originalContentSha256: text("original_content_sha256").notNull(),
    originalOutlineSha256: text("original_outline_sha256").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_document_seed_identities_workspace_seed_key").on(table.workspaceId, table.seedKey),
    index("idx_document_seed_identities_workspace").on(table.workspaceId),
  ],
);

export const documentTriage = sqliteTable(
  "document_triage",
  {
    documentId: text("document_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    snoozedUntil: text("snoozed_until"),
    markedUnread: integer("marked_unread", { mode: "boolean" }).notNull().default(false),
    noteMarkdown: text("note_markdown"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_document_triage_workspace_archived").on(table.workspaceId, table.archived),
    index("idx_document_triage_workspace_snoozed").on(table.workspaceId, table.snoozedUntil),
  ],
);

export const documentRevisions = sqliteTable(
  "document_revisions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    contentMarkdown: text("content_markdown").notNull(),
    outlineSnapshotJson: text("outline_snapshot_json"),
    changeSummary: text("change_summary"),
    actorType: text("actor_type", { enum: ACTOR_TYPES.values }).notNull(),
    actorId: text("actor_id"),
    batchId: text("batch_id"),
    executionMode: text("execution_mode", { enum: EXECUTION_MODES.values }).notNull().default("autonomous"),
    reversedByAuditId: text("reversed_by_audit_id"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_document_revisions_doc_ver").on(table.documentId, table.version),
    index("idx_document_revisions_batch").on(table.batchId),
  ],
);

export const documentTemplates = sqliteTable(
  "document_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: DOCUMENT_KINDS.values }).notNull(),
    description: text("description").notNull().default(""),
    contentMarkdown: text("content_markdown").notNull().default(""),
    isDefaultDaily: integer("is_default_daily", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_document_templates_workspace").on(table.workspaceId, table.kind)],
);

export const shareLinks = sqliteTable(
  "share_links",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_share_links_doc").on(table.workspaceId, table.documentId),
    uniqueIndex("idx_share_links_token").on(table.token),
  ],
);

export const outlineNodes = sqliteTable(
  "outline_nodes",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    parentNodeId: text("parent_node_id"),
    orderKey: text("order_key").notNull(),
    contentMarkdown: text("content_markdown").notNull().default(""),
    contentText: text("content_text").notNull().default(""),
    noteMarkdown: text("note_markdown").notNull().default(""),
    noteText: text("note_text").notNull().default(""),
    checked: integer("checked", { mode: "boolean" }),
    collapsed: integer("collapsed", { mode: "boolean" }).notNull().default(false),
    authorType: text("author_type", { enum: OUTLINE_NODE_AUTHOR_TYPES }).notNull().default("human"),
    authorId: text("author_id"),
    sourceBindingId: text("source_binding_id"),
    mirrorOfNodeId: text("mirror_of_node_id"),
    rolledOverToDocId: text("rolled_over_to_doc_id"),
    embeddedEntityType: text("embedded_entity_type").$type<OpenEntityType>(),
    embeddedEntityId: text("embedded_entity_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("idx_outline_nodes_doc_order").on(table.documentId, table.deletedAt, table.orderKey),
    index("idx_outline_nodes_parent").on(table.documentId, table.parentNodeId),
    index("idx_outline_nodes_mirror").on(table.mirrorOfNodeId),
    index("idx_outline_nodes_rollover").on(table.rolledOverToDocId),
    index("idx_outline_nodes_embedded").on(
      table.documentId,
      table.embeddedEntityType,
      table.embeddedEntityId,
    ),
  ],
);

