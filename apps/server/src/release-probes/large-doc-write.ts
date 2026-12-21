import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, type InkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "../app.ts";
import { pushDocument } from "./helpers.ts";

const HEALTH_INTERVAL_MS = 50;
const HEALTH_TIMEOUT_MS = 5_000;
const HEALTH_P95_BUDGET_MS = 100;
const WRITE_P95_BUDGET_MS = 1_500;
const MAX_PEAK_RSS_DELTA_MB = 1_500;
const MAX_AFTER_RSS_MB = 1_800;
const MAX_STEADY_GROWTH_MB = 300;
const SAMPLES_PER_WRITE_MODE = 3;

function p95NearestRank(samples: readonly number[]): number {
  if (samples.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[idx] ?? Number.POSITIVE_INFINITY;
}

function buildLine128(prefix: string, fillChar: string): string {
  const remaining = 127 - Buffer.byteLength(prefix, "utf8");
  return `${prefix}${fillChar.repeat(remaining)}\n`;
}

function rssMb(): number {
  return Number((process.memoryUsage.rss() / (1024 * 1024)).toFixed(1));
}

async function stageBlob(owner: InkadeClient, text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = sha256Hex(bytes);
  const total = Math.ceil(bytes.length / SYNC_BLOB_CHUNK_MAX_BYTES);
  for (let index = 0; index < total; index += 1) {
    const part = bytes.subarray(
      index * SYNC_BLOB_CHUNK_MAX_BYTES,
      (index + 1) * SYNC_BLOB_CHUNK_MAX_BYTES,
    );
    const res = await owner.sync.uploadBlobChunk(digest, index, total, part);
    if (res.complete !== (index === total - 1)) {
      throw new Error(`Unexpected staging completion flag on chunk ${index}`);
    }
  }
  return digest;
}

function startScheduledHealthMonitor(baseUrl: string) {
  const samples: number[] = [];
  let errors = 0;
  let timeouts = 0;
  let running = true;
  let tick = 0;
  const startMs = performance.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const inflight = new Set<Promise<void>>();

  const scheduleNext = () => {
    if (!running) return;
    const dueMs = startMs + tick * HEALTH_INTERVAL_MS;
    tick += 1;
    const delay = Math.max(0, dueMs - performance.now());
    const timeoutMsSafe = HEALTH_TIMEOUT_MS;
    timer = setTimeout(() => {
      if (!running) return;
      const p = (async () => {
        try {
          const res = await fetch(`${baseUrl}/api/v1/health`, {
            signal: AbortSignal.timeout(timeoutMsSafe),
          });
          if (res.status !== 200) {
            await res.text();
            errors += 1;
          } else {
            const body = (await res.json()) as { readonly ok?: unknown };
            if (body?.ok !== true) errors += 1;
          }
        } catch (err) {
          errors += 1;
          if (err instanceof Error && err.name === "TimeoutError") timeouts += 1;
        } finally {
          samples.push(performance.now() - dueMs);
        }
      })();
      inflight.add(p);
      void p.finally(() => {
        inflight.delete(p);
      });
      scheduleNext();
    }, delay);
  };
  scheduleNext();

  return {
    async stop() {
      running = false;
      if (timer !== null) clearTimeout(timer);
      await Promise.allSettled([...inflight]);
      return {
        count: samples.length,
        errors,
        timeouts,
        p95Ms: Number(p95NearestRank(samples).toFixed(2)),
        maxMs: Number(Math.max(0, ...samples).toFixed(2)),
      };
    },
  };
}

async function waitSearchHits(
  baseUrl: string,
  docId: string,
  query: string,
): Promise<{ readonly found: boolean; readonly elapsedMs: number }> {
  const t0 = performance.now();
  while (performance.now() - t0 < 5_000) {
    const res = await fetch(`${baseUrl}/api/v1/search?q=${encodeURIComponent(query)}&limit=10`);
    if (res.status === 200) {
      const body = (await res.json()) as { readonly hits: readonly { readonly entityId: string }[] };
      if (body.hits.some((h) => h.entityId === docId)) {
        return { found: true, elapsedMs: Number((performance.now() - t0).toFixed(2)) };
      }
    }
    await Bun.sleep(15);
  }
  return { found: false, elapsedMs: Number((performance.now() - t0).toFixed(2)) };
}

async function runProbeServerChild(dataDir: string): Promise<void> {
  mkdirSync(dataDir, { recursive: false, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  await instance.ready;
  let peakRssMb = rssMb();
  const rssTimer = setInterval(() => {
    const current = rssMb();
    if (current > peakRssMb) peakRssMb = current;
  }, 25);
  (rssTimer as { readonly unref?: () => void }).unref?.();

  let shuttingDown = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req, http) => {
      const url = new URL(req.url);
      if (url.pathname === "/__probe/rss") {
        Bun.gc(true);
        const current = rssMb();
        if (current > peakRssMb) peakRssMb = current;
        return Response.json({ rssMb: current, peakRssMb });
      }
      if (url.pathname === "/__probe/drain") {
        await instance.services.semanticSearch.drainPendingJobs();
        Bun.gc(true);
        const current = rssMb();
        if (current > peakRssMb) peakRssMb = current;
        return Response.json({ rssMb: current, peakRssMb });
      }
      if (url.pathname === "/__probe/shutdown" && req.method === "POST") {
        shuttingDown = true;
        setTimeout(() => {
          void cleanup(0);
        }, 10);
        return Response.json({ ok: true });
      }
      return instance.fetch(req, http);
    },
  });

  const cleanup = async (code: number) => {
    clearInterval(rssTimer);
    await server.stop(true);
    await instance.shutdown();
    process.exit(code);
  };
  process.on("SIGTERM", () => {
    if (!shuttingDown) {
      shuttingDown = true;
      void cleanup(0);
    }
  });
  process.stdout.write(`${JSON.stringify({ url: `http://127.0.0.1:${server.port}` })}\n`);
}

async function readProbeChildUrl(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
): Promise<string> {
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 20_000;
  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      const res = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("Probe13 child timed out")), remaining);
        }),
      ]);
      if (res.done) break;
      buffer += decoder.decode(res.value, { stream: true });
      const idx = buffer.indexOf("\n");
      if (idx >= 0) {
        const parsed: unknown = JSON.parse(buffer.slice(0, idx).trim());
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "url" in parsed &&
          typeof parsed.url === "string" &&
          parsed.url.length > 0
        ) {
          return parsed.url;
        }
      }
    }
    throw new Error("Probe13 child did not emit ready URL");
  } finally {
    reader.releaseLock();
  }
}

export async function verifyLargeDocWrite13(dir: string) {
  const dataDir = join(dir, "isolated-large-doc-13-app");
  const child = Bun.spawn(
    [process.execPath, "run", resolve(import.meta.filename), "--server-child", dataDir],
    { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, INKADE_LOG_LEVEL: "warn" } },
  );
  const stderrPromise = new Response(child.stderr).text();

  try {
    const baseUrl = await readProbeChildUrl(child);
    const owner = createInkadeClient({ baseUrl });
    const makeMarkedBody = (headTag: string, tailTag: string): string => {
      const text =
        buildLine128(`${headTag} unique `, "a") +
        Array.from({ length: 16_382 }, (_, i) =>
          buildLine128(`probe13body line ${String(i).padStart(5, "0")} `, "x"),
        ).join("") +
        buildLine128(`${tailTag} unique `, "z");
      if (Buffer.byteLength(text, "utf8") !== 2_097_152) {
        throw new Error("Large doc probe fixture must be exactly 2,097,152 UTF-8 bytes");
      }
      return text;
    };

    const beforeRss = (await (await fetch(`${baseUrl}/__probe/rss`)).json()) as { rssMb: number; peakRssMb: number };

    const healthMonitor = startScheduledHealthMonitor(baseUrl);
    const writeLatenciesMs: number[] = [];
    const searchableElapsedMs: number[] = [];
    let restLargeDocWriteAndReadBack = true;
    let syncLargeDocWriteAndReadBack = true;
    let allModesSearchable = true;

    const assertSearchablePair = async (
      docId: string,
      headToken: string,
      tailToken: string,
    ): Promise<void> => {
      const headSearch = await waitSearchHits(baseUrl, docId, headToken);
      const tailSearch = await waitSearchHits(baseUrl, docId, tailToken);
      searchableElapsedMs.push(headSearch.elapsedMs, tailSearch.elapsedMs);
      if (!headSearch.found || !tailSearch.found) {
        allModesSearchable = false;
      }
    };

    const warmPatchBody = makeMarkedBody("probe13warmhead", "probe13warmtail");
    let patchTargetId: Awaited<ReturnType<typeof owner.documents.create>>["id"] | null = null;

    for (let i = 0; i < SAMPLES_PER_WRITE_MODE; i += 1) {
      const postHead = `probe13posthead${i}`;
      const postTail = `probe13posttail${i}`;
      const postBody = makeMarkedBody(postHead, postTail);
      const restCreateStart = performance.now();
      const created = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Probe13 REST Large Doc ${i}`,
        contentMarkdown: postBody,
      });
      writeLatenciesMs.push(performance.now() - restCreateStart);
      if (i === 0) patchTargetId = created.id;
      const restCreatedRead = await owner.documents.get(created.id);
      if (restCreatedRead.contentMarkdown !== postBody) restLargeDocWriteAndReadBack = false;
      await assertSearchablePair(created.id, postHead, postTail);

      const patchHead = `probe13patchhead${i}`;
      const patchTail = `probe13patchtail${i}`;
      const patchBody = makeMarkedBody(patchHead, patchTail);
      if (!patchTargetId) throw new Error("Missing patch target document id");
      const restPatchStart = performance.now();
      const patched = await owner.documents.update(patchTargetId, {
        contentMarkdown: patchBody,
      });
      writeLatenciesMs.push(performance.now() - restPatchStart);
      const restPatchedRead = await owner.documents.get(patched.id);
      if (restPatchedRead.contentMarkdown !== patchBody) restLargeDocWriteAndReadBack = false;
      await assertSearchablePair(patched.id, patchHead, patchTail);

      const syncHead = `probe13synchead${i}`;
      const syncTail = `probe13synctail${i}`;
      const syncBody = makeMarkedBody(syncHead, syncTail);
      const syncStart = performance.now();
      const digest = await stageBlob(owner, syncBody);
      const syncDocId = createClientDeterministicId(ID_PREFIXES.document);
      const pushed = await pushDocument(owner, digest, `p13_sync_${i}`, syncDocId);
      writeLatenciesMs.push(performance.now() - syncStart);
      const syncRead = await owner.documents.get(syncDocId);
      if (pushed.result.status !== SYNC_MUTATION_STATUSES.byKey.Applied || syncRead.contentMarkdown !== syncBody) {
        syncLargeDocWriteAndReadBack = false;
      }
      await assertSearchablePair(syncDocId, syncHead, syncTail);
    }

    const afterMeasuredRss = (await (await fetch(`${baseUrl}/__probe/drain`)).json()) as { rssMb: number; peakRssMb: number };

    // Repeat 3 full 2 MiB updates after both worker lanes are warm to assert steady-state plateau.
    if (!patchTargetId) throw new Error("Missing patch target document id for warm updates");
    await owner.documents.update(patchTargetId, { contentMarkdown: warmPatchBody });
    await owner.documents.update(patchTargetId, { contentMarkdown: makeMarkedBody("probe13warmb", "probe13warmbtail") });
    await owner.documents.update(patchTargetId, { contentMarkdown: warmPatchBody });
    const afterRss = (await (await fetch(`${baseUrl}/__probe/drain`)).json()) as { rssMb: number; peakRssMb: number };
    const health = await healthMonitor.stop();

    const writeP95Ms = Number(p95NearestRank(writeLatenciesMs).toFixed(2));
    const timeToSearchableMs = Number(Math.max(0, ...searchableElapsedMs).toFixed(2));
    const healthResponsiveDuringWrite =
      health.count > 0 &&
      health.errors === 0 &&
      health.timeouts === 0 &&
      health.p95Ms < HEALTH_P95_BUDGET_MS;
    const writeLatencyAndSearchable =
      writeLatenciesMs.length === SAMPLES_PER_WRITE_MODE * 3 &&
      writeP95Ms < WRITE_P95_BUDGET_MS &&
      allModesSearchable;
    const steadyGrowthMb = Number((afterRss.rssMb - afterMeasuredRss.rssMb).toFixed(1));
    const rssBoundedAndRecovers =
      afterRss.peakRssMb - beforeRss.rssMb < MAX_PEAK_RSS_DELTA_MB &&
      afterRss.rssMb < MAX_AFTER_RSS_MB &&
      steadyGrowthMb < MAX_STEADY_GROWTH_MB;

    await fetch(`${baseUrl}/__probe/shutdown`, { method: "POST" }).catch(() => null);
    await Promise.race([child.exited, Bun.sleep(5_000)]);

    return {
      control: true,
      surface: "server-http",
      checks: {
        restLargeDocWriteAndReadBack,
        syncLargeDocWriteAndReadBack,
        healthResponsiveDuringWrite,
        writeLatencyAndSearchable,
        rssBoundedAndRecovers,
      },
      metrics: {
        healthP95Ms: health.p95Ms,
        healthMaxMs: health.maxMs,
        healthSamples: health.count,
        healthErrors: health.errors,
        writeSamples: writeLatenciesMs.length,
        writeP95Ms,
        timeToSearchableMs,
        beforeRssMb: beforeRss.rssMb,
        afterMeasuredRssMb: afterMeasuredRss.rssMb,
        peakRssMb: afterRss.peakRssMb,
        afterRssMb: afterRss.rssMb,
        steadyGrowthMb,
      },
    };
  } finally {
    child.kill("SIGKILL");
    await child.exited;
    await stderrPromise;
  }
}

if (import.meta.main && process.argv[2] === "--server-child" && process.argv[3]) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  (timer as { readonly unref?: () => void }).unref?.();
  await runProbeServerChild(process.argv[3]);
}
