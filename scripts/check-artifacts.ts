import { existsSync } from "node:fs";
import { resolve } from "node:path";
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

/**
 * Artifacts are verified only when they exist; a missing artifact is reported
 * honestly as a skip, never as a false PASS. A built-but-broken artifact always
 * fails `check:static`, closing the "bad output + green gate" gap.
 */
export function planArtifactChecks(rootDir: string = REPO_ROOT): readonly ArtifactCheckPlan[] {
  const mobileBuilt = existsSync(resolve(rootDir, "apps/mobile/assets/web-dist"));
  const clipperBuilt = existsSync(resolve(rootDir, "apps/clipper/dist"));
  return [
    mobileBuilt
      ? {
          label: "verify:mobile-editor (assets)",
          kind: "verify",
          cmd: [
            "bun",
            "run",
            "apps/mobile/scripts/verify-mobile-editor-bundle.ts",
            "--target",
            "assets",
          ],
        }
      : {
          label: "verify:mobile-editor (assets)",
          kind: "skip",
          reason: "artifact not built",
        },
    clipperBuilt
      ? {
          label: "verify:clipper-bundles",
          kind: "verify",
          cmd: ["bun", "run", "apps/clipper/scripts/verify-bundles.ts"],
        }
      : {
          label: "verify:clipper-bundles",
          kind: "skip",
          reason: "artifact not built",
        },
  ];
}

export async function runArtifactChecks(
  rootDir: string = REPO_ROOT,
  runner: (spec: CommandSpec) => Promise<CommandResult> = runCommandStep,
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
  return passed;
}

if (import.meta.main) {
  const passed = await runArtifactChecks();
  if (!passed) {
    console.error("[check:artifacts] FAIL: a built artifact violated its verification contract.");
    process.exit(1);
  }
  console.log("[check:artifacts] PASS: built artifacts verified; unbuilt artifacts honestly skipped.");
}
