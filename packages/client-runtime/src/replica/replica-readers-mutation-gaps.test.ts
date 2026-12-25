import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityTagId,
  asSpaceId,
  asWorkspaceId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  encodeBoundCursor,
  OBJECT_QUERY_MAX_LIMIT,
  resolveLibrarySortSpec,
  type DocumentRecord,
  type EntityTagRecord,
} from "@inkade/core";
import { MemoryReplicaStore, type SqliteExecutor } from "@inkade/sync-engine";
import { SqliteReplicaStore } from "@inkade/sync-engine/sqlite-adapter";
import { FIXED_TEST_ISO, makeTestDocument } from "../test-helpers/index.ts";
import {
  buildReplicaEntityRecord,
  isDocumentStrictlyAfterCursor,
  readReplicaDailyOutline,
  readReplicaDocumentPage,
  readReplicaDocuments,
  readReplicaWorkspaceTags,
} from "./replica-readers.ts";

const WS_A = asWorkspaceId("ws_rr_gaps_a");
const WS_B = asWorkspaceId("ws_rr_gaps_b");
const SPC_A = asSpaceId("spc_rr_gaps_a");

function createSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    run: (sql, params) => {
      const stmt = db.query(sql);
      const res = stmt.run(...((params ?? []) as SQLQueryBindings[]));
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      return stmt.get(...((params ?? []) as SQLQueryBindings[])) ?? null;
    },
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      return stmt.all(...((params ?? []) as SQLQueryBindings[]));
    },
  };
}

function makeDoc(id: string, overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return makeTestDocument({
    id: asDocumentId(id),
    workspaceId: WS_A,
    spaceId: SPC_A,
    kind: "article",
    title: id,
    slug: id,
    excerpt: "",
    contentMarkdown: `Body ${id}`,
    contentText: `Body ${id}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    ...overrides,
  });
}

describe("replica-readers mutation gaps", () => {
  test("readingMinutes in sourceMeta requires finite positive integer", async () => {
    const store = new MemoryReplicaStore("rr_gaps_rm");
    const docs = [
      makeDoc("doc_rm_ok", { sourceMeta: { readingMinutes: 4 } }),
      makeDoc("doc_rm_float", { sourceMeta: { readingMinutes: 2.5 } }),
      makeDoc("doc_rm_zero", { sourceMeta: { readingMinutes: 0 } }),
      makeDoc("doc_rm_neg", { sourceMeta: { readingMinutes: -3 } }),
      makeDoc("doc_rm_str", { sourceMeta: { readingMinutes: "5" } }),
      makeDoc("doc_rm_nan", { sourceMeta: { readingMinutes: Number.NaN } }),
    ];
    await store.applyEntriesMonotonic(
      docs.map((d) =>
        buildReplicaEntityRecord("document", d.id, d, {
          spaceId: d.spaceId,
          scopeRootType: "document",
          scopeRootId: d.id,
          updatedAt: d.updatedAt,
        }),
      ),
    );
    const byId = new Map((await readReplicaDocuments(store)).map((d) => [d.id, d]));
    expect(byId.get(asDocumentId("doc_rm_ok"))?.readingMinutes).toBe(4);
    for (const id of ["doc_rm_float", "doc_rm_zero", "doc_rm_neg", "doc_rm_str", "doc_rm_nan"]) {
      expect(byId.get(asDocumentId(id))?.readingMinutes).toBeUndefined();
    }
  });

  test("isDocumentStrictlyAfterCursor handles malformed keys, recency ties, and pinned ordering", () => {
    const doc = makeDoc("doc_b", {
      pinned: false,
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
      trashedAt: "2026-12-10T00:00:00.000Z",
    });
    const pinnedDoc = makeDoc("doc_p", {
      pinned: true,
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
    });

    const updSpec = resolveLibrarySortSpec({ sortBy: "updatedAt", sortDir: "desc" });
    expect(isDocumentStrictlyAfterCursor(doc, false, [2, doc.updatedAt, "doc_a"], updSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, 123, "doc_a"], updSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, doc.updatedAt, "doc_a"], updSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, doc.updatedAt, "doc_c"], updSpec)).toBe(false);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, doc.updatedAt, "doc_b"], updSpec)).toBe(false);

    const crtSpec = resolveLibrarySortSpec({ sortBy: "createdAt", sortDir: "desc" });
    expect(isDocumentStrictlyAfterCursor(doc, false, [2, doc.createdAt, doc.updatedAt, "doc_a"], crtSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, 123, doc.updatedAt, "doc_a"], crtSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, [1, doc.createdAt, doc.updatedAt, "doc_a"], crtSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(pinnedDoc, false, [0, doc.createdAt, doc.updatedAt, "doc_a"], crtSpec)).toBe(false);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, doc.createdAt, doc.updatedAt, "doc_a"], crtSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, [0, doc.createdAt, doc.updatedAt, "doc_c"], crtSpec)).toBe(false);

    expect(isDocumentStrictlyAfterCursor(doc, true, [123, "doc_a"])).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, true, ["2026-12-10T00:00:00.000Z", 123])).toBe(true);

    const titleSpec = resolveLibrarySortSpec({ sortBy: "title", sortDir: "asc" });
    expect(isDocumentStrictlyAfterCursor(doc, false, [123, doc.updatedAt, "doc_a"], titleSpec)).toBe(true);
    expect(isDocumentStrictlyAfterCursor(doc, false, ["doc_b", 123, "doc_a"], titleSpec)).toBe(true);
  });

  test("readReplicaDocumentPage validates createdAt/title cursor keys and handles unbootstrapped vs bootstrapped empty state", async () => {
    const empty = new MemoryReplicaStore("rr_gaps_empty");
    expect(await readReplicaDocumentPage(empty, {}, null, 10, false)).toBeNull();
    expect(await readReplicaDocumentPage(empty, {}, null, 10, true)).toEqual({
      documents: [],
      total: 0,
      hasMore: false,
      nextCursor: null,
    });

    const scopeHash = computeBoundCursorScopeHash({ workspaceId: WS_A, spaceIds: [SPC_A] });
    const assertInvalid = async (filter: Parameters<typeof readReplicaDocumentPage>[1], cursor: string) => {
      let thrown: unknown = null;
      try {
        await readReplicaDocumentPage(empty, filter, cursor, 10, true);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { readonly code?: string }).code).toBe("VALIDATION_ERROR");
    };

    const crtSort = resolveLibrarySortSpec({ sortBy: "createdAt", sortDir: "desc" }).cursorSort;
    await assertInvalid(
      { sortBy: "createdAt", sortDir: "desc" },
      encodeBoundCursor({
        domain: "documents",
        fingerprint: computeDocumentListFingerprint({ scopeHash, sort: crtSort }),
        sort: crtSort,
        key: [2, FIXED_TEST_ISO, FIXED_TEST_ISO, "doc_1"],
      }),
    );

    const titleSort = resolveLibrarySortSpec({ sortBy: "title", sortDir: "asc" }).cursorSort;
    await assertInvalid(
      { sortBy: "title", sortDir: "asc" },
      encodeBoundCursor({
        domain: "documents",
        fingerprint: computeDocumentListFingerprint({ scopeHash, sort: titleSort }),
        sort: titleSort,
        key: [123, FIXED_TEST_ISO, "doc_1"],
      }),
    );
  });

  test("readReplicaDocuments honors sortDir asc, negative limit, and OBJECT_QUERY_MAX_LIMIT direct page boundary", async () => {
    const db = new Database(":memory:");
    try {
      const store = new SqliteReplicaStore(createSqliteExecutor(db), "rr_gaps_ast");
      const d1 = makeDoc("doc_old", { updatedAt: "2026-12-01T00:00:00.000Z" });
      const d2 = makeDoc("doc_new", { updatedAt: "2026-12-09T00:00:00.000Z" });
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("document", d1.id, d1, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: d1.id, updatedAt: d1.updatedAt }),
        buildReplicaEntityRecord("document", d2.id, d2, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: d2.id, updatedAt: d2.updatedAt }),
      ]);

      // sortDir: "asc" must bypass desc-only direct fast-path
      const ascDocs = await readReplicaDocuments(store, { sortBy: "updatedAt", sortDir: "asc", limit: 2 });
      expect(ascDocs.map((d) => d.id)).toEqual([d1.id, d2.id]);

      // negative limit returns all documents (does not slice(0, -1))
      const negLimitDocs = await readReplicaDocuments(store, { limit: -1 });
      expect(negLimitDocs).toHaveLength(2);

      // exact OBJECT_QUERY_MAX_LIMIT still takes single direct page call even if hasMore=true
      let queryCalls = 0;
      const origQuery = store.queryEntitiesByAst.bind(store);
      store.queryEntitiesByAst = async (ast, scope) => {
        queryCalls += 1;
        const real = await origQuery(ast, scope);
        if (queryCalls === 1) {
          return { ...real, hasMore: true, nextCursor: "fake_next" };
        }
        return real;
      };
      await readReplicaDocuments(store, { limit: OBJECT_QUERY_MAX_LIMIT });
      expect(queryCalls).toBe(1);
    } finally {
      db.close();
    }
  });

  test("readReplicaDailyOutline prefers first syncSeq=0 or authoritative syncSeq>0; readReplicaWorkspaceTags keeps first workspaceId", async () => {
    const store = new MemoryReplicaStore("rr_gaps_daily_tags");
    const first = makeDoc("doc_daily_a", { kind: "outline", dailyDate: "2026-12-20" });
    const second = makeDoc("doc_daily_b", { kind: "outline", dailyDate: "2026-12-20" });

    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("document", first.id, first, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: first.id, updatedAt: first.updatedAt }), syncSeq: 0 },
      { ...buildReplicaEntityRecord("document", second.id, second, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: second.id, updatedAt: second.updatedAt }), syncSeq: 0 },
    ]);
    expect((await readReplicaDailyOutline(store, "2026-12-20"))?.document.id).toBe(first.id);

    const auth = makeDoc("doc_daily_c", { kind: "outline", dailyDate: "2026-12-20" });
    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("document", auth.id, auth, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: auth.id, updatedAt: auth.updatedAt }), syncSeq: 5 },
    ]);
    expect((await readReplicaDailyOutline(store, "2026-12-20"))?.document.id).toBe(auth.id);

    const tag1: EntityTagRecord = {
      id: asEntityTagId("etg_1"),
      workspaceId: WS_A,
      spaceId: SPC_A,
      entityType: "document",
      entityId: first.id,
      tagKey: "shared",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const tag2: EntityTagRecord = {
      id: asEntityTagId("etg_2"),
      workspaceId: WS_B,
      spaceId: SPC_A,
      entityType: "document",
      entityId: second.id,
      tagKey: "shared",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("entity_tag", tag1.id, tag1, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: first.id, updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord("entity_tag", tag2.id, tag2, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: second.id, updatedAt: FIXED_TEST_ISO }),
    ]);
    const tags = await readReplicaWorkspaceTags(store);
    const shared = tags.find((t) => t.tagKey === "shared");
    expect(shared?.workspaceId).toBe(WS_A);
    expect(shared?.count).toBe(2);
  });
});
