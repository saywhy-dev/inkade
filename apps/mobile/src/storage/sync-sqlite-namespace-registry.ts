import { ignoreExpectedError } from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  closeExpoSqliteDb,
  createExpoSqliteExecutor,
  tryImportExpoSqliteModule,
  type ExpoSqliteDatabaseLike,
} from "./expo-sqlite-helpers.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, writeKvString } from "./kv.ts";
import { isLocalVaultDbName } from "./local-vault-id.ts";

export const MOBILE_SYNC_REGISTRY_DB_NAME = "inkade-mobile-sync-registry.db";

let registryDbHandle: ExpoSqliteDatabaseLike | null = null;
let registryExecutorPromise: Promise<SqliteExecutor> | null = null;
let registryOpTail: Promise<void> = Promise.resolve();

function enqueueRegistryOp<T>(task: () => Promise<T>): Promise<T> {
  const next = registryOpTail.then(task, task);
  registryOpTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function openMobileSyncRegistryExecutor(): Promise<SqliteExecutor | null> {
  if (!registryExecutorPromise) {
    registryExecutorPromise = (async () => {
      const sqlite = await tryImportExpoSqliteModule();
      if (!sqlite) {
        throw new Error("expo-sqlite runtime unavailable");
      }
      const db = await sqlite.openDatabaseAsync(MOBILE_SYNC_REGISTRY_DB_NAME);
      registryDbHandle = db;
      const executor = createExpoSqliteExecutor(db);
      try {
        await executor.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
      } catch (error) {
        console.warn("[mobile-sync-registry] WAL tuning skipped", error);
      }
      await executor.exec(
        "CREATE TABLE IF NOT EXISTS known_sync_namespaces (db_name TEXT PRIMARY KEY, updated_at TEXT NOT NULL);",
      );
      return executor;
    })().catch((err) => {
      registryExecutorPromise = null;
      registryDbHandle = null;
      throw err;
    });
  }
  try {
    return await registryExecutorPromise;
  } catch (err) {
    ignoreExpectedError(err, "storage_unavailable");
    return null;
  }
}

function readKnownNamespacesFromKv(): string[] {
  const raw = readKvString(MOBILE_KV_KEYS.syncKnownNamespaces);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return [];
  }
}

function writeKnownNamespacesToKv(dbNames: readonly string[]): void {
  if (dbNames.length === 0) {
    removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
    return;
  }
  writeKvString(MOBILE_KV_KEYS.syncKnownNamespaces, JSON.stringify(dbNames));
}

export async function recordKnownMobileSyncDb(dbName: string): Promise<void> {
  if (!dbName || dbName === MOBILE_SYNC_REGISTRY_DB_NAME || isLocalVaultDbName(dbName)) return;
  const nowIso = new Date().toISOString();
  const known = new Set<string>(readKnownNamespacesFromKv());
  if (!known.has(dbName)) {
    known.add(dbName);
    writeKnownNamespacesToKv([...known]);
  }
  await enqueueRegistryOp(async () => {
    const registry = await openMobileSyncRegistryExecutor();
    if (!registry) return;
    await registry.run(
      "INSERT INTO known_sync_namespaces (db_name, updated_at) VALUES (?, ?) ON CONFLICT(db_name) DO UPDATE SET updated_at = excluded.updated_at",
      [dbName, nowIso],
    );
  });
}

export async function removePersistedKnownMobileSyncDb(dbName: string): Promise<void> {
  const remaining = readKnownNamespacesFromKv().filter((entry) => entry !== dbName);
  writeKnownNamespacesToKv(remaining);
  await enqueueRegistryOp(async () => {
    const registry = await openMobileSyncRegistryExecutor();
    if (!registry) return;
    await registry.run("DELETE FROM known_sync_namespaces WHERE db_name = ?", [dbName]);
  });
}

export async function listPersistedKnownMobileSyncDbs(): Promise<string[]> {
  const known = new Set<string>(readKnownNamespacesFromKv());
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    try {
      const rows = await registry.all<{ readonly db_name?: unknown }>(
        "SELECT db_name FROM known_sync_namespaces",
      );
      for (const row of rows) {
        if (typeof row.db_name === "string" && row.db_name.trim().length > 0) {
          known.add(row.db_name);
        }
      }
    } catch (error) {
      console.warn("[mobile-sync-registry] failed reading known_sync_namespaces", error);
    }
  }
  return [...known];
}

export async function clearPersistedKnownMobileSyncDbsIfEmpty(): Promise<void> {
  const remainingKv = readKnownNamespacesFromKv();
  if (remainingKv.length > 0) return;
  removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    await registry.run("DELETE FROM known_sync_namespaces");
  }
  if (registryDbHandle) {
    const handle = registryDbHandle;
    registryDbHandle = null;
    registryExecutorPromise = null;
    await closeExpoSqliteDb(handle);
  }
}

export function resetMobileSyncNamespaceRegistryForTesting(): void {
  registryExecutorPromise = null;
  registryDbHandle = null;
  registryOpTail = Promise.resolve();
}
