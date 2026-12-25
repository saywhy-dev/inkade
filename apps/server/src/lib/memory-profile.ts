import { readFileSync } from "node:fs";
import os from "node:os";

/**
 * Single source of truth for runtime memory profiles (`auto | micro | standard | large`).
 *
 * Pure and side-effect free: detects container/host memory in strict priority order
 * (cgroup v2 `memory.max` -> cgroup v1 `memory.limit_in_bytes` -> `os.totalmem()`), fails closed
 * on invalid explicit/env profile names, and keeps full-speed JIT enabled across every profile.
 */

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

const MEMORY_PROFILES = ["micro", "standard", "large"] as const;
export type MemoryProfile = (typeof MEMORY_PROFILES)[number];

const MEMORY_PROFILE_INPUTS = ["auto", ...MEMORY_PROFILES] as const;
export type MemoryProfileInput = (typeof MEMORY_PROFILE_INPUTS)[number];

export type MemoryProfileSource =
  | "explicit"
  | "env"
  | "cgroup-v2"
  | "cgroup-v1"
  | "os-totalmem"
  | "fallback";

export const CGROUP_V2_MEMORY_MAX_PATH = "/sys/fs/cgroup/memory.max";
export const CGROUP_V1_MEMORY_LIMIT_PATH = "/sys/fs/cgroup/memory/memory.limit_in_bytes";

/** <= 1.5 GiB selects `micro`; >= 6 GiB selects `large`; values between select `standard`. */
export const MICRO_MEMORY_THRESHOLD_BYTES = 1536 * MIB;
export const LARGE_MEMORY_THRESHOLD_BYTES = 6 * GIB;

/**
 * Linux cgroup v1 reports unlimited memory with `PAGE_COUNTER_MAX` (~2^63 - 4096). Any value
 * at or above 1 PiB is treated as unlimited rather than a real container cap.
 */
const CGROUP_UNLIMITED_SENTINEL_BYTES = 1024n * 1024n * 1024n * 1024n * 1024n;
const DIGITS_ONLY_RE = /^\d+$/;

export interface MemoryProfileRecommendation {
  readonly profile: MemoryProfile;
  readonly useSmol: boolean;
  readonly recommendedBunFlags: readonly string[];
  /**
   * Full-speed DFG/FTL JIT stays enabled by default even on `micro`: disabling it caused
   * ~9-11x vector scan and ~1.5-3x parse regressions in Gate S0 benchmarks, so it is opt-in only.
   */
  readonly keepFullSpeedJit: true;
  readonly jitPolicy: "full-speed";
  readonly jitNote: string;
  readonly vectorIndexBudgetBytes: number;
  readonly centroidCacheMaxEntries: number;
  /** Hard cap for all compute jobs (interactive + background + export). */
  readonly maxConcurrentComputeTotal: number;
  /** Background/export compute cap (`LocalJobLoop` and remote workers consume only this). */
  readonly maxConcurrentBackgroundCompute: number;
  /** Slots physically reserved for interactive compute so foreground work never queues behind background. */
  readonly reservedInteractiveComputeSlots: number;
}

const FULL_SPEED_JIT_NOTE =
  "Full-speed DFG/FTL JIT stays enabled by default; disabling JIT is opt-in only due to severe scan/parse regressions.";

const MEMORY_PROFILE_RECOMMENDATIONS: Readonly<
  Record<MemoryProfile, MemoryProfileRecommendation>
> = {
  micro: {
    profile: "micro",
    useSmol: true,
    recommendedBunFlags: ["--smol"],
    keepFullSpeedJit: true,
    jitPolicy: "full-speed",
    jitNote: `${FULL_SPEED_JIT_NOTE} Micro defaults to --smol for tighter heap footprint.`,
    vectorIndexBudgetBytes: 64 * MIB,
    centroidCacheMaxEntries: 64,
    maxConcurrentComputeTotal: 1,
    maxConcurrentBackgroundCompute: 1,
    reservedInteractiveComputeSlots: 0,
  },
  standard: {
    profile: "standard",
    useSmol: false,
    recommendedBunFlags: [],
    keepFullSpeedJit: true,
    jitPolicy: "full-speed",
    jitNote: FULL_SPEED_JIT_NOTE,
    vectorIndexBudgetBytes: 256 * MIB,
    centroidCacheMaxEntries: 256,
    maxConcurrentComputeTotal: 2,
    maxConcurrentBackgroundCompute: 1,
    reservedInteractiveComputeSlots: 1,
  },
  large: {
    profile: "large",
    useSmol: false,
    recommendedBunFlags: [],
    keepFullSpeedJit: true,
    jitPolicy: "full-speed",
    jitNote: FULL_SPEED_JIT_NOTE,
    vectorIndexBudgetBytes: 1024 * MIB,
    centroidCacheMaxEntries: 1024,
    maxConcurrentComputeTotal: 4,
    maxConcurrentBackgroundCompute: 3,
    reservedInteractiveComputeSlots: 1,
  },
};

export interface ResolvedMemoryProfile extends MemoryProfileRecommendation {
  readonly source: MemoryProfileSource;
  readonly detectedBytes: number | null;
}

export interface ResolveMemoryProfileOptions {
  readonly profile?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly readTextFile?: ((path: string) => string | null) | undefined;
  readonly getTotalMemBytes?: (() => number) | undefined;
  readonly cgroupV2Path?: string | undefined;
  readonly cgroupV1Path?: string | undefined;
}

function isMemoryProfile(value: string): value is MemoryProfile {
  return (MEMORY_PROFILES as readonly string[]).includes(value);
}

function parseProfileInput(raw: string, label: string): MemoryProfileInput {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "auto") return "auto";
  if (isMemoryProfile(normalized)) return normalized;
  throw new Error(
    `Invalid ${label} "${raw}"; expected one of ${MEMORY_PROFILE_INPUTS.join(", ")}`,
  );
}

/**
 * Parses a cgroup v2 `memory.max` or cgroup v1 `memory.limit_in_bytes` payload.
 * Returns `null` for `"max"`, unlimited sentinels, empty strings, or invalid/non-positive values.
 */
export function parseCgroupMemoryLimitBytes(raw: string | null | undefined): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "max") return null;
  if (!DIGITS_ONLY_RE.test(trimmed)) return null;
  const parsed = BigInt(trimmed);
  if (parsed <= 0n || parsed >= CGROUP_UNLIMITED_SENTINEL_BYTES) return null;
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(parsed);
}

const EXPECTED_CGROUP_FS_ERRNOS = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "ENODEV",
  "EISDIR",
  "EINVAL",
]);

function isExpectedCgroupFsError(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("code" in err)) return false;
  const code = (err as { readonly code?: unknown }).code;
  return typeof code === "string" && EXPECTED_CGROUP_FS_ERRNOS.has(code);
}

function defaultReadTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (isExpectedCgroupFsError(err)) return null;
    throw err;
  }
}

export function selectMemoryProfileForBytes(bytes: number): MemoryProfile {
  if (!Number.isFinite(bytes) || bytes <= 0) return "micro";
  if (bytes <= MICRO_MEMORY_THRESHOLD_BYTES) return "micro";
  if (bytes >= LARGE_MEMORY_THRESHOLD_BYTES) return "large";
  return "standard";
}

function detectMemoryLimitBytes(options: {
  readonly readTextFile: (path: string) => string | null;
  readonly getTotalMemBytes: () => number;
  readonly cgroupV2Path: string;
  readonly cgroupV1Path: string;
}): { readonly source: "cgroup-v2" | "cgroup-v1" | "os-totalmem" | "fallback"; readonly bytes: number | null } {
  const cgroupV2Bytes = parseCgroupMemoryLimitBytes(options.readTextFile(options.cgroupV2Path));
  if (cgroupV2Bytes !== null) {
    return { source: "cgroup-v2", bytes: cgroupV2Bytes };
  }
  const cgroupV1Bytes = parseCgroupMemoryLimitBytes(options.readTextFile(options.cgroupV1Path));
  if (cgroupV1Bytes !== null) {
    return { source: "cgroup-v1", bytes: cgroupV1Bytes };
  }
  const hostBytes = options.getTotalMemBytes();
  if (Number.isFinite(hostBytes) && hostBytes > 0) {
    return { source: "os-totalmem", bytes: Math.floor(hostBytes) };
  }
  return { source: "fallback", bytes: null };
}

export function resolveMemoryProfile(
  options: ResolveMemoryProfileOptions = {},
): ResolvedMemoryProfile {
  if (options.profile !== undefined) {
    const parsed = parseProfileInput(options.profile, "memory profile");
    if (parsed !== "auto") {
      return {
        ...MEMORY_PROFILE_RECOMMENDATIONS[parsed],
        source: "explicit",
        detectedBytes: null,
      };
    }
  } else {
    const env = options.env ?? process.env;
    const rawEnv = env.INKADE_MEMORY_PROFILE;
    if (rawEnv !== undefined && rawEnv.trim().length > 0) {
      const parsed = parseProfileInput(rawEnv, "INKADE_MEMORY_PROFILE");
      if (parsed !== "auto") {
        return {
          ...MEMORY_PROFILE_RECOMMENDATIONS[parsed],
          source: "env",
          detectedBytes: null,
        };
      }
    }
  }

  const detected = detectMemoryLimitBytes({
    readTextFile: options.readTextFile ?? defaultReadTextFile,
    getTotalMemBytes: options.getTotalMemBytes ?? (() => os.totalmem()),
    cgroupV2Path: options.cgroupV2Path ?? CGROUP_V2_MEMORY_MAX_PATH,
    cgroupV1Path: options.cgroupV1Path ?? CGROUP_V1_MEMORY_LIMIT_PATH,
  });

  const profile =
    detected.bytes !== null ? selectMemoryProfileForBytes(detected.bytes) : "micro";

  return {
    ...MEMORY_PROFILE_RECOMMENDATIONS[profile],
    source: detected.source,
    detectedBytes: detected.bytes,
  };
}
