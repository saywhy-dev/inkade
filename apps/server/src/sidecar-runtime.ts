import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Database } from "bun:sqlite";
import { isPlainRecord } from "@inkade/core";
import { createSqliteHotBackup } from "@inkade/db";

export interface CloudSyncDetectionResult {
  readonly isCloudSynced: boolean;
  readonly provider: string | null;
  readonly resolvedPath: string;
}

export interface SidecarLockHandle {
  readonly lockPath: string;
  release(): void;
}

export interface LocalServerDiscoveryInfo {
  readonly url: string;
  readonly port: number;
  readonly pid: number;
  readonly serverInstanceId: string;
  readonly dataDir: string;
  readonly updatedAt: string;
  readonly secret?: string | undefined;
}

export class SidecarLockError extends Error {
  readonly code = "SIDECAR_LOCKED" as const;

  constructor(
    public readonly lockPath: string,
    public readonly holderPid: number | null,
    message?: string,
  ) {
    super(
      message ??
        (holderPid !== null
          ? `Inkade sidecar lock "${lockPath}" is already held by live process ${holderPid}`
          : `Inkade sidecar lock "${lockPath}" is currently held by another process`),
    );
    this.name = "SidecarLockError";
  }
}

export function resolvePathFollowingSymlinks(rawPath: string): string {
  const absPath = resolve(rawPath);
  const tailSegments: string[] = [];
  let cursor = absPath;

  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return absPath;
    }
    tailSegments.unshift(basename(cursor));
    cursor = parent;
  }

  let realBase: string;
  try {
    realBase = realpathSync(cursor);
  } catch {
    realBase = cursor;
  }

  return tailSegments.length > 0 ? join(realBase, ...tailSegments) : realBase;
}

function matchCloudProviderBySegments(resolvedPath: string): string | null {
  const normalized = resolvedPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  const lower = segments.map((s) => s.toLowerCase());

  for (let i = 0; i < lower.length; i += 1) {
    const seg = lower[i];
    if (seg === undefined) continue;
    const prev = i > 0 ? lower[i - 1] : undefined;
    const next = i + 1 < lower.length ? lower[i + 1] : undefined;

    if (
      (seg === "library" && next === "mobile documents") ||
      seg.includes("com~apple~clouddocs") ||
      seg === "icloud drive"
    ) {
      return "iCloud";
    }

    if (
      seg === "onedrive" ||
      seg.startsWith("onedrive - ") ||
      seg.startsWith("onedrive-") ||
      (prev === "cloudstorage" && seg.startsWith("onedrive"))
    ) {
      return "OneDrive";
    }

    if (
      seg === "dropbox" ||
      seg.startsWith("dropbox (") ||
      (prev === "cloudstorage" && seg.startsWith("dropbox"))
    ) {
      return "Dropbox";
    }

    if (
      seg === "google drive" ||
      seg === "my drive" ||
      seg === "googledrive" ||
      seg.startsWith("googledrive-") ||
      (prev === "cloudstorage" && seg.startsWith("googledrive"))
    ) {
      return "Google Drive";
    }
  }

  return null;
}

function hasSyncthingMarkerInAncestors(resolvedPath: string): boolean {
  let cursor = resolvedPath;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return false;
    }
    cursor = parent;
  }

  while (true) {
    if (existsSync(join(cursor, ".stfolder"))) {
      return true;
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      return false;
    }
    cursor = parent;
  }
}

/**
 * Resolves symlinks and detects whether `dirPath` resides inside a cloud-synced folder
 * (iCloud, OneDrive, Dropbox, Google Drive, or Syncthing) where SQLite WAL databases risk corruption.
 */
export function detectCloudSyncedPath(dirPath: string): CloudSyncDetectionResult {
  const resolvedPath = resolvePathFollowingSymlinks(dirPath);
  const provider = matchCloudProviderBySegments(resolvedPath);
  if (provider) {
    return {
      isCloudSynced: true,
      provider,
      resolvedPath,
    };
  }
  if (hasSyncthingMarkerInAncestors(resolvedPath)) {
    return {
      isCloudSynced: true,
      provider: "Syncthing",
      resolvedPath,
    };
  }
  return {
    isCloudSynced: false,
    provider: null,
    resolvedPath,
  };
}

interface SidecarLockPayload {
  readonly pid: number;
  readonly lockToken: string;
  readonly createdAt: string;
}

function readSidecarLockPayload(lockPath: string): Partial<SidecarLockPayload> | null {
  try {
    const raw = readFileSync(lockPath, "utf8").trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      return { pid: Number(raw) };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    const pid = typeof parsed.pid === "number" && Number.isInteger(parsed.pid) ? parsed.pid : undefined;
    const lockToken = typeof parsed.lockToken === "string" ? parsed.lockToken : undefined;
    const createdAt = typeof parsed.createdAt === "string" ? parsed.createdAt : undefined;
    return {
      ...(pid !== undefined ? { pid } : {}),
      ...(lockToken !== undefined ? { lockToken } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
    };
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { readonly code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/**
 * Acquires an exclusive process lock at `<dataDir>/sidecar.lock` using atomic link/O_EXCL
 * creation, stale PID liveness probing, and an open file descriptor held for process lifetime.
 */
export function acquireSidecarLock(dataDir: string): SidecarLockHandle {
  const resolvedDir = resolve(dataDir);
  mkdirSync(resolvedDir, { recursive: true });
  const lockPath = join(resolvedDir, "sidecar.lock");
  const lockToken = randomUUID();
  const payloadText = `${JSON.stringify({
    pid: process.pid,
    lockToken,
    createdAt: new Date().toISOString(),
  } satisfies SidecarLockPayload)}\n`;

  let heldFd: number | null = null;
  const maxAttempts = 8;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const tmpPath = join(resolvedDir, `.sidecar.lock.${process.pid}.${lockToken}.${attempt}.tmp`);
    try {
      writeFileSync(tmpPath, payloadText, { encoding: "utf8", mode: 0o600 });
      try {
        linkSync(tmpPath, lockPath);
        heldFd = openSync(lockPath, constants.O_RDONLY);
        break;
      } catch (linkErr) {
        const code = getErrnoCode(linkErr);
        if (code !== "EEXIST" && code !== "EPERM" && code !== "EXDEV" && code !== "ENOSYS") {
          throw linkErr;
        }
        if (code !== "EEXIST") {
          const fd = openSync(
            lockPath,
            constants.O_CREAT | constants.O_EXCL | constants.O_RDWR,
            0o600,
          );
          writeSync(fd, payloadText);
          heldFd = fd;
          break;
        }
      }
    } catch (openErr) {
      if (getErrnoCode(openErr) !== "EEXIST") {
        throw openErr;
      }
    } finally {
      try {
        unlinkSync(tmpPath);
      } catch (cleanupErr) {
        if (getErrnoCode(cleanupErr) !== "ENOENT") {
          console.warn("[sidecar] failed to remove lock staging file:", tmpPath, cleanupErr);
        }
      }
    }

    // Lock already exists; inspect holder PID and reclaim only if confirmed stale.
    const existing = readSidecarLockPayload(lockPath);
    if (existing?.pid !== undefined && isProcessAlive(existing.pid)) {
      throw new SidecarLockError(lockPath, existing.pid);
    }

    try {
      const stat = statSync(lockPath);
      // If a brand-new O_EXCL file is mid-write on Windows, avoid clobbering it prematurely.
      if (!existing && Date.now() - stat.mtimeMs < 200 && attempt < maxAttempts - 1) {
        continue;
      }
      unlinkSync(lockPath);
    } catch (unlinkErr) {
      if (getErrnoCode(unlinkErr) !== "ENOENT") {
        throw new SidecarLockError(lockPath, existing?.pid ?? null);
      }
    }
  }

  if (heldFd === null) {
    const existing = readSidecarLockPayload(lockPath);
    throw new SidecarLockError(lockPath, existing?.pid ?? null);
  }

  let released = false;
  return {
    lockPath,
    release: () => {
      if (released) return;
      released = true;
      try {
        if (heldFd !== null) {
          closeSync(heldFd);
        }
      } catch (closeErr) {
        console.warn("[sidecar] failed to close held lock file descriptor:", lockPath, closeErr);
      }
      try {
        const current = readSidecarLockPayload(lockPath);
        if (
          current?.lockToken === lockToken ||
          (current?.lockToken === undefined && current?.pid === process.pid)
        ) {
          unlinkSync(lockPath);
        }
      } catch (unlinkErr) {
        if (getErrnoCode(unlinkErr) !== "ENOENT") {
          console.warn("[sidecar] failed to remove lock file:", lockPath, unlinkErr);
        }
      }
    },
  };
}

export type SidecarFetchHandler<T> = (
  req: Request,
  server: Bun.Server<T>,
) => Response | Promise<Response | undefined> | undefined;

/**
 * Binds the local Sidecar HTTP/WebSocket server strictly to `127.0.0.1`,
 * trying `preferredPort` (3456 by default) first and falling back to `:0` only on `EADDRINUSE`.
 */
export function bindSidecarServer<T = unknown>(
  fetchHandler: SidecarFetchHandler<T>,
  websocket?: Bun.WebSocketHandler<T>,
  preferredPort = 3456,
): Bun.Server<T> {
  const listenOnPort = (port: number): Bun.Server<T> => {
    if (websocket) {
      return Bun.serve<T>({
        hostname: "127.0.0.1",
        port,
        fetch: fetchHandler,
        websocket,
        idleTimeout: 120,
      });
    }
    return Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: async (req, server) =>
        (await fetchHandler(req, server as unknown as Bun.Server<T>)) ??
        new Response("Not Found", { status: 404 }),
      idleTimeout: 120,
    }) as unknown as Bun.Server<T>;
  };

  if (preferredPort <= 0) {
    return listenOnPort(0);
  }

  try {
    return listenOnPort(preferredPort);
  } catch (err) {
    if (getErrnoCode(err) === "EADDRINUSE") {
      return listenOnPort(0);
    }
    throw err;
  }
}

export function resolveLocalServerDiscoveryPath(configDir?: string): string {
  if (configDir) {
    return join(resolve(configDir), "local-server.json");
  }
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome) {
    return join(resolve(xdgConfigHome), "inkade", "local-server.json");
  }
  return join(homedir(), ".config", "inkade", "local-server.json");
}

function assertLoopbackDiscoveryUrl(rawUrl: string, port: number): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid local-server.json discovery URL: "${rawUrl}"`);
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.port !== String(port) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      `Refusing to write local-server.json for non-loopback or port-mismatched URL: "${rawUrl}"`,
    );
  }
  return parsed.origin;
}

/**
 * Atomically writes `~/.config/inkade/local-server.json` with restrictive `0600` permissions
 * (`0700` parent directory) so local CLI/MCP bridges can discover and authenticate to the active Sidecar.
 */
export function writeLocalServerDiscoveryFile(
  info: LocalServerDiscoveryInfo,
  configDir?: string,
): string {
  const normalizedOrigin = assertLoopbackDiscoveryUrl(info.url, info.port);
  // Fall back to INKADE_SIDECAR_SECRET when callers omit info.secret (e.g. sidecar entrypoint).
  const rawSecret =
    info.secret !== undefined ? info.secret : process.env.INKADE_SIDECAR_SECRET;
  const normalizedSecret =
    typeof rawSecret === "string" && rawSecret.trim().length > 0
      ? rawSecret.trim()
      : undefined;
  if (normalizedSecret && !/^[!-~]{1,512}$/.test(normalizedSecret)) {
    throw new Error("Refusing to persist malformed sidecar secret in local-server.json");
  }

  const payload: LocalServerDiscoveryInfo = {
    url: normalizedOrigin,
    port: info.port,
    pid: info.pid,
    serverInstanceId: info.serverInstanceId,
    dataDir: info.dataDir,
    updatedAt: info.updatedAt,
    ...(normalizedSecret ? { secret: normalizedSecret } : {}),
  };

  const targetPath = resolveLocalServerDiscoveryPath(configDir);
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(dir, 0o700);
  }

  const tmpPath = join(dir, `.local-server.${process.pid}.${randomUUID()}.tmp`);
  let tmpFd: number | null = null;
  try {
    tmpFd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    writeSync(tmpFd, `${JSON.stringify(payload, null, 2)}\n`, undefined, "utf8");
    closeSync(tmpFd);
    tmpFd = null;
    if (process.platform !== "win32") {
      chmodSync(tmpPath, 0o600);
    }
    renameSync(tmpPath, targetPath);
    if (process.platform !== "win32") {
      chmodSync(targetPath, 0o600);
    }
    return targetPath;
  } catch (err) {
    if (tmpFd !== null) {
      try {
        closeSync(tmpFd);
      } catch (closeErr) {
        console.warn("[sidecar] failed to close discovery staging file descriptor:", tmpPath, closeErr);
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch (cleanupErr) {
      if (getErrnoCode(cleanupErr) !== "ENOENT") {
        console.warn("[sidecar] failed to remove discovery staging file:", tmpPath, cleanupErr);
      }
    }
    throw err;
  }
}

/**
 * Removes `~/.config/inkade/local-server.json` on shutdown only when owned by `pid`.
 */
export function removeLocalServerDiscoveryFile(pid: number, configDir?: string): void {
  const targetPath = resolveLocalServerDiscoveryPath(configDir);
  try {
    const raw = readFileSync(targetPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed) && parsed.pid === pid) {
      unlinkSync(targetPath);
    }
  } catch (err) {
    if (getErrnoCode(err) !== "ENOENT") {
      console.warn("[sidecar] failed to remove local-server.json:", targetPath, err);
    }
  }
}

export interface StdinWatchdogStream {
  on(event: "end" | "close" | "data" | "error", listener: (...args: unknown[]) => void): unknown;
  off?(event: "end" | "close" | "data" | "error", listener: (...args: unknown[]) => void): unknown;
  removeListener?(
    event: "end" | "close" | "data" | "error",
    listener: (...args: unknown[]) => void,
  ): unknown;
  pause?(): unknown;
  resume?(): unknown;
}

/**
 * Watches the parent-piped stdin stream for EOF (`end`/`close`) so the Sidecar exits
 * gracefully with a WAL checkpoint if the parent Desktop shell terminates unexpectedly.
 */
export function startStdinEofWatchdog(
  onEof: () => void,
  stream: StdinWatchdogStream = process.stdin,
): () => void {
  let triggered = false;
  let stopped = false;

  const detach = (
    event: "end" | "close" | "data" | "error",
    listener: (...args: unknown[]) => void,
  ) => {
    if (typeof stream.off === "function") {
      stream.off(event, listener);
    } else if (typeof stream.removeListener === "function") {
      stream.removeListener(event, listener);
    }
  };

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    // `resume()` keeps the piped parent stdin flowing to EOF; undo it on shutdown so an
    // owned stream cannot hold the process open after the watchdog is detached.
    stream.pause?.();
    detach("end", handleEof);
    detach("close", handleEof);
    detach("data", drainData);
    detach("error", handleError);
  };

  const handleEof = () => {
    if (triggered || stopped) return;
    triggered = true;
    cleanup();
    onEof();
  };

  const handleError = () => {
    handleEof();
  };

  const drainData = () => {
    /* keep stream flowing so EOF is delivered immediately when parent pipe closes */
  };

  stream.on("end", handleEof);
  stream.on("close", handleEof);
  stream.on("data", drainData);
  stream.on("error", handleError);
  stream.resume?.();

  return cleanup;
}

/**
 * Creates a rotating startup SQLite hot backup via `VACUUM INTO` in `<dataDir>/backups/`
 * keeping up to 3 recent backups.
 */
export function runStartupHotBackup(sqlite: Database, dataDir: string): string {
  const backupDir = join(resolve(dataDir), "backups");
  return createSqliteHotBackup(sqlite, backupDir, "startup", 3);
}
