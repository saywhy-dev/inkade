/**
 * Additional AST and native-source security/hygiene guards introduced in Wave 6 (GATE-4..GATE-6).
 * Kept separate from `code-health-report.ts` so every script module stays compact and cohesive.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import * as ts from "typescript";
import { getStaticPropertyAccess, unwrapTsExprNode } from "./catch-logging-audit.ts";
import { normalizePosixPath, walkFiles } from "./fs-walk.ts";

export interface HygieneFinding {
  readonly file: string;
  readonly name?: string;
  readonly lines: number;
}

/**
 * Exact allowlist for non-test `Math.random` usage: jitter backoff generators, release probe,
 * and reusable blob contract test harness. Locked monotonically by `check-ratchet-lock.ts`.
 */
const MATH_RANDOM_ALLOWLIST: ReadonlySet<string> = new Set([
  "packages/sdk/src/http-transport.ts",
  "apps/server/src/services/worker/remote-worker-runner.ts",
  "apps/server/src/release-probes/projection-parity.ts",
  "apps/server/src/services/blob/object-store-contract.ts",
]);

const NATIVE_MODULE_DIRS = ["apps/mobile/modules", "apps/mobile/plugins"] as const;
const NATIVE_SOURCE_EXTS = [".kt", ".swift", ".js"] as const;
const TS_COMMENT_DIRECTIVE_RE = /@ts-(?:ignore|expect-error|nocheck)\b/g;
const SWIFT_TRY_OPTIONAL_DISK_WRITE_RE =
  /try\?[^\n;]*\.(?:write\s*\(\s*to:|createFile\s*\(|moveItem\s*\(|copyItem\s*\()/;
const SQLITE_STATIC_RE = /\bSQLITE_STATIC\b/;
const USER_DEFAULTS_STANDARD_RE = /\bUserDefaults\s*\.\s*standard\b/;
const CONTENT_RESOLVER_GET_TYPE_RE = /\bcontentResolver\s*\.\s*getType\s*\(/;

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isLineGuardedByRunCatching(lines: readonly string[], lineIdx: number): boolean {
  if (lines[lineIdx]?.includes("runCatching")) return true;
  for (let back = 1; back <= 2 && lineIdx - back >= 0; back += 1) {
    const prev = lines[lineIdx - back];
    if (prev !== undefined && prev.includes("runCatching") && !prev.includes("}")) return true;
  }
  return false;
}

function appendPreservingNewline(ch: string, out: string[]): void {
  out.push(ch === "\n" || ch === "\r" ? ch : " ");
}

function skipLineComment(source: string, start: number, out: string[]): number {
  let i = start;
  while (i < source.length && source.charAt(i) !== "\n") {
    appendPreservingNewline(source.charAt(i), out);
    i += 1;
  }
  return i;
}

function skipBlockComment(source: string, start: number, out: string[]): number {
  out.push(" ", " ");
  let i = start + 2;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      depth += 1;
      i += 2;
      continue;
    }
    if (ch === "*" && next === "/") {
      out.push(" ", " ");
      depth -= 1;
      i += 2;
      continue;
    }
    appendPreservingNewline(ch, out);
    i += 1;
  }
  return i;
}

function scanTripleQuotedString(source: string, start: number, out: string[]): number {
  out.push(" ", " ", " ");
  let i = start + 3;
  while (i < source.length) {
    if (source.startsWith('"""', i)) {
      out.push(" ", " ", " ");
      return i + 3;
    }
    const ch = source.charAt(i);
    if (ch === "\\" && i + 1 < source.length) {
      appendPreservingNewline(ch, out);
      appendPreservingNewline(source.charAt(i + 1), out);
      i += 2;
      continue;
    }
    appendPreservingNewline(ch, out);
    i += 1;
  }
  return i;
}

function scanDoubleQuotedString(source: string, start: number, out: string[]): number {
  out.push(" ");
  let i = start + 1;
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === "\n") {
      // Single-line string literals cannot span raw newlines; stop so malformed quotes fail safe.
      return i;
    }
    if (ch === "\\" && i + 1 < source.length) {
      appendPreservingNewline(ch, out);
      appendPreservingNewline(source.charAt(i + 1), out);
      i += 2;
      continue;
    }
    out.push(ch === "\r" ? "\r" : " ");
    i += 1;
    if (ch === '"') return i;
  }
  return i;
}

/**
 * Single-pass, string-aware comment stripper and double/triple-quoted string masker for
 * Swift/Kotlin (and embedded native code inside JS config plugins).
 * Handles `"""..."""`, `"..."` with `\"`/`\\` escapes, `//` line comments, and nested
 * multi-line block comments while preserving exact line numbers.
 */
export function stripNativeCommentsAndStrings(source: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);
    if (ch === "/" && next === "/") {
      i = skipLineComment(source, i, out);
      continue;
    }
    if (ch === "/" && next === "*") {
      i = skipBlockComment(source, i, out);
      continue;
    }
    if (ch === '"') {
      i = source.startsWith('"""', i)
        ? scanTripleQuotedString(source, i, out)
        : scanDoubleQuotedString(source, i, out);
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

export function auditNativeFileText(relPath: string, text: string): HygieneFinding[] {
  const findings: HygieneFinding[] = [];
  const isSwiftOrPlugin = relPath.endsWith(".swift") || relPath.endsWith(".js");
  const isKotlinOrPlugin = relPath.endsWith(".kt") || relPath.endsWith(".js");
  const maskedLines = stripNativeCommentsAndStrings(text).split("\n");

  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    const code = maskedLines[idx];
    if (code === undefined) continue;

    if (SQLITE_STATIC_RE.test(code)) {
      findings.push({ file: relPath, name: "native-sqlite-static", lines: idx + 1 });
    }
    if (isSwiftOrPlugin && USER_DEFAULTS_STANDARD_RE.test(code)) {
      findings.push({ file: relPath, name: "native-userdefaults-standard", lines: idx + 1 });
    }
    if (isSwiftOrPlugin && SWIFT_TRY_OPTIONAL_DISK_WRITE_RE.test(code)) {
      findings.push({ file: relPath, name: "native-swift-try-optional-write", lines: idx + 1 });
    }
    if (
      isKotlinOrPlugin &&
      CONTENT_RESOLVER_GET_TYPE_RE.test(code) &&
      !isLineGuardedByRunCatching(maskedLines, idx)
    ) {
      findings.push({
        file: relPath,
        name: "native-unguarded-content-resolver-gettype",
        lines: idx + 1,
      });
    }
  }
  return findings;
}

/**
 * Static security guard for `apps/mobile/modules/**\/*.{kt,swift}` and `apps/mobile/plugins/*.js`.
 */
export function auditMobileNativeSecurity(repoRoot: string): HygieneFinding[] {
  const files = walkFiles(NATIVE_MODULE_DIRS, {
    rootDir: repoRoot,
    extensions: NATIVE_SOURCE_EXTS,
    excludeTestFiles: true,
    excludeDeclarations: true,
  });
  const findings: HygieneFinding[] = [];
  for (const absPath of files) {
    const relPath = normalizePosixPath(relative(repoRoot, absPath));
    const text = readFileSync(absPath, "utf8");
    findings.push(...auditNativeFileText(relPath, text));
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines);
}

function isMathRandomReference(node: ts.Node): boolean {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const member = getStaticPropertyAccess(node);
  if (!member || member.name !== "random") return false;
  if (ts.isIdentifier(member.target) && member.target.text === "Math") return true;
  const targetMember = getStaticPropertyAccess(member.target);
  return targetMember !== null && targetMember.name === "Math";
}

export function isForbiddenMathRandom(relPath: string, node: ts.Node): boolean {
  if (MATH_RANDOM_ALLOWLIST.has(relPath)) return false;
  return isMathRandomReference(node);
}

export function isInlineReplicaReaderCall(node: ts.CallExpression): boolean {
  const callee = unwrapTsExprNode(node.expression);
  let isHookCall = ts.isIdentifier(callee) && callee.text === "useLocalVaultReplicaValue";
  if (!isHookCall) {
    const member = getStaticPropertyAccess(callee);
    isHookCall = member !== null && member.name === "useLocalVaultReplicaValue";
  }
  if (!isHookCall) return false;
  const readerArg = node.arguments[2];
  if (!readerArg) return false;
  const unwrapped = unwrapTsExprNode(readerArg);
  return ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped);
}

export function collectTsCommentDirectiveFindings(
  relPath: string,
  text: string,
  sourceFile: ts.SourceFile,
): HygieneFinding[] {
  if (
    !text.includes("@ts-ignore") &&
    !text.includes("@ts-expect-error") &&
    !text.includes("@ts-nocheck")
  ) {
    return [];
  }
  const seen = new Set<string>();
  const findings: HygieneFinding[] = [];
  const inspectRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
    if (!ranges) return;
    for (const range of ranges) {
      const key = `${range.pos}:${range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const comment = text.slice(range.pos, range.end);
      TS_COMMENT_DIRECTIVE_RE.lastIndex = 0;
      let match = TS_COMMENT_DIRECTIVE_RE.exec(comment);
      while (match !== null) {
        findings.push({
          file: relPath,
          name: match[0],
          lines: lineNumberAt(text, range.pos + match.index),
        });
        match = TS_COMMENT_DIRECTIVE_RE.exec(comment);
      }
    }
  };
  const visit = (curr: ts.Node): void => {
    inspectRanges(ts.getLeadingCommentRanges(text, curr.pos));
    inspectRanges(ts.getTrailingCommentRanges(text, curr.end));
    for (const child of curr.getChildren(sourceFile)) {
      visit(child);
    }
  };
  visit(sourceFile);
  return findings;
}
