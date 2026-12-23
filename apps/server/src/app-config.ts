import { join, resolve } from "node:path";
import { DEFAULT_WORKSPACE_ID, type SeedMode } from "@inkade/db";
import type { WorkspaceId } from "@inkade/core";
import { isPlaceholderAuthSecret } from "./auth/better-auth.ts";
import { assertLocalAutoAuthIsSafe } from "./lib/host-guards.ts";
import {
  resolveProxyTrustFromEnv,
  sanitizeForwardedPrefix,
} from "./lib/forwarded-origin.ts";
import { resolveSkipWalCleanupFromEnv } from "./application/sqlite-close.ts";
import { resolveSandboxRuntimeConfig, type SandboxRuntimeConfig } from "./services/artifact-service.ts";
import {
  createBlobObjectStoreFromConfig,
  resolveBlobStoreConfigFromEnv,
  type BlobStoreConfig,
} from "./services/blob/blob-store-config.ts";
import type { BlobObjectStore } from "./services/blob/object-store.ts";
import { DEFAULT_CALENDAR_REFRESH_INTERVAL_MS } from "./services/calendar-refresh-scheduler.ts";
import type { WorkspaceRuntimeInfo } from "./services/workspace-stats-service.ts";
import {
  resolveWorkerRuntimeConfig,
  type WorkerMode,
  type WorkerRuntimeConfig,
} from "./services/worker/worker-mode.ts";
import type { CreateInkadeAppOptions } from "./types.ts";

const SYNC_BLOB_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export interface ResolvedInkadeAppConfig {
  readonly dbPath: string;
  readonly dataDir: string;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
  readonly trustProxy: boolean;
  readonly trustedProxyHops: number;
  readonly allowSignup: boolean;
  readonly seedMode: SeedMode;
  readonly configuredBasePath: string;
  readonly effectiveFrameAncestors: string;
  readonly defaultXFrameOptions: "SAMEORIGIN" | "DENY" | null;
  readonly runtimeConfig: SandboxRuntimeConfig;
  readonly sidecarSecret: string | undefined;
  readonly workerRuntime: WorkerRuntimeConfig;
  readonly ownsSqlite: boolean;
  readonly skipWalCleanup: boolean;
  readonly isMemoryDb: boolean;
  readonly effectiveDbPath: string;
  readonly syncBlobPruneIntervalMs: number;
  readonly calendarRefreshIntervalMs: number;
}

/**
 * Resolves the background ICS poll cadence: explicit option > `INKADE_CALENDAR_REFRESH_INTERVAL_MS`
 * > 15 minutes. Values under 1s are rejected so a typo cannot spin a hot loop.
 */
function resolveCalendarRefreshIntervalMs(explicit: number | undefined): number {
  if (explicit !== undefined) return explicit;
  const raw = process.env.INKADE_CALENDAR_REFRESH_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_CALENDAR_REFRESH_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1_000) return DEFAULT_CALENDAR_REFRESH_INTERVAL_MS;
  return parsed;
}

function resolveDefaultXFrameOptions(frameAncestors: string): "SAMEORIGIN" | "DENY" | null {
  const tokens = frameAncestors.split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && tokens[0] === "'self'") return "SAMEORIGIN";
  if (tokens.length === 1 && tokens[0] === "'none'") return "DENY";
  return null;
}

function resolveEffectiveDbPath(dataDir: string, dbPath: string, isMemoryDb: boolean): string {
  return isMemoryDb ? join(dataDir, "inkade.db") : dbPath;
}

function resolveSyncBlobPruneIntervalMs(): number {
  const syncBlobPruneRaw = process.env.INKADE_SYNC_BLOB_PRUNE_INTERVAL_MS?.trim();
  const syncBlobPruneIntervalEnv = syncBlobPruneRaw ? Number(syncBlobPruneRaw) : Number.NaN;
  return Number.isFinite(syncBlobPruneIntervalEnv) && syncBlobPruneIntervalEnv >= 0
    ? syncBlobPruneIntervalEnv
    : SYNC_BLOB_PRUNE_INTERVAL_MS;
}

export function resolveInkadeAppConfig(options: CreateInkadeAppOptions): ResolvedInkadeAppConfig {
  const dbPath = options.dbPath ?? process.env.INKADE_DB_PATH ?? "./data/inkade.db";
  const dataDir = resolve(options.dataDir ?? process.env.INKADE_DATA_DIR ?? "./data");
  const defaultWorkspaceId = options.defaultWorkspaceId ?? DEFAULT_WORKSPACE_ID;
  const localAutoAuth = options.localAutoAuth ?? process.env.INKADE_LOCAL_AUTO_AUTH === "true";
  // Reverse-proxy trust is a single deployment switch: when it is off, every `X-Forwarded-*`
  // header (host/proto/port/for) is ignored for origin resolution and rate-limit keying.
  const proxyTrust = resolveProxyTrustFromEnv();
  const trustProxy = options.trustProxy ?? proxyTrust.trustProxy;
  // With a trusted proxy the real client address is read from the right-hand side of the
  // X-Forwarded-For chain (the segment appended by our own proxy). The left-most segment is
  // client-controlled under append-mode proxies and must never key a rate-limit bucket.
  const trustedProxyHops = proxyTrust.trustedProxyHops;
  const allowSignup = options.allowSignup ?? process.env.INKADE_ALLOW_SIGNUP === "true";
  // An explicit unseeded target keeps the workspace shell (spaces + workflow states) but
  // creates no example documents, so blank_remote migration can start from a truly empty DB.
  const seedMode =
    options.seedMode ?? (process.env.INKADE_SKIP_SEED === "true" ? "structure_only" : "full");
  const configuredBasePath = sanitizeForwardedPrefix(
    options.basePath ?? process.env.INKADE_BASE_PATH,
  );
  const frameAncestorsRaw = (
    options.frameAncestors ??
    process.env.INKADE_FRAME_ANCESTORS ??
    ""
  )
    .replace(/[\r\n]/g, "")
    .trim();
  const effectiveFrameAncestors = frameAncestorsRaw || "'self'";
  const defaultXFrameOptions = resolveDefaultXFrameOptions(effectiveFrameAncestors);

  const runtimeConfig = resolveSandboxRuntimeConfig({
    appOrigin: options.appOrigin,
    baseURL: options.baseURL,
    sandboxOrigin: options.sandboxOrigin,
    sandboxSameSite: options.sandboxSameSite,
    sandboxAllowedNetworkOrigins: options.sandboxAllowedNetworkOrigins,
    frameAncestors: frameAncestorsRaw || undefined,
  });

  const effectiveAuthSecret =
    options.authSecret ??
    process.env.INKADE_AUTH_SECRET ??
    process.env.BETTER_AUTH_SECRET;
  // A shipped placeholder secret in production forges auth cookies for anyone who reads this repo.
  if (process.env.NODE_ENV === "production" && isPlaceholderAuthSecret(effectiveAuthSecret)) {
    throw new Error(
      "INKADE_AUTH_SECRET must be a random secret of at least 32 characters in production; " +
        "refusing to start with a missing, short, or placeholder secret",
    );
  }
  assertLocalAutoAuthIsSafe(localAutoAuth);

  const sidecarSecret =
    options.sidecarSecret === undefined ? undefined : options.sidecarSecret.trim();
  if (sidecarSecret !== undefined && sidecarSecret.length === 0) {
    throw new Error("sidecarSecret must be a non-empty string when configured");
  }

  // Compute-plane startup gate: `remote` without a >=32 char secret fails closed here, before the
  // database is opened; `embedded` without a secret simply disables `/internal/worker/*` (404).
  const workerRuntime = resolveWorkerRuntimeConfig({
    env: process.env,
    mode: options.workerMode,
    secret: options.workerSecret,
  });

  const ownsSqlite = options.dbBundle === undefined;
  // Litestream deployments set INKADE_SQLITE_WAL_CLEANUP=false so shutdown keeps WAL mode and the
  // -wal/-shm sidecars for the replicator; desktop sidecar and default single-container boots stay
  // on the clean-exit path. Resolved here (not in teardown) so a bad value fails closed at startup.
  const skipWalCleanup = ownsSqlite ? resolveSkipWalCleanupFromEnv(process.env) : false;
  const isMemoryDb = dbPath === ":memory:" || dbPath.startsWith("file::memory:");
  const effectiveDbPath = resolveEffectiveDbPath(dataDir, dbPath, isMemoryDb);

  return {
    dbPath,
    dataDir,
    defaultWorkspaceId,
    localAutoAuth,
    trustProxy,
    trustedProxyHops,
    allowSignup,
    seedMode,
    configuredBasePath,
    effectiveFrameAncestors,
    defaultXFrameOptions,
    runtimeConfig,
    sidecarSecret,
    workerRuntime,
    ownsSqlite,
    skipWalCleanup,
    isMemoryDb,
    effectiveDbPath,
    syncBlobPruneIntervalMs: resolveSyncBlobPruneIntervalMs(),
    calendarRefreshIntervalMs: resolveCalendarRefreshIntervalMs(options.calendarRefreshIntervalMs),
  };
}

function resolveAppBlobStoreConfig(
  options: CreateInkadeAppOptions,
  dataDir: string,
  dbPath: string,
  isMemoryDb: boolean,
): BlobStoreConfig {
  return resolveBlobStoreConfigFromEnv({
    env: process.env,
    dataDir,
    dbPath: resolveEffectiveDbPath(dataDir, dbPath, isMemoryDb),
    ...(options.syncStagingDir !== undefined ? { syncStagingDir: options.syncStagingDir } : {}),
  });
}

export function resolveAppBlobStore(
  options: CreateInkadeAppOptions,
  dataDir: string,
  dbPath: string,
  isMemoryDb: boolean,
): { readonly blobStore: BlobObjectStore; readonly blobStoreConfig: BlobStoreConfig | undefined } {
  if (options.blobStore !== undefined) {
    // A caller-injected store bypasses S3 credential/endpoint resolution; create-services still
    // validates the local path layout from env/dataDir.
    return { blobStore: options.blobStore, blobStoreConfig: undefined };
  }
  const blobStoreConfig = resolveAppBlobStoreConfig(options, dataDir, dbPath, isMemoryDb);
  return {
    blobStore: createBlobObjectStoreFromConfig(blobStoreConfig),
    blobStoreConfig,
  };
}

/** Read-only topology for unrestricted admins: only the validated bucket name crosses the wire. */
export function resolveAppRuntimeInfo(
  blobStoreConfig: BlobStoreConfig | undefined,
  blobStore: BlobObjectStore,
  workerMode: WorkerMode,
): WorkspaceRuntimeInfo {
  const blobDriver = blobStoreConfig?.driver ?? blobStore.driver;
  if (blobDriver === "s3" && blobStoreConfig?.driver === "s3") {
    return { blobDriver, blobBucket: blobStoreConfig.s3.bucket, workerMode };
  }
  return { blobDriver, workerMode };
}
