import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadKernelGateConfig, type KernelGatePhase } from "./check-serializers.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export interface OrphanProbeViolation {
  readonly rule: "migration-exec" | "fk-check" | "missing-cascade-fk" | "orphan-row";
  readonly target: string;
  readonly detail: string;
}

export interface OrphansAuditResult {
  readonly passed: boolean;
  readonly phase: KernelGatePhase;
  readonly appliedMigrations: number;
  readonly probedTables: readonly string[];
  readonly violations: readonly OrphanProbeViolation[];
}

const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const V2_POLYMORPHIC_TABLES = [
  "entity_tags", "entity_links", "entity_comments", "entity_attachments",
  "entity_property_index", "entity_chunks", "ade_thread_bindings",
  "thread_wake_events", "search_index",
] as const;

interface ForeignKeyRow {
  readonly id: number;
  readonly seq: number;
  readonly table: string;
  readonly from: string;
  readonly to: string;
  readonly on_update: string;
  readonly on_delete: string;
}

interface TableColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
}

function runMigrationsInMemory(sqlite: Database, repoRoot: string, violations: OrphanProbeViolation[]): number {
  const drizzleDir = resolve(repoRoot, "packages/db/drizzle");
  if (!existsSync(drizzleDir)) {
    violations.push({ rule: "migration-exec", target: "packages/db/drizzle", detail: "Drizzle migrations directory does not exist." });
    return 0;
  }
  const sqlFiles = readdirSync(drizzleDir).filter((f) => f.endsWith(".sql")).sort();
  let applied = 0;
  for (const file of sqlFiles) {
    const statements = readFileSync(resolve(drizzleDir, file), "utf8").split(STATEMENT_BREAKPOINT);
    try {
      for (const stmt of statements) {
        if (stmt.trim().length > 0) sqlite.exec(stmt);
      }
      applied += 1;
    } catch (err) {
      violations.push({ rule: "migration-exec", target: `packages/db/drizzle/${file}`, detail: err instanceof Error ? err.message : String(err) });
      break;
    }
  }
  return applied;
}

function assertForeignKeyCheckClean(sqlite: Database, label: string, violations: OrphanProbeViolation[]): void {
  const rows = sqlite.query<Record<string, unknown>, []>("PRAGMA foreign_key_check;").all();
  if (rows.length > 0) {
    violations.push({
      rule: "fk-check",
      target: label,
      detail: `PRAGMA foreign_key_check returned ${rows.length} violation(s): ${JSON.stringify(rows[0])}`,
    });
  }
}

function countRows(sqlite: Database, table: string): number {
  const row = sqlite.query<{ cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "${table}"`).get();
  return row?.cnt ?? 0;
}

function tableExists(sqlite: Database, table: string): boolean {
  return sqlite.query<{ name: string }, [string]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== null;
}

function runPreV2Probe(sqlite: Database, violations: OrphanProbeViolation[]): readonly string[] {
  const now = "2026-01-01T00:00:00.000Z";
  try {
    sqlite.exec(`
      INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
        VALUES ('ws_probe', 'ws-probe', 'Probe WS', 'usr_probe', '${now}', '${now}');
      INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
        VALUES ('spc_probe', 'ws_probe', 'spc-probe', 'Probe Space', 0, '${now}', '${now}');
      INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, created_at, updated_at)
        VALUES ('doc_probe', 'ws_probe', 'spc_probe', 'article', 'Probe Doc', 'probe-doc', '${now}', '${now}');
      INSERT INTO document_tags (document_id, tag) VALUES ('doc_probe', 'probe-tag');
      INSERT INTO document_links (id, workspace_id, source_document_id, target_slug_or_title, created_at)
        VALUES ('lnk_probe', 'ws_probe', 'doc_probe', 'Target Doc', '${now}');
    `);
    sqlite.query("DELETE FROM documents WHERE id = ?").run("doc_probe");
  } catch (err) {
    violations.push({
      rule: "orphan-row",
      target: "documents -> document_tags, document_links",
      detail: `Cascade delete failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    return ["document_tags", "document_links"];
  }
  assertForeignKeyCheckClean(sqlite, "post-delete pre-v2", violations);
  for (const childTable of ["document_tags", "document_links"] as const) {
    const remaining = countRows(sqlite, childTable);
    if (remaining !== 0) {
      violations.push({ rule: "orphan-row", target: childTable, detail: `Expected 0 rows in ${childTable} after parent document delete, found ${remaining}.` });
    }
  }
  return ["document_tags", "document_links"];
}

function findEntityRootsCascadeFk(sqlite: Database, table: string): { readonly typeCol: string; readonly idCol: string } | null {
  const rows = sqlite.query<ForeignKeyRow, []>(`PRAGMA foreign_key_list("${table}");`).all();
  const byId = new Map<number, ForeignKeyRow[]>();
  for (const row of rows) {
    const group = byId.get(row.id) ?? [];
    group.push(row);
    byId.set(row.id, group);
  }
  for (const group of byId.values()) {
    const sorted = [...group].sort((a, b) => a.seq - b.seq);
    const [first, second] = sorted;
    if (sorted.length !== 2 || !first || !second) continue;
    if (first.table !== "entity_roots" || second.table !== "entity_roots") continue;
    if (first.on_delete.toUpperCase() !== "CASCADE") continue;
    if (first.to === "entity_type" && second.to === "entity_id") return { typeCol: first.from, idCol: second.from };
    if (first.to === "entity_id" && second.to === "entity_type") return { typeCol: second.from, idCol: first.from };
  }
  return null;
}

function insertMinimalRow(sqlite: Database, table: string, overrides: Readonly<Record<string, string | number | null>>): void {
  const cols = sqlite.query<TableColumnInfo, []>(`PRAGMA table_info("${table}");`).all();
  const names: string[] = [];
  const vals: Array<string | number | null> = [];
  for (const col of cols) {
    if (col.name in overrides) {
      names.push(`"${col.name}"`);
      vals.push(overrides[col.name] ?? null);
    } else if (col.notnull === 1 && col.dflt_value === null) {
      names.push(`"${col.name}"`);
      if (/int|real|num/i.test(col.type)) vals.push(1);
      else if (col.name.includes("date")) vals.push("2026-01-01");
      else vals.push(`probe_${table}_${col.name}`);
    }
  }
  sqlite.query(`INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...vals);
}

function runV2Probe(sqlite: Database, violations: OrphanProbeViolation[]): readonly string[] {
  const fkColsByTable = new Map<string, { readonly typeCol: string; readonly idCol: string }>();
  for (const table of V2_POLYMORPHIC_TABLES) {
    if (!tableExists(sqlite, table)) {
      violations.push({ rule: "missing-cascade-fk", target: table, detail: `Required polymorphic table "${table}" does not exist.` });
      continue;
    }
    const fk = findEntityRootsCascadeFk(sqlite, table);
    if (!fk) {
      violations.push({
        rule: "missing-cascade-fk",
        target: table,
        detail: `Table "${table}" must declare composite FOREIGN KEY referencing entity_roots(entity_type, entity_id) ON DELETE CASCADE.`,
      });
      continue;
    }
    fkColsByTable.set(table, fk);
  }
  if (violations.length > 0 || !tableExists(sqlite, "entity_roots")) return V2_POLYMORPHIC_TABLES;

  const now = "2026-01-01T00:00:00.000Z";
  try {
    insertMinimalRow(sqlite, "workspaces", { id: "ws_probe", slug: "ws-probe", name: "Probe WS", owner_user_id: "usr_probe", created_at: now, updated_at: now });
    insertMinimalRow(sqlite, "spaces", { id: "spc_probe", workspace_id: "ws_probe", slug: "spc-probe", name: "Probe Space", sort_order: 0, created_at: now, updated_at: now });
    if (tableExists(sqlite, "attachments")) {
      insertMinimalRow(sqlite, "attachments", { id: "att_probe", workspace_id: "ws_probe", mime_type: "text/plain", byte_size: 1, sha256: "0".repeat(64), storage_key: "probe/key", filename: "probe.txt", created_at: now });
    }
    insertMinimalRow(sqlite, "documents", { id: "doc_probe", workspace_id: "ws_probe", space_id: "spc_probe", kind: "article", title: "Probe Doc", slug: "probe-doc", created_at: now, updated_at: now });
    insertMinimalRow(sqlite, "entity_roots", { entity_type: "document", entity_id: "doc_probe", workspace_id: "ws_probe", space_id: "spc_probe" });

    for (const [table, fk] of fkColsByTable.entries()) {
      insertMinimalRow(sqlite, table, {
        id: `probe_${table}`,
        entity_key: "doc:doc_probe",
        workspace_id: "ws_probe",
        space_id: "spc_probe",
        src_space_id: "spc_probe",
        dst_space_id: "spc_probe",
        dst_type: "document",
        dst_id: "doc_probe",
        attachment_id: "att_probe",
        [fk.typeCol]: "document",
        [fk.idCol]: "doc_probe",
        created_at: now,
        updated_at: now,
      });
    }
    sqlite.query("DELETE FROM entity_roots WHERE entity_type = ? AND entity_id = ?").run("document", "doc_probe");
  } catch (err) {
    violations.push({ rule: "orphan-row", target: "entity_roots", detail: `v2 cascade delete failed: ${err instanceof Error ? err.message : String(err)}` });
    return V2_POLYMORPHIC_TABLES;
  }

  assertForeignKeyCheckClean(sqlite, "post-delete v2", violations);
  for (const table of V2_POLYMORPHIC_TABLES) {
    const remaining = countRows(sqlite, table);
    if (remaining !== 0) {
      violations.push({ rule: "orphan-row", target: table, detail: `Expected 0 rows in ${table} after entity_roots delete, found ${remaining}.` });
    }
  }
  return V2_POLYMORPHIC_TABLES;
}

export function auditOrphans(repoRoot: string = REPO_ROOT): OrphansAuditResult {
  const config = loadKernelGateConfig(repoRoot);
  const violations: OrphanProbeViolation[] = [];
  const sqlite = new Database(":memory:");
  let appliedMigrations = 0;
  let probedTables: readonly string[] = [];
  try {
    sqlite.exec("PRAGMA foreign_keys = ON;");
    appliedMigrations = runMigrationsInMemory(sqlite, repoRoot, violations);
    if (violations.length === 0) assertForeignKeyCheckClean(sqlite, "post-migration", violations);
    if (violations.length === 0) {
      probedTables = config.phase === "v2" ? runV2Probe(sqlite, violations) : runPreV2Probe(sqlite, violations);
    }
  } finally {
    sqlite.close();
  }
  return { passed: violations.length === 0, phase: config.phase, appliedMigrations, probedTables, violations };
}

if (import.meta.main) {
  const result = auditOrphans(REPO_ROOT);
  if (!result.passed) {
    console.error(`[check:orphans] FAIL (${result.violations.length} violation(s)):`);
    for (const v of result.violations) console.error(`  - [${v.rule}] ${v.target}: ${v.detail}`);
    process.exit(1);
  }
  console.log(`[check:orphans] PASS (phase=${result.phase}, ${result.appliedMigrations} migrations applied, PRAGMA foreign_key_check=0, cascade verified on ${result.probedTables.join(", ")}).`);
}
