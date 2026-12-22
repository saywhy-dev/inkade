import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { ignoreExpectedError } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { buildMinimalPdfBytes, waitForCondition } from "../../test/harness.ts";

/**
 * Real dual-process acceptance for Slice S2-4: a standalone `inkade-api` (remote mode) and real
 * OS `inkade-worker` children. Nothing is mocked across the process boundary — every PDF, FTS job,
 * health probe and lease recovery goes through HTTP, SQLite WAL and the `/internal/worker/*`
 * contract.
 */

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const WORKER_SECRET = "split-process-e2e-worker-secret-0123456789abcdef";
const AUTH_SECRET = "split-process-e2e-auth-secret-0123456789abcdef";
const HARD_TIMEOUT_MS = 80_000;
const HEALTH_P95_BUDGET_MS = 100;
const HEALTH_MIN_SAMPLES = 30;
const HEALTH_SAMPLE_INTERVAL_MS = 10;
const PDF_WAVE_SIZE = 14;
const BIG_PDF_PAGES = 500;
const BIG_PDF_REPEAT = 1_400;
const KILL_PDF_PAGES = 500;
const KILL_PDF_REPEAT = 800;
const LARGE_DOC_BYTES = 160 * 1024;

const activeStacks = new Set<SplitStack>();

afterEach(async () => {
  for (const stack of [...activeStacks]) {
    await stack.dispose();
  }
});

interface ProcessLogs {
  stdout: string;
  stderr: string;
}

interface ProcessRecord {
  readonly name: string;
  readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  readonly logs: ProcessLogs;
}

interface PdfUploadResponse {
  readonly asset: {
    readonly id: string;
    readonly attachmentId: string;
    readonly filename?: string;
    readonly pageCount: number;
    readonly extractedPages?: readonly { readonly page: number; readonly text: string }[];
  };
  readonly document: {
    readonly id: string;
    readonly properties?: Readonly<Record<string, unknown>>;
  };
  readonly nodes: readonly { readonly contentMarkdown: string }[];
}

interface PdfUploadResult {
  readonly status: number;
  readonly elapsedMs: number;
  readonly body: PdfUploadResponse | null;
  readonly errorText: string;
}

interface WorkerJobProbeRow {
  readonly id: string;
  readonly status: string;
  readonly attempts: number;
  readonly lease_owner: string | null;
  readonly lease_until: string | null;
  readonly job_type: string;
  readonly dedupe_key: string;
}

interface DocumentAssetProbeRow {
  readonly id: string;
  readonly page_count: number;
  readonly extracted_pages_json: string;
}

interface FtsProbeRow {
  readonly entity_key: string;
  readonly body: string;
}

interface HealthSampleSummary {
  readonly samples: readonly number[];
  readonly failures: number;
  readonly non200: number;
}

interface SseMonitor {
  readonly isOpen: boolean;
  waitForText(text: string, timeoutMs: number): Promise<void>;
  close(): Promise<void>;
}

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function buildLargePdfBytes(pages: number, repeat: number): Uint8Array {
  const pageTexts = Array.from(
    { length: pages },
    (_, index) =>
      `Page ${index + 1} marker${index} ` + "lorem ipsum dolor sit amet ".repeat(repeat),
  );
  return buildMinimalPdfBytes(pageTexts);
}

function childEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("INKADE_")) env[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) env[key] = value;
  return env;
}

async function drainStream(
  stream: ReadableStream<Uint8Array>,
  append: (text: string) => void,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value) append(decoder.decode(chunk.value, { stream: true }));
    }
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  } finally {
    reader.releaseLock();
  }
}

function startChild(
  name: string,
  args: readonly string[],
  env: Record<string, string>,
): ProcessRecord {
  const logs: ProcessLogs = { stdout: "", stderr: "" };
  const proc = Bun.spawn([...args], {
    cwd: REPO_ROOT,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  void drainStream(proc.stdout, (text) => {
    logs.stdout += text;
  });
  void drainStream(proc.stderr, (text) => {
    logs.stderr += text;
  });
  return { name, proc, logs };
}

async function stopChild(record: ProcessRecord): Promise<void> {
  const { proc } = record;
  if (proc.exitCode !== null) return;
  try {
    proc.kill("SIGTERM");
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
  const graceful = await Promise.race([
    proc.exited.then(() => true),
    Bun.sleep(1_500).then(() => false),
  ]);
  if (graceful) return;
  try {
    proc.kill(9);
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
  await Promise.race([proc.exited, Bun.sleep(1_500)]);
}

async function allocatePort(): Promise<number> {
  const probe = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("ok"),
  });
  const port = probe.port;
  await probe.stop(true);
  if (typeof port !== "number" || port <= 0) {
    throw new Error("Failed to allocate a random loopback port");
  }
  return port;
}

class SplitStack {
  private readonly records: ProcessRecord[] = [];
  private databaseHandle: Database | null = null;
  private apiRecord: ProcessRecord | null = null;
  private disposed = false;

  private constructor(
    readonly tempDir: string,
    readonly apiPort: number,
  ) {}

  static async create(prefix: string): Promise<SplitStack> {
    const tempDir = mkdtempSync(join(tmpdir(), prefix));
    const apiPort = await allocatePort();
    const stack = new SplitStack(tempDir, apiPort);
    activeStacks.add(stack);
    await stack.startApi();
    return stack;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.apiPort}`;
  }

  get dbPath(): string {
    return join(this.tempDir, "inkade.db");
  }

  get db(): Database {
    if (this.databaseHandle === null) {
      throw new Error("SplitStack database is not open yet");
    }
    return this.databaseHandle;
  }

  get apiAlive(): boolean {
    return this.apiRecord !== null && this.apiRecord.proc.exitCode === null;
  }

  private apiEnv(): Record<string, string> {
    return childEnv({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(this.apiPort),
      INKADE_DB_PATH: this.dbPath,
      INKADE_DATA_DIR: this.tempDir,
      INKADE_BASE_URL: this.baseUrl,
      INKADE_AUTH_SECRET: AUTH_SECRET,
      INKADE_LOCAL_AUTO_AUTH: "true",
      INKADE_WORKER_MODE: "remote",
      INKADE_WORKER_SECRET: WORKER_SECRET,
      INKADE_SQLITE_WAL_CLEANUP: "true",
      INKADE_BLOB_DRIVER: "local",
      INKADE_DISABLE_STATIC: "true",
      INKADE_BASE_PATH: "",
      INKADE_TRUST_PROXY: "",
      INKADE_LOG_LEVEL: "error",
    });
  }

  private async startApi(): Promise<void> {
    const record = startChild("inkade-api", ["bun", "apps/server/src/index.ts"], this.apiEnv());
    this.records.push(record);
    this.apiRecord = record;
    await waitForApiReady(this.baseUrl, record, 25_000);
    this.databaseHandle = new Database(this.dbPath, { readonly: true });
    this.databaseHandle.exec("PRAGMA busy_timeout = 5000");
  }

  startWorker(
    workerId: string,
    options: {
      readonly leaseMs?: number | undefined;
      readonly claimWaitMs?: number | undefined;
      readonly kinds?: string | undefined;
    } = {},
  ): ProcessRecord {
    const env = childEnv({
      NODE_ENV: "test",
      INKADE_API_BASE_URL: this.baseUrl,
      INKADE_WORKER_SECRET: WORKER_SECRET,
      INKADE_WORKER_ID: workerId,
      INKADE_WORKER_KINDS: options.kinds ?? "fts_tokenize,blob_extract_pdf",
      INKADE_WORKER_LEASE_MS: String(options.leaseMs ?? 30_000),
      INKADE_WORKER_CLAIM_WAIT_MS: String(options.claimWaitMs ?? 2_000),
      INKADE_LOG_LEVEL: "error",
    });
    const record = startChild(
      `inkade-worker:${workerId}`,
      ["bun", "apps/server/src/worker.ts"],
      env,
    );
    this.records.push(record);
    return record;
  }

  formatLogs(): string {
    return this.records
      .map(
        (record) =>
          `--- ${record.name} stderr ---\n${record.logs.stderr}\n--- ${record.name} stdout ---\n${record.logs.stdout}`,
      )
      .join("\n");
  }

  killAllNow(): void {
    for (const record of this.records) {
      if (record.proc.exitCode !== null) continue;
      try {
        record.proc.kill(9);
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
    }
    try {
      rmSync(this.tempDir, { recursive: true, force: true });
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    activeStacks.delete(this);
    for (const record of [...this.records].reverse()) {
      await stopChild(record);
    }
    if (this.databaseHandle !== null) {
      try {
        this.databaseHandle.close();
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
      this.databaseHandle = null;
    }
    try {
      rmSync(this.tempDir, { recursive: true, force: true });
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
}

async function waitForApiReady(
  baseUrl: string,
  apiRecord: ProcessRecord,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "not probed";
  while (Date.now() < deadline) {
    if (apiRecord.proc.exitCode !== null) {
      throw new Error(
        `inkade-api exited early with code ${apiRecord.proc.exitCode}: ${apiRecord.logs.stderr}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/v1/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.status === 200) {
        await response.text();
        return;
      }
      lastError = `status ${response.status}`;
      await response.text();
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await Bun.sleep(50);
  }
  throw new Error(
    `inkade-api did not become healthy within ${timeoutMs}ms (${lastError}): ${apiRecord.logs.stderr}`,
  );
}

function armHardTimeout(ms: number, onTimeout: () => void): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    onTimeout();
    process.stderr.write("[s24] hard self-kill timeout reached; aborting test process\n");
    process.exit(1);
  }, ms);
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return `${err.message}\n${err.stack ?? ""}`;
  return String(err);
}

function percentileNearestRank(samples: readonly number[], percentile: number): number {
  if (samples.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...samples].sort((left, right) => left - right);
  const index = Math.max(
    0,
    Math.min(sorted.length - 1, Math.ceil(sorted.length * percentile) - 1),
  );
  return sorted[index] ?? Number.POSITIVE_INFINITY;
}

function createHealthSampler(baseUrl: string) {
  const samples: number[] = [];
  let failures = 0;
  let non200 = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      const startedAt = performance.now();
      try {
        const response = await fetch(`${baseUrl}/api/v1/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        const elapsedMs = performance.now() - startedAt;
        if (response.status !== 200) {
          non200 += 1;
          await response.text();
        } else {
          const payload = (await response.json()) as { readonly ok?: unknown };
          if (payload.ok !== true) non200 += 1;
        }
        samples.push(elapsedMs);
      } catch {
        failures += 1;
        samples.push(performance.now() - startedAt);
      }
      await Bun.sleep(HEALTH_SAMPLE_INTERVAL_MS);
    }
  })();

  return {
    get sampleCount(): number {
      return samples.length;
    },
    async stop(): Promise<HealthSampleSummary> {
      running = false;
      await loop;
      return { samples: [...samples], failures, non200 };
    },
  };
}

async function uploadPdf(
  baseUrl: string,
  filename: string,
  bytes: Uint8Array,
): Promise<PdfUploadResult> {
  const form = new FormData();
  form.set("file", new File([ownedBuffer(bytes)], filename, { type: "application/pdf" }));
  form.set("spaceId", DEFAULT_SPACE_IDS.research);
  const startedAt = performance.now();
  const response = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  const elapsedMs = performance.now() - startedAt;
  if (response.status !== 201) {
    return { status: response.status, elapsedMs, body: null, errorText: await response.text() };
  }
  const body = (await response.json()) as PdfUploadResponse;
  return { status: response.status, elapsedMs, body, errorText: "" };
}

function requireUpload(result: PdfUploadResult, label: string): PdfUploadResponse {
  if (result.status !== 201 || result.body === null) {
    throw new Error(`${label} upload failed with status ${result.status}: ${result.errorText}`);
  }
  return result.body;
}

async function createDocument(
  baseUrl: string,
  title: string,
  contentMarkdown: string,
): Promise<{ readonly status: number; readonly documentId: string; readonly errorText: string }> {
  const response = await fetch(`${baseUrl}/api/v1/documents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title,
      contentMarkdown,
      tags: [],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status !== 201) {
    return { status: response.status, documentId: "", errorText: await response.text() };
  }
  const payload = (await response.json()) as { readonly document: { readonly id: string } };
  return { status: response.status, documentId: payload.document.id, errorText: "" };
}

function buildLargeDocumentBody(marker: string): string {
  const filler = "large document tokenization filler alpha beta gamma delta epsilon zeta ".repeat(
    Math.ceil(LARGE_DOC_BYTES / 68) + 4,
  );
  const fillerLength = LARGE_DOC_BYTES - marker.length - 3;
  return `${filler.slice(0, fillerLength)}\n\n${marker}\n`;
}

function listWorkerJobs(db: Database): WorkerJobProbeRow[] {
  return db
    .query<WorkerJobProbeRow, []>(
      `SELECT id, status, attempts, lease_owner, lease_until, job_type, dedupe_key
       FROM worker_jobs
       ORDER BY created_at ASC, id ASC`,
    )
    .all();
}

function getAssetRow(db: Database, assetId: string): DocumentAssetProbeRow | null {
  return (
    db
      .query<DocumentAssetProbeRow, [string]>(
        "SELECT id, page_count, extracted_pages_json FROM document_assets WHERE id = ?",
      )
      .get(assetId) ?? null
  );
}

function ftsRowsByPrefix(db: Database, prefix: string): FtsProbeRow[] {
  return db
    .query<FtsProbeRow, [string]>(
      "SELECT entity_key, body FROM search_fts WHERE entity_key LIKE ? ORDER BY entity_key ASC",
    )
    .all(`${prefix}%`);
}

function getFtsRow(db: Database, entityKey: string): FtsProbeRow | null {
  return (
    db
      .query<FtsProbeRow, [string]>("SELECT entity_key, body FROM search_fts WHERE entity_key = ?")
      .get(entityKey) ?? null
  );
}

function parseExtractedPages(json: string): unknown[] {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed : [];
}

async function openSseMonitor(baseUrl: string): Promise<SseMonitor> {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/v1/events`, {
    headers: { Accept: "text/event-stream" },
    signal: controller.signal,
  });
  if (response.status !== 200) {
    throw new Error(`SSE failed to open with status ${response.status}: ${await response.text()}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("SSE response has no body");
  const decoder = new TextDecoder();
  let buffer = "";
  let streamError: unknown = null;
  let ended = false;
  const pump = (async () => {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value) buffer += decoder.decode(chunk.value, { stream: true });
      }
    } catch (err) {
      if (!controller.signal.aborted) streamError = err;
    } finally {
      ended = true;
    }
  })();
  await waitForCondition(() => buffer.includes(": connected"), {
    timeoutMs: 5_000,
    label: "SSE connected",
  });

  return {
    get isOpen(): boolean {
      return !ended && streamError === null && !controller.signal.aborted;
    },
    async waitForText(text: string, timeoutMs: number): Promise<void> {
      await waitForCondition(
        () => {
          if (streamError !== null) throw new Error(`SSE stream failed: ${errorMessage(streamError)}`);
          if (ended) throw new Error("SSE stream ended unexpectedly");
          return buffer.includes(text);
        },
        { timeoutMs, label: `SSE text ${text}` },
      );
    },
    async close(): Promise<void> {
      controller.abort();
      try {
        await reader.cancel();
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
      await Promise.race([pump, Bun.sleep(500)]);
    },
  };
}

describe("split-plane real dual-process acceptance (S2-4)", () => {
  test(
    "concurrent PDF wave + 160 KiB document keep /api/v1/health P95 < 100ms with full late backfill",
    async () => {
      const stack = await SplitStack.create("inkade-s24-split-pressure-");
      const hardTimer = armHardTimeout(HARD_TIMEOUT_MS, () => stack.killAllNow());
      let sampler: ReturnType<typeof createHealthSampler> | null = null;
      try {
        const worker = stack.startWorker("s24-pressure-worker", {
          leaseMs: 30_000,
          claimWaitMs: 2_000,
        });
        const healthSampler = createHealthSampler(stack.baseUrl);
        sampler = healthSampler;

        // Start the large blocking PDF first and wait until the remote worker holds its lease;
        // while it parses, the rest of the concurrent wave fills the 8 synchronous wait slots.
        const bigBytes = buildLargePdfBytes(BIG_PDF_PAGES, BIG_PDF_REPEAT);
        const bigUploadPromise = uploadPdf(stack.baseUrl, "big-pressure.pdf", bigBytes);
        const bigLeased = await waitForCondition(
          () => {
            const job = listWorkerJobs(stack.db).find(
              (entry) => entry.job_type === "blob_extract_pdf",
            );
            return job && job.status === "leased" && job.lease_owner === "s24-pressure-worker"
              ? job
              : null;
          },
          { timeoutMs: 10_000, label: "big PDF leased by pressure worker" },
        );
        expect(bigLeased.attempts).toBe(1);

        const smallUploads = Array.from({ length: PDF_WAVE_SIZE - 1 }, (_, index) => {
          const filename = `wave-${index}.pdf`;
          const marker = `S24_PDF_${index}_PAGE`;
          const bytes = buildMinimalPdfBytes([`${marker}_ONE`, `${marker}_TWO`]);
          return {
            filename,
            marker,
            promise: uploadPdf(stack.baseUrl, filename, bytes),
          };
        });
        const largeDocMarker = `S24_LARGEDOC_${randomUUID().replace(/-/g, "")}`;
        const largeDocBody = buildLargeDocumentBody(largeDocMarker);
        const largeDocPromise = createDocument(
          stack.baseUrl,
          "S24 Large Document",
          largeDocBody,
        );

        const [waveResults, largeDocResult] = await Promise.all([
          Promise.all([bigUploadPromise, ...smallUploads.map((entry) => entry.promise)]),
          largeDocPromise,
        ]);

        for (const [index, result] of waveResults.entries()) {
          expect(result.status).toBe(201);
          if (result.status !== 201 || result.body === null) {
            throw new Error(`PDF upload ${index} failed: ${result.errorText}`);
          }
        }
        expect(largeDocResult.status).toBe(201);
        expect(largeDocResult.documentId.length).toBeGreaterThan(0);

        const bigBody = requireUpload(waveResults[0], "big PDF");
        expect(bigBody.asset.pageCount).toBe(BIG_PDF_PAGES);
        expect(bigBody.asset.extractedPages?.length ?? 0).toBeGreaterThan(0);
        expect(bigBody.document.properties?.pdfPageCount).toBe(BIG_PDF_PAGES);

        const smallEntries = smallUploads.map((entry, index) => ({
          ...entry,
          result: waveResults[index + 1]!,
        }));
        const degradedEntries = smallEntries.filter(
          (entry) => requireUpload(entry.result, entry.filename).asset.pageCount === 0,
        );
        expect(degradedEntries.length).toBeGreaterThanOrEqual(1);
        for (const entry of degradedEntries) {
          const body = requireUpload(entry.result, entry.filename);
          expect(body.asset.extractedPages ?? []).toEqual([]);
          expect(body.document.properties?.pdfPageCount).toBe(0);
          expect(body.nodes.map((node) => node.contentMarkdown)).toEqual([entry.filename]);
          expect(entry.result.elapsedMs).toBeLessThan(5_000);
        }

        const smallAssets = smallEntries.map((entry) => ({
          ...entry,
          asset: requireUpload(entry.result, entry.filename).asset,
        }));
        const allAssetIds = [bigBody.asset.id, ...smallAssets.map((entry) => entry.asset.id)];

        // Every saturated upload must be backfilled by the remote worker, including its FTS rows.
        await waitForCondition(
          () => allAssetIds.every((assetId) => (getAssetRow(stack.db, assetId)?.page_count ?? 0) > 0),
          { timeoutMs: 20_000, label: "all PDF assets backfilled" },
        );
        for (const entry of smallAssets) {
          const row = getAssetRow(stack.db, entry.asset.id);
          expect(row?.page_count).toBe(2);
          expect(row ? parseExtractedPages(row.extracted_pages_json).length : 0).toBe(2);
          const ftsRows = ftsRowsByPrefix(stack.db, `pdf:${entry.asset.id}:`);
          expect(ftsRows.map((fts) => fts.entity_key)).toEqual([
            `pdf:${entry.asset.id}:p1`,
            `pdf:${entry.asset.id}:p2`,
          ]);
          expect(ftsRows[0]?.body).toContain(`${entry.marker}_ONE`);
          expect(ftsRows[1]?.body).toContain(`${entry.marker}_TWO`);
          expect(ftsRowsByPrefix(stack.db, `att:${entry.asset.attachmentId}:`)).toEqual([]);
        }
        const bigAssetRow = getAssetRow(stack.db, bigBody.asset.id);
        expect(bigAssetRow?.page_count).toBe(BIG_PDF_PAGES);
        expect(bigAssetRow ? parseExtractedPages(bigAssetRow.extracted_pages_json).length : 0)
          .toBeGreaterThan(0);
        const bigFtsRows = ftsRowsByPrefix(stack.db, `pdf:${bigBody.asset.id}:`);
        expect(bigFtsRows.some((row) => row.entity_key === `pdf:${bigBody.asset.id}:p1`)).toBe(
          true,
        );
        expect(bigFtsRows.some((row) => row.body.includes("Page 1 marker0"))).toBe(true);

        const assetsResponse = await fetch(`${stack.baseUrl}/api/v1/pdf-assets`);
        expect(assetsResponse.status).toBe(200);
        const assetsPayload = (await assetsResponse.json()) as {
          readonly assets: readonly { readonly id: string; readonly pageCount: number }[];
        };
        for (const assetId of allAssetIds) {
          const listed = assetsPayload.assets.find((asset) => asset.id === assetId);
          expect(listed?.pageCount ?? 0).toBeGreaterThan(0);
        }

        // 160 KiB document goes through remote fts_tokenize and lands its tail marker in search_fts.
        const largeDocKey = `doc:${largeDocResult.documentId}`;
        const largeDocFts = await waitForCondition(
          () => {
            const row = getFtsRow(stack.db, largeDocKey);
            return row && row.body.includes(largeDocMarker) ? row : null;
          },
          { timeoutMs: 20_000, label: "large document FTS commit" },
        );
        expect(largeDocFts.body).toContain(largeDocMarker);

        const pdfJobs = listWorkerJobs(stack.db).filter(
          (job) => job.job_type === "blob_extract_pdf",
        );
        expect(pdfJobs.length).toBe(PDF_WAVE_SIZE);
        expect(pdfJobs.every((job) => job.status === "completed")).toBe(true);

        await waitForCondition(() => healthSampler.sampleCount >= 40, {
          timeoutMs: 5_000,
          label: "health samples during pressure",
        });
        const health = await healthSampler.stop();
        expect(health.failures).toBe(0);
        expect(health.non200).toBe(0);
        expect(health.samples.length).toBeGreaterThanOrEqual(HEALTH_MIN_SAMPLES);
        const p50 = percentileNearestRank(health.samples, 0.5);
        const p95 = percentileNearestRank(health.samples, 0.95);
        const maxMs = Math.max(...health.samples);
        expect(p95).toBeLessThan(HEALTH_P95_BUDGET_MS);

        expect(stack.apiAlive).toBe(true);
        expect(worker.proc.exitCode).toBeNull();
        console.log(
          `[s24-pressure] health samples=${health.samples.length} p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${maxMs.toFixed(2)}ms degraded=${degradedEntries.length} pdfs=${PDF_WAVE_SIZE} largeDocBytes=${Buffer.byteLength(largeDocBody, "utf8")}`,
        );
      } catch (err) {
        throw new Error(`${errorMessage(err)}\n${stack.formatLogs()}`);
      } finally {
        clearTimeout(hardTimer);
        if (sampler !== null) await sampler.stop();
        await stack.dispose();
      }
    },
    90_000,
  );

  test(
    "SIGKILL of a mid-task worker leaves the API and SSE uninterrupted and the expired lease is reclaimed",
    async () => {
      const stack = await SplitStack.create("inkade-s24-split-sigkill-");
      const hardTimer = armHardTimeout(HARD_TIMEOUT_MS, () => stack.killAllNow());
      let sse: SseMonitor | null = null;
      let sampler: ReturnType<typeof createHealthSampler> | null = null;
      try {
        const worker1 = stack.startWorker("s24-kill-worker-1", {
          leaseMs: 10_000,
          claimWaitMs: 1_000,
        });
        const healthSampler = createHealthSampler(stack.baseUrl);
        sampler = healthSampler;
        sse = await openSseMonitor(stack.baseUrl);

        const killPdfBytes = buildLargePdfBytes(KILL_PDF_PAGES, KILL_PDF_REPEAT);
        const uploadPromise = uploadPdf(stack.baseUrl, "kill-recovery.pdf", killPdfBytes);
        const leased = await waitForCondition(
          () => {
            const job = listWorkerJobs(stack.db).find(
              (entry) => entry.job_type === "blob_extract_pdf",
            );
            return job && job.status === "leased" && job.lease_owner === "s24-kill-worker-1"
              ? job
              : null;
          },
          { timeoutMs: 10_000, label: "worker1 leased the PDF job" },
        );
        const claimObservedAt = Date.now();
        expect(leased.attempts).toBe(1);
        expect(leased.lease_until).not.toBeNull();

        // Real OS SIGKILL while the worker is mid-task.
        const killedAt = Date.now();
        worker1.proc.kill(9);
        const killedExit = await Promise.race([
          worker1.proc.exited,
          Bun.sleep(3_000).then(() => -1),
        ]);
        expect(killedExit).not.toBe(-1);
        expect(worker1.proc.exitCode === 0).toBe(false);

        // The API process and both probes survive the compute-plane crash untouched.
        expect(stack.apiAlive).toBe(true);
        expect(sse.isOpen).toBe(true);

        const worker2 = stack.startWorker("s24-kill-worker-2", {
          leaseMs: 10_000,
          claimWaitMs: 1_000,
        });

        // The existing SSE stream still delivers a live event after the worker crash.
        const afterKillDoc = await createDocument(
          stack.baseUrl,
          "S24 post-SIGKILL SSE probe",
          "post-kill SSE probe body",
        );
        expect(afterKillDoc.status).toBe(201);
        expect(afterKillDoc.documentId.length).toBeGreaterThan(0);
        await sse.waitForText(afterKillDoc.documentId, 10_000);

        const uploadResult = await Promise.race([
          uploadPromise,
          Bun.sleep(25_000).then(() => null),
        ]);
        expect(uploadResult).not.toBeNull();
        if (uploadResult === null) throw new Error("upload promise timed out after SIGKILL");
        const uploadBody = requireUpload(uploadResult, "kill-recovery PDF");
        const assetId = uploadBody.asset.id;

        const recoveredAsset = await waitForCondition(
          () => {
            const row = getAssetRow(stack.db, assetId);
            return row && row.page_count > 0 ? row : null;
          },
          { timeoutMs: 15_000, label: "reclaimed PDF asset backfill" },
        );
        expect(recoveredAsset.page_count).toBe(KILL_PDF_PAGES);
        expect(parseExtractedPages(recoveredAsset.extracted_pages_json).length).toBeGreaterThan(0);
        const recoveredFts = ftsRowsByPrefix(stack.db, `pdf:${assetId}:`);
        expect(recoveredFts.length).toBeGreaterThan(0);
        expect(
          recoveredFts.some(
            (row) => row.entity_key === `pdf:${assetId}:p1` && row.body.includes("Page 1 marker0"),
          ),
        ).toBe(true);

        const finalJob = listWorkerJobs(stack.db).find((entry) => entry.id === leased.id);
        expect(finalJob?.status).toBe("completed");
        expect(finalJob?.attempts).toBe(2);
        expect(finalJob?.lease_owner).toBeNull();
        const completedAt = Date.now();

        expect(stack.apiAlive).toBe(true);
        expect(worker2.proc.exitCode).toBeNull();
        expect(sse.isOpen).toBe(true);

        const health = await sampler.stop();
        expect(health.samples.length).toBeGreaterThanOrEqual(HEALTH_MIN_SAMPLES);
        expect(health.failures).toBe(0);
        expect(health.non200).toBe(0);
        const p95 = percentileNearestRank(health.samples, 0.95);
        expect(p95).toBeLessThan(HEALTH_P95_BUDGET_MS);
        console.log(
          `[s24-sigkill] claim->kill=${killedAt - claimObservedAt}ms leaseUntil=${leased.lease_until} kill->complete=${completedAt - killedAt}ms attempts=${finalJob?.attempts} healthSamples=${health.samples.length} p95=${p95.toFixed(2)}ms`,
        );
      } catch (err) {
        throw new Error(`${errorMessage(err)}\n${stack.formatLogs()}`);
      } finally {
        clearTimeout(hardTimer);
        if (sampler !== null) await sampler.stop();
        if (sse !== null) await sse.close();
        await stack.dispose();
      }
    },
    90_000,
  );
});
