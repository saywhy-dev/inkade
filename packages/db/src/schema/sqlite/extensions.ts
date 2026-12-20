import {
  sqliteTable,
  index,
  integer,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { DOCUMENT_KINDS, PUBLIC_SITE_SOURCE_TYPES } from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { spaces } from "./documents.ts";

export const rssFeeds = sqliteTable(
  "rss_feeds",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    title: text("title").notNull(),
    targetSpaceId: text("target_space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    etag: text("etag"),
    lastModified: text("last_modified"),
    lastFetchedAt: text("last_fetched_at"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_rss_feeds_workspace_enabled").on(table.workspaceId, table.enabled)],
);

export const ingestWebhooks = sqliteTable(
  "ingest_webhooks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    targetSpaceId: text("target_space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    defaultKind: text("default_kind", { enum: DOCUMENT_KINDS.values }).notNull().default("clip"),
    tagsJson: text("tags_json").notNull().default("[]"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastUsedAt: text("last_used_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_ingest_webhooks_workspace").on(table.workspaceId, table.enabled)],
);

export const publicSites = sqliteTable(
  "public_sites",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle").notNull().default(""),
    sourceType: text("source_type", { enum: PUBLIC_SITE_SOURCE_TYPES.values }).notNull(),
    sourceId: text("source_id").notNull(),
    exposedFieldsJson: text("exposed_fields_json").notNull().default("[]"),
    enableRss: integer("enable_rss", { mode: "boolean" }).notNull().default(true),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_public_sites_slug").on(table.slug),
    index("idx_public_sites_workspace_updated").on(table.workspaceId, table.updatedAt),
  ],
);
