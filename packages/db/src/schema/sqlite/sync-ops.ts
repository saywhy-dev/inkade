import {
  sqliteTable,
  index,
  integer,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  AUDIT_PRINCIPAL_KINDS,
  AUDIT_TRANSPORTS,
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_RUN_STATUSES,
  BRIEFING_TRIGGER_KINDS,
  BRIDGE_SESSION_STATUSES,
  EXECUTION_MODES,
  MUTATION_BATCH_STATUSES,
  SYNC_CHANGELOG_OPS,
  SYNC_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
  WAKE_DELIVERY_STATUSES,
  WAKE_REASONS,
  WAKE_SENDER_KINDS,
} from "@inkade/core";
import { workspaces, spaces, apiTokens } from "./workspace-auth.ts";
import { documents, adeThreadBindings } from "./documents.ts";

export const documentYjsStates = sqliteTable(
  "document_yjs_states",
  {
    documentId: text("document_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    stateBase64: text("state_base64").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_document_yjs_states_workspace").on(table.workspaceId)],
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
    executionPath: text("execution_path", { enum: BRIEFING_EXECUTION_PATHS })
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
    promptTemplate: text("prompt_template").notNull(),
    sourcesJson: text("sources_json").notNull().default("{}"),
    targetJson: text("target_json").notNull().default("{}"),
    // Audit hardening: who created the job and the scope it was created under (read-only metadata).
    createdByTokenId: text("created_by_token_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    creatorScopeJson: text("creator_scope_json"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastRunAt: text("last_run_at"),
    lastStatus: text("last_status", { enum: BRIEFING_RUN_STATUSES }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_agent_briefing_jobs_workspace_enabled").on(table.workspaceId, table.enabled),
  ],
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
    triggerKind: text("trigger_kind", { enum: BRIEFING_TRIGGER_KINDS }).notNull().default("schedule"),
    status: text("status", { enum: BRIEFING_RUN_STATUSES }).notNull(),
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
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    targetAdeKind: text("target_ade_kind"),
    targetExternalThreadId: text("target_external_thread_id"),
    targetWorkspacePath: text("target_workspace_path"),
    targetTokenId: text("target_token_id").references(() => apiTokens.id, {
      onDelete: "set null",
    }),
    senderKind: text("sender_kind", { enum: WAKE_SENDER_KINDS }).notNull(),
    senderName: text("sender_name").notNull(),
    reason: text("reason", { enum: WAKE_REASONS }).notNull(),
    summary: text("summary").notNull(),
    formattedPromptText: text("formatted_prompt_text").notNull(),
    sourcePayloadJson: text("source_payload_json").notNull(),
    deliveryStatus: text("delivery_status", { enum: WAKE_DELIVERY_STATUSES }).notNull().default("pending"),
    dedupeKey: text("dedupe_key"),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    deliveredAt: text("delivered_at"),
    ackedAt: text("acked_at"),
  },
  (table) => [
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
    index("idx_thread_wake_events_doc").on(
      table.workspaceId,
      table.documentId,
      table.deliveryStatus,
    ),
    index("idx_thread_wake_events_dedupe").on(
      table.workspaceId,
      table.dedupeKey,
      table.createdAt,
    ),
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
    status: text("status", { enum: BRIDGE_SESSION_STATUSES }).notNull().default("online"),
    lastSeenAt: text("last_seen_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_bridge_sessions_unique").on(
      table.workspaceId,
      table.harnessName,
      table.externalThreadId,
    ),
    index("idx_bridge_sessions_ws_status").on(
      table.workspaceId,
      table.status,
      table.lastSeenAt,
    ),
  ],
);
export const mutationBatches = sqliteTable(
  "mutation_batches",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    principalKind: text("principal_kind", { enum: AUDIT_PRINCIPAL_KINDS }).notNull(),
    tokenId: text("token_id"),
    tokenName: text("token_name"),
    transport: text("transport", { enum: AUDIT_TRANSPORTS }).notNull(),
    executionMode: text("execution_mode", { enum: EXECUTION_MODES }).notNull().default("autonomous"),
    summary: text("summary"),
    status: text("status", { enum: MUTATION_BATCH_STATUSES }).notNull().default("active"),
    reversedByAuditId: text("reversed_by_audit_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_mutation_batches_workspace_created").on(table.workspaceId, table.createdAt)],
);
export const syncWorkspaceState = sqliteTable("sync_workspace_state", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  syncEpoch: text("sync_epoch").notNull(),
  currentSeq: integer("current_seq").notNull().default(0),
  minRetainedSeq: integer("min_retained_seq").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});
export const syncChangelog = sqliteTable(
  "sync_changelog",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type", { enum: SYNC_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    syncSeq: integer("sync_seq").notNull(),
    spaceId: text("space_id"),
    /** Space observed before this changelog row overwrote the checksum snapshot. */
    prevSpaceId: text("prev_space_id"),
    /** Cumulative JSON array of every space this entity has ever occupied (A->B->C revocation). */
    prevSpaceIdsJson: text("prev_space_ids_json"),
    /** Document kind the scoped token could have observed before the latest change. */
    prevKind: text("prev_kind"),
    /** Cumulative JSON array of tags the document ever carried (scoped tag tombstone safety). */
    prevTagsJson: text("prev_tags_json"),
    op: text("op", { enum: SYNC_CHANGELOG_OPS }).notNull(),
    occurredAt: text("occurred_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.entityType, table.entityId] }),
    uniqueIndex("idx_sync_changelog_ws_seq").on(table.workspaceId, table.syncSeq),
    index("idx_sync_changelog_occurred").on(table.workspaceId, table.occurredAt),
  ],
);
export const syncAppliedMutations = sqliteTable(
  "sync_applied_mutations",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    mutationId: text("mutation_id").notNull(),
    clientSeq: integer("client_seq").notNull(),
    status: text("status", { enum: SYNC_MUTATION_STATUSES }).notNull(),
    resultJson: text("result_json").notNull(),
    appliedAt: text("applied_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.clientId, table.mutationId] }),
    index("idx_sync_applied_mutations_at").on(table.workspaceId, table.appliedAt),
  ],
);
export const syncClientIdAliases = sqliteTable(
  "sync_client_id_aliases",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    entityType: text("entity_type", { enum: SYNC_ENTITY_TYPES }).notNull(),
    clientEntityId: text("client_entity_id").notNull(),
    canonicalEntityId: text("canonical_entity_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.clientId, table.entityType, table.clientEntityId],
    }),
  ],
);
export const syncEntityChecksums = sqliteTable(
  "sync_entity_checksums",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type", { enum: SYNC_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    documentId: text("document_id"),
    spaceId: text("space_id"),
    kind: text("kind"),
    visibility: text("visibility"),
    bucket: integer("bucket").notNull(),
    entitySeq: integer("entity_seq").notNull(),
    hashHi: integer("hash_hi").notNull(),
    hashLo: integer("hash_lo").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.entityType, table.entityId] }),
    index("idx_sync_checksums_scope_bucket").on(
      table.workspaceId,
      table.entityType,
      table.bucket,
      table.spaceId,
      table.kind,
      table.visibility,
    ),
    index("idx_sync_checksums_doc").on(table.workspaceId, table.documentId),
  ],
);
