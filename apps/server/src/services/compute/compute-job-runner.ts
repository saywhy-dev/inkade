import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  chunkEntityContent, isPlainProseWithoutMarkdownSyntax, parseDocumentOnce, tokenizeForFtsIndex,
  type ChunkEntityInput, type ChunkingOptions, type ParsedMarkdownDocument,
} from "@inkade/core/compute-lite";
import { BLOB_EXTRACTION_ERROR_CODES } from "@inkade/core/worker-safe";
import type { ServerLogger } from "../../logger.ts";
import { MAX_PDF_BYTES } from "../blob/blob-limits.ts";
import type { PdfExtractionWireResult } from "../blob/pdf-extract.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import { ComputePriorityQueue, type ComputeJobPriority, type ComputeQueueWaitStats } from "./compute-priority-queue.ts";
import {
  assertPathInsideStaging, buildCleanChildEnv, BUN_JSC_STRIPPED_VARS, classifyFtsComputeRoute,
  classifyTextComputeRoute, cleanupComputeStagingEntries, COMPUTE_ANY_TEXT_MIN_BYTES,
  COMPUTE_STRUCTURED_PARSE_MIN_BYTES, ComputeJobError, ensureComputeStagingDir, formatSignalCode,
  isOomTermination, measureChunkInputUtf8Bytes, parseJsonlFileStream, readOptionalFileUtf8Bounded,
  removeStagingJobDirSafe, resolveComputeInvocation, safeKillProcess,
  type ComputeExecutionMode, type ComputeInvocation, type ResolveComputeInvocationOptions,
} from "./compute-staging.ts";
import {
  COMPUTE_ERROR_CODES, COMPUTE_PROTOCOL_VERSION, decodeFloat32Base64, guardParsedMarkdownDocument,
  guardPdfExtractionWireResult, openWriteMode0600, parseJsonUnknown, readEnvelopeFromFile,
  readFileNoFollowBytes, readFileNoFollowUtf8, writeFileMode0600,
  type ChunkJsonlDraftRecord, type ComputeJobEnvelope, type ComputeJobEnvelopeOk, type ComputeJobKind,
  type ComputeJobRequest, type DocxExportInputPayload,
} from "./job-protocol.ts";
export type { ComputeJobPriority } from "./compute-priority-queue.ts";
export {
  buildCleanChildEnv, BUN_JSC_STRIPPED_VARS, classifyFtsComputeRoute, classifyTextComputeRoute,
  COMPUTE_ANY_TEXT_MIN_BYTES, COMPUTE_STRUCTURED_PARSE_MIN_BYTES, ComputeJobError,
  resolveComputeInvocation, type ComputeExecutionMode, type ComputeInvocation,
  type ResolveComputeInvocationOptions,
};
export interface MappedComputeJobError {
  readonly httpStatus: 400 | 503;
  readonly code: "SERVICE_UNAVAILABLE" | "VALIDATION_ERROR";
  readonly syncErrorCode: "SERVICE_UNAVAILABLE" | "VALIDATION_ERROR" | "PAYLOAD_TOO_LARGE";
  readonly retryable: boolean;
  readonly fix: string;
}
/** Single source mapping `ComputeJobError` across HTTP, Sync Push, and MCP boundaries. */
export function mapComputeJobError(err: ComputeJobError): MappedComputeJobError {
  switch (err.code) {
    case COMPUTE_ERROR_CODES.ResourceLimit:
      return {
        httpStatus: 503,
        code: "SERVICE_UNAVAILABLE",
        syncErrorCode: err.retryable ? "SERVICE_UNAVAILABLE" : "PAYLOAD_TOO_LARGE",
        retryable: err.retryable,
        fix: "Document requires unbounded Markdown parsing beyond the resource limit. Split large unsegmented HTML/code blocks or retry after reducing complexity.",
      };
    case COMPUTE_ERROR_CODES.Busy:
    case COMPUTE_ERROR_CODES.QueueTimeout:
    case COMPUTE_ERROR_CODES.ExecTimeout:
    case COMPUTE_ERROR_CODES.Aborted:
      return {
        httpStatus: 503,
        code: "SERVICE_UNAVAILABLE",
        syncErrorCode: "SERVICE_UNAVAILABLE",
        retryable: true,
        fix: "Compute worker was busy, timed out, or aborted before commit. Retry after a brief backoff.",
      };
    case COMPUTE_ERROR_CODES.Oom:
      return {
        httpStatus: 503,
        code: "SERVICE_UNAVAILABLE",
        syncErrorCode: "PAYLOAD_TOO_LARGE",
        retryable: false,
        fix: "Compute job exceeded memory limits and cannot succeed on blind retry. Reduce document or attachment size before retrying.",
      };
    case COMPUTE_ERROR_CODES.InvalidRequest:
      return {
        httpStatus: 400,
        code: "VALIDATION_ERROR",
        syncErrorCode: "VALIDATION_ERROR",
        retryable: false,
        fix: "Compute job request was rejected as invalid. Verify input arguments before retrying.",
      };
    case COMPUTE_ERROR_CODES.Unavailable:
      return {
        httpStatus: 503,
        code: "SERVICE_UNAVAILABLE",
        syncErrorCode: "SERVICE_UNAVAILABLE",
        retryable: true,
        fix: "Compute runtime is temporarily unavailable. Retry after a brief backoff.",
      };
    case COMPUTE_ERROR_CODES.InvalidEnvelope:
    case COMPUTE_ERROR_CODES.ProcessFailed:
    case COMPUTE_ERROR_CODES.StagingError:
      return {
        httpStatus: 503,
        code: "SERVICE_UNAVAILABLE",
        syncErrorCode: err.retryable ? "SERVICE_UNAVAILABLE" : "VALIDATION_ERROR",
        retryable: err.retryable,
        fix: err.retryable
          ? "Isolated compute worker failed before commit. Retry after a brief backoff."
          : "Isolated compute worker rejected this payload before commit. Reduce or fix input content before retrying.",
      };
  }
}
/** Isolated short-lived compute subprocess runner (`job-pdf`, `job-parse`, `job-export`). */
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const DEFAULT_PDF_EXEC_TIMEOUT_MS = 15_000;
const DEFAULT_EXPORT_EXEC_TIMEOUT_MS = 30_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
const LAST_PEAKS_WINDOW = 5;
const MAX_FALLBACK_REASON_KEYS = 32;
const MAX_FALLBACK_REASON_LENGTH = 120;
const FALLBACK_OVERFLOW_KEY = "other";
export const FORBIDDEN_FALLBACK_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  ...Object.getOwnPropertyNames(Object.prototype),
]);
const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
export interface ComputeJobRunnerOptions {
  readonly dataDir: string; readonly logger?: ServerLogger | undefined;
  readonly maxConcurrentComputeTotal?: number | undefined;
  readonly reservedInteractiveComputeSlots?: number | undefined;
  readonly maxQueueLength?: number | undefined; readonly queueTimeoutMs?: number | undefined;
  readonly execTimeoutMs?: number | undefined; readonly pdfExecTimeoutMs?: number | undefined;
  readonly exportExecTimeoutMs?: number | undefined; readonly killGraceMs?: number | undefined;
  readonly oomRssThresholdMb?: number | undefined; readonly mode?: ComputeExecutionMode | undefined;
  readonly scriptDir?: string | undefined; readonly computeBinaryPath?: string | undefined;
  readonly childEnvOverrides?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cleanupStagingOnInit?: boolean | undefined;
}
export interface ComputeStagingDiagnostics {
  readonly dir: string; readonly lastCleanupAt: string | null; readonly lastCleanupMs: number | null;
  readonly lastCleanupRemoved: number;
}
export interface ComputeTaskKindStats {
  readonly started: number;
  readonly succeeded: number;
  readonly failed: number;
}
export interface ComputeJobOutcomes {
  readonly cancelled: number;
  readonly queueTimeouts: number;
  readonly execTimeouts: number;
  readonly oomKills: number;
  readonly resourceLimits: number;
  readonly processFailures: number;
  readonly fallbacks: number;
}
export interface ComputeRunnerDiagnostics {
  readonly active: number; readonly activeByPriority: Readonly<Record<ComputeJobPriority, number>>;
  readonly queueDepth: number; readonly queueDepthByPriority: Readonly<Record<ComputeJobPriority, number>>;
  readonly maxConcurrentComputeTotal: number; readonly reservedInteractiveComputeSlots: number;
  readonly maxConcurrentBackgroundCompute: number;
  readonly queueWaitMs: ComputeQueueWaitStats;
  readonly busyRejections: number;
  readonly tasksByKind: Readonly<Record<ComputeJobKind, ComputeTaskKindStats>>;
  readonly outcomes: ComputeJobOutcomes;
  readonly lastFallbackReason: string | null;
  readonly fallbackReasons: Readonly<Record<string, number>>;
  readonly kills: number;
  readonly last5PeaksMb: readonly number[]; readonly staging: ComputeStagingDiagnostics;
}
interface MutableTaskKindStats { started: number; succeeded: number; failed: number; }
interface MutableComputeOutcomes {
  cancelled: number; queueTimeouts: number; execTimeouts: number; oomKills: number;
  resourceLimits: number; processFailures: number; fallbacks: number;
}
export interface ChunkAndEmbedStreamResult {
  readonly drafts: readonly ChunkJsonlDraftRecord[]; readonly localVectors: readonly Float32Array[] | null;
  readonly ranAsync: boolean;
}
export interface DocxExportSubprocessResult {
  readonly bytes: Uint8Array; readonly mediaCount: number; readonly hyperlinkCount: number;
}
interface ActiveProcess {
  readonly jobId: string; readonly proc: Bun.Subprocess<"ignore", number, number>;
  readonly killGraceMs: number; killedByRunner: boolean; killPromise: Promise<void> | null;
}
interface ExecutedJobOutput {
  readonly envelope: ComputeJobEnvelopeOk; readonly jobDir: string; readonly outputPath: string | null;
  readonly stdout: string; readonly stderr: string; readonly exitCode: number; readonly signalCode: string | null;
}
function parseJsonArtifact<T>(
  jobId: string, label: string, outputPath: string, guard: (value: unknown) => T | null,
): T {
  let rawText: string;
  try {
    rawText = readFileNoFollowUtf8(outputPath);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `${label} job ${jobId} output is missing or unreadable: ${detail}`, { retryable: true });
  }
  let rawJson: unknown;
  try {
    rawJson = parseJsonUnknown(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `${label} job ${jobId} emitted invalid JSON output: ${detail}`, { retryable: true });
  }
  const parsed = guard(rawJson);
  if (parsed === null) {
    throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `${label} job ${jobId} produced an invalid result payload`, { retryable: true });
  }
  return parsed;
}
export class ComputeJobRunner {
  private readonly stagingDir: string;
  private readonly logger: ServerLogger | undefined;
  private readonly priorityQueue: ComputePriorityQueue;
  private readonly execTimeoutMs: number;
  private readonly pdfExecTimeoutMs: number;
  private readonly exportExecTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly oomRssThresholdMb: number | undefined;
  private readonly mode: ComputeExecutionMode;
  private readonly scriptDir: string | undefined;
  private readonly computeBinaryPath: string | undefined;
  private readonly childEnvOverrides: Readonly<Record<string, string | undefined>> | undefined;
  private readonly active = new Map<string, ActiveProcess>();
  private readonly lastPeaksMb: number[] = [];
  private readonly tasksByKind: Record<ComputeJobKind, MutableTaskKindStats> = {
    pdf: { started: 0, succeeded: 0, failed: 0 },
    parse: { started: 0, succeeded: 0, failed: 0 },
    export: { started: 0, succeeded: 0, failed: 0 },
  };
  private readonly outcomes: MutableComputeOutcomes = {
    cancelled: 0, queueTimeouts: 0, execTimeouts: 0, oomKills: 0,
    resourceLimits: 0, processFailures: 0, fallbacks: 0,
  };
  private readonly fallbackReasonCounts = new Map<string, number>();
  private lastFallbackReason: string | null = null;
  private kills = 0;
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private lastCleanupAt: string | null = null;
  private lastCleanupMs: number | null = null;
  private lastCleanupRemoved = 0;
  constructor(options: ComputeJobRunnerOptions) {
    this.logger = options.logger;
    this.priorityQueue = new ComputePriorityQueue({
      ...(options.maxConcurrentComputeTotal !== undefined ? { maxConcurrentComputeTotal: options.maxConcurrentComputeTotal } : {}),
      ...(options.reservedInteractiveComputeSlots !== undefined ? { reservedInteractiveComputeSlots: options.reservedInteractiveComputeSlots } : {}),
      ...(options.maxQueueLength !== undefined ? { maxQueueLength: options.maxQueueLength } : {}),
      ...(options.queueTimeoutMs !== undefined ? { queueTimeoutMs: options.queueTimeoutMs } : {}),
    });
    this.execTimeoutMs = Math.max(1, options.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS);
    this.pdfExecTimeoutMs = Math.max(1, options.pdfExecTimeoutMs ?? DEFAULT_PDF_EXEC_TIMEOUT_MS);
    this.exportExecTimeoutMs = Math.max(1, options.exportExecTimeoutMs ?? DEFAULT_EXPORT_EXEC_TIMEOUT_MS);
    this.killGraceMs = Math.max(0, options.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
    this.oomRssThresholdMb = options.oomRssThresholdMb;
    this.mode = options.mode ?? "auto";
    this.scriptDir = options.scriptDir;
    this.computeBinaryPath = options.computeBinaryPath !== undefined ? resolve(options.computeBinaryPath) : undefined;
    this.childEnvOverrides = options.childEnvOverrides;
    this.stagingDir = ensureComputeStagingDir(join(resolve(options.dataDir), "compute-staging"));
    if (options.cleanupStagingOnInit !== false) this.cleanupStaleStaging();
  }
  getStagingDir(): string {
    return this.stagingDir;
  }
  getDiagnostics(): ComputeRunnerDiagnostics {
    const queue = this.priorityQueue.getDiagnostics();
    const fallbackReasons: Record<string, number> = {};
    for (const [key, count] of this.fallbackReasonCounts) {
      if (!FORBIDDEN_FALLBACK_KEYS.has(key)) fallbackReasons[key] = count;
    }
    return {
      active: queue.activeTotal, activeByPriority: queue.activeByPriority, queueDepth: queue.queueDepth,
      queueDepthByPriority: queue.queueDepthByPriority, maxConcurrentComputeTotal: queue.maxConcurrentComputeTotal,
      reservedInteractiveComputeSlots: queue.reservedInteractiveComputeSlots, maxConcurrentBackgroundCompute: queue.maxConcurrentBackgroundCompute,
      queueWaitMs: queue.queueWaitMs,
      busyRejections: queue.busyRejections,
      tasksByKind: {
        pdf: { ...this.tasksByKind.pdf },
        parse: { ...this.tasksByKind.parse },
        export: { ...this.tasksByKind.export },
      },
      outcomes: { ...this.outcomes },
      lastFallbackReason: this.lastFallbackReason,
      fallbackReasons,
      kills: this.kills, last5PeaksMb: [...this.lastPeaksMb],
      staging: { dir: this.stagingDir, lastCleanupAt: this.lastCleanupAt, lastCleanupMs: this.lastCleanupMs, lastCleanupRemoved: this.lastCleanupRemoved },
    };
  }
  /** Records a bounded explicit fallback event (e.g. BPE->estimate or in-process degradation). */
  recordFallback(reason: string): void {
    if (this.recordFallbackReason(reason) !== null) this.outcomes.fallbacks += 1;
  }
  private recordFallbackReason(reason: string): string | null {
    const trimmed = reason.trim();
    if (trimmed.length === 0) return null;
    const truncated = trimmed.slice(0, MAX_FALLBACK_REASON_LENGTH);
    const safeKey = FORBIDDEN_FALLBACK_KEYS.has(truncated) ? "sanitized_reason" : truncated;
    const namedCount =
      this.fallbackReasonCounts.size - (this.fallbackReasonCounts.has(FALLBACK_OVERFLOW_KEY) ? 1 : 0);
    const key =
      safeKey !== FALLBACK_OVERFLOW_KEY &&
      !this.fallbackReasonCounts.has(safeKey) &&
      namedCount >= MAX_FALLBACK_REASON_KEYS - 1
        ? FALLBACK_OVERFLOW_KEY
        : safeKey;
    this.fallbackReasonCounts.set(key, (this.fallbackReasonCounts.get(key) ?? 0) + 1);
    this.lastFallbackReason = key;
    return key;
  }
  private recordErrorOutcome(err: unknown): void {
    if (err instanceof ComputeJobError) {
      switch (err.code) {
        case COMPUTE_ERROR_CODES.Aborted: this.outcomes.cancelled += 1; return;
        case COMPUTE_ERROR_CODES.QueueTimeout: this.outcomes.queueTimeouts += 1; return;
        case COMPUTE_ERROR_CODES.ExecTimeout: this.outcomes.execTimeouts += 1; return;
        case COMPUTE_ERROR_CODES.Oom: this.outcomes.oomKills += 1; return;
        case COMPUTE_ERROR_CODES.ResourceLimit:
          this.outcomes.resourceLimits += 1;
          this.recordFallbackReason("resource_limit");
          return;
        case COMPUTE_ERROR_CODES.Busy: return; // Already tracked in queue.busyRejections.
        case COMPUTE_ERROR_CODES.ProcessFailed:
        case COMPUTE_ERROR_CODES.InvalidEnvelope:
        case COMPUTE_ERROR_CODES.StagingError:
        case COMPUTE_ERROR_CODES.Unavailable:
        case COMPUTE_ERROR_CODES.InvalidRequest:
          this.outcomes.processFailures += 1;
          return;
      }
    }
    this.outcomes.processFailures += 1;
  }
  assertSafeStagingPath(targetPath: string): string { return assertPathInsideStaging(this.stagingDir, targetPath); }
  cleanupStaleStaging(): number {
    const result = cleanupComputeStagingEntries(this.stagingDir, this.logger);
    this.lastCleanupAt = result.at; this.lastCleanupMs = result.durationMs; this.lastCleanupRemoved = result.removed;
    return result.removed;
  }
  private recordPeakRss(peakRssBytes: number): void {
    this.lastPeaksMb.push(Number((peakRssBytes / (1024 * 1024)).toFixed(2)));
    while (this.lastPeaksMb.length > LAST_PEAKS_WINDOW) this.lastPeaksMb.shift();
  }
  private terminateActiveProcess(entry: ActiveProcess): Promise<void> {
    if (entry.killPromise !== null) return entry.killPromise;
    entry.killedByRunner = true;
    this.kills += 1;
    entry.killPromise = (async () => {
      safeKillProcess(entry.proc, "SIGTERM");
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const exitedInTime = await Promise.race([
          entry.proc.exited.then(() => true),
          new Promise<boolean>((resolveGrace) => {
            graceTimer = setTimeout(() => resolveGrace(false), entry.killGraceMs);
            (graceTimer as { readonly unref?: () => void }).unref?.();
          }),
        ]);
        if (!exitedInTime) { safeKillProcess(entry.proc, "SIGKILL"); await entry.proc.exited; }
      } finally { clearTimeout(graceTimer); }
    })();
    return entry.killPromise;
  }
  beginShutdown(): Promise<void> {
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    this.shuttingDown = true;
    this.priorityQueue.beginShutdown();
    const entries = [...this.active.values()];
    this.shutdownPromise = (async () => {
      try { await Promise.allSettled(entries.map((entry) => this.terminateActiveProcess(entry))); }
      finally { this.cleanupStaleStaging(); }
    })();
    return this.shutdownPromise;
  }
  dispose(): void { void this.beginShutdown(); }
  private spawnInJobDir(
    kind: ComputeJobKind, jobDir: string, request: ComputeJobRequest, envelopePath: string, stdoutPath: string, stderrPath: string,
  ): Bun.Subprocess<"ignore", number, number> {
    const reqPath = join(jobDir, "request.json");
    writeFileMode0600(reqPath, JSON.stringify(request));
    const invocation = resolveComputeInvocation(kind, reqPath, { mode: this.mode, scriptDir: this.scriptDir, computeBinaryPath: this.computeBinaryPath });
    const useFd3 = process.platform !== "win32";
    const childEnv = buildCleanChildEnv(process.env, this.childEnvOverrides, { envelopePath, useFd3 });
    const stdoutFd = openWriteMode0600(stdoutPath);
    const stderrFd = openWriteMode0600(stderrPath);
    if (useFd3) {
      const envelopeFd = openWriteMode0600(envelopePath);
      try { return Bun.spawn([...invocation.command], { cwd: jobDir, env: childEnv, stdio: ["ignore", stdoutFd, stderrFd, envelopeFd] }); }
      finally { closeSync(stdoutFd); closeSync(stderrFd); closeSync(envelopeFd); }
    }
    try { return Bun.spawn([...invocation.command], { cwd: jobDir, env: childEnv, stdio: ["ignore", stdoutFd, stderrFd] }); }
    finally { closeSync(stdoutFd); closeSync(stderrFd); }
  }
  private async runSubprocess(options: {
    readonly jobId: string; readonly kind: ComputeJobKind; readonly priority: ComputeJobPriority;
    readonly request: ComputeJobRequest; readonly execTimeoutMs: number;
    readonly signal?: AbortSignal | undefined; readonly setup: (jobDir: string) => void;
    readonly outputPath: string | null; readonly consumeOutput: (result: ExecutedJobOutput) => void;
  }): Promise<ComputeJobEnvelope> {
    if (!SAFE_JOB_ID_RE.test(options.jobId)) throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidRequest, `Unsafe compute jobId: "${options.jobId}"`);
    const kindStats = this.tasksByKind[options.kind];
    kindStats.started += 1;
    try {
      const jobDir = this.assertSafeStagingPath(join(this.stagingDir, options.jobId));
      await this.priorityQueue.acquire(options.jobId, options.priority, options.signal);
      let envelope: ComputeJobEnvelope;
      try {
        if (this.shuttingDown) throw new ComputeJobError(COMPUTE_ERROR_CODES.Aborted, "ComputeJobRunner is shutting down", { retryable: true });
        if (options.signal?.aborted === true) throw new ComputeJobError(COMPUTE_ERROR_CODES.Aborted, `Compute job ${options.jobId} aborted before spawn`, { retryable: true });
        mkdirSync(jobDir, { recursive: true, mode: 0o700 });
        chmodSync(jobDir, 0o700);
        options.setup(jobDir);
        const envelopePath = join(jobDir, `${options.jobId}.envelope.json`);
        const stdoutPath = join(jobDir, "stdout.log"); const stderrPath = join(jobDir, "stderr.log");
        const proc = this.spawnInJobDir(options.kind, jobDir, options.request, envelopePath, stdoutPath, stderrPath);
        const activeEntry: ActiveProcess = { jobId: options.jobId, proc, killGraceMs: this.killGraceMs, killedByRunner: false, killPromise: null };
        this.active.set(options.jobId, activeEntry);
        let abortedByCaller = false;
        let timedOutExec = false;
        const execTimer = setTimeout(() => { timedOutExec = true; void this.terminateActiveProcess(activeEntry); }, options.execTimeoutMs);
        (execTimer as { readonly unref?: () => void }).unref?.();
        const onAbort = (): void => { abortedByCaller = true; void this.terminateActiveProcess(activeEntry); };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        let exitCode: number;
        try { exitCode = await proc.exited; }
        finally {
          clearTimeout(execTimer);
          options.signal?.removeEventListener("abort", onAbort);
          await activeEntry.killPromise;
          this.active.delete(options.jobId);
        }
        const signalCode = formatSignalCode(proc.signalCode);
        const stdout = readOptionalFileUtf8Bounded(stdoutPath, 8 * 1024);
        const stderr = readOptionalFileUtf8Bounded(stderrPath, 8 * 1024);
        if (abortedByCaller || (activeEntry.killedByRunner && !timedOutExec)) {
          const reason = abortedByCaller ? "was aborted" : "was terminated during shutdown";
          throw new ComputeJobError(COMPUTE_ERROR_CODES.Aborted, `Compute job ${options.jobId} ${reason}`, { retryable: true, signalCode, exitCode });
        }
        if (timedOutExec) throw new ComputeJobError(COMPUTE_ERROR_CODES.ExecTimeout, `Compute job ${options.jobId} exceeded execution timeout of ${options.execTimeoutMs}ms`, { retryable: true, signalCode, exitCode });
        const readEnvelope = readEnvelopeFromFile(envelopePath);
        const peakRssBytes = readEnvelope?.peakRssBytes ?? 0;
        if (peakRssBytes > 0) this.recordPeakRss(peakRssBytes);
        if (isOomTermination({ exitCode, signalCode, peakRssBytes, oomRssThresholdMb: this.oomRssThresholdMb, killedByRunner: activeEntry.killedByRunner })) {
          throw new ComputeJobError(COMPUTE_ERROR_CODES.Oom, `Compute job ${options.jobId} terminated by OOM (exit=${exitCode}, signal=${signalCode ?? "none"})`, { retryable: false, peakRssBytes, signalCode, exitCode });
        }
        if (readEnvelope === null) throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `Compute job ${options.jobId} exited (${exitCode}) without a valid envelope: ${stderr.trim() || "no stderr"}`, { retryable: true, signalCode, exitCode });
        if (!readEnvelope.ok) {
          if (readEnvelope.errorCode === COMPUTE_ERROR_CODES.ResourceLimit) {
            throw new ComputeJobError(COMPUTE_ERROR_CODES.ResourceLimit, readEnvelope.errorMessage, { retryable: true, peakRssBytes: readEnvelope.peakRssBytes, signalCode, exitCode });
          }
          if (options.kind === "pdf" && BLOB_EXTRACTION_ERROR_CODES.is(readEnvelope.errorCode)) throw new BlobProcessorError(readEnvelope.errorCode);
          throw new ComputeJobError(COMPUTE_ERROR_CODES.ProcessFailed, readEnvelope.errorMessage, { retryable: readEnvelope.retryable, peakRssBytes: readEnvelope.peakRssBytes, signalCode, exitCode });
        }
        options.consumeOutput({ envelope: readEnvelope, jobDir, outputPath: options.outputPath, stdout, stderr, exitCode, signalCode });
        envelope = readEnvelope;
      } finally {
        try { removeStagingJobDirSafe(this.stagingDir, jobDir); }
        finally { this.priorityQueue.release(options.priority); }
      }
      kindStats.succeeded += 1;
      return envelope;
    } catch (err) {
      kindStats.failed += 1;
      this.recordErrorOutcome(err);
      throw err;
    }
  }
  async extractPdf(
    bytes: Uint8Array,
    options?: { readonly mimeType?: string | undefined; readonly priority?: ComputeJobPriority | undefined; readonly signal?: AbortSignal | undefined; readonly execTimeoutMs?: number | undefined },
  ): Promise<PdfExtractionWireResult> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_PDF_BYTES) throw new BlobProcessorError(BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionLimitExceeded);
    const jobId = `pdf-${randomUUID()}`;
    const inputPath = join(this.stagingDir, jobId, "input.pdf"); const outputPath = join(this.stagingDir, jobId, "output.json");
    let result: PdfExtractionWireResult | null = null;
    await this.runSubprocess({
      jobId, kind: "pdf", priority: options?.priority ?? "background",
      request: {
        v: COMPUTE_PROTOCOL_VERSION, kind: "pdf", op: "extract", jobId, inputPath, outputPath,
        ...(options?.mimeType !== undefined ? { mimeType: options.mimeType } : {}),
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.pdfExecTimeoutMs, signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, bytes), outputPath,
      consumeOutput: () => { result = parseJsonArtifact(jobId, "PDF", outputPath, guardPdfExtractionWireResult); },
    });
    if (result === null) throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `PDF job ${jobId} did not produce a result`);
    return result;
  }
  async parseDocument(
    markdown: string,
    options?: { readonly priority?: ComputeJobPriority | undefined; readonly signal?: AbortSignal | undefined; readonly execTimeoutMs?: number | undefined },
  ): Promise<ParsedMarkdownDocument> {
    if (classifyTextComputeRoute(markdown) === "main") return parseDocumentOnce(markdown);
    const jobId = `parse-${randomUUID()}`;
    const inputPath = join(this.stagingDir, jobId, "input.md"); const outputPath = join(this.stagingDir, jobId, "output.json");
    let result: ParsedMarkdownDocument | null = null;
    await this.runSubprocess({
      jobId, kind: "parse", priority: options?.priority ?? "interactive",
      request: { v: COMPUTE_PROTOCOL_VERSION, kind: "parse", op: "parse", jobId, inputPath, outputPath },
      execTimeoutMs: options?.execTimeoutMs ?? this.execTimeoutMs, signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, markdown), outputPath,
      consumeOutput: () => { result = parseJsonArtifact(jobId, "Parse", outputPath, guardParsedMarkdownDocument); },
    });
    if (result === null) throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `Parse job ${jobId} did not produce a result`);
    return result;
  }
  async tokenizeForFts(
    text: string,
    options?: {
      readonly preserveOversizedTokens?: boolean | undefined; readonly includeShortCjkRuns?: boolean | undefined;
      readonly priority?: ComputeJobPriority | undefined; readonly signal?: AbortSignal | undefined; readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<string> {
    if (classifyFtsComputeRoute(text) === "main") return tokenizeForFtsIndex(text, options);
    const jobId = `fts-${randomUUID()}`;
    const inputPath = join(this.stagingDir, jobId, "input.txt"); const outputPath = join(this.stagingDir, jobId, "output.txt");
    let tokenized = "";
    await this.runSubprocess({
      jobId, kind: "parse", priority: options?.priority ?? "background",
      request: {
        v: COMPUTE_PROTOCOL_VERSION, kind: "parse", op: "tokenize_fts", jobId, inputPath, outputPath,
        ...(options?.preserveOversizedTokens !== undefined ? { preserveOversizedTokens: options.preserveOversizedTokens } : {}),
        ...(options?.includeShortCjkRuns !== undefined ? { includeShortCjkRuns: options.includeShortCjkRuns } : {}),
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.execTimeoutMs, signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, text), outputPath,
      consumeOutput: () => {
        try { tokenized = readFileNoFollowUtf8(outputPath); }
        catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `FTS tokenize job ${jobId} output is missing or unreadable: ${detail}`, { retryable: true });
        }
      },
    });
    return tokenized;
  }
  async chunkAndEmbedEntity(
    input: ChunkEntityInput,
    options: {
      readonly chunkingOptions?: ChunkingOptions | undefined; readonly embedLocal: boolean; readonly dimensions: number;
      readonly priority?: ComputeJobPriority | undefined; readonly signal?: AbortSignal | undefined; readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<ChunkAndEmbedStreamResult> {
    const chunkingOptions: ChunkingOptions = { ...options.chunkingOptions, tokenCounter: "estimate" };
    const totalBytes = measureChunkInputUtf8Bytes(input);
    const forceSubprocess = totalBytes >= COMPUTE_ANY_TEXT_MIN_BYTES ||
      (totalBytes >= COMPUTE_STRUCTURED_PARSE_MIN_BYTES && !isPlainProseWithoutMarkdownSyntax(input.contentMarkdown));
    if (!forceSubprocess) {
      const drafts = chunkEntityContent(input, chunkingOptions).map((draft) => ({
        entityType: draft.entityType, entityId: draft.entityId, scopeRootType: draft.scopeRootType, scopeRootId: draft.scopeRootId,
        trustTier: draft.trustTier, chunkIndex: draft.chunkIndex, headingPath: draft.headingPath, nodeId: draft.nodeId,
        tokenCount: draft.tokenCount, snippet: draft.snippet, contentText: draft.contentText, contentHash: draft.contentHash,
      }));
      return { drafts, localVectors: null, ranAsync: false };
    }
    const jobId = `chunk-${randomUUID()}`;
    const inputPath = join(this.stagingDir, jobId, "input.json"); const outputPath = join(this.stagingDir, jobId, "chunks.jsonl");
    const drafts: ChunkJsonlDraftRecord[] = []; const localVectors: Float32Array[] = [];
    await this.runSubprocess({
      jobId, kind: "parse", priority: options.priority ?? "background",
      request: {
        v: COMPUTE_PROTOCOL_VERSION, kind: "parse", op: "chunk_and_embed", jobId, inputPath, outputPath,
        embedLocal: options.embedLocal, dimensions: options.dimensions,
        ...(chunkingOptions.minTokens !== undefined ? { minTokens: chunkingOptions.minTokens } : {}),
        ...(chunkingOptions.maxTokens !== undefined ? { maxTokens: chunkingOptions.maxTokens } : {}),
        ...(chunkingOptions.overlapRatio !== undefined ? { overlapRatio: chunkingOptions.overlapRatio } : {}),
      },
      execTimeoutMs: options.execTimeoutMs ?? this.execTimeoutMs, signal: options.signal,
      setup: () => writeFileMode0600(inputPath, JSON.stringify(input)), outputPath,
      consumeOutput: () => {
        parseJsonlFileStream(outputPath, (record) => {
          drafts.push(record);
          if (options.embedLocal && record.localVectorF32Base64 !== undefined) {
            localVectors.push(decodeFloat32Base64(record.localVectorF32Base64, options.dimensions));
          }
        });
      },
    });
    return { drafts, localVectors: options.embedLocal ? localVectors : null, ranAsync: true };
  }
  async probeExportHealth(options?: {
    readonly priority?: ComputeJobPriority | undefined; readonly signal?: AbortSignal | undefined;
    readonly execTimeoutMs?: number | undefined;
  }): Promise<ComputeJobEnvelope> {
    const jobId = `export-noop-${randomUUID()}`;
    return await this.runSubprocess({
      jobId, kind: "export", priority: options?.priority ?? "export",
      request: { v: COMPUTE_PROTOCOL_VERSION, kind: "export", op: "noop", jobId },
      execTimeoutMs: options?.execTimeoutMs ?? this.exportExecTimeoutMs, signal: options?.signal,
      setup: () => undefined, outputPath: null, consumeOutput: () => undefined,
    });
  }
  async exportDocx(
    input: DocxExportInputPayload,
    options?: { readonly priority?: ComputeJobPriority | undefined; readonly signal?: AbortSignal | undefined; readonly execTimeoutMs?: number | undefined },
  ): Promise<DocxExportSubprocessResult> {
    const jobId = `export-docx-${randomUUID()}`;
    const inputPath = join(this.stagingDir, jobId, "input.json"); const outputPath = join(this.stagingDir, jobId, "output.docx");
    let result: DocxExportSubprocessResult | null = null;
    await this.runSubprocess({
      jobId, kind: "export", priority: options?.priority ?? "export",
      request: { v: COMPUTE_PROTOCOL_VERSION, kind: "export", op: "docx", jobId, inputPath, outputPath },
      execTimeoutMs: options?.execTimeoutMs ?? this.exportExecTimeoutMs, signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, JSON.stringify(input)), outputPath,
      consumeOutput: ({ envelope }) => {
        const bytes = readFileNoFollowBytes(outputPath);
        const mediaCount = typeof envelope.summary?.mediaCount === "number" ? envelope.summary.mediaCount : 0;
        const hyperlinkCount = typeof envelope.summary?.hyperlinkCount === "number" ? envelope.summary.hyperlinkCount : 0;
        result = { bytes, mediaCount, hyperlinkCount };
      },
    });
    if (result === null) throw new ComputeJobError(COMPUTE_ERROR_CODES.InvalidEnvelope, `DOCX export job ${jobId} did not produce output bytes`);
    return result;
  }
}
