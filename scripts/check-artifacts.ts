import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { join, relative, resolve } from "node:path";
import { ignoreExpectedError } from "../packages/core/src/errors.ts";
import {
  auditBundleDirectoryParity,
  buildBundleDirectoryManifest,
  sha256Hex,
  type BundleFileDigest,
} from "../apps/mobile/scripts/mobile-editor-bundle-contract.ts";
import {
  runCommandStep,
  type CommandResult,
  type CommandSpec,
  REPO_ROOT,
} from "./lib/exec-parallel.ts";

export interface ArtifactCheckPlan {
  readonly label: string;
  readonly kind: "verify" | "skip";
  readonly cmd?: readonly string[];
  readonly reason?: string;
}

export interface ArtifactManifestEntry {
  readonly id: string;
  readonly path: string;
  readonly critical: string;
  readonly verifyLabel?: string;
  readonly verifyCmd?: readonly string[];
}

/**
 * All seven distribution artifacts Inkade ships. Presence is discovered from `path`;
 * `critical` is the file whose mtime represents freshness of that artifact.
 */
export const ARTIFACT_MANIFEST: readonly ArtifactManifestEntry[] = [
  {
    id: "web-dist",
    path: "apps/web/dist",
    critical: "apps/web/dist/index.html",
    verifyLabel: "verify:web-bundle-budget",
    verifyCmd: ["bun", "run", "scripts/check-web-bundle-budget.ts"],
  },
  {
    id: "clipper-dist",
    path: "apps/clipper/dist",
    critical: "apps/clipper/dist/manifest.json",
    verifyLabel: "verify:clipper-bundles",
    verifyCmd: ["bun", "run", "apps/clipper/scripts/verify-bundles.ts"],
  },
  {
    id: "cli-dist",
    path: "packages/cli/dist",
    critical: "packages/cli/dist/inkade-bridge.mjs",
  },
  {
    id: "ade-plugins",
    path: "dist/ade-plugins",
    critical: "dist/ade-plugins",
  },
  {
    id: "mobile-editor-dist",
    path: "apps/mobile/assets/web-dist",
    critical: "apps/mobile/assets/web-dist/index.html",
    verifyLabel: "verify:mobile-editor (assets)",
    verifyCmd: [
      "bun",
      "run",
      "apps/mobile/scripts/verify-mobile-editor-bundle.ts",
      "--target",
      "assets",
    ],
  },
  {
    id: "mobile-release-apk",
    path: "apps/mobile/android/app/build/outputs/apk/release",
    critical: "apps/mobile/android/app/build/outputs/apk/release",
  },
  {
    id: "desktop-tauri-target",
    path: "apps/desktop/src-tauri/target",
    critical: "apps/desktop/src-tauri/target",
  },
] as const;

export type ArtifactFreshnessStatus = "fresh" | "partially-stale" | "stale" | "unbuilt";

export interface ArtifactFreshness {
  readonly id: string;
  readonly status: ArtifactFreshnessStatus;
  readonly detail: string;
  /** Output files in the artifact root (0 for single-file artifacts). */
  readonly fileCount: number;
  /** Files older than the newest source commit — the DEF-19 blind spot. */
  readonly staleFiles: number;
}

export interface ArtifactHashAudit {
  readonly passed: boolean;
  readonly errors: readonly string[];
  readonly checked: number;
}

function newestSourceCommitMs(repoRoot: string): number {
  try {
    const output = execFileSync("git", ["log", "-1", "--format=%cI"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const parsed = Date.parse(output);
    return Number.isFinite(parsed) ? parsed : 0;
  } catch (err) {
    ignoreExpectedError(err, "unsupported_platform");
    return 0;
  }
}

const IGNORED_ARTIFACT_SCAN_DIRS = new Set([
  "deps",
  "build",
  "incremental",
  ".fingerprint",
  "examples",
  "node_modules",
]);

export interface DirectoryOutputStats {
  /** Newest output file mtime. */
  readonly newestMs: number;
  /** Oldest output file mtime — a partially rebuilt directory keeps a stale one. */
  readonly oldestMs: number;
  readonly fileCount: number;
  readonly oldestFile: string | null;
  /** Files whose mtime predates the supplied cutoff (0 cutoff reports 0). */
  readonly staleFiles: number;
}

/**
 * DEF-19: freshness of a directory artifact must be judged by its *oldest* output file, not only
 * by the single newest one. Using the newest file let a partially rebuilt directory (one fresh
 * index.html plus ten stale chunks) pass as "fresh".
 */
export function scanDirectoryOutputs(
  dir: string,
  maxDepth: number,
  cutoffMs = 0,
): DirectoryOutputStats {
  let newest = 0;
  let oldest = 0;
  let fileCount = 0;
  let staleFiles = 0;
  let oldestFile: string | null = null;
  const walk = (current: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      // intentional-fallback: skip unreadable or transient artifact directory
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && IGNORED_ARTIFACT_SCAN_DIRS.has(entry.name)) continue;
      const fullPath = join(current, entry.name);
      try {
        const st = statSync(fullPath);
        if (st.isFile()) {
          fileCount += 1;
          if (st.mtimeMs > newest) newest = st.mtimeMs;
          if (cutoffMs > 0 && st.mtimeMs < cutoffMs) staleFiles += 1;
          if (oldest === 0 || st.mtimeMs < oldest) {
            oldest = st.mtimeMs;
            oldestFile = fullPath;
          }
        } else if (st.isDirectory() && depth < maxDepth) {
          walk(fullPath, depth + 1);
        }
      } catch {
        // intentional-fallback: skip transient or unreadable build entries
      }
    }
  };
  walk(dir, 0);
  return { newestMs: newest, oldestMs: oldest, fileCount, oldestFile, staleFiles };
}

/**
 * Freshness is judged over the whole artifact root directory (all files), falling back to the
 * declared critical file when the root is a single file. A partially rebuilt directory keeps an
 * old file, so the oldest output decides — never the newest one alone (DEF-19).
 */
function artifactFreshnessScope(
  repoRoot: string,
  entry: ArtifactManifestEntry,
  cutoffMs: number,
): { readonly path: string; readonly ms: number; readonly stats: DirectoryOutputStats | null } {
  const artifactPath = resolve(repoRoot, entry.path);
  const critical = resolve(repoRoot, entry.critical);
  const artifactStat = statSyncSafe(artifactPath);
  if (artifactStat?.isDirectory()) {
    const stats = scanDirectoryOutputs(artifactPath, 6, cutoffMs);
    if (stats.oldestMs > 0) return { path: entry.path, ms: stats.oldestMs, stats };
  }
  const criticalStat = statSyncSafe(critical);
  if (!criticalStat) return { path: entry.critical, ms: 0, stats: null };
  if (criticalStat.isDirectory()) {
    const stats = scanDirectoryOutputs(critical, 6, cutoffMs);
    return {
      path: entry.critical,
      ms: stats.oldestMs > 0 ? stats.oldestMs : criticalStat.mtimeMs,
      stats,
    };
  }
  return { path: entry.critical, ms: criticalStat.mtimeMs, stats: null };
}

/**
 * Compare each artifact's critical output mtime against the latest source commit time.
 * `unbuilt` means the declared critical path does not exist; `stale` means it predates source.
 */
export function auditArtifactFreshness(
  repoRoot: string = REPO_ROOT,
  nowMs: number = Date.now(),
): readonly ArtifactFreshness[] {
  const sourceCommitMs = newestSourceCommitMs(repoRoot);
  return ARTIFACT_MANIFEST.map((entry) => {
    const critical = resolve(repoRoot, entry.critical);
    if (!existsSync(critical)) {
      return {
        id: entry.id,
        status: "unbuilt",
        detail: `${entry.critical} missing`,
        fileCount: 0,
        staleFiles: 0,
      };
    }
    const scope = artifactFreshnessScope(repoRoot, entry, sourceCommitMs);
    if (scope.ms === 0) {
      return {
        id: entry.id,
        status: "unbuilt",
        detail: `${entry.critical} unreadable`,
        fileCount: 0,
        staleFiles: 0,
      };
    }
    const fileCount = scope.stats?.fileCount ?? 0;
    const newestMs = scope.stats?.newestMs ?? scope.ms;
    const singleFileIsStale = sourceCommitMs > 0 && scope.ms < sourceCommitMs;
    const staleFiles = scope.stats?.staleFiles ?? (singleFileIsStale ? 1 : 0);
    let scopeLabel = `${scope.path} mtime ${new Date(scope.ms).toISOString()}`;
    if (scope.stats) {
      scopeLabel =
        `${scope.path} ${fileCount} file(s), newest ${new Date(newestMs).toISOString()}, ` +
        `oldest ${new Date(scope.ms).toISOString()}`;
    }

    if (newestMs > nowMs + 60_000) {
      return {
        id: entry.id,
        status: "stale",
        detail: `${scope.path} mtime is in the future`,
        fileCount,
        staleFiles,
      };
    }
    if (sourceCommitMs > 0 && newestMs < sourceCommitMs) {
      return {
        id: entry.id,
        status: "stale",
        detail: `${scopeLabel} < source commit ${new Date(sourceCommitMs).toISOString()} (nothing rebuilt)`,
        fileCount,
        staleFiles,
      };
    }
    if (staleFiles > 0) {
      return {
        id: entry.id,
        status: "partially-stale",
        detail: `${staleFiles}/${fileCount} file(s) predate source commit ${new Date(sourceCommitMs).toISOString()} (${scopeLabel})`,
        fileCount,
        staleFiles,
      };
    }
    return {
      id: entry.id,
      status: "fresh",
      detail: `${critical} present (${scopeLabel})`,
      fileCount,
      staleFiles,
    };
  });
}

function statSyncSafe(path: string): Stats | null {
  try {
    return statSync(path);
  } catch (err) {
    ignoreExpectedError(err, "not_found");
    return null;
  }
}

function listBridgeFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.name === "inkade-bridge.mjs") out.push(full);
    }
  };
  walk(root);
  return out.sort();
}

/**
 * Permanent fix for W6-01: every embedded bridge inside dist/ade-plugins must be
 * byte-identical to the canonical CLI bundle packages/cli/dist/inkade-bridge.mjs.
 */
export function auditAdePluginsCliParity(repoRoot: string = REPO_ROOT): ArtifactHashAudit {
  const cliBundle = resolve(repoRoot, "packages/cli/dist/inkade-bridge.mjs");
  const pluginsRoot = resolve(repoRoot, "dist/ade-plugins");
  if (!existsSync(cliBundle) || !existsSync(pluginsRoot)) {
    return { passed: true, errors: [], checked: 0 };
  }
  let canonical: string;
  try {
    canonical = sha256Hex(readFileSync(cliBundle));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      errors: [`cannot read canonical CLI bridge: ${reason}`],
      checked: 0,
    };
  }
  const bridges = listBridgeFiles(pluginsRoot);
  const errors: string[] = [];
  for (const bridge of bridges) {
    let hash: string;
    try {
      hash = sha256Hex(readFileSync(bridge));
    } catch (error) {
      errors.push(`cannot read ${relative(repoRoot, bridge)}: ${String(error)}`);
      continue;
    }
    if (hash !== canonical) {
      errors.push(
        `${relative(repoRoot, bridge)} sha256=${hash} != CLI ${canonical} (W6-01 bridge drift)`,
      );
    }
  }
  if (bridges.length !== 7) {
    errors.push(
      `dist/ade-plugins contains ${bridges.length} embedded bridges; expected exactly 7 plugin bundles`,
    );
  }
  return { passed: errors.length === 0, errors, checked: bridges.length };
}

export interface ArtifactDirectoryManifest {
  readonly root: string;
  readonly entries: readonly BundleFileDigest[];
  /** SHA-256 over the sorted `path\0sha256` lines: one comparable digest per directory. */
  readonly digest: string;
}

/**
 * Full-file content manifest for a directory artifact, delegating hashing and digest assembly to
 * `mobile-editor-bundle-contract.ts` so there is a single SHA-256 manifest implementation.
 */
export function buildArtifactDirectoryManifest(
  repoRoot: string,
  relRoot: string,
): ArtifactDirectoryManifest | null {
  const manifest = buildBundleDirectoryManifest(resolve(repoRoot, relRoot));
  if (!manifest) return null;
  return { root: relRoot, entries: manifest.entries, digest: manifest.digest };
}

/**
 * `packages/editor-host/dist` (Vite source) and `apps/mobile/assets/web-dist` (the copy shipped
 * inside the APK) must stay byte-identical for the whole file list, not just `index.html`.
 */
export const MOBILE_EDITOR_ASSET_PAIRS = [
  { id: "mobile-editor-assets", source: "packages/editor-host/dist", copy: "apps/mobile/assets/web-dist" },
] as const;

export interface ArtifactDirectoryParityAudit {
  readonly passed: boolean;
  readonly errors: readonly string[];
  readonly checkedFiles: number;
  readonly pairs: ReadonlyArray<{
    readonly id: string;
    readonly source: string;
    readonly copy: string;
    readonly sourceDigest: string | null;
    readonly copyDigest: string | null;
    readonly fileCount: number;
  }>;
}

export function auditMobileEditorAssetParity(
  repoRoot: string = REPO_ROOT,
): ArtifactDirectoryParityAudit {
  const errors: string[] = [];
  const pairs: Array<ArtifactDirectoryParityAudit["pairs"][number]> = [];
  let checkedFiles = 0;

  for (const pair of MOBILE_EDITOR_ASSET_PAIRS) {
    const sourceAbs = resolve(repoRoot, pair.source);
    const copyAbs = resolve(repoRoot, pair.copy);
    if (!existsSync(sourceAbs) && !existsSync(copyAbs)) {
      pairs.push({
        id: pair.id,
        source: pair.source,
        copy: pair.copy,
        sourceDigest: null,
        copyDigest: null,
        fileCount: 0,
      });
      continue;
    }
    const audit = auditBundleDirectoryParity(sourceAbs, copyAbs);
    checkedFiles += audit.checkedFiles;
    pairs.push({
      id: pair.id,
      source: pair.source,
      copy: pair.copy,
      sourceDigest: audit.expectedDigest,
      copyDigest: audit.actualDigest,
      fileCount: audit.checkedFiles,
    });
    for (const error of audit.errors) {
      errors.push(`${pair.id}: ${error} (W1-G OBS-5 asset drift)`);
    }
  }

  return { passed: errors.length === 0, errors, checkedFiles, pairs };
}

/**
 * Artifacts are verified only when they exist; a missing artifact is reported
 * honestly as a skip, never as a false PASS. A built-but-broken artifact always
 * fails `check:static`, closing the "bad output + green gate" gap.
 */
export function planArtifactChecks(rootDir: string = REPO_ROOT): readonly ArtifactCheckPlan[] {
  const plans: ArtifactCheckPlan[] = [];
  for (const entry of ARTIFACT_MANIFEST) {
    if (!entry.verifyCmd || !entry.verifyLabel) continue;
    if (existsSync(resolve(rootDir, entry.path))) {
      plans.push({ label: entry.verifyLabel, kind: "verify", cmd: entry.verifyCmd });
    } else {
      plans.push({ label: entry.verifyLabel, kind: "skip", reason: "artifact not built" });
    }
  }
  return plans;
}

export interface ArtifactCliOptions {
  readonly strictFreshness: boolean;
  readonly requiredFreshIds: ReadonlySet<string>;
}

export type ArtifactCliParseResult =
  | { readonly ok: true; readonly options: ArtifactCliOptions }
  | { readonly ok: false; readonly error: string };

const KNOWN_ARTIFACT_IDS = new Set(ARTIFACT_MANIFEST.map((entry) => entry.id));

export function parseArtifactCliArgs(argv: readonly string[]): ArtifactCliParseResult {
  let strictFreshness = false;
  const requiredFreshIds = new Set<string>();
  const addIds = (raw: string): string | null => {
    const ids = raw
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (ids.length === 0) return "--require-fresh requires a non-empty comma-separated list of artifact IDs.";
    const unknown = ids.filter((id) => !KNOWN_ARTIFACT_IDS.has(id));
    if (unknown.length > 0) {
      return `--require-fresh received unknown artifact ID(s): ${unknown.join(", ")} (valid: ${[...KNOWN_ARTIFACT_IDS].join(", ")}).`;
    }
    for (const id of ids) requiredFreshIds.add(id);
    return null;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--strict-freshness") {
      strictFreshness = true;
    } else if (arg.startsWith("--require-fresh=")) {
      const error = addIds(arg.slice("--require-fresh=".length));
      if (error) return { ok: false, error };
    } else if (arg === "--require-fresh") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        return { ok: false, error: "--require-fresh requires a non-empty comma-separated list of artifact IDs." };
      }
      const error = addIds(next);
      if (error) return { ok: false, error };
      i += 1;
    }
  }
  return { ok: true, options: { strictFreshness, requiredFreshIds } };
}

export async function runArtifactChecks(
  rootDir: string = REPO_ROOT,
  runner: (spec: CommandSpec) => Promise<CommandResult> = runCommandStep,
  strictFreshness = false,
  requiredFreshIds: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  let passed = true;
  for (const plan of planArtifactChecks(rootDir)) {
    if (plan.kind === "skip") {
      console.log(`[check:artifacts] [SKIP: ${plan.reason ?? "artifact not built"}] ${plan.label}`);
      continue;
    }
    if (!plan.cmd) {
      console.error(`[check:artifacts] FAIL ${plan.label}: missing verification command`);
      passed = false;
      continue;
    }
    const result = await runner({
      label: plan.label,
      cmd: plan.cmd,
      cwd: rootDir,
      timeoutMs: 60_000,
    });
    if (result.exitCode !== 0) {
      console.error(`[check:artifacts] FAIL ${plan.label} (exit ${result.exitCode})`);
      if (result.stdout.trim()) console.error(result.stdout.trimEnd());
      if (result.stderr.trim()) console.error(result.stderr.trimEnd());
      passed = false;
    } else {
      console.log(`[check:artifacts] PASS ${plan.label}`);
    }
  }

  const parity = auditAdePluginsCliParity(rootDir);
  if (!parity.passed) {
    for (const error of parity.errors) console.error(`[check:artifacts] FAIL ${error}`);
    passed = false;
  } else if (parity.checked > 0) {
    console.log(`[check:artifacts] PASS ade-plugins/CLI SHA-256 parity (${parity.checked} bridges)`);
  }

  const assetParity = auditMobileEditorAssetParity(rootDir);
  if (!assetParity.passed) {
    for (const error of assetParity.errors) console.error(`[check:artifacts] FAIL ${error}`);
    passed = false;
  } else if (assetParity.checkedFiles > 0) {
    console.log(
      `[check:artifacts] PASS mobile-editor asset SHA-256 parity (${assetParity.checkedFiles} files, ${assetParity.pairs.length} directory pair)`,
    );
  } else {
    console.log("[check:artifacts] [SKIP: mobile-editor assets not built] asset SHA-256 parity");
  }

  const freshness = auditArtifactFreshness(rootDir);
  for (const item of freshness) {
    const mustBeFresh = strictFreshness || requiredFreshIds.has(item.id);
    if (mustBeFresh && item.status !== "fresh") {
      console.error(`[check:artifacts] FAIL ${item.status.toUpperCase()} ${item.id} (required fresh): ${item.detail}`);
      passed = false;
    } else {
      console.log(`[check:artifacts] ${item.status.toUpperCase()} ${item.id}: ${item.detail}`);
    }
  }

  return passed;
}

if (import.meta.main) {
  const parsed = parseArtifactCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`[check:artifacts] FAIL: ${parsed.error}`);
    process.exit(1);
  }
  const passed = await runArtifactChecks(
    REPO_ROOT,
    runCommandStep,
    parsed.options.strictFreshness,
    parsed.options.requiredFreshIds,
  );
  if (!passed) {
    console.error(
      "[check:artifacts] FAIL: an artifact violated its verification, hash, or freshness contract.",
    );
    process.exit(1);
  }
  console.log(
    "[check:artifacts] PASS: 7 artifacts modeled; built artifacts verified; hash parity intact; unbuilt artifacts honestly skipped.",
  );
}
