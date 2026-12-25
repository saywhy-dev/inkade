import { join, resolve } from "node:path";
import { ignoreExpectedError } from "@inkade/core";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
import { formatMemoryDiagnosticsLogSummary } from "./lib/memory-diagnostics.ts";
import { resolveMemoryProfile, type ResolvedMemoryProfile } from "./lib/memory-profile.ts";
import { configureServerTokenCountingFromEnv } from "./lib/token-counting-config.ts";
import type { CreateInkadeAppOptions } from "./types.ts";
import {
  acquireSidecarLock,
  bindSidecarServer,
  detectCloudSyncedPath,
  removeLocalServerDiscoveryFile,
  runStartupHotBackup,
  startStdinEofWatchdog,
  writeLocalServerDiscoveryFile,
  type SidecarLockHandle,
} from "./sidecar-runtime.ts";

export * from "./types.ts";
export * from "./app.ts";
export * from "./services/index.ts";
export * from "./realtime/sse-hub.ts";
export * from "./sidecar-runtime.ts";

(globalThis as Record<string, unknown>).__INKADE_SERVER_ENTRY_LOADED__ = true;

const isMainModule =
  typeof import.meta !== "undefined" &&
  "main" in import.meta &&
  Boolean((import.meta as { main?: boolean }).main);

function parsePreferredSidecarPort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return 3456;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid INKADE_SIDECAR_PORT/PORT value: "${raw}"`);
  }
  return parsed;
}

/** Grace window for force-closing a bounded stop in tests/immediate teardown. */
export const SHUTDOWN_GRACE_MS = 400;
/** Default graceful shutdown grace window for SIGTERM/SIGINT (overridable via env). */
export const DEFAULT_SERVER_SHUTDOWN_GRACE_MS = 5_000;

function resolveServerShutdownGraceMs(): number {
  const raw = process.env.INKADE_SHUTDOWN_GRACE_MS?.trim();
  if (!raw) return DEFAULT_SERVER_SHUTDOWN_GRACE_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_SERVER_SHUTDOWN_GRACE_MS;
}

function sleepBounded(ms: number): Promise<void> {
  return new Promise<void>((resolveSleep) => {
    setTimeout(resolveSleep, Math.max(0, ms));
  });
}

/**
 * Graceful shutdown: immediately stops accepting new connections via `stop(false)`, drains
 * in-flight work through `drain`, and force-closes any remaining active connections only after
 * the bounded grace window expires. Never leaves an un-raced pending soft stop.
 */
export async function gracefulStopListeningServer(
  server: {
    stop(closeActiveConnections?: boolean): Promise<void> | void;
  },
  options?: {
    readonly graceMs?: number | undefined;
    readonly drain?: (() => Promise<void> | void) | undefined;
  },
): Promise<void> {
  const graceMs = Math.max(0, options?.graceMs ?? SHUTDOWN_GRACE_MS);
  const deadline = Date.now() + graceMs;
  let softSettled = false;
  const softStop = Promise.resolve()
    .then(() => server.stop(false))
    .then(
      () => {
        softSettled = true;
      },
      () => {
        softSettled = true;
      },
    );
  const drain = Promise.resolve()
    .then(() => options?.drain?.())
    .then(
      () => undefined,
      () => undefined,
    );

  await Promise.race([
    Promise.all([softStop, drain]),
    sleepBounded(deadline - Date.now()),
  ]);

  if (!softSettled) {
    await Promise.race([
      Promise.resolve()
        .then(() => server.stop(true))
        .then(
          () => undefined,
          () => undefined,
        ),
      sleepBounded(deadline - Date.now()),
    ]);
  }
  // Give a nearly-finished drain a final bounded tick without ever hanging the process.
  await Promise.race([drain, sleepBounded(100)]);
}

/**
 * Stops a listening server without hanging on open SSE / long-poll connections. `stop(true)`
 * force-closes active connections immediately; racing it against the grace window bounds even a
 * stuck Bun shutdown so WAL checkpoint + `close()` always run. Never leave a pending `stop(false)`:
 * Bun can deadlock a subsequent `stop(true)` behind it.
 */
export async function stopListeningServer(server: {
  stop(closeActiveConnections?: boolean): Promise<void> | void;
}): Promise<void> {
  await Promise.race([server.stop(true), Bun.sleep(SHUTDOWN_GRACE_MS)]);
}

export function resolveStandardServerAppOptions(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CreateInkadeAppOptions {
  const syncStagingDir = env.INKADE_SYNC_STAGING_DIR?.trim();
  return {
    dbPath: env.INKADE_DB_PATH ?? "./data/inkade.db",
    dataDir: env.INKADE_DATA_DIR ?? "./data",
    ...(syncStagingDir !== undefined && syncStagingDir.length > 0
      ? { syncStagingDir }
      : {}),
    localAutoAuth: env.INKADE_LOCAL_AUTO_AUTH === "true",
    webDistDir: env.INKADE_WEB_DIST_DIR,
    enableBriefingScheduler: true,
    enableCalendarRefreshScheduler: true,
    useInlineMigrations: true,
    backupBeforeMigration: true,
  };
}

function consumeReadyRejection(instance: InkadeAppInstance): void {
  // Startup errors are surfaced by the caller; consume the parallel ready rejection.
  void instance.ready.then(
    () => undefined,
    () => undefined,
  );
}

function logResolvedMemoryProfile(
  instance: InkadeAppInstance,
  memoryProfile: ResolvedMemoryProfile,
  tokenCountingMode: string,
): void {
  const hasSmolFlag = process.execArgv.includes("--smol");
  instance.logger.info(
    {
      memoryProfile: memoryProfile.profile,
      source: memoryProfile.source,
      detectedBytes: memoryProfile.detectedBytes,
      useSmol: memoryProfile.useSmol,
      hasSmolFlag,
      tokenCountingMode,
      maxConcurrentComputeTotal: memoryProfile.maxConcurrentComputeTotal,
      maxConcurrentBackgroundCompute: memoryProfile.maxConcurrentBackgroundCompute,
      reservedInteractiveComputeSlots: memoryProfile.reservedInteractiveComputeSlots,
      vectorIndexBudgetBytes: memoryProfile.vectorIndexBudgetBytes,
      ...formatMemoryDiagnosticsLogSummary(instance.getMemoryDiagnostics()),
    },
    "Resolved server memory profile",
  );
  if (memoryProfile.useSmol && !hasSmolFlag) {
    instance.logger.warn(
      {
        memoryProfile: memoryProfile.profile,
        recommendedBunFlags: memoryProfile.recommendedBunFlags,
      },
      "Running micro memory profile without recommended --smol flag",
    );
  }
}

async function runStandardServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3456);
  const host = process.env.HOST ?? "0.0.0.0";
  const memoryProfile = resolveMemoryProfile({ env: process.env });
  const instance = createInkadeApp({
    ...resolveStandardServerAppOptions(process.env),
    memoryProfile,
    maxConcurrentComputeTotal: memoryProfile.maxConcurrentComputeTotal,
    maxConcurrentBackgroundCompute: memoryProfile.maxConcurrentBackgroundCompute,
    reservedInteractiveComputeSlots: memoryProfile.reservedInteractiveComputeSlots,
  });

  let tokenCountingMode: string;
  try {
    tokenCountingMode = configureServerTokenCountingFromEnv(process.env, instance.logger);
    if (
      process.env.INKADE_TOKEN_COUNTING_MODE?.trim().toLowerCase() === "bpe" &&
      tokenCountingMode === "estimate"
    ) {
      instance.services.computeJobRunner.recordFallback("token_counting_bpe_to_estimate");
    }
    await instance.ready;
  } catch (err) {
    consumeReadyRejection(instance);
    instance.close();
    throw err;
  }
  logResolvedMemoryProfile(instance, memoryProfile, tokenCountingMode);

  const server = Bun.serve({
    port,
    hostname: host,
    // Forward Bun's server handle so the app can key rate limits on the real socket peer.
    fetch: (req, server) => instance.fetch(req, server),
    idleTimeout: 120,
  });

  instance.logger.info(
    { hostname: server.hostname, port: server.port },
    "Inkade server listening",
  );

  let shuttingDown = false;
  const handleShutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    const graceMs = resolveServerShutdownGraceMs();
    instance.logger.info(
      { signal, ...formatMemoryDiagnosticsLogSummary(instance.getMemoryDiagnostics()) },
      "Shutting down Inkade server",
    );
    try {
      await gracefulStopListeningServer(server, {
        graceMs,
        drain: () => instance.shutdown({ graceMs }),
      });
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    } finally {
      try {
        await instance.shutdown({ graceMs: 0 });
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
    }
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void handleShutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void handleShutdown("SIGTERM");
  });
}

interface SidecarBootstrapConfig {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly sidecarSecret: string;
  readonly configDir: string | undefined;
  readonly sidecarLock: SidecarLockHandle;
}

function prepareSidecarBootstrap(): SidecarBootstrapConfig {
  const dataDir = resolve(process.env.INKADE_DATA_DIR ?? "./data");
  const dbPath = process.env.INKADE_DB_PATH ?? join(dataDir, "inkade.db");
  const sidecarSecret = process.env.INKADE_SIDECAR_SECRET?.trim() ?? "";
  if (!sidecarSecret) {
    process.stderr.write("INKADE_SIDECAR_SECRET is required when INKADE_SIDECAR_MODE=true\n");
    process.exit(1);
  }

  const cloudCheck = detectCloudSyncedPath(dataDir);
  if (cloudCheck.isCloudSynced && process.env.INKADE_ALLOW_CLOUD_SYNC_DIR !== "true") {
    process.stderr.write(
      `Refusing to start Inkade sidecar in cloud-synced directory (${cloudCheck.provider}): ${cloudCheck.resolvedPath}. ` +
        "Set INKADE_ALLOW_CLOUD_SYNC_DIR=true to override.\n",
    );
    process.exit(22);
  }

  let sidecarLock: SidecarLockHandle;
  try {
    sidecarLock = acquireSidecarLock(dataDir);
  } catch (err) {
    process.stderr.write(
      `Failed to acquire Inkade sidecar lock: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }

  // Avoid macOS WKWebView *.sandbox.localhost DNS CFNetwork -1003 failure in local desktop mode.
  process.env.INKADE_SANDBOX_SAME_SITE = "true";
  return {
    dataDir,
    dbPath,
    sidecarSecret,
    configDir: process.env.INKADE_CONFIG_DIR?.trim() || undefined,
    sidecarLock,
  };
}

async function runSidecarServer(): Promise<void> {
  const { dataDir, dbPath, sidecarSecret, configDir, sidecarLock } = prepareSidecarBootstrap();
  let instance: InkadeAppInstance | null = null;
  let server: ReturnType<typeof bindSidecarServer> | null = null;
  let stopStdinWatchdog: (() => void) | null = null;
  let shuttingDown = false;

  const handleShutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopStdinWatchdog?.();
    const graceMs = resolveServerShutdownGraceMs();
    instance?.logger.info(
      {
        signal,
        ...(instance ? formatMemoryDiagnosticsLogSummary(instance.getMemoryDiagnostics()) : {}),
      },
      "Shutting down Inkade sidecar",
    );

    try {
      if (server) {
        await gracefulStopListeningServer(server, {
          graceMs,
          drain: () => instance?.shutdown({ graceMs }) ?? Promise.resolve(),
        });
      } else {
        await instance?.shutdown({ graceMs });
      }
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    } finally {
      removeLocalServerDiscoveryFile(process.pid, configDir);
      try {
        await instance?.shutdown({ graceMs: 0 });
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
      sidecarLock?.release();
    }
    process.exit(0);
  };

  try {
    const memoryProfile = resolveMemoryProfile({ env: process.env });
    instance = createInkadeApp({
      dbPath,
      dataDir,
      localAutoAuth: process.env.INKADE_LOCAL_AUTO_AUTH === "true",
      webDistDir: process.env.INKADE_WEB_DIST_DIR,
      enableBriefingScheduler: true,
      sandboxSameSite: true,
      useInlineMigrations: true,
      backupBeforeMigration: true,
      sidecarSecret,
      authSecret: process.env.INKADE_AUTH_SECRET ?? sidecarSecret,
      memoryProfile,
      maxConcurrentComputeTotal: memoryProfile.maxConcurrentComputeTotal,
      maxConcurrentBackgroundCompute: memoryProfile.maxConcurrentBackgroundCompute,
      reservedInteractiveComputeSlots: memoryProfile.reservedInteractiveComputeSlots,
      // A desktop sidecar is a single-user embedded runtime. Lock the compute plane to the
      // in-process loops and disable `/internal/worker/*` unconditionally: an `INKADE_WORKER_MODE`
      // or `INKADE_WORKER_SECRET` inherited from the host shell must never turn this process into
      // a networked worker API or silently pause its local PDF/FTS queues.
      workerMode: "embedded",
      workerSecret: null,
      onShutdownRequest: () => {
        const timer = setTimeout(() => {
          void handleShutdown("INTERNAL_SHUTDOWN");
        }, 15);
        timer.unref();
      },
    });

    const tokenCountingMode = configureServerTokenCountingFromEnv(process.env, instance.logger);
    if (
      process.env.INKADE_TOKEN_COUNTING_MODE?.trim().toLowerCase() === "bpe" &&
      tokenCountingMode === "estimate"
    ) {
      instance.services.computeJobRunner.recordFallback("token_counting_bpe_to_estimate");
    }
    await instance.ready;
    logResolvedMemoryProfile(instance, memoryProfile, tokenCountingMode);
    runStartupHotBackup(instance.sqlite, dataDir);

    const preferredPort = parsePreferredSidecarPort(
      process.env.INKADE_SIDECAR_PORT ?? process.env.PORT,
    );
    const activeInstance = instance;
    server = bindSidecarServer(
      (req, srv) => activeInstance.fetch(req, srv),
      undefined,
      preferredPort,
    );

    const resolvedPort = server.port ?? preferredPort;
    const url = `http://127.0.0.1:${resolvedPort}`;
    writeLocalServerDiscoveryFile(
      {
        url,
        port: resolvedPort,
        pid: process.pid,
        serverInstanceId: activeInstance.services.serverInstanceId,
        dataDir,
        updatedAt: new Date().toISOString(),
      },
      configDir,
    );

    stopStdinWatchdog = startStdinEofWatchdog(() => {
      void handleShutdown("STDIN_EOF");
    });

    process.on("SIGINT", () => {
      void handleShutdown("SIGINT");
    });
    process.on("SIGTERM", () => {
      void handleShutdown("SIGTERM");
    });

    const readyPayload = {
      type: "sidecar_ready",
      url,
      port: resolvedPort,
      pid: process.pid,
      serverInstanceId: activeInstance.services.serverInstanceId,
    };
    process.stdout.write(`${JSON.stringify(readyPayload)}\n`);
  } catch (err) {
    removeLocalServerDiscoveryFile(process.pid, configDir);
    if (instance) {
      consumeReadyRejection(instance);
      instance.close();
    }
    sidecarLock.release();
    process.stderr.write(
      `Failed to boot Inkade sidecar: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}

/** Explicit server launcher exported for external harnesses and the desktop sidecar binary. */
export async function startServer(): Promise<void> {
  if (process.env.INKADE_SIDECAR_MODE === "true") {
    await runSidecarServer();
  } else {
    await runStandardServer();
  }
}

if (isMainModule) {
  await startServer();
}
