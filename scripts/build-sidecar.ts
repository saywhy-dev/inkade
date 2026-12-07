import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export interface BuildSidecarOptions {
  readonly outPath: string;
  readonly target?: string | undefined;
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const SERVER_ENTRY = resolve(REPO_ROOT, "apps/server/src/index.ts");
const TAURI_BINARIES_DIR = resolve(REPO_ROOT, "apps/desktop/src-tauri/binaries");

export function resolveRustTargetTriple(target?: string): string {
  if (target) {
    if (target.includes("darwin") && target.includes("arm64")) return "aarch64-apple-darwin";
    if (target.includes("darwin") && target.includes("x64")) return "x86_64-apple-darwin";
    if (target.includes("windows") && target.includes("arm64")) return "aarch64-pc-windows-msvc";
    if (target.includes("windows") && target.includes("x64")) return "x86_64-pc-windows-msvc";
    if (target.includes("linux") && target.includes("arm64")) return "aarch64-unknown-linux-gnu";
    if (target.includes("linux") && target.includes("x64")) return "x86_64-unknown-linux-gnu";
    throw new Error(`Unsupported Bun sidecar compile target: "${target}"`);
  }
  if (process.platform === "darwin" && process.arch === "arm64") return "aarch64-apple-darwin";
  if (process.platform === "darwin" && process.arch === "x64") return "x86_64-apple-darwin";
  if (process.platform === "win32" && process.arch === "arm64") return "aarch64-pc-windows-msvc";
  if (process.platform === "win32" && process.arch === "x64") return "x86_64-pc-windows-msvc";
  if (process.platform === "linux" && process.arch === "arm64") return "aarch64-unknown-linux-gnu";
  if (process.platform === "linux" && process.arch === "x64") return "x86_64-unknown-linux-gnu";
  throw new Error(`Unsupported host platform/arch for sidecar: ${process.platform}/${process.arch}`);
}

function isWindowsTarget(target?: string): boolean {
  return target ? target.includes("windows") : process.platform === "win32";
}

function defaultBinaryName(target?: string): string {
  return isWindowsTarget(target) ? "inkade-sidecar.exe" : "inkade-sidecar";
}

export function bundledBinaryName(target?: string): string {
  const triple = resolveRustTargetTriple(target);
  const ext = isWindowsTarget(target) ? ".exe" : "";
  return `inkade-sidecar-${triple}${ext}`;
}

export function defaultOutPath(target?: string): string {
  return resolve(TAURI_BINARIES_DIR, bundledBinaryName(target));
}

function syncVerifiedBinary(sourcePath: string, destPath: string, isWindows: boolean): string {
  const resolvedDest = resolve(destPath);
  mkdirSync(dirname(resolvedDest), { recursive: true });
  const tmpDest = `${resolvedDest}.${process.pid}.tmp`;
  try {
    copyFileSync(sourcePath, tmpDest);
    if (!isWindows) {
      chmodSync(tmpDest, 0o755);
    }
    renameSync(tmpDest, resolvedDest);
    if (!isWindows) {
      chmodSync(resolvedDest, 0o755);
    }
    return resolvedDest;
  } catch (err) {
    try {
      rmSync(tmpDest, { force: true });
    } catch {
      /* ignore staging cleanup failure */
    }
    throw err;
  }
}

/**
 * Compiles `apps/server/src/index.ts` into a standalone native binary via `bun build --compile`.
 */
export async function buildSidecarBinary(options: BuildSidecarOptions): Promise<string> {
  const outPath = resolve(options.outPath);
  mkdirSync(dirname(outPath), { recursive: true });

  const result = await Bun.build({
    entrypoints: [SERVER_ENTRY],
    compile: options.target
      ? {
          outfile: outPath,
          target: options.target as Bun.Build.CompileTarget,
        }
      : {
          outfile: outPath,
        },
    sourcemap: "none",
    minify: false,
  });

  if (!result.success) {
    const details = result.logs.map((log) => log.message).join("\n");
    throw new Error(`bun build --compile failed:\n${details}`);
  }

  if (!existsSync(outPath)) {
    throw new Error(`Compiled sidecar binary missing at ${outPath}`);
  }

  return outPath;
}

interface SidecarReadyBeacon {
  readonly type: string;
  readonly url: string;
  readonly port: number;
  readonly pid: number;
  readonly serverInstanceId: string;
}

function isSidecarReadyBeacon(value: unknown): value is SidecarReadyBeacon {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.type === "sidecar_ready" &&
    typeof rec.url === "string" &&
    typeof rec.port === "number" &&
    typeof rec.pid === "number" &&
    typeof rec.serverInstanceId === "string"
  );
}

async function readReadyBeacon(
  stdout: ReadableStream<Uint8Array>,
  timeoutMs: number,
): Promise<SidecarReadyBeacon> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    const readResult = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for sidecar_ready`)), remaining);
      }),
    ]);

    if (readResult.done) {
      break;
    }

    buffer += decoder.decode(readResult.value, { stream: true });
    let newlineIdx = buffer.indexOf("\n");
    while (newlineIdx >= 0) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line.startsWith("{")) {
        try {
          const parsed = JSON.parse(line) as unknown;
          if (isSidecarReadyBeacon(parsed)) {
            reader.releaseLock();
            return parsed;
          }
        } catch {
          /* ignore non-JSON or unrelated stdout line */
        }
      }
      newlineIdx = buffer.indexOf("\n");
    }
  }

  reader.releaseLock();
  throw new Error(`Sidecar exited or closed stdout before emitting sidecar_ready. Buffer:\n${buffer}`);
}

async function drainStreamToString(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!stream) return "";
  try {
    return await new Response(stream).text();
  } catch {
    return "";
  }
}

/**
 * Compiles a real standalone binary outside the repo, executes it with cwd `/`,
 * verifies `$bunfs` inline migrations, `X-Inkade-Sidecar-Secret` CSRF defense,
 * `POST /internal/shutdown`, lock cleanup, and WAL integrity.
 */
export async function runSidecarCompileSmoke(
  target?: string,
  syncOutPath?: string,
): Promise<void> {
  const tempRoot = mkdtempSync(join(tmpdir(), "inkade-sidecar-smoke-"));
  const binaryPath = join(tempRoot, defaultBinaryName(target));
  const dataDir = join(tempRoot, "data");
  const dbPath = join(dataDir, "inkade.db");
  const configDir = join(tempRoot, "config");
  const secret = randomBytes(32).toString("hex");
  const resolvedSyncOut = syncOutPath ?? defaultOutPath(target);

  let proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  try {
    console.log(`[build-sidecar --smoke] Compiling binary to ${binaryPath}...`);
    await buildSidecarBinary({ outPath: binaryPath, target });
    const binSizeMb = (statSync(binaryPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[build-sidecar --smoke] Compiled (${binSizeMb} MiB). Spawning from cwd=/ ...`);

    proc = Bun.spawn([binaryPath], {
      cwd: process.platform === "win32" ? tempRoot : "/",
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NODE_ENV: "production",
        INKADE_SIDECAR_MODE: "true",
        INKADE_SIDECAR_SECRET: secret,
        INKADE_DATA_DIR: dataDir,
        INKADE_DB_PATH: dbPath,
        INKADE_CONFIG_DIR: configDir,
        INKADE_LOCAL_AUTO_AUTH: "true",
        INKADE_SIDECAR_PORT: "0",
      },
    });

    const stderrPromise = drainStreamToString(proc.stderr);
    let ready: SidecarReadyBeacon;
    try {
      ready = await readReadyBeacon(proc.stdout, 15_000);
    } catch (err) {
      const stderrText = await Promise.race([stderrPromise, Bun.sleep(200).then(() => "")]);
      throw new Error(
        `${err instanceof Error ? err.message : String(err)}\nstderr:\n${stderrText}`,
      );
    }

    if (!ready.url.startsWith("http://127.0.0.1:")) {
      throw new Error(`Expected 127.0.0.1 URL in sidecar_ready, got: ${ready.url}`);
    }
    console.log(
      `[build-sidecar --smoke] sidecar_ready received: url=${ready.url} pid=${ready.pid} serverInstanceId=${ready.serverInstanceId}`,
    );

    const discoveryPath = join(configDir, "local-server.json");
    if (!existsSync(discoveryPath)) {
      throw new Error(`Missing local-server.json discovery file at ${discoveryPath}`);
    }
    if (process.platform !== "win32") {
      const mode = statSync(discoveryPath).mode & 0o777;
      if (mode !== 0o600) {
        throw new Error(`Expected local-server.json mode 0600, got ${mode.toString(8)}`);
      }
    }
    const discoveryJson = JSON.parse(readFileSync(discoveryPath, "utf8")) as {
      url?: string;
      port?: number;
      secret?: string;
    };
    if (
      discoveryJson.url !== ready.url ||
      discoveryJson.port !== ready.port ||
      discoveryJson.secret !== secret
    ) {
      throw new Error("Discovery file mismatch or missing session secret");
    }

    const healthRes = await fetch(`${ready.url}/api/v1/health`);
    if (healthRes.status !== 200) {
      throw new Error(`Expected GET /api/v1/health 200, got ${healthRes.status}`);
    }

    const rootSpaRes = await fetch(`${ready.url}/`);
    const rootSpaText = await rootSpaRes.text();
    if (rootSpaRes.status !== 200 || !rootSpaText.includes('<div id="root"')) {
      throw new Error(`Expected GET / to return 200 SPA shell, got ${rootSpaRes.status}`);
    }

    const settingsSpaRes = await fetch(`${ready.url}/settings?section=sync`);
    const settingsSpaText = await settingsSpaRes.text();
    if (settingsSpaRes.status !== 200 || !settingsSpaText.includes('<div id="root"')) {
      throw new Error(
        `Expected GET /settings?section=sync to return 200 SPA shell, got ${settingsSpaRes.status}`,
      );
    }

    const missingApiRes = await fetch(`${ready.url}/api/v1/nonexistent-endpoint`, {
      headers: { "x-inkade-sidecar-secret": secret },
    });
    if (missingApiRes.status !== 404) {
      throw new Error(`Expected unknown /api/v1/* path to return 404, got ${missingApiRes.status}`);
    }

    const missingAssetRes = await fetch(`${ready.url}/assets/nonexistent.js`);
    if (missingAssetRes.status !== 404) {
      throw new Error(`Expected unknown asset path to return 404, got ${missingAssetRes.status}`);
    }

    const unauthWhoamiRes = await fetch(`${ready.url}/api/v1/whoami`);
    if (unauthWhoamiRes.status !== 403) {
      throw new Error(
        `Expected unauthenticated GET /api/v1/whoami without secret to return 403, got ${unauthWhoamiRes.status}`,
      );
    }

    const authWhoamiRes = await fetch(`${ready.url}/api/v1/whoami`, {
      headers: {
        "x-inkade-sidecar-secret": secret,
      },
    });
    if (authWhoamiRes.status !== 200) {
      throw new Error(
        `Expected GET /api/v1/whoami with X-Inkade-Sidecar-Secret to return 200, got ${authWhoamiRes.status}`,
      );
    }
    const whoamiBody = (await authWhoamiRes.json()) as { serverInstanceId?: string };
    if (whoamiBody.serverInstanceId !== ready.serverInstanceId) {
      throw new Error(
        `serverInstanceId mismatch: whoami=${String(whoamiBody.serverInstanceId)}, ready=${ready.serverInstanceId}`,
      );
    }

    const shutdownRes = await fetch(`${ready.url}/internal/shutdown`, {
      method: "POST",
      headers: {
        "x-inkade-sidecar-secret": secret,
      },
    });
    if (shutdownRes.status !== 200) {
      throw new Error(`Expected POST /internal/shutdown 200, got ${shutdownRes.status}`);
    }

    const exitCode = await Promise.race([
      proc.exited,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("Sidecar did not exit within 3000ms after /internal/shutdown")), 3_000);
      }),
    ]);
    proc = null;

    if (exitCode !== 0) {
      const stderrText = await stderrPromise;
      throw new Error(`Expected sidecar exit code 0, got ${exitCode}. stderr:\n${stderrText}`);
    }

    const lockPath = join(dataDir, "sidecar.lock");
    if (existsSync(lockPath)) {
      throw new Error(`Expected sidecar.lock to be removed on shutdown: ${lockPath}`);
    }
    if (existsSync(discoveryPath)) {
      throw new Error(`Expected local-server.json to be removed on shutdown: ${discoveryPath}`);
    }

    const walPath = `${dbPath}-wal`;
    if (existsSync(walPath) && statSync(walPath).size > 0) {
      throw new Error(`Expected WAL file to be truncated/removed on clean shutdown, size=${statSync(walPath).size}`);
    }

    const checkDb = new Database(dbPath, { readonly: true });
    try {
      const integrity = checkDb.query<{ quick_check: string }, []>("PRAGMA quick_check").get();
      if (integrity?.quick_check !== "ok") {
        throw new Error(`SQLite quick_check failed: ${JSON.stringify(integrity)}`);
      }
      const migrations = checkDb
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM __drizzle_migrations")
        .get();
      if ((migrations?.count ?? 0) < 6) {
        throw new Error(`Expected >= 6 applied inline migrations, got ${migrations?.count ?? 0}`);
      }
    } finally {
      checkDb.close();
    }

    const syncedPath = syncVerifiedBinary(binaryPath, resolvedSyncOut, isWindowsTarget(target));
    console.log(
      `[build-sidecar --smoke] PASS: compiled $bunfs binary verified (health=200, spa=200, secret=0600, CSRF=403, whoami=200, shutdown=0, lock cleaned, SQLite quick_check=ok) -> synced ${syncedPath}`,
    );
  } finally {
    if (proc) {
      try {
        proc.kill("SIGKILL");
        await proc.exited;
      } catch {
        /* ignore cleanup kill errors */
      }
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      out: { type: "string" },
      target: { type: "string" },
      smoke: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    console.log(
      "Usage: bun run scripts/build-sidecar.ts [--out <path>] [--target <bun-target>] [--smoke]",
    );
    return;
  }

  if (values.smoke) {
    await runSidecarCompileSmoke(values.target, values.out);
    return;
  }

  const outPath = values.out ?? defaultOutPath(values.target);
  const built = await buildSidecarBinary({
    outPath,
    target: values.target,
  });
  console.log(`Built sidecar binary: ${built}`);
}

if (import.meta.main) {
  await main();
}
