import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface HealthSample {
  readonly scheduledMs: number;
  readonly actualStartMs: number;
  readonly latencyMs: number;
  readonly status: number | null;
  readonly ok: boolean;
  readonly timedOut: boolean;
}

export interface RssSnapshot {
  readonly tsMs: number;
  readonly rssMb: number;
  readonly heapUsedMb: number;
  readonly externalMb: number;
  readonly arrayBuffersMb: number;
  readonly hasActiveWorker: boolean;
  readonly dbBytes: number;
  readonly walBytes: number;
}

function readFileSizeSafe(filePath: string): number {
  if (!existsSync(filePath)) return 0;
  try {
    return statSync(filePath).size;
  } catch (err) {
    if ((err as { readonly code?: string }).code === "ENOENT") return 0;
    throw err;
  }
}

export function round2(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : value;
}

export async function runServerChild(dataDir: string): Promise<void> {
  const { createInkadeApp } = await import("../../apps/server/src/app.ts");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dbPath = join(dataDir, "bench.sqlite");
  const instance = createInkadeApp({
    dbPath,
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  await instance.ready;

  const rssHistory: RssSnapshot[] = [];
  let peakRssMb = 0;
  const startedAt = performance.now();
  const sampleRss = (): RssSnapshot => {
    const usage = process.memoryUsage();
    const snap: RssSnapshot = {
      tsMs: round2(performance.now() - startedAt),
      rssMb: round2(usage.rss / (1024 * 1024)),
      heapUsedMb: round2(usage.heapUsed / (1024 * 1024)),
      externalMb: round2(usage.external / (1024 * 1024)),
      arrayBuffersMb: round2(usage.arrayBuffers / (1024 * 1024)),
      hasActiveWorker: instance.services.computeJobRunner.getDiagnostics().active > 0,
      dbBytes: readFileSizeSafe(dbPath),
      walBytes: readFileSizeSafe(`${dbPath}-wal`),
    };
    if (snap.rssMb > peakRssMb) peakRssMb = snap.rssMb;
    if (rssHistory.length < 2_400) rssHistory.push(snap);
    return snap;
  };
  sampleRss();
  const rssTimer = setInterval(sampleRss, 250);
  (rssTimer as { readonly unref?: () => void }).unref?.();

  let shuttingDown = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req, http) => {
      const url = new URL(req.url);
      if (url.pathname === "/__bench/rss") {
        const snap = sampleRss();
        return Response.json({
          ...snap,
          peakRssMb,
          hasActiveWorker: instance.services.computeJobRunner.getDiagnostics().active > 0,
        });
      }
      if (url.pathname === "/__bench/gc") {
        Bun.gc(true);
        const snap = sampleRss();
        return Response.json({ ...snap, peakRssMb });
      }
      if (url.pathname === "/__bench/drain") {
        await Promise.all([
          instance.services.ftsIndexJobRunner.drain(),
          instance.services.semanticSearch.drainPendingJobs(),
        ]);
        const snap = sampleRss();
        return Response.json({ ...snap, peakRssMb });
      }
      if (url.pathname === "/__bench/history") {
        return Response.json({ peakRssMb, history: rssHistory });
      }
      if (url.pathname === "/__bench/reset-peak" && req.method === "POST") {
        const snap = sampleRss();
        peakRssMb = snap.rssMb;
        return Response.json({ ...snap, peakRssMb });
      }
      if (url.pathname === "/__bench/shutdown" && req.method === "POST") {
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
  process.on("SIGINT", () => {
    if (!shuttingDown) {
      shuttingDown = true;
      void cleanup(0);
    }
  });

  process.stdout.write(
    `${JSON.stringify({ type: "bench_server_ready", url: `http://127.0.0.1:${server.port}`, pid: process.pid })}\n`,
  );
}

export function startScheduledHealthProbe<TSummary>(
  baseUrl: string,
  intervalMs: number,
  timeoutMs: number,
  summarize: (
    latencies: readonly number[],
    errors: number,
    timeouts: number,
    maxTimerLagMs: number,
    missedScheduleCount: number,
    samples: readonly HealthSample[],
  ) => TSummary,
) {
  const samples: HealthSample[] = [];
  let running = true;
  let maxTimerLagMs = 0;
  let missedScheduleCount = 0;
  let tick = 0;
  const startMs = performance.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const inflight = new Set<Promise<void>>();

  const scheduleNext = () => {
    if (!running) return;
    const dueOffsetMs = tick * intervalMs;
    const dueAbsMs = startMs + dueOffsetMs;
    tick += 1;
    const delay = Math.max(0, dueAbsMs - performance.now());
    timer = setTimeout(() => {
      if (!running) return;
      const actualAbsMs = performance.now();
      const lagMs = Math.max(0, actualAbsMs - dueAbsMs);
      if (lagMs > maxTimerLagMs) maxTimerLagMs = lagMs;
      if (lagMs >= intervalMs) missedScheduleCount += 1;
      const reqPromise = (async () => {
        let status: number | null = null;
        let ok = false;
        let timedOut = false;
        try {
          const res = await fetch(`${baseUrl}/api/v1/health`, {
            signal: AbortSignal.timeout(timeoutMs),
          });
          status = res.status;
          if (res.status === 200) {
            const body = (await res.json()) as { readonly ok?: unknown };
            ok = body?.ok === true;
          } else {
            await res.text();
            ok = false;
          }
        } catch (err) {
          timedOut = err instanceof Error && err.name === "TimeoutError";
        } finally {
          samples.push({
            scheduledMs: round2(dueOffsetMs),
            actualStartMs: round2(actualAbsMs - startMs),
            latencyMs: round2(performance.now() - dueAbsMs),
            status,
            ok,
            timedOut,
          });
        }
      })();
      inflight.add(reqPromise);
      void reqPromise.finally(() => {
        inflight.delete(reqPromise);
      });
      scheduleNext();
    }, delay);
  };
  scheduleNext();

  return {
    async stop(): Promise<TSummary> {
      running = false;
      if (timer !== null) clearTimeout(timer);
      await Promise.allSettled([...inflight]);
      const latencies = samples.map((s) => s.latencyMs);
      const errors = samples.filter((s) => !s.ok).length;
      const timeouts = samples.filter((s) => s.timedOut).length;
      return summarize(
        latencies,
        errors,
        timeouts,
        round2(maxTimerLagMs),
        missedScheduleCount,
        samples,
      );
    },
  };
}

export async function readServerBeacon(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  timeoutMs: number,
): Promise<{ readonly url: string; readonly pid: number }> {
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      const res = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("Timed out waiting for bench server beacon")), remaining);
        }),
      ]);
      if (res.done) break;
      buf += decoder.decode(res.value, { stream: true });
      const idx = buf.indexOf("\n");
      if (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.startsWith("{")) {
          const parsed: unknown = JSON.parse(line);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "type" in parsed &&
            "url" in parsed &&
            "pid" in parsed &&
            parsed.type === "bench_server_ready" &&
            typeof parsed.url === "string" &&
            parsed.url.length > 0 &&
            typeof parsed.pid === "number" &&
            Number.isFinite(parsed.pid)
          ) {
            return { url: parsed.url, pid: parsed.pid };
          }
        }
      }
    }
    throw new Error(`Bench server exited before ready beacon. Output: ${buf}`);
  } finally {
    reader.releaseLock();
  }
}
