#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export const DEFAULT_BASE_REF_CANDIDATES = ["8c6d5e06", "main"] as const;
export const MAX_ALLOWED_MCP_TOOL_COUNT = 42;

export interface GateIntegritySnapshot {
  readonly codeHealthTs?: string | undefined;
  readonly coverageRatchetTs?: string | undefined;
  readonly runMutationTestsTs?: string | undefined;
  readonly checkMcpSsotTs?: string | undefined;
  readonly kernelGateConfigJson?: string | undefined;
}

export interface GateIntegrityResult {
  readonly passed: boolean;
  readonly checkedFiles: number;
  readonly violations: readonly string[];
}

const PROTECTED_FILES = {
  codeHealthTs: "scripts/check-code-health.ts",
  coverageRatchetTs: "scripts/check-coverage-ratchet.ts",
  runMutationTestsTs: "scripts/run-mutation-tests.ts",
  checkMcpSsotTs: "scripts/check-mcp-ssot.ts",
  kernelGateConfigJson: "scripts/kernel-gate-config.json",
} as const;

const UNPARSEABLE = Symbol("UNPARSEABLE");
type AstMap = ReadonlyMap<string, ts.Expression>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTopLevelConsts(fileName: string, content: string): AstMap {
  const sf = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const consts = new Map<string, ts.Expression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) consts.set(decl.name.text, decl.initializer);
    }
  }
  return consts;
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function evalObjectLiteral(node: ts.ObjectLiteralExpression, consts: AstMap, seen: Set<string>): unknown {
  const obj: Record<string, unknown> = {};
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop)) return UNPARSEABLE;
    const key =
      ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name)
        ? prop.name.text
        : null;
    if (!key) return UNPARSEABLE;
    const val = evalAstValue(prop.initializer, consts, seen);
    if (val === UNPARSEABLE) return UNPARSEABLE;
    obj[key] = val;
  }
  return obj;
}

function evalAstValue(expr: ts.Expression, consts: AstMap, seen = new Set<string>()): unknown {
  const node = unwrapExpr(expr);
  if (ts.isIdentifier(node)) {
    const target = seen.has(node.text) ? undefined : consts.get(node.text);
    if (!target) return UNPARSEABLE;
    seen.add(node.text);
    const val = evalAstValue(target, consts, seen);
    seen.delete(node.text);
    return val;
  }
  if (ts.isNumericLiteral(node)) return Number.isFinite(Number(node.text)) ? Number(node.text) : UNPARSEABLE;
  if (ts.isPrefixUnaryExpression(node)) {
    const inner = evalAstValue(node.operand, consts, seen);
    if (typeof inner !== "number") return UNPARSEABLE;
    if (node.operator === ts.SyntaxKind.MinusToken) return -inner;
    return node.operator === ts.SyntaxKind.PlusToken ? inner : UNPARSEABLE;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
    return node.kind === ts.SyntaxKind.TrueKeyword;
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) {
    const items = node.elements.map((el) => evalAstValue(el, consts, seen));
    return items.includes(UNPARSEABLE) ? UNPARSEABLE : items;
  }
  return ts.isObjectLiteralExpression(node) ? evalObjectLiteral(node, consts, seen) : UNPARSEABLE;
}

function readConst(src: string, fileName: string, varName: string): { present: boolean; value: unknown } {
  const consts = parseTopLevelConsts(fileName, src);
  const expr = consts.get(varName);
  return expr ? { present: true, value: evalAstValue(expr, consts) } : { present: false, value: undefined };
}

function readPair(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  filePath: string,
  varName: string,
  label: string,
  violations: string[],
): { checked: number; baseVal: unknown; curVal: unknown } | null {
  if (baseSrc === undefined && curSrc === undefined) return null;
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${filePath} was deleted.`);
    return null;
  }
  if (baseSrc === undefined || curSrc === undefined) return null;
  const base = readConst(baseSrc, filePath, varName);
  if (!base.present || base.value === UNPARSEABLE) return null;
  const cur = readConst(curSrc, filePath, varName);
  if (!cur.present || cur.value === UNPARSEABLE) {
    violations.push(`[${label}] ${filePath}: ${varName} missing or invalid.`);
    return null;
  }
  return { checked: 1, baseVal: base.value, curVal: cur.value };
}

function auditCodeHealth(baseSrc: string | undefined, curSrc: string | undefined, label: string, violations: string[]): number {
  const pair = readPair(baseSrc, curSrc, PROTECTED_FILES.codeHealthTs, "HEALTH_RATCHET_CEILINGS", label, violations);
  if (!pair || !isPlainObject(pair.baseVal) || !isPlainObject(pair.curVal)) return baseSrc || curSrc ? 1 : 0;
  for (const [key, baseVal] of Object.entries(pair.baseVal)) {
    if (typeof baseVal !== "number") continue;
    const curVal = pair.curVal[key];
    if (typeof curVal !== "number") {
      violations.push(`[${label}] ${PROTECTED_FILES.codeHealthTs}: HEALTH_RATCHET_CEILINGS.${key} missing/non-numeric.`);
    } else if (curVal > baseVal) {
      violations.push(`[${label}] ${PROTECTED_FILES.codeHealthTs}: HEALTH_RATCHET_CEILINGS.${key} increased (${baseVal} -> ${curVal}).`);
    }
  }
  return 1;
}

function auditCoverageRatchet(baseSrc: string | undefined, curSrc: string | undefined, label: string, violations: string[]): number {
  const pair = readPair(baseSrc, curSrc, PROTECTED_FILES.coverageRatchetTs, "DEFAULT_COVERAGE_THRESHOLDS", label, violations);
  if (!pair || !Array.isArray(pair.baseVal) || !Array.isArray(pair.curVal)) return baseSrc || curSrc ? 1 : 0;
  const curByPrefix = new Map<string, Record<string, unknown>>();
  for (const item of pair.curVal) if (isPlainObject(item) && typeof item.prefix === "string") curByPrefix.set(item.prefix, item);
  for (const item of pair.baseVal) {
    if (!isPlainObject(item) || typeof item.prefix !== "string") continue;
    const curBucket = curByPrefix.get(item.prefix);
    if (!curBucket) {
      violations.push(`[${label}] ${PROTECTED_FILES.coverageRatchetTs}: bucket "${item.prefix}" was removed.`);
      continue;
    }
    for (const m of ["minLinePct", "minTrueSourceLinePct", "minInstrumentedFilePct"] as const) {
      const bVal = item[m];
      const cVal = curBucket[m];
      if (typeof bVal === "number" && (typeof cVal !== "number" || cVal < bVal)) {
        violations.push(`[${label}] ${PROTECTED_FILES.coverageRatchetTs}: "${item.prefix}".${m} lowered (${bVal} -> ${String(cVal)}).`);
      }
    }
    if (Array.isArray(item.requireInstrumentedFiles)) {
      const curReq = new Set(Array.isArray(curBucket.requireInstrumentedFiles) ? curBucket.requireInstrumentedFiles : []);
      for (const reqFile of item.requireInstrumentedFiles) {
        if (!curReq.has(reqFile)) {
          violations.push(`[${label}] ${PROTECTED_FILES.coverageRatchetTs}: "${item.prefix}".requireInstrumentedFiles removed "${String(reqFile)}".`);
        }
      }
    }
  }
  return 1;
}

function auditMutationTargets(baseSrc: string | undefined, curSrc: string | undefined, label: string, violations: string[]): number {
  const pair = readPair(baseSrc, curSrc, PROTECTED_FILES.runMutationTestsTs, "DEFAULT_MUTATION_TARGETS", label, violations);
  if (!pair || !Array.isArray(pair.baseVal) || !Array.isArray(pair.curVal)) return baseSrc || curSrc ? 1 : 0;
  const curByFile = new Map<string, Record<string, unknown>>();
  for (const item of pair.curVal) if (isPlainObject(item) && typeof item.file === "string") curByFile.set(item.file, item);
  for (const item of pair.baseVal) {
    if (!isPlainObject(item) || typeof item.file !== "string") continue;
    const curTarget = curByFile.get(item.file);
    if (!curTarget) {
      if (item.retired !== true) {
        violations.push(`[${label}] ${PROTECTED_FILES.runMutationTestsTs}: target "${item.file}" removed without retired: true.`);
      }
    } else if (typeof item.minKillRatePct === "number" && (typeof curTarget.minKillRatePct !== "number" || curTarget.minKillRatePct < item.minKillRatePct)) {
      violations.push(`[${label}] ${PROTECTED_FILES.runMutationTestsTs}: target "${item.file}".minKillRatePct lowered (${item.minKillRatePct} -> ${String(curTarget.minKillRatePct)}).`);
    }
  }
  return 1;
}

function auditMcpToolCap(baseSrc: string | undefined, curSrc: string, label: string, violations: string[]): void {
  const curCap = readConst(curSrc, PROTECTED_FILES.checkMcpSsotTs, "MAX_MCP_TOOL_COUNT");
  const baseCap = baseSrc ? readConst(baseSrc, PROTECTED_FILES.checkMcpSsotTs, "MAX_MCP_TOOL_COUNT") : null;
  if (baseCap?.present && !curCap.present) violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: MAX_MCP_TOOL_COUNT was removed.`);
  if (!curCap.present) return;
  if (typeof curCap.value !== "number") {
    violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: MAX_MCP_TOOL_COUNT is not numeric.`);
    return;
  }
  if (curCap.value > MAX_ALLOWED_MCP_TOOL_COUNT) {
    violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: MAX_MCP_TOOL_COUNT (${curCap.value}) > ${MAX_ALLOWED_MCP_TOOL_COUNT}.`);
  }
  if (baseCap?.present && typeof baseCap.value === "number" && curCap.value > baseCap.value) {
    violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: MAX_MCP_TOOL_COUNT increased (${baseCap.value} -> ${curCap.value}).`);
  }
}

function auditMcpBloatBaseline(baseSrc: string, curSrc: string, label: string, violations: string[]): void {
  const baseBloat = readConst(baseSrc, PROTECTED_FILES.checkMcpSsotTs, "LEGACY_MCP_BLOAT_BASELINE");
  const curBloat = readConst(curSrc, PROTECTED_FILES.checkMcpSsotTs, "LEGACY_MCP_BLOAT_BASELINE");
  if (!baseBloat.present || !curBloat.present) return;
  if (!isPlainObject(baseBloat.value) || !isPlainObject(curBloat.value)) {
    violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: LEGACY_MCP_BLOAT_BASELINE is not an object.`);
    return;
  }
  for (const [tool, curBound] of Object.entries(curBloat.value)) {
    const baseBound = baseBloat.value[tool];
    if (baseBound === undefined) violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: LEGACY_MCP_BLOAT_BASELINE added "${tool}".`);
    else if (typeof curBound === "number" && typeof baseBound === "number") {
      if (curBound > baseBound) violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: LEGACY_MCP_BLOAT_BASELINE["${tool}"] increased (${baseBound} -> ${curBound}).`);
    } else if (isPlainObject(curBound) && isPlainObject(baseBound)) {
      for (const [metric, cVal] of Object.entries(curBound)) {
        const bVal = baseBound[metric];
        if (typeof bVal !== "number" || typeof cVal !== "number" || cVal > bVal) {
          violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: LEGACY_MCP_BLOAT_BASELINE["${tool}"].${metric} regressed (${String(bVal)} -> ${String(cVal)}).`);
        }
      }
    } else violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs}: LEGACY_MCP_BLOAT_BASELINE["${tool}"] changed shape.`);
  }
}

function auditMcpSsot(baseSrc: string | undefined, curSrc: string | undefined, label: string, violations: string[]): number {
  if (baseSrc === undefined && curSrc === undefined) return 0;
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${PROTECTED_FILES.checkMcpSsotTs} was deleted.`);
    return 1;
  }
  if (curSrc === undefined) return 1;
  auditMcpToolCap(baseSrc, curSrc, label, violations);
  if (baseSrc !== undefined) auditMcpBloatBaseline(baseSrc, curSrc, label, violations);
  return 1;
}

function parseJsonObject(raw: string, diagPrefix: string, violations: string[]): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed)) return parsed;
    violations.push(`${diagPrefix} must be a JSON object.`);
  } catch (err) {
    violations.push(`${diagPrefix} invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return null;
}

function auditKernelGateConfig(baseJson: string | undefined, curJson: string | undefined, label: string, violations: string[]): number {
  if (baseJson === undefined && curJson === undefined) return 0;
  if (baseJson !== undefined && curJson === undefined) {
    violations.push(`[${label}] ${PROTECTED_FILES.kernelGateConfigJson} was deleted.`);
    return 1;
  }
  if (curJson === undefined) return 0;
  const curConfig = parseJsonObject(curJson, `[${label}] ${PROTECTED_FILES.kernelGateConfigJson}`, violations);
  if (!curConfig || baseJson === undefined) return 1;
  const baseConfig = parseJsonObject(baseJson, `[${label}] base ${PROTECTED_FILES.kernelGateConfigJson}`, violations);
  if (!baseConfig) return 1;
  if (baseConfig.phase === "v2" && curConfig.phase !== "v2") {
    violations.push(`[${label}] ${PROTECTED_FILES.kernelGateConfigJson}: phase regressed ("v2" -> ${JSON.stringify(curConfig.phase)}).`);
  }
  for (const field of ["legacySerializerAllowlist", "legacyMemoryPaginationAllowlist"] as const) {
    const baseArr = baseConfig[field];
    if (!Array.isArray(baseArr)) continue;
    const curArr = curConfig[field];
    if (!Array.isArray(curArr)) {
      violations.push(`[${label}] ${PROTECTED_FILES.kernelGateConfigJson}: ${field} missing or not an array.`);
      continue;
    }
    if (curArr.length > baseArr.length) violations.push(`[${label}] ${PROTECTED_FILES.kernelGateConfigJson}: ${field} grew (${baseArr.length} -> ${curArr.length}).`);
    const baseSet = new Set(baseArr.map((x) => JSON.stringify(x)));
    for (const item of curArr) {
      if (!baseSet.has(JSON.stringify(item))) violations.push(`[${label}] ${PROTECTED_FILES.kernelGateConfigJson}: ${field} added ${JSON.stringify(item)}.`);
    }
  }
  return 1;
}

export function auditGateIntegritySnapshots(base: GateIntegritySnapshot, current: GateIntegritySnapshot, label = "base"): GateIntegrityResult {
  const violations: string[] = [];
  const checkedFiles =
    auditCodeHealth(base.codeHealthTs, current.codeHealthTs, label, violations) +
    auditCoverageRatchet(base.coverageRatchetTs, current.coverageRatchetTs, label, violations) +
    auditMutationTargets(base.runMutationTestsTs, current.runMutationTestsTs, label, violations) +
    auditMcpSsot(base.checkMcpSsotTs, current.checkMcpSsotTs, label, violations) +
    auditKernelGateConfig(base.kernelGateConfigJson, current.kernelGateConfigJson, label, violations);
  return { passed: violations.length === 0, checkedFiles, violations };
}

function tryResolveSha(repoRoot: string, ref: string): string | null {
  const proc = spawnSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: repoRoot, encoding: "utf8" });
  const sha = proc.status === 0 ? proc.stdout?.trim() : "";
  return sha || null;
}

function loadSnapshot(reader: (relPath: string) => string | undefined): GateIntegritySnapshot {
  return {
    codeHealthTs: reader(PROTECTED_FILES.codeHealthTs),
    coverageRatchetTs: reader(PROTECTED_FILES.coverageRatchetTs),
    runMutationTestsTs: reader(PROTECTED_FILES.runMutationTestsTs),
    checkMcpSsotTs: reader(PROTECTED_FILES.checkMcpSsotTs),
    kernelGateConfigJson: reader(PROTECTED_FILES.kernelGateConfigJson),
  };
}

export function auditGateIntegrity(
  repoRoot: string = REPO_ROOT,
  explicitBaseRef: string | undefined = undefined,
): GateIntegrityResult & { readonly baseRef: string; readonly comparedRefs: readonly string[] } {
  const baseRef = explicitBaseRef ?? DEFAULT_BASE_REF_CANDIDATES.find((c) => tryResolveSha(repoRoot, c) !== null) ?? "HEAD";
  const baseSha = tryResolveSha(repoRoot, baseRef);
  if (!baseSha) {
    return { passed: false, checkedFiles: 0, violations: [`Base ref "${baseRef}" could not be resolved.`], baseRef, comparedRefs: [] };
  }
  const readRef = (ref: string) => (rel: string): string | undefined => {
    const proc = spawnSync("git", ["show", `${ref}:${rel}`], { cwd: repoRoot, encoding: "utf8" });
    return proc.status === 0 ? (proc.stdout ?? "") : undefined;
  };
  const currentSnap = loadSnapshot((rel) => (existsSync(resolve(repoRoot, rel)) ? readFileSync(resolve(repoRoot, rel), "utf8") : undefined));
  const headSha = tryResolveSha(repoRoot, "HEAD");
  const comparedRefs: string[] = [baseRef];
  const baseRes = auditGateIntegritySnapshots(loadSnapshot(readRef(baseRef)), currentSnap, baseRef);
  const violations = [...baseRes.violations];
  let checkedFiles = baseRes.checkedFiles;
  if (headSha && headSha !== baseSha) {
    comparedRefs.push("HEAD");
    const headRes = auditGateIntegritySnapshots(loadSnapshot(readRef("HEAD")), currentSnap, "HEAD");
    violations.push(...headRes.violations);
    checkedFiles = Math.max(checkedFiles, headRes.checkedFiles);
  }
  return { passed: violations.length === 0, checkedFiles, violations, baseRef, comparedRefs };
}

function main(): void {
  const argv = process.argv.slice(2);
  let baseRef: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--base-ref" && argv[i + 1]) {
      baseRef = argv[i + 1];
      i += 1;
    } else if (arg?.startsWith("--base-ref=")) baseRef = arg.slice("--base-ref=".length);
  }
  const result = auditGateIntegrity(REPO_ROOT, baseRef);
  if (json) console.log(JSON.stringify(result, null, 2));
  if (!result.passed) {
    console.error(`[check:gate-integrity] FAIL (${result.violations.length} violation(s)):`);
    for (const v of result.violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log(`[check:gate-integrity] PASS (${result.checkedFiles} gate surface(s) verified against [${result.comparedRefs.join(", ")}]).`);
}

if (import.meta.main) main();
