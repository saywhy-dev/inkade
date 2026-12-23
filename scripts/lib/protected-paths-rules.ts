/**
 * Controlled-exception rules and git diff helpers for the protected-path gate.
 * Kept separate from `scripts/check-protected-paths.ts` so every logic module stays well
 * below the 1,000-line health wall.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { isRecord, readConst } from "./ratchet-lock-helpers.ts";
import type { GovernanceMode, TaskKind } from "./protected-paths.ts";

export interface ChangedFileEntry {
  readonly path: string;
  readonly status: string;
}

export interface ExceptionContext {
  readonly repoRoot: string;
  readonly baseSha: string;
  readonly taskKind: TaskKind;
}

export type ExceptionVerdict =
  | { readonly status: "allowed"; readonly detail: string }
  | { readonly status: "not-applicable" }
  | { readonly status: "denied"; readonly detail: string };

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  return "";
}

function normalizeRelPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.?\//, "");
}

function runGit(repoRoot: string, args: readonly string[]): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const proc = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  return {
    status: proc.status,
    stdout: asText(proc.stdout),
    stderr: asText(proc.stderr),
  };
}

function describeGitError(stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed.length > 0 ? trimmed : "unknown error";
}

function parseNameStatus(output: string): ChangedFileEntry[] {
  const entries: ChangedFileEntry[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    const statusRaw = parts[0];
    const pathRaw = parts[1];
    if (statusRaw === undefined || pathRaw === undefined) continue;
    if (statusRaw.length === 0 || pathRaw.length === 0) continue;
    entries.push({
      path: normalizeRelPath(pathRaw),
      status: statusRaw.slice(0, 1),
    });
  }
  return entries;
}

export function collectChangedFiles(
  repoRoot: string,
  baseSha: string,
  mode: GovernanceMode,
): { readonly entries: readonly ChangedFileEntry[]; readonly error?: string | undefined } {
  const diffArgs =
    mode === "local"
      ? ["diff", "--name-status", "--no-renames", baseSha]
      : ["diff", "--name-status", "--no-renames", `${baseSha}...HEAD`];
  const diff = runGit(repoRoot, diffArgs);
  if (diff.status !== 0) {
    return {
      entries: [],
      error: `git diff could not collect changed files: ${describeGitError(diff.stderr)}`,
    };
  }
  const entries = parseNameStatus(diff.stdout);
  if (mode === "local") {
    const untracked = runGit(repoRoot, ["ls-files", "--others", "--exclude-standard"]);
    if (untracked.status !== 0) {
      return {
        entries: [],
        error: `git ls-files could not collect untracked files: ${describeGitError(untracked.stderr)}`,
      };
    }
    for (const rawPath of untracked.stdout.split(/\r?\n/)) {
      const path = normalizeRelPath(rawPath.trim());
      if (path.length > 0) entries.push({ path, status: "A" });
    }
  }
  const unique = new Map<string, ChangedFileEntry>();
  for (const entry of entries) unique.set(entry.path, entry);
  return { entries: [...unique.values()].sort((a, b) => a.path.localeCompare(b.path)) };
}

function readBaseContent(
  repoRoot: string,
  baseSha: string,
  relPath: string,
): string | undefined {
  const proc = runGit(repoRoot, ["show", `${baseSha}:${relPath}`]);
  if (proc.status !== 0) return undefined;
  return proc.stdout;
}

function readCurrentContent(repoRoot: string, relPath: string): string | undefined {
  const abs = resolve(repoRoot, relPath);
  if (!existsSync(abs)) return undefined;
  return readFileSync(abs, "utf8");
}

function baseContentOrEmpty(repoRoot: string, baseSha: string, relPath: string): string {
  const content = readBaseContent(repoRoot, baseSha, relPath);
  if (content === undefined) return "";
  return content;
}

function currentContentOrEmpty(repoRoot: string, relPath: string): string {
  const content = readCurrentContent(repoRoot, relPath);
  if (content === undefined) return "";
  return content;
}

// ---------------------------------------------------------------------------
// Controlled exception: `.eslint-suppressions/*.json` monotonic tightening
// ---------------------------------------------------------------------------

interface SuppressionRecord {
  readonly file: string;
  readonly rule: string;
  readonly count: number;
}

interface SuppressionParseResult {
  readonly ok: boolean;
  readonly entries: readonly SuppressionRecord[];
  readonly error?: string | undefined;
}

function parseSuppressionSource(source: string, label: string): SuppressionParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[check:protected-paths] ${label} is invalid JSON: ${message}`);
    return { ok: false, entries: [], error: `${label} is invalid JSON: ${message}` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, entries: [], error: `${label} must be a JSON object keyed by source path.` };
  }
  const entries: SuppressionRecord[] = [];
  for (const [file, rulesRaw] of Object.entries(parsed)) {
    if (!isRecord(rulesRaw)) {
      return { ok: false, entries: [], error: `${label}: entry "${file}" must map rule ids to counts.` };
    }
    for (const [rule, rawEntry] of Object.entries(rulesRaw)) {
      if (!isRecord(rawEntry) || typeof rawEntry.count !== "number") {
        return { ok: false, entries: [], error: `${label}: ${file} :: ${rule} is missing numeric count.` };
      }
      const count = rawEntry.count;
      if (!Number.isFinite(count) || !Number.isInteger(count) || count < 0) {
        return { ok: false, entries: [], error: `${label}: ${file} :: ${rule} has invalid count ${String(count)}.` };
      }
      entries.push({ file: normalizeRelPath(file), rule, count });
    }
  }
  return { ok: true, entries };
}

export function isSuppressionJsonPath(path: string): boolean {
  return path.startsWith(".eslint-suppressions/") && path.endsWith(".json");
}

function addSuppressionCounts(map: Map<string, SuppressionRecord>, entry: SuppressionRecord): void {
  const key = JSON.stringify([entry.file, entry.rule]);
  const existing = map.get(key);
  if (existing) {
    map.set(key, { ...existing, count: existing.count + entry.count });
  } else {
    map.set(key, entry);
  }
}

function suppressionParseFailure(parsed: SuppressionParseResult, fallback: string): string {
  if (parsed.error === undefined) return fallback;
  return parsed.error;
}

export function auditSuppressionChanges(
  repoRoot: string,
  baseSha: string,
  entries: readonly ChangedFileEntry[],
): readonly string[] {
  const baseMap = new Map<string, SuppressionRecord>();
  const curMap = new Map<string, SuppressionRecord>();
  const violations: string[] = [];
  for (const entry of entries) {
    const baseSrc = readBaseContent(repoRoot, baseSha, entry.path);
    const curSrc = readCurrentContent(repoRoot, entry.path);
    if (baseSrc !== undefined) {
      const parsed = parseSuppressionSource(baseSrc, `base ${entry.path}`);
      if (!parsed.ok) {
        violations.push(`[eslint-suppressions] ${suppressionParseFailure(parsed, `${entry.path} base parse failed`)}`);
      } else {
        for (const record of parsed.entries) addSuppressionCounts(baseMap, record);
      }
    }
    if (curSrc !== undefined) {
      const parsed = parseSuppressionSource(curSrc, `current ${entry.path}`);
      if (!parsed.ok) {
        violations.push(`[eslint-suppressions] ${suppressionParseFailure(parsed, `${entry.path} parse failed`)}`);
      } else {
        for (const record of parsed.entries) addSuppressionCounts(curMap, record);
      }
    }
  }
  if (violations.length > 0) return violations;

  const baseTotals = new Map<string, number>();
  const curTotals = new Map<string, number>();
  for (const record of baseMap.values()) {
    baseTotals.set(record.rule, (baseTotals.get(record.rule) || 0) + record.count);
  }
  for (const record of curMap.values()) {
    curTotals.set(record.rule, (curTotals.get(record.rule) || 0) + record.count);
  }
  for (const [rule, curTotal] of curTotals) {
    const baseTotal = baseTotals.get(rule);
    const knownBaseTotal = baseTotal === undefined ? 0 : baseTotal;
    if (curTotal > knownBaseTotal) {
      violations.push(
        `[eslint-suppressions] rule "${rule}" total count increased (${knownBaseTotal} -> ${curTotal}).`,
      );
    }
  }

  const releasedByRule = new Map<string, number>();
  for (const [key, baseRecord] of baseMap) {
    const curRecord = curMap.get(key);
    const curCount = curRecord === undefined ? 0 : curRecord.count;
    const released = Math.max(0, baseRecord.count - curCount);
    if (released > 0) {
      releasedByRule.set(
        baseRecord.rule,
        (releasedByRule.get(baseRecord.rule) || 0) + released,
      );
    }
  }
  for (const [key, curRecord] of curMap) {
    const baseRecord = baseMap.get(key);
    if (baseRecord !== undefined) {
      if (curRecord.count > baseRecord.count) {
        violations.push(
          `[eslint-suppressions] ${curRecord.file} :: ${curRecord.rule} count increased (${baseRecord.count} -> ${curRecord.count}).`,
        );
      }
      continue;
    }
    const released = releasedByRule.get(curRecord.rule);
    if (released === undefined || released <= 0) {
      violations.push(
        `[eslint-suppressions] new entry ${curRecord.file} :: ${curRecord.rule} has no removed or lowered old-path source.`,
      );
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Controlled exception: `scripts/check-domain-literals.ts` numeric caps down only
// ---------------------------------------------------------------------------

function unwrapExpr(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function numericLiteralValue(node: ts.Expression): number | null {
  const expr = unwrapExpr(node);
  if (ts.isNumericLiteral(expr)) {
    const value = Number(expr.text.replaceAll("_", ""));
    if (Number.isFinite(value)) return value;
    return null;
  }
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken) {
    const inner = numericLiteralValue(expr.operand);
    if (inner === null) return null;
    return -inner;
  }
  return null;
}

interface NumericCapAnalysis {
  readonly ok: boolean;
  readonly skeleton: string;
  readonly values: ReadonlyMap<string, number>;
  readonly error?: string | undefined;
}

function analyzeNumericCaps(source: string): NumericCapAnalysis {
  const sf = ts.createSourceFile("check-domain-literals.ts", source, ts.ScriptTarget.Latest, true);
  const replacements: Array<{ readonly start: number; readonly end: number }> = [];
  const values = new Map<string, number>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const value = numericLiteralValue(decl.initializer);
      if (value === null) continue;
      if (values.has(decl.name.text)) {
        return {
          ok: false,
          skeleton: source,
          values: new Map(),
          error: `duplicate numeric upper-bound constant ${decl.name.text}.`,
        };
      }
      values.set(decl.name.text, value);
      const literal = unwrapExpr(decl.initializer);
      replacements.push({ start: literal.getStart(sf), end: literal.getEnd() });
    }
  }
  let skeleton = source;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    skeleton =
      skeleton.slice(0, replacement.start) +
      "__INKADE_NUMERIC_CAP__" +
      skeleton.slice(replacement.end);
  }
  return { ok: true, skeleton, values };
}

function analysisErrorSuffix(analysis: NumericCapAnalysis): string {
  if (analysis.error === undefined) return "unknown error";
  return analysis.error;
}

function auditDomainLiteralTightening(
  baseSrc: string | undefined,
  curSrc: string | undefined,
): readonly string[] {
  if (baseSrc === undefined) return ["base scripts/check-domain-literals.ts could not be read."];
  if (curSrc === undefined) return ["scripts/check-domain-literals.ts was deleted."];
  const base = analyzeNumericCaps(baseSrc);
  if (!base.ok) return [`base scripts/check-domain-literals.ts is unparseable: ${analysisErrorSuffix(base)}`];
  const cur = analyzeNumericCaps(curSrc);
  if (!cur.ok) return [`scripts/check-domain-literals.ts is unparseable: ${analysisErrorSuffix(cur)}`];
  const violations: string[] = [];
  if (base.skeleton !== cur.skeleton) {
    violations.push(
      "changed logic or non-numeric source outside top-level numeric upper-bound constant values.",
    );
  }
  for (const [name, baseValue] of base.values) {
    const curValue = cur.values.get(name);
    if (curValue === undefined) {
      violations.push(`removed numeric upper-bound constant ${name}.`);
    } else if (curValue > baseValue) {
      violations.push(`numeric upper-bound constant ${name} increased (${baseValue} -> ${curValue}).`);
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Controlled exception: `scripts/lib/domain-literal-open-strings.ts` delete/converge only
// ---------------------------------------------------------------------------

interface OpenStringEntry {
  readonly file: string;
  readonly symbol: string;
  readonly literal: string;
  readonly category: string;
  readonly reason: string;
}

interface OpenStringsAnalysis {
  readonly ok: boolean;
  readonly skeleton: string;
  readonly entries: ReadonlyMap<string, OpenStringEntry>;
  readonly error?: string | undefined;
}

const OPEN_STRING_CONVERGENCE_TARGETS: Readonly<Record<string, readonly string[]>> = {
  legacy_raw_record: ["wire_boundary", "external_protocol", "third_party_type"],
  local_ui_state: ["wire_boundary", "external_protocol", "third_party_type"],
};

function openStringKey(file: string, symbol: string, literal: string): string {
  return JSON.stringify([file, symbol, literal]);
}

function analyzeOpenStrings(source: string): OpenStringsAnalysis {
  const sf = ts.createSourceFile(
    "domain-literal-open-strings.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  let registryStatement: ts.VariableStatement | null = null;
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === "OPEN_STRING_REGISTRY") {
        registryStatement = stmt;
      }
    }
  }
  if (!registryStatement) {
    return {
      ok: false,
      skeleton: source,
      entries: new Map(),
      error: "OPEN_STRING_REGISTRY declaration was not found.",
    };
  }
  const skeleton =
    source.slice(0, registryStatement.getStart(sf)) +
    "__INKADE_OPEN_STRING_REGISTRY__" +
    source.slice(registryStatement.getEnd());
  const raw = readConst(source, "OPEN_STRING_REGISTRY");
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      skeleton,
      entries: new Map(),
      error: "OPEN_STRING_REGISTRY could not be statically parsed as an array.",
    };
  }
  const entries = new Map<string, OpenStringEntry>();
  for (const item of raw) {
    if (!isRecord(item)) {
      return {
        ok: false,
        skeleton,
        entries: new Map(),
        error: "OPEN_STRING_REGISTRY entry must be an object.",
      };
    }
    if (
      typeof item.file !== "string" ||
      typeof item.symbol !== "string" ||
      typeof item.category !== "string" ||
      typeof item.reason !== "string"
    ) {
      return {
        ok: false,
        skeleton,
        entries: new Map(),
        error: "OPEN_STRING_REGISTRY entry is missing string file/symbol/category/reason fields.",
      };
    }
    if (item.literal !== undefined && typeof item.literal !== "string") {
      return {
        ok: false,
        skeleton,
        entries: new Map(),
        error: "OPEN_STRING_REGISTRY literal must be a string.",
      };
    }
    let literal = "";
    if (typeof item.literal === "string") literal = item.literal;
    entries.set(openStringKey(item.file, item.symbol, literal), {
      file: item.file,
      symbol: item.symbol,
      literal,
      category: item.category,
      reason: item.reason,
    });
  }
  return { ok: true, skeleton, entries };
}

function openStringsErrorSuffix(analysis: OpenStringsAnalysis): string {
  if (analysis.error === undefined) return "unknown error";
  return analysis.error;
}

function convergenceTargets(category: string): readonly string[] {
  const targets = OPEN_STRING_CONVERGENCE_TARGETS[category];
  if (targets === undefined) return [];
  return targets;
}

function auditOpenStringsTightening(
  baseSrc: string | undefined,
  curSrc: string | undefined,
): readonly string[] {
  if (baseSrc === undefined) return ["base scripts/lib/domain-literal-open-strings.ts could not be read."];
  if (curSrc === undefined) return ["scripts/lib/domain-literal-open-strings.ts was deleted."];
  const base = analyzeOpenStrings(baseSrc);
  if (!base.ok) return [`base domain-literal-open-strings.ts is unparseable: ${openStringsErrorSuffix(base)}`];
  const cur = analyzeOpenStrings(curSrc);
  if (!cur.ok) return [`domain-literal-open-strings.ts is unparseable: ${openStringsErrorSuffix(cur)}`];
  const violations: string[] = [];
  if (base.skeleton !== cur.skeleton) {
    violations.push("changed helper logic or declarations outside OPEN_STRING_REGISTRY entries.");
  }
  for (const [key, curEntry] of cur.entries) {
    const baseEntry = base.entries.get(key);
    if (!baseEntry) {
      violations.push(`added new OPEN_STRING_REGISTRY entry ${curEntry.file} :: ${curEntry.symbol}.`);
      continue;
    }
    if (curEntry.category !== baseEntry.category) {
      const allowed = convergenceTargets(baseEntry.category);
      if (!allowed.includes(curEntry.category)) {
        violations.push(
          `changed category for ${curEntry.file} :: ${curEntry.symbol} from ${baseEntry.category} to ${curEntry.category} (not a narrowing transition).`,
        );
      }
    } else if (curEntry.reason !== baseEntry.reason) {
      violations.push(
        `changed reason for ${curEntry.file} :: ${curEntry.symbol} without a narrowing category transition.`,
      );
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Controlled exception: `packages/core/src/contracts/parity/**` additive only
// ---------------------------------------------------------------------------

type ParityValue =
  | string
  | number
  | boolean
  | null
  | { readonly __object: Readonly<Record<string, ParityValue>> }
  | { readonly __keyedArray: Readonly<Record<string, ParityValue>> }
  | { readonly __array: readonly ParityValue[] }
  | { readonly __identifier: string }
  | { readonly __other: string };

const PARITY_DISPOSITION_RANKS: Readonly<Record<string, number>> = {
  roundtrip: 4,
  server_managed: 3,
  remapped: 2,
  unsupported_block_migration: 1,
};
const PARITY_IDENTITY_KEYS = ["field", "key", "name", "id"] as const;

function parityPropertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function parityObjectValue(value: ParityValue): Readonly<Record<string, ParityValue>> | null {
  if (typeof value !== "object" || value === null) return null;
  if ("__object" in value) return value.__object;
  return null;
}

function parityIdentityKey(value: ParityValue): string | null {
  const obj = parityObjectValue(value);
  if (!obj) return null;
  for (const key of PARITY_IDENTITY_KEYS) {
    const candidate = obj[key];
    if (typeof candidate === "string") return key;
  }
  return null;
}

function convertParityArray(
  elements: readonly ts.Expression[],
  sf: ts.SourceFile,
): ParityValue {
  const values = elements.map((el) => convertParityExpr(el, sf));
  const firstValue = values[0];
  if (firstValue !== undefined) {
    const identityKey = parityIdentityKey(firstValue);
    if (identityKey !== null) {
      const keyed: Record<string, ParityValue> = {};
      let keyedUsable = true;
      for (const value of values) {
        const obj = parityObjectValue(value);
        const id = obj?.[identityKey];
        if (typeof id !== "string" || Object.hasOwn(keyed, id)) {
          keyedUsable = false;
          break;
        }
        keyed[id] = value;
      }
      if (keyedUsable) return { __keyedArray: keyed };
    }
  }
  return { __array: values };
}

function convertParityExpr(node: ts.Expression, sf: ts.SourceFile): ParityValue {
  const expr = unwrapExpr(node);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return Number(expr.text.replaceAll("_", ""));
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (expr.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isIdentifier(expr)) return { __identifier: expr.text };
  if (ts.isArrayLiteralExpression(expr)) {
    const elementExpressions: ts.Expression[] = [];
    for (const el of expr.elements) {
      if (ts.isSpreadElement(el)) return { __other: expr.getText(sf) };
      elementExpressions.push(el);
    }
    return convertParityArray(elementExpressions, sf);
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const obj: Record<string, ParityValue> = {};
    for (const prop of expr.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key = parityPropertyName(prop.name);
        if (key === null || Object.hasOwn(obj, key)) return { __other: expr.getText(sf) };
        obj[key] = convertParityExpr(prop.initializer, sf);
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        if (Object.hasOwn(obj, prop.name.text)) return { __other: expr.getText(sf) };
        obj[prop.name.text] = { __identifier: prop.name.text };
      } else {
        return { __other: expr.getText(sf) };
      }
    }
    return { __object: obj };
  }
  return { __other: expr.getText(sf) };
}

interface ParityModule {
  readonly vars: ReadonlyMap<string, ParityValue>;
  readonly otherStatements: ReadonlySet<string>;
}

function extractParityModule(source: string): {
  readonly ok: boolean;
  readonly module?: ParityModule | undefined;
  readonly error?: string | undefined;
} {
  const sf = ts.createSourceFile("parity.ts", source, ts.ScriptTarget.Latest, true);
  const vars = new Map<string, ParityValue>();
  const otherStatements = new Set<string>();
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      let allConverted = true;
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) {
          allConverted = false;
          continue;
        }
        if (vars.has(decl.name.text)) {
          return { ok: false, error: `duplicate parity declaration ${decl.name.text}.` };
        }
        vars.set(decl.name.text, convertParityExpr(decl.initializer, sf));
      }
      if (!allConverted) otherStatements.add(stmt.getText(sf).trim());
      continue;
    }
    const text = stmt.getText(sf).trim();
    if (text.length > 0) otherStatements.add(text);
  }
  return { ok: true, module: { vars, otherStatements } };
}

function parityModuleError(prefix: string, error: string | undefined): string {
  if (error === undefined) return `${prefix} parity file is unparseable: unknown error.`;
  return `${prefix} parity file is unparseable: ${error}`;
}

function diffParityValues(
  base: ParityValue,
  cur: ParityValue,
  path: string,
  violations: string[],
): void {
  if (typeof base === "string" && typeof cur === "string") {
    if (base === cur) return;
    const baseRank = PARITY_DISPOSITION_RANKS[base];
    const curRank = PARITY_DISPOSITION_RANKS[cur];
    if (baseRank !== undefined && curRank !== undefined) {
      if (curRank < baseRank) {
        violations.push(`weakened disposition at ${path} (${base} -> ${cur}).`);
      }
      return;
    }
    violations.push(`changed existing value at ${path} (${base} -> ${cur}).`);
    return;
  }
  if (typeof base !== "object" || base === null || typeof cur !== "object" || cur === null) {
    if (base !== cur) violations.push(`changed existing value at ${path}.`);
    return;
  }
  if ("__object" in base && "__object" in cur) {
    for (const [key, baseChild] of Object.entries(base.__object)) {
      if (!Object.hasOwn(cur.__object, key)) {
        violations.push(`deleted parity field ${path}.${key}.`);
        continue;
      }
      const curChild = cur.__object[key] as ParityValue;
      diffParityValues(baseChild, curChild, `${path}.${key}`, violations);
    }
    return;
  }
  if ("__keyedArray" in base && "__keyedArray" in cur) {
    for (const [key, baseChild] of Object.entries(base.__keyedArray)) {
      if (!Object.hasOwn(cur.__keyedArray, key)) {
        violations.push(`deleted parity field entry ${path}[${key}].`);
        continue;
      }
      const curChild = cur.__keyedArray[key] as ParityValue;
      diffParityValues(baseChild, curChild, `${path}[${key}]`, violations);
    }
    return;
  }
  if ("__array" in base && "__array" in cur) {
    if (cur.__array.length < base.__array.length) {
      violations.push(`deleted parity entry from ${path}.`);
    }
    base.__array.forEach((baseChild, index) => {
      const curChild = cur.__array[index];
      if (curChild === undefined) return;
      diffParityValues(baseChild, curChild, `${path}[${index}]`, violations);
    });
    return;
  }
  if (base !== cur) {
    const baseText = JSON.stringify(base);
    const curText = JSON.stringify(cur);
    if (baseText !== curText) violations.push(`changed parity value at ${path}.`);
  }
}

function auditParityAdditive(
  baseSrc: string | undefined,
  curSrc: string | undefined,
): readonly string[] {
  if (baseSrc === undefined) return [];
  if (curSrc === undefined) return ["parity file was deleted."];
  const base = extractParityModule(baseSrc);
  if (!base.ok || !base.module) return [parityModuleError("base", base.error)];
  const cur = extractParityModule(curSrc);
  if (!cur.ok || !cur.module) return [parityModuleError("current", cur.error)];
  const violations: string[] = [];
  for (const [name, baseValue] of base.module.vars) {
    if (!cur.module.vars.has(name)) {
      violations.push(`deleted parity declaration ${name}.`);
      continue;
    }
    diffParityValues(baseValue, cur.module.vars.get(name) as ParityValue, name, violations);
  }
  for (const statement of base.module.otherStatements) {
    if (!cur.module.otherStatements.has(statement)) {
      violations.push("removed or modified parity module statement/type declaration.");
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Controlled exception dispatch
// ---------------------------------------------------------------------------

export function evaluateControlledException(
  entry: ChangedFileEntry,
  context: ExceptionContext,
): ExceptionVerdict {
  const baseSrc = readBaseContent(context.repoRoot, context.baseSha, entry.path);
  const curSrc = readCurrentContent(context.repoRoot, entry.path);
  if (entry.path === "scripts/check-domain-literals.ts") {
    if (context.taskKind !== "feature" && context.taskKind !== "refactor") {
      return {
        status: "denied",
        detail: `numeric-cap tightening exception is only allowed for feature/refactor, not ${context.taskKind}.`,
      };
    }
    const violations = auditDomainLiteralTightening(baseSrc, curSrc);
    if (violations.length === 0) {
      return { status: "allowed", detail: "numeric upper-bound caps lowered or unchanged" };
    }
    return { status: "denied", detail: violations.join(" ") };
  }
  if (entry.path === "scripts/lib/domain-literal-open-strings.ts") {
    if (context.taskKind !== "feature" && context.taskKind !== "refactor") {
      return {
        status: "denied",
        detail: `OPEN_STRING_REGISTRY tightening exception is only allowed for feature/refactor, not ${context.taskKind}.`,
      };
    }
    const violations = auditOpenStringsTightening(baseSrc, curSrc);
    if (violations.length === 0) {
      return { status: "allowed", detail: "OPEN_STRING_REGISTRY entries deleted or narrowed" };
    }
    return { status: "denied", detail: violations.join(" ") };
  }
  if (entry.path.startsWith("packages/core/src/contracts/parity/")) {
    if (context.taskKind !== "feature") {
      return {
        status: "denied",
        detail: `parity additive exception is only allowed for feature, not ${context.taskKind}.`,
      };
    }
    const violations = auditParityAdditive(baseSrc, curSrc);
    if (violations.length === 0) {
      if (baseSrc === undefined) return { status: "allowed", detail: "new parity file" };
      return { status: "allowed", detail: "parity entries additive-only" };
    }
    return { status: "denied", detail: violations.join(" ") };
  }
  return { status: "not-applicable" };
}

// ---------------------------------------------------------------------------
// Refactor / coverage task-kind audits
// ---------------------------------------------------------------------------

function matchCount(source: string, pattern: RegExp): number {
  const matched = source.match(pattern);
  if (matched === null) return 0;
  return matched.length;
}

function countTestAssertions(source: string): number {
  const declarationTokens = matchCount(source, /\b(?:it|test|assert)\b/g);
  const expectationTokens = matchCount(source, /\bexpect(?:\s*\.\s*soft)?\b/g);
  return declarationTokens + expectationTokens;
}

export function auditRefactorAssertions(
  repoRoot: string,
  baseSha: string,
  entries: readonly ChangedFileEntry[],
): readonly string[] {
  let baseTotal = 0;
  let curTotal = 0;
  for (const entry of entries) {
    if (!/\.test\.tsx?$/.test(entry.path)) continue;
    const baseSrc = baseContentOrEmpty(repoRoot, baseSha, entry.path);
    const curSrc = currentContentOrEmpty(repoRoot, entry.path);
    baseTotal += countTestAssertions(baseSrc);
    curTotal += countTestAssertions(curSrc);
  }
  if (curTotal < baseTotal) {
    return [
      `[refactor] test it/test/expect/expect.soft/assert occurrences net decreased (${baseTotal} -> ${curTotal}); weak-assertion substitution remains subject to review/mutation testing.`,
    ];
  }
  return [];
}

const PRODUCTION_SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss)$/;

function isTestFilePath(path: string): boolean {
  if (/(?:^|\/)__(?:tests|test)__\//.test(path)) return true;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) return true;
  if (/(?:^|\/)src\/test\//.test(path)) return true;
  if (/(?:^|\/)test-(?:utils|helpers)\.[cm]?[jt]sx?$/.test(path)) return true;
  return /(?:^|\/)fixtures\//.test(path);
}

export function auditCoverageProductionChanges(
  entries: readonly ChangedFileEntry[],
): readonly string[] {
  const violations: string[] = [];
  for (const entry of entries) {
    if (!PRODUCTION_SOURCE_EXT_RE.test(entry.path)) continue;
    if (isTestFilePath(entry.path)) continue;
    violations.push(
      `[coverage] non-test production source file modified: ${entry.path}. Coverage tasks may only modify test files.`,
    );
  }
  return violations;
}
