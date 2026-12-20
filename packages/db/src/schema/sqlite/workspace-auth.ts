import {
  sqliteTable,
  index,
  integer,
  primaryKey,
  real,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  AI_PROVIDER_PRESETS,
  EMBEDDING_PROVIDER_PRESETS,
  PROJECT_SCOPE_RULE_MATCH_TYPES,
  WORKSPACE_ROLES,
} from "@inkade/core";

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  ownerUserId: text("owner_user_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    scopeJson: text("scope_json").notNull(),
    issuerRef: text("issuer_ref"),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    lastUsedAt: text("last_used_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_api_tokens_workspace").on(table.workspaceId)],
);

export const projectScopeRules = sqliteTable(
  "project_scope_rules",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    matchType: text("match_type", { enum: PROJECT_SCOPE_RULE_MATCH_TYPES.values }).notNull(),
    pattern: text("pattern").notNull(),
    writableSpaceIdsJson: text("writable_space_ids_json").notNull(),
    readonlySpaceIdsJson: text("readonly_space_ids_json").notNull(),
    defaultInboxSpaceId: text("default_inbox_space_id"),
    defaultResearchSpaceId: text("default_research_space_id"),
    extraInstructions: text("extra_instructions"),
    priority: integer("priority").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_project_scope_rules_workspace").on(table.workspaceId, table.priority)],
);

export const userPreferences = sqliteTable(
  "user_preferences",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    principalKey: text("principal_key").notNull(),
    prefsJson: text("prefs_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.principalKey] })],
);

export const aiSettings = sqliteTable("ai_settings", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  provider: text("provider", { enum: AI_PROVIDER_PRESETS.values }).notNull().default("openai"),
  baseUrl: text("base_url").notNull().default("https://api.openai.com/v1"),
  model: text("model").notNull().default("gpt-4o-mini"),
  apiKey: text("api_key").notNull().default(""),
  temperature: real("temperature").notNull().default(0.3),
  embeddingProvider: text("embedding_provider", { enum: EMBEDDING_PROVIDER_PRESETS.values })
    .notNull()
    .default("local"),
  embeddingBaseUrl: text("embedding_base_url").notNull().default(""),
  embeddingModel: text("embedding_model").notNull().default("local-ngram-128"),
  embeddingApiKey: text("embedding_api_key").notNull().default(""),
  updatedAt: text("updated_at").notNull(),
});

export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    role: text("role", { enum: WORKSPACE_ROLES.values }).notNull().default("editor"),
    joinedAt: text("joined_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index("idx_workspace_members_user").on(table.userId, table.workspaceId),
  ],
);

export const workspaceInvitations = sqliteTable(
  "workspace_invitations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role", { enum: WORKSPACE_ROLES.values }).notNull().default("editor"),
    tokenHash: text("token_hash").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    invitedByUserId: text("invited_by_user_id").notNull(),
    expiresAt: text("expires_at").notNull(),
    acceptedAt: text("accepted_at"),
    acceptedByUserId: text("accepted_by_user_id"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_workspace_invitations_ws").on(table.workspaceId, table.createdAt)],
);

export const idempotencyKeys = sqliteTable(
  "idempotency_keys",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    principalId: text("principal_id").notNull(),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash"),
    resourceId: text("resource_id"),
    responseJson: text("response_json"),
    status: text("status").notNull().default("pending"),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    pendingExpiresAt: text("pending_expires_at"),
    claimToken: text("claim_token"),
  },
  (table) => [
    uniqueIndex("idempotency_keys_scope_unique").on(
      table.workspaceId,
      table.principalId,
      table.scope,
      table.key,
    ),
    index("idx_idempotency_keys_expires_at").on(table.expiresAt),
    index("idx_idempotency_keys_pending_expires_at").on(table.pendingExpiresAt),
  ],
);

export const workspaceTags = sqliteTable(
  "workspace_tags",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    tagKey: text("tag_key").notNull(),
    displayName: text("display_name").notNull(),
    color: text("color"),
    icon: text("icon"),
    description: text("description").notNull().default(""),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.tagKey] }),
    index("idx_workspace_tags_ws").on(table.workspaceId),
  ],
);
