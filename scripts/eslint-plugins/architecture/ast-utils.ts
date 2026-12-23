import fs from "node:fs";
import path from "node:path";
import type * as ts from "typescript";

export interface AstNodeLike {
  readonly type: string;
  readonly parent?: AstNodeLike | null;
  readonly [key: string]: unknown;
}

export interface EslintReportDescriptor {
  readonly node: unknown;
  readonly messageId: string;
  readonly data?: Record<string, string>;
}

export interface VariableDefLike {
  readonly type: string;
  readonly name?: AstNodeLike;
  readonly node?: AstNodeLike;
  readonly parent?: AstNodeLike | null;
}

export interface VariableLike {
  readonly name: string;
  readonly defs: readonly VariableDefLike[];
}

export interface ScopeReferenceLike {
  readonly identifier: AstNodeLike;
  readonly resolved: VariableLike | null;
}

export interface ScopeLike {
  readonly upper: ScopeLike | null;
  readonly set: ReadonlyMap<string, VariableLike>;
  readonly references: readonly ScopeReferenceLike[];
}

interface ParserServicesLike {
  readonly program?: ts.Program | null | undefined;
  readonly esTreeNodeToTSNodeMap?: { get(key: object): ts.Node | undefined } | undefined;
}

export interface SourceCodeLike {
  getText(node?: unknown): string;
  getAllComments?(): readonly AstNodeLike[];
  getCommentsInside?(node: unknown): readonly AstNodeLike[];
  getCommentsBefore?(node: unknown): readonly AstNodeLike[];
  getScope?(node: unknown): ScopeLike;
  readonly parserServices?: ParserServicesLike | undefined;
}

export interface EslintRuleContext {
  readonly filename?: string;
  readonly sourceCode?: SourceCodeLike;
  readonly parserServices?: ParserServicesLike | undefined;
  readonly cwd?: string | undefined;
  getFilename?(): string;
  getSourceCode?(): SourceCodeLike;
  report(descriptor: EslintReportDescriptor): void;
}

export interface EslintRuleModule {
  readonly meta: {
    readonly type: "problem" | "suggestion" | "layout";
    readonly docs: { readonly description: string };
    readonly schema: readonly unknown[];
    readonly messages: Record<string, string>;
  };
  create(context: EslintRuleContext): Record<string, (node: AstNodeLike) => void>;
}

const packageExportsCache = new Map<string, Set<string>>();

export function getContextFilename(context: EslintRuleContext): string {
  return context.filename ?? context.getFilename?.() ?? "";
}

export function getContextSourceCode(context: EslintRuleContext): SourceCodeLike | undefined {
  return context.sourceCode ?? context.getSourceCode?.();
}

function getParserServices(context: EslintRuleContext): ParserServicesLike | null {
  return context.sourceCode?.parserServices ?? context.parserServices ?? null;
}

export function getTsNodeForEslintNode(
  context: EslintRuleContext,
  node: object,
): ts.Node | null {
  const nodeMap = getParserServices(context)?.esTreeNodeToTSNodeMap;
  if (!nodeMap) return null;
  return nodeMap.get(node) ?? null;
}

export function getRepoRelativePath(context: EslintRuleContext): string {
  const raw = normalizePath(getContextFilename(context));
  if (!raw || raw === "<input>" || raw === "<text>") return raw;
  const cwd = context.cwd ?? process.cwd();
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
  return normalizePath(path.relative(cwd, absolute));
}

export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function isTestFilePath(normalizedPath: string): boolean {
  return /\.(?:test|spec)\.[cm]?tsx?$/.test(normalizedPath);
}

function collectExportTargets(exportsField: unknown, pkgDir: string, out: Set<string>): void {
  if (!exportsField) return;
  if (typeof exportsField === "string") {
    out.add(path.resolve(pkgDir, exportsField));
    return;
  }
  if (typeof exportsField === "object") {
    for (const value of Object.values(exportsField as Record<string, unknown>)) {
      collectExportTargets(value, pkgDir, out);
    }
  }
}

function getDeclaredPackageExportTargets(filePath: string): Set<string> {
  let dir = path.dirname(path.resolve(filePath));
  while (true) {
    const pkgJsonPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgJsonPath)) {
      const cached = packageExportsCache.get(pkgJsonPath);
      if (cached) return cached;
      const targets = new Set<string>();
      try {
        const raw = fs.readFileSync(pkgJsonPath, "utf8");
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === "object" && parsed !== null && "exports" in parsed) {
          collectExportTargets(parsed.exports, dir, targets);
        }
      } catch {
        // Ignore unreadable package.json; treat as no declared exports.
      }
      packageExportsCache.set(pkgJsonPath, targets);
      return targets;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return new Set();
    }
    dir = parent;
  }
}

export function isDeclaredPackageExportEntrypoint(filePath: string): boolean {
  if (!filePath || filePath === "<input>") return false;
  const resolved = path.resolve(filePath);
  return getDeclaredPackageExportTargets(resolved).has(resolved);
}

export function unwrapExpr(expr: AstNodeLike | null | undefined): AstNodeLike | null | undefined {
  let curr = expr;
  while (
    curr &&
    (curr.type === "ChainExpression" ||
      curr.type === "TSAsExpression" ||
      curr.type === "TSSatisfiesExpression" ||
      curr.type === "TSNonNullExpression" ||
      curr.type === "ParenthesizedExpression")
  ) {
    curr = curr.expression as AstNodeLike | undefined;
  }
  return curr;
}

function collectStringLiterals(
  expr: AstNodeLike | null | undefined,
  out: string[],
): void {
  if (!expr) return;
  if (expr.type === "Literal" && typeof expr.value === "string") {
    out.push(expr.value);
    return;
  }
  if (expr.type === "TemplateLiteral") {
    const expressions = expr.expressions as AstNodeLike[] | undefined;
    const quasis = expr.quasis as AstNodeLike[] | undefined;
    if ((expressions?.length ?? 0) === 0 && quasis) {
      out.push(
        quasis
          .map((q) => {
            const val = q.value as { cooked?: string; raw?: string } | undefined;
            return val?.cooked ?? val?.raw ?? "";
          })
          .join(""),
      );
    }
    return;
  }
  if (expr.type === "ConditionalExpression") {
    collectStringLiterals(expr.consequent as AstNodeLike | undefined, out);
    collectStringLiterals(expr.alternate as AstNodeLike | undefined, out);
    return;
  }
  if (expr.type === "LogicalExpression") {
    collectStringLiterals(expr.left as AstNodeLike | undefined, out);
    collectStringLiterals(expr.right as AstNodeLike | undefined, out);
    return;
  }
  if (
    expr.type === "TSAsExpression" ||
    expr.type === "TSSatisfiesExpression" ||
    expr.type === "TSNonNullExpression" ||
    expr.type === "ParenthesizedExpression"
  ) {
    collectStringLiterals(expr.expression as AstNodeLike | undefined, out);
  }
}

export function getStaticAttrStrings(openingEl: AstNodeLike, attrName: string): string[] {
  const values: string[] = [];
  const attrs = (openingEl.attributes as AstNodeLike[] | undefined) ?? [];
  for (const attr of attrs) {
    const nameNode = attr.name as AstNodeLike | undefined;
    if (attr.type !== "JSXAttribute" || nameNode?.name !== attrName) continue;
    const valNode = attr.value as AstNodeLike | undefined;
    if (valNode?.type === "Literal" && typeof valNode.value === "string") {
      values.push(valNode.value);
    } else if (valNode?.type === "JSXExpressionContainer") {
      collectStringLiterals(valNode.expression as AstNodeLike | undefined, values);
    }
  }
  return values;
}

export function getJsxAttr(openingEl: AstNodeLike, attrName: string): AstNodeLike | null {
  const attrs = (openingEl.attributes as AstNodeLike[] | undefined) ?? [];
  for (const attr of attrs) {
    const nameNode = attr.name as AstNodeLike | undefined;
    if (
      attr.type === "JSXAttribute" &&
      nameNode?.type === "JSXIdentifier" &&
      nameNode.name === attrName
    ) {
      return attr;
    }
  }
  return null;
}

export function getObjectPropertyName(prop: AstNodeLike): string | null {
  if (prop.type !== "Property" || prop.computed) return null;
  const key = prop.key as AstNodeLike | undefined;
  if (key?.type === "Identifier" && typeof key.name === "string") return key.name;
  if (key?.type === "Literal" && typeof key.value === "string") return String(key.value);
  return null;
}
