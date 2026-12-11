import { sql } from "drizzle-orm";
import {
  sqliteTable,
  index,
  integer,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
  ATTACHMENT_EXTRACTION_STATUSES,
  CONTENT_TRUST_TIERS,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITIES,
  EXECUTION_MODES,
  SAVED_VIEW_DISPLAY_MODES,
  TASK_PRIORITIES,
  TASK_SCHEDULE_SLOTS,
  TASK_SOURCE_ENGINES,
} from "@inkade/core";
import { workspaces, spaces } from "./workspace-auth.ts";

const OUTLINE_NODE_AUTHOR_TYPES = ["human", "agent"] as const;

export const documents = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: DOCUMENT_KINDS }).notNull(),
    title: text("title").notNull(),
    icon: text("icon"),
    docStatus: text("doc_status", { enum: DOCUMENT_STATUSES }),
    slug: text("slug").notNull(),
    dailyDate: text("daily_date"),
    visibility: text("visibility", { enum: DOCUMENT_VISIBILITIES }).notNull().default("user"),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS }).notNull().default("owner_authored"),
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
    // Backs the default list `ORDER BY pinned DESC, updated_at DESC, id ASC` with no sort step:
    // the DESC terms must live in the index, SQLite cannot mix directions on one scan.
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
export const documentTags = sqliteTable(
  "document_tags",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.tag] }),
    index("idx_document_tags_tag").on(table.tag),
  ],
);
export const documentLinks = sqliteTable(
  "document_links",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sourceDocumentId: text("source_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    sourceNodeId: text("source_node_id").references(() => outlineNodes.id, {
      onDelete: "cascade",
    }),
    targetDocumentId: text("target_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    targetSlugOrTitle: text("target_slug_or_title").notNull(),
    anchorText: text("anchor_text"),
    contextSnippet: text("context_snippet").notNull().default(""),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_document_links_target_doc").on(table.workspaceId, table.targetDocumentId),
    index("idx_document_links_target_name").on(table.workspaceId, table.targetSlugOrTitle),
    index("idx_document_links_source").on(table.sourceDocumentId, table.sourceNodeId),
  ],
);
export const attachments = sqliteTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    filename: text("filename").notNull(),
    extractedText: text("extracted_text"),
    extractionStatus: text("extraction_status", { enum: ATTACHMENT_EXTRACTION_STATUSES })
      .notNull()
      .default("none"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_attachments_workspace_doc").on(table.workspaceId, table.documentId)],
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
export const savedViews = sqliteTable(
  "saved_views",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    icon: text("icon"),
    color: text("color"),
    filterJson: text("filter_json").notNull(),
    displayMode: text("display_mode", { enum: SAVED_VIEW_DISPLAY_MODES }).notNull().default("grid"),
    groupByField: text("group_by_field"),
    visibleColumnsJson: text("visible_columns_json"),
    columnWidthsJson: text("column_widths_json"),
    sortRulesJson: text("sort_rules_json"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_saved_views_workspace").on(table.workspaceId, table.sortOrder)],
);
export const spacePropertySchemas = sqliteTable(
  "space_property_schemas",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    templateId: text("template_id").references(() => documentTemplates.id, {
      onDelete: "cascade",
    }),
    fieldsJson: text("fields_json").notNull().default("[]"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_space_property_schemas_space")
      .on(table.workspaceId, table.spaceId)
      .where(sql`space_id IS NOT NULL`),
    uniqueIndex("idx_space_property_schemas_template")
      .on(table.workspaceId, table.templateId)
      .where(sql`template_id IS NOT NULL`),
  ],
);
export const documentTasks = sqliteTable(
  "document_tasks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sourceEngine: text("source_engine", { enum: TASK_SOURCE_ENGINES }).notNull(),
    docId: text("doc_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    blockKey: text("block_key").notNull(),
    lineIndex: integer("line_index"),
    title: text("title").notNull(),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    priority: text("priority", { enum: TASK_PRIORITIES }),
    scheduledDate: text("scheduled_date"),
    scheduledStartMin: integer("scheduled_start_min"),
    durationMin: integer("duration_min"),
    dueDate: text("due_date"),
    recurrenceRule: text("recurrence_rule"),
    sourceDocId: text("source_doc_id").references(() => documents.id, { onDelete: "set null" }),
    sourceHighlightId: text("source_highlight_id"),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    tagsJson: text("tags_json").notNull().default("[]"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_document_tasks_workspace_scheduled").on(
      table.workspaceId,
      table.scheduledDate,
      table.scheduledStartMin,
    ),
    index("idx_document_tasks_workspace_due").on(table.workspaceId, table.dueDate),
    index("idx_document_tasks_workspace_completed").on(table.workspaceId, table.completed),
    index("idx_document_tasks_doc_block").on(table.docId, table.blockKey),
    index("idx_document_tasks_workspace_space").on(table.workspaceId, table.spaceId),
    index("idx_document_tasks_source_doc").on(table.workspaceId, table.sourceDocId),
    index("idx_document_tasks_source_hl").on(table.workspaceId, table.sourceHighlightId),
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
    sourceDocId: text("source_doc_id").references(() => documents.id, { onDelete: "set null" }),
    sourceHighlightId: text("source_highlight_id"),
    mirrorOfNodeId: text("mirror_of_node_id"),
    rolledOverToDocId: text("rolled_over_to_doc_id"),
    taskPriority: text("task_priority", { enum: TASK_PRIORITIES }),
    taskScheduledDate: text("task_scheduled_date"),
    taskScheduledSlot: text("task_scheduled_slot", { enum: TASK_SCHEDULE_SLOTS }),
    taskScheduledStartMin: integer("task_scheduled_start_min"),
    taskDueDate: text("task_due_date"),
    taskDurationMin: integer("task_duration_min"),
    taskRecurrenceRule: text("task_recurrence_rule"),
    taskCompletedAt: text("task_completed_at"),
    taskSpawnedNextNodeId: text("task_spawned_next_node_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("idx_outline_nodes_doc_order").on(table.documentId, table.deletedAt, table.orderKey),
    index("idx_outline_nodes_parent").on(table.documentId, table.parentNodeId),
    index("idx_outline_nodes_mirror").on(table.mirrorOfNodeId),
    index("idx_outline_nodes_rollover").on(table.rolledOverToDocId),
    index("idx_outline_nodes_task_sched").on(table.deletedAt, table.checked, table.taskScheduledDate),
    index("idx_outline_nodes_source_doc").on(table.documentId, table.sourceDocId),
    index("idx_outline_nodes_source_hl").on(table.documentId, table.sourceHighlightId),
  ],
);
export const adeThreadBindings = sqliteTable(
  "ade_thread_bindings",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => outlineNodes.id, { onDelete: "set null" }),
    selectionAnchorJson: text("selection_anchor_json"),
    adeKind: text("ade_kind").notNull(),
    externalWorkspaceId: text("external_workspace_id"),
    externalThreadId: text("external_thread_id").notNull(),
    deepLink: text("deep_link"),
    title: text("title").notNull(),
    status: text("status", { enum: ADE_THREAD_STATUSES }).notNull().default("queued"),
    lastSummary: text("last_summary"),
    unreadResult: integer("unread_result", { mode: "boolean" }).notNull().default(false),
    lastSyncedAt: text("last_synced_at").notNull(),
    createdAt: text("created_at").notNull(),
    runningSince: text("running_since"),
    parentBindingId: text("parent_binding_id"),
    progressStepsJson: text("progress_steps_json"),
    pendingApprovalJson: text("pending_approval_json"),
    steeringQueueJson: text("steering_queue_json"),
  },
  (table) => [
    index("idx_ade_bindings_doc").on(table.workspaceId, table.documentId),
    index("idx_ade_bindings_status").on(table.workspaceId, table.status),
    uniqueIndex("idx_ade_bindings_external").on(
      table.workspaceId,
      table.adeKind,
      table.externalThreadId,
    ),
  ],
);
