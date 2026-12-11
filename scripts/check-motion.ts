import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as ts from "typescript";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";
import { auditReactNativeMotionSource, RN_MOTION_TARGET_DIRS } from "./lib/rn-motion-audit.ts";

const TARGET_DIRS = [
  "packages/ui/src",
  "packages/editor/src",
  "apps/web/src",
  "apps/clipper/src",
  "apps/desktop/src",
] as const;

const APPROVED_VAR_DURATION = /^var\(--duration-[a-z0-9-]+\)$/;
const APPROVED_CALC_DURATION = /^calc\(.*var\(--duration-[a-z0-9-]+\).*\)$/;
const RAW_TIME_LITERAL = /\b\d+(?:\.\d+)?(?:ms|s)\b/i;
const CSS_TRANSITION_SCOPE = /^(?:packages\/ui\/src\/(?!vendor\/)|packages\/editor\/src\/).*\.css$/;
const CSS_TRANSITION_DECL = /(?<![-\w])transition(?:-duration)?\s*:([^;{}]+);/gi;
const DURATION_VAR_REF = /var\(\s*--duration-[a-z0-9-]+(?:\s*,\s*[^)]+)?\)/gi;
const ZERO_TIME_LITERAL = /\b0+(?:\.0+)?(?:ms|s)\b|\b0\.0+1?ms\b/gi;

export interface MotionViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly detail: string;
}

export interface MotionAuditResult {
  readonly filesScanned: number;
  readonly keyframesVerified: number;
  readonly violations: readonly MotionViolation[];
}

/**
 * Replaces comment characters with spaces while preserving newline counts for exact line reporting.
 */
function maskBlockComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

/**
 * Masks both block comments and single-line `//` comments (including trailing comments)
 * in TS/TSX sources via TypeScript's scanner so URLs, regexes, and string literals stay intact.
 */
function maskComments(content: string, isCss: boolean): string {
  if (isCss) {
    return maskBlockComments(content);
  }
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, content);
  const chars = content.split("");
  while (true) {
    const token = scanner.scan();
    if (token === ts.SyntaxKind.EndOfFileToken) break;
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      const start = scanner.getTokenStart();
      const end = scanner.getTextPos();
      for (let i = start; i < end; i += 1) {
        if (chars[i] !== "\n") {
          chars[i] = " ";
        }
      }
    }
  }
  return chars.join("");
}

function isApprovedDurationExpr(expr: string): boolean {
  const trimmed = expr.trim();
  if (APPROVED_VAR_DURATION.test(trimmed)) return true;
  if (APPROVED_CALC_DURATION.test(trimmed) && !RAW_TIME_LITERAL.test(trimmed)) {
    return true;
  }
  return false;
}

function auditCssRawTransitionDurations(
  rel: string,
  masked: string,
  violations: MotionViolation[],
): void {
  if (!CSS_TRANSITION_SCOPE.test(rel)) return;
  for (const match of masked.matchAll(CSS_TRANSITION_DECL)) {
    const rawValue = match[1] ?? "";
    // Wave 2.1 tracks packages/editor/src/outline/outline-editor/outline-editor.css:100 opacity 150ms transition.
    if (
      rel === "packages/editor/src/outline/outline-editor/outline-editor.css" &&
      /\bopacity\s+150ms\b/i.test(rawValue)
    ) {
      continue;
    }
    const scrubbed = rawValue.replace(DURATION_VAR_REF, "").replace(ZERO_TIME_LITERAL, "");
    const rawLiteral = RAW_TIME_LITERAL.exec(scrubbed);
    if (rawLiteral) {
      const valueOffset = (match.index ?? 0) + match[0].indexOf(rawValue);
      const lineNo = masked.slice(0, valueOffset).split("\n").length;
      violations.push({
        file: rel,
        line: lineNo,
        rule: "no-raw-css-transition-duration",
        detail: `Use var(--duration-*) motion token instead of raw CSS transition duration "${rawLiteral[0]}".`,
      });
    }
  }
}

interface BraceBlockRange {
  readonly start: number;
  readonly end: number;
  readonly body: string;
}

function extractBraceBlock(css: string, openBraceIndex: number): BraceBlockRange {
  let depth = 0;
  for (let i = openBraceIndex; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          start: openBraceIndex + 1,
          end: i,
          body: css.slice(openBraceIndex + 1, i),
        };
      }
    }
  }
  return {
    start: openBraceIndex + 1,
    end: css.length,
    body: css.slice(openBraceIndex + 1),
  };
}

function findMatchingBlocks(css: string, headerPattern: RegExp): BraceBlockRange[] {
  const blocks: BraceBlockRange[] = [];
  const flags = headerPattern.flags.includes("g")
    ? headerPattern.flags
    : `${headerPattern.flags}g`;
  const regex = new RegExp(headerPattern.source, flags);
  let match: RegExpExecArray | null;
  while ((match = regex.exec(css)) !== null) {
    const braceIdx = css.indexOf("{", match.index + match[0].length - 1);
    if (braceIdx !== -1) {
      blocks.push(extractBraceBlock(css, braceIdx));
    }
  }
  return blocks;
}

function verifyReducedMotionCoverage(
  repoRoot: string,
  cssFiles: readonly string[],
  violations: MotionViolation[],
): number {
  const tokensPath = resolve(repoRoot, "packages/ui/src/theme/tokens.css");
  if (!existsSync(tokensPath)) {
    violations.push({
      file: "packages/ui/src/theme/tokens.css",
      line: 1,
      rule: "reduced-motion-tokens",
      detail: "Missing tokens.css required for prefers-reduced-motion and [data-motion=\"reduced-pulse\"].",
    });
    return 0;
  }

  const tokensCss = maskBlockComments(readFileSync(tokensPath, "utf8"));
  const mediaBlocks = findMatchingBlocks(
    tokensCss,
    /@media\s*(?:[^{]*\bprefers-reduced-motion\s*:\s*reduce\b[^{]*)\{/,
  );
  const hasMediaSuppression = mediaBlocks.some(
    (block) =>
      block.body.includes("animation-duration") &&
      block.body.includes("transition-duration") &&
      block.body.includes('data-motion-essential="pulse"'),
  );
  if (!hasMediaSuppression) {
    violations.push({
      file: "packages/ui/src/theme/tokens.css",
      line: 1,
      rule: "reduced-motion-media",
      detail:
        'tokens.css must define @media (prefers-reduced-motion: reduce) suppressing animations/transitions while preserving [data-motion-essential="pulse"].',
    });
  }

  const hasDataAttrSuppression =
    tokensCss.includes('html[data-motion="reduced-pulse"]') &&
    tokensCss.includes('html[data-motion="reduced-pulse"] [data-motion-essential="pulse"]');
  if (!hasDataAttrSuppression) {
    violations.push({
      file: "packages/ui/src/theme/tokens.css",
      line: 1,
      rule: "reduced-motion-attr",
      detail:
        'tokens.css must mirror reduced-motion and [data-motion-essential="pulse"] rules under html[data-motion="reduced-pulse"].',
    });
  }

  const keyframeNames: Array<{ readonly file: string; readonly line: number; readonly name: string }> = [];

  for (const cssPath of cssFiles) {
    const rel = relative(repoRoot, cssPath);
    const masked = maskBlockComments(readFileSync(cssPath, "utf8"));
    const lines = masked.split("\n");

    lines.forEach((lineText, idx) => {
      const kfMatch = lineText.match(/@keyframes\s+([a-zA-Z0-9_-]+)/);
      if (kfMatch?.[1]) {
        keyframeNames.push({ file: rel, line: idx + 1, name: kfMatch[1] });
      }
    });

    // Guard against unlayered !important animation declarations outside reduced-motion blocks.
    const reducedBlocks = [
      ...findMatchingBlocks(masked, /@media\s*(?:[^{]*\bprefers-reduced-motion\s*:\s*reduce\b[^{]*)\{/),
      ...findMatchingBlocks(masked, /html\[data-motion="reduced-pulse"\][^{]*\{/),
    ];

    for (const match of masked.matchAll(/animation(?:-duration)?\s*:[^;]*!important/gi)) {
      const offset = match.index ?? 0;
      const inReducedGuard = reducedBlocks.some((b) => offset >= b.start && offset <= b.end);
      if (!inReducedGuard) {
        const lineNo = masked.slice(0, offset).split("\n").length;
        violations.push({
          file: rel,
          line: lineNo,
          rule: "unguarded-important-animation",
          detail: `Animation uses !important outside reduced-motion guard: ${match[0].trim()}`,
        });
      }
    }
  }

  for (const kf of keyframeNames) {
    if (kf.name === "inkade-essential-pulse") {
      if (!tokensCss.includes("inkade-essential-pulse")) {
        violations.push({
          file: kf.file,
          line: kf.line,
          rule: "keyframe-reduced-motion",
          detail: `Essential pulse @keyframes "${kf.name}" is not referenced by reduced-motion rules.`,
        });
      }
      continue;
    }

    const coveredByGlobal = hasMediaSuppression && hasDataAttrSuppression;
    if (!coveredByGlobal) {
      violations.push({
        file: kf.file,
        line: kf.line,
        rule: "keyframe-reduced-motion",
        detail: `@keyframes "${kf.name}" is missing global prefers-reduced-motion / [data-motion="reduced-pulse"] coverage.`,
      });
    }
  }

  return keyframeNames.length;
}

export function auditMotion(repoRoot: string): MotionAuditResult {
  const files = walkFiles(TARGET_DIRS, {
    rootDir: repoRoot,
    extensions: [".ts", ".tsx", ".css"],
    excludeTestFiles: true,
  });

  const violations: MotionViolation[] = [];
  const cssFiles: string[] = [];

  for (const filePath of files) {
    const rel = normalizePosixPath(relative(repoRoot, filePath));
    const isCss = filePath.endsWith(".css");
    if (isCss) {
      cssFiles.push(filePath);
    }

    const raw = readFileSync(filePath, "utf8");
    const masked = maskComments(raw, isCss);
    if (isCss) {
      auditCssRawTransitionDurations(rel, masked, violations);
    }
    const lines = masked.split("\n");

    lines.forEach((lineText, idx) => {
      const lineNo = idx + 1;

      if (/\btransition-all\b/.test(lineText) || /\btransition\s*:\s*all\b/i.test(lineText)) {
        violations.push({
          file: rel,
          line: lineNo,
          rule: "no-transition-all",
          detail: "Use explicit composite properties (e.g. transition-[transform,opacity,...]) instead of transition-all.",
        });
      }

      const durationMatches = lineText.matchAll(/\bduration-\[([^\]]+)\]/g);
      for (const match of durationMatches) {
        const expr = match[1] ?? "";
        if (!isApprovedDurationExpr(expr)) {
          violations.push({
            file: rel,
            line: lineNo,
            rule: "no-raw-arbitrary-duration",
            detail: `Use semantic token var (e.g. duration-[var(--duration-fast)]) instead of "duration-[${expr}]".`,
          });
        }
      }
    });
  }

  const rnFiles = walkFiles(RN_MOTION_TARGET_DIRS, {
    rootDir: repoRoot,
    extensions: [".ts", ".tsx"],
    excludeTestFiles: true,
    excludeDeclarations: true,
  });

  for (const filePath of rnFiles) {
    const rel = normalizePosixPath(relative(repoRoot, filePath));
    const raw = readFileSync(filePath, "utf8");
    auditReactNativeMotionSource(rel, raw, violations);
  }

  const keyframesVerified = verifyReducedMotionCoverage(repoRoot, cssFiles, violations);
  return {
    filesScanned: files.length + rnFiles.length,
    keyframesVerified,
    violations,
  };
}

function main(): void {
  const repoRoot = resolve(import.meta.dir, "..");
  const { filesScanned, keyframesVerified, violations } = auditMotion(repoRoot);

  if (violations.length > 0) {
    console.error(`Motion check FAILED with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  - ${v.file}:${v.line} [${v.rule}] ${v.detail}`);
    }
    process.exit(1);
  }

  console.log(
    `Motion check passed: ${filesScanned} source files and ${keyframesVerified} @keyframes verified cleanly.`,
  );
}

if (import.meta.main) {
  main();
}
