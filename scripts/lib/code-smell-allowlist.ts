/**
 * Typed, AST-fingerprinted, expiring, budgeted allowlist for rare legitimate exceptions
 * to code-smell health metrics (never used by zero-tolerance ESLint rules).
 */
import { createHash } from "node:crypto";

export type CodeSmellAllowlistRule =
  | "domainFallbackHits"
  | "jsonParseAs"
  | "loggedOnlyCatches";

export interface CodeSmellAllowlistEntry {
  readonly rule: CodeSmellAllowlistRule;
  readonly file: string;
  readonly nodeFingerprint: string;
  readonly reason: string;
  readonly owner: string;
  /** Inclusive expiration date (`YYYY-MM-DD`). Expired entries fail closed. */
  readonly expiresOn: string;
}

export interface CodeSmellAllowlistFinding {
  readonly rule: CodeSmellAllowlistRule;
  readonly file: string;
  readonly line: number;
  readonly nodeFingerprint: string;
}

export interface AllowlistEvaluationResult {
  readonly entriesCount: number;
  readonly hitsCount: number;
  readonly matchedFingerprints: ReadonlySet<string>;
  readonly violations: readonly string[];
}

export interface AllowlistBudgetOptions {
  readonly maxEntries?: number | undefined;
  readonly maxHits?: number | undefined;
  readonly maxEntriesByRule?: Readonly<Partial<Record<CodeSmellAllowlistRule, number>>> | undefined;
}

/**
 * Currently empty: Wave 0 introduces the typed guard without grandfathering any new exceptions.
 */
export const CODE_SMELL_ALLOWLIST: readonly CodeSmellAllowlistEntry[] = [];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Deterministic fingerprint independent of line numbers so harmless refactors above a node
 * do not invalidate its allowlist entry, while any semantic edit forces re-review.
 */
export function computeCodeSmellNodeFingerprint(
  rule: CodeSmellAllowlistRule,
  relPath: string,
  astPath: string,
  nodeText: string,
): string {
  const normalizedPath = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const normalizedText = nodeText.replace(/\s+/g, " ").trim();
  const payload = `${rule}|${normalizedPath}|${astPath}|${normalizedText}`;
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

export function evaluateCodeSmellAllowlist(
  entries: readonly CodeSmellAllowlistEntry[],
  findings: readonly CodeSmellAllowlistFinding[],
  todayIso: string,
  budgets?: AllowlistBudgetOptions,
): AllowlistEvaluationResult {
  const violations: string[] = [];
  const seenKeys = new Set<string>();
  const validEntriesByFp = new Map<string, CodeSmellAllowlistEntry>();
  const countByRule = new Map<CodeSmellAllowlistRule, number>();

  for (const entry of entries) {
    const key = `${entry.rule}:${entry.file}:${entry.nodeFingerprint}`;
    if (seenKeys.has(key)) {
      violations.push(`[allowlist] duplicate entry for ${key}.`);
      continue;
    }
    seenKeys.add(key);

    const before = violations.length;
    if (entry.reason.trim().length < 8) {
      violations.push(`[allowlist] entry ${key} must include a meaningful reason (>= 8 chars).`);
    }
    if (entry.owner.trim().length === 0) {
      violations.push(`[allowlist] entry ${key} is missing an owner.`);
    }
    const date = new Date(entry.expiresOn);
    if (!ISO_DATE_RE.test(entry.expiresOn) || !Number.isFinite(date.getTime()) ||
        !date.toISOString().startsWith(entry.expiresOn + "T")) {
      violations.push(`[allowlist] entry ${key} has invalid expiresOn "${entry.expiresOn}" (expected YYYY-MM-DD).`);
    } else if (entry.expiresOn < todayIso) {
      violations.push(`[allowlist] entry ${key} expired on ${entry.expiresOn} (today ${todayIso}).`);
    }
    if (violations.length === before) validEntriesByFp.set(entry.nodeFingerprint, entry);
    countByRule.set(entry.rule, (countByRule.get(entry.rule) ?? 0) + 1);
  }

  const matchedFingerprints = new Set<string>();
  const matches = new Map<string, number>();
  for (const finding of findings) {
    const entry = validEntriesByFp.get(finding.nodeFingerprint);
    if (entry && entry.rule === finding.rule && entry.file === finding.file) {
      matches.set(entry.nodeFingerprint, (matches.get(entry.nodeFingerprint) ?? 0) + 1);
    }
  }
  for (const [fp, entry] of validEntriesByFp) {
    const count = matches.get(fp);
    if (count === 1) matchedFingerprints.add(fp);
    else if (count) violations.push(`[allowlist] ambiguous fingerprint ${fp} matched ${count} findings.`);
    else violations.push(`[allowlist] stale entry ${entry.rule}:${entry.file}:${fp} matched 0 findings — remove it.`);
  }
  const hitsCount = matchedFingerprints.size;

  if (budgets?.maxEntries !== undefined && entries.length > budgets.maxEntries) {
    violations.push(`[allowlist] entry count ${entries.length} exceeds budget ${budgets.maxEntries}.`);
  }
  if (budgets?.maxHits !== undefined && hitsCount > budgets.maxHits) {
    violations.push(`[allowlist] hit count ${hitsCount} exceeds budget ${budgets.maxHits}.`);
  }
  if (budgets?.maxEntriesByRule) {
    for (const [rule, count] of countByRule.entries()) {
      const cap = budgets.maxEntriesByRule[rule];
      if (cap !== undefined && count > cap) {
        violations.push(`[allowlist] rule "${rule}" entries ${count} exceeds budget ${cap}.`);
      }
    }
  }

  return {
    entriesCount: entries.length,
    hitsCount,
    matchedFingerprints,
    violations,
  };
}
