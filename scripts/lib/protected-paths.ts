/**
 * Protected governance path tiers.
 *
 * Pure-data arrays are parsed statically by `scripts/lib/ratchet-config-lock.ts` so Tier G1
 * and Tier G2 coverage can only grow. Keep these arrays literal (no computed expressions).
 */
export const TIER_G1_EXACT_FILES = [
  ".dependency-cruiser.cjs",
  ".github/CODEOWNERS",
  "apps/mobile/scripts/verify-native-plugins.ts",
  "eslint.config.mjs",
  "knip.json",
  "tsconfig.base.json",
] as const;

export const TIER_G1_PREFIXES = [
  ".agents/skills/verify-sync-protocol/spec/",
  ".eslint-suppressions/",
  ".github/workflows/",
  "packages/core/src/contracts/parity/",
  "scripts/check-",
  "scripts/eslint-plugins/",
  "scripts/lib/",
  "scripts/run-",
] as const;

export const TIER_G2_EXACT_FILES = [
  "packages/db/drizzle/0000_enterprise_kernel.sql",
  "packages/db/drizzle/0001_fts5.sql",
  "packages/db/drizzle/0002_index_jobs.sql",
  "packages/db/drizzle/meta/0000_snapshot.json",
] as const;

export type ProtectedTier = "tier-g1" | "tier-g2";
export type GovernanceMode = "local" | "pull_request" | "push" | "other";
export type TaskKind = "feature" | "refactor" | "coverage" | "governance";

/** Classifies a repo-relative POSIX path into Tier G1, Tier G2, or unprotected. */
export function classifyProtectedPath(relPath: string): ProtectedTier | null {
  const norm = relPath.replaceAll("\\", "/").replace(/^\.?\//, "");
  for (const exact of TIER_G2_EXACT_FILES) {
    if (norm === exact) return "tier-g2";
  }
  for (const exact of TIER_G1_EXACT_FILES) {
    if (norm === exact) return "tier-g1";
  }
  for (const prefix of TIER_G1_PREFIXES) {
    if (norm.startsWith(prefix)) return "tier-g1";
  }
  return null;
}
