import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

export interface RunningWorkerServer {
  readonly baseUrl: string;
  readonly stop: () => Promise<void>;
}

const LISTENING_LINE_RE = /listening on (http:\/\/127\.0\.0\.1:\d+)/;
const DATA_DIR_RE = /dataDir=([^)\r\n]+)/;
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 4_000;

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let delayMs = 40;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Server socket may still be binding; retry until deadline.
    }
    await new Promise((r) => setTimeout(r, delayMs));
    delayMs = Math.min(200, Math.round(delayMs * 1.5));
  }
  throw new Error(`E2E worker server did not pass health check within ${timeoutMs}ms: ${baseUrl}`);
}

export interface StartE2eWorkerServerOptions {
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly ignoreExternalBaseUrl?: boolean | undefined;
}

/**
 * Starts an isolated E2E server instance bound to an ephemeral port (`INKADE_E2E_PORT=0`)
 * with its own SQLite database and temporary directory for a single Playwright worker.
 */
export async function startE2eWorkerServer(
  options: StartE2eWorkerServerOptions = {},
): Promise<RunningWorkerServer> {
  const externalBaseUrl = process.env.INKADE_E2E_BASE_URL?.trim();
  if (externalBaseUrl && !options.ignoreExternalBaseUrl) {
    const normalized = externalBaseUrl.replace(/\/+$/, "");
    await waitForHealth(normalized, STARTUP_TIMEOUT_MS);
    return {
      baseUrl: normalized,
      stop: async () => {},
    };
  }

  const repoRoot = resolve(import.meta.dirname, "..");
  const child = spawn("bun", ["run", "e2e/server.ts"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      TZ: "Asia/Shanghai",
      INKADE_E2E_PORT: "0",
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const killChildOnExit = (): void => {
    if (!child.killed && child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already-exited child during process shutdown.
      }
    }
  };
  process.on("exit", killChildOnExit);

  let startupOutput = "";
  const appendLog = (chunk: Buffer): void => {
    if (startupOutput.length < 16_000) {
      startupOutput += chunk.toString("utf8");
    }
  };

  const baseUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChildOnExit();
      rejectUrl(
        new Error(
          `Timed out waiting ${STARTUP_TIMEOUT_MS}ms for e2e/server.ts to listen.\nOutput:\n${startupOutput}`,
        ),
      );
    }, STARTUP_TIMEOUT_MS);

    const onChunk = (chunk: Buffer): void => {
      appendLog(chunk);
      if (settled) return;
      const match = LISTENING_LINE_RE.exec(startupOutput);
      if (match?.[1]) {
        settled = true;
        clearTimeout(timer);
        resolveUrl(match[1]);
      }
    };

    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", appendLog);
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectUrl(err);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectUrl(
        new Error(
          `e2e/server.ts exited prematurely (code=${String(code)}, signal=${String(signal)}).\nOutput:\n${startupOutput}`,
        ),
      );
    });
  });

  const dataDirMatch = DATA_DIR_RE.exec(startupOutput);
  const tempDataDir = dataDirMatch?.[1]?.trim();

  // Drain streams after startup so child stdio buffers never block under heavy request logging.
  child.stdout?.resume();
  child.stderr?.resume();

  await waitForHealth(baseUrl, STARTUP_TIMEOUT_MS);

  return {
    baseUrl,
    stop: async () => {
      process.off("exit", killChildOnExit);
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      let forceKilled = false;
      await new Promise<void>((resolveStop) => {
        const forceTimer = setTimeout(() => {
          forceKilled = true;
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore race if child already terminated.
          }
          resolveStop();
        }, SHUTDOWN_TIMEOUT_MS);

        child.once("exit", () => {
          clearTimeout(forceTimer);
          resolveStop();
        });

        try {
          child.kill("SIGTERM");
        } catch {
          clearTimeout(forceTimer);
          resolveStop();
        }
      });
      if (forceKilled && tempDataDir) {
        try {
          rmSync(tempDataDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup after forced termination.
        }
      }
    },
  };
}
