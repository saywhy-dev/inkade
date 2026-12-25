import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  chunkEntityContent,
  isPlainProseWithoutMarkdownSyntax,
  parseDocumentOnce,
  tokenizeForFtsIndex,
  type ChunkEntityInput,
  type ChunkingOptions,
  type ParsedMarkdownDocument,
} from "@inkade/core/compute-lite";
import { BLOB_EXTRACTION_ERROR_CODES } from "@inkade/core/worker-safe";
import type { ServerLogger } from "../../logger.ts";
import { MAX_PDF_BYTES } from "../blob/blob-limits.ts";
import type { PdfExtractionWireResult } from "../blob/pdf-extract.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import {
  guardGardenHighlightOutput,
  guardParsedMarkdownDocument,
  guardPdfExtractionWireResult,
  type GardenHighlightOutput,
} from "./compute-job-guards.ts";
import {
  assertPathInsideStaging,
  buildCleanChildEnv,
  BUN_JSC_STRIPPED_VARS,
  classifyFtsComputeRoute,
  classifyTextComputeRoute,
  cleanupComputeStagingEntries,
  COMPUTE_ANY_TEXT_MIN_BYTES,
  COMPUTE_DOCX_SUBPROCESS_MIN_BYTES,
  COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
  ComputeJobError,
  ensureComputeStagingDir,
  formatSignalCode,
  isOomTermination,
  measureChunkInputUtf8Bytes,
  normalizePositiveInt,
  parseJsonlFileStream,
  readOptionalFileUtf8Bounded,
  removeStagingJobDirSafe,
  resolveComputeInvocation,
  safeKillProcess,
  type ComputeExecutionMode,
  type ComputeInvocation,
  type ResolveComputeInvocationOptions,
} from "./compute-staging.ts";
import {
  COMPUTE_ERROR_CODES,
  COMPUTE_PROTOCOL_VERSION,
  decodeFloat32Base64,
  openWriteMode0600,
  parseJsonUnknown,
  readEnvelopeFromFile,
  readFileNoFollowBytes,
  readFileNoFollowUtf8,
  writeFileMode0600,
  type ChunkJsonlDraftRecord,
  type ComputeJobEnvelope,
  type ComputeJobKind,
  type ComputeJobRequest,
  type DocxExportInputPayload,
} from "./job-protocol.ts";

export {
  buildCleanChildEnv,
  BUN_JSC_STRIPPED_VARS,
  classifyFtsComputeRoute,
  classifyTextComputeRoute,
  COMPUTE_ANY_TEXT_MIN_BYTES,
  COMPUTE_DOCX_SUBPROCESS_MIN_BYTES,
  COMPUTE_STRUCTURED_PARSE_MIN_BYTES,
  ComputeJobError,
  measureChunkInputUtf8Bytes,
  resolveComputeInvocation,
  type ComputeExecutionMode,
  type ComputeInvocation,
  type ResolveComputeInvocationOptions,
};

/**
 * Isolated short-lived subprocess compute runner (`job-pdf`, `job-parse`, `job-export`).
 *
 * Strictly zero `zod`, zero `@inkade/db`, zero `hono`, and zero unsafe `as T` casts.
 */

const DEFAULT_MAX_CONCURRENT_HEAVY_JOBS = 1;
const DEFAULT_MAX_QUEUE_LENGTH = 16;
const DEFAULT_QUEUE_TIMEOUT_MS = 10_000;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const DEFAULT_PDF_EXEC_TIMEOUT_MS = 15_000;
const DEFAULT_EXPORT_EXEC_TIMEOUT_MS = 30_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
const LAST_PEAKS_WINDOW = 5;
const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export interface ComputeJobRunnerOptions {
  readonly dataDir: string;
  readonly logger?: ServerLogger | undefined;
  readonly maxConcurrentHeavyJobs?: number | undefined;
  readonly maxQueueLength?: number | undefined;
  readonly queueTimeoutMs?: number | undefined;
  readonly execTimeoutMs?: number | undefined;
  readonly pdfExecTimeoutMs?: number | undefined;
  readonly exportExecTimeoutMs?: number | undefined;
  readonly killGraceMs?: number | undefined;
  readonly oomRssThresholdMb?: number | undefined;
  readonly mode?: ComputeExecutionMode | undefined;
  readonly scriptDir?: string | undefined;
  readonly computeBinaryPath?: string | undefined;
  readonly childEnvOverrides?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cleanupStagingOnInit?: boolean | undefined;
}

export interface ComputeStagingDiagnostics {
  readonly dir: string;
  readonly lastCleanupAt: string | null;
  readonly lastCleanupMs: number | null;
  readonly lastCleanupRemoved: number;
}

export interface ComputeRunnerDiagnostics {
  readonly active: number;
  readonly queueDepth: number;
  readonly maxConcurrentHeavyJobs: number;
  readonly kills: number;
  readonly last5PeaksMb: readonly number[];
  readonly staging: ComputeStagingDiagnostics;
}

export interface ChunkAndEmbedStreamResult {
  readonly drafts: readonly ChunkJsonlDraftRecord[];
  readonly localVectors: readonly Float32Array[] | null;
  readonly ranAsync: boolean;
}

export interface DocxExportSubprocessResult {
  readonly bytes: Uint8Array;
  readonly mediaCount: number;
  readonly hyperlinkCount: number;
}

interface QueuedWaiter {
  readonly jobId: string;
  readonly kind: ComputeJobKind;
  grant: () => void;
  reject: (err: Error) => void;
  queueTimer: ReturnType<typeof setTimeout> | null;
  abortCleanup: (() => void) | null;
  settled: boolean;
}

interface ActiveProcess {
  readonly jobId: string;
  readonly proc: Bun.Subprocess<"ignore", number, number>;
  readonly killGraceMs: number;
  killedByRunner: boolean;
  killPromise: Promise<void> | null;
}

interface ExecutedJobOutput {
  readonly envelope: ComputeJobEnvelope;
  readonly jobDir: string;
  readonly outputPath: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly signalCode: string | null;
}

function parseJsonArtifact<T>(
  jobId: string,
  label: string,
  outputPath: string,
  guard: (value: unknown) => T | null,
): T {
  let rawText: string;
  try {
    rawText = readFileNoFollowUtf8(outputPath);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.InvalidEnvelope,
      `${label} job ${jobId} output is missing or unreadable: ${detail}`,
      { retryable: true },
    );
  }
  let rawJson: unknown;
  try {
    rawJson = parseJsonUnknown(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.InvalidEnvelope,
      `${label} job ${jobId} emitted invalid JSON output: ${detail}`,
      { retryable: true },
    );
  }
  const parsed = guard(rawJson);
  if (parsed === null) {
    throw new ComputeJobError(
      COMPUTE_ERROR_CODES.InvalidEnvelope,
      `${label} job ${jobId} produced an invalid result payload`,
      { retryable: true },
    );
  }
  return parsed;
}

export class ComputeJobRunner {
  private readonly stagingDir: string;
  private readonly logger: ServerLogger | undefined;
  private readonly maxConcurrentHeavyJobs: number;
  private readonly maxQueueLength: number;
  private readonly queueTimeoutMs: number;
  private readonly execTimeoutMs: number;
  private readonly pdfExecTimeoutMs: number;
  private readonly exportExecTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly oomRssThresholdMb: number | undefined;
  private readonly mode: ComputeExecutionMode;
  private readonly scriptDir: string | undefined;
  private readonly computeBinaryPath: string | undefined;
  private readonly childEnvOverrides: Readonly<Record<string, string | undefined>> | undefined;

  private readonly queue: QueuedWaiter[] = [];
  private readonly active = new Map<string, ActiveProcess>();
  private readonly lastPeaksMb: number[] = [];
  private activeCount = 0;
  private kills = 0;
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private lastCleanupAt: string | null = null;
  private lastCleanupMs: number | null = null;
  private lastCleanupRemoved = 0;

  constructor(options: ComputeJobRunnerOptions) {
    this.logger = options.logger;
    this.maxConcurrentHeavyJobs = normalizePositiveInt(
      options.maxConcurrentHeavyJobs,
      DEFAULT_MAX_CONCURRENT_HEAVY_JOBS,
    );
    this.maxQueueLength = normalizePositiveInt(options.maxQueueLength, DEFAULT_MAX_QUEUE_LENGTH);
    this.queueTimeoutMs = Math.max(1, options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS);
    this.execTimeoutMs = Math.max(1, options.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS);
    this.pdfExecTimeoutMs = Math.max(1, options.pdfExecTimeoutMs ?? DEFAULT_PDF_EXEC_TIMEOUT_MS);
    this.exportExecTimeoutMs = Math.max(
      1,
      options.exportExecTimeoutMs ?? DEFAULT_EXPORT_EXEC_TIMEOUT_MS,
    );
    this.killGraceMs = Math.max(0, options.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
    this.oomRssThresholdMb = options.oomRssThresholdMb;
    this.mode = options.mode ?? "auto";
    this.scriptDir = options.scriptDir;
    this.computeBinaryPath =
      options.computeBinaryPath !== undefined ? resolve(options.computeBinaryPath) : undefined;
    this.childEnvOverrides = options.childEnvOverrides;
    this.stagingDir = ensureComputeStagingDir(join(resolve(options.dataDir), "compute-staging"));
    if (options.cleanupStagingOnInit !== false) {
      this.cleanupStaleStaging();
    }
  }

  getStagingDir(): string {
    return this.stagingDir;
  }

  getDiagnostics(): ComputeRunnerDiagnostics {
    return {
      active: this.activeCount,
      queueDepth: this.queue.length,
      maxConcurrentHeavyJobs: this.maxConcurrentHeavyJobs,
      kills: this.kills,
      last5PeaksMb: [...this.lastPeaksMb],
      staging: {
        dir: this.stagingDir,
        lastCleanupAt: this.lastCleanupAt,
        lastCleanupMs: this.lastCleanupMs,
        lastCleanupRemoved: this.lastCleanupRemoved,
      },
    };
  }

  assertSafeStagingPath(targetPath: string): string {
    return assertPathInsideStaging(this.stagingDir, targetPath);
  }

  cleanupStaleStaging(): number {
    const result = cleanupComputeStagingEntries(this.stagingDir, this.logger);
    this.lastCleanupAt = result.at;
    this.lastCleanupMs = result.durationMs;
    this.lastCleanupRemoved = result.removed;
    return result.removed;
  }

  private recordPeakRss(peakRssBytes: number): void {
    if (!Number.isFinite(peakRssBytes) || peakRssBytes < 0) return;
    this.lastPeaksMb.push(Number((peakRssBytes / (1024 * 1024)).toFixed(2)));
    while (this.lastPeaksMb.length > LAST_PEAKS_WINDOW) this.lastPeaksMb.shift();
  }

  private async acquireSlot(
    jobId: string,
    kind: ComputeJobKind,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.shuttingDown) {
      throw new ComputeJobError(COMPUTE_ERROR_CODES.Aborted, "ComputeJobRunner is shutting down", {
        retryable: true,
      });
    }
    if (signal?.aborted === true) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.Aborted,
        `Compute job ${jobId} aborted before queue`,
        { retryable: true },
      );
    }
    if (this.activeCount < this.maxConcurrentHeavyJobs) {
      this.activeCount += 1;
      return;
    }
    if (this.queue.length >= this.maxQueueLength) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.Busy,
        `Compute queue is full (${this.queue.length}/${this.maxQueueLength})`,
        { retryable: true },
      );
    }
    await new Promise<void>((resolveSlot, rejectSlot) => {
      const waiter: QueuedWaiter = {
        jobId,
        kind,
        grant: () => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.cleanupWaiter(waiter);
          resolveSlot();
        },
        reject: (err) => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.cleanupWaiter(waiter);
          rejectSlot(err);
        },
        queueTimer: null,
        abortCleanup: null,
        settled: false,
      };
      waiter.queueTimer = setTimeout(() => {
        this.removeQueuedWaiter(waiter);
        waiter.reject(
          new ComputeJobError(
            COMPUTE_ERROR_CODES.QueueTimeout,
            `Compute job ${jobId} exceeded queue timeout of ${this.queueTimeoutMs}ms`,
            { retryable: true },
          ),
        );
      }, this.queueTimeoutMs);
      (waiter.queueTimer as { readonly unref?: () => void }).unref?.();
      if (signal !== undefined) {
        const onAbort = (): void => {
          this.removeQueuedWaiter(waiter);
          waiter.reject(
            new ComputeJobError(
              COMPUTE_ERROR_CODES.Aborted,
              `Compute job ${jobId} aborted while queued`,
              { retryable: true },
            ),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.abortCleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.queue.push(waiter);
    });
  }

  private cleanupWaiter(waiter: QueuedWaiter): void {
    if (waiter.queueTimer !== null) {
      clearTimeout(waiter.queueTimer);
      waiter.queueTimer = null;
    }
    if (waiter.abortCleanup !== null) {
      waiter.abortCleanup();
      waiter.abortCleanup = null;
    }
  }

  private removeQueuedWaiter(waiter: QueuedWaiter): void {
    const idx = this.queue.indexOf(waiter);
    if (idx !== -1) this.queue.splice(idx, 1);
  }

  private releaseSlot(): void {
    if (this.shuttingDown) {
      this.activeCount = Math.max(0, this.activeCount - 1);
      return;
    }
    const next = this.queue.shift();
    if (next !== undefined) {
      next.grant();
      return;
    }
    this.activeCount = Math.max(0, this.activeCount - 1);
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
        if (!exitedInTime) {
          safeKillProcess(entry.proc, "SIGKILL");
          await entry.proc.exited;
        }
      } finally {
        if (graceTimer !== undefined) clearTimeout(graceTimer);
      }
    })();
    return entry.killPromise;
  }

  beginShutdown(): Promise<void> {
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    this.shuttingDown = true;
    const shutdownErr = new ComputeJobError(
      COMPUTE_ERROR_CODES.Aborted,
      "ComputeJobRunner is shutting down",
      { retryable: true },
    );
    while (this.queue.length > 0) this.queue.shift()?.reject(shutdownErr);
    const entries = [...this.active.values()];
    this.shutdownPromise = (async () => {
      try {
        await Promise.allSettled(entries.map((entry) => this.terminateActiveProcess(entry)));
      } finally {
        this.cleanupStaleStaging();
      }
    })();
    return this.shutdownPromise;
  }

  dispose(): void {
    void this.beginShutdown();
  }

  private spawnInJobDir(
    kind: ComputeJobKind,
    jobDir: string,
    request: ComputeJobRequest,
    envelopePath: string,
    stdoutPath: string,
    stderrPath: string,
  ): Bun.Subprocess<"ignore", number, number> {
    const reqPath = join(jobDir, "request.json");
    writeFileMode0600(reqPath, JSON.stringify(request));
    const invocation = resolveComputeInvocation(kind, reqPath, {
      mode: this.mode,
      scriptDir: this.scriptDir,
      computeBinaryPath: this.computeBinaryPath,
    });
    const useFd3 = process.platform !== "win32";
    const childEnv = buildCleanChildEnv(process.env, this.childEnvOverrides, {
      envelopePath,
      useFd3,
    });
    const stdoutFd = openWriteMode0600(stdoutPath);
    const stderrFd = openWriteMode0600(stderrPath);
    const envelopeFd = useFd3 ? openWriteMode0600(envelopePath) : null;
    try {
      return Bun.spawn([...invocation.command], {
        cwd: jobDir,
        env: childEnv,
        stdio:
          envelopeFd !== null
            ? ["ignore", stdoutFd, stderrFd, envelopeFd]
            : ["ignore", stdoutFd, stderrFd],
      });
    } finally {
      closeSync(stdoutFd);
      closeSync(stderrFd);
      if (envelopeFd !== null) closeSync(envelopeFd);
    }
  }

  private async runSubprocess(options: {
    readonly jobId: string;
    readonly kind: ComputeJobKind;
    readonly request: ComputeJobRequest;
    readonly execTimeoutMs: number;
    readonly signal?: AbortSignal | undefined;
    readonly setup: (jobDir: string) => void;
    readonly outputPath: string | null;
    readonly consumeOutput: (result: ExecutedJobOutput) => void;
  }): Promise<ComputeJobEnvelope> {
    if (!SAFE_JOB_ID_RE.test(options.jobId)) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.InvalidRequest,
        `Unsafe compute jobId: "${options.jobId}"`,
      );
    }
    const jobDir = this.assertSafeStagingPath(join(this.stagingDir, options.jobId));
    await this.acquireSlot(options.jobId, options.kind, options.signal);
    try {
      if (this.shuttingDown) {
        throw new ComputeJobError(COMPUTE_ERROR_CODES.Aborted, "ComputeJobRunner is shutting down", {
          retryable: true,
        });
      }
      if (options.signal?.aborted === true) {
        throw new ComputeJobError(
          COMPUTE_ERROR_CODES.Aborted,
          `Compute job ${options.jobId} aborted before spawn`,
          { retryable: true },
        );
      }
      mkdirSync(jobDir, { recursive: true, mode: 0o700 });
      chmodSync(jobDir, 0o700);
      options.setup(jobDir);

      const envelopePath = join(jobDir, `${options.jobId}.envelope.json`);
      const stdoutPath = join(jobDir, "stdout.log");
      const stderrPath = join(jobDir, "stderr.log");
      const proc = this.spawnInJobDir(
        options.kind,
        jobDir,
        options.request,
        envelopePath,
        stdoutPath,
        stderrPath,
      );

      const activeEntry: ActiveProcess = {
        jobId: options.jobId,
        proc,
        killGraceMs: this.killGraceMs,
        killedByRunner: false,
        killPromise: null,
      };
      this.active.set(options.jobId, activeEntry);

      let abortedByCaller = false;
      let timedOutExec = false;
      const execTimer = setTimeout(() => {
        timedOutExec = true;
        void this.terminateActiveProcess(activeEntry);
      }, options.execTimeoutMs);
      (execTimer as { readonly unref?: () => void }).unref?.();
      const onAbort = (): void => {
        abortedByCaller = true;
        void this.terminateActiveProcess(activeEntry);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      let exitCode: number;
      try {
        exitCode = await proc.exited;
      } finally {
        clearTimeout(execTimer);
        options.signal?.removeEventListener("abort", onAbort);
        if (activeEntry.killPromise !== null) await activeEntry.killPromise;
        this.active.delete(options.jobId);
      }

      const signalCode = formatSignalCode(proc.signalCode);
      const stdout = readOptionalFileUtf8Bounded(stdoutPath, 8 * 1024);
      const stderr = readOptionalFileUtf8Bounded(stderrPath, 8 * 1024);
      if (abortedByCaller || (activeEntry.killedByRunner && !timedOutExec)) {
        const reason = abortedByCaller ? "was aborted" : "was terminated during shutdown";
        throw new ComputeJobError(
          COMPUTE_ERROR_CODES.Aborted,
          `Compute job ${options.jobId} ${reason}`,
          { retryable: true, signalCode, exitCode },
        );
      }
      if (timedOutExec) {
        throw new ComputeJobError(
          COMPUTE_ERROR_CODES.ExecTimeout,
          `Compute job ${options.jobId} exceeded execution timeout of ${options.execTimeoutMs}ms`,
          { retryable: true, signalCode, exitCode },
        );
      }

      const envelope = readEnvelopeFromFile(envelopePath);
      const peakRssBytes = envelope?.peakRssBytes ?? 0;
      if (peakRssBytes > 0) this.recordPeakRss(peakRssBytes);
      if (
        isOomTermination({
          exitCode,
          signalCode,
          peakRssBytes,
          oomRssThresholdMb: this.oomRssThresholdMb,
          killedByRunner: activeEntry.killedByRunner,
        })
      ) {
        throw new ComputeJobError(
          COMPUTE_ERROR_CODES.Oom,
          `Compute job ${options.jobId} terminated by OOM (exit=${exitCode}, signal=${signalCode ?? "none"})`,
          { retryable: false, peakRssBytes, signalCode, exitCode },
        );
      }
      if (envelope === null) {
        throw new ComputeJobError(
          COMPUTE_ERROR_CODES.InvalidEnvelope,
          `Compute job ${options.jobId} exited (${exitCode}) without a valid envelope: ${stderr.trim() || "no stderr"}`,
          { retryable: true, signalCode, exitCode },
        );
      }
      if (!envelope.ok) {
        if (options.kind === "pdf" && BLOB_EXTRACTION_ERROR_CODES.is(envelope.errorCode)) {
          throw new BlobProcessorError(envelope.errorCode);
        }
        throw new ComputeJobError(COMPUTE_ERROR_CODES.ProcessFailed, envelope.errorMessage, {
          retryable: envelope.retryable,
          peakRssBytes: envelope.peakRssBytes,
          signalCode,
          exitCode,
        });
      }
      options.consumeOutput({
        envelope,
        jobDir,
        outputPath: options.outputPath,
        stdout,
        stderr,
        exitCode,
        signalCode,
      });
      return envelope;
    } finally {
      removeStagingJobDirSafe(this.stagingDir, jobDir);
      this.releaseSlot();
    }
  }

  async extractPdf(
    bytes: Uint8Array,
    options?: {
      readonly mimeType?: string | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<PdfExtractionWireResult> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_PDF_BYTES) {
      throw new BlobProcessorError(BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionLimitExceeded);
    }
    const jobId = `pdf-${randomUUID()}`;
    const jobDir = join(this.stagingDir, jobId);
    const inputPath = join(jobDir, "input.pdf");
    const outputPath = join(jobDir, "output.json");
    let result: PdfExtractionWireResult | null = null;
    await this.runSubprocess({
      jobId,
      kind: "pdf",
      request: {
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "pdf",
        op: "extract",
        jobId,
        inputPath,
        outputPath,
        ...(options?.mimeType !== undefined ? { mimeType: options.mimeType } : {}),
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.pdfExecTimeoutMs,
      signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, bytes),
      outputPath,
      consumeOutput: () => {
        result = parseJsonArtifact(jobId, "PDF", outputPath, guardPdfExtractionWireResult);
      },
    });
    if (result === null) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.InvalidEnvelope,
        `PDF job ${jobId} did not produce a result`,
      );
    }
    return result;
  }

  async parseDocument(
    markdown: string,
    options?: {
      readonly signal?: AbortSignal | undefined;
      readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<ParsedMarkdownDocument> {
    if (classifyTextComputeRoute(markdown) === "main") return parseDocumentOnce(markdown);
    const jobId = `parse-${randomUUID()}`;
    const jobDir = join(this.stagingDir, jobId);
    const inputPath = join(jobDir, "input.md");
    const outputPath = join(jobDir, "output.json");
    let result: ParsedMarkdownDocument | null = null;
    await this.runSubprocess({
      jobId,
      kind: "parse",
      request: {
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "parse",
        op: "parse",
        jobId,
        inputPath,
        outputPath,
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.execTimeoutMs,
      signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, markdown),
      outputPath,
      consumeOutput: () => {
        result = parseJsonArtifact(jobId, "Parse", outputPath, guardParsedMarkdownDocument);
      },
    });
    if (result === null) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.InvalidEnvelope,
        `Parse job ${jobId} did not produce a result`,
      );
    }
    return result;
  }

  async tokenizeForFts(
    text: string,
    options?: {
      readonly preserveOversizedTokens?: boolean | undefined;
      readonly includeShortCjkRuns?: boolean | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<string> {
    if (classifyFtsComputeRoute(text) === "main") {
      return tokenizeForFtsIndex(text, {
        ...(options?.preserveOversizedTokens !== undefined
          ? { preserveOversizedTokens: options.preserveOversizedTokens }
          : {}),
        ...(options?.includeShortCjkRuns !== undefined
          ? { includeShortCjkRuns: options.includeShortCjkRuns }
          : {}),
      });
    }
    const jobId = `fts-${randomUUID()}`;
    const jobDir = join(this.stagingDir, jobId);
    const inputPath = join(jobDir, "input.txt");
    const outputPath = join(jobDir, "output.txt");
    let tokenized = "";
    await this.runSubprocess({
      jobId,
      kind: "parse",
      request: {
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "parse",
        op: "tokenize_fts",
        jobId,
        inputPath,
        outputPath,
        ...(options?.preserveOversizedTokens !== undefined
          ? { preserveOversizedTokens: options.preserveOversizedTokens }
          : {}),
        ...(options?.includeShortCjkRuns !== undefined
          ? { includeShortCjkRuns: options.includeShortCjkRuns }
          : {}),
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.execTimeoutMs,
      signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, text),
      outputPath,
      consumeOutput: () => {
        try {
          tokenized = readFileNoFollowUtf8(outputPath);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new ComputeJobError(
            COMPUTE_ERROR_CODES.InvalidEnvelope,
            `FTS tokenize job ${jobId} output is missing or unreadable: ${detail}`,
            { retryable: true },
          );
        }
      },
    });
    return tokenized;
  }

  async chunkAndEmbedEntity(
    input: ChunkEntityInput,
    options: {
      readonly chunkingOptions?: ChunkingOptions | undefined;
      readonly embedLocal: boolean;
      readonly dimensions: number;
      readonly signal?: AbortSignal | undefined;
      readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<ChunkAndEmbedStreamResult> {
    const chunkingOptions: ChunkingOptions = {
      ...options.chunkingOptions,
      tokenCounter: "estimate",
    };
    const totalBytes = measureChunkInputUtf8Bytes(input);
    const forceSubprocess =
      totalBytes >= COMPUTE_ANY_TEXT_MIN_BYTES ||
      (totalBytes >= COMPUTE_STRUCTURED_PARSE_MIN_BYTES &&
        !isPlainProseWithoutMarkdownSyntax(input.contentMarkdown));
    if (!forceSubprocess) {
      const drafts = chunkEntityContent(input, chunkingOptions).map((draft) => ({
        entityType: draft.entityType,
        entityId: draft.entityId,
        scopeRootType: draft.scopeRootType,
        scopeRootId: draft.scopeRootId,
        trustTier: draft.trustTier,
        chunkIndex: draft.chunkIndex,
        headingPath: draft.headingPath,
        nodeId: draft.nodeId,
        tokenCount: draft.tokenCount,
        snippet: draft.snippet,
        contentText: draft.contentText,
        contentHash: draft.contentHash,
      }));
      return { drafts, localVectors: null, ranAsync: false };
    }

    const jobId = `chunk-${randomUUID()}`;
    const jobDir = join(this.stagingDir, jobId);
    const inputPath = join(jobDir, "input.json");
    const outputPath = join(jobDir, "chunks.jsonl");
    const drafts: ChunkJsonlDraftRecord[] = [];
    const localVectors: Float32Array[] = [];
    await this.runSubprocess({
      jobId,
      kind: "parse",
      request: {
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "parse",
        op: "chunk_and_embed",
        jobId,
        inputPath,
        outputPath,
        embedLocal: options.embedLocal,
        dimensions: options.dimensions,
        ...(chunkingOptions.minTokens !== undefined ? { minTokens: chunkingOptions.minTokens } : {}),
        ...(chunkingOptions.maxTokens !== undefined ? { maxTokens: chunkingOptions.maxTokens } : {}),
        ...(chunkingOptions.overlapRatio !== undefined
          ? { overlapRatio: chunkingOptions.overlapRatio }
          : {}),
      },
      execTimeoutMs: options.execTimeoutMs ?? this.execTimeoutMs,
      signal: options.signal,
      setup: () => writeFileMode0600(inputPath, JSON.stringify(input)),
      outputPath,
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
    readonly signal?: AbortSignal | undefined;
    readonly execTimeoutMs?: number | undefined;
  }): Promise<ComputeJobEnvelope> {
    const jobId = `export-noop-${randomUUID()}`;
    return await this.runSubprocess({
      jobId,
      kind: "export",
      request: { v: COMPUTE_PROTOCOL_VERSION, kind: "export", op: "noop", jobId },
      execTimeoutMs: options?.execTimeoutMs ?? this.exportExecTimeoutMs,
      signal: options?.signal,
      setup: () => undefined,
      outputPath: null,
      consumeOutput: () => undefined,
    });
  }

  async highlightGardenCode(
    code: string,
    lang?: string | null,
    options?: {
      readonly signal?: AbortSignal | undefined;
      readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<GardenHighlightOutput> {
    const jobId = `export-hl-${randomUUID()}`;
    const jobDir = join(this.stagingDir, jobId);
    const inputPath = join(jobDir, "input.json");
    const outputPath = join(jobDir, "output.json");
    let result: GardenHighlightOutput = { hast: null };
    await this.runSubprocess({
      jobId,
      kind: "export",
      request: {
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "export",
        op: "garden_highlight",
        jobId,
        inputPath,
        outputPath,
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.exportExecTimeoutMs,
      signal: options?.signal,
      setup: () =>
        writeFileMode0600(inputPath, JSON.stringify({ code, ...(lang !== undefined ? { lang } : {}) })),
      outputPath,
      consumeOutput: () => {
        result = parseJsonArtifact(
          jobId,
          "Garden highlight",
          outputPath,
          guardGardenHighlightOutput,
        );
      },
    });
    return result;
  }

  async exportDocx(
    input: DocxExportInputPayload,
    options?: {
      readonly signal?: AbortSignal | undefined;
      readonly execTimeoutMs?: number | undefined;
    },
  ): Promise<DocxExportSubprocessResult> {
    const jobId = `export-docx-${randomUUID()}`;
    const jobDir = join(this.stagingDir, jobId);
    const inputPath = join(jobDir, "input.json");
    const outputPath = join(jobDir, "output.docx");
    let result: DocxExportSubprocessResult | null = null;
    await this.runSubprocess({
      jobId,
      kind: "export",
      request: {
        v: COMPUTE_PROTOCOL_VERSION,
        kind: "export",
        op: "docx",
        jobId,
        inputPath,
        outputPath,
      },
      execTimeoutMs: options?.execTimeoutMs ?? this.exportExecTimeoutMs,
      signal: options?.signal,
      setup: () => writeFileMode0600(inputPath, JSON.stringify(input)),
      outputPath,
      consumeOutput: ({ envelope }) => {
        const bytes = readFileNoFollowBytes(outputPath);
        const mediaCount =
          envelope.ok && typeof envelope.summary?.mediaCount === "number"
            ? envelope.summary.mediaCount
            : 0;
        const hyperlinkCount =
          envelope.ok && typeof envelope.summary?.hyperlinkCount === "number"
            ? envelope.summary.hyperlinkCount
            : 0;
        result = { bytes, mediaCount, hyperlinkCount };
      },
    });
    if (result === null) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.InvalidEnvelope,
        `DOCX export job ${jobId} did not produce output bytes`,
      );
    }
    return result;
  }
}
