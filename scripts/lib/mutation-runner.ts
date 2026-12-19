import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { REPO_ROOT, runCommandStep, runParallelSteps } from "./exec-parallel.ts";

export type MutationTargetTier = "core" | "advisory";
export type ZeroMutantContract = "delegation" | "sql-binding";

export interface MutationTargetConfig {
  readonly file: string;
  readonly tests: readonly string[];
  readonly minKillRatePct: number;
  readonly tier?: MutationTargetTier | undefined;
  readonly zeroMutantContract?: ZeroMutantContract | undefined;
  readonly sampleLimit?: number | undefined;
  readonly retired?: boolean | undefined;
  /** Active replacement target files (supports 1→N splits); must match or beat the retired floor. */
  readonly replacedBy?: readonly string[] | undefined;
}

interface AstMutant {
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

interface TargetMutationSummary {
  readonly file: string;
  readonly tier?: MutationTargetTier | undefined;
  readonly zeroMutantContract?: ZeroMutantContract | undefined;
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
export const NEW_CORE_MIN_KILL_RATE_PCT = 85;

/** Existing measured lower floors for active core targets (grandfathered; never lowered further). */
export const LEGACY_LOWER_CORE_FLOORS: Readonly<Record<string, number>> = {
  "apps/server/src/realtime/scope-filter.ts": 37, "apps/server/src/services/ask/scope-narrowing.ts": 0,
  "apps/server/src/services/attachment-orphan-gc.ts": 0, "apps/server/src/services/entity-target-auth.ts": 75,
  "apps/server/src/services/import/commit/scope-preflight.ts": 12, "apps/server/src/services/sync/protected-fields.ts": 80,
  "apps/server/src/services/sync/pull/bootstrap.ts": 58, "apps/server/src/services/sync/pull/cvr.ts": 49,
  "apps/server/src/services/sync/pull/delta.ts": 62, "apps/server/src/services/sync/pull/helpers.ts": 71,
  "apps/server/src/services/sync/pull/scope.ts": 62, "apps/server/src/services/sync/pull/types.ts": 70,
  "apps/server/src/services/sync/sync-checksums-service.ts": 55, "apps/server/src/services/sync/sync-pull-service.ts": 74,
  "apps/server/src/services/sync/sync-push-alias-lookup.ts": 80, "apps/server/src/services/sync/sync-push-alias-rewrite.ts": 37,
  "apps/server/src/services/sync/sync-push-aliases.ts": 62, "apps/server/src/services/sync/sync-push-commands.ts": 49,
  "apps/server/src/services/sync/sync-push-comments-links.ts": 37, "apps/server/src/services/sync/sync-push-document-helpers.ts": 49,
  "apps/server/src/services/sync/sync-push-document-merge.ts": 74, "apps/server/src/services/sync/sync-push-document.ts": 24,
  "apps/server/src/services/sync/sync-push-entity-kernel.ts": 49, "apps/server/src/services/sync/sync-push-open-objects.ts": 75,
  "apps/server/src/services/sync/sync-push-outline-ops.ts": 37, "apps/server/src/services/sync/sync-push-outline.ts": 12,
  "apps/server/src/services/sync/sync-push-pdf-entities.ts": 37, "apps/server/src/services/sync/sync-push-service.ts": 37,
  "apps/server/src/services/sync/sync-push-tasks.ts": 62, "apps/server/src/services/sync/sync-push-work-items.ts": 12,
  "apps/server/src/services/sync/sync-push-workspace-entities.ts": 24, "apps/server/src/services/token-service.ts": 12,
  "packages/core/src/filter-rules.ts": 80, "packages/core/src/query/ast.ts": 80,
  "packages/core/src/query/compiler-clauses.ts": 80, "packages/core/src/query/compiler.ts": 75,
  "packages/core/src/sync/protocol.ts": 62, "packages/core/src/sync/schemas-ops.ts": 82,
  "packages/core/src/sync/schemas.ts": 80, "packages/sync-engine/src/core/alias-rewriter-helpers.ts": 0,
  "packages/sync-engine/src/core/alias-rewriter-ops.ts": 62, "packages/sync-engine/src/core/alias-rewriter.ts": 75,
  "packages/sync-engine/src/core/attachment-gc.ts": 80, "packages/sync-engine/src/core/attachment-refs.ts": 80,
  "packages/sync-engine/src/core/compactor-merge.ts": 24, "packages/sync-engine/src/core/compactor.ts": 80,
  "packages/sync-engine/src/core/conflict-duplicate-projection.ts": 24, "packages/sync-engine/src/core/conflict-resolution-helpers.ts": 49,
  "packages/sync-engine/src/core/dependency-graph-helpers.ts": 50, "packages/sync-engine/src/core/engine-bootstrap.ts": 24,
  "packages/sync-engine/src/core/engine-checksum-phase.ts": 62, "packages/sync-engine/src/core/engine-conflict-resolver.ts": 12,
  "packages/sync-engine/src/core/engine-cycle.ts": 80, "packages/sync-engine/src/core/engine-dead-letters.ts": 37,
  "packages/sync-engine/src/core/engine-drafts.ts": 80, "packages/sync-engine/src/core/engine-helpers.ts": 80,
  "packages/sync-engine/src/core/engine-lifecycle.ts": 80, "packages/sync-engine/src/core/engine-pull-apply.ts": 37,
  "packages/sync-engine/src/core/engine-pull-phase.ts": 62, "packages/sync-engine/src/core/engine-push-phase.ts": 55,
  "packages/sync-engine/src/core/engine-push-wire.ts": 80, "packages/sync-engine/src/core/engine.ts": 80,
  "packages/sync-engine/src/core/memory-outbox-store.ts": 49, "packages/sync-engine/src/core/memory-replica-store.ts": 74,
  "packages/sync-engine/src/core/quota.ts": 80, "packages/sync-engine/src/core/rebase-merge.ts": 37,
  "packages/sync-engine/src/core/rebase-outbox.ts": 49, "packages/sync-engine/src/core/rebase-replica.ts": 80,
  "packages/sync-engine/src/core/rebase.ts": 37, "packages/sync-engine/src/core/sdk-transport.ts": 80,
  "packages/sync-engine/src/core/protocol-mismatch-guard.ts": 75, "packages/sync-engine/src/core/memory-query-evaluator.ts": 75,
  "apps/server/src/mcp/handlers/ade-wake.ts": 0, "apps/server/src/mcp/handlers/core-spaces.ts": 24,
  "apps/server/src/mcp/resolvers.ts": 12, "apps/server/src/mcp/server.ts": 12,
  "apps/server/src/routes/api-v1.ts": 0, "apps/server/src/routes/v1/account.ts": 12,
  "apps/server/src/routes/v1/admin.ts": 37, "apps/server/src/routes/v1/attachments.ts": 37,
  "apps/server/src/routes/v1/bootstrap.ts": 30, "apps/server/src/routes/v1/briefings.ts": 47,
  "apps/server/src/routes/v1/calendar.ts": 53, "apps/server/src/routes/v1/context-packs.ts": 0,
  "apps/server/src/routes/v1/documents.ts": 49, "apps/server/src/routes/v1/entities.ts": 0,
  "apps/server/src/routes/v1/ingest-feeds-webhooks.ts": 53, "apps/server/src/routes/v1/pdf.ts": 49,
  "apps/server/src/routes/v1/spaces.ts": 20, "apps/server/src/routes/v1/threads.ts": 29,
  "packages/core/src/mcp/tool-builder.ts": 0, "packages/core/src/mcp/tools/comments.ts": 0,
  "packages/core/src/mcp/tools/entities.ts": 0,
  "packages/db/src/repositories/sqlite/stores/workspace-auth/space-ops.ts": 0,
  "packages/db/src/repositories/sqlite/sync-hydrate-core.ts": 50,
  "packages/db/src/repositories/sqlite/sync-hydrate-scope.ts": 75,
};

interface MutationVerdictInput {
  readonly total: number;
  readonly killed: number;
  readonly timeouts: number;
  readonly minKillRatePct: number;
  readonly zeroMutantContract?: ZeroMutantContract | undefined;
  readonly baselinePassed?: boolean | undefined;
}

interface MutationVerdict {
  readonly evaluated: number;
  readonly killRatePct: number;
  readonly timeoutRatePct: number;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

/**
 * Pure verdict for one target. Timeouts are inconclusive (never kills), the kill rate is measured
 * over mutants that reached a verdict, and a timeout share above the cap fails the target. Zero
 * AST mutants only pass when an explicit `zeroMutantContract` is declared and paired tests pass.
 */
export function evaluateMutationVerdict(input: MutationVerdictInput): MutationVerdict {
  const evaluated = input.total - input.timeouts;
  const failures: string[] = [];
  let killRatePct = 0;
  if (evaluated > 0) {
    killRatePct = Number(((input.killed / evaluated) * 100).toFixed(2));
  } else if (input.total === 0) {
    if (input.zeroMutantContract === undefined) {
      failures.push("invalid-target: active target produced 0 executable AST mutants without zeroMutantContract");
    } else if (input.baselinePassed !== true) {
      failures.push(`zeroMutantContract=${input.zeroMutantContract} requires passing paired tests`);
    } else {
      killRatePct = 100;
    }
  }
  const timeoutRatePct =
    input.total > 0 ? Number(((input.timeouts / input.total) * 100).toFixed(2)) : 0;
  if (input.total > 0 && killRatePct < input.minKillRatePct) {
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

/**
 * High-risk core boundaries (auth, scope, sync-core, query, pipeline, blob-gc, ssrf). A `--mutate`
 * filter touching one of these without a configured target fails closed (DEF-04) instead of
 * reporting `{ summaries: [], passed: true }`. Entries ending in `/` match directory prefixes;
 * entries without a trailing `/` match exact repository-relative files.
 */
const PROTECTED_MUTATION_PREFIXES = [
  "apps/server/src/auth/",
  "apps/server/src/security/",
  "apps/server/src/routes/v1/",
  "apps/server/src/routes/api-v1.ts",
  "apps/server/src/mcp/handlers/",
  "apps/server/src/mcp/resolvers.ts",
  "apps/server/src/mcp/server.ts",
  "packages/core/src/mcp/",
  "apps/server/src/services/attachment-binding-auth.ts",
  "apps/server/src/services/public-attachment-binding.ts",
  "apps/server/src/services/entity-target-auth.ts",
  "apps/server/src/services/token-service.ts",
  "packages/core/src/scope.ts",
  "packages/core/src/scope-rules.ts",
  "packages/core/src/thread-token-scope.ts",
  "packages/db/src/repositories/sqlite/scope-pushdown.ts",
  "packages/db/src/repositories/sqlite/stores/workspace-auth/",
  "packages/db/src/repositories/sqlite/sync-hydrate-scope.ts",
  "packages/db/src/repositories/sqlite/sync-hydrate-core.ts",
  "apps/server/src/services/scope-guard.ts",
  "apps/server/src/services/scope-rule-service.ts",
  "apps/server/src/services/ask/scope-narrowing.ts",
  "apps/server/src/services/import/commit/scope-preflight.ts",
  "apps/server/src/realtime/scope-filter.ts",
  "packages/core/src/sync/",
  "packages/sync-engine/src/core/",
  "apps/server/src/services/sync/",
  "packages/core/src/query/",
  "packages/core/src/filter-rules.ts",
  "packages/core/src/view-query.ts",
  "apps/server/src/application/",
  "apps/server/src/services/attachment-orphan-gc.ts",
  "apps/server/src/services/blob/",
  "apps/server/src/services/blob-workspace-lock.ts",
  "apps/server/src/services/inline-blob-refs.ts",
  "packages/db/src/repositories/sqlite/attachment-claim.ts",
  "packages/db/src/repositories/sqlite/stores/blob/",
  "apps/server/src/lib/ssrf-fetch.ts",
  "apps/server/src/lib/safe-unzip.ts",
  "apps/server/src/lib/docx/url-safety.ts",
] as const;

const MUTATION_SOURCE_RE = /\.[cm]?tsx?$/;
const MUTATION_NON_SOURCE_RE = /\.(?:test|spec)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

function normalizeMutationRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * The only legacy retired mutation targets allowed to stay unmapped: V3.4a/V3.4b physical
 * deletions with no successor target. Every other retired target must declare `replacedBy`.
 */
const LEGACY_UNMAPPED_RETIRED_FILES = new Set(["packages/sdk/src/offline-queue.ts"]);
const LEGACY_UNMAPPED_RETIRED_PREFIXES = ["packages/sync-engine/src/idb/"] as const;

function isLegacyUnmappedRetiredTarget(relPath: string): boolean {
  const normalized = normalizeMutationRelPath(relPath);
  return (
    LEGACY_UNMAPPED_RETIRED_FILES.has(normalized) ||
    LEGACY_UNMAPPED_RETIRED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

/** True when `relPath` is a protected high-risk core production source file. */
export function isProtectedMutationSource(relPath: string): boolean {
  const normalized = normalizeMutationRelPath(relPath);
  if (!MUTATION_SOURCE_RE.test(normalized) || MUTATION_NON_SOURCE_RE.test(normalized)) {
    return false;
  }
  return PROTECTED_MUTATION_PREFIXES.some((entry) =>
    entry.endsWith("/") ? normalized.startsWith(entry) : normalized === entry,
  );
}

function resolveTargetTier(target: MutationTargetConfig): MutationTargetTier {
  if (isProtectedMutationSource(target.file)) return "core";
  return target.tier ?? "advisory";
}

function findProtectedAdvisoryTargets(
  activeTargets: readonly MutationTargetConfig[],
): readonly string[] {
  return activeTargets
    .filter((target) => isProtectedMutationSource(target.file) && target.tier === "advisory")
    .map((target) => target.file);
}

function findInvalidCoreFloorTargets(
  activeTargets: readonly MutationTargetConfig[],
): readonly { readonly file: string; readonly minKillRatePct: number; readonly requiredFloor: number }[] {
  const invalid: Array<{ readonly file: string; readonly minKillRatePct: number; readonly requiredFloor: number }> = [];
  for (const target of activeTargets) {
    if (resolveTargetTier(target) !== "core") continue;
    const normalized = normalizeMutationRelPath(target.file);
    const requiredFloor = LEGACY_LOWER_CORE_FLOORS[normalized] ?? NEW_CORE_MIN_KILL_RATE_PCT;
    if (target.minKillRatePct < requiredFloor) {
      invalid.push({ file: target.file, minKillRatePct: target.minKillRatePct, requiredFloor });
    }
  }
  return invalid;
}

type MutationAuditFailureReason =
  | "unmatched-protected-sources"
  | "retired-target-still-exists"
  | "invalid-retired-replacement"
  | "missing-target"
  | "invalid-target";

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
  const tierSuffix = summary.tier ? `[${summary.tier}] ` : "";
  const evaluated = summary.total - summary.timeouts;
  if (summary.total === 0 && summary.zeroMutantContract) {
    console.log(
      `[mutation][${tag}] ${tierSuffix}${summary.file}: AST=0 [zeroMutantContract=${summary.zeroMutantContract}]`,
    );
  } else {
    console.log(
      `[mutation][${tag}] ${tierSuffix}${summary.file}: ${summary.killed}/${evaluated} killed (${summary.killRatePct}%, min ${summary.minKillRatePct}%)` +
        (summary.timeouts > 0
          ? ` [${summary.timeouts} timeout excluded from kill rate (${summary.timeoutRatePct}% <= ${MAX_TARGET_TIMEOUT_RATE_PCT}%)]`
          : ""),
    );
  }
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
}): Promise<{ readonly summary: TargetMutationSummary; readonly invalidTarget: boolean }> {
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
  const tier = resolveTargetTier(target);
  const sourceText = readFileSync(absTarget, "utf8");
  const mutants = collectAstMutants(target.file, sourceText, target.sampleLimit);

  if (mutants.length === 0 && target.zeroMutantContract === undefined) {
    const verdict = evaluateMutationVerdict({
      total: 0,
      killed: 0,
      timeouts: 0,
      minKillRatePct,
    });
    return {
      invalidTarget: true,
      summary: {
        file: target.file,
        tier,
        total: 0,
        killed: 0,
        timeouts: 0,
        survived: 0,
        killRatePct: verdict.killRatePct,
        minKillRatePct,
        timeoutRatePct: verdict.timeoutRatePct,
        maxTimeoutRatePct: MAX_TARGET_TIMEOUT_RATE_PCT,
        passed: verdict.passed,
        failures: verdict.failures,
        survivors: [],
      },
    };
  }

  const baseline = await runCommandStep({
    label: `baseline:${target.file}`,
    cmd: ["bun", "test", ...existingTests],
    cwd: baseRepoRoot,
    timeoutMs: 30_000,
  });

  if (mutants.length === 0 && target.zeroMutantContract !== undefined) {
    const verdict = evaluateMutationVerdict({
      total: 0,
      killed: 0,
      timeouts: 0,
      minKillRatePct,
      zeroMutantContract: target.zeroMutantContract,
      baselinePassed: baseline.exitCode === 0,
    });
    return {
      invalidTarget: !verdict.passed,
      summary: {
        file: target.file,
        tier,
        zeroMutantContract: target.zeroMutantContract,
        total: 0,
        killed: 0,
        timeouts: 0,
        survived: 0,
        killRatePct: verdict.killRatePct,
        minKillRatePct,
        timeoutRatePct: verdict.timeoutRatePct,
        maxTimeoutRatePct: MAX_TARGET_TIMEOUT_RATE_PCT,
        passed: verdict.passed,
        failures: verdict.failures,
        survivors: [],
      },
    };
  }

  if (baseline.exitCode !== 0) {
    throw new Error(
      `[mutation] Baseline tests failed for ${target.file}:\n${baseline.stdout}\n${baseline.stderr}`,
    );
  }
  if (target.zeroMutantContract !== undefined) {
    console.log(
      `[mutation] ${target.file}: ${mutants.length} AST mutant(s) detected; auto-resuming mutation testing past zeroMutantContract=${target.zeroMutantContract}.`,
    );
  }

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
    zeroMutantContract: target.zeroMutantContract,
  });
  return {
    invalidTarget: false,
    summary: {
      file: target.file,
      tier,
      ...(target.zeroMutantContract ? { zeroMutantContract: target.zeroMutantContract } : {}),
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
    },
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
  readonly invalidTargetFiles: string[];
}> {
  const { activeTargets, baseRepoRoot, thresholdOverride, concurrency } = params;
  const tmpRoot = mkdtempSync(join(tmpdir(), "inkade-mutation-"));
  const preloadPath = join(tmpRoot, "mutant-preload.ts");
  writeFileSync(preloadPath, PRELOAD_RUNNER_SOURCE, "utf8");
  const summaries: TargetMutationSummary[] = [];
  const missingTargetFiles: string[] = [];
  const invalidTargetFiles: string[] = [];

  try {
    for (const target of activeTargets) {
      const resolvedTarget = resolve(baseRepoRoot, target.file);
      const absTarget = existsSync(resolvedTarget) ? realpathSync(resolvedTarget) : resolvedTarget;
      const existingTests = target.tests.filter((t) => existsSync(resolve(baseRepoRoot, t)));
      const minKillRatePct = thresholdOverride ?? target.minKillRatePct;
      if (!existsSync(absTarget) || existingTests.length === 0) {
        const missingSummary = buildMissingTargetSummary(target.file, minKillRatePct);
        summaries.push(missingSummary);
        missingTargetFiles.push(target.file);
        logTargetMutationSummary(missingSummary);
        continue;
      }

      const { summary, invalidTarget } = await runTargetMutationCheck({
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
      if (invalidTarget) invalidTargetFiles.push(target.file);
      logTargetMutationSummary(summary);
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  return { summaries, missingTargetFiles, invalidTargetFiles };
}

export interface MutationAuditOptions {
  readonly mutateFiles?: readonly string[] | undefined;
  readonly thresholdOverride?: number | undefined;
  readonly maxConcurrency?: number | undefined;
  readonly reportJsonPath?: string | undefined;
  readonly repoRoot?: string | undefined;
}

function isTypeOnlyImport(stmt: ts.ImportDeclaration): boolean {
  const c = stmt.importClause;
  if (!c) return false;
  if (c.isTypeOnly) return true;
  return !c.name && !!c.namedBindings && ts.isNamedImports(c.namedBindings) &&
    c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((el) => el.isTypeOnly);
}

/**
 * Option (a): a changed protected source may only skip `--mutate` when it is retired or an
 * on-disk pure re-export/type barrel with zero AST mutants and no executable statements (DEF-04).
 */
function isOnDiskZeroMutantBarrel(baseRepoRoot: string, relFile: string): boolean {
  const absPath = resolve(baseRepoRoot, relFile);
  if (!existsSync(absPath)) return false;
  const sourceText = readFileSync(absPath, "utf8");
  if (collectAstMutants(relFile, sourceText, 1).length !== 0) return false;
  const extKind: Readonly<Record<string, ts.ScriptKind>> = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".js": ts.ScriptKind.JS, ".mjs": ts.ScriptKind.JS, ".cjs": ts.ScriptKind.JS };
  const kind = extKind[relFile.slice(relFile.lastIndexOf("."))] ?? ts.ScriptKind.TS;
  const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true, kind);
  return sf.statements.every((s) => (ts.isExportDeclaration(s) && s.moduleSpecifier !== undefined) || ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s) || (ts.isImportDeclaration(s) && isTypeOnlyImport(s)) || ts.isEmptyStatement(s));
}

function validateRetiredTargets(params: {
  readonly configuredTargets: readonly MutationTargetConfig[];
  readonly baseRepoRoot: string;
  readonly filterSet: ReadonlySet<string> | null;
}): { readonly reason: MutationAuditFailureReason; readonly files: readonly string[] } | null {
  const { configuredTargets, baseRepoRoot, filterSet } = params;
  const retiredTargets = configuredTargets.filter((t) => t.retired === true);
  const retiredStillExisting = retiredTargets
    .filter((t) => existsSync(resolve(baseRepoRoot, t.file)))
    .map((t) => t.file);
  if (retiredStillExisting.length > 0) {
    console.error(`[mutation] FAIL: retired mutation target(s) still exist on disk: ${retiredStillExisting.join(", ")}`);
    return { reason: "retired-target-still-exists", files: retiredStillExisting };
  }
  const targetByFile = new Map(configuredTargets.map((t) => [normalizeMutationRelPath(t.file), t]));
  const invalidFiles: string[] = [];
  const invalidErrors: string[] = [];
  const flag = (file: string, message: string): void => {
    invalidFiles.push(file);
    invalidErrors.push(message);
  };
  for (const retiredTarget of retiredTargets) {
    const retiredFile = normalizeMutationRelPath(retiredTarget.file);
    const replacements = retiredTarget.replacedBy;
    const unmappedLegacy =
      (!replacements || (Array.isArray(replacements) && replacements.length === 0)) &&
      isLegacyUnmappedRetiredTarget(retiredTarget.file);
    if (unmappedLegacy) continue;
    if (!Array.isArray(replacements) || replacements.length === 0) {
      flag(retiredTarget.file, `retired target "${retiredTarget.file}" must declare non-empty replacedBy`);
      continue;
    }
    for (const rawReplacement of replacements) {
      if (typeof rawReplacement !== "string" || rawReplacement.trim().length === 0) {
        flag(retiredTarget.file, `retired target "${retiredTarget.file}" has invalid replacedBy entry`);
        continue;
      }
      const replacementFile = normalizeMutationRelPath(rawReplacement);
      const replacement = targetByFile.get(replacementFile);
      if (!replacement) {
        flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" is not configured`);
      } else if (replacement.retired === true) {
        flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" is retired`);
      } else if (!(replacement.minKillRatePct >= retiredTarget.minKillRatePct)) {
        flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" minKillRatePct=${replacement.minKillRatePct}% < ${retiredTarget.minKillRatePct}%`);
      } else {
        const replacementAbs = resolve(baseRepoRoot, replacement.file);
        const existingTests = replacement.tests.filter((t) => existsSync(resolve(baseRepoRoot, t)));
        if (!existsSync(replacementAbs)) {
          flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" source file is missing on disk (unexecuted)`);
        } else if (existingTests.length === 0) {
          flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" has no existing test files (unexecuted)`);
        } else if (collectAstMutants(replacementFile, readFileSync(replacementAbs, "utf8"), 1).length === 0) {
          flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" has zero executable mutants (unexecuted)`);
        } else if (filterSet && filterSet.has(retiredFile) && !filterSet.has(replacementFile)) {
          flag(rawReplacement, `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" was not executed (excluded by --mutate filter)`);
        }
      }
    }
  }
  if (invalidErrors.length > 0) {
    console.error(`[mutation] FAIL: invalid retired target replacement(s):`);
    for (const message of invalidErrors) console.error(`  - ${message}`);
    return { reason: "invalid-retired-replacement", files: invalidFiles };
  }
  return null;
}

/**
 * Runs the mutation audit engine. `targetsOverride` is required here (no local default) so this
 * module never imports back from `../run-mutation-tests.ts`: the CLI entry point owns
 * `DEFAULT_MUTATION_TARGETS` and injects it through the wrapper.
 */
export async function runMutationAudit(
  options: MutationAuditOptions & { readonly targetsOverride: readonly MutationTargetConfig[] },
): Promise<MutationAuditResult> {
  const baseRepoRoot = options.repoRoot ? resolve(options.repoRoot) : REPO_ROOT;
  const configuredTargets = options.targetsOverride;
  const requestedFiles = options.mutateFiles?.length
    ? options.mutateFiles.map(normalizeMutationRelPath)
    : null;
  const filterSet = requestedFiles ? new Set(requestedFiles) : null;

  if (requestedFiles && requestedFiles.length > 0) {
    const activeTargetFiles = new Set(
      configuredTargets.filter((t) => !t.retired).map((t) => normalizeMutationRelPath(t.file)),
    );
    const retiredTargetFiles = new Set(
      configuredTargets.filter((t) => t.retired === true).map((t) => normalizeMutationRelPath(t.file)),
    );
    const unprotectedMisses = requestedFiles.filter(
      (file) =>
        isProtectedMutationSource(file) &&
        !activeTargetFiles.has(file) &&
        !retiredTargetFiles.has(file) &&
        !isOnDiskZeroMutantBarrel(baseRepoRoot, file),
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

  const retiredFailure = validateRetiredTargets({ configuredTargets, baseRepoRoot, filterSet });
  if (retiredFailure) {
    return { summaries: [], passed: false, failure: retiredFailure };
  }

  const targets = configuredTargets.filter(
    (t) => !filterSet || filterSet.has(normalizeMutationRelPath(t.file)),
  );

  const activeTargets = targets.filter((t) => t.retired !== true);
  if (activeTargets.length === 0) {
    console.log(
      "[mutation] No active mutation targets matched filter (docs/styles/tests or retired deleted targets).",
    );
    return { summaries: [], passed: true };
  }

  const downgradedProtected = findProtectedAdvisoryTargets(activeTargets);
  if (downgradedProtected.length > 0) {
    console.error("[mutation] FAIL: protected mutation target(s) cannot be downgraded to tier=\"advisory\":");
    for (const file of downgradedProtected) {
      console.error(`  - ${file}`);
    }
    return {
      summaries: [],
      passed: false,
      failure: { reason: "invalid-target", files: downgradedProtected },
    };
  }

  const invalidCoreFloors = findInvalidCoreFloorTargets(activeTargets);
  if (invalidCoreFloors.length > 0) {
    console.error("[mutation] FAIL: core mutation target(s) fell below required kill-rate floor:");
    for (const entry of invalidCoreFloors) {
      console.error(
        `  - ${entry.file}: minKillRatePct=${entry.minKillRatePct}% < required ${entry.requiredFloor}%`,
      );
    }
    return {
      summaries: [],
      passed: false,
      failure: { reason: "invalid-target", files: invalidCoreFloors.map((entry) => entry.file) },
    };
  }

  const concurrency = Math.max(
    1,
    options.maxConcurrency ?? Math.min(8, Math.max(2, availableParallelism())),
  );
  const { summaries, missingTargetFiles, invalidTargetFiles } = await executeActiveTargetsLoop({
    activeTargets,
    baseRepoRoot,
    thresholdOverride: options.thresholdOverride,
    concurrency,
  });

  const allPassed =
    summaries.every((s) => s.passed) &&
    missingTargetFiles.length === 0 &&
    invalidTargetFiles.length === 0;
  const reportPath = resolve(
    baseRepoRoot,
    options.reportJsonPath ?? "coverage/mutation-report.json",
  );
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), passed: allPassed, summaries }, null, 2)}\n`,
    "utf8",
  );

  if (missingTargetFiles.length > 0) {
    return { summaries, passed: false, failure: { reason: "missing-target", files: missingTargetFiles } };
  }
  if (invalidTargetFiles.length > 0) {
    return { summaries, passed: false, failure: { reason: "invalid-target", files: invalidTargetFiles } };
  }
  return { summaries, passed: allPassed };
}

export function parseMutationCli(argv: readonly string[]): {
  readonly mutateFiles: string[];
  readonly thresholdOverride?: number | undefined;
} {
  const mutateFiles: string[] = [];
  let thresholdOverride: number | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--mutate" && argv[i + 1]) {
      mutateFiles.push(...argv[++i]!.split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith("--mutate=")) {
      mutateFiles.push(...arg.slice(9).split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg === "--threshold" && argv[i + 1]) {
      thresholdOverride = Number(argv[++i]);
    } else if (arg.startsWith("--threshold=")) {
      thresholdOverride = Number(arg.slice(12));
    }
  }
  return { mutateFiles, thresholdOverride };
}
