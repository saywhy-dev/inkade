import { describe, expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const CORE_DIR = resolve(import.meta.dir);

const EXEMPT_CORE_ROOT_IMPORTS: Readonly<Record<string, ReadonlySet<string>>> = {
  // Adapter 1: Zod response validation boundary
  "sdk-transport.ts": new Set([
    "syncChecksumsResponseSchema",
    "syncPullResponseSchema",
    "syncPushResponseSchema",
  ]),
  // Adapter 2: query/ast.ts boundary
  "memory-query-evaluator.ts": new Set([
    "decodeObjectQueryCursor",
    "encodeObjectQueryCursor",
    "inferPropertyValueColumnKind",
    "isQueryScalarArray",
    "isScalarFilterField",
    "normalizeQueryTagPrefixes",
    "normalizeQueryTags",
    "parseObjectQueryAst",
    "parseObjectQueryScopeFilter",
    "parsePropertyFilterField",
  ]),
  // Adapter 3: markdown/parse-once.ts & sync/merge3.ts consumers
  "conflict-duplicate-projection.ts": new Set(["extractExcerpt", "markdownToPlainText"]),
  "conflict-resolution-helpers.ts": new Set(["extractExcerpt", "markdownToPlainText"]),
  "engine-baselines.ts": new Set(["extractExcerpt", "markdownToPlainText"]),
  "engine-conflict-resolver.ts": new Set(["markdownToPlainText"]),
  "engine-helpers.ts": new Set(["markdownToPlainText"]),
  "rebase-merge.ts": new Set(["mergeMarkdownSafely"]),
  "rebase-replica.ts": new Set(["markdownToPlainText"]),
  "rebase.ts": new Set(["markdownToPlainText"]),
};

function walkNonTestSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkNonTestSources(full, out);
    } else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out.sort();
}

function collectValueImports(filePath: string): Map<string, string[]> {
  const src = ts.sys.readFile(filePath);
  if (src === undefined) {
    throw new Error(`Failed to read source file: ${filePath}`);
  }
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const imports = new Map<string, string[]>();
  const add = (spec: string, names: readonly string[]): void => {
    const prev = imports.get(spec) ?? [];
    prev.push(...names);
    imports.set(spec, prev);
  };
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const spec = stmt.moduleSpecifier.text;
      const names: string[] = [];
      if (clause.name) names.push("default");
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          if (!el.isTypeOnly) names.push((el.propertyName ?? el.name).text);
        }
      } else if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        names.push("*");
      }
      if (names.length > 0) add(spec, names);
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      !stmt.isTypeOnly
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        const names = stmt.exportClause.elements
          .filter((el) => !el.isTypeOnly)
          .map((el) => (el.propertyName ?? el.name).text);
        if (names.length > 0) add(spec, names);
      } else {
        add(spec, ["*"]);
      }
    }
  }
  return imports;
}

describe("sync-engine/core zero-zod and @inkade/core/pure decoupling", () => {
  test("has zero zod imports, zero syncMutation*Schema calls, and only whitelisted @inkade/core root value imports", () => {
    const files = walkNonTestSources(CORE_DIR);
    expect(files.length).toBeGreaterThan(25);

    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(CORE_DIR, file);
      const imports = collectValueImports(file);
      for (const [spec, names] of imports) {
        if (spec === "zod" || spec.startsWith("zod/")) {
          violations.push(`${rel}: forbidden zod value import "${spec}"`);
        }
        if (spec === "@inkade/core") {
          const allowed = EXEMPT_CORE_ROOT_IMPORTS[rel] ?? new Set<string>();
          for (const name of names) {
            if (name === "syncMutationOpSchema" || name === "syncMutationEnvelopeSchema") {
              violations.push(`${rel}: forbidden schema import "${name}"`);
            } else if (!allowed.has(name)) {
              violations.push(`${rel}: non-exempt @inkade/core root value import "${name}"`);
            }
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
