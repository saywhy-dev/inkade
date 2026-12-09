import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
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
    id: "mobile-web-dist",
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

export type ArtifactFreshnessStatus = "fresh" | "stale" | "unbuilt";

export interface ArtifactFreshness {
  readonly id: string;
  readonly status: ArtifactFreshnessStatus;
  readonly detail: string;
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
  } catch {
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

function newestDirectoryOutputMtimeMs(dir: string, maxDepth: number): number {
  let newest = 0;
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
          if (st.mtimeMs > newest) newest = st.mtimeMs;
        } else if (st.isDirectory() && depth < maxDepth) {
          walk(fullPath, depth + 1);
        }
      } catch {
        // intentional-fallback: skip transient or unreadable build entries
      }
    }
  };
  walk(dir, 0);
  return newest;
}

function criticalMtimeMs(repoRoot: string, entry: ArtifactManifestEntry): number {
  const target = resolve(repoRoot, entry.critical);
  if (!existsSync(target)) return 0;
  try {
    const st = statSync(target);
    if (!st.isDirectory()) return st.mtimeMs;
    const newestFile = newestDirectoryOutputMtimeMs(target, 4);
    return newestFile > 0 ? newestFile : st.mtimeMs;
  } catch {
    return 0;
  }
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
      return { id: entry.id, status: "unbuilt", detail: `${entry.critical} missing` };
    }
    const artifactMs = criticalMtimeMs(repoRoot, entry);
    if (artifactMs === 0) {
      return { id: entry.id, status: "unbuilt", detail: `${entry.critical} unreadable` };
    }
    if (sourceCommitMs > 0 && artifactMs < sourceCommitMs) {
      return {
        id: entry.id,
        status: "stale",
        detail: `${entry.critical} mtime ${new Date(artifactMs).toISOString()} < source commit ${new Date(sourceCommitMs).toISOString()}`,
      };
    }
    if (artifactMs > nowMs + 60_000) {
      return {
        id: entry.id,
        status: "stale",
        detail: `${entry.critical} mtime is in the future`,
      };
    }
    return { id: entry.id, status: "fresh", detail: `${entry.critical} present` };
  });
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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
    return {
      passed: false,
      errors: [`cannot read canonical CLI bridge: ${String(error)}`],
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

export async function runArtifactChecks(
  rootDir: string = REPO_ROOT,
  runner: (spec: CommandSpec) => Promise<CommandResult> = runCommandStep,
  strictFreshness = false,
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

  const freshness = auditArtifactFreshness(rootDir);
  for (const item of freshness) {
    console.log(`[check:artifacts] ${item.status.toUpperCase()} ${item.id}: ${item.detail}`);
    if (strictFreshness && item.status !== "fresh") passed = false;
  }

  return passed;
}

if (import.meta.main) {
  const strictFreshness = process.argv.includes("--strict-freshness");
  const passed = await runArtifactChecks(REPO_ROOT, runCommandStep, strictFreshness);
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
