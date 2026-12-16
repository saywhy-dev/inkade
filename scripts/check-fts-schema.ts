import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { walkFiles } from "./lib/fs-walk.ts";

export interface FtsSchemaColumns {
  readonly allColumns: readonly string[];
  readonly unindexedColumns: readonly string[];
}

export interface FtsSchemaViolation {
  readonly rule: "fts-schema-parse" | "unindexed-in-match" | "bm25-arity" | "snippet-column";
  readonly file: string;
  readonly detail: string;
}

export interface FtsSchemaAuditResult {
  readonly passed: boolean;
  readonly schema: FtsSchemaColumns;
  readonly scannedFiles: number;
  readonly violations: readonly FtsSchemaViolation[];
}

const FTS5_OPTIONS_PREFIXES = new Set([
  "tokenize",
  "prefix",
  "content",
  "content_rowid",
  "columnsize",
  "detail",
]);

function splitTopLevelCommaArgs(body: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | null = null;
  let depth = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? "";
    if (quote !== null) {
      current += ch;
      if (ch === quote && body[i - 1] !== "\\") {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) depth -= 1;
      current += ch;
      continue;
    }
    if (ch === "," && depth === 0) {
      if (current.trim().length > 0) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts;
}

export function parseFts5SchemaSql(sqlText: string): FtsSchemaColumns {
  const cleanSql = sqlText.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
  const headerRe =
    /CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?search_fts[`"']?\s+USING\s+fts5\s*\(/i;
  const headerMatch = headerRe.exec(cleanSql);
  if (!headerMatch) {
    throw new Error("Could not find CREATE VIRTUAL TABLE search_fts USING fts5(...) in 0001_fts5.sql");
  }

  const startIdx = headerMatch.index + headerMatch[0].length;
  let depth = 1;
  let quote: "'" | '"' | "`" | null = null;
  let endIdx = -1;

  for (let i = startIdx; i < cleanSql.length; i += 1) {
    const ch = cleanSql[i] ?? "";
    if (quote !== null) {
      if (ch === quote && cleanSql[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx < 0) {
    throw new Error("Unterminated fts5(...) column list in 0001_fts5.sql");
  }

  const body = cleanSql.slice(startIdx, endIdx);
  const items = splitTopLevelCommaArgs(body);
  const allColumns: string[] = [];
  const unindexedColumns: string[] = [];

  for (const item of items) {
    const eqMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=/.exec(item);
    if (eqMatch?.[1] && FTS5_OPTIONS_PREFIXES.has(eqMatch[1].toLowerCase())) {
      continue;
    }
    if (item.includes("=")) {
      continue;
    }
    const tokens = item.split(/\s+/).filter(Boolean);
    const rawCol = tokens[0]?.replace(/^[`"']|[`"']$/g, "");
    if (!rawCol) continue;
    allColumns.push(rawCol);
    if (tokens.slice(1).some((tok) => tok.toUpperCase() === "UNINDEXED")) {
      unindexedColumns.push(rawCol);
    }
  }

  return { allColumns, unindexedColumns };
}

interface ExtractedStringCandidate {
  readonly line: number;
  readonly text: string;
}

function extractSqlStringCandidates(relPath: string, sourceText: string): readonly ExtractedStringCandidate[] {
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: ExtractedStringCandidate[] = [];
  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      out.push({ line: lineOf(node), text: node.text });
      return;
    }
    if (ts.isTemplateExpression(node)) {
      let combined = node.head.text;
      for (const span of node.templateSpans) {
        combined += " __EXPR__ ";
        combined += span.literal.text;
        visit(span.expression);
      }
      out.push({ line: lineOf(node), text: combined });
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

function inspectCandidateAgainstSchema(
  relPath: string,
  candidate: ExtractedStringCandidate,
  schema: FtsSchemaColumns,
  unindexedSet: ReadonlySet<string>,
  violations: FtsSchemaViolation[],
): void {
  const { text, line } = candidate;
  const mentionsMatch = /\bMATCH\b/.test(text) || (/\bsearch_fts\b/i.test(text) && /\bmatch\b/i.test(text));
  if (mentionsMatch) {
    for (const m of text.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g)) {
      const col = m[1];
      if (col && unindexedSet.has(col)) {
        violations.push({
          rule: "unindexed-in-match",
          file: relPath,
          detail: `Line ${line}: UNINDEXED column "${col}" used in MATCH filter.`,
        });
      }
    }
  }

  for (const m of text.matchAll(/\bbm25\s*\(\s*search_fts\s*,([^)]*)\)/gi)) {
    const rawArgs = (m[1] ?? "").trim();
    const argCount = rawArgs.length === 0 ? 0 : splitTopLevelCommaArgs(rawArgs).length;
    if (argCount !== schema.allColumns.length) {
      violations.push({
        rule: "bm25-arity",
        file: relPath,
        detail: `Line ${line}: bm25(search_fts, ...) has ${argCount} weight arg(s), expected ${schema.allColumns.length} (${schema.allColumns.join(", ")}).`,
      });
    }
  }

  for (const m of text.matchAll(/\bsnippet\s*\(\s*search_fts\s*,\s*([^,)]+)/gi)) {
    const rawIdx = (m[1] ?? "").trim();
    if (!/^\d+$/.test(rawIdx)) {
      violations.push({
        rule: "snippet-column",
        file: relPath,
        detail: `Line ${line}: snippet(search_fts, ${rawIdx}, ...) column index must be an integer literal.`,
      });
      continue;
    }
    const colIdx = Number.parseInt(rawIdx, 10);
    if (colIdx < 0 || colIdx >= schema.allColumns.length) {
      violations.push({
        rule: "snippet-column",
        file: relPath,
        detail: `Line ${line}: snippet(search_fts, ${colIdx}, ...) column index out of bounds [0..${schema.allColumns.length - 1}].`,
      });
      continue;
    }
    const colName = schema.allColumns[colIdx];
    if (colName && unindexedSet.has(colName)) {
      violations.push({
        rule: "snippet-column",
        file: relPath,
        detail: `Line ${line}: snippet(search_fts, ${colIdx}, ...) targets UNINDEXED column "${colName}".`,
      });
    }
  }
}

export function auditFtsSchema(repoRoot: string = REPO_ROOT): FtsSchemaAuditResult {
  const ftsSqlRel = "packages/db/drizzle/0001_fts5.sql";
  const ftsSqlPath = resolve(repoRoot, ftsSqlRel);
  const violations: FtsSchemaViolation[] = [];

  if (!existsSync(ftsSqlPath)) {
    return {
      passed: false,
      schema: { allColumns: [], unindexedColumns: [] },
      scannedFiles: 0,
      violations: [
        {
          rule: "fts-schema-parse",
          file: ftsSqlRel,
          detail: "Missing packages/db/drizzle/0001_fts5.sql.",
        },
      ],
    };
  }

  let schema: FtsSchemaColumns;
  try {
    schema = parseFts5SchemaSql(readFileSync(ftsSqlPath, "utf8"));
  } catch (err) {
    violations.push({
      rule: "fts-schema-parse",
      file: ftsSqlRel,
      detail: err instanceof Error ? err.message : String(err),
    });
    return {
      passed: false,
      schema: { allColumns: [], unindexedColumns: [] },
      scannedFiles: 0,
      violations,
    };
  }

  if (schema.allColumns.length === 0) {
    violations.push({
      rule: "fts-schema-parse",
      file: ftsSqlRel,
      detail: "Parsed 0 columns from search_fts FTS5 definition.",
    });
  }

  const unindexedSet = new Set(schema.unindexedColumns);
  const files = walkFiles(["packages/db/src", "apps/server/src"], {
    rootDir: repoRoot,
    extensions: [".ts"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  });

  for (const rel of files) {
    const content = readFileSync(resolve(repoRoot, rel), "utf8");
    if (!/\b(?:search_fts|MATCH|bm25|snippet)\b/i.test(content)) continue;
    for (const candidate of extractSqlStringCandidates(rel, content)) {
      inspectCandidateAgainstSchema(rel, candidate, schema, unindexedSet, violations);
    }
  }

  return {
    passed: violations.length === 0,
    schema,
    scannedFiles: files.length,
    violations,
  };
}

if (import.meta.main) {
  const result = auditFtsSchema(REPO_ROOT);
  if (!result.passed) {
    console.error(`[check:fts-schema] FAIL (${result.violations.length} violation(s)):`);
    for (const v of result.violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    }
    process.exit(1);
  }
  console.log(
    `[check:fts-schema] PASS (${result.schema.allColumns.length} columns, ${result.schema.unindexedColumns.length} UNINDEXED, ${result.scannedFiles} files verified).`,
  );
}
