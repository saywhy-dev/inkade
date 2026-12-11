import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { loadKernelGateConfig, type KernelGatePhase } from "./check-serializers.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { walkFiles } from "./lib/fs-walk.ts";

export interface PersistedShapeViolation {
  readonly rule: "migration-parity" | "forbidden-ddl" | "missing-v2-table" | "legacy-shape" | "dexie-schema" | "mobile-storage";
  readonly file: string;
  readonly detail: string;
}

export interface PersistedShapeAuditResult {
  readonly passed: boolean;
  readonly phase: KernelGatePhase;
  readonly checkedSqlFiles: number;
  readonly violations: readonly PersistedShapeViolation[];
}

const PRE_V2_BASELINE_TABLES = new Set([
  "accounts", "ade_thread_bindings", "agent_briefing_jobs", "agent_briefing_runs", "ai_settings",
  "api_tokens", "attachments", "audit_logs", "bridge_sessions", "calendar_events_cache",
  "calendar_subscriptions", "chunk_embeddings", "context_packs", "document_artifacts", "document_assets",
  "document_chunks", "document_highlights", "document_links", "document_revisions", "document_tags",
  "document_tasks", "document_templates", "document_triage", "document_yjs_states", "documents",
  "highlight_comments", "idempotency_keys", "ingest_webhooks", "mutation_batches", "outline_nodes",
  "project_scope_rules", "public_sites", "rss_feeds", "saved_views", "search_fts", "sessions",
  "share_links", "space_property_schemas", "spaces", "sync_applied_mutations", "sync_changelog",
  "sync_client_id_aliases", "sync_entity_checksums", "sync_workspace_state", "thread_wake_events",
  "user_preferences", "users", "verifications", "workspace_invitations", "workspace_members",
  "workspace_tags", "workspaces",
]);

const PRE_V2_BASELINE_TASK_COLUMNS = new Set([
  "task_priority", "task_scheduled_date", "task_scheduled_slot", "task_scheduled_start_min",
  "task_due_date", "task_duration_min", "task_recurrence_rule", "task_completed_at",
  "task_spawned_next_node_id",
]);

const V2_FORBIDDEN_LEGACY_TABLES = new Set([
  "document_tasks", "document_tags", "document_links", "document_highlights",
  "highlight_comments", "space_property_schemas", "document_chunks",
]);

const V2_REQUIRED_TABLES = ["entity_roots", "search_index", "task_sequence_counters"] as const;
const BOGUS_DDL_COLUMN_RE = /\b(?:task_legacy_shim|legacy_[a-z0-9_]+|compat_[a-z0-9_]+)\b/gi;

function normalizeSql(sql: string): string {
  return sql.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
}

function unwrapConstExpr(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr)) curr = curr.expression;
  return curr;
}

function readStrLit(node: ts.Expression): string | null {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null;
}

function extractJournalTags(obj: ts.ObjectLiteralExpression): string[] {
  const tags: string[] = [];
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isArrayLiteralExpression(prop.initializer)) continue;
    const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
    if (key !== "entries") continue;
    for (const entry of prop.initializer.elements) {
      if (!ts.isObjectLiteralExpression(entry)) continue;
      for (const ep of entry.properties) {
        if (!ts.isPropertyAssignment(ep)) continue;
        const ek = ts.isIdentifier(ep.name) || ts.isStringLiteral(ep.name) ? ep.name.text : null;
        const val = ek === "tag" ? readStrLit(ep.initializer) : null;
        if (val) tags.push(val);
      }
    }
  }
  return tags;
}

function parseInlineMigrationsTs(repoRoot: string): {
  readonly sqlByTag: ReadonlyMap<string, string>;
  readonly journalTags: readonly string[];
} {
  const inlinePath = resolve(repoRoot, "packages/db/src/migrations-inline.ts");
  if (!existsSync(inlinePath)) return { sqlByTag: new Map(), journalTags: [] };
  const sf = ts.createSourceFile(inlinePath, readFileSync(inlinePath, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const sqlByTag = new Map<string, string>();
  let journalTags: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const init = unwrapConstExpr(node.initializer);
      if (node.name.text === "SQL_BY_TAG" && ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const key = ts.isStringLiteral(prop.name) || ts.isIdentifier(prop.name) ? prop.name.text : null;
          const val = readStrLit(prop.initializer);
          if (key !== null && val !== null) sqlByTag.set(key, val);
        }
      } else if (node.name.text === "INLINE_MIGRATION_JOURNAL" && ts.isObjectLiteralExpression(init)) {
        journalTags = extractJournalTags(init);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { sqlByTag, journalTags };
}

function checkMigrationParity(
  repoRoot: string,
  sqlFiles: readonly string[],
  violations: PersistedShapeViolation[],
): void {
  const drizzleDir = resolve(repoRoot, "packages/db/drizzle");
  const inline = parseInlineMigrationsTs(repoRoot);
  if (inline.sqlByTag.size === 0) {
    violations.push({
      rule: "migration-parity",
      file: "packages/db/src/migrations-inline.ts",
      detail: "Unable to locate SQL_BY_TAG entries in migrations-inline.ts.",
    });
    return;
  }

  const diskTags = new Set<string>();
  for (const file of sqlFiles) {
    const tag = file.replace(/\.sql$/, "");
    diskTags.add(tag);
    const diskSql = readFileSync(resolve(drizzleDir, file), "utf8");
    const inlineSql = inline.sqlByTag.get(tag);
    if (inlineSql === undefined) {
      violations.push({ rule: "migration-parity", file: `packages/db/drizzle/${file}`, detail: `Migration tag "${tag}" is missing from migrations-inline.ts.` });
      continue;
    }
    if (normalizeSql(diskSql) !== normalizeSql(inlineSql)) {
      violations.push({ rule: "migration-parity", file: `packages/db/drizzle/${file}`, detail: `SQL content for "${tag}" drifted from migrations-inline.ts.` });
    }
    if (!inline.journalTags.includes(tag)) {
      violations.push({ rule: "migration-parity", file: "packages/db/src/migrations-inline.ts", detail: `Migration tag "${tag}" is missing from INLINE_MIGRATION_JOURNAL.entries.` });
    }
  }
  for (const tag of inline.sqlByTag.keys()) {
    if (!diskTags.has(tag)) {
      violations.push({ rule: "migration-parity", file: "packages/db/src/migrations-inline.ts", detail: `Inline migration tag "${tag}" has no matching packages/db/drizzle/${tag}.sql.` });
    }
  }
}

function extractSqlDdlFacts(cleanSql: string): {
  readonly tables: readonly string[];
  readonly taskColumnsByTable: ReadonlyMap<string, readonly string[]>;
  readonly bogusIdentifiers: readonly string[];
} {
  const tables: string[] = [];
  const taskColumnsByTable = new Map<string, string[]>();
  const addTaskCol = (tbl: string, col: string): void => {
    const list = taskColumnsByTable.get(tbl) ?? [];
    list.push(col);
    taskColumnsByTable.set(tbl, list);
  };
  const bogusIdentifiers = [...new Set(Array.from(cleanSql.matchAll(BOGUS_DDL_COLUMN_RE), (m) => m[0]))];
  const createRe = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z0-9_]+)[`"']?\s*(?:\(|USING\s+fts5\s*\()/gi;
  for (const m of cleanSql.matchAll(createRe)) if (m[1]) tables.push(m[1]);

  const createBodyRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z0-9_]+)[`"']?\s*\(([\s\S]*?)\)\s*;/gi;
  for (const m of cleanSql.matchAll(createBodyRe)) {
    const tableName = m[1] ?? "";
    for (const line of (m[2] ?? "").split("\n")) {
      const trimmed = line.trim();
      if (/^(?:FOREIGN|PRIMARY|UNIQUE|CHECK|CONSTRAINT)\b/i.test(trimmed)) continue;
      const colMatch = /^[`"']?([a-zA-Z0-9_]+)[`"']?\s+/i.exec(trimmed);
      if (colMatch?.[1]?.startsWith("task_")) addTaskCol(tableName, colMatch[1]);
    }
  }
  const alterRe = /ALTER\s+TABLE\s+[`"']?([a-zA-Z0-9_]+)[`"']?\s+ADD\s+(?:COLUMN\s+)?[`"']?([a-zA-Z0-9_]+)[`"']?/gi;
  for (const m of cleanSql.matchAll(alterRe)) if (m[1] && m[2]?.startsWith("task_")) addTaskCol(m[1], m[2]);
  return { tables: [...new Set(tables)], taskColumnsByTable, bogusIdentifiers };
}

function checkSqlSchemaRules(
  repoRoot: string,
  phase: KernelGatePhase,
  sqlFiles: readonly string[],
  violations: PersistedShapeViolation[],
): void {
  const drizzleDir = resolve(repoRoot, "packages/db/drizzle");
  const allTables = new Set<string>();
  for (const file of sqlFiles) {
    const rel = `packages/db/drizzle/${file}`;
    const facts = extractSqlDdlFacts(stripSqlComments(readFileSync(resolve(drizzleDir, file), "utf8")));
    for (const bad of facts.bogusIdentifiers) {
      violations.push({ rule: "forbidden-ddl", file: rel, detail: `Forbidden shim/legacy identifier "${bad}" found in SQL DDL.` });
    }
    for (const tbl of facts.tables) {
      allTables.add(tbl);
      if (phase === "pre-v2" && !PRE_V2_BASELINE_TABLES.has(tbl)) {
        violations.push({ rule: "legacy-shape", file: rel, detail: `Unapproved table "${tbl}" in pre-v2 phase.` });
      } else if (phase === "v2" && V2_FORBIDDEN_LEGACY_TABLES.has(tbl)) {
        violations.push({ rule: "legacy-shape", file: rel, detail: `Legacy table "${tbl}" must be removed in v2 phase.` });
      }
    }
    for (const [tbl, cols] of facts.taskColumnsByTable.entries()) {
      for (const col of cols) {
        if (phase === "pre-v2" && !PRE_V2_BASELINE_TASK_COLUMNS.has(col)) {
          violations.push({ rule: "forbidden-ddl", file: rel, detail: `Unapproved task_* column "${tbl}.${col}" in pre-v2 phase.` });
        } else if (phase === "v2" && (tbl === "outline_nodes" || PRE_V2_BASELINE_TASK_COLUMNS.has(col))) {
          violations.push({ rule: "legacy-shape", file: rel, detail: `Legacy task column "${tbl}.${col}" must be removed in v2 phase.` });
        }
      }
    }
  }
  if (phase === "v2") {
    for (const required of V2_REQUIRED_TABLES) {
      if (!allTables.has(required)) {
        violations.push({ rule: "missing-v2-table", file: "packages/db/drizzle", detail: `Required v2 table "${required}" missing from migrations.` });
      }
    }
  }
}

function checkClientReplicaSchemas(repoRoot: string, phase: KernelGatePhase, violations: PersistedShapeViolation[]): void {
  const dexieRel = "packages/sync-engine/src/idb/replica-helpers.ts";
  const dexiePath = resolve(repoRoot, dexieRel);
  if (!existsSync(dexiePath)) {
    violations.push({ rule: "dexie-schema", file: dexieRel, detail: "Missing Dexie replica schema file." });
  } else {
    const dexieText = readFileSync(dexiePath, "utf8");
    if (phase === "pre-v2" && !/this\.version\s*\(\s*1\s*\)\s*\.stores\s*\(/.test(dexieText)) {
      violations.push({ rule: "dexie-schema", file: dexieRel, detail: "Expected ReplicaDexieDb version(1).stores(...) in pre-v2 phase." });
    }
    if (phase === "v2") {
      if (dexieText.includes("[entityType+documentId]")) {
        violations.push({ rule: "dexie-schema", file: dexieRel, detail: 'Legacy Dexie v1 index "[entityType+documentId]" is forbidden in v2 phase.' });
      }
      if (!/\.version\s*\(\s*2\s*\)/.test(dexieText)) {
        violations.push({ rule: "dexie-schema", file: dexieRel, detail: "Dexie replica schema must declare version(2) in v2 phase." });
      }
    }
  }

  const sqliteSchemaRel = "packages/sync-engine/src/sqlite/schema.ts";
  const sqliteSchemaPath = resolve(repoRoot, sqliteSchemaRel);
  if (!existsSync(sqliteSchemaPath)) {
    violations.push({ rule: "mobile-storage", file: sqliteSchemaRel, detail: "Missing SQLite sync schema definition." });
  } else {
    const schemaText = readFileSync(sqliteSchemaPath, "utf8");
    for (const m of schemaText.matchAll(BOGUS_DDL_COLUMN_RE)) {
      violations.push({ rule: "forbidden-ddl", file: sqliteSchemaRel, detail: `Forbidden shim/legacy identifier "${m[0]}" in SQLite sync schema.` });
    }
    for (const req of ["local_outbox_mutations", "local_replica_entities", "local_replica_fts"]) {
      if (!schemaText.includes(req)) {
        violations.push({ rule: "mobile-storage", file: sqliteSchemaRel, detail: `Missing required SQLite sync table "${req}".` });
      }
    }
  }

  const mobileStoreFiles = walkFiles(["apps/mobile/src/storage"], { rootDir: repoRoot, extensions: [".ts", ".tsx"], excludeTestFiles: true, relativePaths: true });
  if (mobileStoreFiles.length === 0) {
    violations.push({ rule: "mobile-storage", file: "apps/mobile/src/storage", detail: "No mobile storage modules found." });
    return;
  }
  for (const rel of mobileStoreFiles) {
    const content = readFileSync(resolve(repoRoot, rel), "utf8");
    if (!/CREATE\s+TABLE|ALTER\s+TABLE/i.test(content)) continue;
    for (const m of content.matchAll(BOGUS_DDL_COLUMN_RE)) {
      violations.push({ rule: "forbidden-ddl", file: rel, detail: `Forbidden shim/legacy DDL identifier "${m[0]}".` });
    }
  }
}

export function auditPersistedShape(repoRoot: string = REPO_ROOT): PersistedShapeAuditResult {
  const config = loadKernelGateConfig(repoRoot);
  const violations: PersistedShapeViolation[] = [];
  const drizzleDir = resolve(repoRoot, "packages/db/drizzle");
  const sqlFiles = existsSync(drizzleDir) ? readdirSync(drizzleDir).filter((f) => f.endsWith(".sql")).sort() : [];
  if (sqlFiles.length === 0) {
    violations.push({ rule: "migration-parity", file: "packages/db/drizzle", detail: "No SQL migration files found in packages/db/drizzle." });
  } else {
    checkMigrationParity(repoRoot, sqlFiles, violations);
    checkSqlSchemaRules(repoRoot, config.phase, sqlFiles, violations);
  }
  checkClientReplicaSchemas(repoRoot, config.phase, violations);
  return { passed: violations.length === 0, phase: config.phase, checkedSqlFiles: sqlFiles.length, violations };
}

if (import.meta.main) {
  const result = auditPersistedShape(REPO_ROOT);
  if (!result.passed) {
    console.error(`[check:persisted-shape] FAIL (${result.violations.length} violation(s)):`);
    for (const v of result.violations) console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    process.exit(1);
  }
  console.log(`[check:persisted-shape] PASS (phase=${result.phase}, ${result.checkedSqlFiles} Drizzle SQL migrations matched inline, Dexie & Mobile schemas verified).`);
}
