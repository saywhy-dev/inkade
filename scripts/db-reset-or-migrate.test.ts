import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
} from "../packages/db/src/index.ts";
import { parseDbResetArgs, runDbResetOrMigrate } from "./db-reset-or-migrate.ts";

describe("scripts/db-reset-or-migrate", () => {
  test("parses CLI options via node:util parseArgs and rejects unknown flags/modes", () => {
    expect(parseDbResetArgs([])).toEqual({
      mode: "reset",
      dbPath: process.env.INKADE_DB_PATH ?? "data/inkade.db",
    });
    expect(parseDbResetArgs(["--mode=reset", "--db=/tmp/custom.db"])).toEqual({
      mode: "reset",
      dbPath: "/tmp/custom.db",
    });
    expect(() => parseDbResetArgs(["--mode=migrate-data"])).toThrow();
    expect(() => parseDbResetArgs(["--unknown-flag=1"])).toThrow();
  });

  test("backs up an existing sqlite file, recreates clean single-baseline schema, and enables CJK FTS5", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-script-reset-"));
    const dbFile = join(dir, "inkade.db");

    const legacy = new Database(dbFile, { create: true });
    legacy.exec("CREATE TABLE legacy_marker (id TEXT PRIMARY KEY); INSERT INTO legacy_marker VALUES ('old');");
    legacy.close();

    try {
      const report = await runDbResetOrMigrate({ mode: "reset", dbPath: dbFile });
      expect(report.mode).toBe("reset");
      expect(report.backupPath).not.toBeNull();
      expect(existsSync(report.backupPath!)).toBe(true);
      expect(report.migratedTables.documents).toBeGreaterThanOrEqual(2);

      const { sqlite, db } = createSqliteDatabase(dbFile);
      const repos = createSqliteRepositories(sqlite, db);
      const doc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "分布式知识库检索",
        contentMarkdown: "验证中文分词器",
        tags: [],
        pinned: false,
      });
      const hits = await repos.searchConfig.searchFts(DEFAULT_WORKSPACE_ID, "知识库");
      expect(hits.some((h) => h.documentId === doc.id)).toBe(true);
      sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
