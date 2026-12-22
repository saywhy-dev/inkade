import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export interface OrphanProbeViolation {
  readonly rule: "forbidden-ddl" | "missing-core-table" | "migration-exec" | "fk-check" | "missing-cascade-fk" | "orphan-row";
  readonly target: string;
  readonly detail: string;
}

export interface OrphansAuditResult {
  readonly passed: boolean;
  readonly phase: "v2";
  readonly appliedMigrations: number;
  readonly probedTables: readonly string[];
  readonly violations: readonly OrphanProbeViolation[];
}

const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const V32_POLYMORPHIC_TABLES = [
  "entity_tags", "entity_links", "entity_comments", "object_blobs",
  "entity_property_index", "entity_chunks", "ade_thread_bindings",
  "thread_wake_events", "search_index", "worker_jobs",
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

/** Legacy DDL and shim pseudo-columns are forbidden in every Drizzle migration, not just the baseline. */
const FORBIDDEN_LEGACY_TABLES = [
  "document_tasks", "document_tags", "document_links", "document_highlights",
  "highlight_comments", "space_property_schemas", "document_chunks",
  "entity_roots", "attachments", "entity_attachments",
] as const;
const REQUIRED_CORE_TABLES = [
  "object_types", "objects", "blobs", "blob_derivatives", "object_blobs",
  "pending_blob_unlinks", "search_index", "task_sequence_counters",
] as const;
const createTableRegex = (table: string): RegExp =>
  new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[\\x60\\"\\[]?${table}[\\x60\\"\\]]?\\b`, "i");

function auditLegacyDdl(repoRoot: string, violations: OrphanProbeViolation[]): void {
  const drizzleDir = resolve(repoRoot, "packages/db/drizzle");
  if (!existsSync(drizzleDir)) {
    violations.push({ rule: "missing-core-table", target: "packages/db/drizzle", detail: "Drizzle migrations directory does not exist." });
    return;
  }
  const sqlByFile = new Map(
    readdirSync(drizzleDir).filter((f) => f.endsWith(".sql")).map((f) => [f, readFileSync(resolve(drizzleDir, f), "utf8")]),
  );
  for (const [file, sql] of sqlByFile) {
    const target = `packages/db/drizzle/${file}`;
    for (const table of FORBIDDEN_LEGACY_TABLES) {
      if (createTableRegex(table).test(sql)) {
        violations.push({ rule: "forbidden-ddl", target, detail: `Retired table "${table}" must not exist in the V3.2 schema.` });
      }
    }
    const outline = /CREATE\s+TABLE\s+[`"[]?outline_nodes[`"\]]?\s*\(([\s\S]*?)\);/i.exec(sql)?.[1] ?? "";
    const legacyOutlineColumns = new Set([
      ...[...outline.matchAll(/[`"[]?(task_\w+)[`"\]]?/gi)].map((m) => m[1]),
      ...[...sql.matchAll(/ALTER\s+TABLE\s+[`"[]?outline_nodes[`"\]]?\s+ADD\s+(?:COLUMN\s+)?[`"[]?(task_\w+)[`"\]]?/gi)].map((m) => m[1]),
    ]);
    for (const column of legacyOutlineColumns) {
      violations.push({ rule: "forbidden-ddl", target, detail: `Legacy outline_nodes column "${column}" is forbidden.` });
    }
    for (const match of sql.matchAll(/[`"[]?(task_legacy_shim|legacy_\w+|compat_\w+)[`"\]]?/gi)) {
      violations.push({ rule: "forbidden-ddl", target, detail: `Shim pseudo-column "${match[1]}" is forbidden.` });
    }
  }
  const allSql = [...sqlByFile.values()].join("\n");
  for (const table of REQUIRED_CORE_TABLES) {
    if (!createTableRegex(table).test(allSql)) {
      violations.push({ rule: "missing-core-table", target: `packages/db/drizzle/${table}`, detail: `Required V3.2 core table "${table}" is missing.` });
    }
  }
}

function findObjectsCascadeFk(sqlite: Database, table: string): { readonly typeCol: string; readonly idCol: string } | null {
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
    if (first.table !== "objects" || second.table !== "objects") continue;
    if (first.on_delete.toUpperCase() !== "CASCADE") continue;
    if (first.to === "type_id" && second.to === "id") return { typeCol: first.from, idCol: second.from };
    if (first.to === "id" && second.to === "type_id") return { typeCol: second.from, idCol: first.from };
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

function seedKernelWorkspace(sqlite: Database, workspaceId: string, spaceId: string, now: string): void {
  insertMinimalRow(sqlite, "workspaces", {
    id: workspaceId, slug: `${workspaceId}-slug`, name: "Probe WS", owner_user_id: "usr_probe",
    created_at: now, updated_at: now,
  });
  insertMinimalRow(sqlite, "spaces", {
    id: spaceId, workspace_id: workspaceId, slug: `${spaceId}-slug`, name: "Probe Space",
    sort_order: 0, created_at: now, updated_at: now,
  });
}

function seedObjectType(sqlite: Database, workspaceId: string, typeId: string, now: string): void {
  insertMinimalRow(sqlite, "object_types", {
    workspace_id: workspaceId, type_id: typeId, name: typeId, plural_name: `${typeId}s`,
    created_at: now, updated_at: now,
  });
}

function seedObject(sqlite: Database, workspaceId: string, spaceId: string, typeId: string, id: string, now: string): void {
  insertMinimalRow(sqlite, "objects", {
    id, type_id: typeId, workspace_id: workspaceId, space_id: spaceId,
    title: "Probe Object", created_at: now, updated_at: now,
  });
}

function seedBlob(sqlite: Database, workspaceId: string, id: string, now: string): void {
  insertMinimalRow(sqlite, "blobs", {
    id, workspace_id: workspaceId, lifecycle: "live", mime_type: "text/plain", byte_size: 1,
    sha256: "0".repeat(64), storage_key: `probe/${id}`, filename: `${id}.txt`,
    created_at: now, updated_at: now,
  });
}

function runV32CascadeProbe(sqlite: Database, violations: OrphanProbeViolation[]): readonly string[] {
  const fkColsByTable = new Map<string, { readonly typeCol: string; readonly idCol: string }>();
  for (const table of V32_POLYMORPHIC_TABLES) {
    if (!tableExists(sqlite, table)) {
      violations.push({ rule: "missing-cascade-fk", target: table, detail: `Required polymorphic table "${table}" does not exist.` });
      continue;
    }
    const fk = findObjectsCascadeFk(sqlite, table);
    if (!fk) {
      violations.push({
        rule: "missing-cascade-fk",
        target: table,
        detail: `Table "${table}" must declare composite FOREIGN KEY referencing objects(type_id, id) ON DELETE CASCADE.`,
      });
      continue;
    }
    fkColsByTable.set(table, fk);
  }
  if (violations.length > 0 || !tableExists(sqlite, "objects")) return V32_POLYMORPHIC_TABLES;

  const now = "2026-01-01T00:00:00.000Z";
  const workspaceId = "ws_probe";
  const spaceId = "spc_probe";
  const targets = [
    { typeId: "document", objectId: "doc_probe" },
    { typeId: "custom:probe_asset", objectId: "obj_probe_asset" },
  ] as const;
  try {
    seedKernelWorkspace(sqlite, workspaceId, spaceId, now);
    for (const target of targets) seedObjectType(sqlite, workspaceId, target.typeId, now);
    seedBlob(sqlite, workspaceId, "att_probe", now);
    for (const target of targets) seedObject(sqlite, workspaceId, spaceId, target.typeId, target.objectId, now);
    insertMinimalRow(sqlite, "documents", {
      id: "doc_probe", workspace_id: workspaceId, space_id: spaceId, kind: "article",
      title: "Probe Doc", slug: "probe-doc", created_at: now, updated_at: now,
    });

    for (const [table, fk] of fkColsByTable.entries()) {
      for (const target of targets) {
        const suffix = target.typeId.replace(/[^a-z0-9]/gi, "_");
        insertMinimalRow(sqlite, table, {
          id: `probe_${table}_${suffix}`,
          entity_key: `${target.typeId}:${target.objectId}`,
          workspace_id: workspaceId,
          space_id: spaceId,
          src_space_id: spaceId,
          dst_space_id: spaceId,
          [fk.typeCol]: target.typeId,
          [fk.idCol]: target.objectId,
          src_type: target.typeId,
          src_id: target.objectId,
          dst_type: target.typeId,
          dst_id: target.objectId,
          target_type: target.typeId,
          target_id: target.objectId,
          entity_type: target.typeId,
          entity_id: target.objectId,
          object_type: target.typeId,
          object_id: target.objectId,
          blob_id: "att_probe",
          attachment_id: "att_probe",
          external_thread_id: `ext_${target.objectId}`,
          dedupe_key: `dedupe_${target.objectId}`,
          created_at: now,
          updated_at: now,
        });
      }
    }

    for (let deleted = 0; deleted < targets.length; deleted += 1) {
      const target = targets[deleted]!;
      sqlite.query("DELETE FROM objects WHERE type_id = ? AND id = ?").run(target.typeId, target.objectId);
      assertForeignKeyCheckClean(sqlite, `post-delete objects ${target.typeId}`, violations);
      for (const table of V32_POLYMORPHIC_TABLES) {
        const expected = targets.length - deleted - 1;
        const remaining = countRows(sqlite, table);
        if (remaining !== expected) {
          violations.push({
            rule: "orphan-row",
            target: table,
            detail: `Expected ${expected} rows in ${table} after deleting ${target.typeId}, found ${remaining}.`,
          });
        }
      }
    }
    if (countRows(sqlite, "documents") !== 0) {
      violations.push({ rule: "orphan-row", target: "documents", detail: "Specialized document row survived objects cascade." });
    }
  } catch (err) {
    violations.push({ rule: "orphan-row", target: "objects", detail: `v3.2 cascade probe failed: ${err instanceof Error ? err.message : String(err)}` });
  }
  return V32_POLYMORPHIC_TABLES;
}

function runWorkspaceDeleteOrderProbe(repoRoot: string, violations: OrphanProbeViolation[]): void {
  const probe = new Database(":memory:");
  const localViolations: OrphanProbeViolation[] = [];
  try {
    probe.exec("PRAGMA foreign_keys = ON;");
    runMigrationsInMemory(probe, repoRoot, localViolations);
    if (localViolations.length > 0) {
      violations.push(...localViolations.map((v) => ({ ...v, target: `workspace-delete-order/${v.target}` })));
      return;
    }
    const now = "2026-01-01T00:00:00.000Z";
    const workspaceId = "ws_order_probe";
    const spaceId = "spc_order_probe";
    try {
      seedKernelWorkspace(probe, workspaceId, spaceId, now);
      // `tasks.status_id` is RESTRICT: keep the workflow state in a sibling workspace so the
      // probe isolates the object_types/objects DDL order instead of the documented task teardown.
      insertMinimalRow(probe, "workspaces", {
        id: "ws_order_keep", slug: "ws-order-keep", name: "Keep WS", owner_user_id: "usr_probe",
        created_at: now, updated_at: now,
      });
      for (const typeId of ["document", "task", "project"] as const) seedObjectType(probe, workspaceId, typeId, now);
      seedBlob(probe, workspaceId, "att_order_probe", now);
      insertMinimalRow(probe, "workflow_states", {
        id: "wst_order_probe", workspace_id: "ws_order_keep", scope_type: "workspace", scope_id: null,
        name: "Probe State", category: "active", created_at: now, updated_at: now,
      });
      seedObject(probe, workspaceId, spaceId, "document", "doc_order_probe", now);
      seedObject(probe, workspaceId, spaceId, "task", "tsk_order_probe", now);
      seedObject(probe, workspaceId, spaceId, "project", "prj_order_probe", now);
      seedObject(probe, workspaceId, spaceId, "document", "doc_cover_probe", now);
      insertMinimalRow(probe, "object_blobs", {
        id: "eat_order_probe", workspace_id: workspaceId, space_id: spaceId,
        object_type: "document", object_id: "doc_order_probe", blob_id: "att_order_probe",
        role: "primary", source: "explicit", source_ref_id: "", created_at: now,
      });
      probe.query("UPDATE objects SET cover_blob_id = ? WHERE id = ?").run("att_order_probe", "doc_cover_probe");
      insertMinimalRow(probe, "documents", {
        id: "doc_order_probe", workspace_id: workspaceId, space_id: spaceId, kind: "article",
        title: "Probe Doc", slug: "probe-order-doc", created_at: now, updated_at: now,
      });
      insertMinimalRow(probe, "projects", {
        id: "prj_order_probe", workspace_id: workspaceId, space_id: spaceId, slug: "probe-order-prj",
        key_prefix: "POP", name: "Probe Project", created_at: now, updated_at: now,
      });
      insertMinimalRow(probe, "tasks", {
        id: "tsk_order_probe", workspace_id: workspaceId, space_id: spaceId, project_id: null,
        parent_task_id: null, delegated_binding_id: null, status_id: "wst_order_probe",
        order_key: "a0", title: "Probe Task", created_at: now, updated_at: now,
      });
      probe.query("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
      assertForeignKeyCheckClean(probe, "post-delete workspaces", violations);
      for (const table of [
        "object_types", "objects", "blobs", "object_blobs", "documents", "tasks", "projects", "spaces",
      ] as const) {
        if (countRows(probe, table) !== 0) {
          violations.push({
            rule: "orphan-row",
            target: `workspace-delete-order/${table}`,
            detail: `Expected 0 rows after DELETE FROM workspaces, found ${countRows(probe, table)}.`,
          });
        }
      }
    } catch (err) {
      violations.push({
        rule: "orphan-row",
        target: "workspace-delete-order",
        detail: `DELETE FROM workspaces hit a RESTRICT or failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } finally {
    probe.close();
  }
}

export function auditOrphans(repoRoot: string = REPO_ROOT): OrphansAuditResult {
  const violations: OrphanProbeViolation[] = [];
  auditLegacyDdl(repoRoot, violations);
  const sqlite = new Database(":memory:");
  let appliedMigrations = 0;
  let probedTables: readonly string[] = [];
  try {
    sqlite.exec("PRAGMA foreign_keys = ON;");
    appliedMigrations = runMigrationsInMemory(sqlite, repoRoot, violations);
    if (violations.length === 0) assertForeignKeyCheckClean(sqlite, "post-migration", violations);
    if (violations.length === 0) probedTables = runV32CascadeProbe(sqlite, violations);
    if (violations.length === 0) runWorkspaceDeleteOrderProbe(repoRoot, violations);
  } finally {
    sqlite.close();
  }
  return { passed: violations.length === 0, phase: "v2", appliedMigrations, probedTables, violations };
}

if (import.meta.main) {
  const result = auditOrphans(REPO_ROOT);
  if (!result.passed) {
    console.error(`[check:orphans] FAIL (${result.violations.length} violation(s)):`);
    for (const v of result.violations) console.error(`  - [${v.rule}] ${v.target}: ${v.detail}`);
    process.exit(1);
  }
  console.log(`[check:orphans] PASS (phase=${result.phase}, ${result.appliedMigrations} migrations applied, PRAGMA foreign_key_check=0, cascade verified on ${result.probedTables.join(", ")}, DELETE FROM workspaces DDL order verified).`);
}
