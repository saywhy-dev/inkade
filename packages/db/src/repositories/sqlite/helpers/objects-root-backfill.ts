import type { Database, SQLQueryBindings } from "bun:sqlite";
import { CORE_ENTITY_TYPES, type EntityType } from "@inkade/core";
import type { InkadeDbKernel } from "../kernel.ts";
import { nowIso } from "./common.ts";

/**
 * Resumable, idempotent, chunked repair job for built-in `objects` root headers.
 *
 * Lives outside Drizzle migrations so schema upgrades stay pure DDL and a large legacy database
 * never blocks startup. Progress is persisted inside the existing workspace-independent
 * `idempotency_keys` table (zero new tables/migrations, zero FK cascade risk, never synced, never
 * counted in `worker_jobs`, and pinned with a far-future `expires_at` so opportunistic GC skips it).
 */

export const DEFAULT_OBJECTS_ROOT_BACKFILL_CHUNK_SIZE = 500;

const PROGRESS_ROW_ID = "sys_objects_root_backfill_v1";
const PROGRESS_WORKSPACE_ID = "__system__";
const PROGRESS_PRINCIPAL_ID = "system";
const PROGRESS_SCOPE = "db_repair";
const PROGRESS_KEY = "objects_root_backfill:v1";
const PROGRESS_EXPIRES_AT = "9999-12-31T23:59:59.999Z";
const PROGRESS_SCHEMA_VERSION = 1;
const MAX_ERROR_MESSAGE_CHARS = 1_000;

export type ObjectsRootBackfillEntityType = Extract<
  EntityType,
  | typeof CORE_ENTITY_TYPES.byKey.Document
  | typeof CORE_ENTITY_TYPES.byKey.Task
  | typeof CORE_ENTITY_TYPES.byKey.Project
>;

export type ObjectsRootBackfillStatus =
  | "completed"
  | "already_completed"
  | "aborted"
  | "failed";

export interface ObjectsRootBackfillCounts {
  readonly document: number;
  readonly task: number;
  readonly project: number;
}

export interface ObjectsRootBackfillMetrics {
  readonly status: ObjectsRootBackfillStatus;
  readonly chunksProcessed: number;
  readonly rowsScanned: number;
  readonly rowsUpdated: number;
  readonly updatedByType: ObjectsRootBackfillCounts;
  readonly durationMs: number;
  readonly error?: string | undefined;
}

export interface ObjectsRootBackfillChunkInfo {
  readonly entityType: ObjectsRootBackfillEntityType;
  readonly chunkIndex: number;
  readonly lastId: string;
  readonly rowsScanned: number;
  readonly rowsUpdated: number;
}

export interface ObjectsRootBackfillProgress {
  readonly completed: boolean;
  readonly currentEntityType: ObjectsRootBackfillEntityType | null;
  readonly lastId: string | null;
  readonly chunksProcessed: number;
  readonly rowsScanned: number;
  readonly rowsUpdated: number;
  readonly updatedByType: ObjectsRootBackfillCounts;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

export interface RunObjectsRootBackfillOptions {
  readonly chunkSize?: number | undefined;
  readonly forceRescan?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onMetrics?: ((metrics: ObjectsRootBackfillMetrics) => void) | undefined;
  readonly onChunkCompleted?:
    | ((chunk: ObjectsRootBackfillChunkInfo) => void | Promise<void>)
    | undefined;
  readonly yieldToEventLoop?: (() => Promise<void>) | undefined;
  readonly now?: (() => string) | undefined;
}

function defaultYieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface BackfillFieldMapping {
  readonly objectColumn: string;
  readonly specializedColumn: string;
}

interface BackfillTableSpec {
  readonly entityType: ObjectsRootBackfillEntityType;
  readonly tableName: string;
  readonly fields: readonly BackfillFieldMapping[];
  readonly updateSql: string;
  readonly selectFirstIdsSql: string;
  readonly selectNextIdsSql: string;
}

interface BackfillCursorState {
  readonly schemaVersion: 1;
  readonly completed: boolean;
  readonly tableIndex: number;
  readonly lastId: string | null;
  readonly chunksProcessed: number;
  readonly rowsScanned: number;
  readonly rowsUpdated: number;
  readonly updatedByType: ObjectsRootBackfillCounts;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

function buildTableSpec(
  entityType: ObjectsRootBackfillEntityType,
  tableName: string,
  fields: readonly BackfillFieldMapping[],
): BackfillTableSpec {
  const setClause = fields
    .map((field) => `${field.objectColumn} = s.${field.objectColumn}`)
    .join(", ");
  const selectCols = [
    "id",
    ...fields.map((field) => `${field.specializedColumn} AS ${field.objectColumn}`),
  ].join(", ");
  const diffClause = fields
    .map((field) => `objects.${field.objectColumn} IS NOT s.${field.objectColumn}`)
    .join(" OR ");
  return {
    entityType,
    tableName,
    fields,
    updateSql:
      `UPDATE objects SET ${setClause} ` +
      `FROM (SELECT ${selectCols} FROM ${tableName} WHERE id >= ? AND id <= ?) AS s ` +
      `WHERE objects.type_id = ? AND objects.id = s.id AND (${diffClause})`,
    selectFirstIdsSql: `SELECT id FROM ${tableName} ORDER BY id ASC LIMIT ?`,
    selectNextIdsSql: `SELECT id FROM ${tableName} WHERE id > ? ORDER BY id ASC LIMIT ?`,
  };
}

/** Asymmetric specialized-table -> `objects` column mappings matching `PARITY_SPECS`. */
const BACKFILL_SPECS: readonly BackfillTableSpec[] = [
  buildTableSpec(CORE_ENTITY_TYPES.byKey.Document, "documents", [
    { objectColumn: "workspace_id", specializedColumn: "workspace_id" },
    { objectColumn: "space_id", specializedColumn: "space_id" },
    { objectColumn: "title", specializedColumn: "title" },
    { objectColumn: "summary", specializedColumn: "excerpt" },
    { objectColumn: "icon", specializedColumn: "icon" },
    { objectColumn: "trust_tier", specializedColumn: "trust_tier" },
    { objectColumn: "visibility", specializedColumn: "visibility" },
    { objectColumn: "owner_attested_at", specializedColumn: "owner_attested_at" },
    { objectColumn: "owner_attested_by", specializedColumn: "owner_attested_by" },
    { objectColumn: "owner_attested_hash", specializedColumn: "owner_attested_hash" },
    { objectColumn: "trashed_at", specializedColumn: "trashed_at" },
    { objectColumn: "version", specializedColumn: "version" },
    { objectColumn: "updated_at", specializedColumn: "updated_at" },
  ]),
  buildTableSpec(CORE_ENTITY_TYPES.byKey.Task, "tasks", [
    { objectColumn: "workspace_id", specializedColumn: "workspace_id" },
    { objectColumn: "space_id", specializedColumn: "space_id" },
    { objectColumn: "title", specializedColumn: "title" },
    { objectColumn: "summary", specializedColumn: "description_text" },
    { objectColumn: "trust_tier", specializedColumn: "trust_tier" },
    { objectColumn: "trashed_at", specializedColumn: "trashed_at" },
    { objectColumn: "version", specializedColumn: "version" },
    { objectColumn: "updated_at", specializedColumn: "updated_at" },
  ]),
  buildTableSpec(CORE_ENTITY_TYPES.byKey.Project, "projects", [
    { objectColumn: "workspace_id", specializedColumn: "workspace_id" },
    { objectColumn: "space_id", specializedColumn: "space_id" },
    { objectColumn: "title", specializedColumn: "name" },
    { objectColumn: "summary", specializedColumn: "summary" },
    { objectColumn: "icon", specializedColumn: "icon" },
    { objectColumn: "trashed_at", specializedColumn: "archived_at" },
    { objectColumn: "version", specializedColumn: "version" },
    { objectColumn: "updated_at", specializedColumn: "updated_at" },
  ]),
];

function emptyCounts(): ObjectsRootBackfillCounts {
  return { document: 0, task: 0, project: 0 };
}

function addCount(
  counts: ObjectsRootBackfillCounts,
  entityType: ObjectsRootBackfillEntityType,
  delta: number,
): ObjectsRootBackfillCounts {
  return {
    document: counts.document + (entityType === CORE_ENTITY_TYPES.byKey.Document ? delta : 0),
    task: counts.task + (entityType === CORE_ENTITY_TYPES.byKey.Task ? delta : 0),
    project: counts.project + (entityType === CORE_ENTITY_TYPES.byKey.Project ? delta : 0),
  };
}

function createInitialCursor(): BackfillCursorState {
  return {
    schemaVersion: PROGRESS_SCHEMA_VERSION,
    completed: false,
    tableIndex: 0,
    lastId: null,
    chunksProcessed: 0,
    rowsScanned: 0,
    rowsUpdated: 0,
    updatedByType: emptyCounts(),
    completedAt: null,
    lastError: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid objects_root_backfill cursor field "${label}"`);
  }
  return value;
}

function readNullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw new Error(`Invalid objects_root_backfill cursor field "${label}"`);
}

function parseCursorJson(rawJson: string | null, isCompletedRow: boolean): BackfillCursorState {
  if (rawJson === null) {
    return {
      ...createInitialCursor(),
      completed: isCompletedRow,
    };
  }
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Invalid objects_root_backfill cursor JSON: expected object");
  }
  if (parsed.schemaVersion !== PROGRESS_SCHEMA_VERSION) {
    throw new Error(`Unsupported objects_root_backfill cursor schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  if (typeof parsed.completed !== "boolean") {
    throw new Error('Invalid objects_root_backfill cursor field "completed"');
  }
  const tableIndex = readNonNegativeInt(parsed.tableIndex, "tableIndex");
  if (tableIndex > BACKFILL_SPECS.length) {
    throw new Error(`Invalid objects_root_backfill cursor tableIndex: ${tableIndex}`);
  }
  const rawCounts = parsed.updatedByType;
  if (!isRecord(rawCounts)) {
    throw new Error('Invalid objects_root_backfill cursor field "updatedByType"');
  }
  const completed = parsed.completed || isCompletedRow;
  return {
    schemaVersion: PROGRESS_SCHEMA_VERSION,
    completed,
    tableIndex,
    lastId: readNullableString(parsed.lastId, "lastId"),
    chunksProcessed: readNonNegativeInt(parsed.chunksProcessed, "chunksProcessed"),
    rowsScanned: readNonNegativeInt(parsed.rowsScanned, "rowsScanned"),
    rowsUpdated: readNonNegativeInt(parsed.rowsUpdated, "rowsUpdated"),
    updatedByType: {
      document: readNonNegativeInt(rawCounts.document, "updatedByType.document"),
      task: readNonNegativeInt(rawCounts.task, "updatedByType.task"),
      project: readNonNegativeInt(rawCounts.project, "updatedByType.project"),
    },
    completedAt: readNullableString(parsed.completedAt, "completedAt"),
    lastError: readNullableString(parsed.lastError, "lastError"),
  };
}

function readCursorRow(sqlite: Database): BackfillCursorState | null {
  const row = sqlite
    .query<{ response_json: string | null; is_completed: number }, [string, string, string, string]>(
      `SELECT
         response_json,
         CASE WHEN status = 'completed' THEN 1 ELSE 0 END AS is_completed
       FROM idempotency_keys
       WHERE workspace_id = ? AND principal_id = ? AND scope = ? AND key = ?`,
    )
    .get(PROGRESS_WORKSPACE_ID, PROGRESS_PRINCIPAL_ID, PROGRESS_SCOPE, PROGRESS_KEY);
  if (!row) return null;
  return parseCursorJson(row.response_json, row.is_completed === 1);
}

function persistCursorRow(sqlite: Database, cursor: BackfillCursorState, ts: string): void {
  const dbStatus = cursor.completed ? "completed" : "pending";
  sqlite
    .query(
      `INSERT INTO idempotency_keys (
         id, workspace_id, principal_id, scope, key, request_hash, resource_id,
         response_json, status, created_at, expires_at, pending_expires_at, claim_token
       ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT (workspace_id, principal_id, scope, key) DO UPDATE SET
         resource_id = excluded.resource_id,
         response_json = excluded.response_json,
         status = excluded.status,
         expires_at = excluded.expires_at,
         pending_expires_at = NULL,
         claim_token = NULL`,
    )
    .run(
      PROGRESS_ROW_ID,
      PROGRESS_WORKSPACE_ID,
      PROGRESS_PRINCIPAL_ID,
      PROGRESS_SCOPE,
      PROGRESS_KEY,
      PROGRESS_KEY,
      JSON.stringify(cursor),
      dbStatus,
      ts,
      PROGRESS_EXPIRES_AT,
    );
}

function formatErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return Array.from(message).slice(0, MAX_ERROR_MESSAGE_CHARS).join("");
}

function resolveChunkSize(explicit: number | undefined): number {
  const chunkSize = explicit ?? DEFAULT_OBJECTS_ROOT_BACKFILL_CHUNK_SIZE;
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
    throw new RangeError(
      `runObjectsRootBackfill requires a positive safe integer chunkSize, got ${String(chunkSize)}`,
    );
  }
  return chunkSize;
}

function elapsedMs(startedAt: number): number {
  return Number((performance.now() - startedAt).toFixed(3));
}

function buildMetrics(
  status: ObjectsRootBackfillStatus,
  chunksProcessed: number,
  rowsScanned: number,
  rowsUpdated: number,
  updatedByType: ObjectsRootBackfillCounts,
  startedAt: number,
  error?: string,
): ObjectsRootBackfillMetrics {
  const base: ObjectsRootBackfillMetrics = {
    status,
    chunksProcessed,
    rowsScanned,
    rowsUpdated,
    updatedByType,
    durationMs: elapsedMs(startedAt),
  };
  return error === undefined ? base : { ...base, error };
}

function emitMetrics(
  onMetrics: RunObjectsRootBackfillOptions["onMetrics"],
  metrics: ObjectsRootBackfillMetrics,
): ObjectsRootBackfillMetrics {
  onMetrics?.(metrics);
  return metrics;
}

async function recordErrorOnCursor(
  kernel: Pick<InkadeDbKernel, "sqlite" | "tx">,
  cursor: BackfillCursorState,
  primaryMessage: string,
  ts: string,
): Promise<string> {
  try {
    await kernel.tx.runAtomic(() => {
      persistCursorRow(kernel.sqlite, { ...cursor, completed: false, lastError: primaryMessage }, ts);
    });
    return primaryMessage;
  } catch (persistErr) {
    return `${primaryMessage}; failed to persist error cursor: ${formatErrorMessage(persistErr)}`;
  }
}

function applyOneChunkTx(
  sqlite: Database,
  spec: BackfillTableSpec,
  cursor: BackfillCursorState,
  chunkSize: number,
  ts: string,
): {
  readonly nextCursor: BackfillCursorState;
  readonly chunk: ObjectsRootBackfillChunkInfo | null;
} {
  const idParams: SQLQueryBindings[] =
    cursor.lastId === null ? [chunkSize] : [cursor.lastId, chunkSize];
  const idSql = cursor.lastId === null ? spec.selectFirstIdsSql : spec.selectNextIdsSql;
  const rows = sqlite.query<{ id: string }, SQLQueryBindings[]>(idSql).all(...idParams);
  if (rows.length === 0) {
    const nextTableIndex = cursor.tableIndex + 1;
    const finishedAll = nextTableIndex >= BACKFILL_SPECS.length;
    const nextCursor: BackfillCursorState = {
      ...cursor,
      tableIndex: nextTableIndex,
      lastId: null,
      completed: finishedAll,
      completedAt: finishedAll ? ts : null,
      lastError: null,
    };
    if (finishedAll) {
      persistCursorRow(sqlite, nextCursor, ts);
    }
    return { nextCursor, chunk: null };
  }

  const minId = rows[0]?.id;
  const maxId = rows[rows.length - 1]?.id;
  if (minId === undefined || maxId === undefined) {
    throw new Error("Unexpected empty boundary id in objects_root_backfill chunk");
  }

  const updateResult = sqlite
    .query(spec.updateSql)
    .run(minId, maxId, spec.entityType);
  const updatedRows = updateResult.changes;
  const reachedTableEnd = rows.length < chunkSize;
  const nextTableIndex = reachedTableEnd ? cursor.tableIndex + 1 : cursor.tableIndex;
  const finishedAll = nextTableIndex >= BACKFILL_SPECS.length;
  const nextCursor: BackfillCursorState = {
    ...cursor,
    tableIndex: nextTableIndex,
    lastId: reachedTableEnd ? null : maxId,
    completed: finishedAll,
    chunksProcessed: cursor.chunksProcessed + 1,
    rowsScanned: cursor.rowsScanned + rows.length,
    rowsUpdated: cursor.rowsUpdated + updatedRows,
    updatedByType: addCount(cursor.updatedByType, spec.entityType, updatedRows),
    completedAt: finishedAll ? ts : null,
    lastError: null,
  };
  persistCursorRow(sqlite, nextCursor, ts);

  return {
    nextCursor,
    chunk: {
      entityType: spec.entityType,
      chunkIndex: nextCursor.chunksProcessed,
      lastId: maxId,
      rowsScanned: rows.length,
      rowsUpdated: updatedRows,
    },
  };
}

/**
 * Reads the persisted cumulative cursor for `objects_root_backfill` without mutating SQLite.
 */
export function readObjectsRootBackfillProgress(
  sqlite: Database,
): ObjectsRootBackfillProgress | null {
  const cursor = readCursorRow(sqlite);
  if (!cursor) return null;
  const spec = BACKFILL_SPECS[cursor.tableIndex];
  return {
    completed: cursor.completed,
    currentEntityType: cursor.completed ? null : (spec?.entityType ?? null),
    lastId: cursor.lastId,
    chunksProcessed: cursor.chunksProcessed,
    rowsScanned: cursor.rowsScanned,
    rowsUpdated: cursor.rowsUpdated,
    updatedByType: cursor.updatedByType,
    completedAt: cursor.completedAt,
    lastError: cursor.lastError,
  };
}

/**
 * Runs the chunked, resumable, zero-no-op-write `objects_root_backfill` repair task.
 *
 * - Already-completed databases short-circuit with zero SQLite writes and `status: "already_completed"`.
 * - Each chunk runs in its own short `BEGIN IMMEDIATE` transaction via `kernel.tx.runAtomic`,
 *   updating only drifted columns (`IS NOT`) and advancing the persisted cursor atomically.
 * - Database errors record `lastError`, emit `"failed"` metrics, and return `status: "failed"`.
 * - Errors thrown by `onChunkCompleted` record `lastError`, emit `"failed"` metrics, and rethrow
 *   so deterministic fault-injection harnesses observe the injected exception directly.
 */
export async function runObjectsRootBackfill(
  kernel: Pick<InkadeDbKernel, "sqlite" | "tx">,
  options: RunObjectsRootBackfillOptions = {},
): Promise<ObjectsRootBackfillMetrics> {
  const startedAt = performance.now();
  const chunkSize = resolveChunkSize(options.chunkSize);
  const clock = options.now ?? nowIso;
  const signal = options.signal;
  const yieldToEventLoop = options.yieldToEventLoop ?? defaultYieldToEventLoop;

  let runChunks = 0;
  let runScanned = 0;
  let runUpdated = 0;
  let runUpdatedByType = emptyCounts();
  let cursor = createInitialCursor();

  if (signal?.aborted) {
    return emitMetrics(
      options.onMetrics,
      buildMetrics("aborted", runChunks, runScanned, runUpdated, runUpdatedByType, startedAt),
    );
  }

  try {
    await kernel.tx.waitForActiveTransactionToSettle();
    const persisted = readCursorRow(kernel.sqlite);
    if (persisted?.completed && !options.forceRescan) {
      return emitMetrics(
        options.onMetrics,
        buildMetrics(
          "already_completed",
          runChunks,
          runScanned,
          runUpdated,
          runUpdatedByType,
          startedAt,
        ),
      );
    }
    if (persisted && !options.forceRescan) {
      cursor = persisted;
    }
  } catch (err) {
    const errorMessage = formatErrorMessage(err);
    return emitMetrics(
      options.onMetrics,
      buildMetrics(
        "failed",
        runChunks,
        runScanned,
        runUpdated,
        runUpdatedByType,
        startedAt,
        errorMessage,
      ),
    );
  }

  while (!cursor.completed && cursor.tableIndex < BACKFILL_SPECS.length) {
    if (signal?.aborted) {
      return emitMetrics(
        options.onMetrics,
        buildMetrics("aborted", runChunks, runScanned, runUpdated, runUpdatedByType, startedAt),
      );
    }

    const spec = BACKFILL_SPECS[cursor.tableIndex];
    if (!spec) break;

    let stepResult: ReturnType<typeof applyOneChunkTx>;
    try {
      stepResult = await kernel.tx.runAtomic(() =>
        applyOneChunkTx(kernel.sqlite, spec, cursor, chunkSize, clock()),
      );
    } catch (err) {
      const errorMessage = await recordErrorOnCursor(
        kernel,
        cursor,
        formatErrorMessage(err),
        clock(),
      );
      return emitMetrics(
        options.onMetrics,
        buildMetrics(
          "failed",
          runChunks,
          runScanned,
          runUpdated,
          runUpdatedByType,
          startedAt,
          errorMessage,
        ),
      );
    }

    cursor = stepResult.nextCursor;
    const chunk = stepResult.chunk;
    if (chunk !== null) {
      runChunks += 1;
      runScanned += chunk.rowsScanned;
      runUpdated += chunk.rowsUpdated;
      runUpdatedByType = addCount(runUpdatedByType, chunk.entityType, chunk.rowsUpdated);
      if (options.onChunkCompleted) {
        try {
          await options.onChunkCompleted(chunk);
        } catch (err) {
          const errorMessage = await recordErrorOnCursor(
            kernel,
            cursor,
            formatErrorMessage(err),
            clock(),
          );
          emitMetrics(
            options.onMetrics,
            buildMetrics(
              "failed",
              runChunks,
              runScanned,
              runUpdated,
              runUpdatedByType,
              startedAt,
              errorMessage,
            ),
          );
          throw err;
        }
      }
      if (!cursor.completed && !signal?.aborted) {
        await yieldToEventLoop();
      }
    }
  }

  if (!cursor.completed) {
    try {
      const finalCursor: BackfillCursorState = {
        ...cursor,
        tableIndex: BACKFILL_SPECS.length,
        lastId: null,
        completed: true,
        completedAt: clock(),
        lastError: null,
      };
      await kernel.tx.runAtomic(() => {
        persistCursorRow(kernel.sqlite, finalCursor, finalCursor.completedAt ?? clock());
      });
      cursor = finalCursor;
    } catch (err) {
      const errorMessage = await recordErrorOnCursor(
        kernel,
        cursor,
        formatErrorMessage(err),
        clock(),
      );
      return emitMetrics(
        options.onMetrics,
        buildMetrics(
          "failed",
          runChunks,
          runScanned,
          runUpdated,
          runUpdatedByType,
          startedAt,
          errorMessage,
        ),
      );
    }
  }

  return emitMetrics(
    options.onMetrics,
    buildMetrics("completed", runChunks, runScanned, runUpdated, runUpdatedByType, startedAt),
  );
}
