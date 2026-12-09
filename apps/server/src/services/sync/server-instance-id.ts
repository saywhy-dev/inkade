import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createClientDeterministicId, ID_PREFIXES } from "@inkade/core";

export const SERVER_INSTANCE_ID_FILENAME = "server-instance-id" as const;

const SERVER_INSTANCE_ID_RE = /^srv_[0-9A-Za-z_-]{10,128}$/;
const MEMORY_CACHE_KEY = ":memory:";

const fallbackInstanceIdCache = new Map<string, string>();

function generateServerInstanceId(): string {
  const docId = createClientDeterministicId(ID_PREFIXES.document);
  const ulid = docId.slice(ID_PREFIXES.document.length + 1);
  return `srv_${ulid}`;
}

function getOrCreateFallbackId(cacheKey: string): string {
  const existing = fallbackInstanceIdCache.get(cacheKey);
  if (existing) {
    return existing;
  }
  const created = generateServerInstanceId();
  fallbackInstanceIdCache.set(cacheKey, created);
  return created;
}

function readPersistedId(filePath: string): string | null {
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    return SERVER_INSTANCE_ID_RE.test(raw) ? raw : null;
  } catch {
    // intentional-fallback: a missing/unreadable instance-id file is expected on first boot and
    // on read-only filesystems; the caller derives a process-scoped fallback id instead.
    return null;
  }
}

/**
 * Resolves or atomically persists a stable `srv_<ulid>` identifier under `<dataDir>/server-instance-id`.
 * Falls back to a process-scoped stable ID for `:memory:` or read-only data directories.
 */
export function resolveOrCreateServerInstanceId(dataDir: string): string {
  const trimmed = dataDir.trim();
  if (!trimmed || trimmed === MEMORY_CACHE_KEY) {
    return getOrCreateFallbackId(MEMORY_CACHE_KEY);
  }

  const resolvedDir = resolve(trimmed);
  const targetPath = join(resolvedDir, SERVER_INSTANCE_ID_FILENAME);

  const existing = readPersistedId(targetPath);
  if (existing) {
    return existing;
  }

  const cachedFallback = fallbackInstanceIdCache.get(resolvedDir);
  if (cachedFallback) {
    return cachedFallback;
  }

  const candidate = generateServerInstanceId();
  const tmpPath = join(
    resolvedDir,
    `.${SERVER_INSTANCE_ID_FILENAME}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`,
  );

  try {
    mkdirSync(resolvedDir, { recursive: true });
    writeFileSync(tmpPath, `${candidate}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      linkSync(tmpPath, targetPath);
    } catch (linkErr) {
      const code =
        linkErr instanceof Error && "code" in linkErr
          ? (linkErr as { readonly code?: unknown }).code
          : undefined;
      if (code === "EEXIST") {
        const winner = readPersistedId(targetPath);
        if (winner) {
          return winner;
        }
        renameSync(tmpPath, targetPath);
        return candidate;
      }
      renameSync(tmpPath, targetPath);
      return candidate;
    }
    return candidate;
  } catch {
    // intentional-fallback: atomic persist can fail on read-only or quota-limited disks; a
    // process-scoped fallback keeps sync operational, with a fresh id on next process start.
    return getOrCreateFallbackId(resolvedDir);
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      // intentional-fallback: the temp file is already renamed by the happy path, or was never
      // created; cleanup failure must not mask the resolved instance id.
    }
  }
}
