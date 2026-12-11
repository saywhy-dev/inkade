import {
  sqliteTable,
  blob,
  index,
  integer,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ACTOR_TYPES,
  ASSET_KINDS,
  HIGHLIGHT_ANCHOR_KINDS,
  HIGHLIGHT_ANCHOR_STATUSES,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COMMENT_AUTHOR_TYPES,
  HIGHLIGHT_STATUSES,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { documents, adeThreadBindings, attachments } from "./documents.ts";
import { threadWakeEvents } from "./sync-ops.ts";

export const documentChunks = sqliteTable(
  "document_chunks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    docId: text("doc_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    headingPath: text("heading_path"),
    nodeId: text("node_id"),
    tokenCount: integer("token_count").notNull(),
    snippet: text("snippet").notNull().default(""),
    contentText: text("content_text").notNull(),
    contentHash: text("content_hash").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_document_chunks_workspace_doc").on(table.workspaceId, table.docId),
    uniqueIndex("idx_document_chunks_doc_idx").on(table.docId, table.chunkIndex),
  ],
);
export const chunkEmbeddings = sqliteTable(
  "chunk_embeddings",
  {
    chunkId: text("chunk_id")
      .notNull()
      .references(() => documentChunks.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    modelKey: text("model_key").notNull(),
    dimensions: integer("dimensions").notNull(),
    vectorBlob: blob("vector_blob", { mode: "buffer" }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chunkId, table.modelKey] }),
    index("idx_chunk_embeddings_workspace_model").on(table.workspaceId, table.modelKey),
  ],
);
export const contextPacks = sqliteTable(
  "context_packs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    rulesJson: text("rules_json").notNull().default("{}"),
    summaryOnlyDocIdsJson: text("summary_only_doc_ids_json").notNull().default("[]"),
    excludedDocIdsJson: text("excluded_doc_ids_json").notNull().default("[]"),
    maxTokens: integer("max_tokens").notNull().default(12000),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_context_packs_workspace_slug").on(table.workspaceId, table.slug),
    index("idx_context_packs_workspace_updated").on(table.workspaceId, table.updatedAt),
  ],
);
export const documentAssets = sqliteTable(
  "document_assets",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    attachmentId: text("attachment_id")
      .notNull()
      .references(() => attachments.id, { onDelete: "cascade" }),
    companionDocumentId: text("companion_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    assetKind: text("asset_kind", { enum: ASSET_KINDS }).notNull(),
    pageCount: integer("page_count").notNull().default(0),
    annotationsJson: text("annotations_json").notNull().default("[]"),
    extractedPagesJson: text("extracted_pages_json").notNull().default("[]"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_document_assets_workspace_doc").on(table.workspaceId, table.companionDocumentId),
    index("idx_document_assets_workspace_att").on(table.workspaceId, table.attachmentId),
  ],
);
export const documentArtifacts = sqliteTable(
  "document_artifacts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    htmlSource: text("html_source").notNull(),
    capabilitiesJson: text("capabilities_json").notNull().default("{}"),
    sourcesJson: text("sources_json").notNull().default("[]"),
    fallbackMarkdown: text("fallback_markdown").notNull(),
    heightPx: integer("height_px").notNull().default(420),
    sha256: text("sha256").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("idx_document_artifacts_ws_doc").on(
      table.workspaceId,
      table.documentId,
      table.deletedAt,
      table.updatedAt,
    ),
    index("idx_document_artifacts_ws_updated").on(table.workspaceId, table.updatedAt),
  ],
);
export const calendarSubscriptions = sqliteTable(
  "calendar_subscriptions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    color: text("color").notNull().default("#3b82f6"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    etag: text("etag"),
    lastModified: text("last_modified"),
    lastSyncedAt: text("last_synced_at"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_calendar_subscriptions_workspace").on(table.workspaceId, table.enabled)],
);
export const calendarEventsCache = sqliteTable(
  "calendar_events_cache",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => calendarSubscriptions.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    uid: text("uid").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    location: text("location"),
    startAt: text("start_at").notNull(),
    endAt: text("end_at").notNull(),
    allDay: integer("all_day", { mode: "boolean" }).notNull().default(false),
    timezone: text("timezone"),
    rrule: text("rrule"),
    exdatesJson: text("exdates_json").notNull().default("[]"),
    rawSummaryJson: text("raw_summary_json").notNull().default("{}"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_calendar_events_cache_sub_uid").on(table.subscriptionId, table.uid),
    index("idx_calendar_events_cache_workspace_range").on(
      table.workspaceId,
      table.startAt,
      table.endAt,
    ),
  ],
);
export const documentHighlights = sqliteTable(
  "document_highlights",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    anchorKind: text("anchor_kind", { enum: HIGHLIGHT_ANCHOR_KINDS })
      .notNull()
      .default("quote"),
    quote: text("quote").notNull(),
    prefixContext: text("prefix_context").notNull().default(""),
    suffixContext: text("suffix_context").notNull().default(""),
    color: text("color", { enum: HIGHLIGHT_COLORS }).notNull().default("amber"),
    noteMarkdown: text("note_markdown").notNull().default(""),
    bindingId: text("binding_id").references(() => adeThreadBindings.id, {
      onDelete: "set null",
    }),
    status: text("status", { enum: HIGHLIGHT_STATUSES }).notNull().default("open"),
    anchorStatus: text("anchor_status", { enum: HIGHLIGHT_ANCHOR_STATUSES })
      .notNull()
      .default("anchored"),
    resolvedAt: text("resolved_at"),
    resolvedByType: text("resolved_by_type", { enum: ACTOR_TYPES }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_document_highlights_doc").on(table.workspaceId, table.documentId),
    index("idx_document_highlights_doc_kind").on(table.documentId, table.anchorKind),
    index("idx_document_highlights_doc_status").on(
      table.workspaceId,
      table.documentId,
      table.status,
    ),
    index("idx_document_highlights_workspace_status_updated").on(
      table.workspaceId,
      table.status,
      table.updatedAt,
    ),
    index("idx_document_highlights_workspace_color_updated").on(
      table.workspaceId,
      table.color,
      table.updatedAt,
    ),
  ],
);
export const highlightComments = sqliteTable(
  "highlight_comments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    highlightId: text("highlight_id")
      .notNull()
      .references(() => documentHighlights.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    authorType: text("author_type", { enum: HIGHLIGHT_COMMENT_AUTHOR_TYPES }).notNull(),
    authorId: text("author_id"),
    authorName: text("author_name").notNull(),
    bodyMarkdown: text("body_markdown").notNull(),
    sentToAgentAt: text("sent_to_agent_at"),
    wakeEventId: text("wake_event_id").references(() => threadWakeEvents.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_highlight_comments_highlight").on(
      table.workspaceId,
      table.highlightId,
      table.createdAt,
    ),
    index("idx_highlight_comments_doc").on(
      table.workspaceId,
      table.documentId,
      table.createdAt,
    ),
  ],
);
