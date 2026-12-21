import { sha256Hex } from "@inkade/core/clipper-lite";
import {
  asAttachmentId,
  ignoreExpectedError,
  isNonEmptyStringPure,
  isNonNegSafeIntPure,
  isNullableStringPure,
  type StorageMigrationCounts,
} from "@inkade/core/worker-safe";
import type { ExternalBlobStorage, OutboxMutationStatus, SqliteExecutor } from "../types/index.ts";
import {
  SELECT_DEAD_LETTER_COLUMNS,
  SELECT_OUTBOX_MUTATION_COLUMNS,
  SELECT_PENDING_BLOB_COLUMNS,
} from "./outbox-sql.ts";
import { checkSqliteIntegrity } from "./schema.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

const CANONICAL_OUTBOX_TABLES = [
  "local_outbox_mutations",
  "local_dead_letters",
  "local_client_aliases",
  "local_pending_blobs",
  "local_merge_reviews",
  "local_sync_diagnostics",
  "local_outbox_meta",
] as const;

const OPTIONAL_OUTBOX_TABLES = ["local_rpc_dedup"] as const;

const VALID_OUTBOX_STATUSES: ReadonlySet<string> = new Set<OutboxMutationStatus>([
  "pending",
  "in_flight",
  "conflict",
  "blocked_by_dependency",
]);

const VALID_PENDING_BLOB_STATUSES: ReadonlySet<string> = new Set([
  "pending_upload",
  "uploading",
  "uploaded",
]);

export type SyncStorageMigrationErrorCode =
  | "LOCK_UNAVAILABLE"
  | "STALE_WRITER"
  | "CORRUPT_MIGRATION_RECORD"
  | "QUOTA_EXCEEDED"
  | "RECONCILIATION_FAILED"
  | "STRICT_VERIFY_FAILED"
  | "MIGRATION_STEP_FAILED";

export class SyncStorageMigrationError extends Error {
  readonly code: SyncStorageMigrationErrorCode;

  constructor(code: SyncStorageMigrationErrorCode, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "SyncStorageMigrationError";
    this.code = code;
  }
}

interface OutboxRawRow {
  readonly mutation_id: string;
  readonly client_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly group_id: string | null;
  readonly depends_on_json: string;
  readonly op_json: string;
  readonly status: string;
  readonly retry_count: number;
  readonly next_retry_at: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly derived_from_mutation_id: string | null;
  readonly sent_content_snapshot: string | null;
  readonly last_error_code: string | null;
  readonly last_error_message: string | null;
  readonly conflict_detail_json: string | null;
}

interface DeadLetterRawRow {
  readonly mutation_id: string;
  readonly client_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly group_id: string | null;
  readonly depends_on_json: string;
  readonly derived_from_mutation_id: string | null;
  readonly op_json: string;
  readonly error_code: string;
  readonly error_message: string;
  readonly failed_at: string;
  readonly retryable: number;
}

interface PendingBlobRawRow {
  readonly attachment_id: string;
  readonly document_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly bytes_blob: unknown;
  readonly status: string;
  readonly created_at: string;
  readonly orphaned_at: string | null;
  readonly last_error: string | null;
  readonly blob_storage_ref: string | null;
}

interface AliasRawRow {
  readonly entity_type: string;
  readonly client_entity_id: string;
  readonly canonical_entity_id: string;
}

interface MergeReviewRawRow {
  readonly id: string;
  readonly document_id: string;
  readonly base_version: number;
  readonly merged_version: number;
  readonly base_content_markdown: string;
  readonly merged_content_markdown: string;
  readonly orphaned_comment_ids_json: string;
  readonly merged_at: string;
  readonly dismissed: number;
}

interface DiagnosticRawRow {
  readonly seq: number;
  readonly id: string;
  readonly timestamp: string;
  readonly level: string;
  readonly phase: string;
  readonly message: string;
  readonly detail_json: string | null;
}

interface MetaRawRow {
  readonly key: string;
  readonly value_text: string;
}

interface RpcDedupRawRow {
  readonly request_id: string;
  readonly session_generation: number;
  readonly result_json: string;
  readonly created_at: number;
}

function toBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return new Uint8Array(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw.map((v) => Number(v) & 0xff));
  if (typeof raw === "string") return new TextEncoder().encode(raw);
  return new Uint8Array(0);
}

async function tableExists(executor: SqliteExecutor, tableName: string): Promise<boolean> {
  const row = await executor.get<{ readonly ok: number }>(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    [tableName],
  );
  return row !== null;
}

async function countTableRows(executor: SqliteExecutor, tableName: string): Promise<number> {
  if (!(await tableExists(executor, tableName))) return 0;
  const row = await executor.get<{ readonly cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM ${tableName}`,
  );
  return Number(row?.cnt ?? 0);
}

async function readEffectiveClientId(
  executor: SqliteExecutor,
  override?: string | null,
): Promise<string | null> {
  if (override !== undefined) return override;
  const metaRow = await executor.get<MetaRawRow>(
    "SELECT key, value_text FROM local_outbox_meta WHERE key = 'client_id'",
  );
  if (metaRow && metaRow.value_text.trim().length > 0) return metaRow.value_text.trim();
  const mutRow = await executor.get<{ readonly client_id: string }>(
    "SELECT client_id FROM local_outbox_mutations ORDER BY client_seq ASC LIMIT 1",
  );
  if (mutRow && mutRow.client_id.trim().length > 0) return mutRow.client_id.trim();
  const dlqRow = await executor.get<{ readonly client_id: string }>(
    "SELECT client_id FROM local_dead_letters ORDER BY client_seq ASC LIMIT 1",
  );
  return dlqRow && dlqRow.client_id.trim().length > 0 ? dlqRow.client_id.trim() : null;
}

export async function clearTargetOutboxTables(executor: SqliteExecutor): Promise<void> {
  await runInSqliteTransaction(executor, async (tx) => {
    for (const table of [...CANONICAL_OUTBOX_TABLES, ...OPTIONAL_OUTBOX_TABLES]) {
      if (await tableExists(tx, table)) {
        await tx.run(`DELETE FROM ${table}`);
      }
    }
  });
}

export async function copySimpleTablesInTx(
  source: SqliteExecutor,
  tx: SqliteExecutor,
): Promise<void> {
  const mutations = await source.all<OutboxRawRow>(
    `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS} FROM local_outbox_mutations ORDER BY client_seq ASC, mutation_id ASC`,
  );
  for (const row of mutations) {
    await tx.run(
      `INSERT INTO local_outbox_mutations (
        ${SELECT_OUTBOX_MUTATION_COLUMNS}
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.mutation_id,
        row.client_id,
        row.client_seq,
        row.partition_key,
        row.group_id ?? null,
        row.depends_on_json,
        row.op_json,
        row.status,
        row.retry_count,
        row.next_retry_at,
        row.created_at,
        row.updated_at,
        row.derived_from_mutation_id ?? null,
        row.sent_content_snapshot ?? null,
        row.last_error_code ?? null,
        row.last_error_message ?? null,
        row.conflict_detail_json ?? null,
      ],
    );
  }

  const deadLetters = await source.all<DeadLetterRawRow>(
    `SELECT ${SELECT_DEAD_LETTER_COLUMNS} FROM local_dead_letters ORDER BY client_seq ASC, mutation_id ASC`,
  );
  for (const row of deadLetters) {
    await tx.run(
      `INSERT INTO local_dead_letters (${SELECT_DEAD_LETTER_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.mutation_id,
        row.client_id,
        row.client_seq,
        row.partition_key,
        row.group_id ?? null,
        row.depends_on_json,
        row.derived_from_mutation_id ?? null,
        row.op_json,
        row.error_code,
        row.error_message,
        row.failed_at,
        row.retryable,
      ],
    );
  }

  const aliases = await source.all<AliasRawRow>(
    "SELECT entity_type, client_entity_id, canonical_entity_id FROM local_client_aliases ORDER BY entity_type ASC, client_entity_id ASC",
  );
  for (const row of aliases) {
    await tx.run(
      "INSERT INTO local_client_aliases (entity_type, client_entity_id, canonical_entity_id) VALUES (?, ?, ?)",
      [row.entity_type, row.client_entity_id, row.canonical_entity_id],
    );
  }

  const reviews = await source.all<MergeReviewRawRow>(
    `SELECT id, document_id, base_version, merged_version, base_content_markdown,
            merged_content_markdown, orphaned_comment_ids_json, merged_at, dismissed
     FROM local_merge_reviews ORDER BY merged_at ASC, id ASC`,
  );
  for (const row of reviews) {
    await tx.run(
      `INSERT INTO local_merge_reviews (
        id, document_id, base_version, merged_version, base_content_markdown,
        merged_content_markdown, orphaned_comment_ids_json, merged_at, dismissed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.document_id,
        row.base_version,
        row.merged_version,
        row.base_content_markdown,
        row.merged_content_markdown,
        row.orphaned_comment_ids_json,
        row.merged_at,
        row.dismissed,
      ],
    );
  }

  const diagnostics = await source.all<DiagnosticRawRow>(
    "SELECT seq, id, timestamp, level, phase, message, detail_json FROM local_sync_diagnostics ORDER BY seq ASC",
  );
  for (const row of diagnostics) {
    await tx.run(
      `INSERT INTO local_sync_diagnostics (seq, id, timestamp, level, phase, message, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [row.seq, row.id, row.timestamp, row.level, row.phase, row.message, row.detail_json ?? null],
    );
  }

  const metaRows = await source.all<MetaRawRow>(
    "SELECT key, value_text FROM local_outbox_meta ORDER BY key ASC",
  );
  for (const row of metaRows) {
    await tx.run("INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?)", [
      row.key,
      row.value_text,
    ]);
  }

  if (await tableExists(source, "local_rpc_dedup")) {
    const dedupRows = await source.all<RpcDedupRawRow>(
      "SELECT request_id, session_generation, result_json, created_at FROM local_rpc_dedup ORDER BY created_at ASC, request_id ASC",
    );
    for (const row of dedupRows) {
      await tx.run(
        `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
         VALUES (?, ?, ?, ?)`,
        [row.request_id, row.session_generation, row.result_json, row.created_at],
      );
    }
  }
}

export async function copyPendingBlobsAndSidecars(params: {
  readonly source: SqliteExecutor;
  readonly target: SqliteExecutor;
  readonly toNamespace: string;
  readonly sourceBlobStorage?: ExternalBlobStorage | undefined;
  readonly targetBlobStorage?: ExternalBlobStorage | undefined;
  readonly copiedTargetRefs: string[];
}): Promise<Readonly<Record<string, string>>> {
  const blobs = await params.source.all<PendingBlobRawRow>(
    `SELECT ${SELECT_PENDING_BLOB_COLUMNS} FROM local_pending_blobs ORDER BY created_at ASC, attachment_id ASC`,
  );
  const blobChecksums: Record<string, string> = {};
  const stagedRows: Array<{
    readonly row: PendingBlobRawRow;
    readonly storedBytes: Uint8Array;
    readonly targetRef: string | null;
  }> = [];

  for (const row of blobs) {
    const sidecarRef = row.blob_storage_ref;
    if (typeof sidecarRef === "string" && sidecarRef.length > 0) {
      if (!params.sourceBlobStorage || !params.targetBlobStorage) {
        throw new SyncStorageMigrationError(
          "MIGRATION_STEP_FAILED",
          `Cannot copy sidecar blob "${row.attachment_id}" without source and target blob storage`,
        );
      }
      const rawBytes = await params.sourceBlobStorage.get(sidecarRef);
      const actualSha = sha256Hex(rawBytes);
      if (row.sha256 && actualSha !== row.sha256.toLowerCase()) {
        throw new SyncStorageMigrationError(
          "RECONCILIATION_FAILED",
          `Source sidecar SHA-256 mismatch for "${row.attachment_id}"`,
        );
      }
      const targetRef = await params.targetBlobStorage.put(
        params.toNamespace,
        asAttachmentId(row.attachment_id),
        rawBytes,
      );
      params.copiedTargetRefs.push(targetRef);
      blobChecksums[`blob:${row.attachment_id}`] = actualSha;
      stagedRows.push({ row, storedBytes: new Uint8Array(0), targetRef });
      continue;
    }

    const inlineBytes = toBytes(row.bytes_blob);
    const actualSha = sha256Hex(inlineBytes);
    if (row.sha256 && actualSha !== row.sha256.toLowerCase()) {
      throw new SyncStorageMigrationError(
        "RECONCILIATION_FAILED",
        `Source inline blob SHA-256 mismatch for "${row.attachment_id}"`,
      );
    }
    blobChecksums[`blob:${row.attachment_id}`] = actualSha;
    stagedRows.push({ row, storedBytes: inlineBytes, targetRef: null });
  }

  await runInSqliteTransaction(params.target, async (tx) => {
    for (const item of stagedRows) {
      const { row } = item;
      await tx.run(
        `INSERT INTO local_pending_blobs (${SELECT_PENDING_BLOB_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.attachment_id,
          row.document_id ?? null,
          row.filename,
          row.mime_type,
          row.byte_size,
          row.sha256,
          item.storedBytes,
          row.status,
          row.created_at,
          row.orphaned_at ?? null,
          row.last_error ?? null,
          item.targetRef,
        ],
      );
    }
  });

  return blobChecksums;
}

export async function reconcileTargetAgainstSource(params: {
  readonly source: SqliteExecutor;
  readonly target: SqliteExecutor;
  readonly targetBlobStorage?: ExternalBlobStorage | undefined;
  readonly expectedBlobChecksums: Readonly<Record<string, string>>;
  readonly expectedClientId: string | null;
}): Promise<{
  readonly counts: StorageMigrationCounts;
  readonly checksums: Readonly<Record<string, string>>;
  readonly clientIdHash: string | null;
}> {
  const checksums: Record<string, string> = { ...params.expectedBlobChecksums };
  for (const table of [...CANONICAL_OUTBOX_TABLES, ...OPTIONAL_OUTBOX_TABLES]) {
    const srcCount = await countTableRows(params.source, table);
    const dstCount = await countTableRows(params.target, table);
    if (srcCount !== dstCount) {
      throw new SyncStorageMigrationError(
        "RECONCILIATION_FAILED",
        `Row count mismatch for ${table}: source=${srcCount}, target=${dstCount}`,
      );
    }
    checksums[`count:${table}`] = sha256Hex(`${table}:${dstCount}`);
  }

  const targetBlobs = await params.target.all<PendingBlobRawRow>(
    `SELECT ${SELECT_PENDING_BLOB_COLUMNS} FROM local_pending_blobs ORDER BY created_at ASC, attachment_id ASC`,
  );
  for (const row of targetBlobs) {
    const bytes =
      typeof row.blob_storage_ref === "string" && row.blob_storage_ref.length > 0
        ? await params.targetBlobStorage?.get(row.blob_storage_ref)
        : toBytes(row.bytes_blob);
    if (!bytes) {
      throw new SyncStorageMigrationError(
        "RECONCILIATION_FAILED",
        `Target blob storage missing for sidecar blob "${row.attachment_id}"`,
      );
    }
    const expectedSha = params.expectedBlobChecksums[`blob:${row.attachment_id}`];
    if (expectedSha && sha256Hex(bytes) !== expectedSha) {
      throw new SyncStorageMigrationError(
        "RECONCILIATION_FAILED",
        `Target blob SHA-256 mismatch for "${row.attachment_id}"`,
      );
    }
  }

  const srcClientId = await readEffectiveClientId(params.source, params.expectedClientId);
  const dstClientId = await readEffectiveClientId(params.target);
  const srcHash = srcClientId ? sha256Hex(srcClientId) : null;
  const dstHash = dstClientId ? sha256Hex(dstClientId) : null;
  if (srcHash !== null && dstHash !== null && srcHash !== dstHash) {
    throw new SyncStorageMigrationError(
      "RECONCILIATION_FAILED",
      "clientIdHash mismatch between source and target databases",
    );
  }

  const integrity = await checkSqliteIntegrity(params.target);
  if (!integrity.ok) {
    throw new SyncStorageMigrationError(
      "RECONCILIATION_FAILED",
      `PRAGMA integrity_check failed on target: ${integrity.messages.join("; ")}`,
    );
  }
  checksums["integrity_check"] = sha256Hex("ok");

  const counts: StorageMigrationCounts = {
    outbox: await countTableRows(params.target, "local_outbox_mutations"),
    deadLetters: await countTableRows(params.target, "local_dead_letters"),
    pendingBlobs: await countTableRows(params.target, "local_pending_blobs"),
    aliases: await countTableRows(params.target, "local_client_aliases"),
    drafts: 0,
  };
  return { counts, checksums, clientIdHash: srcHash ?? dstHash };
}

function assertStrictV4OutboxRow(row: OutboxRawRow): number {
  if (
    !isNonEmptyStringPure(row.mutation_id) ||
    !isNonEmptyStringPure(row.client_id) ||
    !isNonNegSafeIntPure(Number(row.client_seq)) ||
    !isNonEmptyStringPure(row.partition_key) ||
    !VALID_OUTBOX_STATUSES.has(row.status) ||
    !isNonNegSafeIntPure(Number(row.retry_count)) ||
    !isNonNegSafeIntPure(Number(row.next_retry_at)) ||
    !isNonEmptyStringPure(row.created_at) ||
    !isNonEmptyStringPure(row.updated_at)
  ) {
    throw new SyncStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      `Invalid core columns in local_outbox_mutations row "${String(row.mutation_id)}"`,
    );
  }
  if (
    !isNullableStringPure(row.group_id) ||
    !isNullableStringPure(row.derived_from_mutation_id) ||
    !isNullableStringPure(row.sent_content_snapshot) ||
    !isNullableStringPure(row.last_error_code) ||
    !isNullableStringPure(row.last_error_message) ||
    !isNullableStringPure(row.conflict_detail_json)
  ) {
    throw new SyncStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      `Outbox row "${row.mutation_id}" has non-null/non-string nullable column`,
    );
  }
  const deps = parseJsonUnknown(row.depends_on_json);
  if (!Array.isArray(deps) || !deps.every((entry) => typeof entry === "string")) {
    throw new SyncStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      `Outbox row "${row.mutation_id}" depends_on_json must be a string array`,
    );
  }
  const op = parseJsonUnknown(row.op_json);
  if (!isSqlitePlainRecord(op) || !isNonEmptyStringPure(op["op"])) {
    throw new SyncStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      `Outbox row "${row.mutation_id}" op_json must contain strict v4 "op" discriminator`,
    );
  }
  if (row.conflict_detail_json !== null && !isSqlitePlainRecord(parseJsonUnknown(row.conflict_detail_json))) {
    throw new SyncStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      `Outbox row "${row.mutation_id}" conflict_detail_json must be a JSON object or null`,
    );
  }
  return Number(row.client_seq);
}

export async function verifyTargetStrictlyV4(
  target: SqliteExecutor,
  targetBlobStorage?: ExternalBlobStorage,
): Promise<void> {
  let maxSeq = 0;
  const outboxRows = await target.all<OutboxRawRow>(
    `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS} FROM local_outbox_mutations ORDER BY client_seq ASC`,
  );
  for (const row of outboxRows) {
    maxSeq = Math.max(maxSeq, assertStrictV4OutboxRow(row));
  }

  const deadLetters = await target.all<DeadLetterRawRow>(
    `SELECT ${SELECT_DEAD_LETTER_COLUMNS} FROM local_dead_letters ORDER BY client_seq ASC`,
  );
  for (const row of deadLetters) {
    const op = parseJsonUnknown(row.op_json);
    if (!isSqlitePlainRecord(op) || !isNonEmptyStringPure(op["op"])) {
      throw new SyncStorageMigrationError(
        "STRICT_VERIFY_FAILED",
        `Dead letter "${row.mutation_id}" op_json missing strict v4 "op"`,
      );
    }
    const deps = parseJsonUnknown(row.depends_on_json);
    if (!Array.isArray(deps) || !deps.every((entry) => typeof entry === "string")) {
      throw new SyncStorageMigrationError(
        "STRICT_VERIFY_FAILED",
        `Dead letter "${row.mutation_id}" depends_on_json invalid`,
      );
    }
    maxSeq = Math.max(maxSeq, Number(row.client_seq));
  }

  const aliases = await target.all<AliasRawRow>(
    "SELECT entity_type, client_entity_id, canonical_entity_id FROM local_client_aliases",
  );
  for (const row of aliases) {
    if (
      !isNonEmptyStringPure(row.entity_type) ||
      !isNonEmptyStringPure(row.client_entity_id) ||
      !isNonEmptyStringPure(row.canonical_entity_id)
    ) {
      throw new SyncStorageMigrationError("STRICT_VERIFY_FAILED", "Alias row contains empty identifier");
    }
  }

  const blobs = await target.all<PendingBlobRawRow>(
    `SELECT ${SELECT_PENDING_BLOB_COLUMNS} FROM local_pending_blobs`,
  );
  for (const row of blobs) {
    if (!VALID_PENDING_BLOB_STATUSES.has(row.status)) {
      throw new SyncStorageMigrationError(
        "STRICT_VERIFY_FAILED",
        `Pending blob "${row.attachment_id}" has invalid status "${row.status}"`,
      );
    }
    if (typeof row.blob_storage_ref === "string" && row.blob_storage_ref.length > 0) {
      if (!targetBlobStorage) {
        throw new SyncStorageMigrationError(
          "STRICT_VERIFY_FAILED",
          `Sidecar blob "${row.attachment_id}" requires targetBlobStorage`,
        );
      }
      const bytes = await targetBlobStorage.get(row.blob_storage_ref);
      if (row.sha256 && sha256Hex(bytes) !== row.sha256.toLowerCase()) {
        throw new SyncStorageMigrationError(
          "STRICT_VERIFY_FAILED",
          `Sidecar blob "${row.attachment_id}" failed SHA-256 verification`,
        );
      }
    }
  }

  const metaSeqRow = await target.get<MetaRawRow>(
    "SELECT key, value_text FROM local_outbox_meta WHERE key = 'client_seq'",
  );
  if (metaSeqRow) {
    const metaSeq = Number(metaSeqRow.value_text);
    if (!Number.isSafeInteger(metaSeq) || metaSeq < maxSeq) {
      throw new SyncStorageMigrationError(
        "STRICT_VERIFY_FAILED",
        `Target client_seq metadata (${metaSeqRow.value_text}) lags max row client_seq (${maxSeq})`,
      );
    }
  }
}

export async function cleanupPartialTargetState(params: {
  readonly targetExecutor: SqliteExecutor;
  readonly targetBlobStorage?: ExternalBlobStorage | undefined;
  readonly copiedTargetRefs: readonly string[];
  readonly toNamespace: string;
  readonly cleanupPartialTarget?: ((toNamespace: string) => Promise<void>) | undefined;
}): Promise<void> {
  try {
    await clearTargetOutboxTables(params.targetExecutor);
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
  if (params.targetBlobStorage) {
    for (const ref of params.copiedTargetRefs) {
      try {
        await params.targetBlobStorage.delete(ref);
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
    }
  }
  if (params.cleanupPartialTarget) {
    try {
      await params.cleanupPartialTarget(params.toNamespace);
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
}
