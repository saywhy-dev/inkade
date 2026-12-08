import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { REPO_ROOT, runCommandStep, runParallelSteps } from "./lib/exec-parallel.ts";

export interface MutationTargetConfig {
  readonly file: string;
  readonly tests: readonly string[];
  readonly minKillRatePct: number;
  readonly sampleLimit?: number | undefined;
}

export interface AstMutant {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly mutator: string;
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly replacement: string;
}

export interface MutantOutcome {
  readonly mutant: AstMutant;
  readonly status: "killed" | "timeout" | "survived";
  readonly durationMs: number;
}

export interface TargetMutationSummary {
  readonly file: string;
  readonly total: number;
  readonly killed: number;
  readonly timeouts: number;
  readonly survived: number;
  readonly killRatePct: number;
  readonly minKillRatePct: number;
  readonly passed: boolean;
  readonly survivors: readonly AstMutant[];
}

export const DEFAULT_MUTATION_TARGETS: readonly MutationTargetConfig[] = [
  {
    file: "packages/core/src/scope.ts",
    tests: ["packages/core/src/scope.test.ts", "packages/core/src/scope.property.test.ts"],
    minKillRatePct: 85,
  },
  {
    file: "packages/core/src/scope-rules.ts",
    tests: ["packages/core/src/scope-rules.test.ts", "packages/core/src/scope.property.test.ts"],
    minKillRatePct: 85,
  },
  {
    file: "packages/core/src/markdown-tasks.ts",
    tests: [
      "packages/core/src/markdown-tasks.test.ts",
      "packages/core/src/markdown-tasks.property.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 60,
  },
  {
    file: "apps/server/src/lib/ssrf-fetch.ts",
    tests: [
      "apps/server/src/lib/ssrf-fetch.test.ts",
      "apps/server/src/security/ssrf-and-egress.test.ts",
      "apps/server/src/security/security-boundaries.property.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "apps/server/src/lib/safe-unzip.ts",
    tests: [
      "apps/server/src/lib/safe-unzip.test.ts",
      "apps/server/src/security/security-boundaries.property.test.ts",
    ],
    minKillRatePct: 85,
  },
  {
    file: "apps/server/src/auth/principal.ts",
    tests: [
      "apps/server/src/auth/embed-ticket.test.ts",
      "apps/server/src/permission-matrix.test.ts",
      "apps/server/src/security/realtime-sse-yjs-security.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 40,
  },
  {
    file: "packages/sdk/src/offline-queue.ts",
    tests: [
      "packages/sdk/src/offline-queue.test.ts",
      "packages/sdk/src/offline-queue.property.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "apps/clipper/src/core/offline-queue.ts",
    tests: [
      "apps/clipper/src/core/offline-queue.test.ts",
      "apps/clipper/src/core/clip-sync-protocol.test.ts",
      "apps/clipper/src/core/offline-fallback.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 40,
  },
  {
    file: "apps/clipper/src/core/offline-queue-policy.ts",
    tests: [
      "apps/clipper/src/core/offline-queue.test.ts",
      "apps/clipper/src/core/clipper-security.property.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 40,
  },
  {
    file: "apps/server/src/auth/embed-ticket.ts",
    tests: ["apps/server/src/auth/embed-ticket.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 40,
  },
  {
    file: "apps/server/src/auth/embed-session-guard.ts",
    tests: [
      "apps/server/src/auth/embed-ticket.test.ts",
      "apps/server/src/security/pre-launch-regression-gates.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/sync/scope-hash.ts",
    tests: [
      "packages/core/src/sync/sync-core.test.ts",
      "apps/server/src/routes/v1/sync.test.ts",
    ],
    minKillRatePct: 85,
  },
  {
    file: "packages/core/src/sync/deterministic-ids.ts",
    tests: [
      "packages/core/src/sync/sync-core.test.ts",
      "apps/server/src/routes/v1/sync.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/view-query.ts",
    tests: ["packages/core/src/property-schema.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/property-validation.ts",
    tests: ["packages/core/src/property-schema.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "packages/ade-kit/src/steering.ts",
    tests: ["packages/ade-kit/src/ade-kit.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 40,
  },
  // Frontend / Mobile state-machine targets: hardened to the standard >= 85% mutation kill floor.
  {
    file: "packages/core/src/projections/inbox-rules.ts",
    tests: [
      "packages/core/src/projections/projections.test.ts",
      "apps/mobile/src/__tests__/mobile-native-screens-w1.test.ts",
    ],
    minKillRatePct: 85,
  },
  {
    file: "apps/mobile/src/storage/credentials.ts",
    tests: ["apps/mobile/src/storage/credentials.test.ts"],
    minKillRatePct: 85,
  },
  {
    file: "apps/mobile/src/api/mobile-http-transport.ts",
    tests: [
      "apps/mobile/src/api/mobile-http-transport.test.ts",
      "apps/mobile/src/__tests__/mobile-security-workspace.test.ts",
      "apps/mobile/src/storage/runtime-polyfills.test.ts",
      "apps/mobile/src/__tests__/mobile-core.test.ts",
      "apps/mobile/src/__tests__/mobile-offline-sync.test.ts",
    ],
    minKillRatePct: 85,
  },
  {
    file: "apps/web/src/features/mobile-editor/mobile-editor-protocol.ts",
    tests: [
      "apps/web/src/features/mobile-editor/mobile-editor-bridge.test.ts",
      "apps/web/src/features/mobile-editor/useMobileEditorListeners.test.ts",
    ],
    minKillRatePct: 85,
  },
];

const BINARY_MUTATIONS: Readonly<Partial<Record<ts.SyntaxKind, { readonly mutator: string; readonly op: string }>>> = {
  [ts.SyntaxKind.AmpersandAmpersandToken]: { mutator: "LogicalOperator", op: "||" },
  [ts.SyntaxKind.BarBarToken]: { mutator: "LogicalOperator", op: "&&" },
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: { mutator: "EqualityOperator", op: "!==" },
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: { mutator: "EqualityOperator", op: "===" },
  [ts.SyntaxKind.LessThanToken]: { mutator: "BoundaryRelational", op: "<=" },
  [ts.SyntaxKind.LessThanEqualsToken]: { mutator: "BoundaryRelational", op: "<" },
  [ts.SyntaxKind.GreaterThanToken]: { mutator: "BoundaryRelational", op: ">=" },
  [ts.SyntaxKind.GreaterThanEqualsToken]: { mutator: "BoundaryRelational", op: ">" },
};

function isInsideNonExecutableNode(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node;
  while (cur) {
    if (
      ts.isTypeNode(cur) ||
      ts.isInterfaceDeclaration(cur) ||
      ts.isTypeAliasDeclaration(cur) ||
      ts.isImportDeclaration(cur) ||
      ts.isExportDeclaration(cur)
    ) {
      return true;
    }
    // Skip logging / error diagnostic expressions to avoid equivalent-mutant noise
    if (ts.isCallExpression(cur)) {
      const exprText = cur.expression.getText();
      if (
        exprText.startsWith("console.") ||
        exprText.includes("logger.") ||
        exprText.startsWith("z.")
      ) {
        return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

function isInsideFunctionBody(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur)
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * Extracts high-signal TypeScript AST mutants (logical, equality, boundary relational,
 * negation removal, and boolean return flips) from a source file without modifying disk.
 */
export function collectAstMutants(
  relFile: string,
  sourceText: string,
  sampleLimit?: number,
): AstMutant[] {
  const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true);
  const candidates: AstMutant[] = [];
  let seq = 0;

  const pushMutant = (
    node: ts.Node,
    mutator: string,
    start: number,
    end: number,
    original: string,
    replacement: string,
  ): void => {
    const pos = sf.getLineAndCharacterOfPosition(start);
    seq += 1;
    candidates.push({
      id: `${relFile}#${seq}`,
      file: relFile,
      line: pos.line + 1,
      column: pos.character + 1,
      mutator,
      start,
      end,
      original,
      replacement,
    });
  };

  const visit = (node: ts.Node): void => {
    if (isInsideNonExecutableNode(node)) {
      return;
    }

    if (isInsideFunctionBody(node)) {
      if (ts.isBinaryExpression(node)) {
        const spec = BINARY_MUTATIONS[node.operatorToken.kind];
        if (spec) {
          // Skip `for (let i = 0; i < arr.length; i++)` classic index loop `<` -> `<=` OOB noise
          // unless explicitly inside a boundary check; keep `<=` / `>=` / `===` / `&&` / `||`
          const inForCondition =
            node.parent && ts.isForStatement(node.parent) && node.parent.condition === node;
          if (!inForCondition) {
            const start = node.operatorToken.getStart(sf);
            const end = node.operatorToken.getEnd();
            pushMutant(
              node.operatorToken,
              spec.mutator,
              start,
              end,
              sourceText.slice(start, end),
              spec.op,
            );
          }
        }
      } else if (
        ts.isPrefixUnaryExpression(node) &&
        node.operator === ts.SyntaxKind.ExclamationToken &&
        !(ts.isPrefixUnaryExpression(node.operand) && node.operand.operator === ts.SyntaxKind.ExclamationToken) &&
        !(ts.isPrefixUnaryExpression(node.parent) && node.parent.operator === ts.SyntaxKind.ExclamationToken)
      ) {
        const start = node.getStart(sf);
        const opEnd = node.operand.getStart(sf);
        pushMutant(node, "UnaryNegationRemoval", start, opEnd, "!", "");
      } else if (ts.isReturnStatement(node) && node.expression) {
        if (node.expression.kind === ts.SyntaxKind.TrueKeyword) {
          const start = node.expression.getStart(sf);
          const end = node.expression.getEnd();
          pushMutant(node.expression, "BooleanReturnFlip", start, end, "true", "false");
        } else if (node.expression.kind === ts.SyntaxKind.FalseKeyword) {
          const start = node.expression.getStart(sf);
          const end = node.expression.getEnd();
          pushMutant(node.expression, "BooleanReturnFlip", start, end, "false", "true");
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (sampleLimit && candidates.length > sampleLimit) {
    // Deterministic stride sampling covering the full file uniformly
    const sampled: AstMutant[] = [];
    for (let i = 0; i < sampleLimit; i += 1) {
      const idx = Math.floor((i * candidates.length) / sampleLimit);
      const item = candidates[idx];
      if (item) sampled.push(item);
    }
    return sampled;
  }

  return candidates;
}

export function applyMutantToSource(sourceText: string, mutant: AstMutant): string {
  return sourceText.slice(0, mutant.start) + mutant.replacement + sourceText.slice(mutant.end);
}

const PRELOAD_RUNNER_SOURCE = `
import { plugin } from "bun";
import { readFileSync } from "node:fs";

const targetAbs = process.env.INKADE_MUTANT_TARGET;
const mutantSrcPath = process.env.INKADE_MUTANT_FILE;

if (targetAbs && mutantSrcPath) {
  const escaped = targetAbs.replace(/[.*+?^$()|[\\]\\\\]/g, "\\\\$&");
  const filter = new RegExp("^" + escaped + "$");
  const contents = readFileSync(mutantSrcPath, "utf8");
  plugin({
    name: "inkade-virtual-mutant",
    setup(build) {
      build.onLoad({ filter }, () => ({ contents, loader: "ts" }));
    },
  });
}
`;

export async function runMutationAudit(options?: {
  readonly mutateFiles?: readonly string[] | undefined;
  readonly thresholdOverride?: number | undefined;
  readonly maxConcurrency?: number | undefined;
  readonly reportJsonPath?: string | undefined;
}): Promise<{ readonly summaries: readonly TargetMutationSummary[]; readonly passed: boolean }> {
  const filterSet = options?.mutateFiles?.length
    ? new Set(options.mutateFiles.map((f) => f.replace(/\\/g, "/")))
    : null;

  const targets = DEFAULT_MUTATION_TARGETS.filter(
    (t) => !filterSet || filterSet.has(t.file),
  );

  if (targets.length === 0) {
    console.log("[mutation] No configured mutation targets matched filter.");
    return { summaries: [], passed: true };
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), "inkade-mutation-"));
  const preloadPath = join(tmpRoot, "mutant-preload.ts");
  writeFileSync(preloadPath, PRELOAD_RUNNER_SOURCE, "utf8");

  const concurrency = Math.max(
    1,
    options?.maxConcurrency ?? Math.min(8, Math.max(2, availableParallelism())),
  );

  const summaries: TargetMutationSummary[] = [];

  try {
    for (const target of targets) {
      const absTarget = resolve(REPO_ROOT, target.file);
      const existingTests = target.tests.filter((t) => existsSync(resolve(REPO_ROOT, t)));
      if (!existsSync(absTarget) || existingTests.length === 0) {
        console.warn(`[mutation] Skipping ${target.file}: missing source or test files.`);
        continue;
      }

      // 1. Baseline sanity check (must pass unmutated)
      const baseline = await runCommandStep({
        label: `baseline:${target.file}`,
        cmd: ["bun", "test", ...existingTests],
        timeoutMs: 30_000,
      });
      if (baseline.exitCode !== 0) {
        throw new Error(
          `[mutation] Baseline tests failed for ${target.file}:\n${baseline.stdout}\n${baseline.stderr}`,
        );
      }

      const sourceText = readFileSync(absTarget, "utf8");
      const mutants = collectAstMutants(target.file, sourceText, target.sampleLimit);
      const minKillRatePct = options?.thresholdOverride ?? target.minKillRatePct;

      const specs = mutants.map((mutant, idx) => {
        const mutPath = join(tmpRoot, `m-${summaries.length}-${idx}.ts`);
        writeFileSync(mutPath, applyMutantToSource(sourceText, mutant), "utf8");
        return {
          label: `${mutant.file}:${mutant.line} (${mutant.original} -> ${mutant.replacement || "∅"})`,
          cmd: ["bun", "test", "--bail", "--preload", preloadPath, ...existingTests],
          env: {
            INKADE_MUTANT_TARGET: absTarget,
            INKADE_MUTANT_FILE: mutPath,
          },
          timeoutMs: 15_000,
        };
      });

      const results = await runParallelSteps(specs, { maxConcurrency: concurrency });

      let killed = 0;
      let timeouts = 0;
      let survived = 0;
      const survivors: AstMutant[] = [];

      for (let i = 0; i < results.length; i += 1) {
        const res = results[i]!;
        const mutant = mutants[i]!;
        if (res.timedOut) {
          timeouts += 1;
          killed += 1;
        } else if (res.exitCode !== 0) {
          killed += 1;
        } else {
          survived += 1;
          survivors.push(mutant);
        }
      }

      const killRatePct = mutants.length > 0 ? Number(((killed / mutants.length) * 100).toFixed(2)) : 100;
      const passed = killRatePct >= minKillRatePct;
      summaries.push({
        file: target.file,
        total: mutants.length,
        killed,
        timeouts,
        survived,
        killRatePct,
        minKillRatePct,
        passed,
        survivors,
      });

      const tag = passed ? "PASS" : "FAIL";
      console.log(
        `[mutation][${tag}] ${target.file}: ${killed}/${mutants.length} killed (${killRatePct}%, min ${minKillRatePct}%)` +
          (timeouts > 0 ? ` [${timeouts} timeout]` : ""),
      );
      for (const s of survivors.slice(0, 8)) {
        console.log(
          `    SURVIVED L${s.line}:${s.column} [${s.mutator}] \`${s.original}\` -> \`${s.replacement || "∅"}\``,
        );
      }
      if (survivors.length > 8) {
        console.log(`    ... and ${survivors.length - 8} more surviving mutants`);
      }
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  const allPassed = summaries.every((s) => s.passed);
  const reportPath = resolve(REPO_ROOT, options?.reportJsonPath ?? "coverage/mutation-report.json");
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), passed: allPassed, summaries }, null, 2)}\n`,
    "utf8",
  );

  return { summaries, passed: allPassed };
}

function parseMutationCli(argv: readonly string[]): {
  readonly mutateFiles: string[];
  readonly thresholdOverride?: number | undefined;
} {
  const mutateFiles: string[] = [];
  let thresholdOverride: number | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--mutate" && argv[i + 1]) {
      mutateFiles.push(...argv[i + 1]!.split(",").map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (arg.startsWith("--mutate=")) {
      mutateFiles.push(...arg.slice("--mutate=".length).split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg === "--threshold" && argv[i + 1]) {
      thresholdOverride = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--threshold=")) {
      thresholdOverride = Number(arg.slice("--threshold=".length));
    }
  }
  return { mutateFiles, thresholdOverride };
}

if (import.meta.main) {
  const parsed = parseMutationCli(process.argv.slice(2));
  const { summaries, passed } = await runMutationAudit({
    mutateFiles: parsed.mutateFiles.length > 0 ? parsed.mutateFiles : undefined,
    thresholdOverride: Number.isFinite(parsed.thresholdOverride) ? parsed.thresholdOverride : undefined,
  });
  const totalMutants = summaries.reduce((sum, s) => sum + s.total, 0);
  const totalKilled = summaries.reduce((sum, s) => sum + s.killed, 0);
  const overall = totalMutants > 0 ? ((totalKilled / totalMutants) * 100).toFixed(2) : "100.00";
  console.log(
    `[mutation] Overall: ${totalKilled}/${totalMutants} killed (${overall}%) across ${summaries.length} security/core target(s). Report: coverage/mutation-report.json`,
  );
  if (!passed) {
    process.exit(1);
  }
}
