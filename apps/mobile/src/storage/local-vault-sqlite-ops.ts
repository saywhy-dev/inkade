import {
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  extractEntityPropertyIndexRows,
  ignoreExpectedError,
  isOpenEntityType,
  isPlainRecord,
  isValidPropertyDateString,
  PROPERTY_FIELD_TYPES,
  stripTagPrefix,
  type OpenEntityType,
} from "@inkade/core";
import { augmentTextForSqliteFts, type SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { readBoolInt, readStr, readStrOrEmpty } from "./local-vault-record-readers.ts";

export const LOCAL_VAULT_COMMIT_SEQ_META_KEY = "local_vault_commit_seq";
export const LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY = "local_vault_property_index_version";
export const LOCAL_VAULT_PROPERTY_INDEX_VERSION = "2";

const UPSERT_LOCAL_ENTITY_SQL = `INSERT INTO local_replica_entities (
  entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
  sync_seq, version, updated_at, data_json, oversize, content_sha256, byte_size,
  trashed_at, status_id, project_id, due_date, scheduled_date, order_key, trust_tier, visibility,
  parent_id, title, summary, created_at, kind, doc_status, pinned, unread_agent_update, daily_date,
  milestone_id, parent_task_id, assignee_id, delegated_binding_id, priority,
  scheduled_end_date, completed_at, canceled_at, source_kind, task_key, description_text
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(entity_key) DO UPDATE SET
  entity_type = excluded.entity_type,
  entity_id = excluded.entity_id,
  space_id = excluded.space_id,
  scope_root_type = excluded.scope_root_type,
  scope_root_id = excluded.scope_root_id,
  sync_seq = excluded.sync_seq,
  version = excluded.version,
  updated_at = excluded.updated_at,
  data_json = excluded.data_json,
  trashed_at = excluded.trashed_at,
  status_id = excluded.status_id,
  project_id = excluded.project_id,
  due_date = excluded.due_date,
  scheduled_date = excluded.scheduled_date,
  order_key = excluded.order_key,
  trust_tier = excluded.trust_tier,
  visibility = excluded.visibility,
  parent_id = excluded.parent_id,
  title = excluded.title,
  summary = excluded.summary,
  created_at = excluded.created_at,
  kind = excluded.kind,
  doc_status = excluded.doc_status,
  pinned = excluded.pinned,
  unread_agent_update = excluded.unread_agent_update,
  daily_date = excluded.daily_date,
  milestone_id = excluded.milestone_id,
  parent_task_id = excluded.parent_task_id,
  assignee_id = excluded.assignee_id,
  delegated_binding_id = excluded.delegated_binding_id,
  priority = excluded.priority,
  scheduled_end_date = excluded.scheduled_end_date,
  completed_at = excluded.completed_at,
  canceled_at = excluded.canceled_at,
  source_kind = excluded.source_kind,
  task_key = excluded.task_key,
  description_text = excluded.description_text`;

function makeEntityKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function readTagsFromData(data: Record<string, unknown>): string[] {
  const raw = data["tags"];
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = stripTagPrefix(item).trim().toLowerCase();
    if (cleaned.length > 0) unique.add(cleaned);
  }
  return [...unique];
}

export async function runInLocalVaultTx<T>(
  executor: SqliteExecutor,
  fn: (tx: SqliteExecutor) => Promise<T>,
): Promise<T> {
  if (typeof executor.transaction === "function") {
    return executor.transaction(fn);
  }
  await executor.exec("BEGIN IMMEDIATE");
  try {
    const result = await fn(executor);
    await executor.exec("COMMIT");
    return result;
  } catch (err) {
    await executor.exec("ROLLBACK");
    throw err;
  }
}

async function nextLocalCommitSeqInTx(tx: SqliteExecutor): Promise<number> {
  const row = await tx.get<{ readonly value_text?: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = ?",
    [LOCAL_VAULT_COMMIT_SEQ_META_KEY],
  );
  const current = row?.value_text ? Number.parseInt(row.value_text, 10) : 0;
  const next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
  await tx.run(
    "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
    [LOCAL_VAULT_COMMIT_SEQ_META_KEY, String(next)],
  );
  return next;
}

function extractPropsRecord(
  entityType: OpenEntityType,
  data: Record<string, unknown>,
): Record<string, unknown> | null {
  if (isPlainRecord(data["properties"])) {
    return data["properties"];
  }
  if (entityType.startsWith("custom:") && isPlainRecord(data["data"])) {
    return data["data"];
  }
  return null;
}

async function syncEntityTagsInTx(
  tx: SqliteExecutor,
  entityKey: string,
  entityType: OpenEntityType,
  entityId: string,
  tags: readonly string[],
): Promise<void> {
  await tx.run("DELETE FROM local_replica_tags WHERE source_entity_key = ?", [entityKey]);
  for (const tagKey of tags) {
    await tx.run(
      "INSERT OR REPLACE INTO local_replica_tags (entity_type, entity_id, tag_key, source_entity_key) VALUES (?, ?, ?, ?)",
      [entityType, entityId, tagKey, entityKey],
    );
  }
}

function scaleNumericPropertyWithCore(
  fieldKey: string,
  value: number,
  entityType: OpenEntityType,
  entityId: string,
  updatedAt: string,
): number | null {
  const rows = extractEntityPropertyIndexRows({
    workspaceId: asWorkspaceId("ws_replica"),
    spaceId: asSpaceId("spc_none"),
    entityType,
    entityId,
    schemaVersion: 1,
    updatedAt,
    properties: { [fieldKey]: value },
    fields: [
      {
        key: fieldKey,
        label: fieldKey,
        type: PROPERTY_FIELD_TYPES.byKey.Number,
        options: [],
        showInTable: true,
        showInCard: true,
        requiredByAgent: false,
      },
    ],
  });
  return rows[0]?.valueNumInt ?? null;
}

async function insertEntityPropertyIndexInTx(
  tx: SqliteExecutor,
  entityKey: string,
  entityType: OpenEntityType,
  entityId: string,
  spaceId: string | null,
  updatedAt: string,
  data: Record<string, unknown>,
): Promise<void> {
  const propsRaw = extractPropsRecord(entityType, data);
  if (!propsRaw) return;

  for (const [fieldKey, value] of Object.entries(propsRaw)) {
    const items: unknown[] = Array.isArray(value) ? (value as unknown[]) : [value];
    for (let idx = 0; idx < items.length; idx += 1) {
      const item: unknown = items[idx];
      if (item === null || item === undefined) continue;
      let valText: string | null = null;
      let valNumInt: number | null = null;
      let valDate: string | null = null;
      let valBool: number | null = null;
      if (typeof item === "boolean") {
        valBool = item ? 1 : 0;
      } else if (typeof item === "number") {
        valNumInt = scaleNumericPropertyWithCore(fieldKey, item, entityType, entityId, updatedAt);
        if (valNumInt === null) continue;
      } else if (typeof item === "string") {
        valText = item;
        const trimmed = item.trim();
        if (isValidPropertyDateString(trimmed)) {
          valDate = trimmed;
        }
      } else {
        valText = JSON.stringify(item);
      }
      await tx.run(
        `INSERT INTO local_replica_property_index (
          entity_key, entity_type, entity_id, space_id, field_key, value_index,
          value_text, value_num_int, value_date, value_bool, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [entityKey, entityType, entityId, spaceId, fieldKey, idx, valText, valNumInt, valDate, valBool, updatedAt],
      );
    }
  }
}

async function syncEntityPropertyIndexInTx(
  tx: SqliteExecutor,
  entityKey: string,
  entityType: OpenEntityType,
  entityId: string,
  spaceId: string | null,
  updatedAt: string,
  data: Record<string, unknown>,
): Promise<void> {
  await tx.run("DELETE FROM local_replica_property_index WHERE entity_key = ?", [entityKey]);
  await insertEntityPropertyIndexInTx(tx, entityKey, entityType, entityId, spaceId, updatedAt, data);
}

function parsePlainRecordJson(rawJson: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    return isPlainRecord(parsed) ? parsed : null;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

/**
 * Rebuilds `local_replica_property_index` once in a single transaction using an orthogonal
 * version marker in `local_outbox_meta` (never touching `MOBILE_SYNC_SCHEMA_CONTRACT_KEY`).
 * Returns `true` when rebuilt, `false` when already at the target version (0 writes).
 */
export async function rebuildLocalVaultPropertyIndexIfNeeded(
  executor: SqliteExecutor,
): Promise<boolean> {
  return runInLocalVaultTx(executor, async (tx) => {
    const versionRow = await tx.get<{ readonly value_text?: string }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = ?",
      [LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY],
    );
    if (versionRow?.value_text === LOCAL_VAULT_PROPERTY_INDEX_VERSION) {
      return false;
    }
    await tx.run("DELETE FROM local_replica_property_index");
    const entityRows = await tx.all<{
      readonly entity_key: string;
      readonly entity_type: string;
      readonly entity_id: string;
      readonly space_id: string | null;
      readonly updated_at: string;
      readonly data_json: string;
    }>(
      "SELECT entity_key, entity_type, entity_id, space_id, updated_at, data_json FROM local_replica_entities",
    );
    for (const row of entityRows) {
      if (!isOpenEntityType(row.entity_type)) continue;
      const parsed = parsePlainRecordJson(row.data_json);
      if (!parsed) continue;
      await insertEntityPropertyIndexInTx(
        tx,
        row.entity_key,
        row.entity_type,
        row.entity_id,
        row.space_id,
        row.updated_at,
        parsed,
      );
    }
    await tx.run(
      "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
      [LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY, LOCAL_VAULT_PROPERTY_INDEX_VERSION],
    );
    return true;
  });
}

export async function upsertLocalEntityRowInTx(
  tx: SqliteExecutor,
  input: {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
    readonly spaceId: string | null;
    readonly scopeRootType: OpenEntityType | null;
    readonly scopeRootId: string | null;
    readonly version: number;
    readonly updatedAt: string;
    readonly data: Record<string, unknown>;
  },
): Promise<number> {
  const seq = await nextLocalCommitSeqInTx(tx);
  const entityKey = makeEntityKey(input.entityType, input.entityId);
  const d = input.data;
  const title = readStr(d, "title") ?? readStrOrEmpty(d, "name");
  const summary = readStr(d, "summary") ?? readStr(d, "excerpt");
  const createdAt = readStr(d, "createdAt") ?? input.updatedAt;
  const trustTier = readStr(d, "trustTier") ?? "owner_authored";
  const visibility = readStr(d, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User;

  await tx.run(UPSERT_LOCAL_ENTITY_SQL, [
    entityKey,
    input.entityType,
    input.entityId,
    input.spaceId,
    input.scopeRootType,
    input.scopeRootId,
    seq,
    input.version,
    input.updatedAt,
    JSON.stringify(d),
    readStr(d, "trashedAt"),
    readStr(d, "statusId"),
    readStr(d, "projectId"),
    readStr(d, "dueDate"),
    readStr(d, "scheduledDate"),
    readStr(d, "orderKey"),
    trustTier,
    visibility,
    readStr(d, "parentId"),
    title,
    summary,
    createdAt,
    readStr(d, "kind"),
    readStr(d, "docStatus"),
    readBoolInt(d, "pinned"),
    readBoolInt(d, "unreadAgentUpdate"),
    readStr(d, "dailyDate"),
    readStr(d, "milestoneId"),
    readStr(d, "parentTaskId"),
    readStr(d, "assigneeId"),
    readStr(d, "delegatedBindingId"),
    readStr(d, "priority"),
    readStr(d, "scheduledEndDate"),
    readStr(d, "completedAt"),
    readStr(d, "canceledAt"),
    readStr(d, "sourceKind"),
    readStr(d, "taskKey"),
    readStr(d, "descriptionText"),
  ]);

  await syncEntityTagsInTx(tx, entityKey, input.entityType, input.entityId, readTagsFromData(d));
  await syncEntityPropertyIndexInTx(
    tx,
    entityKey,
    input.entityType,
    input.entityId,
    input.spaceId,
    input.updatedAt,
    d,
  );
  return seq;
}

export async function deleteDocumentFtsInTx(tx: SqliteExecutor, docId: string): Promise<void> {
  const mapped = await tx.get<{ readonly fts_rowid: number }>(
    "SELECT fts_rowid FROM local_replica_fts_rowid_map WHERE doc_id = ?",
    [docId],
  );
  if (mapped) {
    await tx.run("DELETE FROM local_replica_fts WHERE rowid = ?", [mapped.fts_rowid]);
    await tx.run("DELETE FROM local_replica_fts_rowid_map WHERE doc_id = ?", [docId]);
  }
}

async function upsertDocumentFtsInTx(
  tx: SqliteExecutor,
  doc: {
    readonly id: string;
    readonly spaceId: string;
    readonly updatedAt: string;
    readonly title: string;
    readonly tags: readonly string[];
    readonly body: string;
    readonly trashedAt: string | null;
    readonly visibility: string;
  },
): Promise<void> {
  await deleteDocumentFtsInTx(tx, doc.id);
  if (doc.trashedAt !== null || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
    return;
  }
  const titleAug = augmentTextForSqliteFts(doc.title);
  const tagsAug = augmentTextForSqliteFts(doc.tags.join(" "));
  const bodyAug = augmentTextForSqliteFts(doc.body);
  const inserted = await tx.run(
    "INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body) VALUES (?, ?, ?, ?, ?, ?)",
    [doc.id, doc.spaceId, doc.updatedAt, titleAug, tagsAug, bodyAug],
  );
  await tx.run(
    "INSERT OR REPLACE INTO local_replica_fts_rowid_map (doc_id, fts_rowid) VALUES (?, ?)",
    [doc.id, inserted.lastInsertRowid],
  );
}

async function collectOutlineTextInTx(
  tx: SqliteExecutor,
  documentId: string,
): Promise<string> {
  const rows = await tx.all<{ readonly data_json: string }>(
    "SELECT data_json FROM local_replica_entities WHERE entity_type = ? AND scope_root_id = ?",
    [CORE_ENTITY_TYPES.byKey.OutlineNode, documentId],
  );
  const parts: string[] = [];
  for (const row of rows) {
    const parsed = parsePlainRecordJson(row.data_json);
    if (!parsed) continue;
    if (parsed["deletedAt"] !== null && parsed["deletedAt"] !== undefined) continue;
    const content = readStr(parsed, "contentMarkdown") ?? readStrOrEmpty(parsed, "contentText");
    if (content.trim().length > 0) parts.push(content);
    const note = readStrOrEmpty(parsed, "noteMarkdown");
    if (note.trim().length > 0) parts.push(note);
  }
  return parts.join("\n");
}

/**
 * Rebuilds a document's FTS5 row from its latest data record plus any active outline node text (`DUP-5`).
 */
export async function refreshDocumentFtsInTx(
  tx: SqliteExecutor,
  documentId: string,
  docData: Record<string, unknown>,
  spaceId: string | null,
  updatedAt: string,
): Promise<void> {
  const outlineText =
    readStr(docData, "kind") === DOCUMENT_KINDS.byKey.Outline
      ? await collectOutlineTextInTx(tx, documentId)
      : "";
  const baseBody = readStr(docData, "contentText") ?? readStrOrEmpty(docData, "contentMarkdown");
  await upsertDocumentFtsInTx(tx, {
    id: documentId,
    spaceId: spaceId ?? "spc_unknown",
    updatedAt,
    title: readStrOrEmpty(docData, "title"),
    tags: readTagsFromData(docData),
    body: outlineText ? `${baseBody}\n${outlineText}` : baseBody,
    trashedAt: readStr(docData, "trashedAt"),
    visibility: readStr(docData, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User,
  });
}

export type LocalVaultCorruptEntityReason = "json_parse_failed" | "non_object_json";

export class LocalVaultCorruptEntityError extends Error {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly reason: LocalVaultCorruptEntityReason;

  constructor(
    entityType: OpenEntityType,
    entityId: string,
    reason: LocalVaultCorruptEntityReason,
    options?: { readonly cause?: unknown },
  ) {
    super(
      `Local vault entity ${entityType}:${entityId} is corrupt (${reason})`,
      options && "cause" in options ? { cause: options.cause } : undefined,
    );
    this.name = "LocalVaultCorruptEntityError";
    this.entityType = entityType;
    this.entityId = entityId;
    this.reason = reason;
  }
}

export async function readExistingVersionInTx(
  tx: SqliteExecutor,
  entityType: OpenEntityType,
  entityId: string,
): Promise<{ readonly version: number; readonly data: Record<string, unknown> } | null> {
  const row = await tx.get<{ readonly version: number | null; readonly data_json: string }>(
    "SELECT version, data_json FROM local_replica_entities WHERE entity_key = ?",
    [makeEntityKey(entityType, entityId)],
  );
  if (!row) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.data_json) as unknown;
  } catch (error) {
    throw new LocalVaultCorruptEntityError(entityType, entityId, "json_parse_failed", {
      cause: error,
    });
  }
  if (!isPlainRecord(parsed)) {
    throw new LocalVaultCorruptEntityError(entityType, entityId, "non_object_json");
  }
  return {
    version: row.version !== null ? Number(row.version) : 0,
    data: parsed,
  };
}

export async function deleteEntityRowsInTx(
  tx: SqliteExecutor,
  entityType: OpenEntityType,
  entityId: string,
): Promise<void> {
  const key = makeEntityKey(entityType, entityId);
  await tx.run("DELETE FROM local_replica_tags WHERE source_entity_key = ?", [key]);
  await tx.run("DELETE FROM local_replica_property_index WHERE entity_key = ?", [key]);
  await tx.run("DELETE FROM local_replica_entities WHERE entity_key = ?", [key]);
}
