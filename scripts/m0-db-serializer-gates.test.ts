import { afterEach, describe, expect, it } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { auditFtsSchema } from "./check-fts-schema.ts";
import { auditOrphans } from "./check-orphans.ts";
import { auditPersistedShape } from "./check-persisted-shape.ts";
import { auditSerializers } from "./check-serializers.ts";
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

function writeInlineMigrationsFile(root: string, entries: ReadonlyArray<{ readonly tag: string; readonly sql: string }>): void {
  const journalEntries = entries.map((e, idx) => ({ idx, version: "6", when: 1700000000000 + idx, tag: e.tag, breakpoints: true }));
  const sqlByTagEntries = entries.map((e) => `  ${JSON.stringify(e.tag)}: ${JSON.stringify(e.sql)}`).join(",\n");
  writeRepoFile(
    root,
    "packages/db/src/migrations-inline.ts",
    `export const INLINE_MIGRATION_JOURNAL = ${JSON.stringify({ version: "7", dialect: "sqlite", entries: journalEntries })} as const;\nconst SQL_BY_TAG: Readonly<Record<string, string>> = {\n${sqlByTagEntries}\n} as const;\n`,
  );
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
    "packages/db/src/search.ts",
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
CREATE TABLE \`attachments\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`mime_type\` text NOT NULL, \`byte_size\` integer NOT NULL, \`sha256\` text NOT NULL, \`storage_key\` text NOT NULL, \`filename\` text NOT NULL, \`created_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`documents\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`kind\` text NOT NULL, \`title\` text NOT NULL, \`slug\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL);
--> statement-breakpoint
CREATE TABLE \`outline_nodes\` (\`id\` text PRIMARY KEY NOT NULL, \`document_id\` text NOT NULL REFERENCES \`documents\`(\`id\`) ON DELETE cascade);
--> statement-breakpoint
CREATE TABLE \`entity_roots\` (\`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`workspace_id\` text NOT NULL REFERENCES \`workspaces\`(\`id\`) ON DELETE cascade, \`space_id\` text, PRIMARY KEY(\`entity_type\`, \`entity_id\`));
--> statement-breakpoint
CREATE TABLE \`task_sequence_counters\` (\`workspace_id\` text NOT NULL, \`scope_key\` text NOT NULL, \`next_seq\` integer DEFAULT 1 NOT NULL, PRIMARY KEY(\`workspace_id\`, \`scope_key\`));
--> statement-breakpoint
CREATE TABLE \`entity_tags\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`tag_key\` text NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`)${fkCascade});
--> statement-breakpoint
CREATE TABLE \`entity_links\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`src_type\` text NOT NULL, \`src_id\` text NOT NULL, \`src_space_id\` text NOT NULL, \`dst_type\` text NOT NULL, \`relation_kind\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`src_type\`, \`src_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_comments\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`target_type\` text NOT NULL, \`target_id\` text NOT NULL, \`author_type\` text NOT NULL, \`author_name\` text NOT NULL, \`created_at\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`target_type\`, \`target_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_attachments\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`attachment_id\` text NOT NULL REFERENCES \`attachments\`(\`id\`) ON DELETE cascade, \`created_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_property_index\` (\`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`field_key\` text NOT NULL, \`value_index\` integer DEFAULT 0 NOT NULL, \`updated_at\` text NOT NULL, PRIMARY KEY(\`workspace_id\`, \`entity_type\`, \`entity_id\`, \`field_key\`, \`value_index\`), FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`entity_chunks\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`scope_root_type\` text NOT NULL, \`scope_root_id\` text NOT NULL, \`space_id\` text NOT NULL, \`content_text\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`scope_root_type\`, \`scope_root_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`ade_thread_bindings\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`space_id\` text NOT NULL, \`target_type\` text NOT NULL, \`target_id\` text NOT NULL, \`ade_kind\` text NOT NULL, \`external_thread_id\` text NOT NULL, \`title\` text NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`target_type\`, \`target_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`thread_wake_events\` (\`id\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`target_type\` text NOT NULL, \`target_id\` text NOT NULL, \`target_title\` text NOT NULL, \`created_at\` text NOT NULL, FOREIGN KEY (\`target_type\`, \`target_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE \`search_index\` (\`entity_key\` text PRIMARY KEY NOT NULL, \`workspace_id\` text NOT NULL, \`entity_type\` text NOT NULL, \`entity_id\` text NOT NULL, \`updated_at\` text NOT NULL, FOREIGN KEY (\`entity_type\`, \`entity_id\`) REFERENCES \`entity_roots\`(\`entity_type\`, \`entity_id\`) ON DELETE CASCADE);
`;
  const sql1 = "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(entity_key UNINDEXED, title, body, tokenize='unicode61');\n";
  writeRepoFile(root, "scripts/kernel-gate-config.json", JSON.stringify({ phase: "v2", legacySerializerAllowlist: [], legacyMemoryPaginationAllowlist: [] }));
  writeRepoFile(root, "packages/db/drizzle/0000_enterprise_kernel.sql", sql0);
  writeRepoFile(root, "packages/db/drizzle/0001_fts5.sql", sql1);
  writeInlineMigrationsFile(root, [{ tag: "0000_enterprise_kernel", sql: sql0 }, { tag: "0001_fts5", sql: sql1 }]);
  writeRepoFile(root, "packages/sync-engine/src/idb/replica-helpers.ts", `export class ReplicaDexieDb { constructor() { this.version(2).stores({ entities: "key, [entityType+scopeRootId]" }); } }\n`);
  writeRepoFile(root, "packages/sync-engine/src/sqlite/schema.ts", `export const SCHEMA = "local_outbox_mutations local_replica_entities local_replica_fts";\n`);
  writeRepoFile(root, "apps/mobile/src/storage/sync-sqlite-store.ts", `export const ok = true;\n`);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("M0 DB & serializer permanent static gates", () => {
  it("passes all 4 gates against the live repository baseline", () => {
    expect(auditSerializers(REPO_ROOT).passed).toBe(true);
    expect(auditPersistedShape(REPO_ROOT).passed).toBe(true);
    const orphans = auditOrphans(REPO_ROOT);
    expect(orphans.passed).toBe(true);
    expect(orphans.appliedMigrations).toBe(2);
    const fts = auditFtsSchema(REPO_ROOT);
    expect(fts.passed).toBe(true);
    expect(fts.schema.allColumns).toHaveLength(10);
    expect(fts.schema.unindexedColumns).toHaveLength(7);
  });

  it("check-serializers catches missing handlers, missing roundtrip tests, legacy tokens, and v2 allowlists", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "scripts/kernel-gate-config.json", JSON.stringify({ phase: "pre-v2", legacySerializerAllowlist: [], legacyMemoryPaginationAllowlist: [] }));
    writeRepoFile(repo, "packages/editor/src/article/extensions/good.ts", `export const Good = { markdownTokenName: "inkadeGood", parseMarkdown() {}, renderMarkdown() {} };\n`);
    writeRepoFile(repo, "packages/editor/src/article/good.test.ts", `import { MarkdownManager } from "@tiptap/markdown"; const name = "inkadeGood"; void MarkdownManager; void name;\n`);
    writeRepoFile(repo, "packages/core/src/clean-markdown.ts", `// 📅 comment only\nexport const clean = true;\n`);
    expect(auditSerializers(repo).passed).toBe(true);

    writeRepoFile(repo, "packages/editor/src/article/extensions/bad-handler.ts", `export const Bad = { markdownTokenName: "inkadeBad", parseMarkdown() {} };\n`);
    writeRepoFile(repo, "packages/core/src/bad-markdown.ts", `export const marker = "📅2026-01-01";\nexport const eng = "sourceEngine";\n`);
    writeRepoFile(repo, "apps/server/src/lib/bad-markdown.ts", `export const vis = "tasks_inbox";\n`);
    const failed = auditSerializers(repo);
    expect(failed.passed).toBe(false);
    expect(failed.violations.some((v) => v.rule === "missing-roundtrip-handler" && v.file.includes("bad-handler.ts"))).toBe(true);
    expect(failed.violations.some((v) => v.rule === "missing-roundtrip-test" && v.file.includes("bad-handler.ts"))).toBe(true);
    expect(failed.violations.some((v) => v.rule === "legacy-serializer-token" && v.detail.includes("📅"))).toBe(true);
    expect(failed.violations.some((v) => v.rule === "legacy-serializer-token" && v.detail.includes("tasks_inbox"))).toBe(true);

    writeRepoFile(repo, "scripts/kernel-gate-config.json", JSON.stringify({ phase: "v2", legacySerializerAllowlist: ["apps/server/src/lib/outline-markdown.ts"], legacyMemoryPaginationAllowlist: [] }));
    expect(auditSerializers(repo).violations.some((v) => v.rule === "config")).toBe(true);
  });
});

describe("M0 persisted-shape, orphans, and FTS5 permanent static gates", () => {
  it("check-persisted-shape rejects task_legacy_shim, SQL/inline drift, and invalid v2 transitions", () => {
    const liveCopy = createTempRepo();
    writeRepoFile(liveCopy, "scripts/kernel-gate-config.json", JSON.stringify({ phase: "v2", legacySerializerAllowlist: [], legacyMemoryPaginationAllowlist: [] }));
    cpSync(resolve(REPO_ROOT, "packages/db/drizzle"), join(liveCopy, "packages/db/drizzle"), { recursive: true });
    cpSync(resolve(REPO_ROOT, "packages/db/src/migrations-inline.ts"), join(liveCopy, "packages/db/src/migrations-inline.ts"));
    cpSync(resolve(REPO_ROOT, "packages/sync-engine/src/idb/replica-helpers.ts"), join(liveCopy, "packages/sync-engine/src/idb/replica-helpers.ts"));
    cpSync(resolve(REPO_ROOT, "packages/sync-engine/src/sqlite/schema.ts"), join(liveCopy, "packages/sync-engine/src/sqlite/schema.ts"));
    cpSync(resolve(REPO_ROOT, "apps/mobile/src/storage"), join(liveCopy, "apps/mobile/src/storage"), { recursive: true });
    expect(auditPersistedShape(liveCopy).passed).toBe(true);

    const initPath = join(liveCopy, "packages/db/drizzle/0000_enterprise_kernel.sql");
    writeFileSync(initPath, `${readFileSync(initPath, "utf8")}\nCREATE TABLE \`task_legacy_shim\` (\`id\` text PRIMARY KEY NOT NULL);\n`, "utf8");
    const injected = auditPersistedShape(liveCopy);
    expect(injected.passed).toBe(false);
    expect(injected.violations.some((v) => v.rule === "forbidden-ddl" && v.detail.includes("task_legacy_shim"))).toBe(true);
    expect(injected.violations.some((v) => v.rule === "migration-parity")).toBe(true);

    const v2Repo = createTempRepo();
    seedCleanV2KernelRepo(v2Repo);
    expect(auditPersistedShape(v2Repo).passed).toBe(true);
    writeRepoFile(v2Repo, "packages/sync-engine/src/idb/replica-helpers.ts", `export class ReplicaDexieDb { constructor() { this.version(1).stores({ entities: "key, [entityType+documentId]" }); } }\n`);
    const badDexie = auditPersistedShape(v2Repo);
    expect(badDexie.passed).toBe(false);
    expect(badDexie.violations.some((v) => v.rule === "dexie-schema" && v.detail.includes("[entityType+documentId]"))).toBe(true);
    expect(badDexie.violations.some((v) => v.rule === "dexie-schema" && v.detail.includes("version(2)"))).toBe(true);
  });

  it("check-orphans executes live SQLite cascade probes in both live v2 and synthetic repos and fails on broken cascades", () => {
    const liveBroken = createTempRepo();
    writeRepoFile(liveBroken, "scripts/kernel-gate-config.json", JSON.stringify({ phase: "v2", legacySerializerAllowlist: [], legacyMemoryPaginationAllowlist: [] }));
    cpSync(resolve(REPO_ROOT, "packages/db/drizzle"), join(liveBroken, "packages/db/drizzle"), { recursive: true });
    const initPath = join(liveBroken, "packages/db/drizzle/0000_enterprise_kernel.sql");
    writeFileSync(
      initPath,
      readFileSync(initPath, "utf8").replaceAll(
        "ON DELETE CASCADE",
        "ON DELETE RESTRICT",
      ).replaceAll(
        "ON DELETE cascade",
        "ON DELETE restrict",
      ),
      "utf8",
    );
    expect(auditOrphans(liveBroken).passed).toBe(false);

    const v2Good = createTempRepo();
    seedCleanV2KernelRepo(v2Good, true);
    expect(auditOrphans(v2Good).passed).toBe(true);

    const v2Bad = createTempRepo();
    seedCleanV2KernelRepo(v2Bad, false);
    const v2Failed = auditOrphans(v2Bad);
    expect(v2Failed.passed).toBe(false);
    expect(v2Failed.violations.some((v) => v.rule === "missing-cascade-fk" && v.target === "entity_tags")).toBe(true);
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
