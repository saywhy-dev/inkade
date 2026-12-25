import { readFileSync } from "node:fs";
import { getTokenCountingMode } from "@inkade/core";
import type {
  MemoryDiagnosticsCachesSnapshot,
  MemoryDiagnosticsComputeSnapshot,
  ServerMemoryDiagnosticsSnapshot,
} from "@inkade/core/contracts";
import {
  CGROUP_V1_MEMORY_LIMIT_PATH,
  CGROUP_V2_MEMORY_MAX_PATH,
  parseCgroupMemoryLimitBytes,
  type ResolvedMemoryProfile,
} from "./memory-profile.ts";
import {
  FORBIDDEN_FALLBACK_KEYS,
  type ComputeRunnerDiagnostics,
} from "../services/compute/compute-job-runner.ts";

export type { ServerMemoryDiagnosticsSnapshot } from "@inkade/core/contracts";

export const PROC_SELF_STATUS_PATH = "/proc/self/status";
export const CGROUP_V2_MEMORY_CURRENT_PATH = "/sys/fs/cgroup/memory.current";
export const CGROUP_V2_MEMORY_PEAK_PATH = "/sys/fs/cgroup/memory.peak";
export const CGROUP_V1_MEMORY_USAGE_PATH = "/sys/fs/cgroup/memory/memory.usage_in_bytes";
export const CGROUP_V1_MEMORY_MAX_USAGE_PATH = "/sys/fs/cgroup/memory/memory.max_usage_in_bytes";

const BYTES_PER_MIB = 1024 * 1024;
const RSS_ANON_RE = /^RssAnon:[ \t]*(\d+)[ \t]*kB[ \t]*$/m;
const DIGITS_ONLY_RE = /^\d+$/;

const EXPECTED_PROC_AND_CGROUP_ERRNOS = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "ENODEV",
  "EISDIR",
  "EINVAL",
  "ENOTDIR",
]);

function isExpectedFsError(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("code" in err)) return false;
  const code = (err as { readonly code?: unknown }).code;
  return typeof code === "string" && EXPECTED_PROC_AND_CGROUP_ERRNOS.has(code);
}

function defaultReadTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (isExpectedFsError(err)) return null;
    throw err;
  }
}

/**
 * Parses Linux `/proc/self/status` `RssAnon:` (reported in KiB) into bytes.
 * Returns `null` when absent, empty, malformed, or unsafe as a JS integer.
 */
export function parseProcRssAnonBytes(raw: string | null | undefined): number | null {
  if (typeof raw !== "string") return null;
  const match = RSS_ANON_RE.exec(raw);
  const digits = match?.[1];
  if (digits === undefined) return null;
  const parsedKb = BigInt(digits);
  const bytes = parsedKb * 1024n;
  if (bytes > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(bytes);
}

/**
 * Parses cgroup v2 `memory.current` / `memory.peak` or cgroup v1 `memory.usage_in_bytes` /
 * `memory.max_usage_in_bytes` into non-negative integer bytes.
 */
export function parseCgroupMemoryUsageBytes(raw: string | null | undefined): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "max") return null;
  if (!DIGITS_ONLY_RE.test(trimmed)) return null;
  const parsed = BigInt(trimmed);
  if (parsed < 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(parsed);
}

function bytesToMb(bytes: number): number {
  return Number((bytes / BYTES_PER_MIB).toFixed(2));
}

export interface MemoryDiagnosticsVectorIndexSource {
  readonly getStats?: () => {
    readonly slots: number;
    readonly chunks: number;
    readonly estBytes: number;
    readonly maxBytes: number;
    readonly degradedCount: number;
  };
}

export interface MemoryDiagnosticsSemanticSearchSource {
  readonly getCacheDiagnostics?: () => {
    readonly centroidCacheEntries?: number | undefined;
    readonly centroidCacheBytes?: number | undefined;
  };
  readonly vectorIndex?: MemoryDiagnosticsVectorIndexSource | undefined;
}

export interface CollectMemoryDiagnosticsDeps {
  readonly memoryProfile: ResolvedMemoryProfile;
  readonly computeJobRunner: {
    readonly getDiagnostics: () => ComputeRunnerDiagnostics;
  };
  readonly semanticSearch?: MemoryDiagnosticsSemanticSearchSource | undefined;
  readonly readTextFile?: ((path: string) => string | null) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly getMemoryUsage?: (() => NodeJS.MemoryUsage) | undefined;
  readonly getRssBytes?: (() => number) | undefined;
  readonly getUptimeSec?: (() => number) | undefined;
  readonly getTokenCountingMode?: (() => "estimate" | "bpe") | undefined;
  readonly execArgv?: readonly string[] | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly procStatusPath?: string | undefined;
  readonly cgroupV2CurrentPath?: string | undefined;
  readonly cgroupV2PeakPath?: string | undefined;
  readonly cgroupV2MaxPath?: string | undefined;
  readonly cgroupV1UsagePath?: string | undefined;
  readonly cgroupV1MaxUsagePath?: string | undefined;
  readonly cgroupV1LimitPath?: string | undefined;
}

function sanitizeComputeDiagnostics(raw: ComputeRunnerDiagnostics): MemoryDiagnosticsComputeSnapshot {
  const fallbackReasons: Record<string, number> = {};
  for (const [key, count] of Object.entries(raw.fallbackReasons)) {
    if (!FORBIDDEN_FALLBACK_KEYS.has(key)) {
      fallbackReasons[key] = count;
    }
  }
  return {
    active: raw.active,
    activeByPriority: { ...raw.activeByPriority },
    queueDepth: raw.queueDepth,
    queueDepthByPriority: { ...raw.queueDepthByPriority },
    maxConcurrentComputeTotal: raw.maxConcurrentComputeTotal,
    reservedInteractiveComputeSlots: raw.reservedInteractiveComputeSlots,
    maxConcurrentBackgroundCompute: raw.maxConcurrentBackgroundCompute,
    queueWaitMs: { ...raw.queueWaitMs },
    busyRejections: raw.busyRejections,
    tasksByKind: {
      pdf: { ...raw.tasksByKind.pdf },
      parse: { ...raw.tasksByKind.parse },
      export: { ...raw.tasksByKind.export },
    },
    outcomes: { ...raw.outcomes },
    lastFallbackReason: raw.lastFallbackReason,
    fallbackReasons,
    kills: raw.kills,
    last5PeaksMb: [...raw.last5PeaksMb],
    // Deliberately omit `raw.staging.dir` so host absolute paths are never exposed.
    staging: {
      lastCleanupAt: raw.staging.lastCleanupAt,
      lastCleanupMs: raw.staging.lastCleanupMs,
      lastCleanupRemoved: raw.staging.lastCleanupRemoved,
    },
  };
}

function collectCacheDiagnostics(
  semanticSearch: MemoryDiagnosticsSemanticSearchSource | undefined,
): MemoryDiagnosticsCachesSnapshot | undefined {
  if (!semanticSearch) return undefined;
  const centroidStats = semanticSearch.getCacheDiagnostics?.();
  const vectorStats = semanticSearch.vectorIndex?.getStats?.();
  if (!centroidStats && !vectorStats) return undefined;
  return {
    ...(centroidStats?.centroidCacheEntries !== undefined
      ? { centroidCacheEntries: centroidStats.centroidCacheEntries }
      : {}),
    ...(centroidStats?.centroidCacheBytes !== undefined
      ? { centroidCacheBytes: centroidStats.centroidCacheBytes }
      : {}),
    ...(vectorStats !== undefined
      ? {
          vectorIndexSlots: vectorStats.slots,
          vectorIndexChunks: vectorStats.chunks,
          vectorIndexEstBytes: vectorStats.estBytes,
          vectorIndexMaxBytes: vectorStats.maxBytes,
          vectorIndexDegradedCount: vectorStats.degradedCount,
        }
      : {}),
  };
}

/**
 * Collects a zero-GC, zero-SQLite-I/O memory and compute diagnostics snapshot.
 * Never returns raw host filesystem paths (e.g. `compute.staging.dir` is omitted).
 */
export function collectMemoryDiagnostics(
  deps: CollectMemoryDiagnosticsDeps,
): ServerMemoryDiagnosticsSnapshot {
  const readTextFile = deps.readTextFile ?? defaultReadTextFile;
  const platform = deps.platform ?? process.platform;
  const usage = (deps.getMemoryUsage ?? (() => process.memoryUsage()))();
  const rssBytes = deps.getRssBytes ? deps.getRssBytes() : usage.rss;
  const uptimeSec = Number(Math.max(0, (deps.getUptimeSec ?? (() => process.uptime()))()).toFixed(2));
  const execArgv = deps.execArgv ?? process.execArgv;
  const tokenCountingMode = (deps.getTokenCountingMode ?? getTokenCountingMode)();

  const anonBytes =
    platform === "linux"
      ? parseProcRssAnonBytes(readTextFile(deps.procStatusPath ?? PROC_SELF_STATUS_PATH))
      : null;

  const memoryCurrentBytes =
    parseCgroupMemoryUsageBytes(
      readTextFile(deps.cgroupV2CurrentPath ?? CGROUP_V2_MEMORY_CURRENT_PATH),
    ) ??
    parseCgroupMemoryUsageBytes(
      readTextFile(deps.cgroupV1UsagePath ?? CGROUP_V1_MEMORY_USAGE_PATH),
    );

  const memoryPeakBytes =
    parseCgroupMemoryUsageBytes(
      readTextFile(deps.cgroupV2PeakPath ?? CGROUP_V2_MEMORY_PEAK_PATH),
    ) ??
    parseCgroupMemoryUsageBytes(
      readTextFile(deps.cgroupV1MaxUsagePath ?? CGROUP_V1_MEMORY_MAX_USAGE_PATH),
    );

  const memoryLimitBytes =
    parseCgroupMemoryLimitBytes(readTextFile(deps.cgroupV2MaxPath ?? CGROUP_V2_MEMORY_MAX_PATH)) ??
    parseCgroupMemoryLimitBytes(
      readTextFile(deps.cgroupV1LimitPath ?? CGROUP_V1_MEMORY_LIMIT_PATH),
    );

  const caches = collectCacheDiagnostics(deps.semanticSearch);
  return {
    collectedAt: (deps.nowIso ?? (() => new Date().toISOString()))(),
    process: {
      rssBytes,
      anonBytes,
      heapUsedBytes: usage.heapUsed,
      heapTotalBytes: usage.heapTotal,
      externalBytes: usage.external,
      arrayBuffersBytes: usage.arrayBuffers,
      uptimeSec,
    },
    cgroup: {
      memoryCurrentBytes,
      memoryPeakBytes,
      memoryLimitBytes,
    },
    runtime: {
      memoryProfile: {
        profile: deps.memoryProfile.profile,
        source: deps.memoryProfile.source,
        detectedBytes: deps.memoryProfile.detectedBytes,
        useSmol: deps.memoryProfile.useSmol,
        hasSmolFlag: execArgv.includes("--smol"),
      },
      tokenCountingMode,
    },
    compute: sanitizeComputeDiagnostics(deps.computeJobRunner.getDiagnostics()),
    ...(caches !== undefined ? { caches } : {}),
  };
}

export interface MemoryDiagnosticsLogSummary {
  readonly rssMb: number;
  readonly anonMb: number | null;
  readonly cgroupPeakMb: number | null;
  readonly compute: {
    readonly tasksByKind: MemoryDiagnosticsComputeSnapshot["tasksByKind"];
    readonly outcomes: MemoryDiagnosticsComputeSnapshot["outcomes"];
  };
}

/** Projects a diagnostics snapshot into the compact summary emitted on startup and shutdown. */
export function formatMemoryDiagnosticsLogSummary(
  snapshot: ServerMemoryDiagnosticsSnapshot,
): MemoryDiagnosticsLogSummary {
  return {
    rssMb: bytesToMb(snapshot.process.rssBytes),
    anonMb: snapshot.process.anonBytes === null ? null : bytesToMb(snapshot.process.anonBytes),
    cgroupPeakMb:
      snapshot.cgroup.memoryPeakBytes === null
        ? null
        : bytesToMb(snapshot.cgroup.memoryPeakBytes),
    compute: {
      tasksByKind: snapshot.compute.tasksByKind,
      outcomes: snapshot.compute.outcomes,
    },
  };
}
