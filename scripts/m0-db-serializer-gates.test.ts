import { afterEach, describe, expect, it } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { INLINE_MIGRATION_JOURNAL } from "../packages/db/src/migrations-inline.ts";
import { auditFtsSchema } from "./check-fts-schema.ts";
import { auditOrphans } from "./check-orphans.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-m0-gates-"));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function seedCleanFtsRepo(root: string): void {
  writeRepoFile(
    root,
    "packages/db/drizzle/0001_fts5.sql",
    `CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  entity_key UNINDEXED,
  workspace_id UNINDEXED,
  entity_type UNINDEXED,
  document_id UNINDEXED,
  node_id UNINDEXED,
  space_id UNINDEXED,
  kind UNINDEXED,
  title,
  body,
  tokens,
  tokenize='unicode61'
);\n`,
  );
  writeRepoFile(
    root,
    "apps/server/src/search.ts",
    `export const SQL = \`SELECT snippet(search_fts, 8, '<mark>', '</mark>', '...', 20), bm25(search_fts, 0,0,0,0,0,0,0, 10, 2, 1) FROM search_fts WHERE search_fts MATCH ?\`;\n`,
  );
}

function seedCleanV2KernelRepo(root: string, cascadeEntityTags = true): void {
  const fkCascade = cascadeEntityTags ? " ON DELETE CASCADE" : "";
  const sql0 = `
CREATE TABLE \`workspaces\` (\`id\` text PRIMARY KEY NOT NULL, \`slug\` text NOT NULL, \`name\` text NOT NULL, \`owner_user_id\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`spaces\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`slug\` text NOT NULL, \`name\` text NOT NULL, \`sort_order\` integer DEFAULT 0 NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`object_types\` (\`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`type_id\` text NOT NULL, \`name\` text NOT NULL, \`plural_name\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, PRIMARY KEY(\`workspace_id\`, \`type_id\`));
--> statement-breakpoint
CREATE TABLE \`blobs\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`lifecycle\` text DEFAULT 'live' NOT NULL, \`mime_type\` text NOT NULL, \`byte_size\` integer NOT NULL, \`sha256\` text NOT NULL, \`storage_key\` text NOT NULL, \`filename\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`blob_derivatives\` (\`id\` text PRIMARY KEY NOT NULL, \`blob_id\` text NOT NULL REFERENCES \`blobs\`(\`id\`) ON DELETE cascade, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`kind\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, UNIQUE(\`blob_id\`, \`kind\`));
--> statement-breakpoint
CREATE TABLE \`pending_blob_unlinks\` (\`storage_key\` text PRIMARY KEY NOT NULL, \`quarantine_path\` text NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`failed_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`objects\` (\`id\` text PRIMARY KEY NOT NULL, \`type_id\` text NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`space_id\` text REFERENCES \`spaces\`(\`id\`) ON DELETE cascade, \`title\` text DEFAULT '' NOT NULL, \`cover_blob_id\` text REFERENCES \`blobs\`(\`id\`) ON DELETE set null, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, UNIQUE(\`type_id\`, \`id\`), FOREIGN KEY(\`workspace_id\`, \`type_id\`) REFERENCES \`object_types\`(\`workspace_id\`, \`type_id\`) ON DELETE restrict);
--> statement-breakpoint
CREATE TABLE \`documents\` (\`id\` text PRIMARY KEY NOT NULL REFERENCES \`objects\`(\`id\`) ON DELETE cascade, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`kind\` text NOT NULL, \`title\` text NOT NULL, \`slug\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`outline_nodes\` (\`id\` text PRIMARY KEY NOT NULL REFERENCES \`objects\`(\`id\`) ON DELETE cascade, \`document_id\` text NOT NULL REFERENCES \`documents\`(\`id\`) ON DELETE cascade, \`order_key\` text NOT NULL, \`content_markdown\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`task_sequence_counters\` (\`workspace_id\` text NOT NULL, \`scope_key\` text NOT NULL, \`next_seq\` integer DEFAULT 1 NOT NULL, PRIMARY KEY(\`workspace_id\`, \`scope_key\`));
--> statement-breakpoint
CREATE TABLE \`workflow_states\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`scope_type\` text DEFAULT 'workspace' NOT NULL, \`name\` text NOT NULL, \`category\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`projects\` (\`id\` text PRIMARY KEY NOT NULL REFERENCES \`objects\`(\`id\`) ON DELETE cascade, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`slug\` text NOT NULL, \`key_prefix\` text NOT NULL, \`name\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`tasks\` (\`id\` text PRIMARY KEY NOT NULL REFERENCES \`objects\`(\`id\`) ON DELETE cascade, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`project_id\` text REFERENCES \`projects\`(\`id\`) ON DELETE restrict, \`parent_task_id\` text, \`delegated_binding_id\` text, \`status_id\` text NOT NULL REFERENCES \`workflow_states\`(\`id\`) ON DELETE restrict, \`order_key\` text NOT NULL, \`title\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`entity_tags\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`tag_key\` text NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`)${fkCascade});
--> statement-breakpoint
CREATE TABLE \`entity_links\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`src_type\` text NOT NULL, \`src_id\` text NOT NULL, \`src_space_id\` text NOT NULL, \`dst_type\` text NOT NULL, \`relation_kind\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`src_type\`, \`src_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_comments\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`target_type\` text NOT NULL, \`target_id\` text NOT NULL, \`author_type\` text NOT NULL, \`author_name\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`target_type\`, \`target_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`object_blobs\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text, \`object_type\` text NOT NULL, \`object_id\` text NOT NULL, \`blob_id\` text NOT NULL REFERENCES \`blobs\`(\`id\`) ON DELETE CASCADE, \`role\` text DEFAULT 'attachment' NOT NULL, \`source\` text DEFAULT 'explicit' NOT NULL, \`source_ref_id\` text DEFAULT '' NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`object_type\`, \`object_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_property_index\` (\`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`field_key\` text NOT NULL, \`value_index\` integer DEFAULT 0 NOT NULL, \`updated_at\` text NOT NULL, PRIMARY KEY(\`workspace_id\`, \`entity_type\`, \`entity_id\`, \`field_key\`, \`value_index\`), FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_chunks\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`content_text\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`ade_thread_bindings\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`target_type\` text NOT NULL, \`target_id\` text NOT NULL, \`ade_kind\` text NOT NULL, \`external_thread_id\` text NOT NULL, \`title\` text NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`target_type\`, \`target_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`thread_wake_events\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`target_type\` text NOT NULL, \`target_id\` text NOT NULL, \`target_title\` text NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`target_type\`, \`target_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`search_index\` (\`entity_key\` text PRIMARY KEY NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`worker_jobs\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE CASCADE, \`job_type\` text NOT NULL, \`dedupe_key\` text NOT NULL, \`blob_id\` text REFERENCES \`blobs\`(\`id\`) ON DELETE CASCADE, \`entity_type\` text, \`entity_id\` text, \`status\` text DEFAULT 'pending' NOT NULL, \`next_retry_at\` text NOT NULL, \`payload_json\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`objects\`(\`type_id\`, \`id\`) ON DELETE CASCADE);
`;
  const sql1 = "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(entity_key UNINDEXED, title, body, tokenize='unicode61');\n";
  writeRepoFile(root, "packages/db/drizzle/0000_enterprise_kernel.sql", sql0);
  writeRepoFile(root, "packages/db/drizzle/0001_fts5.sql", sql1);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("M0 structural gates (orphans + FTS5)", () => {
  it("passes the live V2 baseline with 10 cascading polymorphic tables and a 10-column FTS5 index", () => {
    const orphans = auditOrphans(REPO_ROOT);
    expect(orphans.passed).toBe(true);
    expect(orphans.phase).toBe("v2");
    expect(orphans.appliedMigrations).toBe(INLINE_MIGRATION_JOURNAL.entries.length);
    expect(orphans.probedTables).toHaveLength(10);
    const fts = auditFtsSchema(REPO_ROOT);
    expect(fts.passed).toBe(true);
    expect(fts.schema.allColumns).toHaveLength(10);
    expect(fts.schema.unindexedColumns).toHaveLength(7);
  });

  it("check-orphans executes live SQLite cascade probes and fails on broken cascades", () => {
    const liveBroken = createTempRepo();
    cpSync(resolve(REPO_ROOT, "packages/db/drizzle"), join(liveBroken, "packages/db/drizzle"), { recursive: true });
    const initPath = join(liveBroken, "packages/db/drizzle/0000_enterprise_kernel.sql");
    writeFileSync(
      initPath,
      readFileSync(initPath, "utf8")
        .replaceAll("ON DELETE CASCADE", "ON DELETE RESTRICT")
        .replaceAll("ON DELETE cascade", "ON DELETE restrict"),
      "utf8",
    );
    expect(auditOrphans(liveBroken).passed).toBe(false);

    const v2Good = createTempRepo();
    seedCleanV2KernelRepo(v2Good, true);
    expect(auditOrphans(v2Good).passed).toBe(true);

    const v2Bad = createTempRepo();
    seedCleanV2KernelRepo(v2Bad, false);
    const failed = auditOrphans(v2Bad);
    expect(failed.passed).toBe(false);
    expect(failed.violations.some((v) => v.rule === "missing-cascade-fk" && v.target === "entity_tags")).toBe(true);
  });

  it("check-orphans takes over legacy DDL detection: forbidden tables, outline task_* columns, shim columns and required tables", () => {
    const repo = createTempRepo();
    seedCleanV2KernelRepo(repo);
    expect(auditOrphans(repo).passed).toBe(true);

    const sqlPath = join(repo, "packages/db/drizzle/0000_enterprise_kernel.sql");
    const sql = readFileSync(sqlPath, "utf8");
    writeFileSync(
      sqlPath,
      `${sql}\nCREATE TABLE \`document_tags\` (\`id\` text PRIMARY KEY);\nCREATE TABLE \`task_legacy_shim\` (\`id\` text PRIMARY KEY);\nCREATE TABLE \`compat_probe\` (\`id\` text PRIMARY KEY);\nCREATE TABLE \`entity_roots\` (\`id\` text PRIMARY KEY);\nCREATE TABLE \`attachments\` (\`id\` text PRIMARY KEY);\nCREATE TABLE \`entity_attachments\` (\`id\` text PRIMARY KEY);\nALTER TABLE \`outline_nodes\` ADD COLUMN \`task_id\` text;\n`,
      "utf8",
    );
    const rejected = auditOrphans(repo);
    expect(rejected.passed).toBe(false);
    for (const needle of [
      "document_tags", "task_id", "task_legacy_shim", "compat_probe",
      "entity_roots", "attachments", "entity_attachments",
    ]) {
      expect(rejected.violations.some((v) => v.rule === "forbidden-ddl" && v.detail.includes(needle))).toBe(true);
    }

    const missing = createTempRepo();
    seedCleanV2KernelRepo(missing);
    const missingPath = join(missing, "packages/db/drizzle/0000_enterprise_kernel.sql");
    writeFileSync(missingPath, readFileSync(missingPath, "utf8").replace(/\nCREATE TABLE `search_index`[^\n]*\n/, "\n"), "utf8");
    expect(auditOrphans(missing).violations.some((v) => v.rule === "missing-core-table" && v.detail.includes("search_index"))).toBe(true);
  });

  it("check-fts-schema rejects UNINDEXED MATCH filters, bm25 arity mismatch, and invalid snippet columns", () => {
    const repo = createTempRepo();
    seedCleanFtsRepo(repo);
    expect(auditFtsSchema(repo).passed).toBe(true);

    writeRepoFile(
      repo,
      "apps/server/src/bad-fts.ts",
      `// workspace_id:comment_ignored\nexport const q1 = "SELECT * FROM search_fts WHERE search_fts MATCH 'workspace_id:ws_1'";\nexport const q2 = "SELECT bm25(search_fts, 1.0, 2.0) FROM search_fts";\nexport const q3 = "SELECT snippet(search_fts, 1, '<b>', '</b>', '...', 10) FROM search_fts";\n`,
    );
    const res = auditFtsSchema(repo);
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => v.rule === "unindexed-in-match" && v.detail.includes("workspace_id"))).toBe(true);
    expect(res.violations.some((v) => v.rule === "bm25-arity")).toBe(true);
    expect(res.violations.some((v) => v.rule === "snippet-column" && v.detail.includes("UNINDEXED"))).toBe(true);
  });
});
