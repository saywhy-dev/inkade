import { join, resolve } from "node:path";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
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

/** Grace window for in-flight requests before active connections are force-closed on shutdown. */
export const SHUTDOWN_GRACE_MS = 400;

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

async function runStandardServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3456);
  const host = process.env.HOST ?? "0.0.0.0";
  const dbPath = process.env.INKADE_DB_PATH ?? "./data/inkade.db";
  const instance = createInkadeApp({
    dbPath,
    dataDir: process.env.INKADE_DATA_DIR ?? "./data",
    localAutoAuth: process.env.INKADE_LOCAL_AUTO_AUTH === "true",
    webDistDir: process.env.INKADE_WEB_DIST_DIR,
    enableBriefingScheduler: true,
  });

  await instance.ready;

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
    instance.logger.info({ signal }, "Shutting down Inkade server");
    try {
      await stopListeningServer(server);
    } catch {
      // Ignore server stop errors during teardown
    } finally {
      instance.close();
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
    instance?.logger.info({ signal }, "Shutting down Inkade sidecar");

    try {
      if (server) {
        await stopListeningServer(server);
      }
    } catch {
      /* ignore server stop errors during sidecar shutdown */
    } finally {
      removeLocalServerDiscoveryFile(process.pid, configDir);
      instance?.close();
      sidecarLock?.release();
    }
    process.exit(0);
  };

  try {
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
      onShutdownRequest: () => {
        const timer = setTimeout(() => {
          void handleShutdown("INTERNAL_SHUTDOWN");
        }, 15);
        timer.unref();
      },
    });

    await instance.ready;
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

    const readyPayload = {
      type: "sidecar_ready",
      url,
      port: resolvedPort,
      pid: process.pid,
      serverInstanceId: activeInstance.services.serverInstanceId,
    };
    process.stdout.write(`${JSON.stringify(readyPayload)}\n`);

    stopStdinWatchdog = startStdinEofWatchdog(() => {
      void handleShutdown("STDIN_EOF");
    });

    process.on("SIGINT", () => {
      void handleShutdown("SIGINT");
    });
    process.on("SIGTERM", () => {
      void handleShutdown("SIGTERM");
    });
  } catch (err) {
    removeLocalServerDiscoveryFile(process.pid, configDir);
    instance?.close();
    sidecarLock.release();
    process.stderr.write(
      `Failed to boot Inkade sidecar: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}

if (isMainModule) {
  if (process.env.INKADE_SIDECAR_MODE === "true") {
    await runSidecarServer();
  } else {
    await runStandardServer();
  }
}
