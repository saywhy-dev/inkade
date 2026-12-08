import {
  asDocumentId,
  asSpaceId,
  computeSyncEntityChecksum,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import type {
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import { isSqlitePlainRecord, parseJsonUnknown } from "./tx.ts";

export interface ReplicaEntityRow {
  readonly entity_key: string;
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly space_id: string | null;
  readonly document_id: string | null;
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
  readonly entity_type: SyncEntityType;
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
};

export const SELECT_REPLICA_ENTITY_COLUMNS = `entity_key, entity_type, entity_id, space_id, document_id, sync_seq,
              version, updated_at, data_json, oversize, content_sha256, byte_size`;

export const UPSERT_REPLICA_ENTITY_SQL = `INSERT INTO local_replica_entities (
             entity_key, entity_type, entity_id, space_id, document_id, sync_seq,
             version, updated_at, data_json, oversize, content_sha256, byte_size
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(entity_key) DO UPDATE SET
             entity_type = excluded.entity_type,
             entity_id = excluded.entity_id,
             space_id = excluded.space_id,
             document_id = excluded.document_id,
             sync_seq = excluded.sync_seq,
             version = excluded.version,
             updated_at = excluded.updated_at,
             data_json = excluded.data_json,
             oversize = excluded.oversize,
             content_sha256 = excluded.content_sha256,
             byte_size = excluded.byte_size`;

export const DELETE_SPACE_FTS_SQL = `DELETE FROM local_replica_fts
         WHERE space_id = ?
            OR doc_id IN (
              SELECT entity_id FROM local_replica_entities
              WHERE entity_type = 'document' AND space_id = ?
            )`;

export function makeReplicaEntityKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function buildReplicaEntityUpsertParams(
  entityKey: string,
  entry: StoredSyncEntity,
): unknown[] {
  return [
    entityKey,
    entry.entityType,
    entry.entityId,
    entry.spaceId,
    entry.documentId,
    entry.syncSeq,
    entry.version,
    entry.updatedAt,
    JSON.stringify(entry.data),
    entry.oversize === true ? 1 : 0,
    entry.contentSha256 ?? null,
    entry.byteSize ?? null,
  ];
}

export function mapReplicaEntityRow<T>(row: ReplicaEntityRow): StoredSyncEntity<T> {
  return {
    key: row.entity_key,
    entityType: row.entity_type,
    entityId: row.entity_id,
    spaceId: row.space_id !== null ? asSpaceId(row.space_id) : null,
    documentId: row.document_id !== null ? asDocumentId(row.document_id) : null,
    syncSeq: Number(row.sync_seq),
    version: row.version !== null ? Number(row.version) : null,
    updatedAt: row.updated_at,
    data: parseJsonUnknown(row.data_json) as T,
    ...(row.oversize !== 0 ? { oversize: true } : {}),
    ...(row.content_sha256 !== null ? { contentSha256: row.content_sha256 } : {}),
    ...(row.byte_size !== null ? { byteSize: Number(row.byte_size) } : {}),
  };
}

export function isStaleIncomingEntity(
  existing: { readonly version: number | null; readonly syncSeq: number },
  incoming: StoredSyncEntity,
): boolean {
  if (existing.version !== null && incoming.version !== null) {
    if (incoming.version < existing.version) {
      return true;
    }
    if (incoming.version === existing.version && incoming.syncSeq < existing.syncSeq) {
      return true;
    }
    return false;
  }
  return incoming.syncSeq < existing.syncSeq;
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
      readonly entityType: SyncEntityType;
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
