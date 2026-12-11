import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { normalizePosixPath, TEST_FILE_SUFFIX_RE, walkFiles } from "./lib/fs-walk.ts";

export type KernelGatePhase = "pre-v2" | "v2";

export interface KernelGateConfig {
  readonly phase: KernelGatePhase;
  readonly legacySerializerAllowlist: readonly string[];
  readonly legacyMemoryPaginationAllowlist: readonly string[];
}

export interface SerializerViolation {
  readonly rule: "config" | "missing-roundtrip-handler" | "missing-roundtrip-test" | "legacy-serializer-token";
  readonly file: string;
  readonly detail: string;
}

export interface SerializerAuditResult {
  readonly passed: boolean;
  readonly phase: KernelGatePhase;
  readonly checkedExtensions: number;
  readonly checkedSerializers: number;
  readonly violations: readonly SerializerViolation[];
}

const LEGACY_TOKEN_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: "emoji 📅", re: /📅/u },
  { label: "emoji ⏳", re: /⏳/u },
  { label: "emoji 🔁", re: /🔁/u },
  { label: "emoji ⏰", re: /⏰/u },
  { label: "sourceEngine", re: /\bsourceEngine\b/ },
  { label: "tasks_inbox", re: /\btasks_inbox\b/ },
];

export function loadKernelGateConfig(repoRoot: string = REPO_ROOT): KernelGateConfig {
  const raw = readFileSync(resolve(repoRoot, "scripts/kernel-gate-config.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("scripts/kernel-gate-config.json must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.phase !== "pre-v2" && obj.phase !== "v2") {
    throw new Error(`Invalid kernel-gate-config.json phase: ${String(obj.phase)}`);
  }
  const readList = (key: string): string[] => {
    const val = obj[key];
    if (!Array.isArray(val) || !val.every((item): item is string => typeof item === "string")) {
      throw new Error(`Invalid kernel-gate-config.json ${key}: expected string[]`);
    }
    return val.map((item) => normalizePosixPath(item));
  };
  return {
    phase: obj.phase,
    legacySerializerAllowlist: readList("legacySerializerAllowlist"),
    legacyMemoryPaginationAllowlist: readList("legacyMemoryPaginationAllowlist"),
  };
}

function parseTsSource(relPath: string, text: string): ts.SourceFile {
  const kind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, kind);
}

function resolveStringLiteral(expr: ts.Expression, constants: ReadonlyMap<string, string>): string | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr)) {
    return resolveStringLiteral(expr.expression, constants);
  }
  return ts.isIdentifier(expr) ? (constants.get(expr.text) ?? null) : null;
}

function propNameText(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : null;
}

interface ExtensionAstInfo {
  readonly tokenNames: readonly string[];
  readonly hasParseMarkdown: boolean;
  readonly hasRenderMarkdown: boolean;
  readonly relativeImports: readonly string[];
  readonly exportedNames: readonly string[];
}

function collectStringConstants(sf: ts.SourceFile): Map<string, string> {
  const constants = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))
    ) {
      constants.set(node.name.text, node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return constants;
}

function hasExportKeyword(node: ts.Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function inspectExtensionAst(relPath: string, text: string): ExtensionAstInfo {
  const sf = parseTsSource(relPath, text);
  const constants = collectStringConstants(sf);
  const tokenNames: string[] = [];
  const relativeImports: string[] = [];
  const exportedNames: string[] = [];
  let sawTokenDecl = false;
  let hasParseMarkdown = false;
  let hasRenderMarkdown = false;

  const markHandler = (name: string): void => {
    if (name === "parseMarkdown") hasParseMarkdown = true;
    if (name === "renderMarkdown") hasRenderMarkdown = true;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith(".")) {
      relativeImports.push(node.moduleSpecifier.text);
    } else if (ts.isPropertyAssignment(node)) {
      const name = propNameText(node.name);
      if (name === "markdownTokenName") {
        sawTokenDecl = true;
        const resolved = resolveStringLiteral(node.initializer, constants);
        if (resolved) tokenNames.push(resolved);
      } else if (name) {
        markHandler(name);
      }
    } else if (ts.isMethodDeclaration(node)) {
      const name = propNameText(node.name);
      if (name) markHandler(name);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      markHandler(node.name.text);
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      markHandler(node.name.text);
      if (hasExportKeyword(node)) exportedNames.push(node.name.text);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === "markdownTokenName" && node.initializer) {
        sawTokenDecl = true;
        const resolved = resolveStringLiteral(node.initializer, constants);
        if (resolved) tokenNames.push(resolved);
      }
      markHandler(node.name.text);
      if (node.parent?.parent && ts.isVariableStatement(node.parent.parent) && hasExportKeyword(node.parent.parent)) {
        exportedNames.push(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (sawTokenDecl && tokenNames.length === 0) {
    tokenNames.push(basename(relPath).replace(/\.[cm]?tsx?$/, ""));
  }
  return { tokenNames: [...new Set(tokenNames)], hasParseMarkdown, hasRenderMarkdown, relativeImports, exportedNames };
}

function resolveLocalImport(repoRoot: string, fromRel: string, spec: string): string | null {
  const fromDir = dirname(resolve(repoRoot, fromRel));
  for (const cand of [spec, `${spec}.ts`, `${spec}.tsx`, `${spec}/index.ts`, `${spec}/index.tsx`]) {
    const abs = resolve(fromDir, cand);
    if (existsSync(abs)) return normalizePosixPath(relative(repoRoot, abs));
  }
  return null;
}

function hasHandlersAcrossImports(
  repoRoot: string,
  entryRel: string,
  cache: ReadonlyMap<string, ExtensionAstInfo>,
): { readonly hasParse: boolean; readonly hasRender: boolean } {
  const visited = new Set<string>();
  const queue: string[] = [entryRel];
  let hasParse = false;
  let hasRender = false;

  while (queue.length > 0 && visited.size < 16) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);

    let info = cache.get(current);
    if (!info) {
      const abs = resolve(repoRoot, current);
      if (!existsSync(abs)) continue;
      info = inspectExtensionAst(current, readFileSync(abs, "utf8"));
    }
    if (info.hasParseMarkdown) hasParse = true;
    if (info.hasRenderMarkdown) hasRender = true;
    if (hasParse && hasRender) break;

    for (const spec of info.relativeImports) {
      const target = resolveLocalImport(repoRoot, current, spec);
      if (target && !visited.has(target)) queue.push(target);
    }
  }
  return { hasParse, hasRender };
}

interface EditorTestEntry {
  readonly file: string;
  readonly text: string;
  readonly hasRoundtripExercise: boolean;
}

function hasMatchingRoundtripTest(extRel: string, info: ExtensionAstInfo, tests: readonly EditorTestEntry[]): boolean {
  const stem = basename(extRel).replace(/\.[cm]?tsx?$/, "");
  const stems = stem.endsWith("-extension") ? [stem, stem.slice(0, -"-extension".length)] : [stem];

  return info.tokenNames.every((tokenName) =>
    tests.some((t) => {
      if (!t.hasRoundtripExercise) return false;
      if (t.text.includes(tokenName)) return true;
      if (stems.some((s) => t.text.includes(s))) return true;
      return info.exportedNames.some((sym) => sym.length >= 4 && t.text.includes(sym));
    }),
  );
}

function collectSerializerFiles(repoRoot: string): readonly string[] {
  const candidates = new Set<string>();
  const walkNonTest = (dir: string) =>
    walkFiles([dir], { rootDir: repoRoot, extensions: [".ts", ".tsx"], excludeTestFiles: true, excludeDeclarations: true, relativePaths: true });

  for (const rel of walkNonTest("packages/editor/src")) {
    if (rel.startsWith("packages/editor/src/render/") || basename(rel).toLowerCase().startsWith("render")) {
      candidates.add(rel);
    }
  }
  for (const rel of walkNonTest("packages/core/src")) {
    if (
      basename(rel).toLowerCase().includes("markdown") ||
      rel.startsWith("packages/core/src/markdown/") ||
      rel === "packages/core/src/agent-control.ts"
    ) {
      candidates.add(rel);
    }
  }
  for (const rel of walkNonTest("apps/server/src/lib")) {
    if (basename(rel).toLowerCase().includes("markdown")) candidates.add(rel);
  }
  return [...candidates].sort();
}

function scanAstForLegacyTokens(relPath: string, text: string): readonly { readonly line: number; readonly label: string }[] {
  const sf = parseTsSource(relPath, text);
  const hits: Array<{ readonly line: number; readonly label: string }> = [];
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const checkText = (value: string, n: ts.Node): void => {
    for (const pat of LEGACY_TOKEN_PATTERNS) {
      if (pat.re.test(value)) hits.push({ line: lineOf(n), label: pat.label });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkText(node.text, node);
    } else if (ts.isTemplateExpression(node)) {
      checkText(node.head.text, node.head);
      for (const span of node.templateSpans) checkText(span.literal.text, span.literal);
    } else if (ts.isIdentifier(node) && (node.text === "sourceEngine" || node.text === "tasks_inbox")) {
      hits.push({ line: lineOf(node), label: node.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

export function auditSerializers(repoRoot: string = REPO_ROOT): SerializerAuditResult {
  const config = loadKernelGateConfig(repoRoot);
  const violations: SerializerViolation[] = [];
  if (config.phase === "v2" && config.legacySerializerAllowlist.length > 0) {
    violations.push({
      rule: "config",
      file: "scripts/kernel-gate-config.json",
      detail: `phase="v2" requires empty legacySerializerAllowlist (found ${config.legacySerializerAllowlist.length}).`,
    });
  }

  const editorFiles = walkFiles(["packages/editor/src"], {
    rootDir: repoRoot,
    extensions: [".ts", ".tsx"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  });
  const astInfoByFile = new Map<string, ExtensionAstInfo>(
    editorFiles.map((rel) => [rel, inspectExtensionAst(rel, readFileSync(resolve(repoRoot, rel), "utf8"))]),
  );
  const testIndex: EditorTestEntry[] = walkFiles(["packages/editor/src"], {
    rootDir: repoRoot,
    extensions: [".ts", ".tsx"],
    filePattern: TEST_FILE_SUFFIX_RE,
    relativePaths: true,
  }).map((file) => {
    const text = readFileSync(resolve(repoRoot, file), "utf8");
    return { file, text, hasRoundtripExercise: /\bMarkdownManager\b|\.serialize\s*\(|\.getMarkdown\s*\(|roundtrip/i.test(text) };
  });

  const tokenExtensions = [...astInfoByFile.entries()].filter(([, info]) => info.tokenNames.length > 0);
  for (const [rel, info] of tokenExtensions) {
    const handlers = hasHandlersAcrossImports(repoRoot, rel, astInfoByFile);
    if (!handlers.hasParse || !handlers.hasRender) {
      const missing = [...(!handlers.hasParse ? ["parseMarkdown"] : []), ...(!handlers.hasRender ? ["renderMarkdown"] : [])].join(", ");
      violations.push({ rule: "missing-roundtrip-handler", file: rel, detail: `Declares markdownTokenName (${info.tokenNames.join(", ")}) without ${missing}.` });
    }
    if (!hasMatchingRoundtripTest(rel, info, testIndex)) {
      violations.push({ rule: "missing-roundtrip-test", file: rel, detail: `No roundtrip test in packages/editor/src/ covers markdownTokenName (${info.tokenNames.join(", ")}).` });
    }
  }

  const allowlist = new Set(config.phase === "pre-v2" ? config.legacySerializerAllowlist : []);
  let checkedSerializers = 0;
  for (const rel of collectSerializerFiles(repoRoot)) {
    if (allowlist.has(rel)) continue;
    checkedSerializers += 1;
    for (const hit of scanAstForLegacyTokens(rel, readFileSync(resolve(repoRoot, rel), "utf8"))) {
      violations.push({ rule: "legacy-serializer-token", file: rel, detail: `Line ${hit.line}: forbidden legacy serializer token (${hit.label}).` });
    }
  }
  return { passed: violations.length === 0, phase: config.phase, checkedExtensions: tokenExtensions.length, checkedSerializers, violations };
}

if (import.meta.main) {
  const result = auditSerializers(REPO_ROOT);
  if (!result.passed) {
    console.error(`[check:serializers] FAIL (${result.violations.length} violation(s)):`);
    for (const v of result.violations) console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    process.exit(1);
  }
  console.log(`[check:serializers] PASS (phase=${result.phase}, ${result.checkedExtensions} markdownTokenName extensions verified, ${result.checkedSerializers} serializer modules clean).`);
}
