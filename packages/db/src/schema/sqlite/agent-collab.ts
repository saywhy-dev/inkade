import { sql } from "drizzle-orm";
import {
  sqliteTable,
  check,
  foreignKey,
  index,
  integer,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_RUN_STATUSES,
  BRIEFING_TRIGGER_KINDS,
  BRIDGE_SESSION_STATUSES,
  COMMENT_ANCHOR_KINDS,
  COMMENT_AUTHOR_TYPES,
  COMMENT_COLORS,
  COMMENT_STATUSES,
  CONTENT_TRUST_TIERS,
  WAKE_DELIVERY_STATUSES,
  WAKE_REASONS,
  WAKE_SENDER_KINDS,
  type OpenEntityType,
} from "@inkade/core";
import { apiTokens, workspaces } from "./workspace-auth.ts";
import { documents, objects, spaces } from "./documents.ts";

export const adeThreadBindings = sqliteTable(
  "ade_thread_bindings",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    targetType: text("target_type").$type<OpenEntityType>().notNull(),
    targetId: text("target_id").notNull(),
    anchorJson: text("anchor_json"),
    adeKind: text("ade_kind").notNull(),
    externalWorkspaceId: text("external_workspace_id"),
    externalThreadId: text("external_thread_id").notNull(),
    deepLink: text("deep_link"),
    title: text("title").notNull(),
    status: text("status", { enum: ADE_THREAD_STATUSES.values }).notNull().default("queued"),
    lastSummary: text("last_summary"),
    unreadResult: integer("unread_result", { mode: "boolean" }).notNull().default(false),
    lastSyncedAt: text("last_synced_at").notNull(),
    createdAt: text("created_at").notNull(),
    createdByTokenId: text("created_by_token_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    runningSince: text("running_since"),
    parentBindingId: text("parent_binding_id"),
    progressStepsJson: text("progress_steps_json"),
    activitiesJson: text("activities_json").notNull().default("[]"),
    pendingApprovalJson: text("pending_approval_json"),
    steeringQueueJson: text("steering_queue_json"),
    lastAckAt: text("last_ack_at"),
    cancelRequestedAt: text("cancel_requested_at"),
    leaseExpiresAt: text("lease_expires_at"),
    releasedAt: text("released_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_ade_bindings_root",
      columns: [table.targetType, table.targetId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    index("idx_ade_bindings_target").on(table.workspaceId, table.targetType, table.targetId),
    index("idx_ade_bindings_status").on(table.workspaceId, table.status),
    index("idx_ade_bindings_lease").on(table.workspaceId, table.leaseExpiresAt, table.releasedAt),
    uniqueIndex("idx_ade_bindings_external")
      .on(table.workspaceId, table.adeKind, table.externalThreadId)
      .where(sql`released_at IS NULL`),
  ],
);

export const threadWakeEvents = sqliteTable(
  "thread_wake_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    bindingId: text("binding_id").references(() => adeThreadBindings.id, {
      onDelete: "set null",
    }),
    targetType: text("target_type").$type<OpenEntityType>().notNull(),
    targetId: text("target_id").notNull(),
    targetTitle: text("target_title").notNull(),
    targetTrashedAt: text("target_trashed_at"),
    commentId: text("comment_id"),
    rootWakeId: text("root_wake_id"),
    hop: integer("hop").notNull().default(0),
    senderPrincipalId: text("sender_principal_id"),
    targetAdeKind: text("target_ade_kind"),
    targetExternalThreadId: text("target_external_thread_id"),
    targetWorkspacePath: text("target_workspace_path"),
    targetTokenId: text("target_token_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    senderKind: text("sender_kind", { enum: WAKE_SENDER_KINDS.values }).notNull().default("owner"),
    senderName: text("sender_name").notNull(),
    reason: text("reason", { enum: WAKE_REASONS.values }).notNull().default("comment_sent"),
    summary: text("summary").notNull(),
    formattedPromptText: text("formatted_prompt_text").notNull(),
    sourcePayloadJson: text("source_payload_json").notNull(),
    deliveryStatus: text("delivery_status", { enum: WAKE_DELIVERY_STATUSES.values })
      .notNull()
      .default("pending"),
    dedupeKey: text("dedupe_key"),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    deliveredAt: text("delivered_at"),
    ackedAt: text("acked_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_wake_events_root",
      columns: [table.targetType, table.targetId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    index("idx_thread_wake_events_ws_status").on(
      table.workspaceId,
      table.deliveryStatus,
      table.createdAt,
    ),
    index("idx_thread_wake_events_binding").on(
      table.workspaceId,
      table.bindingId,
      table.deliveryStatus,
    ),
    index("idx_thread_wake_events_ws_token_status").on(
      table.workspaceId,
      table.targetTokenId,
      table.deliveryStatus,
      table.createdAt,
    ),
    index("idx_thread_wake_events_target").on(
      table.workspaceId,
      table.targetExternalThreadId,
      table.deliveryStatus,
    ),
    index("idx_thread_wake_events_entity").on(
      table.workspaceId,
      table.targetType,
      table.targetId,
      table.deliveryStatus,
    ),
    index("idx_thread_wake_events_dedupe").on(table.workspaceId, table.dedupeKey, table.createdAt),
    index("idx_thread_wake_events_root_hop").on(table.workspaceId, table.rootWakeId, table.createdAt),
  ],
);

export const entityComments = sqliteTable(
  "entity_comments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    targetType: text("target_type").$type<OpenEntityType>().notNull(),
    targetId: text("target_id").notNull(),
    parentId: text("parent_id"),
    anchorKind: text("anchor_kind", { enum: COMMENT_ANCHOR_KINDS.values }).notNull().default("entity"),
    color: text("color", { enum: COMMENT_COLORS.values }).notNull().default("amber"),
    anchorJson: text("anchor_json"),
    bodyMarkdown: text("body_markdown").notNull().default(""),
    status: text("status", { enum: COMMENT_STATUSES.values }).notNull().default("open"),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS.values })
      .notNull()
      .default("owner_authored"),
    authorType: text("author_type", { enum: COMMENT_AUTHOR_TYPES.values }).notNull().default("human"),
    authorId: text("author_id"),
    authorName: text("author_name").notNull(),
    bindingId: text("binding_id").references(() => adeThreadBindings.id, { onDelete: "set null" }),
    wakeEventId: text("wake_event_id").references(() => threadWakeEvents.id, {
      onDelete: "set null",
    }),
    sentToAgentAt: text("sent_to_agent_at"),
    resolvedAt: text("resolved_at"),
    resolvedByType: text("resolved_by_type", { enum: ACTOR_TYPES.values }),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    foreignKey({
      name: "fk_entity_comments_root",
      columns: [table.targetType, table.targetId],
      foreignColumns: [objects.typeId, objects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "fk_entity_comments_parent",
      columns: [table.parentId],
      foreignColumns: [table.id],
    }).onDelete("cascade"),
    check(
      "chk_entity_comments_anchor_kind",
      sql`anchor_kind IN ('entity', 'text_quote', 'pdf_region')`,
    ),
    check("chk_entity_comments_status", sql`status IN ('open', 'resolved')`),
    check(
      "chk_entity_comments_trust_tier",
      sql`trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')`,
    ),
    index("idx_entity_comments_target").on(
      table.workspaceId,
      table.targetType,
      table.targetId,
      table.parentId,
      table.anchorKind,
      table.status,
      table.createdAt,
    ),
    index("idx_entity_comments_anchor").on(
      table.workspaceId,
      table.anchorKind,
      table.status,
      sql`${table.updatedAt} DESC`,
    ),
    index("idx_entity_comments_color").on(
      table.workspaceId,
      table.color,
      sql`${table.updatedAt} DESC`,
    ),
    index("idx_entity_comments_trust").on(table.workspaceId, table.trustTier),
  ],
);

export const bridgeSessions = sqliteTable(
  "bridge_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    harnessName: text("harness_name").notNull(),
    adeKind: text("ade_kind").notNull(),
    externalThreadId: text("external_thread_id").notNull(),
    workspacePath: text("workspace_path"),
    pid: integer("pid"),
    capabilitiesJson: text("capabilities_json").notNull().default("{}"),
    status: text("status", { enum: BRIDGE_SESSION_STATUSES.values }).notNull().default("online"),
    lastSeenAt: text("last_seen_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_bridge_sessions_unique").on(
      table.workspaceId,
      table.harnessName,
      table.externalThreadId,
    ),
    index("idx_bridge_sessions_ws_status").on(table.workspaceId, table.status, table.lastSeenAt),
  ],
);

export const agentBriefingJobs = sqliteTable(
  "agent_briefing_jobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    cronExpr: text("cron_expr").notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    executionPath: text("execution_path", { enum: BRIEFING_EXECUTION_PATHS.values })
      .notNull()
      .default("builtin_rag"),
    bindingId: text("binding_id").references(() => adeThreadBindings.id, {
      onDelete: "set null",
    }),
    tokenRuleId: text("token_rule_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    targetSpaceId: text("target_space_id").references(() => spaces.id, {
      onDelete: "set null",
    }),
    targetEntityType: text("target_entity_type").$type<OpenEntityType>(),
    targetEntityId: text("target_entity_id"),
    creatorPrincipalId: text("creator_principal_id"),
    promptTemplate: text("prompt_template").notNull(),
    sourcesJson: text("sources_json").notNull().default("{}"),
    targetJson: text("target_json").notNull().default("{}"),
    createdByTokenId: text("created_by_token_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    creatorScopeJson: text("creator_scope_json"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastRunAt: text("last_run_at"),
    lastStatus: text("last_status", { enum: BRIEFING_RUN_STATUSES.values }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_agent_briefing_jobs_workspace_enabled").on(table.workspaceId, table.enabled)],
);

export const agentBriefingRuns = sqliteTable(
  "agent_briefing_runs",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => agentBriefingJobs.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    triggerKind: text("trigger_kind", { enum: BRIEFING_TRIGGER_KINDS.values })
      .notNull()
      .default("schedule"),
    status: text("status", { enum: BRIEFING_RUN_STATUSES.values }).notNull(),
    batchId: text("batch_id"),
    documentId: text("document_id").references(() => documents.id, { onDelete: "set null" }),
    summary: text("summary"),
    citationsJson: text("citations_json").notNull().default("[]"),
    errorMessage: text("error_message"),
    dismissedAt: text("dismissed_at"),
    durationMs: integer("duration_ms"),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (table) => [
    index("idx_agent_briefing_runs_workspace_started").on(table.workspaceId, table.startedAt),
    index("idx_agent_briefing_runs_job_started").on(table.jobId, table.startedAt),
    index("idx_agent_briefing_runs_workspace_status").on(
      table.workspaceId,
      table.status,
      table.dismissedAt,
    ),
  ],
);
