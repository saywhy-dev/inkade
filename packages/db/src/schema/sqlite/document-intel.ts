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
  ASSET_KINDS,
  SAVED_VIEW_DISPLAY_MODES,
  type OpenEntityType,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { blobs, documents } from "./documents.ts";
import { entityChunks } from "./entities-kernel.ts";

export const chunkEmbeddings = sqliteTable(
  "chunk_embeddings",
  {
    chunkId: text("chunk_id")
      .notNull()
      .references(() => entityChunks.id, { onDelete: "cascade" }),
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
      .references(() => blobs.id, { onDelete: "cascade" }),
    // Nullable, but a hard delete of the companion document must cascade the asset row away:
    // a lingering `set null` row would keep pinning its attachment out of the orphan sweep forever.
    companionDocumentId: text("companion_document_id").references(() => documents.id, {
      onDelete: "cascade",
    }),
    assetKind: text("asset_kind", { enum: ASSET_KINDS.values }).notNull(),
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

export const savedViews = sqliteTable(
  "saved_views",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    targetEntityType: text("target_entity_type").$type<OpenEntityType>()
      .notNull()
      .default("document"),
    name: text("name").notNull(),
    icon: text("icon"),
    color: text("color"),
    filterJson: text("filter_json").notNull(),
    displayMode: text("display_mode", { enum: SAVED_VIEW_DISPLAY_MODES.values }).notNull().default("grid"),
    groupByField: text("group_by_field"),
    visibleColumnsJson: text("visible_columns_json"),
    columnWidthsJson: text("column_widths_json"),
    sortRulesJson: text("sort_rules_json"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_saved_views_workspace").on(table.workspaceId, table.sortOrder),
    index("idx_saved_views_ws_target").on(table.workspaceId, table.targetEntityType, table.sortOrder),
  ],
);
