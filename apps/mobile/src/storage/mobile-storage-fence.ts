import {
  isStorageMigrationTerminalComplete,
  parseStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  type LocalCodecParseFailureReason,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString } from "./kv.ts";

export class MobileStaleWriterError extends Error {
  readonly code = "STALE_WRITER_BLOCKED" as const;
  readonly dbName: string;
  constructor(dbName: string, message: string) {
    super(message);
    this.name = "MobileStaleWriterError";
    this.dbName = dbName;
  }
}

export type PersistedStorageMigrationInspection =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly record: StorageMigrationRecord }
  | {
      readonly status: "corrupt";
      readonly key: string;
      readonly reason: LocalCodecParseFailureReason;
      readonly detail: string;
      readonly raw: string;
    };

let nativePathGeneration = 0;
const migratedSourceDbNames = new Map<string, string>();
const migrationGenerationFloor = new Map<string, number>();

function resolveDbNameForFence(namespaceOrDbName: string): string {
  if (namespaceOrDbName.endsWith(".db")) {
    return namespaceOrDbName;
  }
  const clean = namespaceOrDbName.trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  if (!clean || clean === "default") {
    return "inkade-mobile-sync.db";
  }
  return `inkade-sync-${clean}.db`;
}

export function getMobileNativePathGeneration(): number {
  return nativePathGeneration;
}

export function bumpMobileNativePathGeneration(): number {
  nativePathGeneration += 1;
  return nativePathGeneration;
}

export function resetMobileStorageFenceForTesting(): void {
  nativePathGeneration = 0;
  migratedSourceDbNames.clear();
  migrationGenerationFloor.clear();
}

export function readPersistedMobileStorageMigrationRecord(
  readKey: (key: string) => string | null = readKvString,
): PersistedStorageMigrationInspection {
  const key = MOBILE_KV_KEYS.storageMigrationV3ToV4;
  const raw = readKey(key);
  const parsed = parseStorageMigrationRecord(raw);
  if (parsed === null || raw === null) {
    return { status: "missing" };
  }
  if (!parsed.ok) {
    return {
      status: "corrupt",
      key,
      reason: parsed.reason,
      detail: parsed.detail,
      raw,
    };
  }
  return { status: "ok", record: parsed.value };
}

/**
 * Records a committed storage migration cutover in memory and advances `nativePathGeneration`
 * so any handle opened prior to commit is rejected fail-closed as a stale writer.
 */
export function commitMobileMigrationFence(sourceDbName: string, targetDbName: string): number {
  const resolvedSource = resolveDbNameForFence(sourceDbName);
  const resolvedTarget = resolveDbNameForFence(targetDbName);
  const nextGen = bumpMobileNativePathGeneration();
  migratedSourceDbNames.set(resolvedSource, resolvedTarget);
  migrationGenerationFloor.set(resolvedSource, nextGen);
  migrationGenerationFloor.set(resolvedTarget, nextGen);
  return nextGen;
}

/**
 * Throws `MobileStaleWriterError` when a caller attempts to open or mutate a database retired by
 * a committed/verified/completed migration, when its handle generation precedes the migration
 * commit floor, or when the persisted migration record itself is corrupt.
 */
export function assertMobileDbNotStaleForMigration(
  namespaceOrDbName: string,
  openGeneration?: number,
  readKey: (key: string) => string | null = readKvString,
): void {
  const dbName = resolveDbNameForFence(namespaceOrDbName);
  const retiredTarget = migratedSourceDbNames.get(dbName);
  if (retiredTarget !== undefined) {
    throw new MobileStaleWriterError(
      dbName,
      `Refusing stale write to migrated source database "${dbName}" (cut over to "${retiredTarget}")`,
    );
  }
  const floorGen = migrationGenerationFloor.get(dbName);
  if (openGeneration !== undefined && floorGen !== undefined && openGeneration < floorGen) {
    throw new MobileStaleWriterError(
      dbName,
      `Refusing stale write to "${dbName}" from generation ${openGeneration} (< ${floorGen})`,
    );
  }
  const persisted = readPersistedMobileStorageMigrationRecord(readKey);
  if (persisted.status === "corrupt") {
    throw new MobileStaleWriterError(
      dbName,
      `Storage migration record is corrupt (${persisted.reason}): ${persisted.detail}`,
    );
  }
  if (
    persisted.status === "ok" &&
    (shouldResumeStorageMigrationForward(persisted.record) ||
      isStorageMigrationTerminalComplete(persisted.record))
  ) {
    const persistedFromDb = resolveDbNameForFence(persisted.record.fromNamespace);
    const persistedToDb = resolveDbNameForFence(persisted.record.toNamespace);
    if (dbName === persistedFromDb && dbName !== persistedToDb) {
      throw new MobileStaleWriterError(
        dbName,
        `Refusing stale access to migrated source database "${dbName}" (phase "${persisted.record.phase}", target "${persistedToDb}")`,
      );
    }
  }
}

export function isMobileDbWriteBlockedByMigration(
  namespaceOrDbName: string,
  openGeneration?: number,
): boolean {
  try {
    assertMobileDbNotStaleForMigration(namespaceOrDbName, openGeneration);
    return false;
  } catch (err) {
    if (err instanceof MobileStaleWriterError) {
      return true;
    }
    throw err;
  }
}

const READ_ONLY_SQL_RE = /^(?:SELECT|EXPLAIN|VALUES)\b/i;
const READ_ONLY_PRAGMA_RE = /^PRAGMA\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:\([^)]*\))?\s*;?\s*$/i;

export function isMutatingSqliteStatement(sql: string): boolean {
  const trimmed = sql.trimStart();
  if (!trimmed) return false;
  if (READ_ONLY_SQL_RE.test(trimmed)) return false;
  if (READ_ONLY_PRAGMA_RE.test(trimmed)) return false;
  return true;
}
