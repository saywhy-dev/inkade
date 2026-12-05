import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  resolveSqliteMigrationsFolder,
  seedDefaultWorkspace,
} from "../../index.ts";

const LEGACY_TAGS = ["0000_init", "0001_fts5"] as const;

/**
 * Builds a migrations folder that stops at `0001_fts5` so the upgrade path from an
 * existing database is exercised instead of only fresh installs.
 */
function createLegacyMigrationsFolder(root: string): string {
  const source = resolveSqliteMigrationsFolder();
  const target = join(root, "drizzle-legacy");
  mkdirSync(join(target, "meta"), { recursive: true });
  for (const tag of LEGACY_TAGS) {
    writeFileSync(join(target, `${tag}.sql`), readFileSync(join(source, `${tag}.sql`)));
  }
  const journal = JSON.parse(readFileSync(join(source, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  writeFileSync(
    join(target, "meta/_journal.json"),
    JSON.stringify({
      ...journal,
      entries: journal.entries.filter((e) => (LEGACY_TAGS as readonly string[]).includes(e.tag)),
    }),
  );
  return target;
}

function tableColumns(sqlite: Database, table: string): string[] {
  return sqlite
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .map((r) => r.name);
}

function indexSql(sqlite: Database, name: string): string | null {
  const row = sqlite
    .query<{ sql: string | null }, [string]>("SELECT sql FROM sqlite_master WHERE name = ?")
    .get(name);
  return row?.sql ?? null;
}

function queryPlan(sqlite: Database, sql: string, params: string[] = []): string[] {
  return sqlite
    .query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((r) => r.detail);
}

describe("0002 audit hardening migration", () => {
  test("upgrades a 0001 database in place, keeping rows and adding columns plus indexes", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-0002-upgrade-"));
    const dbFile = join(dir, "inkade.db");
    try {
      const legacy = createSqliteDatabase(dbFile, {
        migrationsFolder: createLegacyMigrationsFolder(dir),
      });
      expect(tableColumns(legacy.sqlite, "agent_briefing_jobs")).not.toContain("created_by_token_id");
      legacy.sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('ws_legacy', 'legacy', 'Legacy', 'usr_owner', 't0', 't0');
        INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at)
          VALUES ('spc_legacy', 'ws_legacy', 'legacy', 'Legacy', 't0', 't0');
        INSERT INTO api_tokens
          (id, workspace_id, name, token_hash, token_prefix, scope_json, created_at, updated_at)
          VALUES ('tok_legacy', 'ws_legacy', 'legacy token', 'hash', 'tok_leg', '{}', 't0', 't0');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, created_at, updated_at)
          VALUES ('doc_legacy', 'ws_legacy', 'spc_legacy', 'article', 'Legacy doc', 'legacy-doc', 't0', 't0');
        INSERT INTO agent_briefing_jobs
          (id, workspace_id, name, cron_expr, prompt_template, created_at, updated_at)
          VALUES ('brj_legacy', 'ws_legacy', 'Legacy job', '0 8 * * *', 'prompt', 't0', 't0');
        INSERT INTO thread_wake_events
          (id, workspace_id, document_id, sender_kind, sender_name, reason, summary,
           formatted_prompt_text, source_payload_json, created_at)
          VALUES ('wke_legacy', 'ws_legacy', 'doc_legacy', 'owner', 'Owner', 'steering',
                  'Legacy wake', 'prompt', '{"kind":"inkade.wake.v1"}', 't0');
      `);
      legacy.sqlite.close();

      const upgraded = createSqliteDatabase(dbFile);
      try {
        const jobColumns = tableColumns(upgraded.sqlite, "agent_briefing_jobs");
        expect(jobColumns).toContain("created_by_token_id");
        expect(jobColumns).toContain("creator_scope_json");
        expect(tableColumns(upgraded.sqlite, "thread_wake_events")).toContain("target_token_id");

        expect(indexSql(upgraded.sqlite, "idx_thread_wake_events_ws_token_status")).toContain(
          "target_token_id",
        );
        expect(indexSql(upgraded.sqlite, "idx_documents_ws_trashed_pinned_updated")).toContain(
          "trashed_at",
        );

        const applied = upgraded.sqlite
          .query<{ hash: string; created_at: number }, []>(
            "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
          )
          .all();
        expect(applied).toHaveLength(4);

        expect(
          upgraded.sqlite
            .query<{ name: string; created_by_token_id: string | null }, []>(
              "SELECT name, created_by_token_id FROM agent_briefing_jobs",
            )
            .get(),
        ).toEqual({ name: "Legacy job", created_by_token_id: null });
        expect(
          upgraded.sqlite
            .query<{ summary: string; target_token_id: string | null }, []>(
              "SELECT summary, target_token_id FROM thread_wake_events",
            )
            .get(),
        ).toEqual({ summary: "Legacy wake", target_token_id: null });

        // ON DELETE SET NULL must survive the ALTER TABLE round-trip, not just the snapshot.
        upgraded.sqlite.exec("UPDATE agent_briefing_jobs SET created_by_token_id = 'tok_legacy'");
        upgraded.sqlite.exec("DELETE FROM api_tokens WHERE id = 'tok_legacy'");
        expect(
          upgraded.sqlite
            .query<{ created_by_token_id: string | null }, []>(
              "SELECT created_by_token_id FROM agent_briefing_jobs",
            )
            .get()?.created_by_token_id,
        ).toBeNull();
      } finally {
        upgraded.sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("document list index contract", () => {
  test("default list is index-ordered with no temp b-tree and stays fast on 2,000 documents", () => {
    const { sqlite } = createSqliteDatabase(":memory:");
    try {
      sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('ws_perf', 'perf', 'Perf', 'usr_owner', 't0', 't0');
        INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at)
          VALUES ('spc_perf', 'ws_perf', 'perf', 'Perf', 't0', 't0');
      `);
      const insert = sqlite.prepare(
        `INSERT INTO documents
           (id, workspace_id, space_id, kind, title, slug, pinned, created_at, updated_at)
         VALUES (?, 'ws_perf', 'spc_perf', 'article', ?, ?, ?, ?, ?)`,
      );
      sqlite.transaction(() => {
        for (let i = 0; i < 2000; i += 1) {
          const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
          insert.run(`doc_perf${i}`, `Doc ${i}`, `doc-${i}`, i % 7 === 0 ? 1 : 0, stamp, stamp);
        }
      })();

      const defaultListSql = `SELECT id FROM documents
        WHERE workspace_id = ? AND trashed_at IS NULL AND visibility = 'user'
        ORDER BY pinned DESC, updated_at DESC, id ASC LIMIT 100`;
      const plan = queryPlan(sqlite, defaultListSql, ["ws_perf"]);
      console.log("[0002] EXPLAIN QUERY PLAN =>", plan.join(" | "));
      expect(plan.some((d) => d.includes("idx_documents_ws_trashed_pinned_updated"))).toBe(true);
      expect(plan.some((d) => d.includes("USE TEMP B-TREE"))).toBe(false);
      expect(sqlite.query(defaultListSql).all("ws_perf")).toHaveLength(100);

      const samples: number[] = [];
      for (let i = 0; i < 200; i += 1) {
        const started = performance.now();
        sqlite.query(defaultListSql).all("ws_perf");
        samples.push(performance.now() - started);
      }
      samples.sort((a, b) => a - b);
      const p50 = samples[Math.floor(samples.length * 0.5)] ?? 0;
      const p95 = samples[Math.floor(samples.length * 0.95)] ?? 0;
      console.log(
        `[0002] 2,000 documents default list: p50=${p50.toFixed(3)}ms p95=${p95.toFixed(3)}ms`,
      );
      expect(p95).toBeLessThan(50);
    } finally {
      sqlite.close();
    }
  });
});

describe("SQL pushdown document filters", () => {
  test("trashedOnly returns only trashed documents and counts them in SQL", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos);
      const baseline = await repos.document.countDocumentSummaries(workspace.id);

      const stale = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Oldest trashed note",
        contentMarkdown: "delete me",
      });
      await repos.document.trashDocument(workspace.id, stale.id);

      for (let i = 0; i < 260; i += 1) {
        await repos.document.createDocument(workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Active note ${i}`,
          contentMarkdown: `active ${i}`,
        });
      }

      const listed = await repos.document.listDocumentSummaries(workspace.id, {
        trashedOnly: true,
        limit: 50,
      });
      expect(listed.map((d) => d.id)).toEqual([stale.id]);
      expect(
        await repos.document.countDocumentSummaries(workspace.id, { trashedOnly: true }),
      ).toBe(1);

      // The old "includeTrashed + limit" shape loses the stale trashed row under 260 active docs.
      const withTrashed = await repos.document.listDocumentSummaries(workspace.id, {
        includeTrashed: true,
        limit: 50,
      });
      expect(withTrashed.some((d) => d.id === stale.id)).toBe(false);

      expect(await repos.document.countDocumentSummaries(workspace.id)).toBe(baseline + 260);
    } finally {
      sqlite.close();
    }
  });

  test("query, tags and unreadOnly filter in SQL and stay compatible with tag", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos);

      const percent = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Quarterly 100% report",
        contentMarkdown: "plain body",
        tags: ["finance"],
      });
      const spelledOut = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Quarterly 100 percent report",
        contentMarkdown: "plain body",
      });
      const other = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Engineering notes",
        contentMarkdown: "plain body",
        tags: ["eng"],
      });

      // A literal `%` is escaped, so it cannot act as a wildcard and pull in "100 percent".
      const likeMatch = await repos.document.listDocumentSummaries(workspace.id, {
        query: "100% r",
      });
      expect(likeMatch.map((d) => d.id)).toEqual([percent.id]);
      expect(likeMatch.map((d) => d.id)).not.toContain(spelledOut.id);

      const byTags = await repos.document.listDocumentSummaries(workspace.id, { tags: ["eng"] });
      expect(byTags.map((d) => d.id)).toEqual([other.id]);
      const byTag = await repos.document.listDocumentSummaries(workspace.id, { tag: "eng" });
      expect(byTag.map((d) => d.id)).toEqual([other.id]);

      expect(await repos.document.countDocumentSummaries(workspace.id, { unreadOnly: true })).toBe(0);
      await repos.document.updateDocument(workspace.id, other.id, {
        triage: { markedUnread: true },
      });
      const unread = await repos.document.listDocumentSummaries(workspace.id, { unreadOnly: true });
      expect(unread.map((d) => d.id)).toEqual([other.id]);
      expect(await repos.document.countDocumentSummaries(workspace.id, { unreadOnly: true })).toBe(1);
    } finally {
      sqlite.close();
    }
  });
});

describe("SQL pushdown audit window", () => {
  test("listLaterExternalAuditLogs finds every external edit past the 500 row window", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos);
      const doc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Audited note",
        contentMarkdown: "v1",
      });

      const insert = sqlite.prepare(
        `INSERT INTO audit_logs
           (id, workspace_id, principal_kind, transport, action, resource, document_id, decision,
            batch_id, reversed_by_audit_id, created_at)
         VALUES (?, ?, 'token', 'rest', 'document.update', ?, ?, 'allowed', ?, ?, ?)`,
      );
      const base = Date.UTC(2026, 0, 1);
      const externalIds: string[] = [];
      sqlite.transaction(() => {
        for (let i = 0; i < 520; i += 1) {
          const isExternal = i % 2 === 0 && i > 0;
          const id = `aud_${String(i).padStart(3, "0")}`;
          if (isExternal) externalIds.push(id);
          insert.run(
            id,
            workspace.id,
            `document:${doc.id}`,
            doc.id,
            isExternal ? null : "bat_own",
            null,
            new Date(base + i).toISOString(),
          );
        }
      })();

      const first = await repos.audit.getAuditLogById(workspace.id, "aud_000");
      expect(first).not.toBeNull();

      const later = await repos.audit.listLaterExternalAuditLogs(
        workspace.id,
        doc.id,
        first?.createdAt ?? "",
        "bat_own",
      );
      expect(later.map((l) => String(l.id))).toEqual(externalIds);
      // 259 external edits sit below the newest 260 rows, i.e. outside a 500 row window.
      expect(later.length).toBe(externalIds.length);
      expect(later.length).toBeGreaterThan(250);

      const capped = await repos.audit.listLaterExternalAuditLogs(
        workspace.id,
        doc.id,
        first?.createdAt ?? "",
        "bat_own",
        10,
      );
      expect(capped).toHaveLength(10);

      const withoutBatchExclusion = await repos.audit.listLaterExternalAuditLogs(
        workspace.id,
        doc.id,
        first?.createdAt ?? "",
        null,
      );
      expect(withoutBatchExclusion.length).toBe(519);
    } finally {
      sqlite.close();
    }
  });
});

describe("SQL pushdown wake queue", () => {
  test("trashed documents stop head-of-line blocking and markWakeEventsSkipped dequeues", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos);

      const enqueue = async (documentId: string) =>
        repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
          bindingId: null,
          documentId,
          targetAdeKind: null,
          targetExternalThreadId: null,
          targetWorkspacePath: null,
          senderKind: "owner",
          senderName: "Owner",
          reason: "steering",
          summary: "Please continue",
          formattedPromptText: "Please continue",
          sourcePayload: {
            kind: "inkade.wake.v1",
            wakeId: "wke_payload" as never,
            reason: "steering",
            senderKind: "owner",
            senderName: "Owner",
            documentId: documentId as never,
            documentTitle: "Doc",
            summary: "Please continue",
            createdAt: new Date().toISOString(),
          },
          dedupeKey: null,
        });

      for (let i = 0; i < 60; i += 1) {
        const doc = await repos.document.createDocument(workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.inbox,
          kind: "article",
          title: `Trashed ${i}`,
          contentMarkdown: `trashed ${i}`,
        });
        await enqueue(doc.id);
        await repos.document.trashDocument(workspace.id, doc.id);
      }
      const live = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Live document",
        contentMarkdown: "live",
      });
      const liveWake = await enqueue(live.id);

      expect(await repos.wake.listPendingWakeEvents(workspace.id, { limit: 50 })).toHaveLength(50);

      const filtered = await repos.wake.listPendingWakeEvents(workspace.id, {
        excludeTrashedDocuments: true,
        limit: 50,
      });
      expect(filtered.map((w) => w.id)).toEqual([liveWake.wake.id]);

      const spaceScoped = await repos.wake.listPendingWakeEvents(workspace.id, {
        excludeTrashedDocuments: true,
        allowedSpaceIds: [DEFAULT_SPACE_IDS.research],
      });
      expect(spaceScoped).toEqual([]);

      expect(await repos.wake.markWakeEventsSkipped(workspace.id, [liveWake.wake.id])).toBe(1);
      expect(
        await repos.wake.listPendingWakeEvents(workspace.id, { excludeTrashedDocuments: true }),
      ).toEqual([]);
      expect(await repos.wake.markWakeEventsSkipped(workspace.id, [liveWake.wake.id])).toBe(0);

      expect(
        await repos.wake.expireStalePendingWakeEvents(workspace.id, new Date().toISOString()),
      ).toBe(60);
      expect(await repos.wake.listPendingWakeEvents(workspace.id, { limit: 100 })).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});
