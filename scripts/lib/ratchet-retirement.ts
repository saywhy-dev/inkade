import { posix } from "node:path";

export interface RetiredCoreClaim {
  readonly retiredFile: string;
  readonly coreReplacementFiles: readonly string[];
}

export interface ActiveCoverageReplacement {
  readonly prefix: string;
  readonly entry: Record<string, unknown>;
}

/** Normalizes a mutation target path via POSIX normalization (`\\`, `./`, `//`, `..`). */
export function normalizeMutationFileKey(file: unknown): unknown {
  if (typeof file !== "string") return file;
  return posix.normalize(file.replace(/\\/g, "/")).replace(/^\.\//, "");
}

/** Normalizes a coverage bucket prefix via POSIX normalization while preserving non-empty trailing `/`. */
export function normalizeCoveragePrefixKey(prefix: unknown): unknown {
  if (typeof prefix !== "string" || prefix.trim().length === 0) return prefix;
  return posix.normalize(prefix.replace(/\\/g, "/")).replace(/^\.\//, "");
}

/** Indexes coverage entries by normalized prefix and records duplicate violations fail-closed. */
export function indexCoverageBuckets(
  cur: readonly unknown[],
  label: string,
  configFile: string,
  configName: string,
  violations: string[],
): Map<unknown, Record<string, unknown>> {
  const current = new Map<unknown, Record<string, unknown>>();
  for (const entry of cur) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const prefixKey = normalizeCoveragePrefixKey(record.prefix);
    if (typeof prefixKey === "string" && current.has(prefixKey)) {
      violations.push(
        `[${label}] coverage bucket "${prefixKey}" is duplicated in ${configName} (${configFile}).`,
      );
      continue;
    }
    current.set(prefixKey, record);
  }
  return current;
}

function collectStringEntries(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/**
 * Ensures every `requireInstrumentedFiles` entry declared by a retired coverage bucket (either
 * in the base snapshot or the retired current entry) is still guarded by at least one active
 * `replacedBy` bucket, or has been physically deleted from disk. When `fileExists` is omitted,
 * the check fails closed and requires explicit preservation in a `replacedBy` bucket.
 */
export function validateRetiredCoverageRequiredFiles(params: {
  readonly prefix: unknown;
  readonly baseEntry: Record<string, unknown> | undefined;
  readonly nextEntry: Record<string, unknown>;
  readonly activeReplacements: readonly ActiveCoverageReplacement[];
  readonly fileExists?: ((relPath: string) => boolean) | undefined;
  readonly label: string;
  readonly violations: string[];
}): void {
  if (params.activeReplacements.length === 0) return;

  const retiredRequired = new Set<string>([
    ...collectStringEntries(params.nextEntry.requireInstrumentedFiles),
    ...collectStringEntries(params.baseEntry?.requireInstrumentedFiles),
  ]);
  if (retiredRequired.size === 0) return;

  const replacementRequired = new Set<string>();
  for (const replacement of params.activeReplacements) {
    for (const file of collectStringEntries(replacement.entry.requireInstrumentedFiles)) {
      replacementRequired.add(file);
    }
  }

  const replacementLabels = params.activeReplacements.map((r) => r.prefix).join(", ");
  for (const file of [...retiredRequired].sort()) {
    if (replacementRequired.has(file)) continue;
    if (params.fileExists !== undefined && !params.fileExists(file)) continue;
    params.violations.push(
      `[${params.label}] retired coverage "${String(params.prefix)}" requireInstrumentedFiles "${file}" is not preserved in any replacedBy bucket (${replacementLabels}) and is not deleted on disk.`,
    );
  }
}

/**
 * Rejects many-to-one collapse of multiple retired `core` mutation targets onto a smaller set
 * of active `core` replacements using bipartite matching (each retired core target must map to
 * a distinct active core replacement file).
 */
export function validateNoRetiredCoreTargetCollisions(
  claims: readonly RetiredCoreClaim[],
  label: string,
  violations: string[],
): void {
  const activeClaims = claims.filter((claim) => claim.coreReplacementFiles.length > 0);
  if (activeClaims.length <= 1) return;

  const ownerByReplacement = new Map<string, number>();
  const tryAssign = (claimIdx: number, visited: Set<string>): boolean => {
    const claim = activeClaims[claimIdx];
    if (!claim) return false;
    for (const target of claim.coreReplacementFiles) {
      if (visited.has(target)) continue;
      visited.add(target);
      const prevOwner = ownerByReplacement.get(target);
      if (prevOwner === undefined || tryAssign(prevOwner, visited)) {
        ownerByReplacement.set(target, claimIdx);
        return true;
      }
    }
    return false;
  };

  const unmatched: RetiredCoreClaim[] = [];
  for (let i = 0; i < activeClaims.length; i += 1) {
    if (!tryAssign(i, new Set())) {
      unmatched.push(activeClaims[i]!);
    }
  }

  for (const claim of unmatched) {
    const targetSet = new Set(claim.coreReplacementFiles);
    const peers = activeClaims
      .filter(
        (other) =>
          other.retiredFile !== claim.retiredFile &&
          other.coreReplacementFiles.some((file) => targetSet.has(file)),
      )
      .map((other) => other.retiredFile);
    violations.push(
      `[${label}] retired core mutation target "${claim.retiredFile}" reuses active core replacement(s) [${claim.coreReplacementFiles.join(", ")}] shared with [${peers.join(", ")}] without distinct replacement files.`,
    );
  }
}
