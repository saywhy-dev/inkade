import type { BootstrapResponse, WhoAmIScopeResponse } from "@inkade/sdk";
import {
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "./storage.ts";

/** Bump when the persisted shape changes so stale snapshots are ignored instead of misread. */
const SESSION_SNAPSHOT_VERSION = 1;
const SESSION_SNAPSHOT_KEY_PREFIX = "inkade.offline.session-snapshot.v1:";

/**
 * Last verified non-secret session metadata (`bootstrap` + `whoami`), keyed by origin so a
 * self-hosted server and its reverse-proxied alias never serve each other's snapshot.
 * No bearer token, cookie, or scope secret is ever stored here.
 */
export interface CachedSessionSnapshot {
  readonly version: number;
  readonly identity: string;
  readonly savedAt: string;
  readonly bootstrap: BootstrapResponse;
  readonly whoami: WhoAmIScopeResponse;
}

function resolveIdentity(origin?: string): string {
  const value =
    origin ??
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://localhost");
  return value.trim().replace(/\/+$/, "");
}

function snapshotStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

function snapshotKey(origin?: string): string {
  return `${SESSION_SNAPSHOT_KEY_PREFIX}${resolveIdentity(origin)}`;
}

export function readCachedSessionSnapshot(origin?: string): CachedSessionSnapshot | null {
  const stored = readStorageJson<CachedSessionSnapshot>(snapshotStorage(), snapshotKey(origin));
  if (!stored || stored.version !== SESSION_SNAPSHOT_VERSION) return null;
  if (!stored.bootstrap || typeof stored.bootstrap.initialized !== "boolean") return null;
  if (!stored.whoami || typeof stored.whoami.workspaceId !== "string") return null;
  return stored;
}

/** Persists the latest *successfully verified* session metadata. */
export function writeCachedSessionSnapshot(
  bootstrap: BootstrapResponse,
  whoami: WhoAmIScopeResponse,
  origin?: string,
): void {
  const snapshot: CachedSessionSnapshot = {
    version: SESSION_SNAPSHOT_VERSION,
    identity: resolveIdentity(origin),
    savedAt: new Date().toISOString(),
    bootstrap,
    whoami,
  };
  writeStorageJson(snapshotStorage(), snapshotKey(origin), snapshot);
}

/** Drops the snapshot after a real auth rejection (401/403) or an identity change. */
export function clearCachedSessionSnapshot(origin?: string): void {
  removeStorageKey(snapshotStorage(), snapshotKey(origin));
}

/** Drops every persisted session snapshot across origins on explicit sign-out. */
export function clearAllCachedSessionSnapshots(): void {
  const storage = snapshotStorage();
  if (!storage) return;
  const keysToRemove: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(SESSION_SNAPSHOT_KEY_PREFIX)) {
      keysToRemove.push(key);
    }
  }
  for (const key of keysToRemove) {
    removeStorageKey(storage, key);
  }
}
