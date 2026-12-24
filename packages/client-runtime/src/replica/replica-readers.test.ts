import { describe, expect, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import {
  asDocumentId,
  asEntityTagId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  asWorkspaceId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  encodeBoundCursor,
  OBJECT_QUERY_MAX_LIMIT,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityTagRecord,
  type ObjectQueryAST,
  type OutlineNode,
  type SavedView,
  type Space,
  type SpaceId,
  type WorkspaceTagMeta,
} from "@inkade/core";
import {
  MemoryReplicaStore,
  type LocalReplicaStore,
  type SqliteExecutor,
} from "@inkade/sync-engine";
import { SqliteReplicaStore } from "@inkade/sync-engine/sqlite-adapter";
import { FIXED_TEST_ISO, makeTestDocument } from "../test-helpers/index.ts";
import {
  normalizeStoredDocument,
  readReplicaOutlineNodes,
  readReplicaOutlineSnapshot,
} from "./replica-document-readers.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDailyOutline,
  readReplicaDocumentPage,
  readReplicaDocuments,
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
  readReplicaWorkspaceTags,
} from "./replica-readers.ts";

const WS_ID = asWorkspaceId("ws_readers");
const SPC_A = asSpaceId("spc_readers_a");
const SPC_B = asSpaceId("spc_readers_b");

function createSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    run: (sql, params) => {
      const stmt = db.query(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      const res = stmt.run(...args);
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.get(...args) ?? null;
    },
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.all(...args);
    },
  };
}

/** Wraps a `LocalReplicaStore` without `queryEntitiesByAst` to exercise fallback readers deterministically. */
function createFallbackOnlyStore(
  backing: MemoryReplicaStore,
  recordedFilters: Array<{ readonly entityType: string; readonly filter: unknown }> = [],
): LocalReplicaStore {
  return {
    namespace: backing.namespace,
    getMeta: () => backing.getMeta(),
    putMeta: (meta) => backing.putMeta(meta),
    getEntity: (t, id) => backing.getEntity(t, id),
    listEntities: (t, f) => {
      recordedFilters.push({ entityType: t, filter: f });
      return backing.listEntities(t, f);
    },
    listAllEntities: () => backing.listAllEntities(),
    applyEntriesMonotonic: (e, d, m) => backing.applyEntriesMonotonic(e, d, m),
    deleteByRoot: (t, id) => backing.deleteByRoot(t, id),
    deleteEntity: (t, id) => backing.deleteEntity(t, id),
    computeLocalBucketChecksums: (ts) => backing.computeLocalBucketChecksums(ts),
    clearAll: () => backing.clearAll(),
    selfHealReset: () => backing.selfHealReset(),
    close: () => backing.close(),
  };
}

function makeDoc(id: string, overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return makeTestDocument({
    id: asDocumentId(id),
    workspaceId: WS_ID,
    spaceId: SPC_A,
    kind: "article",
    title: id,
    slug: id,
    excerpt: "",
    contentMarkdown: `# ${id}\n\nParagraph for ${id}`,
    contentText: `Paragraph for ${id}`,
    updatedAt: "2026-12-05T10:00:00.000Z",
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  });
}

describe("replica-readers unit boundaries", () => {
  test("readReplicaDocuments covers summary fallback, search fields, filter combinations, sorting, and pagination", async () => {
    const backing = new MemoryReplicaStore("rep_docs_fb");
    const listFilters: Array<{ readonly entityType: string; readonly filter: unknown }> = [];
    const fallbackStore = createFallbackOnlyStore(backing, listFilters);

    const hiddenDoc = makeDoc("doc_hidden", { visibility: "system_hidden", title: "Secret Hit" });
    const trashedNew = makeDoc("doc_trashed_new", {
      trashedAt: "2026-12-10T00:00:00.000Z",
      title: "Trashed New",
    });
    const trashedTieB = makeDoc("doc_trashed_b", {
      trashedAt: "2026-12-08T00:00:00.000Z",
      title: "Trashed B",
    });
    const trashedTieA = makeDoc("doc_trashed_a", {
      trashedAt: "2026-12-08T00:00:00.000Z",
      title: "Trashed A",
    });
    const pinnedClip = makeDoc("doc_pinned_clip", {
      kind: "clip",
      pinned: true,
      excerpt: "Explicit excerpt",
      tags: ["Alpha", "alpha", "Beta"],
      unreadAgentUpdate: true,
      dailyDate: "2026-12-10",
      slug: "special-slug-needle",
      updatedAt: "2026-12-02T00:00:00.000Z",
    });
    const triageUnreadDoc = makeDoc("doc_triage_unread", {
      spaceId: SPC_B,
      pinned: false,
      excerpt: "",
      contentMarkdown: "Body without explicit excerpt",
      contentText: "ContentTextMarker",
      tags: ["gamma"],
      triage: { archived: false, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
      updatedAt: "2026-12-09T00:00:00.000Z",
});
    const tieDocB = makeDoc("doc_tie_b", {
      pinned: false,
      updatedAt: "2026-12-07T00:00:00.000Z",
      title: "Tie B",
    });
    const tieDocA = makeDoc("doc_tie_a", {
      pinned: false,
      updatedAt: "2026-12-07T00:00:00.000Z",
      title: "Tie A",
    });

    await backing.applyEntriesMonotonic(
      [hiddenDoc, trashedNew, trashedTieB, trashedTieA, pinnedClip, triageUnreadDoc, tieDocB, tieDocA].map(
        (doc) =>
          buildReplicaEntityRecord("document", doc.id, doc, {
            spaceId: doc.spaceId,
            scopeRootType: "document",
            scopeRootId: doc.id,
            updatedAt: doc.updatedAt,
          }),
      ),
    );

    // Empty/whitespace spaceId short-circuits to []
    expect(await readReplicaDocuments(fallbackStore, { spaceId: "   " as SpaceId })).toEqual([]);

    // Build summary fallback excerpt & tag deduplication & strip markdown/text fields
    const summaries = await readReplicaDocuments(fallbackStore, { spaceId: SPC_B });
    expect(summaries).toHaveLength(1);
    const s0 = summaries[0];
    expect(s0?.excerpt).toBe("Body without explicit excerpt");
    expect("contentMarkdown" in (s0 ?? {})).toBe(false);
    expect("contentText" in (s0 ?? {})).toBe(false);
    expect(listFilters.at(-1)?.filter).toEqual({ spaceId: SPC_B });

    const spcASummaries = await readReplicaDocuments(fallbackStore, { spaceId: SPC_A });
    expect(spcASummaries.find((d) => d.id === pinnedClip.id)?.excerpt).toBe("Explicit excerpt");
    expect(spcASummaries.find((d) => d.id === pinnedClip.id)?.tags).toEqual(["Alpha", "Beta"]);
    expect(spcASummaries.some((d) => d.id === hiddenDoc.id)).toBe(false);
    expect(spcASummaries.some((d) => d.id === trashedNew.id)).toBe(false);

    // UnreadOnly honors both unreadAgentUpdate and triage.markedUnread
    expect((await readReplicaDocuments(fallbackStore, { unreadOnly: true })).map((d) => d.id)).toEqual([
      pinnedClip.id,
      triageUnreadDoc.id,
    ]);

    // Pinned=false excludes pinned docs; pinnedOnly=false also excludes pinned docs
    const unpinnedOnly = await readReplicaDocuments(fallbackStore, { pinned: false });
    expect(unpinnedOnly.map((d) => d.id)).toEqual([triageUnreadDoc.id, tieDocA.id, tieDocB.id]);
    expect((await readReplicaDocuments(fallbackStore, { pinnedOnly: false })).map((d) => d.id)).toEqual([
      triageUnreadDoc.id,
      tieDocA.id,
      tieDocB.id,
    ]);
    expect((await readReplicaDocuments(fallbackStore, { pinned: true })).map((d) => d.id)).toEqual([
      pinnedClip.id,
    ]);

    // Trashed false overrides includeTrashed; trashed undefined + includeTrashed true returns all
    expect(
      (await readReplicaDocuments(fallbackStore, { trashed: false, includeTrashed: true })).some(
        (d) => d.id === trashedNew.id,
      ),
    ).toBe(false);
    expect(
      (await readReplicaDocuments(fallbackStore, { includeTrashed: true })).some(
        (d) => d.id === trashedNew.id,
      ),
    ).toBe(true);

    // Trashed sorting: trashedAt DESC then id ASC
    expect((await readReplicaDocuments(fallbackStore, { trashedOnly: true })).map((d) => d.id)).toEqual([
      trashedNew.id,
      trashedTieA.id,
      trashedTieB.id,
    ]);

    // Kind, tag (case-insensitive with # prefix), dailyDate, and q search across title/slug/excerpt/contentText/tags/blank
    expect((await readReplicaDocuments(fallbackStore, { kind: "clip" })).map((d) => d.id)).toEqual([
      pinnedClip.id,
    ]);
    expect((await readReplicaDocuments(fallbackStore, { tag: "#ALPHA" })).map((d) => d.id)).toEqual([
      pinnedClip.id,
    ]);
    expect(
      (await readReplicaDocuments(fallbackStore, { dailyDate: "2026-12-10" })).map((d) => d.id),
    ).toEqual([pinnedClip.id]);
    expect((await readReplicaDocuments(fallbackStore, { q: "special-slug-needle" })).map((d) => d.id)).toEqual([
      pinnedClip.id,
    ]);
    expect((await readReplicaDocuments(fallbackStore, { q: "Explicit excerpt" })).map((d) => d.id)).toEqual([
      pinnedClip.id,
    ]);
    expect((await readReplicaDocuments(fallbackStore, { q: "ContentTextMarker" })).map((d) => d.id)).toEqual([
      triageUnreadDoc.id,
    ]);
    expect((await readReplicaDocuments(fallbackStore, { q: "gamma" })).map((d) => d.id)).toEqual([
      triageUnreadDoc.id,
    ]);
    expect(await readReplicaDocuments(fallbackStore, { q: "no-such-match-xyz" })).toEqual([]);
    expect((await readReplicaDocuments(fallbackStore, { q: "   " })).length).toBe(4);

    // Keyset cursor pagination + limit=0 boundary
    expect(await readReplicaDocuments(fallbackStore, { limit: 0 })).toEqual([]);
    const docPage1 = await readReplicaDocumentPage(fallbackStore, {}, null, 1, true);
    expect(docPage1?.documents.map((d) => d.id)).toEqual([pinnedClip.id]);
    expect(docPage1?.hasMore).toBe(true);
    const docPage2 = await readReplicaDocumentPage(fallbackStore, {}, docPage1?.nextCursor, 2, true);
    expect(docPage2?.documents.map((d) => d.id)).toEqual([triageUnreadDoc.id, tieDocA.id]);
    expect(docPage2?.hasMore).toBe(true);
  });

  test("readReplicaDocuments summaries strip invalid or zero readingMinutes and keep valid positive values", async () => {
    const backing = new MemoryReplicaStore("rep_docs_reading_minutes");
    const zeroDoc = makeDoc("doc_rm_zero", { readingMinutes: 0 });
    const negativeDoc = makeDoc("doc_rm_negative", { readingMinutes: -2 });
    const validDoc = makeDoc("doc_rm_valid", { readingMinutes: 7 });
    const sourceMetaDoc = makeDoc("doc_rm_source_meta", {
      readingMinutes: 0,
      sourceMeta: { readingMinutes: 5 },
    });
    await backing.applyEntriesMonotonic(
      [zeroDoc, negativeDoc, validDoc, sourceMetaDoc].map((doc) =>
        buildReplicaEntityRecord("document", doc.id, doc, {
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc.id,
          updatedAt: doc.updatedAt,
        }),
      ),
    );
    const summaries = await readReplicaDocuments(backing, {});
    const byId = new Map(summaries.map((summary) => [summary.id, summary]));
    expect(byId.get(zeroDoc.id)?.readingMinutes).toBeUndefined();
    expect(byId.get(negativeDoc.id)?.readingMinutes).toBeUndefined();
    expect("readingMinutes" in (byId.get(zeroDoc.id) ?? {})).toBe(false);
    expect(byId.get(validDoc.id)?.readingMinutes).toBe(7);
    expect(byId.get(sourceMetaDoc.id)?.readingMinutes).toBe(5);
  });

  test("readReplicaDocuments exercises SQLite AST fast-path vs full-scan boundaries", async () => {
    const db = new Database(":memory:");
    try {
      const store = new SqliteReplicaStore(createSqliteExecutor(db), "rep_docs_ast");
      const d1 = makeDoc("doc_ast_1", { kind: "clip", dailyDate: "2026-12-11", pinned: true, tags: ["Work"] });
      const d2 = makeDoc("doc_ast_2", { kind: "article", dailyDate: null, pinned: false, tags: [] });
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("document", d1.id, d1, {
          spaceId: d1.spaceId,
          scopeRootType: "document",
          scopeRootId: d1.id,
          updatedAt: d1.updatedAt,
        }),
        buildReplicaEntityRecord("document", d2.id, d2, {
          spaceId: d2.spaceId,
          scopeRootType: "document",
          scopeRootId: d2.id,
          updatedAt: d2.updatedAt,
        }),
      ]);

      const seenAsts: ObjectQueryAST[] = [];
      const origQuery = store.queryEntitiesByAst.bind(store);
      store.queryEntitiesByAst = (ast, scope) => {
        seenAsts.push(ast);
        return origQuery(ast, scope);
      };

      // limit=OBJECT_QUERY_MAX_LIMIT takes direct single-page AST path with filters
      seenAsts.length = 0;
      const direct = await readReplicaDocuments(store, {
        kind: "clip",
        dailyDate: "2026-12-11",
        pinned: true,
        limit: OBJECT_QUERY_MAX_LIMIT,
      });
      expect(direct.map((d) => d.id)).toEqual([d1.id]);
      expect(seenAsts).toHaveLength(1);
      expect(seenAsts[0]?.limit).toBe(OBJECT_QUERY_MAX_LIMIT);

      // limit=1 (exact >= 1 boundary) uses single direct page (1 queryEntitiesByAst call), omitting `filters` when none specified
      seenAsts.length = 0;
      const pageOne = await readReplicaDocuments(store, { limit: 1 });
      expect(pageOne.map((d) => d.id)).toEqual([d1.id]);
      expect(seenAsts).toHaveLength(1);
      expect("filters" in (seenAsts[0] ?? {})).toBe(false);

      // unreadOnly & q bypass direct fast-path even with limit=1 when pinned doc precedes unpinned match
      const dUnread = makeDoc("doc_ast_unread", {
        kind: "article",
        pinned: false,
        unreadAgentUpdate: true,
      });
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("document", dUnread.id, dUnread, {
          spaceId: dUnread.spaceId,
          scopeRootType: "document",
          scopeRootId: dUnread.id,
          updatedAt: dUnread.updatedAt,
        }),
      ]);
      expect((await readReplicaDocuments(store, { unreadOnly: true, limit: 1 })).map((d) => d.id)).toEqual([
        dUnread.id,
      ]);
      expect((await readReplicaDocuments(store, { q: "doc_ast_unread", limit: 1 })).map((d) => d.id)).toEqual([
        dUnread.id,
      ]);

      // limit=OBJECT_QUERY_MAX_LIMIT+1, unreadOnly, q, tag, or offset > 0 bypasses direct page
      seenAsts.length = 0;
      await readReplicaDocuments(store, { limit: OBJECT_QUERY_MAX_LIMIT + 1 });
      expect(seenAsts[0]?.limit).toBe(OBJECT_QUERY_MAX_LIMIT);

      seenAsts.length = 0;
      expect((await readReplicaDocuments(store, { tag: "#work", limit: 10 })).map((d) => d.id)).toEqual([
        d1.id,
      ]);
      expect(seenAsts[0]?.tagPrefixes).toEqual(["work"]);

      seenAsts.length = 0;
      await readReplicaDocuments(store, { q: "doc_ast", limit: 10 });
      expect(seenAsts[0]?.limit).toBe(10);
    } finally {
      db.close();
    }
  });

  test("readReplicaSpaces, readReplicaSavedViews, readReplicaTemplates, readReplicaDailyOutline, and readReplicaWorkspaceTags", async () => {
    const store = new MemoryReplicaStore("rep_misc_readers");

    const spaceA: Space = {
      id: asSpaceId("spc_sort_a"),
      workspaceId: WS_ID,
      parentId: null,
      slug: "a",
      name: "Space A",
      sortOrder: 1,
      archivedAt: null,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: FIXED_TEST_ISO,
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    };
    const spaceTieB: Space = { ...spaceA, id: asSpaceId("spc_sort_c"), name: "Space C" };
    const spaceTieEarlier: Space = {
      ...spaceA,
      id: asSpaceId("spc_sort_b"),
      name: "Space B",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const spaceArchived: Space = {
      ...spaceA,
      id: asSpaceId("spc_archived"),
      name: "Archived",
      sortOrder: 0,
      archivedAt: "2026-02-01T00:00:00.000Z",
    };
    const spaceEmptyArchived: Space = {
      ...spaceA,
      id: asSpaceId("spc_empty_arch"),
      name: "Empty Archived String",
      sortOrder: 2,
      archivedAt: "",
    };

    const view1: SavedView = {
      id: asSavedViewId("viw_2"),
      workspaceId: WS_ID,
      targetEntityType: "document",
      name: "View 2",
      filter: {},
      displayMode: "table",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: FIXED_TEST_ISO,
    };
    const viewTie: SavedView = { ...view1, id: asSavedViewId("viw_1"), name: "View 1" };

    const tplDefault: DocumentTemplate = {
      id: asTemplateId("tpl_z"),
      workspaceId: WS_ID,
      name: "Z Daily",
      kind: "outline",
      description: "",
      contentMarkdown: "",
      isDefaultDaily: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const tplA: DocumentTemplate = {
      ...tplDefault,
      id: asTemplateId("tpl_a"),
      name: "Alpha",
      kind: "article",
      isDefaultDaily: false,
    };
    const tplTieB: DocumentTemplate = { ...tplA, id: asTemplateId("tpl_b"), name: "Alpha" };

    const dailyTrashed = makeDoc("doc_daily_trashed", {
      kind: "outline",
      dailyDate: "2026-12-12",
      trashedAt: "2026-12-12T05:00:00.000Z",
    });
    const dailyArticle = makeDoc("doc_daily_article", {
      kind: "article",
      dailyDate: "2026-12-12",
      trashedAt: null,
    });
    const dailyOutline = makeDoc("doc_daily_outline", {
      kind: "outline",
      dailyDate: "2026-12-12",
      trashedAt: null,
      tags: ["daily", "shared"],
    });
    const hiddenTaggedDoc = makeDoc("doc_hidden_tag", {
      visibility: "system_hidden",
      tags: ["hidden-only"],
    });
    const node1: OutlineNode = {
      id: asOutlineNodeId("ond_1"),
      documentId: dailyOutline.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Item 1",
      contentText: "Item 1",
      checked: null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };
    const tagMetaShared: WorkspaceTagMeta = {
      workspaceId: WS_ID,
      tagKey: "shared",
      displayName: "Shared Label",
      color: "blue",
      icon: "star",
      description: "Shared desc",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    };
    const tagMetaZero: WorkspaceTagMeta = {
      ...tagMetaShared,
      tagKey: "unused-meta",
      displayName: "Unused Meta",
    };
    const entityTagActive: EntityTagRecord = {
      id: asEntityTagId("etg_shared_doc"),
      workspaceId: WS_ID,
      spaceId: SPC_A,
      entityType: "document",
      entityId: dailyOutline.id,
      tagKey: "shared",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const entityTagDeleted: EntityTagRecord = {
      ...entityTagActive,
      id: asEntityTagId("etg_deleted"),
      tagKey: "deleted-tag",
      deletedAt: FIXED_TEST_ISO,
    };

    await store.applyEntriesMonotonic([
      ...[spaceA, spaceTieB, spaceTieEarlier, spaceArchived, spaceEmptyArchived].map((s) =>
        buildReplicaEntityRecord("space", s.id, s, {
          spaceId: s.id,
          scopeRootType: "space",
          scopeRootId: s.id,
          updatedAt: s.updatedAt,
        }),
      ),
      buildReplicaEntityRecord(
        "document_template",
        "tpl_corrupt",
        { id: "tpl_corrupt", kind: "article" },
        { scopeRootType: "workspace", scopeRootId: WS_ID, updatedAt: FIXED_TEST_ISO },
      ),
      buildReplicaEntityRecord(
        "document",
        "doc_0_corrupt_daily",
        { id: "doc_0_corrupt_daily", dailyDate: "2026-12-12", trashedAt: null, kind: "outline" },
        { spaceId: SPC_A, scopeRootType: "document", scopeRootId: "doc_0_corrupt_daily", updatedAt: FIXED_TEST_ISO },
      ),
      ...[view1, viewTie].map((v) =>
        buildReplicaEntityRecord("saved_view", v.id, v, {
          scopeRootType: "workspace",
          scopeRootId: WS_ID,
          updatedAt: v.updatedAt,
        }),
      ),
      ...[tplTieB, tplA, tplDefault].map((t) =>
        buildReplicaEntityRecord("document_template", t.id, t, {
          scopeRootType: "workspace",
          scopeRootId: WS_ID,
          updatedAt: t.updatedAt,
        }),
      ),
      ...[dailyTrashed, dailyArticle, dailyOutline, hiddenTaggedDoc].map((d) =>
        buildReplicaEntityRecord("document", d.id, d, {
          spaceId: d.spaceId,
          scopeRootType: "document",
          scopeRootId: d.id,
          updatedAt: d.updatedAt,
        }),
      ),
      buildReplicaEntityRecord("outline_node", node1.id, node1, {
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: dailyOutline.id,
        updatedAt: node1.updatedAt,
      }),
      buildReplicaEntityRecord("workspace_tag", tagMetaShared.tagKey, tagMetaShared, {
        scopeRootType: "workspace",
        scopeRootId: WS_ID,
        updatedAt: tagMetaShared.updatedAt,
      }),
      buildReplicaEntityRecord("workspace_tag", tagMetaZero.tagKey, tagMetaZero, {
        scopeRootType: "workspace",
        scopeRootId: WS_ID,
        updatedAt: tagMetaZero.updatedAt,
      }),
      buildReplicaEntityRecord("entity_tag", entityTagActive.id, entityTagActive, {
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: dailyOutline.id,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("entity_tag", entityTagDeleted.id, entityTagDeleted, {
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: dailyOutline.id,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    expect((await readReplicaSpaces(store)).map((s) => s.id)).toEqual([
      spaceTieEarlier.id,
      spaceA.id,
      spaceTieB.id,
      spaceEmptyArchived.id,
    ]);
    expect((await readReplicaSpaces(store, { includeArchived: true })).map((s) => s.id)).toEqual([
      spaceArchived.id,
      spaceTieEarlier.id,
      spaceA.id,
      spaceTieB.id,
      spaceEmptyArchived.id,
    ]);

    expect((await readReplicaSavedViews(store)).map((v) => v.id)).toEqual([viewTie.id, view1.id]);

    expect((await readReplicaTemplates(store)).map((t) => t.id)).toEqual([
      tplDefault.id,
      tplA.id,
      tplTieB.id,
    ]);
    expect((await readReplicaTemplates(store, "article")).map((t) => t.id)).toEqual([
      tplA.id,
      tplTieB.id,
    ]);

    expect(await readReplicaDailyOutline(store, "2026-01-01")).toBeNull();
    const dailyRes = await readReplicaDailyOutline(store, "2026-12-12");
    expect(dailyRes?.document.id).toBe(dailyOutline.id);
    expect(dailyRes?.nodes.map((n) => n.id)).toEqual([node1.id]);

    // Tags: shared deduplicated across entity_tag + doc.tags (count=1), daily count=1, unused-meta count=0
    const tags = await readReplicaWorkspaceTags(store);
    expect(tags.map((t) => [t.tagKey, t.count, t.displayName])).toEqual([
      ["daily", 1, "daily"],
      ["shared", 1, "Shared Label"],
      ["unused-meta", 0, "Unused Meta"],
    ]);

    // Build entity monotonic metadata & optimistic=false preservation
    const built = buildReplicaEntityRecord(
      "document",
      dailyOutline.id,
      dailyOutline,
      {
        existing: {
          key: `document:${dailyOutline.id}`,
          entityType: "document",
          entityId: dailyOutline.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: dailyOutline.id,
          syncSeq: 42,
          version: 7,
          updatedAt: "2026-12-20T00:00:00.000Z",
          data: dailyOutline,
        },
        updatedAt: "2026-12-01T00:00:00.000Z",
        optimistic: false,
      },
    );
    expect(built.updatedAt).toBe("2026-12-20T00:00:00.000Z");
    expect(built.syncSeq).toBe(42);
    expect(built.version).toBe(7);
  });

  test("readReplicaDocumentPage accepts online server-scoped cursors while rejecting mismatched sort, domain, or tampered keys", async () => {
    const store = new MemoryReplicaStore("rep_doc_online_cursor");
    const d1 = makeDoc("doc_oc_1", { pinned: true, updatedAt: "2026-12-20T00:00:00.000Z" });
    const d2 = makeDoc("doc_oc_2", { pinned: false, updatedAt: "2026-12-19T00:00:00.000Z" });
    const d3 = makeDoc("doc_oc_3", { pinned: false, updatedAt: "2026-12-18T00:00:00.000Z" });
    await store.applyEntriesMonotonic(
      [d1, d2, d3].map((doc) =>
        buildReplicaEntityRecord("document", doc.id, doc, {
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc.id,
          updatedAt: doc.updatedAt,
        }),
      ),
    );

    const serverScopeHash = computeBoundCursorScopeHash({
      workspaceId: WS_ID,
      spaceIds: [SPC_A],
    });
    const serverRegularSort = [
      { field: "pinned", dir: "desc" as const },
      { field: "updated_at", dir: "desc" as const },
      { field: "id", dir: "asc" as const },
    ];
    const serverCursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: computeDocumentListFingerprint({
        scopeHash: serverScopeHash,
        sort: serverRegularSort,
      }),
      sort: serverRegularSort,
      key: [1, d1.updatedAt, d1.id],
    });
    const page2 = await readReplicaDocumentPage(store, {}, serverCursor, 1, true);
    expect(page2?.documents.map((d) => d.id)).toEqual([d2.id]);
    expect(page2?.hasMore).toBe(true);

    const assertValidationError = async (cursor: string) => {
      let thrown: unknown = null;
      try {
        await readReplicaDocumentPage(store, {}, cursor, 1, true);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { readonly code?: string }).code).toBe("VALIDATION_ERROR");
    };

    const trashCursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: computeDocumentListFingerprint({
        scopeHash: serverScopeHash,
        trashedOnly: true,
      }),
      sort: [
        { field: "trashed_at", dir: "desc" },
        { field: "id", dir: "asc" },
      ],
      key: ["2026-12-20T00:00:00.000Z", d1.id],
    });
    await assertValidationError(trashCursor);

    const wrongDomainCursor = encodeBoundCursor({
      domain: "tasks",
      fingerprint: computeDocumentListFingerprint({ scopeHash: serverScopeHash }),
      sort: serverRegularSort,
      key: [1, d1.updatedAt, d1.id],
    });
    await assertValidationError(wrongDomainCursor);

    const badKeyTypeCursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: computeDocumentListFingerprint({ scopeHash: serverScopeHash }),
      sort: serverRegularSort,
      key: [2, d1.updatedAt, d1.id],
    });
    await assertValidationError(badKeyTypeCursor);

    await assertValidationError("not-valid-base64!!!");
  });

  test("replica-document-readers normalizes missing markdown/excerpt and filters/sorts outline snapshots", async () => {
    const rawWithoutMarkdown = {
      ...makeDoc("doc_norm", { excerpt: "" }),
      contentMarkdown: undefined as unknown as string,
      contentText: undefined as unknown as string,
    };
    expect(normalizeStoredDocument(rawWithoutMarkdown)).toMatchObject({
      contentMarkdown: "",
      contentText: "",
      excerpt: "",
    });
    expect(normalizeStoredDocument(makeDoc("doc_norm_exp", { excerpt: "Explicit" })).excerpt).toBe(
      "Explicit",
    );
    expect(
      normalizeStoredDocument(makeDoc("doc_norm_fb", { excerpt: "", contentMarkdown: "Fallback body" }))
        .excerpt,
    ).toBe("Fallback body");

    const store = new MemoryReplicaStore("rep_outline_readers");
    const docId = asDocumentId("doc_ol_r");
    const otherDocId = asDocumentId("doc_ol_other");
    const mkNode = (id: string, targetDocId: typeof docId, orderKey: string, deletedAt: string | null): OutlineNode => ({
      id: asOutlineNodeId(id),
      documentId: targetDocId,
      parentNodeId: null,
      orderKey,
      contentMarkdown: id,
      contentText: id,
      checked: null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    });
    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("outline_node", "ond_b", mkNode("ond_b", docId, "a1", null), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 0 },
      { ...buildReplicaEntityRecord("outline_node", "ond_a2", mkNode("ond_a2", docId, "a0", null), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 0 },
      { ...buildReplicaEntityRecord("outline_node", "ond_a1", mkNode("ond_a1", docId, "a0", null), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 0 },
      { ...buildReplicaEntityRecord("outline_node", "ond_del", mkNode("ond_del", docId, "a2", FIXED_TEST_ISO), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 0 },
      { ...buildReplicaEntityRecord("outline_node", "ond_wrong_doc", mkNode("ond_wrong_doc", otherDocId, "a3", null), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 0 },
    ]);

    expect((await readReplicaOutlineNodes(store, docId)).map((n) => n.id)).toEqual([
      asOutlineNodeId("ond_a1"),
      asOutlineNodeId("ond_a2"),
      asOutlineNodeId("ond_b"),
    ]);
    const unauthSnap = await readReplicaOutlineSnapshot(store, docId, 0);
    expect(unauthSnap.serverAuthoritative).toBe(false);
    expect(unauthSnap.nodes.map((n) => n.id)).toEqual([
      asOutlineNodeId("ond_a1"),
      asOutlineNodeId("ond_a2"),
      asOutlineNodeId("ond_b"),
    ]);

    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("outline_node", "ond_auth", mkNode("ond_auth", docId, "a4", null), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
    ]);
    const authSnap = await readReplicaOutlineSnapshot(store, docId, 0);
    expect(authSnap.serverAuthoritative).toBe(true);
    expect(authSnap.nodes.map((n) => n.id)).toContain(asOutlineNodeId("ond_auth"));
  });

  test("F-P2-10 readReplicaDocumentPage pushes dynamic sortBy/sortDir (ASCII fold, codepoint, space) and rejects cross-sort cursors", async () => {
    const store = new MemoryReplicaStore("rep_doc_dynamic_sort");
    const spaceAlpha: Space = {
      id: SPC_A,
      workspaceId: WS_ID,
      parentId: null,
      slug: "alpha",
      name: "Alpha Space",
      sortOrder: 0,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    };
    const spaceZeta: Space = { ...spaceAlpha, id: SPC_B, slug: "zeta", name: "Zeta Space" };
    const docs = [
      makeDoc("doc_s_emoji", { title: "🚀Rocket", spaceId: SPC_B }),
      makeDoc("doc_s_pua", { title: "\uE000PUA", spaceId: SPC_B }),
      makeDoc("doc_s_elower", { title: "élan", spaceId: SPC_A }),
      makeDoc("doc_s_eupper", { title: "Éclair", spaceId: SPC_B }),
      makeDoc("doc_s_b", { title: "Banana", spaceId: SPC_A }),
      makeDoc("doc_s_a", { title: "apple", spaceId: SPC_B }),
      makeDoc("doc_s_empty", { title: "", spaceId: SPC_A }),
    ];
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", spaceAlpha.id, spaceAlpha, { spaceId: spaceAlpha.id, scopeRootType: "space", scopeRootId: spaceAlpha.id, updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord("space", spaceZeta.id, spaceZeta, { spaceId: spaceZeta.id, scopeRootType: "space", scopeRootId: spaceZeta.id, updatedAt: FIXED_TEST_ISO }),
      ...docs.map((doc) =>
        buildReplicaEntityRecord("document", doc.id, doc, { spaceId: doc.spaceId, scopeRootType: "document", scopeRootId: doc.id, updatedAt: doc.updatedAt }),
      ),
    ]);

    const p1 = await readReplicaDocumentPage(store, { sortBy: "title", sortDir: "asc" }, null, 4, true);
    const p2 = await readReplicaDocumentPage(store, { sortBy: "title", sortDir: "asc" }, p1?.nextCursor, 4, true);
    expect([...(p1?.documents ?? []), ...(p2?.documents ?? [])].map((d) => d.id)).toEqual([
      asDocumentId("doc_s_empty"),
      asDocumentId("doc_s_a"),
      asDocumentId("doc_s_b"),
      asDocumentId("doc_s_eupper"),
      asDocumentId("doc_s_elower"),
      asDocumentId("doc_s_pua"),
      asDocumentId("doc_s_emoji"),
    ]);

    let crossErr: unknown = null;
    try {
      await readReplicaDocumentPage(store, { sortBy: "space", sortDir: "desc" }, p1?.nextCursor, 4, true);
    } catch (err) {
      crossErr = err;
    }
    expect(crossErr).toBeInstanceOf(Error);
    expect((crossErr as { readonly code?: string }).code).toBe("VALIDATION_ERROR");

    const bySpace = await readReplicaDocumentPage(store, { sortBy: "space", sortDir: "asc" }, null, 10, true);
    expect(bySpace?.documents.slice(0, 3).every((d) => d.spaceId === SPC_A)).toBe(true);
    expect(bySpace?.documents.slice(3).every((d) => d.spaceId === SPC_B)).toBe(true);
  });
});
