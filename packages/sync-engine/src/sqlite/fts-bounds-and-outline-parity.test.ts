import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import {
  augmentTextForSqliteFts,
  buildSqliteFtsQueryPlan,
  SqliteFtsSearchIndex,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";

function createBunExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  };
}

describe("Local SQLite FTS query bounds & oversized token safety (R7)", () => {
  test("buildSqliteFtsQueryPlan deduplicates repeated terms and bounds length and clause count", () => {
    const repeated = buildSqliteFtsQueryPlan("word ".repeat(2_000));
    expect(repeated).not.toBeNull();
    expect(repeated?.matchExpr).toBe('"word"*');
    expect(repeated?.terms).toEqual(["word"]);

    const manyDistinct = buildSqliteFtsQueryPlan(
      Array.from({ length: 2_000 }, (_, i) => `term${i}`).join(" "),
    );
    expect(manyDistinct).not.toBeNull();
    expect((manyDistinct?.matchExpr ?? "").length).toBeLessThanOrEqual(512);
    expect((manyDistinct?.matchExpr ?? "").split(" AND ").length).toBeLessThanOrEqual(32);
    expect((manyDistinct?.terms ?? []).length).toBeLessThanOrEqual(64);

    const hugeNoSpace = buildSqliteFtsQueryPlan("a".repeat(100_000));
    expect(hugeNoSpace).not.toBeNull();
    expect((hugeNoSpace?.matchExpr ?? "").length).toBeLessThanOrEqual(512);
    expect(hugeNoSpace?.matchExpr).toMatch(/^"a+"\*/);

    // Code identifier splitting still works normally for realistic identifiers without 1-char/interior prefix blowup
    const ident = buildSqliteFtsQueryPlan("useSyncEngine_v3");
    expect(ident).not.toBeNull();
    expect(ident?.matchExpr).toBe(
      '("usesyncenginev3"* OR ("use" AND "sync" AND "engine" AND "v" AND "3"))',
    );
    const numericMid = buildSqliteFtsQueryPlan("rperf1normalhit");
    expect(numericMid?.matchExpr).toBe(
      '("rperf1normalhit"* OR ("rperf" AND "1" AND "normalhit"*))',
    );
    const singleChar = buildSqliteFtsQueryPlan("c");
    expect(singleChar?.matchExpr).toBe('"c"*');
    const shortTail = buildSqliteFtsQueryPlan("http2");
    expect(shortTail?.matchExpr).toBe('("http2"* OR ("http" AND "2"))');
  });

  test("buildSqliteFtsQueryPlan keeps balanced parentheses when truncating long compound identifiers", () => {
    const compoundQuery = Array.from(
      { length: 40 },
      (_, i) => `alpha${i}_beta${i}_gamma${i}`,
    ).join(" ");
    const plan = buildSqliteFtsQueryPlan(compoundQuery);
    expect(plan).not.toBeNull();
    const expr = plan?.matchExpr ?? "";
    expect(expr.length).toBeLessThanOrEqual(512);
    const openParens = (expr.match(/\(/g) ?? []).length;
    const closeParens = (expr.match(/\)/g) ?? []).length;
    expect(openParens).toBe(closeParens);
  });

  test("augmentTextForSqliteFts does not multiply oversized no-space tokens and keeps tail CJK searchable", () => {
    const hugeToken = `alpha_${"x".repeat(100_000)}`;
    const augmented = augmentTextForSqliteFts(hugeToken);
    expect(augmented.length).toBeLessThanOrEqual(hugeToken.length + 128);

    const cjkTail = `${"甲乙丙丁戊己庚辛\n".repeat(40_000)}末行独有中文词组标记`;
    const augCjk = augmentTextForSqliteFts(cjkTail);
    expect(augCjk).toContain("末行");
    expect(augCjk).toContain("标记");
  });

  test("SqliteFtsSearchIndex executes bounded queries cleanly against real FTS5 without stack overflow", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createBunExecutor(db);
      const index = new SqliteFtsSearchIndex(executor);
      const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB1");
      const spaceId = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
      await index.upsertDocuments([
        {
          id: docId,
          spaceId,
          title: "Bounded Local Doc",
          tags: ["r7"],
          contentText: "hello_world alpha beta " + "z".repeat(4_000),
          updatedAt: "2026-12-20T00:00:00.000Z",
        },
      ]);
      // Ensure the backing entity row exists for searchEnriched INNER JOIN.
      db.query(
        `INSERT INTO local_replica_entities (entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id, sync_seq, version, updated_at, data_json, kind, title, visibility)
         VALUES (?, 'document', ?, ?, 'document', ?, 1, 1, '2026-12-20T00:00:00.000Z', ?, 'article', 'Bounded Local Doc', 'user')`,
      ).run(
        `document:${docId}`,
        docId,
        spaceId,
        docId,
        JSON.stringify({ id: docId, spaceId, kind: "article", title: "Bounded Local Doc", tags: ["r7"] }),
      );

      const hits = await index.searchEnriched("z".repeat(50_000));
      expect(hits.map((h) => h.id)).toEqual([docId]);

      const repeatedHits = await index.searchEnriched("alpha ".repeat(2_000));
      expect(repeatedHits.map((h) => h.id)).toEqual([docId]);
    } finally {
      db.close();
    }
  });
});
