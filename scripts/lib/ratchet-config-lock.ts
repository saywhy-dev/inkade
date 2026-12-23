/**
 * Locks gate configuration constants themselves (scan roots, extensions, exempt sets,
 * self-exclusion allowlist, path classification tables, allowlists, and per-reason
 * expected-error budgets) so weakening a detector fails `check:ratchet-lock`.
 */
import * as ts from "typescript";
import {
  isFiniteNum,
  isRecord,
  readConst,
  readNumericBudgetMap,
  readRegexLiteral,
  readStringSet,
} from "./ratchet-lock-helpers.ts";

export interface GateConfigSnapshot {
  readonly health?: string | undefined;
  readonly codeSmellMetrics?: string | undefined;
  readonly codeSmellPathClassification?: string | undefined;
  readonly codeSmellAllowlist?: string | undefined;
  readonly codeHealthReport?: string | undefined;
  readonly catchLoggingAudit?: string | undefined;
  readonly codeHygieneGuards?: string | undefined;
  readonly protectedPaths?: string | undefined;
  readonly diffBudget?: string | undefined;
  readonly domainLiteralAnalysis?: string | undefined;
  readonly domainLiteralOpenStrings?: string | undefined;
  readonly domainLiterals?: string | undefined;
  readonly domainLiteralExtended?: string | undefined;
  readonly mutationRunner?: string | undefined;
  readonly verifyNativePlugins?: string | undefined;
}

export const GATE_CONFIG_FILES = {
  codeSmellMetrics: "scripts/lib/code-smell-metrics.ts",
  codeSmellPathClassification: "scripts/lib/code-smell-path-classification.ts",
  codeSmellAllowlist: "scripts/lib/code-smell-allowlist.ts",
  codeHealthReport: "scripts/lib/code-health-report.ts",
  catchLoggingAudit: "scripts/lib/catch-logging-audit.ts",
  codeHygieneGuards: "scripts/lib/code-hygiene-guards.ts",
  protectedPaths: "scripts/lib/protected-paths.ts",
  diffBudget: "scripts/check-diff-budget.ts",
  domainLiteralAnalysis: "scripts/lib/domain-literal-analysis.ts",
  domainLiteralOpenStrings: "scripts/lib/domain-literal-open-strings.ts",
  domainLiterals: "scripts/check-domain-literals.ts",
  domainLiteralExtended: "scripts/lib/domain-literal-extended.ts",
  mutationRunner: "scripts/lib/mutation-runner.ts",
  verifyNativePlugins: "apps/mobile/scripts/verify-native-plugins.ts",
} as const;

/**
 * Deterministic static 1:1 package-migration path remaps for Slice 3.1a.
 * Kept static inside this Tier G1 module (no PR-only governance env checks) so both PR
 * checks and post-merge push CI evaluate migrations identically.
 */
export const PACKAGE_PATH_REMAPS: Readonly<Record<string, string>> = {
  "packages/sdk/src/react/sync/": "packages/client-runtime/src/sync/",
  "packages/sdk/src/react/replica/": "packages/client-runtime/src/replica/",
  "packages/sdk/src/react/replica/replica-cache-sync.ts":
    "packages/client-runtime/src/replica/replica-cache-sync.ts",
};

function buildReversePathRemaps(
  remaps: Readonly<Record<string, string>>,
): ReadonlyMap<string, readonly string[]> {
  const reverse = new Map<string, string[]>();
  for (const [oldPath, newPath] of Object.entries(remaps)) {
    const existing = reverse.get(newPath);
    if (existing) {
      existing.push(oldPath);
    } else {
      reverse.set(newPath, [oldPath]);
    }
  }
  return reverse;
}

function readStringArray(source: string, name: string): readonly string[] | undefined {
  const val = readConst(source, name);
  if (!Array.isArray(val)) return undefined;
  return val.every((item): item is string => typeof item === "string") ? val : undefined;
}

function lockSupersetList(
  file: string,
  constName: string,
  baseSrc: string,
  curSrc: string,
  label: string,
  violations: string[],
  kind: "array" | "set",
  remaps?: Readonly<Record<string, string>>,
): void {
  const reader = kind === "array" ? readStringArray : readStringSet;
  const baseList = reader(baseSrc, constName);
  if (baseList === undefined) return;
  const curList = reader(curSrc, constName);
  if (curList === undefined) {
    violations.push(`[${label}] ${file}: ${constName} was removed or made unparseable.`);
    return;
  }
  const curSet = new Set(curList);
  const reverseRemaps = remaps ? buildReversePathRemaps(remaps) : null;
  const claimedTargets = new Set<string>();
  for (const item of baseList) {
    if (curSet.has(item)) continue;
    const mapped = remaps && Object.hasOwn(remaps, item) ? remaps[item] : undefined;
    const sources = mapped !== undefined && reverseRemaps ? reverseRemaps.get(mapped) : undefined;
    if (
      mapped !== undefined &&
      sources?.length === 1 &&
      curSet.has(mapped) &&
      !claimedTargets.has(mapped)
    ) {
      claimedTargets.add(mapped);
      continue;
    }
    violations.push(`[${label}] ${file}: ${constName} removed required entry "${item}".`);
  }
}

export function lockStringListSuperset(
  file: string,
  constName: string,
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  const baseList = readStringArray(baseSrc, constName);
  if (baseList === undefined) return;
  const curList = readStringArray(curSrc, constName);
  if (curList === undefined) {
    violations.push(`[${label}] ${file}: ${constName} was removed or made unparseable.`);
    return;
  }
  const curSet = new Set(curList);
  for (const item of baseList) {
    if (!curSet.has(item)) {
      violations.push(`[${label}] ${file}: ${constName} removed required entry "${item}".`);
    }
  }
}

interface RegistryEntryRecord {
  readonly file: string;
  readonly symbol: string;
  readonly literal: string;
}

function readRegistryEntries(
  source: string,
  constName: string,
): readonly RegistryEntryRecord[] | undefined {
  const raw = readConst(source, constName);
  if (!Array.isArray(raw)) return undefined;
  const entries: RegistryEntryRecord[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return undefined;
    if (typeof entry.file !== "string" || typeof entry.symbol !== "string") return undefined;
    let literal = "";
    if (typeof entry.literal === "string") literal = entry.literal;
    entries.push({
      file: entry.file,
      symbol: entry.symbol,
      literal,
    });
  }
  return entries;
}

function registryEntryKey(entry: RegistryEntryRecord): string {
  return JSON.stringify([entry.file, entry.symbol, entry.literal]);
}

function countRegistryEntries(entries: readonly RegistryEntryRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = registryEntryKey(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function getUniqueRemappedOldKey(
  entry: RegistryEntryRecord,
  remaps: Readonly<Record<string, string>>,
  reverseRemaps: ReadonlyMap<string, readonly string[]>,
): string | undefined {
  const oldPaths = reverseRemaps.get(entry.file);
  if (oldPaths?.length !== 1) return undefined;
  const oldPath = oldPaths[0];
  if (oldPath === undefined || !Object.hasOwn(remaps, oldPath) || remaps[oldPath] !== entry.file) {
    return undefined;
  }
  return registryEntryKey({
    file: oldPath,
    symbol: entry.symbol,
    literal: entry.literal,
  });
}

function tryConsumeRemappedEntry(
  entry: RegistryEntryRecord,
  deficit: number,
  baseCounts: ReadonlyMap<string, number>,
  curCounts: ReadonlyMap<string, number>,
  remaps: Readonly<Record<string, string>>,
  reverseRemaps: ReadonlyMap<string, readonly string[]>,
  consumedOldKeys: Map<string, number>,
): number {
  const oldKey = getUniqueRemappedOldKey(entry, remaps, reverseRemaps);
  if (oldKey === undefined) return 0;
  const baseOldCount = baseCounts.get(oldKey) ?? 0;
  const curOldCount = curCounts.get(oldKey) ?? 0;
  if (baseOldCount === 0 || curOldCount !== 0) return 0;
  const alreadyUsed = consumedOldKeys.get(oldKey) ?? 0;
  const available = Math.max(0, baseOldCount - alreadyUsed);
  const matched = Math.min(deficit, available);
  if (matched > 0) consumedOldKeys.set(oldKey, alreadyUsed + matched);
  return matched;
}

export function lockRegistryEntriesMonotonic(
  file: string,
  constName: string,
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
  remaps?: Readonly<Record<string, string>>,
): void {
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  const baseEntries = readRegistryEntries(baseSrc, constName);
  if (baseEntries === undefined) return;
  const curEntries = readRegistryEntries(curSrc, constName);
  if (curEntries === undefined) {
    violations.push(`[${label}] ${file}: ${constName} was removed or made unparseable.`);
    return;
  }
  const baseCounts = countRegistryEntries(baseEntries);
  const curCounts = countRegistryEntries(curEntries);
  const entryByKey = new Map<string, RegistryEntryRecord>();
  for (const entry of curEntries) entryByKey.set(registryEntryKey(entry), entry);

  const reverseRemaps = remaps ? buildReversePathRemaps(remaps) : null;
  const consumedOldKeys = new Map<string, number>();
  let usedRemap = false;

  for (const [key, count] of curCounts) {
    const baseCount = baseCounts.get(key) ?? 0;
    if (count <= baseCount) continue;
    let deficit = count - baseCount;
    const entry = entryByKey.get(key);
    if (entry && baseCount === 0 && remaps && reverseRemaps) {
      const matched = tryConsumeRemappedEntry(
        entry,
        deficit,
        baseCounts,
        curCounts,
        remaps,
        reverseRemaps,
        consumedOldKeys,
      );
      if (matched > 0) {
        deficit -= matched;
        usedRemap = true;
      }
    }
    if (deficit > 0) {
      const suffix = entry?.literal ? ` (${entry.literal})` : "";
      violations.push(
        `[${label}] ${file}: ${constName} added new entry ${entry?.file ?? "unknown"}::${entry?.symbol ?? "unknown"}${suffix}.`,
      );
    }
  }

  if (usedRemap && curEntries.length > baseEntries.length) {
    violations.push(
      `[${label}] ${file}: ${constName} total entry count increased (${baseEntries.length} -> ${curEntries.length}).`,
    );
  }
}

function lockSubsetList(
  file: string,
  constName: string,
  baseSrc: string,
  curSrc: string,
  label: string,
  violations: string[],
  kind: "array" | "set",
): void {
  const reader = kind === "array" ? readStringArray : readStringSet;
  const baseList = reader(baseSrc, constName);
  if (baseList === undefined) return;
  const curList = reader(curSrc, constName);
  if (curList === undefined) {
    violations.push(`[${label}] ${file}: ${constName} was removed or made unparseable.`);
    return;
  }
  const baseSet = new Set(baseList);
  for (const item of curList) {
    if (!baseSet.has(item)) {
      violations.push(`[${label}] ${file}: ${constName} added new entry "${item}".`);
    }
  }
}

function lockExactRegex(
  file: string,
  constName: string,
  baseSrc: string,
  curSrc: string,
  label: string,
  violations: string[],
): void {
  const baseRegex = readRegexLiteral(baseSrc, constName);
  if (baseRegex === undefined) return;
  const curRegex = readRegexLiteral(curSrc, constName);
  if (curRegex === undefined) {
    violations.push(`[${label}] ${file}: ${constName} was removed or made unparseable.`);
    return;
  }
  if (curRegex !== baseRegex) {
    violations.push(
      `[${label}] ${file}: ${constName} changed (${baseRegex} -> ${curRegex}).`,
    );
  }
}

function lockMaxNumericConst(
  file: string,
  constName: string,
  baseSrc: string,
  curSrc: string,
  label: string,
  violations: string[],
): void {
  const baseVal = readConst(baseSrc, constName);
  if (baseVal === undefined) return;
  const curVal = readConst(curSrc, constName);
  if (!isFiniteNum(baseVal)) {
    violations.push(`[${label}] base ${file}: ${constName} is non-numeric.`);
    return;
  }
  if (!isFiniteNum(curVal) || curVal > baseVal) {
    violations.push(
      `[${label}] ${file}: ${constName} increased or removed (${baseVal} -> ${String(curVal)}).`,
    );
  }
}

function lockBudgetMapConst(
  file: string,
  constName: string,
  baseSrc: string | undefined,
  curSrc: string,
  label: string,
  violations: string[],
): void {
  const curMap = readNumericBudgetMap(curSrc, constName);
  const baseMap = baseSrc === undefined ? undefined : readNumericBudgetMap(baseSrc, constName);
  if (baseMap === undefined) {
    if (curSrc.includes(`const ${constName}`) && curMap === undefined) {
      violations.push(`[${label}] ${file}: ${constName} could not be parsed as a numeric map.`);
    }
    return;
  }
  if (curMap === undefined) {
    violations.push(`[${label}] ${file}: ${constName} was removed or made unparseable.`);
    return;
  }
  for (const [key, value] of Object.entries(curMap)) {
    const baseVal = baseMap[key];
    if (baseVal === undefined) {
      violations.push(`[${label}] ${file}: ${constName} added new reason "${key}" (${value}).`);
    } else if (value > baseVal) {
      violations.push(
        `[${label}] ${file}: ${constName}.${key} increased (${baseVal} -> ${value}).`,
      );
    }
  }
  for (const key of Object.keys(baseMap)) {
    if (!Object.hasOwn(curMap, key)) {
      violations.push(`[${label}] ${file}: ${constName} removed reason "${key}".`);
    }
  }
}

function lockCodeHealthConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  if (curSrc === undefined) return;
  const file = "scripts/check-code-health.ts";
  lockBudgetMapConst(file, "MAX_EXPECTED_ERROR_BY_REASON", baseSrc, curSrc, label, violations);
  if (baseSrc === undefined) return;
  lockMaxNumericConst(file, "hardMaxLogicFileLines", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_MOBILE_ROUTE_SHELL_LINES", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_FUNCTION_CYCLOMATIC_COMPLEXITY", baseSrc, curSrc, label, violations);
  lockSubsetList(file, "SIZE_EXEMPT_FILES", baseSrc, curSrc, label, violations, "set");
  lockSubsetList(file, "CJK_BENIGN_TOKEN_ALLOWLIST", baseSrc, curSrc, label, violations, "set");
  lockSupersetList(file, "SCAN_DIRS", baseSrc, curSrc, label, violations, "array");
  lockSupersetList(file, "WORKSPACE_ROOTS", baseSrc, curSrc, label, violations, "array");
  lockSupersetList(file, "SOURCE_EXTENSIONS", baseSrc, curSrc, label, violations, "array");
  lockExactRegex(file, "DECLARATIVE_DATA_FILE_RE", baseSrc, curSrc, label, violations);
}

function lockCodeSmellMetricsConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.codeSmellMetrics;
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  if (curSrc === undefined) return;
  if (baseSrc !== undefined) {
    lockSupersetList(file, "SCAN_ROOTS", baseSrc, curSrc, label, violations, "array");
    lockSupersetList(file, "SOURCE_EXTENSIONS", baseSrc, curSrc, label, violations, "array");
    lockSubsetList(
      file,
      "CODE_SMELL_SELF_SCAN_EXCLUDED_FILES",
      baseSrc,
      curSrc,
      label,
      violations,
      "set",
    );
  }
  if (readRegexLiteral(curSrc, "CODE_SMELL_SELF_SCAN_EXCLUDED_RE") !== undefined) {
    violations.push(
      `[${label}] ${file}: broad CODE_SMELL_SELF_SCAN_EXCLUDED_RE must stay replaced by exact CODE_SMELL_SELF_SCAN_EXCLUDED_FILES.`,
    );
  }
}

function lockCodeSmellPathClassConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.codeSmellPathClassification;
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  if (baseSrc === undefined || curSrc === undefined) return;
  lockSupersetList(
    file,
    "DOMAIN_PATH_PREFIXES",
    baseSrc,
    curSrc,
    label,
    violations,
    "array",
    PACKAGE_PATH_REMAPS,
  );
  lockSupersetList(file, "DOMAIN_EXACT_FILES", baseSrc, curSrc, label, violations, "set");
  lockSubsetList(file, "DISPLAY_PATH_PREFIXES", baseSrc, curSrc, label, violations, "array");
  lockSubsetList(file, "DISPLAY_APP_TSX_PREFIXES", baseSrc, curSrc, label, violations, "array");
  lockExactRegex(file, "DISPLAY_FILENAME_RE", baseSrc, curSrc, label, violations);
}

function lockCodeSmellAllowlistConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.codeSmellAllowlist;
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  if (curSrc === undefined) return;
  const curEntries = readConst(curSrc, "CODE_SMELL_ALLOWLIST");
  if (!Array.isArray(curEntries)) {
    violations.push(`[${label}] ${file}: CODE_SMELL_ALLOWLIST could not be parsed as an array.`);
    return;
  }
  const baseEntries = baseSrc === undefined ? undefined : readConst(baseSrc, "CODE_SMELL_ALLOWLIST");
  if (Array.isArray(baseEntries) && curEntries.length > baseEntries.length) {
    violations.push(
      `[${label}] ${file}: CODE_SMELL_ALLOWLIST grew (${baseEntries.length} -> ${curEntries.length}).`,
    );
  }
  if (curEntries.some((entry) => !isRecord(entry))) {
    violations.push(`[${label}] ${file}: CODE_SMELL_ALLOWLIST contains non-object entry.`);
  }
}

function lockProtectedPathsConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.protectedPaths;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockStringListSuperset(file, "TIER_G1_EXACT_FILES", baseSrc, curSrc, label, violations);
  lockStringListSuperset(file, "TIER_G1_PREFIXES", baseSrc, curSrc, label, violations);
  lockStringListSuperset(file, "TIER_G2_EXACT_FILES", baseSrc, curSrc, label, violations);
}

function lockDiffBudgetConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.diffBudget;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockMaxNumericConst(file, "MAX_PROD_FILES_WARN", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_PROD_FILES_FAIL", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_NET_PROD_LOGIC_LINES_FAIL", baseSrc, curSrc, label, violations);
}

function lockDomainLiteralAnalysisConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.domainLiteralAnalysis;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockStringListSuperset(file, "DOMAIN_FIELD_NAMES", baseSrc, curSrc, label, violations);
  lockSubsetList(file, "EXCLUDED_DOMAIN_LITERAL_DIRS", baseSrc, curSrc, label, violations, "array");
  lockSubsetList(file, "EXCLUDED_DOMAIN_LITERAL_FILES", baseSrc, curSrc, label, violations, "array");
  lockSubsetList(file, "ZERO_CORE_DEPENDENCY_PREFIXES", baseSrc, curSrc, label, violations, "array");
}

function lockDomainLiteralOpenStringsConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.domainLiteralOpenStrings;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockRegistryEntriesMonotonic(
    file,
    "OPEN_STRING_REGISTRY",
    baseSrc,
    curSrc,
    label,
    violations,
    PACKAGE_PATH_REMAPS,
  );
}

function lockDomainLiteralsConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.domainLiterals;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockMaxNumericConst(file, "MAX_DOMAIN_TYPE_UNION_HITS", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_AMBIGUOUS_TYPE_UNION_HITS", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_CORE_RAW_ENUM_HITS", baseSrc, curSrc, label, violations);
  lockMaxNumericConst(file, "MAX_DOMAIN_WRITE_SITE_HITS", baseSrc, curSrc, label, violations);
}

function lockDomainLiteralExtendedConfig(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.domainLiteralExtended;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockSubsetList(file, "WRITE_SITE_EXEMPT_PREFIXES", baseSrc, curSrc, label, violations, "array");
  lockSubsetList(file, "WRITE_SITE_EXEMPT_FILES", baseSrc, curSrc, label, violations, "array");
  lockRegistryEntriesMonotonic(
    file,
    "CORE_NON_ENUM_STRING_ARRAYS",
    baseSrc,
    curSrc,
    label,
    violations,
  );
}

function lockMutationRunnerProtectedPrefixes(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.mutationRunner;
  if (baseSrc === undefined) return;
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  lockStringListSuperset(file, "PROTECTED_MUTATION_PREFIXES", baseSrc, curSrc, label, violations);
}

function unwrapTsExpr(node: ts.Expression): ts.Expression {
  let curr = node;
  while (
    ts.isAsExpression(curr) ||
    ts.isSatisfiesExpression(curr) ||
    ts.isParenthesizedExpression(curr)
  ) {
    curr = curr.expression;
  }
  return curr;
}

function collectTopLevelBindings(sf: ts.SourceFile): {
  readonly consts: Map<string, ts.Expression>;
  readonly imports: Map<string, string>;
} {
  const consts = new Map<string, ts.Expression>();
  const imports = new Map<string, string>();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const bindings = stmt.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (el.isTypeOnly) continue;
          const exported = el.propertyName ? el.propertyName.text : el.name.text;
          imports.set(el.name.text, `${mod}#${exported}`);
        }
      }
      continue;
    }
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        consts.set(decl.name.text, decl.initializer);
      }
    }
  }
  return { consts, imports };
}

function evalAllowlistKeyExpr(
  expr: ts.Expression,
  consts: ReadonlyMap<string, ts.Expression>,
  imports: ReadonlyMap<string, string>,
  seen: ReadonlySet<string>,
): string | undefined {
  const node = unwrapTsExpr(expr);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isIdentifier(node)) {
    const local = consts.get(node.text);
    if (local && !seen.has(node.text)) {
      return evalAllowlistKeyExpr(local, consts, imports, new Set([...seen, node.text]));
    }
    const imported = imports.get(node.text);
    if (imported !== undefined) return `\${import:${imported}}`;
    return undefined;
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const part = evalAllowlistKeyExpr(span.expression, consts, imports, seen);
      if (part === undefined) return undefined;
      out += part + span.literal.text;
    }
    return out;
  }
  return undefined;
}

function readAllowlistObjectKey(
  name: ts.PropertyName,
  consts: ReadonlyMap<string, ts.Expression>,
  imports: ReadonlyMap<string, string>,
): string | undefined {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return evalAllowlistKeyExpr(name.expression, consts, imports, new Set());
  }
  return undefined;
}

function readAllowlistCountMap(obj: ts.ObjectLiteralExpression): Record<string, number> | undefined {
  const snippets: Record<string, number> = {};
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) return undefined;
    if (
      !ts.isStringLiteral(prop.name) &&
      !ts.isNoSubstitutionTemplateLiteral(prop.name) &&
      !ts.isIdentifier(prop.name)
    ) {
      return undefined;
    }
    const snippet = prop.name.text;
    if (snippet === "__proto__" || Object.hasOwn(snippets, snippet)) return undefined;
    const val = unwrapTsExpr(prop.initializer);
    if (!ts.isNumericLiteral(val)) return undefined;
    const count = Number(val.text);
    if (!Number.isFinite(count) || !Number.isInteger(count) || count < 0) return undefined;
    snippets[snippet] = count;
  }
  return snippets;
}

function readNativeTryOptionalAllowlist(
  source: string,
): Record<string, Record<string, number>> | undefined {
  const sf = ts.createSourceFile("verify-native-plugins.ts", source, ts.ScriptTarget.Latest, true);
  const { consts, imports } = collectTopLevelBindings(sf);
  const rootExpr = consts.get("NATIVE_TRY_OPTIONAL_ALLOWLIST");
  if (!rootExpr) return undefined;
  const rootObj = unwrapTsExpr(rootExpr);
  if (!ts.isObjectLiteralExpression(rootObj)) return undefined;
  const result: Record<string, Record<string, number>> = {};
  for (const prop of rootObj.properties) {
    if (!ts.isPropertyAssignment(prop)) return undefined;
    const artifact = readAllowlistObjectKey(prop.name, consts, imports);
    if (artifact === undefined || artifact === "__proto__" || Object.hasOwn(result, artifact)) {
      return undefined;
    }
    const tableExpr = unwrapTsExpr(prop.initializer);
    if (!ts.isObjectLiteralExpression(tableExpr)) return undefined;
    const snippets = readAllowlistCountMap(tableExpr);
    if (snippets === undefined) return undefined;
    result[artifact] = snippets;
  }
  return result;
}

function lockNativeTryOptionalAllowlist(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): void {
  const file = GATE_CONFIG_FILES.verifyNativePlugins;
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return;
  }
  if (curSrc === undefined) return;
  const curMap = readNativeTryOptionalAllowlist(curSrc);
  const baseMap = baseSrc === undefined ? undefined : readNativeTryOptionalAllowlist(baseSrc);
  if (baseMap === undefined) {
    if (curSrc.includes("NATIVE_TRY_OPTIONAL_ALLOWLIST") && curMap === undefined) {
      violations.push(
        `[${label}] ${file}: NATIVE_TRY_OPTIONAL_ALLOWLIST could not be statically parsed.`,
      );
    }
    return;
  }
  if (curMap === undefined) {
    violations.push(
      `[${label}] ${file}: NATIVE_TRY_OPTIONAL_ALLOWLIST was removed or made unparseable.`,
    );
    return;
  }
  for (const [artifact, curSnippets] of Object.entries(curMap)) {
    const baseSnippets = Object.hasOwn(baseMap, artifact) ? baseMap[artifact] : undefined;
    if (baseSnippets === undefined) {
      violations.push(
        `[${label}] ${file}: NATIVE_TRY_OPTIONAL_ALLOWLIST added new artifact "${artifact}".`,
      );
      continue;
    }
    for (const [snippet, count] of Object.entries(curSnippets)) {
      const baseCount = Object.hasOwn(baseSnippets, snippet) ? baseSnippets[snippet] : undefined;
      if (baseCount === undefined) {
        violations.push(
          `[${label}] ${file}: NATIVE_TRY_OPTIONAL_ALLOWLIST["${artifact}"] added new snippet "${snippet}".`,
        );
      } else if (count > baseCount) {
        violations.push(
          `[${label}] ${file}: NATIVE_TRY_OPTIONAL_ALLOWLIST["${artifact}"] count increased (${baseCount} -> ${count}) for "${snippet}".`,
        );
      }
    }
  }
}

export function auditGateConfigFileRegistry(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
): readonly string[] {
  const violations: string[] = [];
  if (baseSrc === undefined) return violations;
  const file = "scripts/lib/ratchet-config-lock.ts";
  if (curSrc === undefined) {
    violations.push(`[${label}] ${file} was deleted.`);
    return violations;
  }
  const baseRegistry = readConst(baseSrc, "GATE_CONFIG_FILES");
  if (!isRecord(baseRegistry)) return violations;
  const curRegistry = readConst(curSrc, "GATE_CONFIG_FILES");
  if (!isRecord(curRegistry)) {
    violations.push(`[${label}] ${file}: GATE_CONFIG_FILES was removed or made unparseable.`);
    return violations;
  }
  for (const [key, value] of Object.entries(baseRegistry)) {
    if (!Object.hasOwn(curRegistry, key)) {
      violations.push(`[${label}] GATE_CONFIG_FILES removed protected config key "${key}".`);
    } else if (typeof value === "string" && curRegistry[key] !== value) {
      violations.push(
        `[${label}] GATE_CONFIG_FILES["${key}"] changed locked path (${value} -> ${String(curRegistry[key])}).`,
      );
    }
  }
  return violations;
}

export function lockGateConfigConstants(
  base: GateConfigSnapshot,
  current: GateConfigSnapshot,
  label: string,
  violations: string[],
): void {
  lockCodeHealthConfig(base.health, current.health, label, violations);
  lockCodeSmellMetricsConfig(base.codeSmellMetrics, current.codeSmellMetrics, label, violations);
  lockCodeSmellPathClassConfig(
    base.codeSmellPathClassification,
    current.codeSmellPathClassification,
    label,
    violations,
  );
  lockCodeSmellAllowlistConfig(
    base.codeSmellAllowlist,
    current.codeSmellAllowlist,
    label,
    violations,
  );
  if (base.codeHealthReport !== undefined && current.codeHealthReport === undefined) {
    violations.push(`[${label}] ${GATE_CONFIG_FILES.codeHealthReport} was deleted.`);
  } else if (base.codeHealthReport !== undefined && current.codeHealthReport !== undefined) {
    lockExactRegex(
      GATE_CONFIG_FILES.codeHealthReport,
      "CJK_DICTIONARY_PATH_RE",
      base.codeHealthReport,
      current.codeHealthReport,
      label,
      violations,
    );
  }
  if (base.catchLoggingAudit !== undefined && current.catchLoggingAudit === undefined) {
    violations.push(`[${label}] ${GATE_CONFIG_FILES.catchLoggingAudit} was deleted.`);
  } else if (base.catchLoggingAudit !== undefined && current.catchLoggingAudit !== undefined) {
    lockSubsetList(
      GATE_CONFIG_FILES.catchLoggingAudit,
      "LOGGER_METHODS",
      base.catchLoggingAudit,
      current.catchLoggingAudit,
      label,
      violations,
      "set",
    );
    lockSubsetList(
      GATE_CONFIG_FILES.catchLoggingAudit,
      "CONSOLE_LOG_METHODS",
      base.catchLoggingAudit,
      current.catchLoggingAudit,
      label,
      violations,
      "set",
    );
  }
  if (base.codeHygieneGuards !== undefined && current.codeHygieneGuards === undefined) {
    violations.push(`[${label}] ${GATE_CONFIG_FILES.codeHygieneGuards} was deleted.`);
  } else if (base.codeHygieneGuards !== undefined && current.codeHygieneGuards !== undefined) {
    lockSubsetList(
      GATE_CONFIG_FILES.codeHygieneGuards,
      "MATH_RANDOM_ALLOWLIST",
      base.codeHygieneGuards,
      current.codeHygieneGuards,
      label,
      violations,
      "set",
    );
  }
  lockProtectedPathsConfig(base.protectedPaths, current.protectedPaths, label, violations);
  lockDiffBudgetConfig(base.diffBudget, current.diffBudget, label, violations);
  lockDomainLiteralAnalysisConfig(
    base.domainLiteralAnalysis,
    current.domainLiteralAnalysis,
    label,
    violations,
  );
  lockDomainLiteralOpenStringsConfig(
    base.domainLiteralOpenStrings,
    current.domainLiteralOpenStrings,
    label,
    violations,
  );
  lockDomainLiteralsConfig(base.domainLiterals, current.domainLiterals, label, violations);
  lockDomainLiteralExtendedConfig(
    base.domainLiteralExtended,
    current.domainLiteralExtended,
    label,
    violations,
  );
  lockMutationRunnerProtectedPrefixes(base.mutationRunner, current.mutationRunner, label, violations);
  lockNativeTryOptionalAllowlist(
    base.verifyNativePlugins,
    current.verifyNativePlugins,
    label,
    violations,
  );
}
