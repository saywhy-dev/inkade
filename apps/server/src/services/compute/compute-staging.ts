import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  computeUtf8ByteLength,
  isPlainProseWithoutMarkdownSyntax,
  type ChunkEntityInput,
} from "@inkade/core/compute-lite";
import type { ServerLogger } from "../../logger.ts";
import {
  COMPUTE_ENVELOPE_FD_ENV,
  COMPUTE_ENVELOPE_PATH_ENV,
  COMPUTE_ERROR_CODES,
  guardChunkJsonlDraftRecord,
  hasErrnoCode,
  parseJsonUnknown,
  type ChunkJsonlDraftRecord,
  type ComputeErrorCode,
  type ComputeJobKind,
} from "./job-protocol.ts";

/**
 * Pure staging, routing, child-env sanitization, invocation resolution, and OOM classification
 * helpers for `ComputeJobRunner`. Zero `zod`, zero `@inkade/db`, zero `hono`.
 */

export const COMPUTE_STRUCTURED_PARSE_MIN_BYTES = 128 * 1024;
export const COMPUTE_ANY_TEXT_MIN_BYTES = 2 * 1024 * 1024;
export const COMPUTE_DOCX_SUBPROCESS_MIN_BYTES = 1024 * 1024;

export const BUN_JSC_STRIPPED_VARS = [
  "BUN_JSC_useDFGJIT",
  "BUN_JSC_useFTLJIT",
  "BUN_JSC_useJIT",
] as const;

const SAFE_CHILD_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "NODE_ENV",
] as const;

const DEFAULT_STAGING_READ_CHUNK_BYTES = 64 * 1024;
const EXIT_CODE_SIGKILL = 137;
const ESRCH_CODES: ReadonlySet<string> = new Set(["ESRCH"]);
const ENOENT_CODES: ReadonlySet<string> = new Set(["ENOENT"]);
const O_NOFOLLOW_FLAG = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;

export class ComputeJobError extends Error {
  readonly code: ComputeErrorCode;
  readonly retryable: boolean;
  readonly peakRssBytes: number | null;
  readonly signalCode: string | null;
  readonly exitCode: number | null;

  constructor(
    code: ComputeErrorCode,
    message: string,
    options?: {
      readonly retryable?: boolean | undefined;
      readonly peakRssBytes?: number | null | undefined;
      readonly signalCode?: string | null | undefined;
      readonly exitCode?: number | null | undefined;
    },
  ) {
    super(message);
    this.name = "ComputeJobError";
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.peakRssBytes = options?.peakRssBytes ?? null;
    this.signalCode = options?.signalCode ?? null;
    this.exitCode = options?.exitCode ?? null;
  }
}

export type ComputeExecutionMode = "auto" | "script" | "binary";

export interface ComputeInvocation {
  readonly mode: "script" | "binary";
  readonly command: readonly string[];
  readonly entrypoint: string;
}

export interface ResolveComputeInvocationOptions {
  readonly mode?: ComputeExecutionMode | undefined;
  readonly scriptDir?: string | undefined;
  readonly computeBinaryPath?: string | undefined;
  readonly execPath?: string | undefined;
  readonly moduleDir?: string | undefined;
  readonly moduleUrl?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export function classifyTextComputeRoute(text: string): "main" | "subprocess" {
  const utf8Bytes = computeUtf8ByteLength(text);
  if (utf8Bytes < COMPUTE_STRUCTURED_PARSE_MIN_BYTES) return "main";
  if (utf8Bytes >= COMPUTE_ANY_TEXT_MIN_BYTES) return "subprocess";
  return isPlainProseWithoutMarkdownSyntax(text) ? "main" : "subprocess";
}

export function classifyFtsComputeRoute(text: string): "main" | "subprocess" {
  return computeUtf8ByteLength(text) >= COMPUTE_ANY_TEXT_MIN_BYTES ? "subprocess" : "main";
}

export function measureChunkInputUtf8Bytes(input: ChunkEntityInput): number {
  let total = computeUtf8ByteLength(input.contentMarkdown);
  if (input.contentText !== undefined) {
    total += computeUtf8ByteLength(input.contentText);
  }
  if (input.outlineNodes !== undefined) {
    for (const node of input.outlineNodes) {
      total += computeUtf8ByteLength(node.contentMarkdown);
      total += computeUtf8ByteLength(node.noteMarkdown);
    }
  }
  if (input.pdfPages !== undefined) {
    for (const page of input.pdfPages) {
      total += computeUtf8ByteLength(page.text);
    }
  }
  return total;
}

export function buildCleanChildEnv(
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
  overrides?: Readonly<Record<string, string | undefined>>,
  ipcEnv?: { readonly envelopePath: string; readonly useFd3: boolean },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of SAFE_CHILD_ENV_ALLOWLIST) {
    const val = baseEnv[key];
    if (val !== undefined) env[key] = val;
  }
  if (overrides !== undefined) {
    for (const [key, val] of Object.entries(overrides)) {
      if (val === undefined) {
        delete env[key];
      } else {
        env[key] = val;
      }
    }
  }
  if (ipcEnv !== undefined) {
    env[COMPUTE_ENVELOPE_PATH_ENV] = ipcEnv.envelopePath;
    if (ipcEnv.useFd3) {
      env[COMPUTE_ENVELOPE_FD_ENV] = "3";
    } else {
      delete env[COMPUTE_ENVELOPE_FD_ENV];
    }
  }
  // Subprocesses are short-lived and reclaim 100% RSS on exit; always run full-speed JIT.
  for (const jscKey of BUN_JSC_STRIPPED_VARS) {
    delete env[jscKey];
  }
  return env;
}

function binaryNameForPlatform(platform: NodeJS.Platform): string {
  return platform === "win32" ? "inkade-compute.exe" : "inkade-compute";
}

function resolveTripleSiblingBinary(
  execPath: string,
  platform: NodeJS.Platform,
): string | null {
  const ext = platform === "win32" ? ".exe" : "";
  const rawBase = basename(execPath);
  const stripped =
    ext.length > 0 && rawBase.endsWith(ext) ? rawBase.slice(0, -ext.length) : rawBase;
  const sidecarPrefix = "inkade-sidecar-";
  if (stripped.startsWith(sidecarPrefix) && stripped.length > sidecarPrefix.length) {
    const triple = stripped.slice(sidecarPrefix.length);
    return join(dirname(execPath), `inkade-compute-${triple}${ext}`);
  }
  const tripleMatch =
    /-((?:aarch64|x86_64)-(?:apple-darwin|pc-windows-msvc|unknown-linux-gnu|unknown-linux-musl))$/.exec(
      stripped,
    );
  if (tripleMatch?.[1] !== undefined) {
    return join(dirname(execPath), `inkade-compute-${tripleMatch[1]}${ext}`);
  }
  return null;
}

function findScriptEntrypoint(
  kind: ComputeJobKind,
  scriptDir: string | undefined,
  moduleDir: string,
): string | null {
  const candidates: string[] = [];
  if (scriptDir !== undefined && scriptDir.length > 0) {
    candidates.push(join(scriptDir, `job-${kind}.js`), join(scriptDir, `job-${kind}.ts`));
  }
  candidates.push(
    join(moduleDir, `job-${kind}.js`),
    join(moduleDir, `job-${kind}.ts`),
    resolve(moduleDir, "../../../dist", `job-${kind}.js`),
  );
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveComputeInvocation(
  kind: ComputeJobKind,
  reqPath: string,
  options?: ResolveComputeInvocationOptions,
): ComputeInvocation {
  const mode = options?.mode ?? "auto";
  const execPath = options?.execPath ?? process.execPath;
  const moduleDir = options?.moduleDir ?? import.meta.dir;
  const moduleUrl = options?.moduleUrl ?? import.meta.url;
  const platform = options?.platform ?? process.platform;
  const siblingBinary = join(dirname(execPath), binaryNameForPlatform(platform));
  const isCompiled = moduleUrl.includes("/$bunfs/") || moduleUrl.includes("/~BUN/");
  const tripleSibling = isCompiled ? resolveTripleSiblingBinary(execPath, platform) : null;
  const explicitBinary = options?.computeBinaryPath;

  if (mode === "binary") {
    const binaryPath = explicitBinary ?? siblingBinary;
    return {
      mode: "binary",
      entrypoint: binaryPath,
      command: [binaryPath, kind, reqPath],
    };
  }

  if (mode === "auto") {
    if (explicitBinary !== undefined && existsSync(explicitBinary)) {
      return {
        mode: "binary",
        entrypoint: explicitBinary,
        command: [explicitBinary, kind, reqPath],
      };
    }
    if (isCompiled) {
      if (existsSync(siblingBinary)) {
        return {
          mode: "binary",
          entrypoint: siblingBinary,
          command: [siblingBinary, kind, reqPath],
        };
      }
      if (tripleSibling !== null && existsSync(tripleSibling)) {
        return {
          mode: "binary",
          entrypoint: tripleSibling,
          command: [tripleSibling, kind, reqPath],
        };
      }
    }
  }

  const scriptPath =
    isCompiled && options?.scriptDir === undefined
      ? null
      : findScriptEntrypoint(kind, options?.scriptDir, moduleDir);
  if (scriptPath === null) {
    const expectedSuffix =
      tripleSibling !== null
        ? ` (expected sibling binary at ${siblingBinary} or ${tripleSibling})`
        : ` (expected sibling binary at ${siblingBinary})`;
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.Unavailable,
      `No compute entrypoint found for kind "${kind}"${expectedSuffix}`,
      { retryable: true },
    );
  }
  return {
    mode: "script",
    entrypoint: scriptPath,
    command: [execPath, scriptPath, reqPath],
  };
}

export function normalizePositiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return fallback;
  return Math.floor(value);
}

export function formatSignalCode(signalCode: string | number | null): string | null {
  if (signalCode === null) return null;
  if (typeof signalCode === "string") return signalCode;
  return String(signalCode);
}

export function isPathInsideRoot(rootReal: string, targetPath: string): boolean {
  const rel = relative(rootReal, targetPath);
  return (
    rel.length === 0 || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(`..${sep}`))
  );
}

export function ensureComputeStagingDir(stagingDir: string): string {
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  chmodSync(stagingDir, 0o700);
  const stat = lstatSync(stagingDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.StagingError,
      `Compute staging root must be a real directory: ${stagingDir}`,
    );
  }
  return realpathSync(stagingDir);
}

function lstatIfExists(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath);
  } catch (err) {
    if (hasErrnoCode(err, ENOENT_CODES)) return null;
    throw err;
  }
}

export function assertPathInsideStaging(stagingDir: string, targetPath: string): string {
  const rootReal = ensureComputeStagingDir(stagingDir);
  const resolvedTarget = resolve(targetPath);
  const targetStat = lstatIfExists(resolvedTarget);
  if (targetStat !== null) {
    if (targetStat.isSymbolicLink()) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.StagingError,
        `Refusing symlink inside compute staging: ${targetPath}`,
      );
    }
    const targetReal = realpathSync(resolvedTarget);
    if (!isPathInsideRoot(rootReal, targetReal)) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.StagingError,
        `Refusing resolved path outside compute staging: ${targetPath}`,
      );
    }
    return targetReal;
  }
  const parentPath = dirname(resolvedTarget);
  const candidate =
    lstatIfExists(parentPath) !== null
      ? join(realpathSync(parentPath), relative(parentPath, resolvedTarget))
      : resolvedTarget;
  if (!isPathInsideRoot(rootReal, candidate)) {
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.StagingError,
      `Refusing compute staging path outside root: ${targetPath}`,
    );
  }
  return candidate;
}

export function cleanupComputeStagingEntries(
  stagingDir: string,
  logger: ServerLogger | undefined,
): { readonly removed: number; readonly durationMs: number; readonly at: string } {
  const startedAt = performance.now();
  const rootReal = ensureComputeStagingDir(stagingDir);
  const entries = readdirSync(rootReal);
  let removed = 0;
  for (const entry of entries) {
    const fullPath = join(rootReal, entry);
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      unlinkSync(fullPath);
      removed += 1;
      continue;
    }
    const entryReal = realpathSync(fullPath);
    if (!isPathInsideRoot(rootReal, entryReal)) {
      logger?.warn({ entry }, "Skipped unsafe compute staging entry outside staging root");
      continue;
    }
    rmSync(entryReal, { recursive: true, force: true });
    removed += 1;
  }
  const durationMs = Math.max(0, performance.now() - startedAt);
  if (removed > 0) {
    logger?.info({ removed, durationMs }, "Cleaned stale compute staging entries");
  }
  return { removed, durationMs, at: new Date().toISOString() };
}

export function removeStagingJobDirSafe(stagingDir: string, jobDir: string): void {
  const stat = lstatIfExists(jobDir);
  if (stat === null) return;
  const rootReal = ensureComputeStagingDir(stagingDir);
  if (stat.isSymbolicLink()) {
    const parentReal = realpathSync(dirname(jobDir));
    if (!isPathInsideRoot(rootReal, parentReal)) return;
    unlinkSync(jobDir);
    return;
  }
  const real = realpathSync(jobDir);
  if (!isPathInsideRoot(rootReal, real)) return;
  rmSync(real, { recursive: true, force: true });
}

export function readOptionalFileUtf8Bounded(filePath: string, maxBytes: number): string {
  if (!existsSync(filePath)) return "";
  const fd = openSync(filePath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
  try {
    const buf = Buffer.alloc(maxBytes);
    const readBytes = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, readBytes).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function parseJsonlDraftLine(line: string, invalidMessage: string): ChunkJsonlDraftRecord {
  let raw: unknown;
  try {
    raw = parseJsonUnknown(line);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.InvalidEnvelope,
      `${invalidMessage}: ${detail}`,
      { retryable: true },
    );
  }
  const parsed = guardChunkJsonlDraftRecord(raw);
  if (parsed === null) {
    throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, invalidMessage, {
      retryable: true,
    });
  }
  return parsed;
}

export function parseJsonlFileStream(
  filePath: string,
  onRecord: (record: ChunkJsonlDraftRecord) => void,
): void {
  const fd = openSync(filePath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
  try {
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const chunk = Buffer.alloc(DEFAULT_STAGING_READ_CHUNK_BYTES);
    let carry = "";
    const flushLines = (finalFlush: boolean): void => {
      let nl = carry.indexOf("\n");
      while (nl !== -1) {
        const line = carry.slice(0, nl).trim();
        carry = carry.slice(nl + 1);
        if (line.length > 0) {
          onRecord(
            parseJsonlDraftLine(line, "Compute chunk_and_embed emitted an invalid JSONL record"),
          );
        }
        nl = carry.indexOf("\n");
      }
      if (finalFlush) {
        const tail = carry.trim();
        if (tail.length > 0) {
          onRecord(
            parseJsonlDraftLine(
              tail,
              "Compute chunk_and_embed emitted an invalid trailing JSONL record",
            ),
          );
        }
      }
    };
    for (;;) {
      const bytesRead = readSync(fd, chunk, 0, chunk.byteLength, null);
      if (bytesRead <= 0) break;
      carry += decoder.decode(chunk.subarray(0, bytesRead), { stream: true });
      flushLines(false);
    }
    carry += decoder.decode();
    flushLines(true);
  } finally {
    closeSync(fd);
  }
}

export function safeKillProcess(
  proc: Bun.Subprocess<"ignore", number, number>,
  signal: "SIGTERM" | "SIGKILL",
): void {
  if (proc.exitCode !== null) return;
  try {
    proc.kill(signal);
  } catch (err) {
    if (!hasErrnoCode(err, ESRCH_CODES)) {
      throw err;
    }
  }
}

export function isOomTermination(input: {
  readonly exitCode: number;
  readonly signalCode: string | null;
  readonly peakRssBytes: number;
  readonly oomRssThresholdMb: number | undefined;
  readonly killedByRunner: boolean;
}): boolean {
  if (input.killedByRunner) return false;
  if (input.signalCode === "SIGKILL" || input.exitCode === EXIT_CODE_SIGKILL) {
    return true;
  }
  if (input.oomRssThresholdMb !== undefined && input.oomRssThresholdMb > 0) {
    const peakMb = input.peakRssBytes / (1024 * 1024);
    if (peakMb >= input.oomRssThresholdMb && input.exitCode !== 0) return true;
  }
  return false;
}
