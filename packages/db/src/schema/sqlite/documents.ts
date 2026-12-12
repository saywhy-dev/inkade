import { sql } from "drizzle-orm";
import {
  sqliteTable,
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ACTOR_TYPES,
  ATTACHMENT_EXTRACTION_STATUSES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITIES,
  EXECUTION_MODES,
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
    defaultKind: text("default_kind", { enum: DOCUMENT_KINDS }),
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

export const documents = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references((): AnySQLiteColumn => spaces.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: DOCUMENT_KINDS }).notNull(),
    title: text("title").notNull(),
    icon: text("icon"),
    docStatus: text("doc_status", { enum: DOCUMENT_STATUSES }),
    slug: text("slug").notNull(),
    dailyDate: text("daily_date"),
    visibility: text("visibility", { enum: DOCUMENT_VISIBILITIES }).notNull().default("user"),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS }).notNull().default("owner_authored"),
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
    lastEditedByType: text("last_edited_by_type", { enum: ACTOR_TYPES }).notNull().default("human"),
    trashedAt: text("trashed_at"),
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
    actorType: text("actor_type", { enum: ACTOR_TYPES }).notNull(),
    actorId: text("actor_id"),
    batchId: text("batch_id"),
    executionMode: text("execution_mode", { enum: EXECUTION_MODES }).notNull().default("autonomous"),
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
    kind: text("kind", { enum: DOCUMENT_KINDS }).notNull(),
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
    embeddedEntityType: text("embedded_entity_type", { enum: CORE_ENTITY_TYPES }),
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

export const attachments = sqliteTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    filename: text("filename").notNull(),
    extractedText: text("extracted_text"),
    extractionStatus: text("extraction_status", { enum: ATTACHMENT_EXTRACTION_STATUSES })
      .notNull()
      .default("none"),
    uploadedByActorKey: text("uploaded_by_actor_key"),
    createdAt: text("created_at").notNull(),
    /** Expiry of the in-flight draft upload lease; `null` means the lease was already claimed. */
    draftLeaseExpiresAt: text("draft_lease_expires_at"),
    /** Set by the atomic claim; a claimed attachment is never orphan-reclaimable. */
    claimedAt: text("claimed_at"),
    /** Reclamation tombstone: non-null rows are hidden from every read path and are never claimable. */
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("idx_attachments_workspace_sha").on(table.workspaceId, table.sha256),
    index("idx_attachments_workspace_draft_lease").on(table.workspaceId, table.draftLeaseExpiresAt),
  ],
);
