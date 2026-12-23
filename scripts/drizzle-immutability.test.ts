import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  auditDrizzleImmutability,
  FROZEN_DRIZZLE_BASELINE_HASHES,
  FROZEN_JOURNAL_ENTRIES,
  verifyDrizzleIncrementalUpgrade,
} from "./check-drizzle-immutability.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function createTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-drizzle-immut-"));
  tempDirs.push(dir);
  const git = (args: string[]) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    }
  };
  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Drizzle Test"]);

  mkdirSync(join(dir, "packages/db/drizzle/meta"), { recursive: true });
  mkdirSync(join(dir, "packages/db/src"), { recursive: true });
  cpSync(
    join(REPO_ROOT, "packages/db/drizzle/0000_enterprise_kernel.sql"),
    join(dir, "packages/db/drizzle/0000_enterprise_kernel.sql"),
  );
  cpSync(
    join(REPO_ROOT, "packages/db/drizzle/0001_fts5.sql"),
    join(dir, "packages/db/drizzle/0001_fts5.sql"),
  );
  cpSync(
    join(REPO_ROOT, "packages/db/drizzle/0002_index_jobs.sql"),
    join(dir, "packages/db/drizzle/0002_index_jobs.sql"),
  );
  cpSync(
    join(REPO_ROOT, "packages/db/drizzle/meta/0000_snapshot.json"),
    join(dir, "packages/db/drizzle/meta/0000_snapshot.json"),
  );
  const frozenJournal = {
    version: "7",
    dialect: "sqlite",
    entries: [...FROZEN_JOURNAL_ENTRIES],
  };
  writeFileSync(
    join(dir, "packages/db/drizzle/meta/_journal.json"),
    `${JSON.stringify(frozenJournal, null, 2)}\n`,
    "utf8",
  );
  const inlineSource = readFileSync(
    join(REPO_ROOT, "packages/db/src/migrations-inline.ts"),
    "utf8",
  );
  const frozenJournalBlock = JSON.stringify(frozenJournal, null, 2)
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : `  ${line}`))
    .join("\n");
  const frozenInline = inlineSource
    .replace(
      /export const INLINE_MIGRATION_JOURNAL: InlineMigrationJournal = \{[\s\S]*?\} as const;/,
      `export const INLINE_MIGRATION_JOURNAL: InlineMigrationJournal = ${frozenJournalBlock} as const;`,
    )
    .replace(/\n  "0003_worker_jobs_and_fts_leases": [^\n]+,/, "")
    .replace(/\n  "0004_query_indexes": [^\n]+,/, "");
  writeFileSync(join(dir, "packages/db/src/migrations-inline.ts"), frozenInline, "utf8");

  git(["add", "."]);
  git(["commit", "-m", "baseline"]);
  return dir;
}

function writeAndCommit(dir: string, relPath: string, content: string, message: string): void {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  const git = (args: string[]) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    }
  };
  git(["add", relPath]);
  git(["commit", "-m", message]);
}

function appendIdx3Migration(dir: string, sqlContent: string): void {
  const journalPath = join(dir, "packages/db/drizzle/meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    version: string;
    dialect: string;
    entries: Array<{
      idx: number;
      version: string;
      when: number;
      tag: string;
      breakpoints: boolean;
    }>;
  };
  const nextEntry = {
    idx: 3,
    version: "6",
    when: 1797836400000,
    tag: "0003_add_idx_probe",
    breakpoints: true,
  };
  journal.entries.push(nextEntry);
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");
  writeFileSync(join(dir, "packages/db/drizzle/0003_add_idx_probe.sql"), sqlContent, "utf8");
  const snapshot = readFileSync(join(dir, "packages/db/drizzle/meta/0000_snapshot.json"), "utf8");
  writeFileSync(join(dir, "packages/db/drizzle/meta/0003_snapshot.json"), snapshot, "utf8");

  const inlinePath = join(dir, "packages/db/src/migrations-inline.ts");
  const inlineSource = readFileSync(inlinePath, "utf8");
  const updatedJournalBlock = JSON.stringify(journal, null, 2)
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : `  ${line}`))
    .join("\n");
  const replacedJournal = inlineSource.replace(
    /export const INLINE_MIGRATION_JOURNAL: InlineMigrationJournal = \{[\s\S]*?\} as const;/,
    `export const INLINE_MIGRATION_JOURNAL: InlineMigrationJournal = ${updatedJournalBlock} as const;`,
  );
  const replacedSql = replacedJournal.replace(
    /const SQL_BY_TAG: Readonly<Record<string, string>> = \{/,
    `const SQL_BY_TAG: Readonly<Record<string, string>> = {\n  "0003_add_idx_probe": ${JSON.stringify(sqlContent)},`,
  );
  writeFileSync(inlinePath, replacedSql, "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Drizzle baseline immutability gate & incremental upgrade probe", () => {
  test("frozen baseline constants match live repository cleanly", () => {
    expect(Object.keys(FROZEN_DRIZZLE_BASELINE_HASHES).sort()).toEqual([
      "packages/db/drizzle/0000_enterprise_kernel.sql",
      "packages/db/drizzle/0001_fts5.sql",
      "packages/db/drizzle/0002_index_jobs.sql",
      "packages/db/drizzle/meta/0000_snapshot.json",
    ]);
    expect(FROZEN_JOURNAL_ENTRIES).toHaveLength(3);
    const result = auditDrizzleImmutability(REPO_ROOT, { verifyUpgrade: true });
    expect(result.errors).toEqual([]);
    expect(result.upgradeVerified).toBe(true);
    expect(result.latestJournalIdx).toBe(4);
  });

  test("rejects in-place edit of frozen 0000_enterprise_kernel.sql", () => {
    const dir = createTempGitRepo();
    const sqlPath = join(dir, "packages/db/drizzle/0000_enterprise_kernel.sql");
    writeFileSync(sqlPath, `${readFileSync(sqlPath, "utf8")}\n-- illegal edit\n`, "utf8");
    const result = auditDrizzleImmutability(dir);
    expect(result.errors.some((e) => e.includes("0000_enterprise_kernel.sql"))).toBe(true);
  });

  test("rejects tampering with frozen _journal.json idx 0, idx 1, or idx 2", () => {
    const dir = createTempGitRepo();
    const journalPath = join(dir, "packages/db/drizzle/meta/_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ tag: string; when: number }>;
    };
    journal.entries[0]!.when += 1;
    writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf8");
    const result = auditDrizzleImmutability(dir);
    expect(result.errors.some((e) => e.includes("idx 0") || e.includes("_journal.json"))).toBe(true);
  });

  test("rejects modifying or deleting a committed idx >= 3 migration relative to base-ref", () => {
    const dir = createTempGitRepo();
    const sqlV1 = "CREATE INDEX `idx_documents_probe_b9e` ON `documents` (`slug`);\n";
    appendIdx3Migration(dir, sqlV1);
    const git = (args: string[]) => {
      const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    };
    git(["add", "."]);
    git(["commit", "-m", "add-idx-3"]);

    // Modify committed idx 3 SQL in place
    writeAndCommit(
      dir,
      "packages/db/drizzle/0003_add_idx_probe.sql",
      `${sqlV1}-- mutated\n`,
      "mutate-idx-3",
    );
    const modified = auditDrizzleImmutability(dir, { baseRef: "HEAD~1" });
    expect(modified.errors.some((e) => e.includes("0003_add_idx_probe.sql"))).toBe(true);

    // Delete committed idx 3 SQL
    rmSync(join(dir, "packages/db/drizzle/0003_add_idx_probe.sql"));
    const deleted = auditDrizzleImmutability(dir, { baseRef: "HEAD~1" });
    expect(deleted.errors.some((e) => e.includes("0003_add_idx_probe.sql"))).toBe(true);
  });

  test("accepts a valid appended idx 3 incremental migration and preserves seeded baseline rows", () => {
    const dir = createTempGitRepo();
    appendIdx3Migration(
      dir,
      "CREATE INDEX `idx_documents_probe_b9e` ON `documents` (`slug`);\n",
    );
    const result = auditDrizzleImmutability(dir, { baseRef: "HEAD", verifyUpgrade: true });
    expect(result.errors).toEqual([]);
    expect(result.upgradeVerified).toBe(true);
    expect(result.latestJournalIdx).toBe(3);

    const directProbe = verifyDrizzleIncrementalUpgrade(dir);
    expect(directProbe.errors).toEqual([]);
    expect(directProbe.foreignKeyViolations).toBe(0);
    expect(directProbe.integrityCheck).toBe("ok");
    expect(directProbe.preservedRows.documents).toBeGreaterThanOrEqual(1);
    expect(directProbe.preservedRows.outline_nodes).toBeGreaterThanOrEqual(1);
    expect(directProbe.preservedRows.object_blobs).toBeGreaterThanOrEqual(1);
  });

  test("rejects tampered SQL_BY_TAG, missing idx 3 SQL_BY_TAG, and orphan inline tags", () => {
    // (a) Tampered baseline SQL_BY_TAG entry
    const tamperedDir = createTempGitRepo();
    const inlinePath = join(tamperedDir, "packages/db/src/migrations-inline.ts");
    const origInline = readFileSync(inlinePath, "utf8");
    writeFileSync(
      inlinePath,
      origInline.replace("CREATE TABLE `ai_settings`", "CREATE TABLE `ai_settings_tampered`"),
      "utf8",
    );
    const tamperedRes = auditDrizzleImmutability(tamperedDir);
    expect(tamperedRes.errors.some((e) => e.includes("SQL_BY_TAG") && e.includes("0000_enterprise_kernel"))).toBe(true);

    // (b) Appended idx 3 journal entry present in INLINE_MIGRATION_JOURNAL but missing from SQL_BY_TAG
    const missingSqlDir = createTempGitRepo();
    appendIdx3Migration(
      missingSqlDir,
      "CREATE INDEX `idx_documents_probe_b9e` ON `documents` (`slug`);\n",
    );
    const missingInlinePath = join(missingSqlDir, "packages/db/src/migrations-inline.ts");
    const missingInline = readFileSync(missingInlinePath, "utf8").replace(
      /\n\s*"0003_add_idx_probe": [^\n]+,/,
      "",
    );
    writeFileSync(missingInlinePath, missingInline, "utf8");
    const missingRes = auditDrizzleImmutability(missingSqlDir);
    expect(missingRes.errors.some((e) => e.includes("SQL_BY_TAG") && e.includes("0003_add_idx_probe"))).toBe(true);

    // (c) Orphan extra entry in SQL_BY_TAG not in journal
    const orphanDir = createTempGitRepo();
    const orphanInlinePath = join(orphanDir, "packages/db/src/migrations-inline.ts");
    writeFileSync(
      orphanInlinePath,
      readFileSync(orphanInlinePath, "utf8").replace(
        /const SQL_BY_TAG: Readonly<Record<string, string>> = \{/,
        'const SQL_BY_TAG: Readonly<Record<string, string>> = {\n  "9999_orphan": "SELECT 1;",',
      ),
      "utf8",
    );
    const orphanRes = auditDrizzleImmutability(orphanDir);
    expect(orphanRes.errors.some((e) => e.includes("SQL_BY_TAG") && e.includes("9999_orphan"))).toBe(true);
  });

  test("CLI fails closed on empty, dangling, or unresolvable --base-ref even without --ci-auto", () => {
    const scriptPath = join(REPO_ROOT, "scripts/check-drizzle-immutability.ts");
    const badInvocations: readonly (readonly string[])[] = [
      ["--base-ref", ""],
      ["--base-ref="],
      ["--base-ref"],
      ["--base-ref", "refs/heads/does-not-exist-b9e"],
    ];
    for (const args of badInvocations) {
      const res = spawnSync(process.execPath, ["run", scriptPath, ...args], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(res.status, `args=${JSON.stringify(args)}`).not.toBe(0);
    }
  });
});
