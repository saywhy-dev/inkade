import { sql } from "drizzle-orm";
import {
  sqliteTable,
  check,
  index,
  integer,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  AUDIT_DECISIONS,
  AUDIT_PRINCIPAL_KINDS,
  AUDIT_TRANSPORTS,
  AUDIT_UNDO_PAYLOAD_MAX_BYTES,
  CONTENT_TRUST_TIERS,
  EXECUTION_MODES,
  MUTATION_BATCH_STATUSES,
  SYNC_CHANGELOG_OPS,
  SYNC_MUTATION_STATUSES,
  type OpenEntityType,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { documents } from "./documents.ts";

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

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    principalKind: text("principal_kind", { enum: AUDIT_PRINCIPAL_KINDS }).notNull(),
    tokenId: text("token_id"),
    tokenName: text("token_name"),
    transport: text("transport", { enum: AUDIT_TRANSPORTS }).notNull(),
    action: text("action").notNull(),
    resource: text("resource").notNull(),
    spaceId: text("space_id"),
    documentId: text("document_id"),
    entityType: text("entity_type").$type<OpenEntityType>(),
    entityId: text("entity_id"),
    entityVersionBefore: integer("entity_version_before"),
    entityVersionAfter: integer("entity_version_after"),
    decision: text("decision", { enum: AUDIT_DECISIONS }).notNull(),
    reason: text("reason"),
    summary: text("summary"),
    createdAt: text("created_at").notNull(),
    beforeRevisionId: text("before_revision_id"),
    afterRevisionId: text("after_revision_id"),
    diffPreviewJson: text("diff_preview_json"),
    reversible: integer("reversible", { mode: "boolean" }).notNull().default(false),
    irreversibleReason: text("irreversible_reason"),
    batchId: text("batch_id"),
    executionMode: text("execution_mode", { enum: EXECUTION_MODES }).notNull().default("autonomous"),
    reversedByAuditId: text("reversed_by_audit_id"),
    undoPayloadJson: text("undo_payload_json"),
  },
  (table) => [
    check(
      "chk_audit_logs_undo_payload_size",
      sql`undo_payload_json IS NULL OR length(undo_payload_json) <= ${sql.raw(String(AUDIT_UNDO_PAYLOAD_MAX_BYTES))}`,
    ),
    index("idx_audit_logs_workspace_created").on(table.workspaceId, table.createdAt),
    index("idx_audit_logs_token").on(table.workspaceId, table.tokenId),
    index("idx_audit_logs_document").on(table.workspaceId, table.documentId, table.createdAt),
    index("idx_audit_logs_entity").on(
      table.workspaceId,
      table.entityType,
      table.entityId,
      table.createdAt,
    ),
    index("idx_audit_logs_workspace_batch").on(table.workspaceId, table.batchId, table.createdAt),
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
  schemaVersion: integer("schema_version").notNull().default(1),
  updatedAt: text("updated_at").notNull(),
});

export const syncChangelog = sqliteTable(
  "sync_changelog",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entityId: text("entity_id").notNull(),
    syncSeq: integer("sync_seq").notNull(),
    scopeRootType: text("scope_root_type").$type<OpenEntityType>().notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    spaceId: text("space_id"),
    entitySubtype: text("entity_subtype"),
    visibility: text("visibility"),
    prevSpaceId: text("prev_space_id"),
    prevSpaceIdsJson: text("prev_space_ids_json"),
    prevSubtypesJson: text("prev_subtypes_json"),
    prevTagsJson: text("prev_tags_json"),
    prevTrustTiersJson: text("prev_trust_tiers_json"),
    op: text("op", { enum: SYNC_CHANGELOG_OPS }).notNull(),
    occurredAt: text("occurred_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.entityType, table.entityId] }),
    uniqueIndex("idx_sync_changelog_ws_seq").on(table.workspaceId, table.syncSeq),
    index("idx_sync_changelog_occurred").on(table.workspaceId, table.occurredAt),
    index("idx_sync_changelog_scope_root").on(
      table.workspaceId,
      table.scopeRootType,
      table.scopeRootId,
    ),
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
    principalKey: text("principal_key").notNull(),
    deviceClientId: text("device_client_id").notNull(),
    scopeHash: text("scope_hash").notNull(),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    clientEntityId: text("client_entity_id").notNull(),
    canonicalEntityId: text("canonical_entity_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.principalKey,
        table.deviceClientId,
        table.scopeHash,
        table.entityType,
        table.clientEntityId,
      ],
    }),
  ],
);

export const syncEntityChecksums = sqliteTable(
  "sync_entity_checksums",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<OpenEntityType>().notNull(),
    entityId: text("entity_id").notNull(),
    scopeRootType: text("scope_root_type").$type<OpenEntityType>().notNull(),
    scopeRootId: text("scope_root_id").notNull(),
    spaceId: text("space_id"),
    entitySubtype: text("entity_subtype"),
    visibility: text("visibility"),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS }),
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
      table.entitySubtype,
      table.visibility,
    ),
    index("idx_sync_checksums_scope_root").on(
      table.workspaceId,
      table.scopeRootType,
      table.scopeRootId,
    ),
  ],
);
