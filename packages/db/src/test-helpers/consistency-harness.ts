import type { Database, SQLQueryBindings } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { asWorkspaceId, type Workspace } from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_LOCAL_OWNER_ID,
  seedDefaultWorkspace,
  type CreateSqliteDatabaseOptions,
  type InkadeDbKernel,
  type InkadeSqliteDb,
  type SeedMode,
} from "../index.ts";

/** SQLite file-control opcode that preserves `-wal`/`-shm` sidecars after closing the last handle. */
const SQLITE_FCNTL_PERSIST_WAL = 10;

const BUILT_IN_PARITY_ENTITY_TYPES = ["document", "task", "project"] as const;

export type BuiltInParityEntityType = (typeof BUILT_IN_PARITY_ENTITY_TYPES)[number];

interface ParityFieldMapping {
  /** Canonical column name on the `objects` header table. */
  readonly objectColumn: string;
  /** Projected column name on the specialized table (`documents` / `tasks` / `projects`). */
  readonly specializedColumn: string;
}

interface ParityEntitySpec {
  readonly entityType: BuiltInParityEntityType;
  readonly tableName: "documents" | "tasks" | "projects";
  readonly fields: readonly ParityFieldMapping[];
}

const PARITY_SPECS: Readonly<Record<BuiltInParityEntityType, ParityEntitySpec>> = {
  document: {
    entityType: "document",
    tableName: "documents",
    fields: [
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
    ],
  },
  task: {
    entityType: "task",
    tableName: "tasks",
    fields: [
      { objectColumn: "workspace_id", specializedColumn: "workspace_id" },
      { objectColumn: "space_id", specializedColumn: "space_id" },
      { objectColumn: "title", specializedColumn: "title" },
      { objectColumn: "summary", specializedColumn: "description_text" },
      { objectColumn: "trust_tier", specializedColumn: "trust_tier" },
      { objectColumn: "trashed_at", specializedColumn: "trashed_at" },
      { objectColumn: "version", specializedColumn: "version" },
      { objectColumn: "updated_at", specializedColumn: "updated_at" },
    ],
  },
  project: {
    entityType: "project",
    tableName: "projects",
    fields: [
      { objectColumn: "workspace_id", specializedColumn: "workspace_id" },
      { objectColumn: "space_id", specializedColumn: "space_id" },
      { objectColumn: "title", specializedColumn: "name" },
      { objectColumn: "summary", specializedColumn: "summary" },
      { objectColumn: "icon", specializedColumn: "icon" },
      { objectColumn: "trashed_at", specializedColumn: "archived_at" },
      { objectColumn: "version", specializedColumn: "version" },
      { objectColumn: "updated_at", specializedColumn: "updated_at" },
    ],
  },
};

export interface ObjectRootParityOptions {
  readonly workspaceId?: string | undefined;
  readonly entityTypes?: readonly BuiltInParityEntityType[] | undefined;
}

export interface ObjectRootMissingRowDiff {
  readonly kind: "missing_object_row" | "missing_specialized_row";
  readonly entityType: BuiltInParityEntityType;
  readonly entityId: string;
  readonly workspaceId: string;
}

export interface ObjectRootFieldMismatchDiff {
  readonly kind: "field_mismatch";
  readonly entityType: BuiltInParityEntityType;
  readonly entityId: string;
  readonly workspaceId: string;
  readonly field: string;
  readonly specializedColumn: string;
  readonly specializedValue: unknown;
  readonly objectValue: unknown;
}

export type ObjectRootParityDiff = ObjectRootMissingRowDiff | ObjectRootFieldMismatchDiff;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readStringColumn(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function serializeForDiagnostics(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, current: unknown) => (typeof current === "bigint" ? `${current.toString()}n` : current),
    2,
  );
}

function diffKey(diff: ObjectRootParityDiff): string {
  const fieldPart = diff.kind === "field_mismatch" ? diff.field : "";
  return `${diff.entityType}\0${diff.entityId}\0${diff.kind}\0${fieldPart}`;
}

function collectSpecParityDiffs(
  sqlite: Database,
  spec: ParityEntitySpec,
  workspaceId: string | undefined,
): ObjectRootParityDiff[] {
  const diffs: ObjectRootParityDiff[] = [];
  const fieldSelects = spec.fields.flatMap((field) => [
    `s.${field.specializedColumn} AS s__${field.objectColumn}`,
    `o.${field.objectColumn} AS o__${field.objectColumn}`,
  ]);

  // Do NOT filter `o.workspace_id` in the JOIN clause so a cross-workspace drift on `objects`
  // surfaces as `field_mismatch (field: "workspace_id")` instead of `missing_object_row`.
  const forwardWhere = workspaceId === undefined ? "" : "WHERE s.workspace_id = ?";
  const forwardSql = [
    `SELECT s.id AS entity_id, s.workspace_id AS entity_workspace_id, o.id AS object_id,`,
    fieldSelects.join(", "),
    `FROM ${spec.tableName} s`,
    `LEFT JOIN objects o ON o.id = s.id AND o.type_id = ?`,
    forwardWhere,
    `ORDER BY s.id`,
  ]
    .filter((part) => part.length > 0)
    .join(" ");

  const forwardParams: SQLQueryBindings[] =
    workspaceId === undefined ? [spec.entityType] : [spec.entityType, workspaceId];
  const forwardRows = sqlite.query(forwardSql).all(...forwardParams);

  for (const rawRow of forwardRows) {
    if (!isRecord(rawRow)) continue;
    const entityId = readStringColumn(rawRow.entity_id);
    const entityWorkspaceId = readStringColumn(rawRow.entity_workspace_id);
    if (rawRow.object_id === null || rawRow.object_id === undefined) {
      diffs.push({
        kind: "missing_object_row",
        entityType: spec.entityType,
        entityId,
        workspaceId: entityWorkspaceId,
      });
      continue;
    }
    for (const field of spec.fields) {
      const specializedValue = rawRow[`s__${field.objectColumn}`];
      const objectValue = rawRow[`o__${field.objectColumn}`];
      if (!Object.is(specializedValue, objectValue)) {
        diffs.push({
          kind: "field_mismatch",
          entityType: spec.entityType,
          entityId,
          workspaceId: entityWorkspaceId,
          field: field.objectColumn,
          specializedColumn: field.specializedColumn,
          specializedValue,
          objectValue,
        });
      }
    }
  }

  const reverseJoin =
    workspaceId === undefined
      ? `LEFT JOIN ${spec.tableName} s ON s.id = o.id`
      : `LEFT JOIN ${spec.tableName} s ON s.id = o.id AND s.workspace_id = o.workspace_id`;
  const reverseWhere =
    workspaceId === undefined
      ? "WHERE o.type_id = ? AND s.id IS NULL"
      : "WHERE o.type_id = ? AND o.workspace_id = ? AND s.id IS NULL";
  const reverseSql = [
    `SELECT o.id AS entity_id, o.workspace_id AS entity_workspace_id`,
    `FROM objects o`,
    reverseJoin,
    reverseWhere,
    `ORDER BY o.id`,
  ].join(" ");
  const reverseParams: SQLQueryBindings[] =
    workspaceId === undefined ? [spec.entityType] : [spec.entityType, workspaceId];
  const orphanObjectRows = sqlite.query(reverseSql).all(...reverseParams);

  for (const rawRow of orphanObjectRows) {
    if (!isRecord(rawRow)) continue;
    diffs.push({
      kind: "missing_specialized_row",
      entityType: spec.entityType,
      entityId: readStringColumn(rawRow.entity_id),
      workspaceId: readStringColumn(rawRow.entity_workspace_id),
    });
  }

  return diffs;
}

/**
 * Compares built-in specialized tables (`documents`, `tasks`, `projects`) against the canonical
 * `objects` root header using their real asymmetric column mappings.
 */
export function diffObjectsRootParity(
  sqlite: Database,
  options: ObjectRootParityOptions = {},
): ObjectRootParityDiff[] {
  const entityTypes = options.entityTypes ?? BUILT_IN_PARITY_ENTITY_TYPES;
  if (entityTypes.length === 0) return [];
  const diffs: ObjectRootParityDiff[] = [];
  for (const entityType of entityTypes) {
    diffs.push(...collectSpecParityDiffs(sqlite, PARITY_SPECS[entityType], options.workspaceId));
  }
  diffs.sort((left, right) => diffKey(left).localeCompare(diffKey(right)));
  return diffs;
}

/**
 * Throws an error with structured diagnostics if any specialized table row diverges from `objects`.
 */
export function assertObjectsRootParity(
  sqlite: Database,
  options: ObjectRootParityOptions = {},
): void {
  const diffs = diffObjectsRootParity(sqlite, options);
  if (diffs.length === 0) return;

  const missingObjects = diffs.filter((diff) => diff.kind === "missing_object_row").length;
  const missingSpecialized = diffs.filter((diff) => diff.kind === "missing_specialized_row").length;
  const fieldMismatches = diffs.filter((diff) => diff.kind === "field_mismatch").length;

  throw new Error(
    [
      `objects root parity violation: ${diffs.length} diff(s)`,
      `summary: missing_object_row=${missingObjects}, missing_specialized_row=${missingSpecialized}, field_mismatch=${fieldMismatches}`,
      `details:\n${serializeForDiagnostics(diffs)}`,
    ].join("\n"),
  );
}

/**
 * Deterministic fault raised inside `runWithFaultInjection` to simulate mid-transaction aborts
 * or crashes between transaction commit and post-commit side effects.
 */
export class FaultInjectionError extends Error {
  readonly phase: string;

  constructor(phase: string, message?: string) {
    super(message ?? `Injected fault at phase "${phase}"`);
    this.name = "FaultInjectionError";
    this.phase = phase;
  }
}

export interface FaultInjectionController {
  readonly checkpoint: (phase: string) => void;
  readonly inject: (phase: string, message?: string) => never;
}

export interface RunWithFaultInjectionOptions {
  readonly failAtPhase: string;
  readonly message?: string | undefined;
}

export type FaultInjectionOutcome<T> =
  | { readonly triggered: false; readonly value: T }
  | { readonly triggered: true; readonly error: FaultInjectionError };

/**
 * Runs an operation with deterministic fault checkpoints. Only `FaultInjectionError` is caught
 * and returned; unexpected errors propagate untouched.
 */
export async function runWithFaultInjection<T>(
  fn: (fault: FaultInjectionController) => Promise<T> | T,
  options: RunWithFaultInjectionOptions,
): Promise<FaultInjectionOutcome<T>> {
  const controller: FaultInjectionController = {
    checkpoint(phase: string): void {
      if (phase === options.failAtPhase) {
        throw new FaultInjectionError(phase, options.message);
      }
    },
    inject(phase: string, message?: string): never {
      throw new FaultInjectionError(phase, message ?? options.message);
    },
  };

  try {
    const value = await fn(controller);
    return { triggered: false, value };
  } catch (err) {
    if (err instanceof FaultInjectionError) {
      return { triggered: true, error: err };
    }
    throw err;
  }
}

export interface CloseRecoveryHandleOptions {
  /** Keeps `-wal` / `-shm` sidecar files on disk when closing to simulate an uncheckpointed crash. */
  readonly persistWal?: boolean | undefined;
}

export interface ReopenRecoveryOptions extends CreateSqliteDatabaseOptions {
  readonly foreignKeys?: boolean | undefined;
}

export interface ReopenedSqliteContext {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
  readonly kernel: InkadeDbKernel;
  readonly dbPath: string;
  readonly quickCheck: "ok";
  close(options?: CloseRecoveryHandleOptions): void;
}

function closeSqliteHandle(sqlite: Database, options?: CloseRecoveryHandleOptions): void {
  if (options?.persistWal && typeof sqlite.fileControl === "function") {
    sqlite.fileControl(SQLITE_FCNTL_PERSIST_WAL, 1);
  }
  sqlite.close();
}

function assertQuickCheckOk(sqlite: Database, dbPath: string): "ok" {
  const rows = sqlite.query("PRAGMA quick_check;").all();
  const values = rows.map((row) => (isRecord(row) ? Object.values(row)[0] : row));
  if (values.length === 0 || values.some((value) => value !== "ok")) {
    throw new Error(
      `SQLite PRAGMA quick_check failed for "${dbPath}": ${serializeForDiagnostics(values)}`,
    );
  }
  return "ok";
}

/**
 * Opens a fresh SQLite + Drizzle + InkadeDbKernel handle against an existing file-backed DB path
 * and verifies `PRAGMA quick_check === "ok"`. Closes the handle before rethrowing on failure.
 */
export function reopenSqliteRecoveryHandle(
  dbPath: string,
  options: ReopenRecoveryOptions = {},
): ReopenedSqliteContext {
  const { foreignKeys, ...createOptions } = options;
  const { sqlite, db } = createSqliteDatabase(dbPath, createOptions);
  let closed = false;
  const close = (closeOptions?: CloseRecoveryHandleOptions): void => {
    if (closed) return;
    closed = true;
    closeSqliteHandle(sqlite, closeOptions);
  };

  try {
    if (foreignKeys === false) {
      sqlite.exec("PRAGMA foreign_keys = OFF;");
    }
    const quickCheck = assertQuickCheckOk(sqlite, dbPath);
    const kernel = createInkadeDbKernel(sqlite, db);
    return {
      sqlite,
      db,
      kernel,
      dbPath,
      quickCheck,
      close,
    };
  } catch (err) {
    close();
    throw err;
  }
}

export interface FileBackedRecoveryDbOptions {
  readonly dailyDate?: string | undefined;
  readonly skipSeed?: boolean | undefined;
  readonly seedMode?: SeedMode | undefined;
  readonly foreignKeys?: boolean | undefined;
  readonly createSqliteOptions?: CreateSqliteDatabaseOptions | undefined;
}

export interface FileBackedRecoveryDbContext {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
  readonly kernel: InkadeDbKernel;
  readonly workspace: Workspace;
  readonly dbPath: string;
  readonly tempDir: string;
  close(): void;
  closeActive(options?: CloseRecoveryHandleOptions): void;
  reopen(
    options?: ReopenRecoveryOptions & {
      readonly closePrevious?: CloseRecoveryHandleOptions | undefined;
    },
  ): ReopenedSqliteContext;
}

function buildFallbackWorkspace(): Workspace {
  return {
    id: asWorkspaceId("ws_default"),
    slug: "default",
    name: "Default",
    ownerUserId: DEFAULT_LOCAL_OWNER_ID,
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };
}

/**
 * Runs a test callback with an isolated file-backed WAL SQLite database, supporting simulated
 * closes/reopens while guaranteeing handle closure and temp-directory removal in `finally`.
 */
export async function withFileBackedRecoveryDb<T>(
  fn: (ctx: FileBackedRecoveryDbContext) => Promise<T> | T,
  options: FileBackedRecoveryDbOptions = {},
): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-recovery-test-"));
  const dbPath = join(tempDir, "inkade.db");
  const trackedClosers: Array<(closeOptions?: CloseRecoveryHandleOptions) => void> = [];
  let activeClose: ((closeOptions?: CloseRecoveryHandleOptions) => void) | null = null;

  try {
    const { sqlite, db } = createSqliteDatabase(dbPath, options.createSqliteOptions);
    let initialClosed = false;
    const closeInitial = (closeOptions?: CloseRecoveryHandleOptions): void => {
      if (initialClosed) return;
      initialClosed = true;
      closeSqliteHandle(sqlite, closeOptions);
    };
    trackedClosers.push(closeInitial);
    activeClose = closeInitial;

    if (options.foreignKeys === false) {
      sqlite.exec("PRAGMA foreign_keys = OFF;");
    }

    const kernel = createInkadeDbKernel(sqlite, db);
    const seeded = options.skipSeed
      ? null
      : await seedDefaultWorkspace(kernel, {
          dailyDate: options.dailyDate ?? "2026-11-26",
          mode: options.seedMode ?? "full",
        });

    const closeActive = (closeOptions?: CloseRecoveryHandleOptions): void => {
      if (activeClose === null) return;
      const closeFn = activeClose;
      activeClose = null;
      closeFn(closeOptions);
    };

    const ctx: FileBackedRecoveryDbContext = {
      sqlite,
      db,
      kernel,
      workspace: seeded?.workspace ?? buildFallbackWorkspace(),
      dbPath,
      tempDir,
      close(): void {
        closeActive();
      },
      closeActive,
      reopen(reopenOptions = {}): ReopenedSqliteContext {
        const { closePrevious, ...handleOptions } = reopenOptions;
        if (activeClose !== null) {
          const closeFn = activeClose;
          activeClose = null;
          closeFn(closePrevious);
        }
        const reopened = reopenSqliteRecoveryHandle(dbPath, {
          ...options.createSqliteOptions,
          ...handleOptions,
        });
        const closeReopened = (closeOptions?: CloseRecoveryHandleOptions): void => {
          reopened.close(closeOptions);
        };
        trackedClosers.push(closeReopened);
        activeClose = closeReopened;
        return reopened;
      },
    };

    return await fn(ctx);
  } finally {
    for (const closeFn of trackedClosers) {
      closeFn();
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export interface IdempotentReplayRun<TResult, TSnapshot> {
  readonly runIndex: number;
  readonly result: TResult;
  readonly dbChanges: number;
  readonly snapshot: TSnapshot | undefined;
}

export interface AssertIdempotentReplayOptions<TSnapshot> {
  /** Number of consecutive executions (must be an integer >= 2; defaults to 2). */
  readonly runs?: number | undefined;
  /** When not `false`, asserts replay runs 2..N perform zero SQLite row changes. */
  readonly expectZeroDbChangesOnReplay?: boolean | undefined;
  /** Optional state snapshot taken after each run and deep-strict-compared against run 1. */
  readonly snapshot?: (() => Promise<TSnapshot> | TSnapshot) | undefined;
}

export interface IdempotentReplayReport<TResult, TSnapshot> {
  readonly runs: readonly IdempotentReplayRun<TResult, TSnapshot>[];
  readonly baselineSnapshot: TSnapshot | undefined;
  readonly replayDbChanges: readonly number[];
}

function readTotalChanges(sqlite: Database): number {
  const row = sqlite.query("SELECT total_changes() AS total").get();
  if (isRecord(row) && typeof row.total === "number") {
    return row.total;
  }
  throw new Error(`Unexpected result from SELECT total_changes(): ${serializeForDiagnostics(row)}`);
}

/**
 * Replays an operation `runs` times (default 2) and asserts that runs 2..N keep the snapshot
 * deeply identical to run 1 and (unless disabled) emit zero additional SQLite row changes.
 */
export async function assertIdempotentReplay<TResult, TSnapshot = undefined>(
  sqlite: Database,
  operation: (runIndex: number) => Promise<TResult> | TResult,
  options: AssertIdempotentReplayOptions<TSnapshot> = {},
): Promise<IdempotentReplayReport<TResult, TSnapshot>> {
  const totalRuns = options.runs ?? 2;
  if (!Number.isInteger(totalRuns) || totalRuns < 2) {
    throw new RangeError(`assertIdempotentReplay requires an integer runs >= 2, got ${String(totalRuns)}`);
  }
  const expectZeroChanges = options.expectZeroDbChangesOnReplay !== false;
  const runs: IdempotentReplayRun<TResult, TSnapshot>[] = [];
  const violations: string[] = [];
  let baselineSnapshot: TSnapshot | undefined;

  for (let runIndex = 1; runIndex <= totalRuns; runIndex += 1) {
    const beforeChanges = readTotalChanges(sqlite);
    const result = await operation(runIndex);
    const afterChanges = readTotalChanges(sqlite);
    const dbChanges = afterChanges - beforeChanges;
    const currentSnapshot = options.snapshot ? await options.snapshot() : undefined;

    runs.push({ runIndex, result, dbChanges, snapshot: currentSnapshot });

    if (runIndex === 1) {
      baselineSnapshot = currentSnapshot;
      continue;
    }

    if (expectZeroChanges && dbChanges !== 0) {
      violations.push(`run #${runIndex} modified ${dbChanges} SQLite row(s) (expected 0)`);
    }
    if (options.snapshot && !isDeepStrictEqual(baselineSnapshot, currentSnapshot)) {
      violations.push(
        [
          `run #${runIndex} snapshot diverged from run #1:`,
          `baseline: ${serializeForDiagnostics(baselineSnapshot)}`,
          `actual: ${serializeForDiagnostics(currentSnapshot)}`,
        ].join("\n"),
      );
    }
  }

  if (violations.length > 0) {
    throw new Error(
      [
        `Idempotent replay assertion failed across ${totalRuns} run(s):`,
        ...violations,
      ].join("\n"),
    );
  }

  return {
    runs,
    baselineSnapshot,
    replayDbChanges: runs.slice(1).map((run) => run.dbChanges),
  };
}

export interface QueryPlanRow {
  readonly id: number;
  readonly parent: number;
  readonly notused: number;
  readonly detail: string;
}

export interface QueryPlanExpectations {
  readonly mustMatch?: readonly (string | RegExp)[] | undefined;
  readonly mustNotMatch?: readonly (string | RegExp)[] | undefined;
  readonly mustUseIndex?: readonly string[] | undefined;
  /**
   * Table names (or SQL aliases, since SQLite EQP prints aliases) that must not be scanned via
   * full table `SCAN <table>`. `VIRTUAL TABLE INDEX` and `USING (COVERING) INDEX` scans are allowed.
   */
  readonly mustNotFullScanTables?: readonly string[] | undefined;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesPattern(detail: string, pattern: string | RegExp): boolean {
  if (typeof pattern === "string") {
    return detail.includes(pattern);
  }
  const safeFlags = pattern.flags.replace(/[gy]/g, "");
  return new RegExp(pattern.source, safeFlags).test(detail);
}

function formatPattern(pattern: string | RegExp): string {
  return typeof pattern === "string" ? JSON.stringify(pattern) : pattern.toString();
}

function formatQueryPlan(plan: readonly QueryPlanRow[]): string {
  if (plan.length === 0) return "(empty query plan)";
  return plan
    .map((row) => `  [id=${row.id} parent=${row.parent} notused=${row.notused}] ${row.detail}`)
    .join("\n");
}

const FULL_TABLE_SCAN_RE =
  /^SCAN\s+(?:TABLE\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([^\s]+))(?:\s+AS\s+[^\s]+)?(?:\s+\(|$)/i;

function isFullTableScanOf(detail: string, tableName: string): boolean {
  const trimmed = detail.trim();
  if (/\bVIRTUAL TABLE INDEX\b/i.test(trimmed)) return false;
  if (/\bUSING (?:COVERING )?INDEX\b/i.test(trimmed)) return false;
  const match = FULL_TABLE_SCAN_RE.exec(trimmed);
  if (!match) return false;
  const scannedTarget = match[1] ?? match[2] ?? match[3] ?? match[4];
  if (!scannedTarget) return false;
  return scannedTarget.toLowerCase() === tableName.toLowerCase();
}

function usesNamedIndex(detail: string, indexName: string): boolean {
  const pattern = new RegExp(
    `\\bUSING (?:COVERING )?INDEX\\s+${escapeRegExp(indexName)}(?:\\s|\\(|$)`,
    "i",
  );
  return pattern.test(detail);
}

/**
 * Runs `EXPLAIN QUERY PLAN` for `sql` with bound `params` and returns structured plan rows.
 */
export function explainQueryPlan(
  sqlite: Database,
  sql: string,
  params: readonly SQLQueryBindings[] = [],
): QueryPlanRow[] {
  const trimmed = sql.trim();
  const eqpSql = /^EXPLAIN\s+QUERY\s+PLAN\b/i.test(trimmed)
    ? trimmed
    : `EXPLAIN QUERY PLAN ${trimmed}`;
  const rawRows = sqlite.query(eqpSql).all(...params);
  return rawRows.map((rawRow) => {
    if (!isRecord(rawRow)) {
      throw new Error(`Unexpected EXPLAIN QUERY PLAN row: ${serializeForDiagnostics(rawRow)}`);
    }
    return {
      id: Number(rawRow.id ?? 0),
      parent: Number(rawRow.parent ?? 0),
      notused: Number(rawRow.notused ?? 0),
      detail: readStringColumn(rawRow.detail),
    };
  });
}

/**
 * Asserts declarative query-plan invariants against `EXPLAIN QUERY PLAN <sql>`.
 * Includes the full SQL, bound params, and formatted plan rows in any failure error.
 */
export function assertQueryPlan(
  sqlite: Database,
  sql: string,
  params: readonly SQLQueryBindings[],
  expectations: QueryPlanExpectations,
): QueryPlanRow[] {
  const plan = explainQueryPlan(sqlite, sql, params);
  const violations: string[] = [];

  if (expectations.mustMatch) {
    for (const pattern of expectations.mustMatch) {
      if (!plan.some((row) => matchesPattern(row.detail, pattern))) {
        violations.push(`mustMatch failed: no plan row matched ${formatPattern(pattern)}`);
      }
    }
  }

  if (expectations.mustNotMatch) {
    for (const pattern of expectations.mustNotMatch) {
      const matched = plan.find((row) => matchesPattern(row.detail, pattern));
      if (matched) {
        violations.push(
          `mustNotMatch failed: ${formatPattern(pattern)} matched "${matched.detail}"`,
        );
      }
    }
  }

  if (expectations.mustUseIndex) {
    for (const indexName of expectations.mustUseIndex) {
      if (!plan.some((row) => usesNamedIndex(row.detail, indexName))) {
        violations.push(`mustUseIndex failed: index "${indexName}" was not used`);
      }
    }
  }

  if (expectations.mustNotFullScanTables) {
    for (const tableName of expectations.mustNotFullScanTables) {
      const scanned = plan.find((row) => isFullTableScanOf(row.detail, tableName));
      if (scanned) {
        violations.push(
          `mustNotFullScanTables failed: full scan on "${tableName}" via "${scanned.detail}"`,
        );
      }
    }
  }

  if (violations.length > 0) {
    throw new Error(
      [
        `EXPLAIN QUERY PLAN assertion failed:`,
        ...violations.map((line) => `- ${line}`),
        `SQL:\n${sql.trim()}`,
        `Params: ${serializeForDiagnostics(params)}`,
        `Plan:\n${formatQueryPlan(plan)}`,
      ].join("\n"),
    );
  }

  return plan;
}
