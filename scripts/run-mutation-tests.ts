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
  readonly retired?: boolean | undefined;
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
  /** Share of mutants that hit the per-mutant timeout instead of a verdict (DEF-18). */
  readonly timeoutRatePct: number;
  readonly maxTimeoutRatePct: number;
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly survivors: readonly AstMutant[];
}

/**
 * A mutant that only ever times out is *not* a killed mutant (DEF-18). Timeouts are tracked
 * separately, excluded from the kill rate, and capped: above this share the suite is too slow or
 * hangs, so the target fails instead of being silently credited.
 */
export const MAX_TARGET_TIMEOUT_RATE_PCT = 10;

export interface MutationVerdictInput {
  readonly total: number;
  readonly killed: number;
  readonly timeouts: number;
  readonly minKillRatePct: number;
}

export interface MutationVerdict {
  readonly evaluated: number;
  readonly killRatePct: number;
  readonly timeoutRatePct: number;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

/**
 * Pure verdict for one target. Timeouts are inconclusive (never kills), the kill rate is measured
 * over mutants that reached a verdict, and a timeout share above the cap fails the target.
 */
export function evaluateMutationVerdict(input: MutationVerdictInput): MutationVerdict {
  const evaluated = input.total - input.timeouts;
  let killRatePct = 0;
  if (evaluated > 0) {
    killRatePct = Number(((input.killed / evaluated) * 100).toFixed(2));
  } else if (input.total === 0) {
    killRatePct = 100;
  }
  const timeoutRatePct =
    input.total > 0 ? Number(((input.timeouts / input.total) * 100).toFixed(2)) : 0;
  const failures: string[] = [];
  if (killRatePct < input.minKillRatePct) {
    failures.push(`killRatePct=${killRatePct}% < ${input.minKillRatePct}%`);
  }
  if (input.total > 0 && evaluated === 0) {
    failures.push("every mutant timed out: no test ever reached a verdict");
  }
  if (timeoutRatePct > MAX_TARGET_TIMEOUT_RATE_PCT) {
    failures.push(
      `timeoutRatePct=${timeoutRatePct}% > ${MAX_TARGET_TIMEOUT_RATE_PCT}% (timeouts are not kills)`,
    );
  }
  return {
    evaluated,
    killRatePct,
    timeoutRatePct,
    passed: failures.length === 0,
    failures,
  };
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
    retired: true,
    // Retired in M1: markdown-tasks.ts physically deleted per Zero-Legacy Kill List.
    minKillRatePct: 84,
    sampleLimit: 60,
  },
  {
    file: "packages/core/src/agent-control.ts",
    tests: ["packages/core/src/agent-control.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 60,
  },
  {
    file: "packages/core/src/guidance.ts",
    tests: ["packages/core/src/guidance.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/entity-registry.ts",
    tests: ["packages/core/src/entity-registry.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "packages/db/src/repositories/sqlite/scope-pushdown.ts",
    tests: [
      "packages/db/src/repositories/sqlite/scope-pushdown-and-storage.test.ts",
      "packages/db/src/repositories/sqlite/entity-kernel.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 60,
  },
  {
    file: "packages/db/src/repositories/sqlite/task.repo.ts",
    tests: ["packages/db/src/tasks-repository.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 60,
  },
  {
    file: "packages/sync-engine/src/core/namespace.ts",
    tests: ["packages/sync-engine/src/core/engine.test.ts"],
    minKillRatePct: 85,
    sampleLimit: 30,
  },
  {
    file: "packages/sync-engine/src/core/partitioner.ts",
    tests: [
      "packages/sync-engine/src/core/partitioner-depgraph.test.ts",
      "packages/sync-engine/src/core/wave0-sync.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 60,
  },
  {
    file: "packages/sync-engine/src/core/dependency-graph.ts",
    tests: [
      "packages/sync-engine/src/core/partitioner-depgraph.test.ts",
      "packages/sync-engine/src/core/wave0-sync.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 60,
  },
  {
    file: "packages/sync-engine/src/core/replica-consistency.ts",
    tests: [
      "packages/sync-engine/src/core/replica-consistency.test.ts",
      "packages/sync-engine/src/core/replica-cascade-candidates.test.ts",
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
      "apps/clipper/src/core/offline-queue-single-writer.test.ts",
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
  // Server route/service targets. `apps/server/src/{routes,services}` carried 189 production
  // files with zero mutation coverage (DEF-04), so a PR touching them could run zero mutants and
  // still exit 0. Each floor below is the *measured* kill rate of the current suite rounded down:
  // it is an honest ratchet (only ever increases as tests land), never a blanket 85% that would
  // force a red gate on day one.
  {
    file: "apps/server/src/services/scope-guard.ts",
    tests: [
      "apps/server/src/security/multi-tenant-scope-hardening.test.ts",
      "apps/server/src/security/p1-07-token-trust-scope.test.ts",
      "apps/server/src/permission-matrix.test.ts",
      "apps/server/src/server.test.ts",
    ],
    minKillRatePct: 85,
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/idempotency-service.ts",
    tests: [
      "apps/server/src/services/idempotency-service.test.ts",
      "apps/server/src/security/cors-idempotency-headers.test.ts",
    ],
    minKillRatePct: 70,
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/task/recurrence.ts",
    tests: [
      "apps/server/src/tasks-recurrence.test.ts",
      "apps/server/src/tasks-calendar-workflows.test.ts",
    ],
    minKillRatePct: 65,
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/sync/sync-checksums-service.ts",
    tests: ["apps/server/src/services/sync/sync-pull-and-checksums.test.ts"],
    minKillRatePct: 55,
    sampleLimit: 14,
  },
  {
    file: "apps/server/src/routes/validation.ts",
    tests: ["apps/server/src/server.test.ts", "apps/server/src/routes/v1/sync.test.ts"],
    minKillRatePct: 85,
  },
  {
    file: "packages/core/src/filter-rules.ts",
    tests: ["packages/core/src/filter-rules.test.ts"],
    minKillRatePct: 80,
    sampleLimit: 30,
  },
  {
    file: "apps/server/src/services/tag-service.ts",
    tests: [
      "apps/server/src/routes/v1/wave0-routes.test.ts",
      "apps/server/src/permission-matrix.test.ts",
    ],
    minKillRatePct: 75,
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/inbox-feed-service.ts",
    tests: [
      "apps/server/src/routes/v1/wave0-inbox-tasks-mcp.test.ts",
      "apps/server/src/permission-matrix.test.ts",
    ],
    minKillRatePct: 70,
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/sync/sync-push-tag-attachment.ts",
    tests: ["apps/server/src/services/sync/wave0-sync.test.ts"],
    minKillRatePct: 75,
    sampleLimit: 20,
  },
];

/**
 * Directories whose source files are security/core boundaries. A `--mutate` filter that touches
 * one of these but matches no configured target must fail closed (DEF-04) instead of reporting
 * `{ summaries: [], passed: true }`; only documentation, style, asset and test paths may be
 * silently skipped.
 */
export const PROTECTED_MUTATION_PREFIXES = [
  "apps/server/src/routes/",
  "apps/server/src/services/",
  "apps/server/src/auth/",
  "apps/server/src/mcp/",
  "apps/server/src/realtime/",
  "apps/server/src/security/",
  "packages/core/src/",
  "packages/sync-engine/src/",
  "packages/db/src/",
  "packages/sdk/src/",
] as const;

/** Non-source paths that are allowed to change without any mutation target. */
export const MUTATION_SKIP_ALLOWED_PREFIXES = [
  "docs/",
  "e2e/",
  "scripts/",
  "packaging/",
  "apps/web/public/",
  "apps/mobile/assets/",
] as const;

const MUTATION_SOURCE_RE = /\.[cm]?tsx?$/;
const MUTATION_NON_SOURCE_RE = /\.(?:test|spec)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

function normalizeMutationRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** True when `relPath` is a protected, mutable production source file. */
export function isProtectedMutationSource(relPath: string): boolean {
  const normalized = normalizeMutationRelPath(relPath);
  if (!MUTATION_SOURCE_RE.test(normalized) || MUTATION_NON_SOURCE_RE.test(normalized)) {
    return false;
  }
  return PROTECTED_MUTATION_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export type MutationAuditFailureReason =
  | "unmatched-protected-sources"
  | "retired-target-still-exists"
  | "missing-target";

export interface MutationAuditResult {
  readonly summaries: readonly TargetMutationSummary[];
  readonly passed: boolean;
  /** Populated when the gate failed closed before running any mutant or on missing/retired target errors. */
  readonly failure?: {
    readonly reason: MutationAuditFailureReason;
    readonly files: readonly string[];
  };
}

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

function buildMissingTargetSummary(
  file: string,
  minKillRatePct: number,
): TargetMutationSummary {
  return {
    file,
    total: 0,
    killed: 0,
    timeouts: 0,
    survived: 0,
    killRatePct: 0,
    minKillRatePct,
    timeoutRatePct: 0,
    maxTimeoutRatePct: MAX_TARGET_TIMEOUT_RATE_PCT,
    passed: false,
    failures: ["missing source or test files (not marked retired)"],
    survivors: [],
  };
}

function logTargetMutationSummary(summary: TargetMutationSummary): void {
  const tag = summary.passed ? "PASS" : "FAIL";
  const evaluated = summary.total - summary.timeouts;
  console.log(
    `[mutation][${tag}] ${summary.file}: ${summary.killed}/${evaluated} killed (${summary.killRatePct}%, min ${summary.minKillRatePct}%)` +
      (summary.timeouts > 0
        ? ` [${summary.timeouts} timeout excluded from kill rate (${summary.timeoutRatePct}% <= ${MAX_TARGET_TIMEOUT_RATE_PCT}%)]`
        : ""),
  );
  for (const failure of summary.failures) {
    console.log(`    FAILURE: ${failure}`);
  }
  for (const s of summary.survivors.slice(0, 8)) {
    console.log(
      `    SURVIVED L${s.line}:${s.column} [${s.mutator}] \`${s.original}\` -> \`${s.replacement || "∅"}\``,
    );
  }
  if (summary.survivors.length > 8) {
    console.log(`    ... and ${summary.survivors.length - 8} more surviving mutants`);
  }
}

async function runTargetMutationCheck(params: {
  readonly target: MutationTargetConfig;
  readonly existingTests: readonly string[];
  readonly absTarget: string;
  readonly baseRepoRoot: string;
  readonly tmpRoot: string;
  readonly preloadPath: string;
  readonly targetIndex: number;
  readonly concurrency: number;
  readonly minKillRatePct: number;
}): Promise<TargetMutationSummary> {
  const {
    target,
    existingTests,
    absTarget,
    baseRepoRoot,
    tmpRoot,
    preloadPath,
    targetIndex,
    concurrency,
    minKillRatePct,
  } = params;

  const baseline = await runCommandStep({
    label: `baseline:${target.file}`,
    cmd: ["bun", "test", ...existingTests],
    cwd: baseRepoRoot,
    timeoutMs: 30_000,
  });
  if (baseline.exitCode !== 0) {
    throw new Error(
      `[mutation] Baseline tests failed for ${target.file}:\n${baseline.stdout}\n${baseline.stderr}`,
    );
  }

  const sourceText = readFileSync(absTarget, "utf8");
  const mutants = collectAstMutants(target.file, sourceText, target.sampleLimit);
  const specs = mutants.map((mutant, idx) => {
    const mutPath = join(tmpRoot, `m-${targetIndex}-${idx}.ts`);
    writeFileSync(mutPath, applyMutantToSource(sourceText, mutant), "utf8");
    return {
      label: `${mutant.file}:${mutant.line} (${mutant.original} -> ${mutant.replacement || "∅"})`,
      cmd: ["bun", "test", "--bail", "--preload", preloadPath, ...existingTests],
      cwd: baseRepoRoot,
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
    const res = results[i];
    const mutant = mutants[i];
    if (!res || !mutant) continue;
    if (res.timedOut) {
      timeouts += 1;
    } else if (res.exitCode !== 0) {
      killed += 1;
    } else {
      survived += 1;
      survivors.push(mutant);
    }
  }

  const verdict = evaluateMutationVerdict({
    total: mutants.length,
    killed,
    timeouts,
    minKillRatePct,
  });
  return {
    file: target.file,
    total: mutants.length,
    killed,
    timeouts,
    survived,
    killRatePct: verdict.killRatePct,
    minKillRatePct,
    timeoutRatePct: verdict.timeoutRatePct,
    maxTimeoutRatePct: MAX_TARGET_TIMEOUT_RATE_PCT,
    passed: verdict.passed,
    failures: verdict.failures,
    survivors,
  };
}

async function executeActiveTargetsLoop(params: {
  readonly activeTargets: readonly MutationTargetConfig[];
  readonly baseRepoRoot: string;
  readonly thresholdOverride: number | undefined;
  readonly concurrency: number;
}): Promise<{
  readonly summaries: TargetMutationSummary[];
  readonly missingTargetFiles: string[];
}> {
  const { activeTargets, baseRepoRoot, thresholdOverride, concurrency } = params;
  const tmpRoot = mkdtempSync(join(tmpdir(), "inkade-mutation-"));
  const preloadPath = join(tmpRoot, "mutant-preload.ts");
  writeFileSync(preloadPath, PRELOAD_RUNNER_SOURCE, "utf8");
  const summaries: TargetMutationSummary[] = [];
  const missingTargetFiles: string[] = [];

  try {
    for (const target of activeTargets) {
      const absTarget = resolve(baseRepoRoot, target.file);
      const existingTests = target.tests.filter((t) => existsSync(resolve(baseRepoRoot, t)));
      const minKillRatePct = thresholdOverride ?? target.minKillRatePct;
      if (!existsSync(absTarget) || existingTests.length === 0) {
        const missingSummary = buildMissingTargetSummary(target.file, minKillRatePct);
        summaries.push(missingSummary);
        missingTargetFiles.push(target.file);
        logTargetMutationSummary(missingSummary);
        continue;
      }

      const summary = await runTargetMutationCheck({
        target,
        existingTests,
        absTarget,
        baseRepoRoot,
        tmpRoot,
        preloadPath,
        targetIndex: summaries.length,
        concurrency,
        minKillRatePct,
      });
      summaries.push(summary);
      logTargetMutationSummary(summary);
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  return { summaries, missingTargetFiles };
}

export async function runMutationAudit(options?: {
  readonly mutateFiles?: readonly string[] | undefined;
  readonly thresholdOverride?: number | undefined;
  readonly maxConcurrency?: number | undefined;
  readonly reportJsonPath?: string | undefined;
  readonly targetsOverride?: readonly MutationTargetConfig[] | undefined;
  readonly repoRoot?: string | undefined;
}): Promise<MutationAuditResult> {
  const baseRepoRoot = options?.repoRoot ? resolve(options.repoRoot) : REPO_ROOT;
  const configuredTargets = options?.targetsOverride ?? DEFAULT_MUTATION_TARGETS;
  const requestedFiles = options?.mutateFiles?.length
    ? options.mutateFiles.map(normalizeMutationRelPath)
    : null;
  const filterSet = requestedFiles ? new Set(requestedFiles) : null;

  if (requestedFiles && requestedFiles.length > 0) {
    const activeTargetFiles = new Set(
      configuredTargets.filter((t) => !t.retired).map((t) => normalizeMutationRelPath(t.file)),
    );
    const unprotectedMisses = requestedFiles.filter(
      (file) => isProtectedMutationSource(file) && !activeTargetFiles.has(file),
    );
    if (unprotectedMisses.length > 0) {
      console.error(
        `[mutation] FAIL: ${unprotectedMisses.length} changed protected source file(s) have no configured mutant target: ${unprotectedMisses.join(", ")}`,
      );
      console.error(
        "[mutation] Add the file to DEFAULT_MUTATION_TARGETS (with its test files and an honest minKillRatePct) instead of relying on an empty mutation run.",
      );
      return {
        summaries: [],
        passed: false,
        failure: { reason: "unmatched-protected-sources", files: unprotectedMisses },
      };
    }
  }

  const targets = configuredTargets.filter(
    (t) => !filterSet || filterSet.has(normalizeMutationRelPath(t.file)),
  );
  const retiredStillExisting = targets
    .filter((t) => t.retired === true && existsSync(resolve(baseRepoRoot, t.file)))
    .map((t) => t.file);
  if (retiredStillExisting.length > 0) {
    console.error(
      `[mutation] FAIL: retired mutation target(s) still exist on disk: ${retiredStillExisting.join(", ")}`,
    );
    return {
      summaries: [],
      passed: false,
      failure: { reason: "retired-target-still-exists", files: retiredStillExisting },
    };
  }

  const activeTargets = targets.filter((t) => t.retired !== true);
  if (activeTargets.length === 0) {
    console.log(
      "[mutation] No active mutation targets matched filter (docs/styles/tests or retired deleted targets).",
    );
    return { summaries: [], passed: true };
  }

  const concurrency = Math.max(
    1,
    options?.maxConcurrency ?? Math.min(8, Math.max(2, availableParallelism())),
  );
  const { summaries, missingTargetFiles } = await executeActiveTargetsLoop({
    activeTargets,
    baseRepoRoot,
    thresholdOverride: options?.thresholdOverride,
    concurrency,
  });

  const allPassed = summaries.every((s) => s.passed) && missingTargetFiles.length === 0;
  const reportPath = resolve(
    baseRepoRoot,
    options?.reportJsonPath ?? "coverage/mutation-report.json",
  );
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), passed: allPassed, summaries }, null, 2)}\n`,
    "utf8",
  );

  if (missingTargetFiles.length > 0) {
    return {
      summaries,
      passed: false,
      failure: { reason: "missing-target", files: missingTargetFiles },
    };
  }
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
  const { summaries, passed, failure } = await runMutationAudit({
    mutateFiles: parsed.mutateFiles.length > 0 ? parsed.mutateFiles : undefined,
    thresholdOverride: Number.isFinite(parsed.thresholdOverride) ? parsed.thresholdOverride : undefined,
  });
  const totalMutants = summaries.reduce((sum, s) => sum + s.total, 0);
  const totalKilled = summaries.reduce((sum, s) => sum + s.killed, 0);
  const totalTimeouts = summaries.reduce((sum, s) => sum + s.timeouts, 0);
  const totalEvaluated = totalMutants - totalTimeouts;
  const overall = totalEvaluated > 0 ? ((totalKilled / totalEvaluated) * 100).toFixed(2) : "100.00";
  console.log(
    `[mutation] Overall: ${totalKilled}/${totalEvaluated} killed (${overall}%) across ${summaries.length} security/core target(s)` +
      (totalTimeouts > 0 ? `; ${totalTimeouts} timeout(s) excluded from the kill rate` : "") +
      ". Report: coverage/mutation-report.json",
  );
  if (failure) {
    console.error(
      `[mutation] FAIL-CLOSED: ${failure.reason} (${failure.files.length} file(s): ${failure.files.join(", ")}).`,
    );
  }
  if (!passed) {
    process.exit(1);
  }
}
