import { tokenizeForFtsIndex } from "@inkade/core/worker-safe";
import { resolveMemoryProfile, type MemoryProfile } from "./lib/memory-profile.ts";
import { createServerLogger } from "./logger.ts";
import { WORKER_TASK_KINDS, type WorkerJobType } from "./services/worker/task-kinds-pure.ts";
import { MIN_WORKER_SECRET_LENGTH } from "./services/worker/worker-mode.ts";
import { RemoteWorkerClient } from "./services/worker/remote-worker-client.ts";
import { normalizeWorkerApiBaseUrl } from "./services/worker/worker-api-url.ts";
import {
  createRemoteWorkerRunner,
  type RemoteWorkerRunner,
} from "./services/worker/remote-worker-runner.ts";
import { extractPdfTaskResult } from "./services/worker/task-executors-pdf.ts";

/**
 * `inkade-worker` process entry: one stateless compute replica.
 *
 * It parses the worker environment, builds a Fetch-only API client and runs the generic
 * `RemoteWorkerRunner`. It never opens SQLite, never listens on a port, and never holds AI/S3
 * credentials — the API remains the only stateful writer.
 */

const DEFAULT_LEASE_MS = 30_000;
const MIN_LEASE_MS = 10_000;
const MAX_LEASE_MS = 300_000;
const MAX_CLAIM_WAIT_MS = 15_000;
const MAX_WORKER_ID_LENGTH = 128;
const MIN_WORKER_MAX_RSS_MB = 128;
const MAX_WORKER_MAX_RSS_MB = 65_536;
const WORKER_MAX_RSS_MB_BY_PROFILE: Readonly<Record<MemoryProfile, number>> = {
  micro: 512,
  standard: 768,
  large: 1536,
};

export interface WorkerBootstrapConfig {
  readonly apiBaseUrl: string;
  readonly secret: string;
  readonly workerId: string;
  readonly kinds: readonly WorkerJobType[];
  readonly leaseMs: number;
  readonly claimWaitMs: number;
  readonly memoryProfile: MemoryProfile;
  readonly maxConcurrentBackgroundCompute: number;
  readonly maxRssMb: number | null;
}

function parseWorkerMaxRssMb(
  raw: string | undefined,
  profile: MemoryProfile,
): number | null {
  const trimmed = raw?.trim();
  if (!trimmed) return WORKER_MAX_RSS_MB_BY_PROFILE[profile];
  if (trimmed === "0") return null;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `INKADE_WORKER_MAX_RSS_MB must be 0 or an integer between ${MIN_WORKER_MAX_RSS_MB} and ${MAX_WORKER_MAX_RSS_MB}, got "${trimmed}"`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < MIN_WORKER_MAX_RSS_MB || parsed > MAX_WORKER_MAX_RSS_MB) {
    throw new Error(
      `INKADE_WORKER_MAX_RSS_MB must be 0 or an integer between ${MIN_WORKER_MAX_RSS_MB} and ${MAX_WORKER_MAX_RSS_MB}, got "${trimmed}"`,
    );
  }
  return parsed;
}

function parseBoundedInteger(
  raw: string | undefined,
  label: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}, got "${trimmed}"`);
  }
  return parsed;
}

function parseKinds(raw: string | undefined): readonly WorkerJobType[] {
  const trimmed = raw?.trim();
  if (!trimmed) return WORKER_TASK_KINDS;
  const requested = trimmed
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const kinds: WorkerJobType[] = [];
  for (const entry of requested) {
    const kind = WORKER_TASK_KINDS.find((candidate) => candidate === entry);
    if (kind === undefined) {
      throw new Error(
        `INKADE_WORKER_KINDS contains unknown kind "${entry}"; expected ${WORKER_TASK_KINDS.join(", ")}`,
      );
    }
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return kinds.length > 0 ? kinds : WORKER_TASK_KINDS;
}

/** Fails closed on a missing/short secret, an invalid URL or an unknown kind. */
export function resolveWorkerBootstrapConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerBootstrapConfig {
  const apiBaseUrl = env.INKADE_API_BASE_URL?.trim();
  if (!apiBaseUrl) {
    throw new Error("INKADE_API_BASE_URL is required for the standalone worker");
  }
  // Rejects credentials, query strings and fragments: this value reaches logs and error text.
  const normalizedApiBaseUrl = normalizeWorkerApiBaseUrl(apiBaseUrl);
  const secret = env.INKADE_WORKER_SECRET?.trim();
  if (secret === undefined || secret.length < MIN_WORKER_SECRET_LENGTH) {
    throw new Error(
      `INKADE_WORKER_SECRET must be at least ${MIN_WORKER_SECRET_LENGTH} characters for the standalone worker`,
    );
  }
  const workerId = env.INKADE_WORKER_ID?.trim() || `worker-${process.pid}`;
  if (workerId.length > MAX_WORKER_ID_LENGTH) {
    throw new Error(`INKADE_WORKER_ID must be at most ${MAX_WORKER_ID_LENGTH} characters`);
  }
  const resolvedMemoryProfile = resolveMemoryProfile({ env });
  return {
    apiBaseUrl: normalizedApiBaseUrl,
    secret,
    workerId,
    kinds: parseKinds(env.INKADE_WORKER_KINDS),
    leaseMs: parseBoundedInteger(
      env.INKADE_WORKER_LEASE_MS,
      "INKADE_WORKER_LEASE_MS",
      DEFAULT_LEASE_MS,
      MIN_LEASE_MS,
      MAX_LEASE_MS,
    ),
    claimWaitMs: parseBoundedInteger(
      env.INKADE_WORKER_CLAIM_WAIT_MS,
      "INKADE_WORKER_CLAIM_WAIT_MS",
      MAX_CLAIM_WAIT_MS,
      0,
      MAX_CLAIM_WAIT_MS,
    ),
    memoryProfile: resolvedMemoryProfile.profile,
    maxConcurrentBackgroundCompute: resolvedMemoryProfile.maxConcurrentBackgroundCompute,
    maxRssMb: parseWorkerMaxRssMb(env.INKADE_WORKER_MAX_RSS_MB, resolvedMemoryProfile.profile),
  };
}

function createRunnerFromConfig(
  config: WorkerBootstrapConfig,
  logger: ReturnType<typeof createServerLogger>,
): RemoteWorkerRunner {
  const client = new RemoteWorkerClient({
    baseUrl: config.apiBaseUrl,
    secret: config.secret,
    workerId: config.workerId,
  });
  return createRemoteWorkerRunner({
    client,
    kinds: config.kinds,
    leaseMs: config.leaseMs,
    claimWaitMs: config.claimWaitMs,
    maxConcurrentBackgroundCompute: config.maxConcurrentBackgroundCompute,
    maxRssMb: config.maxRssMb,
    logger,
    deps: {
      // The worker process is dedicated compute: no Bun Worker thread is needed to stay responsive.
      extractPdf: (bytes, options) => extractPdfTaskResult(bytes, options),
      tokenizeFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)),
    },
  });
}

async function main(): Promise<void> {
  const logger = createServerLogger();
  const config = resolveWorkerBootstrapConfig();
  const runner = createRunnerFromConfig(config, logger);
  logger.info(
    {
      workerId: config.workerId,
      apiBaseUrl: config.apiBaseUrl,
      kinds: config.kinds,
      leaseMs: config.leaseMs,
      claimWaitMs: config.claimWaitMs,
      memoryProfile: config.memoryProfile,
      maxConcurrentBackgroundCompute: config.maxConcurrentBackgroundCompute,
      maxRssMb: config.maxRssMb,
    },
    "inkade-worker starting",
  );

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal, stats: runner.getStats() }, "inkade-worker shutting down");
    try {
      await runner.stop();
    } catch (err) {
      logger.warn({ err }, "inkade-worker shutdown failed");
    }
    process.exit(0);
  };
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  runner.start();
  await runner.waitForCompletion();
  if (!stopping) {
    stopping = true;
    logger.info(
      {
        stats: runner.getStats(),
        memoryProfile: config.memoryProfile,
        maxRssMb: config.maxRssMb,
      },
      "inkade-worker drained cleanly for restart",
    );
    process.exit(0);
  }
}

if (import.meta.main) {
  await main();
}
