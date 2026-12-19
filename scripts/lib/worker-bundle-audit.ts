import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import ts from "typescript";
import {
  FORBIDDEN_WORKER_JS_CONTENT_PATTERNS,
  MAX_SYNC_WORKER_CLOSURE_BYTES,
  MAX_SYNC_WORKER_RAW_BYTES,
  REQUIRED_SYNC_WORKERS,
} from "./web-bundle-chunks.ts";

/** Walk emitted ESM, not source paths. Both VFS implementations import back into the worker. */
function collectImports(file: string, source: string, violations: string[]): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const dependencies: string[] = [];
  const add = (node: ts.Expression | undefined): void => {
    if (!node || !ts.isStringLiteralLike(node)) {
      violations.push(`Cannot resolve computed worker import in ${file}.`);
      return;
    }
    const specifier = node.text.replace(/[?#].*$/, "");
    if (!/^(?:\.{1,2}\/|\/assets\/)/.test(specifier) || specifier.includes("\\")) {
      violations.push(`Unsupported worker import ${node.text} in ${file}.`);
      return;
    }
    const target = specifier.startsWith("/")
      ? posix.normalize(specifier.slice(1))
      : posix.join(posix.dirname(file), specifier);
    if (!target.startsWith("assets/") || !/\.m?js$/.test(target)) {
      violations.push(`Invalid worker dependency ${target} in ${file}.`);
      return;
    }
    dependencies.push(target);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier);
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return dependencies;
}

function auditClosure(dist: string, entry: string, violations: string[]): void {
  // Set iteration visits new dependencies exactly once, including cyclic re-exports.
  const pending = new Set([entry]);
  let bytes = 0;
  for (const file of pending) {
    const abs = join(dist, file);
    const stat = existsSync(abs) ? statSync(abs) : null;
    if (!stat?.isFile() || relative(dist, realpathSync(abs)).split(sep).join("/") !== file) {
      violations.push(`Missing or invalid worker dependency ${file} (entry: ${entry}).`);
      continue;
    }
    const rawBytes = stat.size;
    bytes += rawBytes;
    if (file === entry && rawBytes > MAX_SYNC_WORKER_RAW_BYTES) {
      violations.push(`Sync worker chunk ${file} (${rawBytes} B) exceeds hard guardrail ${MAX_SYNC_WORKER_RAW_BYTES} B.`);
    }
    if (bytes > MAX_SYNC_WORKER_CLOSURE_BYTES) {
      violations.push(`Sync worker JS closure ${entry} exceeds hard guardrail ${MAX_SYNC_WORKER_CLOSURE_BYTES} B at ${file}.`);
      break;
    }
    const source = readFileSync(abs, "utf8");
    for (const pattern of FORBIDDEN_WORKER_JS_CONTENT_PATTERNS) {
      if (pattern.test(source)) violations.push(`Forbidden Zod marker leaked into worker chunk ${file} (entry: ${entry}).`);
    }
    for (const dependency of collectImports(file, source, violations)) pending.add(dependency);
  }
}

export function auditSyncWorkerBundles(dist: string, files: readonly string[]): string[] {
  const violations: string[] = [];
  const roots = new Set<string>();
  for (const name of REQUIRED_SYNC_WORKERS) {
    const entries = files.filter((file) => file.startsWith(`${name}-`) && /\.m?js$/.test(file));
    if (!entries.length) violations.push(`Missing required sync worker entry: ${name}.`);
    for (const entry of entries) roots.add(entry);
  }
  // Prewarm is a lazy main-thread launcher, not an independent worker; it can be inlined.
  for (const file of files) if (/^worker-prewarm-.+\.m?js$/.test(file)) roots.add(file);
  const root = realpathSync(dist);
  for (const entry of roots) auditClosure(root, `assets/${entry}`, violations);
  return violations;
}
