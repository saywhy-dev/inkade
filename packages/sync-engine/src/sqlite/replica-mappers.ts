import {
  asDocumentId,
  asSpaceId,
  computeSyncEntityChecksum,
  isTrustTierScopedEntityType,
  SYNC_SCHEMA_VERSION,
  type ObjectQuerySortField,
  type OpenEntityType,
  type QueryCursorValue,
  type SyncChecksumBucket,
} from "@inkade/core";
import type {
  ReplicaQueryEntity,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import { isSqlitePlainRecord, parseJsonUnknown } from "./tx.ts";

export interface ReplicaEntityRow {
  readonly entity_key: string;
  readonly entity_type: OpenEntityType;
  readonly entity_id: string;
  readonly space_id: string | null;
  readonly scope_root_type: OpenEntityType | null;
  readonly scope_root_id: string | null;
  readonly sync_seq: number;
  readonly version: number | null;
  readonly updated_at: string;
  readonly data_json: string;
  readonly oversize: number;
  readonly content_sha256: string | null;
  readonly byte_size: number | null;
}

export interface ReplicaVersionRow {
  readonly sync_seq: number;
  readonly version: number | null;
}

export interface ReplicaChecksumRow {
  readonly entity_type: OpenEntityType;
  readonly entity_id: string;
  readonly sync_seq: number;
}

export interface SearchChunkRow {
  readonly generation: string;
  readonly seq: number;
  readonly chunk_index: number;
  readonly total_chunks: number;
  readonly data: string;
}

export const DEFAULT_REPLICA_META: ReplicaSyncMeta = {
  key: "primary",
  syncEpoch: null,
  lastSeq: 0,
  scopeHash: null,
  bootstrapComplete: false,
  bootstrapPhase: "idle",
  bootstrapStartSeq: null,
  bootstrapCursor: null,
  lastChecksumAt: null,
  lastPullAt: null,
  lastPushAt: null,
  serverInstanceId: null,
  protocolVersion: SYNC_SCHEMA_VERSION,
  workspaceSchemaVersion: null,
};

export function parseReplicaSyncMetaJson(rawJson: unknown): ReplicaSyncMeta | null {
  if (typeof rawJson !== "string") return null;
  const parsed = parseJsonUnknown(rawJson);
  if (!isSqlitePlainRecord(parsed)) return null;
  return parsed as unknown as ReplicaSyncMeta;
}

export const SELECT_REPLICA_ENTITY_COLUMNS = `entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
              sync_seq, version, updated_at, data_json, oversize, content_sha256, byte_size`;

export const UPSERT_REPLICA_ENTITY_SQL = `INSERT INTO local_replica_entities (
             entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
             sync_seq, version, updated_at, data_json, oversize, content_sha256, byte_size,
             trashed_at, status_id, project_id, due_date, scheduled_date, order_key, trust_tier, visibility,
             parent_id, title, summary, created_at, kind, doc_status, pinned, unread_agent_update, daily_date,
             milestone_id, parent_task_id, assignee_id, delegated_binding_id, priority,
             scheduled_end_date, completed_at, canceled_at, source_kind, task_key, description_text
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
             oversize = excluded.oversize,
             content_sha256 = excluded.content_sha256,
             byte_size = excluded.byte_size,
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

export function makeReplicaEntityKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function readBoolAsInt(record: Record<string, unknown>, key: string): number {
  const val = record[key];
  return val === true || val === 1 ? 1 : 0;
}

export function buildReplicaEntityUpsertParams(
  entityKey: string,
  entry: ReplicaQueryEntity,
): unknown[] {
  const data = isSqlitePlainRecord(entry.data) ? entry.data : {};
  const trustTier =
    readStringField(data, "trustTier") ??
    (isTrustTierScopedEntityType(entry.entityType) ? "owner_authored" : null);
  const visibility = readStringField(data, "visibility") ?? "user";
  const title = readStringField(data, "title") ?? readStringField(data, "name") ?? "";
  const summary = readStringField(data, "summary") ?? readStringField(data, "excerpt");
  const createdAt = readStringField(data, "createdAt") ?? entry.updatedAt;
  return [
    entityKey,
    entry.entityType,
    entry.entityId,
    entry.spaceId,
    entry.scopeRootType,
    entry.scopeRootId,
    entry.syncSeq,
    entry.version,
    entry.updatedAt,
    JSON.stringify(entry.data),
    entry.oversize === true ? 1 : 0,
    entry.contentSha256 ?? null,
    entry.byteSize ?? null,
    readStringField(data, "trashedAt"),
    readStringField(data, "statusId"),
    readStringField(data, "projectId"),
    readStringField(data, "dueDate"),
    readStringField(data, "scheduledDate"),
    readStringField(data, "orderKey"),
    trustTier,
    visibility,
    readStringField(data, "parentId"),
    title,
    summary,
    createdAt,
    readStringField(data, "kind"),
    readStringField(data, "docStatus"),
    readBoolAsInt(data, "pinned"),
    readBoolAsInt(data, "unreadAgentUpdate"),
    readStringField(data, "dailyDate"),
    readStringField(data, "milestoneId"),
    readStringField(data, "parentTaskId"),
    readStringField(data, "assigneeId"),
    readStringField(data, "delegatedBindingId"),
    readStringField(data, "priority"),
    readStringField(data, "scheduledEndDate"),
    readStringField(data, "completedAt"),
    readStringField(data, "canceledAt"),
    readStringField(data, "sourceKind"),
    readStringField(data, "taskKey"),
    readStringField(data, "descriptionText"),
  ];
}

export function mapReplicaEntityRow<T>(row: ReplicaEntityRow): StoredSyncEntity<T> {
  return {
    key: row.entity_key,
    entityType: row.entity_type,
    entityId: row.entity_id,
    spaceId: row.space_id !== null ? asSpaceId(row.space_id) : null,
    scopeRootType: row.scope_root_type,
    scopeRootId: row.scope_root_id,
    syncSeq: Number(row.sync_seq),
    version: row.version !== null ? Number(row.version) : null,
    updatedAt: row.updated_at,
    data: parseJsonUnknown(row.data_json) as T,
    ...(row.oversize !== 0 ? { oversize: true } : {}),
    ...(row.content_sha256 !== null ? { contentSha256: row.content_sha256 } : {}),
    ...(row.byte_size !== null ? { byteSize: Number(row.byte_size) } : {}),
  };
}

export function mapReplicaQueryEntityRow(row: ReplicaEntityRow): ReplicaQueryEntity {
  return {
    key: row.entity_key,
    entityType: row.entity_type,
    entityId: row.entity_id,
    spaceId: row.space_id !== null ? asSpaceId(row.space_id) : null,
    scopeRootType: row.scope_root_type,
    scopeRootId: row.scope_root_id,
    syncSeq: Number(row.sync_seq),
    version: row.version !== null ? Number(row.version) : null,
    updatedAt: row.updated_at,
    data: parseJsonUnknown(row.data_json),
    ...(row.oversize !== 0 ? { oversize: true } : {}),
    ...(row.content_sha256 !== null ? { contentSha256: row.content_sha256 } : {}),
    ...(row.byte_size !== null ? { byteSize: Number(row.byte_size) } : {}),
  };
}

export function readReplicaSortFieldValue(
  entity: ReplicaQueryEntity,
  field: ObjectQuerySortField,
): QueryCursorValue {
  const data = isSqlitePlainRecord(entity.data) ? entity.data : {};
  switch (field) {
    case "id":
      return entity.entityId;
    case "updated_at":
      return entity.updatedAt;
    case "created_at":
      return readStringField(data, "createdAt") ?? entity.updatedAt;
    case "title":
      return readStringField(data, "title") ?? readStringField(data, "name") ?? "";
    case "order_key":
      return readStringField(data, "orderKey");
    case "due_date":
      return readStringField(data, "dueDate");
    case "scheduled_date":
      return readStringField(data, "scheduledDate");
    case "pinned":
      return readBoolAsInt(data, "pinned");
    case "task_key":
      return readStringField(data, "taskKey");
  }
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" ? val : null;
}

function readStringArrayField(record: Record<string, unknown>, key: string): string[] {
  const val = record[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}

export function extractDocumentFtsPayload(entry: StoredSyncEntity): SyncSearchDocInput | null {
  if (!isSqlitePlainRecord(entry.data)) {
    return null;
  }
  const data = entry.data;
  const trashedAt = readStringField(data, "trashedAt");
  const visibility = readStringField(data, "visibility");
  if (trashedAt !== null || visibility === "system_hidden") {
    return null;
  }

  const spaceIdRaw = entry.spaceId ?? readStringField(data, "spaceId") ?? "";
  const title = readStringField(data, "title") ?? "";
  const contentText =
    readStringField(data, "contentText") ??
    readStringField(data, "contentMarkdown") ??
    readStringField(data, "excerpt") ??
    "";
  const tags = readStringArrayField(data, "tags");
  const updatedAt = entry.updatedAt || readStringField(data, "updatedAt") || "";

  return {
    id: asDocumentId(entry.entityId),
    spaceId: asSpaceId(spaceIdRaw || "spc_unknown"),
    title,
    contentText,
    tags,
    updatedAt,
  };
}

export function aggregateSqliteChecksumBuckets(
  rows: readonly ReplicaChecksumRow[],
): SyncChecksumBucket[] {
  const buckets = new Map<
    string,
    {
      readonly entityType: OpenEntityType;
      readonly bucket: number;
      count: number;
      hashHiSum: number;
      hashLoSum: number;
    }
  >();

  for (const row of rows) {
    const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(
      row.entity_id,
      Number(row.sync_seq),
    );
    const mapKey = `${row.entity_type}:${bucket}`;
    const acc = buckets.get(mapKey);
    if (acc) {
      acc.count += 1;
      acc.hashHiSum += hashHi;
      acc.hashLoSum += hashLo;
    } else {
      buckets.set(mapKey, {
        entityType: row.entity_type,
        bucket,
        count: 1,
        hashHiSum: hashHi,
        hashLoSum: hashLo,
      });
    }
  }

  return Array.from(buckets.values()).sort((a, b) => {
    const cmp = a.entityType.localeCompare(b.entityType);
    return cmp !== 0 ? cmp : a.bucket - b.bucket;
  });
}

export function assembleLoadedSearchChunks(
  rows: readonly SearchChunkRow[],
): {
  readonly generation: string;
  readonly seq: number;
  readonly chunks: readonly string[];
} | null {
  const first = rows[0];
  if (!first) return null;
  const expectedTotal = Number(first.total_chunks);
  if (expectedTotal <= 0 || rows.length !== expectedTotal) {
    return null;
  }

  const chunks: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (
      !row ||
      Number(row.chunk_index) !== i ||
      row.generation !== first.generation ||
      Number(row.seq) !== Number(first.seq)
    ) {
      return null;
    }
    chunks.push(row.data);
  }

  return {
    generation: first.generation,
    seq: Number(first.seq),
    chunks,
  };
}
