import { describe, expect, test } from "bun:test";
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { asSpaceId, asUserId, asWakeEventId, asWorkspaceId } from "@inkade/core";
import {
  createSqliteDatabase,
  resolveSqliteMigrationsFolder,
} from "../../client.ts";
import { INLINE_MIGRATION_JOURNAL } from "../../migrations-inline.ts";
import { documents, spaces, workspaces } from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { createInkadeDbKernel } from "./index.ts";

const TS = "2026-12-06T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INB = asSpaceId("spc_inbox");

function tableColumns(sqlite: Database, table: string): string[] {
  return sqlite.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((r) => r.name);
}

function indexSql(sqlite: Database, name: string): string | null {
  return sqlite.query<{ sql: string | null }, [string]>("SELECT sql FROM sqlite_master WHERE name = ?").get(name)?.sql ?? null;
}

function queryPlan(sqlite: Database, sql: string, params: readonly SQLQueryBindings[] = []): string[] {
  return sqlite.query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail);
}

describe("V2 Enterprise Kernel schema & migration contract", () => {
  test("installs clean baseline V2 tables, audit/wake multi-entity columns, and composite indexes", () => {
    const { sqlite } = createSqliteDatabase(":memory:", { migrationsFolder: resolveSqliteMigrationsFolder() });
    try {
      const applied = sqlite.query<{ hash: string }, []>("SELECT hash FROM __drizzle_migrations ORDER BY created_at ASC").all();
      expect(applied).toHaveLength(INLINE_MIGRATION_JOURNAL.entries.length);

      const auditCols = tableColumns(sqlite, "audit_logs");
      expect(auditCols).toContain("entity_type");
      expect(auditCols).toContain("entity_id");
      expect(auditCols).toContain("entity_version_before");
      expect(auditCols).toContain("undo_payload_json");

      const wakeCols = tableColumns(sqlite, "thread_wake_events");
      expect(wakeCols).toContain("target_type");
      expect(wakeCols).toContain("target_id");
      expect(wakeCols).toContain("target_token_id");
      expect(wakeCols).toContain("root_wake_id");
      expect(wakeCols).toContain("hop");

      expect(indexSql(sqlite, "idx_thread_wake_events_ws_token_status")).toContain("target_token_id");
      expect(indexSql(sqlite, "idx_documents_ws_trashed_pinned_updated")).toContain("trashed_at");
    } finally {
      sqlite.close();
    }
  });
});

describe("document list & audit index contract", () => {
  test("documents query uses idx_documents_ws_trashed_pinned_updated with no temp b-tree", () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_RES, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS }).run();

      const insert = sqlite.prepare(
        `INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, pinned, created_at, updated_at) VALUES (?, ?, ?, 'article', ?, ?, ?, ?, ?)`,
      );
      sqlite.transaction(() => {
        for (let i = 0; i < 200; i += 1) {
          const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
          const id = `doc_idx_${String(i).padStart(4, "0")}`;
          upsertObjectRootSync(db, { entityType: "document", entityId: id, workspaceId: WS_ID, spaceId: SPC_RES, title: `Doc ${i}`, createdAt: stamp, updatedAt: stamp });
          insert.run(id, WS_ID, SPC_RES, `Doc ${i}`, `doc-idx-${i}`, i % 7 === 0 ? 1 : 0, stamp, stamp);
        }
      })();

      let capturedSql: string | null = null;
      let capturedParams: SQLQueryBindings[] = [];
      const origPrepare = sqlite.prepare.bind(sqlite);
      const wrap = <T extends object>(sqlText: string, stmt: T): T => {
        if (capturedSql === null && sqlText.includes("documents") && sqlText.toUpperCase().includes("ORDER BY")) {
          capturedSql = sqlText;
          const rec = stmt as Record<string, unknown>;
          for (const m of ["values", "all"] as const) {
            if (typeof rec[m] === "function") {
              const orig = (rec[m] as (...a: SQLQueryBindings[]) => unknown).bind(stmt);
              rec[m] = (...a: SQLQueryBindings[]) => {
                capturedParams = a;
                return orig(...a);
              };
            }
          }
        }
        return stmt;
      };
      sqlite.prepare = ((sqlText: string, ...rest: unknown[]) =>
        wrap(sqlText, (origPrepare as (s: string, ...r: unknown[]) => ReturnType<typeof origPrepare>)(sqlText, ...rest))) as typeof sqlite.prepare;

      try {
        const rows = db
          .select({ id: documents.id, pinned: documents.pinned, updatedAt: documents.updatedAt })
          .from(documents)
          .where(and(eq(documents.workspaceId, WS_ID), isNull(documents.trashedAt)))
          .orderBy(desc(documents.pinned), desc(documents.updatedAt), asc(documents.id))
          .limit(100)
          .all();
        expect(rows).toHaveLength(100);
      } finally {
        sqlite.prepare = origPrepare;
      }

      const plan = queryPlan(sqlite, capturedSql!, capturedParams);
      expect(plan.some((d) => d.includes("idx_documents_ws_trashed_pinned_updated"))).toBe(true);
      expect(plan.some((d) => d.includes("USE TEMP B-TREE"))).toBe(false);
    } finally {
      sqlite.close();
    }
  });
});

describe("SQL pushdown audit window", () => {
  test("listLaterExternalAuditLogs finds every external edit past the 500-row window", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const auditRepo = createInkadeDbKernel(sqlite, db).syncAudit;
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();

      const insert = sqlite.prepare(
        `INSERT INTO audit_logs (id, workspace_id, principal_kind, transport, action, resource, document_id, entity_type, entity_id, decision, batch_id, reversed_by_audit_id, created_at)
         VALUES (?, ?, 'token', 'rest', 'document.update', 'document:doc_aud', 'doc_aud', 'document', 'doc_aud', 'allowed', ?, NULL, ?)`,
      );
      const base = Date.UTC(2026, 0, 1);
      const externalIds: string[] = [];
      sqlite.transaction(() => {
        for (let i = 0; i < 520; i += 1) {
          const isExternal = i % 2 === 0 && i > 0;
          const id = `aud_${String(i).padStart(3, "0")}`;
          if (isExternal) externalIds.push(id);
          insert.run(id, WS_ID, isExternal ? null : "bat_own", new Date(base + i).toISOString());
        }
      })();

      const first = await auditRepo.getAuditLogById(WS_ID, "aud_000");
      expect(first).not.toBeNull();
      const target = { entityType: "document" as const, entityId: "doc_aud" };

      const later = await auditRepo.listLaterExternalAuditLogs(WS_ID, target, first!.createdAt, "bat_own");
      expect(later.map((l) => String(l.id))).toEqual(externalIds);
      expect(later.length).toBeGreaterThan(250);

      expect(await auditRepo.listLaterExternalAuditLogs(WS_ID, target, first!.createdAt, "bat_own", 10)).toHaveLength(10);
      expect((await auditRepo.listLaterExternalAuditLogs(WS_ID, target, first!.createdAt, null)).length).toBe(519);
    } finally {
      sqlite.close();
    }
  });
});

describe("SQL pushdown wake queue", () => {
  test("trashed targets stop head-of-line blocking and markWakeEventsSkipped / expireStalePendingWakeEvents dequeue", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const wakeRepo = createInkadeDbKernel(sqlite, db).object;
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values([
        { id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS },
        { id: SPC_RES, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS },
      ]).run();

      const enqueue = (docId: string) =>
        wakeRepo.enqueueOrCoalesceWakeEvent(WS_ID, {
          bindingId: null,
          targetType: "document",
          targetId: docId,
          targetTitle: "Doc",
          targetAdeKind: null,
          targetExternalThreadId: null,
          targetWorkspacePath: null,
          senderKind: "owner",
          senderName: "Owner",
          reason: "steering",
          summary: "Continue",
          formattedPromptText: "Continue",
          sourcePayload: { kind: "inkade.wake.v2", wakeId: asWakeEventId("wke_p"), reason: "steering", senderKind: "owner", senderName: "Owner", senderPrincipalId: null, target: { entityType: "document", entityId: docId }, targetTitle: "Doc", nodeId: null, commentId: null, bindingId: null, rootWakeId: null, hop: 0, summary: "Continue", createdAt: TS },
          dedupeKey: null,
        });

      for (let i = 0; i < 60; i += 1) {
        const docId = `doc_tr_${i}`;
        upsertObjectRootSync(db, { entityType: "document", entityId: docId, workspaceId: WS_ID, spaceId: SPC_INB });
        await enqueue(docId);
        upsertObjectRootSync(db, { entityType: "document", entityId: docId, workspaceId: WS_ID, spaceId: SPC_INB, trashedAt: TS });
      }
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_live", workspaceId: WS_ID, spaceId: SPC_INB });
      const liveWake = await enqueue("doc_live");

      expect(await wakeRepo.listPendingWakeEvents(WS_ID, { limit: 50 })).toHaveLength(50);
      const filtered = await wakeRepo.listPendingWakeEvents(WS_ID, { excludeTrashedEntities: true, limit: 50 });
      expect(filtered.map((w) => w.id)).toEqual([liveWake.wake.id]);

      expect(await wakeRepo.listPendingWakeEvents(WS_ID, { excludeTrashedEntities: true, allowedSpaceIds: [SPC_RES] })).toEqual([]);
      expect(await wakeRepo.markWakeEventsSkipped(WS_ID, [liveWake.wake.id])).toBe(1);
      expect(await wakeRepo.listPendingWakeEvents(WS_ID, { excludeTrashedEntities: true })).toEqual([]);
      expect(await wakeRepo.markWakeEventsSkipped(WS_ID, [liveWake.wake.id])).toBe(0);
      expect(await wakeRepo.expireStalePendingWakeEvents(WS_ID, new Date().toISOString())).toBe(60);
      expect(await wakeRepo.listPendingWakeEvents(WS_ID, { limit: 100 })).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});
