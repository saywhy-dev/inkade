import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  assertMigrationManifestsEqual, loadInlinePackagedMigrationManifest, loadPackagedMigrationManifestFromDisk,
  verifyAppliedMigrations, type AppliedMigrationRow, type PackagedMigrationManifest,
} from "./lib/sidecar-migration-manifest.ts";

export interface BuildSidecarOptions { readonly outPath: string; readonly target?: string | undefined; }

const REPO_ROOT = resolve(import.meta.dir, "..");
export const SIDECAR_SERVER_ENTRY = resolve(REPO_ROOT, "apps/server/src/sidecar-cli.ts");
const TAURI_BINARIES_DIR = resolve(REPO_ROOT, "apps/desktop/src-tauri/binaries");
const COMPUTE_JOB_ENTRY = resolve(REPO_ROOT, "apps/server/src/services/compute/job-entry.ts");
const SERVER_ENTRY_MODULE = resolve(REPO_ROOT, "apps/server/src/index.ts");
const FORBIDDEN_SIDECAR_STATIC_IMPORT_PATTERNS: readonly RegExp[] = [
  /(?:^|[\\/])index(?:\.[cm]?[jt]sx?)?$/,
  /(?:^|[\\/])app(?:\.[cm]?[jt]sx?)?$/,
  /^hono(?:\/|$)/,
  /^@inkade\/db(?:\/|$)/,
  /^@inkade\/core(?:\/|$)/,
  /^@inkade\/server(?:\/|$)/,
  /^drizzle-orm(?:\/|$)/,
];
const BUILTIN_STATIC_IMPORT_PREFIXES = ["node:", "bun:"] as const;
const ALLOWED_SIDECAR_DYNAMIC_IMPORTS: ReadonlySet<string> = new Set([
  "./services/compute/job-entry.ts",
  "./index.ts",
]);

function blankNl(s: string): string { return s.replace(/[^\n]/g, " "); }
function findMatchClose(s: string, open: number, o: string, c: string): number {
  let d = 0;
  for (let i = open; i < s.length; i += 1) {
    if (s[i] === o) d += 1;
    else if (s[i] === c && --d === 0) return i;
  }
  return -1;
}
function scanSidecarLayers(src: string): { raw: string; code: string } {
  const raw: string[] = []; const code: string[] = []; const tpl: number[] = []; let inTpl = false;
  for (let i = 0; i < src.length; ) {
    const ch = src[i] ?? ""; const nx = src[i + 1] ?? "";
    if (inTpl) {
      if (ch === "\\") { const p = src.slice(i, i + 2); raw.push(p); code.push(blankNl(p)); i += 2; continue; }
      if (ch === "`") { raw.push(ch); code.push(ch); inTpl = false; i += 1; continue; }
      if (ch === "$" && nx === "{") { raw.push("${"); code.push("${"); tpl.push(0); inTpl = false; i += 2; continue; }
      raw.push(ch); code.push(ch === "\n" ? "\n" : " "); i += 1; continue;
    }
    if (ch === "/" && (nx === "/" || nx === "*")) {
      const stop = nx === "/" ? (src.indexOf("\n", i + 2) + 1 || src.length + 1) - 1 : ((src.indexOf("*/", i + 2) + 2) || src.length);
      const b = blankNl(src.slice(i, stop)); raw.push(b); code.push(b); i = stop; continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1; while (j < src.length && src[j] !== ch) j += src[j] === "\\" ? 2 : 1;
      const end = Math.min(src.length, j + 1);
      raw.push(src.slice(i, end)); code.push(`${ch}${blankNl(src.slice(i + 1, j))}${j < src.length ? ch : ""}`); i = end; continue;
    }
    if (ch === "`") { raw.push(ch); code.push(ch); inTpl = true; i += 1; continue; }
    if (tpl.length > 0 && ch === "{") tpl[tpl.length - 1] = (tpl[tpl.length - 1] ?? 0) + 1;
    else if (tpl.length > 0 && ch === "}") {
      const top = tpl[tpl.length - 1] ?? 0;
      if (top === 0) { tpl.pop(); inTpl = true; } else tpl[tpl.length - 1] = top - 1;
    }
    raw.push(ch); code.push(ch); i += 1;
  }
  return { raw: raw.join(""), code: code.join("") };
}
function hasTopLevelProcessExit(inner: string): boolean {
  let b = 0; let p = 0; let k = 0; let start = 0;
  const stmts: string[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "{") b += 1; else if (ch === "}") b = Math.max(0, b - 1);
    else if (ch === "(") p += 1; else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") k += 1; else if (ch === "]") k = Math.max(0, k - 1);
    else if ((ch === ";" || ch === "\n") && b === 0 && p === 0 && k === 0) { stmts.push(inner.slice(start, i).trim()); start = i + 1; }
  }
  stmts.push(inner.slice(start).trim());
  return stmts.some((st) => {
    const m = /^process\.exit\s*\(/.exec(st);
    const close = m ? findMatchClose(st, m[0].length - 1, "(", ")") : -1;
    return close >= 0 && st.slice(close + 1).trim().length === 0;
  });
}
function assertComputeJobGuard(entryPath: string, raw: string, code: string, imports: ReadonlyArray<{ spec: string; idx: number }>): void {
  const br = /\bif\s*\(\s*process\.argv\s*\[\s*2\s*\]\s*===\s*(["'])--compute-job\1\s*\)\s*\{/.exec(raw);
  let d = 0; for (let i = 0; br && i < br.index; i += 1) { if (code[i] === "{") d += 1; else if (code[i] === "}") d -= 1; }
  let pv = (br?.index ?? 0) - 1; while (pv >= 0 && /\s/.test(code[pv] ?? "")) pv -= 1;
  const leadBad = pv >= 0 && code[pv] !== ";" && code[pv] !== "{" && code[pv] !== "}";
  const end = br && d === 0 && !leadBad ? findMatchClose(code, br.index + br[0].length - 1, "{", "}") : -1;
  if (!br || end < 0) throw new Error(`Sidecar entry ${entryPath} dynamically imports ./index.ts without a top-level --compute-job early-exit guard`);
  if (!hasTopLevelProcessExit(code.slice(br.index + br[0].length, end))) throw new Error(`Sidecar entry ${entryPath} --compute-job guard must contain an unconditional top-level process.exit(...)`);
  for (const it of imports) {
    if (it.spec === "./index.ts" && it.idx <= end) throw new Error(`Sidecar entry ${entryPath} has forbidden dynamic import of ./index.ts before the --compute-job exit guard`);
    if (it.spec === "./services/compute/job-entry.ts" && (it.idx < br.index || it.idx > end)) throw new Error(`Sidecar entry ${entryPath} imports ./services/compute/job-entry.ts outside the --compute-job guard`);
  }
}
function assertDynamicImportsAfterComputeJobExit(entryPath: string, source: string): void {
  const { raw, code } = scanSidecarLayers(source);
  if (/\b(?:createRequire|require)\b/.test(code) || /\[\s*["'`]require["'`]\s*\]/.test(raw)) {
    throw new Error(`Sidecar entry ${entryPath} has forbidden require or createRequire reference`);
  }
  const imports: Array<{ spec: string; idx: number }> = [];
  for (const m of code.matchAll(/\bimport\s*\(/g)) {
    const idx = m.index ?? 0;
    let pv = idx - 1; while (pv >= 0 && /\s/.test(code[pv] ?? "")) pv -= 1;
    if (pv >= 0 && code[pv] === ".") continue;
    const close = findMatchClose(code, idx + m[0].length - 1, "(", ")");
    const arg = close >= 0 ? raw.slice(idx + m[0].length, close).trim() : "";
    const lit = /^(["'])([^"'\\]+)\1$/.exec(arg);
    if (!lit || lit[2] === undefined) throw new Error(`Sidecar entry ${entryPath} has forbidden dynamic-import form: import(${arg})`);
    if (!ALLOWED_SIDECAR_DYNAMIC_IMPORTS.has(lit[2])) throw new Error(`Sidecar entry ${entryPath} has forbidden dynamic-import specifiers: ${lit[2]}`);
    imports.push({ spec: lit[2], idx });
  }
  if (imports.some((it) => it.spec === "./index.ts")) assertComputeJobGuard(entryPath, raw, code, imports);
}

/**
 * Statically scans the entry module's imports (`import`, `export ... from`, `require`, `import()`).
 * `sidecar-cli.ts` must keep zero top-level static business imports, zero `require`/`createRequire`
 * usages, and only strict literal allowlisted dynamic imports with `./index.ts` strictly after an
 * unconditional top-level `--compute-job` early exit.
 */
export function verifySidecarEntryStaticBoundary(entryPath: string): readonly string[] {
  const source = readFileSync(entryPath, "utf8");
  const scanned = new Bun.Transpiler({ loader: "ts" }).scanImports(source);
  const staticImports = scanned.filter((imp) => imp.kind === "import-statement").map((imp) => imp.path);
  const violations = staticImports.filter(
    (spec) =>
      FORBIDDEN_SIDECAR_STATIC_IMPORT_PATTERNS.some((pattern) => pattern.test(spec)) ||
      !BUILTIN_STATIC_IMPORT_PREFIXES.some((prefix) => spec.startsWith(prefix)),
  );
  if (violations.length > 0) {
    throw new Error(
      `Sidecar entry ${entryPath} has forbidden top-level static imports: ${violations.join(", ")} ` +
        "(expected zero static business imports; index.ts, app.ts, hono, @inkade/db, and drizzle-orm are forbidden)",
    );
  }
  const requireCalls = scanned
    .filter((imp) => imp.kind === "require-call" || imp.kind === "require-resolve")
    .map((imp) => imp.path);
  if (requireCalls.length > 0) {
    throw new Error(`Sidecar entry ${entryPath} has forbidden require-call imports: ${requireCalls.join(", ")}`);
  }
  assertDynamicImportsAfterComputeJobExit(entryPath, source);
  const dynamicImports = scanned.filter((imp) => imp.kind === "dynamic-import").map((imp) => imp.path);
  const forbiddenDynamic = dynamicImports.filter((spec) => !ALLOWED_SIDECAR_DYNAMIC_IMPORTS.has(spec));
  if (forbiddenDynamic.length > 0) {
    throw new Error(`Sidecar entry ${entryPath} has forbidden dynamic-import specifiers: ${forbiddenDynamic.join(", ")}`);
  }
  return staticImports;
}

const TARGET_TRIPLES: ReadonlyArray<readonly [string, string, string]> = [
  ["darwin", "arm64", "aarch64-apple-darwin"],
  ["darwin", "x64", "x86_64-apple-darwin"],
  ["windows", "arm64", "aarch64-pc-windows-msvc"],
  ["windows", "x64", "x86_64-pc-windows-msvc"],
  ["linux", "arm64", "aarch64-unknown-linux-gnu"],
  ["linux", "x64", "x86_64-unknown-linux-gnu"],
];

export function resolveRustTargetTriple(target?: string): string {
  const key = target ?? `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
  const hit = TARGET_TRIPLES.find(([os, arch]) => key.includes(os) && key.includes(arch));
  if (hit) return hit[2];
  throw new Error(target ? `Unsupported Bun sidecar compile target: "${target}"` : `Unsupported host platform/arch for sidecar: ${process.platform}/${process.arch}`);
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
    if (!isWindows) chmodSync(tmpDest, 0o755);
    renameSync(tmpDest, resolvedDest);
    if (!isWindows) chmodSync(resolvedDest, 0o755);
    return resolvedDest;
  } catch (err) {
    try { rmSync(tmpDest, { force: true }); } catch (cleanupErr) {
      console.warn("[build-sidecar] failed to clean temporary staging binary:", tmpDest, cleanupErr);
    }
    throw err;
  }
}

async function compileStandaloneBinary(
  entrypoint: string, outPath: string, target: string | undefined, label: string,
): Promise<string> {
  const resolvedOut = resolve(outPath);
  mkdirSync(dirname(resolvedOut), { recursive: true });
  const result = await Bun.build({
    entrypoints: [entrypoint],
    compile: target ? { outfile: resolvedOut, target: target as Bun.Build.CompileTarget } : { outfile: resolvedOut },
    sourcemap: "none",
    minify: false,
  });
  if (!result.success) throw new Error(`bun build --compile (${label}) failed:\n${result.logs.map((log) => log.message).join("\n")}`);
  if (!existsSync(resolvedOut)) throw new Error(`Compiled ${label} binary missing at ${resolvedOut}`);
  return resolvedOut;
}

/**
 * Compiles the zero-static-import `sidecar-cli.ts` entrypoint into the single standalone
 * `inkade-sidecar` binary via `bun build --compile`. Short-lived compute children self-invoke
 * `[execPath, "--compute-job", kind, reqPath]` without eagerly loading the full server index.
 */
export async function buildSidecarBinary(options: BuildSidecarOptions): Promise<string> {
  return compileStandaloneBinary(SIDECAR_SERVER_ENTRY, options.outPath, options.target, "sidecar");
}

interface SidecarReadyBeacon { readonly type: string; readonly url: string; readonly port: number; readonly pid: number; readonly serverInstanceId: string; }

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
  } catch (err) {
    console.warn("[build-sidecar] failed to drain sidecar output stream:", err);
    return "";
  }
}

const SIDECAR_BOOT_TIMEOUT_MS = 15_000;
const SIDECAR_SHUTDOWN_TIMEOUT_MS = 5_000;
const SIDECAR_PROBE_SPACE_ID = "spc_research";
const SIDECAR_PROBE_CHINESE_KEYWORD = "离线持久化验证";

interface SidecarPaths { readonly tempRoot: string; readonly dataDir: string; readonly dbPath: string; readonly configDir: string; readonly webDistDir: string; }
interface SidecarSession { readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">; readonly ready: SidecarReadyBeacon; readonly stderrPromise: Promise<string>; }
interface SidecarPersistenceFixture { readonly documentId: string; readonly marker: string; readonly tailMarker?: string | undefined; readonly title: string; readonly contentMarkdown: string; }
interface SidecarDocumentPayload { readonly document: { readonly id: string; readonly title: string; readonly contentMarkdown: string }; }
interface SidecarSearchHit { readonly entityId: string; readonly title: string; readonly snippet: string; }

function sidecarDiscoveryPath(paths: SidecarPaths): string {
  return join(paths.configDir, "local-server.json");
}

function sidecarSecretHeaders(secret: string): Record<string, string> {
  return { "x-inkade-sidecar-secret": secret };
}

/**
 * Spawns the compiled sidecar from `cwd=/` and waits for `sidecar_ready`. A failed handshake kills
 * the child before rethrowing so a broken boot can never leak a process.
 */
async function spawnSidecarSession(
  paths: SidecarPaths,
  binaryPath: string,
  secret: string,
): Promise<SidecarSession> {
  const proc = Bun.spawn([binaryPath], {
    cwd: process.platform === "win32" ? paths.tempRoot : "/",
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      NODE_ENV: "production",
      INKADE_SIDECAR_MODE: "true",
      INKADE_SIDECAR_SECRET: secret,
      INKADE_DATA_DIR: paths.dataDir,
      INKADE_DB_PATH: paths.dbPath,
      INKADE_CONFIG_DIR: paths.configDir,
      INKADE_WEB_DIST_DIR: paths.webDistDir,
      INKADE_LOCAL_AUTO_AUTH: "true",
      INKADE_SIDECAR_PORT: "0",
    },
  });
  const stderrPromise = drainStreamToString(proc.stderr);
  try {
    const ready = await readReadyBeacon(proc.stdout, SIDECAR_BOOT_TIMEOUT_MS);
    if (!ready.url.startsWith("http://127.0.0.1:")) {
      throw new Error(`Expected 127.0.0.1 URL in sidecar_ready, got: ${ready.url}`);
    }
    console.log(
      `[build-sidecar --smoke] sidecar_ready received: url=${ready.url} pid=${ready.pid} serverInstanceId=${ready.serverInstanceId}`,
    );
    return { proc, ready, stderrPromise };
  } catch (err) {
    proc.kill("SIGKILL");
    await proc.exited.catch(() => 0);
    const stderrText = await Promise.race([stderrPromise, Bun.sleep(200).then(() => "")]);
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nstderr:\n${stderrText}`);
  }
}

function assertDiscoveryFile(paths: SidecarPaths, ready: SidecarReadyBeacon, secret: string): void {
  const discoveryPath = sidecarDiscoveryPath(paths);
  if (!existsSync(discoveryPath)) throw new Error(`Missing local-server.json discovery file at ${discoveryPath}`);
  if (process.platform !== "win32") {
    const mode = statSync(discoveryPath).mode & 0o777;
    if (mode !== 0o600) throw new Error(`Expected local-server.json mode 0600, got ${mode.toString(8)}`);
  }
  const discoveryJson: unknown = JSON.parse(readFileSync(discoveryPath, "utf8"));
  if (
    typeof discoveryJson !== "object" || discoveryJson === null ||
    !("url" in discoveryJson) || !("port" in discoveryJson) || !("secret" in discoveryJson) ||
    discoveryJson.url !== ready.url || discoveryJson.port !== ready.port || discoveryJson.secret !== secret
  ) {
    throw new Error("Discovery file mismatch or missing session secret");
  }
}

const SIDECAR_FALLBACK_MARKERS = [
  "Inkade Local Sidecar",
  "The local Inkade API and MCP sidecar is running",
] as const;

/**
 * Extracts Vite module entry scripts from an HTML shell and rejects the standalone sidecar
 * fallback page. The fallback also contains `<div id="root">`, so status + root div alone can
 * never prove that a real `apps/web/dist` SPA build was bundled.
 */
export function assertSpaShellHtml(html: string, label: string): readonly string[] {
  if (!html.includes('<div id="root"')) {
    throw new Error(`${label}: SPA shell is missing <div id="root">`);
  }
  for (const marker of SIDECAR_FALLBACK_MARKERS) {
    if (html.includes(marker)) {
      throw new Error(`${label}: received standalone sidecar fallback HTML, not a bundled SPA`);
    }
  }
  const scripts: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    if (!/\btype=["']module["']/i.test(attrs)) continue;
    const src = /\bsrc=["']([^"']+\.js)["']/i.exec(attrs)?.[1];
    if (src) scripts.push(src);
  }
  if (scripts.length === 0) {
    throw new Error(`${label}: SPA shell has no built module entry script`);
  }
  return scripts;
}

async function assertSidecarSpaShell(
  baseUrl: string,
  path: string,
  label: string,
): Promise<readonly string[]> {
  const res = await fetch(`${baseUrl}${path}`);
  const text = await res.text();
  if (res.status !== 200) {
    throw new Error(`Expected GET ${path} to return 200 SPA shell, got ${res.status}`);
  }
  const scripts = assertSpaShellHtml(text, label);
  for (const script of scripts) {
    const assetUrl = new URL(script, `${baseUrl}/`).toString();
    const assetRes = await fetch(assetUrl);
    const assetText = await assetRes.text();
    if (assetRes.status !== 200 || assetText.trim().length === 0) {
      throw new Error(
        `Expected built SPA asset ${script} referenced by ${label} to return 200 non-empty JS, got ${assetRes.status}`,
      );
    }
    if (assetText.includes("Inkade Local Sidecar")) {
      throw new Error(`Built SPA asset ${script} resolved to sidecar fallback content`);
    }
  }
  return scripts;
}

async function assertSidecarHttpSurface(
  session: SidecarSession,
  secret: string,
): Promise<void> {
  const baseUrl = session.ready.url;
  const healthRes = await fetch(`${baseUrl}/api/v1/health`);
  if (healthRes.status !== 200) {
    throw new Error(`Expected GET /api/v1/health 200, got ${healthRes.status}`);
  }

  await assertSidecarSpaShell(baseUrl, "/", "GET /");
  await assertSidecarSpaShell(baseUrl, "/settings?section=sync", "GET /settings?section=sync");

  const missingApiRes = await fetch(`${baseUrl}/api/v1/nonexistent-endpoint`, {
    headers: sidecarSecretHeaders(secret),
  });
  if (missingApiRes.status !== 404) {
    throw new Error(`Expected unknown /api/v1/* path to return 404, got ${missingApiRes.status}`);
  }

  const missingAssetRes = await fetch(`${baseUrl}/assets/nonexistent.js`);
  if (missingAssetRes.status !== 404) {
    throw new Error(`Expected unknown asset path to return 404, got ${missingAssetRes.status}`);
  }

  const unauthWhoamiRes = await fetch(`${baseUrl}/api/v1/whoami`);
  if (unauthWhoamiRes.status !== 403) {
    throw new Error(
      `Expected unauthenticated GET /api/v1/whoami without secret to return 403, got ${unauthWhoamiRes.status}`,
    );
  }

  const authWhoamiRes = await fetch(`${baseUrl}/api/v1/whoami`, {
    headers: sidecarSecretHeaders(secret),
  });
  if (authWhoamiRes.status !== 200) {
    throw new Error(
      `Expected GET /api/v1/whoami with X-Inkade-Sidecar-Secret to return 200, got ${authWhoamiRes.status}`,
    );
  }
  const whoamiBody = (await authWhoamiRes.json()) as { serverInstanceId?: string };
  if (whoamiBody.serverInstanceId !== session.ready.serverInstanceId) {
    throw new Error(
      `serverInstanceId mismatch: whoami=${String(whoamiBody.serverInstanceId)}, ready=${session.ready.serverInstanceId}`,
    );
  }
}

async function fetchDocument(
  baseUrl: string,
  secret: string,
  documentId: string,
): Promise<SidecarDocumentPayload> {
  const res = await fetch(`${baseUrl}/api/v1/documents/${documentId}`, {
    headers: sidecarSecretHeaders(secret),
  });
  if (res.status !== 200) {
    throw new Error(`Expected GET /api/v1/documents/${documentId} 200, got ${res.status}`);
  }
  return (await res.json()) as SidecarDocumentPayload;
}

async function searchSidecar(
  baseUrl: string,
  secret: string,
  query: string,
): Promise<readonly SidecarSearchHit[]> {
  const res = await fetch(
    `${baseUrl}/api/v1/search?q=${encodeURIComponent(query)}&limit=10`,
    { headers: sidecarSecretHeaders(secret) },
  );
  if (res.status !== 200) {
    throw new Error(`Expected GET /api/v1/search?q=${query} 200, got ${res.status}`);
  }
  const payload = (await res.json()) as { hits?: readonly SidecarSearchHit[] };
  return payload.hits ?? [];
}

function assertSearchHit(
  hits: readonly SidecarSearchHit[],
  fixture: SidecarPersistenceFixture,
  label: string,
): void {
  const hit = hits.find((candidate) => candidate.entityId === fixture.documentId);
  if (!hit) {
    throw new Error(
      `Expected ${label} FTS hit for ${fixture.documentId}, got ${JSON.stringify(hits.map((h) => h.entityId))}`,
    );
  }
  console.log(`[build-sidecar --smoke] ${label} FTS hit: ${hit.title} (${hit.snippet})`);
}

/**
 * Large bodies (>= 64 KiB) are indexed through `pending_index_jobs` asynchronously, so the smoke
 * must poll — an immediate single read would race the worker lane that this very test proves.
 */
async function waitForDocumentFtsRows(
  dbPath: string,
  documentId: string,
  timeoutMs = 10_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const rowCount = countSearchFtsRows(dbPath, documentId);
    if (rowCount > 0 || Date.now() >= deadline) return rowCount;
    await Bun.sleep(50);
  }
}

function countSearchFtsRows(dbPath: string, documentId: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM search_fts WHERE entity_id = ?")
      .get(documentId);
    return row?.count ?? 0;
  } finally {
    db.close();
  }
}

/**
 * Writes one uniquely marked document, proves FTS5 indexes it, then reads it back through REST and
 * both a Latin marker and a CJK bigram query.
 */
async function assertDocumentSearchable(
  paths: SidecarPaths,
  baseUrl: string,
  secret: string,
  fixture: SidecarPersistenceFixture,
  phase: string,
): Promise<void> {
  const read = await fetchDocument(baseUrl, secret, fixture.documentId);
  if (read.document.title !== fixture.title || read.document.contentMarkdown !== fixture.contentMarkdown) {
    throw new Error(`${phase}: persisted document title/content mismatch`);
  }

  const ftsRows = await waitForDocumentFtsRows(paths.dbPath, fixture.documentId);
  if (ftsRows < 1) {
    throw new Error(`${phase}: search_fts has no row for ${fixture.documentId}`);
  }
  assertSearchHit(await searchSidecar(baseUrl, secret, fixture.marker), fixture, `${phase} marker`);
  if (fixture.tailMarker) {
    assertSearchHit(
      await searchSidecar(baseUrl, secret, fixture.tailMarker),
      fixture,
      `${phase} tail marker`,
    );
  }
  assertSearchHit(
    await searchSidecar(baseUrl, secret, SIDECAR_PROBE_CHINESE_KEYWORD),
    fixture,
    `${phase} CJK keyword`,
  );
}

async function createPersistenceFixture(
  baseUrl: string,
  secret: string,
  options?: { readonly minBytes?: number | undefined; readonly label?: string | undefined },
): Promise<SidecarPersistenceFixture> {
  const marker = `sidecar${randomBytes(6).toString("hex")}`;
  const tailMarker = options?.minBytes ? `sidecartail${randomBytes(6).toString("hex")}` : undefined;
  const title = `${marker} ${SIDECAR_PROBE_CHINESE_KEYWORD}${options?.label ? ` ${options.label}` : ""}`;
  let contentMarkdown = `# ${title}\n\n${SIDECAR_PROBE_CHINESE_KEYWORD} ${marker}\n`;
  if (options?.minBytes && tailMarker) {
    const line = `Sidecar large doc payload line ${"x".repeat(96)}\n`;
    const bodyBytes = Math.max(0, options.minBytes - Buffer.byteLength(contentMarkdown, "utf8") - 128);
    const lines = Math.ceil(bodyBytes / Buffer.byteLength(line, "utf8"));
    contentMarkdown += `\n${line.repeat(lines)}\n${tailMarker}\n`;
    if (Buffer.byteLength(contentMarkdown, "utf8") < options.minBytes) {
      throw new Error("Large sidecar fixture did not reach requested byte size");
    }
  }
  const createRes = await fetch(`${baseUrl}/api/v1/documents`, {
    method: "POST",
    headers: { ...sidecarSecretHeaders(secret), "content-type": "application/json" },
    body: JSON.stringify({
      spaceId: SIDECAR_PROBE_SPACE_ID,
      kind: "article",
      title,
      contentMarkdown,
      tags: ["sidecar-probe"],
    }),
  });
  if (createRes.status !== 201) {
    const errBody = await createRes.text();
    throw new Error(`Expected POST /api/v1/documents 201, got ${createRes.status}: ${errBody}`);
  }
  const created = (await createRes.json()) as SidecarDocumentPayload;
  const documentId = created.document?.id;
  if (!documentId) {
    throw new Error("POST /api/v1/documents succeeded without a document id");
  }
  return { documentId, marker, tailMarker, title, contentMarkdown };
}

function readAppliedMigrationRows(dbPath: string): AppliedMigrationRow[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .query<{ hash: string; created_at: number | string }, []>(
        "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
      )
      .all()
      .map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) }));
  } finally {
    db.close();
  }
}

function assertSidecarMigrations(
  dbPath: string,
  manifest: PackagedMigrationManifest,
  phase: string,
): void {
  const tags = verifyAppliedMigrations(manifest, readAppliedMigrationRows(dbPath));
  console.log(
    `[build-sidecar --smoke] ${phase}: ${tags.length} packaged migrations verified by sha256 (${tags.join(", ")})`,
  );
}

function assertSqliteIntegrity(dbPath: string): void {
  const db = new Database(dbPath, { readonly: true });
  try {
    const integrity = db.query<{ quick_check: string }, []>("PRAGMA quick_check").get();
    if (integrity?.quick_check !== "ok") {
      throw new Error(`SQLite quick_check failed: ${JSON.stringify(integrity)}`);
    }
  } finally {
    db.close();
  }
}

async function shutdownSidecarSession(session: SidecarSession, secret: string): Promise<number> {
  const shutdownRes = await fetch(`${session.ready.url}/internal/shutdown`, {
    method: "POST",
    headers: sidecarSecretHeaders(secret),
  });
  if (shutdownRes.status !== 200) {
    throw new Error(`Expected POST /internal/shutdown 200, got ${shutdownRes.status}`);
  }
  return Promise.race([
    session.proc.exited,
    new Promise<never>((_, reject) => {
      setTimeout(
        () =>
          reject(
            new Error(
              `Sidecar did not exit within ${SIDECAR_SHUTDOWN_TIMEOUT_MS}ms after /internal/shutdown`,
            ),
          ),
        SIDECAR_SHUTDOWN_TIMEOUT_MS,
      );
    }),
  ]);
}

async function assertCleanSidecarShutdown(
  paths: SidecarPaths,
  exitCode: number,
  stderrPromise: Promise<string>,
): Promise<void> {
  const stderrText = await stderrPromise;
  if (exitCode !== 0) {
    throw new Error(`Expected sidecar exit code 0, got ${exitCode}. stderr:\n${stderrText}`);
  }
  if (stderrText.includes("No compute entrypoint found")) {
    throw new Error(`Compiled sidecar failed to resolve --compute-job self invocation:\n${stderrText}`);
  }
  if (stderrText.includes("ComputeJobRunner error")) {
    throw new Error(`Compiled sidecar encountered compute subprocess error:\n${stderrText}`);
  }
  const lockPath = join(paths.dataDir, "sidecar.lock");
  if (existsSync(lockPath)) {
    throw new Error(`Expected sidecar.lock to be removed on shutdown: ${lockPath}`);
  }
  const discoveryPath = sidecarDiscoveryPath(paths);
  if (existsSync(discoveryPath)) {
    throw new Error(`Expected local-server.json to be removed on shutdown: ${discoveryPath}`);
  }
  const walPath = `${paths.dbPath}-wal`;
  if (existsSync(walPath) && statSync(walPath).size > 0) {
    throw new Error(
      `Expected WAL file to be truncated/removed on clean shutdown, size=${statSync(walPath).size}`,
    );
  }
}

const COMPUTE_JOB_SMOKE_MAX_PEAK_RSS_BYTES = 240 * 1024 * 1024;
const COMPUTE_JOB_DOCX_MAX_PEAK_RSS_BYTES = 320 * 1024 * 1024;

export interface ComputeJobSelfInvocationResult {
  readonly peakRssBytes: number;
  readonly docxPeakRssBytes: number;
  readonly envelope: Readonly<Record<string, unknown>>;
}

/**
 * Executes a compiled binary's `--compute-job export <noop>` and real 1,800-section
 * `--compute-job export <docx>` self-invocations with cwd `/` from an isolated data dir and
 * asserts: exit=0, `ok:true`, `summary.serverEntryLoaded === false`, noop `peakRssBytes <= 240 MiB`,
 * docx `peakRssBytes <= 320 MiB`, and no `sidecar.lock`.
 */
export async function assertComputeJobSelfInvocation(
  binaryPath: string,
  tempRoot: string,
): Promise<ComputeJobSelfInvocationResult> {
  const invocationDir = mkdtempSync(join(tempRoot, "compute-self-invocation-"));
  const reqPath = join(invocationDir, "compute-noop-request.json");
  const envelopePath = join(invocationDir, "compute-noop-envelope.json");
  const computeDataDir = join(invocationDir, "compute-data");
  writeFileSync(reqPath, JSON.stringify({ v: 1, kind: "export", op: "noop", jobId: "smoke-noop" }));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "INKADE_COMPUTE_ENVELOPE_FD") env[key] = value;
  }
  env.INKADE_COMPUTE_ENVELOPE_PATH = envelopePath;
  env.INKADE_DATA_DIR = computeDataDir;
  env.INKADE_DB_PATH = join(computeDataDir, "inkade.db");
  const proc = Bun.spawn([binaryPath, "--compute-job", "export", reqPath], {
    cwd: process.platform === "win32" ? tempRoot : "/",
    env,
    stdout: "ignore",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  const stderrText = await new Response(proc.stderr).text();
  if (exitCode !== 0) {
    throw new Error(`Compiled sidecar --compute-job self invocation failed (${exitCode}):\n${stderrText}`);
  }
  const lockPath = join(computeDataDir, "sidecar.lock");
  if (existsSync(lockPath)) {
    throw new Error(`Compiled sidecar --compute-job unexpectedly created sidecar.lock at ${lockPath}`);
  }
  const envelopeText = existsSync(envelopePath) ? readFileSync(envelopePath, "utf8") : "";
  let envelope: unknown;
  try {
    envelope = JSON.parse(envelopeText);
  } catch {
    throw new Error(`Compiled sidecar --compute-job emitted invalid envelope JSON: ${envelopeText}`);
  }
  if (
    typeof envelope !== "object" ||
    envelope === null ||
    !("ok" in envelope) ||
    envelope.ok !== true ||
    !("jobId" in envelope) ||
    envelope.jobId !== "smoke-noop"
  ) {
    throw new Error(`Compiled sidecar --compute-job emitted invalid envelope: ${envelopeText}`);
  }
  const envelopeRecord = envelope as Record<string, unknown>;
  const summary = envelopeRecord.summary;
  if (typeof summary !== "object" || summary === null || Array.isArray(summary)) {
    throw new Error(`Compiled sidecar --compute-job emitted envelope without summary object: ${envelopeText}`);
  }
  const summaryRecord = summary as Record<string, unknown>;
  if (summaryRecord.probe !== "ok") {
    throw new Error(`Compiled sidecar --compute-job noop summary.probe=${String(summaryRecord.probe)} (expected "ok"): ${envelopeText}`);
  }
  const serverEntryLoaded = summaryRecord.serverEntryLoaded;
  if (serverEntryLoaded !== false) {
    throw new Error(`Compiled sidecar --compute-job summary.serverEntryLoaded=${String(serverEntryLoaded)} (expected false): the compute entry must not evaluate the server entry`);
  }
  const peakRssBytes = envelopeRecord.peakRssBytes;
  if (typeof peakRssBytes !== "number" || !Number.isFinite(peakRssBytes) || peakRssBytes <= 0) {
    throw new Error(`Compiled sidecar --compute-job reported invalid peakRssBytes: ${String(peakRssBytes)}`);
  }
  if (peakRssBytes > COMPUTE_JOB_SMOKE_MAX_PEAK_RSS_BYTES) {
    throw new Error(`Compiled sidecar --compute-job peakRssBytes=${peakRssBytes} (${(peakRssBytes / (1024 * 1024)).toFixed(2)} MiB) exceeds ${COMPUTE_JOB_SMOKE_MAX_PEAK_RSS_BYTES / (1024 * 1024)} MiB; server modules may have been loaded`);
  }

  // Real 1,800-section DOCX smoke check ensures the lazy DOCX bundle stays within the 320 MiB cap.
  const docxInPath = join(invocationDir, "compute-docx-input.json");
  const docxOutPath = join(invocationDir, "compute-docx-output.docx");
  const docxReqPath = join(invocationDir, "compute-docx-request.json");
  const docxEnvelopePath = join(invocationDir, "compute-docx-envelope.json");
  const largeMd =
    "# Large Docx\n\n" +
    Array.from({ length: 1800 }, (_, i) => `## Sec ${i}\n\nPara ${i} **bold** \`code\`.\n`).join("\n");
  writeFileSync(docxInPath, JSON.stringify({ title: "Large Docx", markdown: largeMd }));
  writeFileSync(
    docxReqPath,
    JSON.stringify({
      v: 1,
      kind: "export",
      op: "docx",
      jobId: "smoke-docx",
      inputPath: docxInPath,
      outputPath: docxOutPath,
    }),
  );
  const docxEnv: Record<string, string> = { ...env, INKADE_COMPUTE_ENVELOPE_PATH: docxEnvelopePath };
  const docxProc = Bun.spawn([binaryPath, "--compute-job", "export", docxReqPath], {
    cwd: process.platform === "win32" ? tempRoot : "/",
    env: docxEnv,
    stdout: "ignore",
    stderr: "pipe",
  });
  const docxExit = await docxProc.exited;
  const docxStderr = await new Response(docxProc.stderr).text();
  if (docxExit !== 0) {
    throw new Error(`Compiled sidecar --compute-job export docx failed (${docxExit}):\n${docxStderr}`);
  }
  const docxEnvelopeText = existsSync(docxEnvelopePath) ? readFileSync(docxEnvelopePath, "utf8") : "";
  let docxEnvelope: unknown;
  try {
    docxEnvelope = JSON.parse(docxEnvelopeText);
  } catch {
    throw new Error(`Compiled sidecar --compute-job export docx emitted invalid envelope JSON: ${docxEnvelopeText}`);
  }
  const docxRecord = docxEnvelope as Record<string, unknown>;
  const docxPeakRssBytes = docxRecord.peakRssBytes;
  if (
    docxRecord.ok !== true ||
    docxRecord.jobId !== "smoke-docx" ||
    typeof docxPeakRssBytes !== "number" ||
    !Number.isFinite(docxPeakRssBytes) ||
    docxPeakRssBytes <= 0
  ) {
    throw new Error(`Compiled sidecar --compute-job export docx emitted invalid envelope: ${docxEnvelopeText}`);
  }
  if (docxPeakRssBytes > COMPUTE_JOB_DOCX_MAX_PEAK_RSS_BYTES) {
    throw new Error(
      `Compiled sidecar --compute-job export docx peakRssBytes=${docxPeakRssBytes} (${(docxPeakRssBytes / (1024 * 1024)).toFixed(2)} MiB) exceeds ${COMPUTE_JOB_DOCX_MAX_PEAK_RSS_BYTES / (1024 * 1024)} MiB`,
    );
  }
  console.log(`[build-sidecar --smoke] --compute-job self invocation verified (exit=0, ok=true, serverEntryLoaded=false, noopPeakRss=${(peakRssBytes / (1024 * 1024)).toFixed(2)} MiB, docxPeakRss=${(docxPeakRssBytes / (1024 * 1024)).toFixed(2)} MiB, sidecar.lock=absent)`);
  return { peakRssBytes, docxPeakRssBytes, envelope: envelopeRecord };
}

export type SidecarEntryCompiler = (
  entryPath: string,
  outPath: string,
  target?: string,
) => Promise<void>;

/**
 * Negative controls for the desktop smoke gate: a fake entry that statically imports the full
 * server entrypoint before dispatching `--compute-job` must fail both the static boundary check
 * and the compiled-binary runtime assertion (`summary.serverEntryLoaded === true`).
 */
export async function runSidecarNegativeBoundaryControls(
  tempRoot: string,
  target?: string,
  compileEntry: SidecarEntryCompiler = async (entryPath, outPath, compileTarget) => {
    await compileStandaloneBinary(entryPath, outPath, compileTarget, "sidecar-negative-control");
  },
): Promise<void> {
  const controlDir = mkdtempSync(join(tempRoot, "sidecar-negative-control-"));
  const fakeEntryPath = join(controlDir, "fake-sidecar-entry.ts");
  const fakeEntrySource = [
    `import { startServer } from ${JSON.stringify(SERVER_ENTRY_MODULE)};`,
    'if (process.argv[2] === "--compute-job") {',
    `  const { runComputeJobCli } = await import(${JSON.stringify(COMPUTE_JOB_ENTRY)});`,
    "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
    "}",
    "await startServer();",
    "",
  ].join("\n");
  writeFileSync(fakeEntryPath, fakeEntrySource);

  let staticError: Error | null = null;
  try {
    verifySidecarEntryStaticBoundary(fakeEntryPath);
  } catch (err) {
    staticError = err instanceof Error ? err : new Error(String(err));
  }
  if (staticError === null) {
    throw new Error(
      "Sidecar negative control failed: static boundary check accepted an entry statically importing index.ts",
    );
  }
  console.log(`[build-sidecar --smoke] Negative control rejected statically: ${staticError.message}`);

  const fakeBinaryPath = join(controlDir, defaultBinaryName(target));
  await compileEntry(fakeEntryPath, fakeBinaryPath, target);
  let runtimeError: Error | null = null;
  try {
    await assertComputeJobSelfInvocation(fakeBinaryPath, tempRoot);
  } catch (err) {
    runtimeError = err instanceof Error ? err : new Error(String(err));
  }
  if (runtimeError === null) {
    throw new Error(
      "Sidecar negative control failed: runtime self-invocation accepted an entry that loaded the server entry",
    );
  }
  if (!runtimeError.message.includes("serverEntryLoaded=true")) {
    throw new Error(`Sidecar negative control failed for an unexpected reason: ${runtimeError.message}`);
  }
  console.log(`[build-sidecar --smoke] Negative control rejected at runtime: ${runtimeError.message}`);
}

export async function runSidecarCompileSmoke(
  target?: string,
  syncOutPath?: string,
): Promise<void> {
  const webDistDir = resolve(REPO_ROOT, "apps/web/dist");
  if (!existsSync(join(webDistDir, "index.html"))) {
    throw new Error(
      `Missing built web SPA at ${webDistDir}/index.html; run \`bun run build:web\` before --smoke so the sidecar is verified against real assets instead of the fallback HTML.`,
    );
  }
  const tempRoot = mkdtempSync(join(tmpdir(), "inkade-sidecar-smoke-"));
  const paths: SidecarPaths = {
    tempRoot,
    dataDir: join(tempRoot, "data"),
    dbPath: join(tempRoot, "data", "inkade.db"),
    configDir: join(tempRoot, "config"),
    webDistDir,
  };
  const binaryPath = join(tempRoot, defaultBinaryName(target));
  const secret = randomBytes(32).toString("hex");
  const resolvedSyncOut = syncOutPath ?? defaultOutPath(target);
  const migrationManifest = loadPackagedMigrationManifestFromDisk(
    resolve(REPO_ROOT, "packages/db/drizzle"),
  );

  let proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  try {
    assertMigrationManifestsEqual(migrationManifest, loadInlinePackagedMigrationManifest());
    console.log(
      `[build-sidecar --smoke] Packaged migration manifest: ${migrationManifest.entries
        .map((entry) => `${entry.tag}:${entry.sqlSha256.slice(0, 8)}`)
        .join(", ")}`,
    );

    const staticImports = verifySidecarEntryStaticBoundary(SIDECAR_SERVER_ENTRY);
    console.log(
      `[build-sidecar --smoke] Static entry boundary verified: ${SIDECAR_SERVER_ENTRY} has ${staticImports.length} top-level static imports`,
    );

    console.log(`[build-sidecar --smoke] Compiling single binary into ${tempRoot}...`);
    await buildSidecarBinary({ outPath: binaryPath, target });
    const sidecarSizeMb = (statSync(binaryPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[build-sidecar --smoke] Compiled inkade-sidecar (${sidecarSizeMb} MiB). Verifying --compute-job self invocation...`);
    await assertComputeJobSelfInvocation(binaryPath, tempRoot);
    await runSidecarNegativeBoundaryControls(tempRoot, target);

    const first = await spawnSidecarSession(paths, binaryPath, secret);
    proc = first.proc;
    assertDiscoveryFile(paths, first.ready, secret);
    await assertSidecarHttpSurface(first, secret);
    assertSidecarMigrations(paths.dbPath, migrationManifest, "boot #1");
    const fixture = await createPersistenceFixture(first.ready.url, secret);
    await assertDocumentSearchable(paths, first.ready.url, secret, fixture, "boot #1");
    const largeFixture = await createPersistenceFixture(first.ready.url, secret, {
      minBytes: 160 * 1024,
      label: "large-worker-160k",
    });
    await assertDocumentSearchable(paths, first.ready.url, secret, largeFixture, "boot #1 large >=128KiB");
    const firstExit = await shutdownSidecarSession(first, secret);
    proc = null;
    await assertCleanSidecarShutdown(paths, firstExit, first.stderrPromise);
    assertSqliteIntegrity(paths.dbPath);
    assertSidecarMigrations(paths.dbPath, migrationManifest, "boot #1 shutdown");

    console.log("[build-sidecar --smoke] Restarting sidecar on the same data dir...");
    const second = await spawnSidecarSession(paths, binaryPath, secret);
    proc = second.proc;
    assertDiscoveryFile(paths, second.ready, secret);
    await assertSidecarHttpSurface(second, secret);
    assertSidecarMigrations(paths.dbPath, migrationManifest, "boot #2 (restart)");
    await assertDocumentSearchable(paths, second.ready.url, secret, fixture, "boot #2 restart");
    await assertDocumentSearchable(paths, second.ready.url, secret, largeFixture, "boot #2 restart large >=128KiB");
    const secondExit = await shutdownSidecarSession(second, secret);
    proc = null;
    await assertCleanSidecarShutdown(paths, secondExit, second.stderrPromise);
    assertSqliteIntegrity(paths.dbPath);
    assertSidecarMigrations(paths.dbPath, migrationManifest, "boot #2 shutdown");

    const syncedPath = syncVerifiedBinary(binaryPath, resolvedSyncOut, isWindowsTarget(target));
    console.log(
      `[build-sidecar --smoke] PASS: single compiled $bunfs binary verified (health=200, spa=200, secret=0600, CSRF=403, whoami=200, --compute-job self invocation serverEntryLoaded=false, module-boundary positive/negative controls rejected, shutdown=0, lock cleaned, SQLite quick_check=ok, migrations=${migrationManifest.entries.length} sha256-verified, search_fts=hit, restart-persistence=ok) -> synced ${syncedPath}`,
    );
  } finally {
    if (proc) {
      try {
        proc.kill("SIGKILL");
        await proc.exited;
      } catch (killErr) {
        console.warn("[build-sidecar --smoke] failed to terminate sidecar during cleanup:", killErr);
      }
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { out: { type: "string" }, target: { type: "string" }, smoke: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log("Usage: bun run scripts/build-sidecar.ts [--out <path>] [--target <bun-target>] [--smoke]");
    return;
  }
  if (values.smoke) { await runSidecarCompileSmoke(values.target, values.out); return; }
  const sidecarPath = await buildSidecarBinary({ outPath: values.out ?? defaultOutPath(values.target), target: values.target });
  console.log(`Built sidecar binary: ${sidecarPath}`);
}

if (import.meta.main) {
  await main();
}
