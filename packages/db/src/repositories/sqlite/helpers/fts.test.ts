import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as core from "@inkade/core";
import { asSpaceId, asUserId, asWorkspaceId, CORE_ENTITY_TYPES, tokenizeForFtsIndex } from "@inkade/core";
import { createSqliteDatabase } from "../../../client.ts";
import { spaces, workspaces } from "../../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./objects-root.ts";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  upsertDocumentSearchIndexEntrySync,
  upsertFtsRowSync,
  upsertSearchIndexAndFtsSync,
} from "./fts.ts";

const TS = "2026-12-25T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_fts_helper");
const SPC_ID = asSpaceId("spc_fts_helper");
const USR_ID = asUserId("usr_fts_helper");

const openDbs: Array<{ close(): void }> = [];

function createTestDb() {
  const bundle = createSqliteDatabase(":memory:");
  openDbs.push(bundle.sqlite);
  bundle.db
    .insert(workspaces)
    .values({
      id: WS_ID,
      slug: "fts-helper",
      name: "FTS Helper",
      ownerUserId: USR_ID,
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  bundle.db
    .insert(spaces)
    .values({
      id: SPC_ID,
      workspaceId: WS_ID,
      slug: "notes",
      name: "Notes",
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  for (const id of ["doc_1", "doc_empty", "doc_2", "doc_3", "doc_deferred"]) {
    upsertObjectRootSync(bundle.db, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: id,
      workspaceId: WS_ID,
      spaceId: SPC_ID,
    });
  }
  return bundle.sqlite;
}

function readFtsTokens(sqlite: ReturnType<typeof createTestDb>, entityKey: string): string | null {
  const row = sqlite
    .query<{ tokens: string }, [string]>("SELECT tokens FROM search_fts WHERE entity_key = ?")
    .get(entityKey);
  return row ? row.tokens : null;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("SQLite FTS helper precomputedTokens passthrough", () => {
  test("upsertFtsRowSync writes precomputedTokens directly without calling tokenizeForFtsIndex", () => {
    const sqlite = createTestDb();
    const spy = spyOn(core, "tokenizeForFtsIndex");
    try {
      const sentinel = "precomputed_fts_row_sentinel";
      upsertFtsRowSync(
        sqlite,
        {
          entityKey: "doc:doc_1",
          workspaceId: WS_ID,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          entitySubtype: "article",
          entityId: "doc_1",
          scopeRootId: "doc_1",
          spaceId: SPC_ID,
          updatedAt: TS,
          title: "CamelCaseTitle",
          body: "中文全文检索测试内容 uniqueBodyOnlyWord",
        },
        sentinel,
      );
      expect(readFtsTokens(sqlite, "doc:doc_1")).toBe(sentinel);
      const hit = sqlite
        .query<{ entity_key: string }, []>(
          "SELECT entity_key FROM search_fts WHERE search_fts MATCH 'precomputed_fts_row_sentinel'",
        )
        .get();
      expect(hit?.entity_key).toBe("doc:doc_1");
      expect(spy).toHaveBeenCalledTimes(0);

      // Empty string is treated as a valid precomputed token payload (must not fall back to re-tokenizing).
      upsertFtsRowSync(
        sqlite,
        {
          entityKey: "doc:doc_empty",
          workspaceId: WS_ID,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          entitySubtype: "article",
          entityId: "doc_empty",
          scopeRootId: "doc_empty",
          spaceId: SPC_ID,
          updatedAt: TS,
          title: "ShouldNotTokenize",
          body: "should_not_appear_in_tokens",
        },
        "",
      );
      expect(readFtsTokens(sqlite, "doc:doc_empty")).toBe("");
      expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      spy.mockRestore();
    }
  });

  test("upsertSearchIndexAndFtsSync forwards precomputedTokens and preserves default tokenization when omitted", () => {
    const sqlite = createTestDb();
    const sentinel = "precomputed_search_index_sentinel";
    const spy = spyOn(core, "tokenizeForFtsIndex");
    try {
      upsertSearchIndexAndFtsSync(
        sqlite,
        {
          entityKey: "doc:doc_2",
          workspaceId: WS_ID,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          entitySubtype: "article",
          entityId: "doc_2",
          scopeRootId: "doc_2",
          spaceId: SPC_ID,
          updatedAt: TS,
          title: "FooBarTitle",
          body: "中文检索 bodyOnlyToken",
        },
        sentinel,
      );
      expect(readFtsTokens(sqlite, "doc:doc_2")).toBe(sentinel);
      expect(spy).toHaveBeenCalledTimes(0);
      expect(
        sqlite
          .query<{ entity_key: string }, [string]>("SELECT entity_key FROM search_index WHERE entity_key = ?")
          .get("doc:doc_2")?.entity_key,
      ).toBe("doc:doc_2");

      // Default omitted path preserves existing tokenizeForFtsIndex behavior.
      const defaultTitle = "AlphaBetaTitle";
      const defaultBody = "默认分词路径测试";
      upsertSearchIndexAndFtsSync(sqlite, {
        entityKey: "doc:doc_3",
        workspaceId: WS_ID,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entitySubtype: "article",
        entityId: "doc_3",
        scopeRootId: "doc_3",
        spaceId: SPC_ID,
        updatedAt: TS,
        title: defaultTitle,
        body: defaultBody,
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(readFtsTokens(sqlite, "doc:doc_3")).toBe(
        tokenizeForFtsIndex(`${defaultTitle} ${defaultBody}`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  test("upsertDocumentSearchIndexEntrySync writes precomputedTokens directly for >=64 KiB bodies while preserving async deferral when omitted", () => {
    const sqlite = createTestDb();
    const largeBody = "alpha beta gamma ".repeat(Math.ceil((ASYNC_FTS_THRESHOLD_CHARS + 1_024) / 17));
    expect(largeBody.length).toBeGreaterThanOrEqual(ASYNC_FTS_THRESHOLD_CHARS);
    const spy = spyOn(core, "tokenizeForFtsIndex");
    try {
      // Omitting precomputedTokens defers >=64 KiB active non-outline docs to pending_index_jobs.
      upsertDocumentSearchIndexEntrySync(sqlite, {
        entityKey: "doc:doc_deferred",
        workspaceId: WS_ID,
        entitySubtype: "article",
        entityId: "doc_deferred",
        scopeRootId: "doc_deferred",
        spaceId: SPC_ID,
        trustTier: "owner_authored",
        trashedAt: null,
        updatedAt: TS,
        version: 1,
        title: "Large Deferred",
        body: largeBody,
        isOutline: false,
      });
      expect(readFtsTokens(sqlite, "doc:doc_deferred")).toBeNull();
      expect(spy).toHaveBeenCalledTimes(0);
      expect(
        sqlite
          .query<{ c: number }, [string]>(
            "SELECT COUNT(*) AS c FROM pending_index_jobs WHERE entity_key = ?",
          )
          .get("doc:doc_deferred")?.c,
      ).toBe(1);

      // Providing precomputedTokens writes search_fts directly and clears the stale pending job.
      const sentinel = "precomputed_large_doc_sentinel";
      upsertDocumentSearchIndexEntrySync(sqlite, {
        entityKey: "doc:doc_deferred",
        workspaceId: WS_ID,
        entitySubtype: "article",
        entityId: "doc_deferred",
        scopeRootId: "doc_deferred",
        spaceId: SPC_ID,
        trustTier: "owner_authored",
        trashedAt: null,
        updatedAt: TS,
        version: 2,
        title: "Large Precomputed",
        body: largeBody,
        isOutline: false,
        precomputedTokens: sentinel,
      });
      expect(readFtsTokens(sqlite, "doc:doc_deferred")).toBe(sentinel);
      expect(spy).toHaveBeenCalledTimes(0);
      expect(
        sqlite
          .query<{ c: number }, [string]>(
            "SELECT COUNT(*) AS c FROM pending_index_jobs WHERE entity_key = ?",
          )
          .get("doc:doc_deferred")?.c,
      ).toBe(0);
      expect(
        sqlite
          .query<{ c: number }, [string]>(
            "SELECT COUNT(*) AS c FROM search_fts_rowid_map WHERE entity_key = ?",
          )
          .get("doc:doc_deferred")?.c,
      ).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
