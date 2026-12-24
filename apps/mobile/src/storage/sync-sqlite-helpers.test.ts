import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
} from "@inkade/core";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import {
  formatSyncDeadLetterAsMarkdown,
  queryMobileOfflineSearch,
} from "./sync-sqlite-helpers.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
} from "./sync-sqlite-store.ts";

function makeDeadLetter(op: DeadLetterRecord["op"]): DeadLetterRecord {
  return {
    mutationId: "mut_test_1",
    clientId: "cli_test_1",
    clientSeq: 1,
    partitionKey: "doc:doc_test_1",
    dependsOn: [],
    op,
    errorCode: "CONFLICT",
    errorMessage: "Version mismatch",
    failedAt: "2026-12-09T12:00:00.000Z",
    retryable: false,
  };
}

describe("@inkade/mobile sync-sqlite-helpers dead-letter formatter", () => {
  test("formats object.upsert(document), prose.patch (inline & blob), daily.append, outline.batch, and fallback ops", () => {
    const createMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_c1"),
        payload: {
          title: "Offline Draft",
          kind: "article",
          spaceId: asSpaceId("spc_inbox"),
          tags: ["work", "draft"],
          sourceUrl: "https://example.com/post",
          contentMarkdown: "Hello offline world",
        },
      }),
    );
    expect(createMd).toContain("# Offline Draft");
    expect(createMd).toContain("- Tags: #work #draft");
    expect(createMd).toContain("- Source: https://example.com/post");
    expect(createMd).toContain("Hello offline world");

    const updateInlineMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "prose.patch",
        documentId: asDocumentId("doc_u1"),
        baseVersion: 4,
        baseContentSha256: "b".repeat(64),
        contentMarkdown: "Updated body",
        contentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
      }),
    );
    expect(updateInlineMd).toContain("- Base Version: v4");
    expect(updateInlineMd).toContain("Updated body");

    const updateBlobMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "prose.patch",
        documentId: asDocumentId("doc_u2"),
        baseVersion: 5,
        baseContentSha256: "b".repeat(64),
        contentBlobSha256: "abc123def456",
        contentSha256: "abc123def456",
        referencedAttachmentIds: [],
      }),
    );
    expect(updateBlobMd).toContain("sha256: abc123def456");

    const dailyMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "daily.append",
        entityId: "daily:2026-12-09",
        date: "2026-12-09",
        nodeId: asOutlineNodeId("nod_d1"),
        input: { contentMarkdown: "- Captured thought" },
      }),
    );
    expect(dailyMd).toContain("# Daily 2026-12-09");
    expect(dailyMd).toContain("- Captured thought");

    const outlineMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "outline.batch",
        entityId: asDocumentId("doc_o1"),
        operations: [
          { op: "update", nodeId: asOutlineNodeId("nod_1"), contentMarkdown: "Node Alpha" },
          { op: "delete", nodeId: asOutlineNodeId("nod_2") },
        ],
      }),
    );
    expect(outlineMd).toContain("- [update] Node Alpha");
    expect(outlineMd).toContain("- [delete]");

    const fallbackMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "object.lifecycle",
        entityType: "space",
        entityId: asSpaceId("spc_del"),
        transition: "delete",
      }),
    );
    expect(fallbackMd).toContain("# Sync Mutation (delete:space)");
    expect(fallbackMd).toContain("```json");

    const docBlobUpsertMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_blob_1"),
        payload: {
          title: "",
          kind: "clip",
          spaceId: asSpaceId("spc_inbox"),
          contentBlobSha256: "d".repeat(64),
        },
      }),
    );
    expect(docBlobUpsertMd).toContain("# doc_blob_1");
    expect(docBlobUpsertMd).toContain(`Oversize body stored in local blob (sha256: ${"d".repeat(64)}).`);

    const taskUpsertMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "object.upsert",
        entityType: "task",
        entityId: asTaskId("tsk_dl_1"),
        payload: {
          spaceId: asSpaceId("spc_inbox"),
          title: "Offline Task",
          descriptionMarkdown: "Task markdown details",
        },
      }),
    );
    expect(taskUpsertMd).toContain("# Offline Task");
    expect(taskUpsertMd).toContain("- Task ID: tsk_dl_1");
    expect(taskUpsertMd).toContain("Task markdown details");

    const customUpsertMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "object.upsert",
        entityType: "custom:note",
        entityId: asObjectId("obj_dl_1"),
        payload: {
          spaceId: asSpaceId("spc_inbox"),
          title: "Custom Object",
        },
      }),
    );
    expect(customUpsertMd).toContain("# Sync Mutation (object.upsert:custom:note)");
    expect(customUpsertMd).toContain("```json");

    const patchMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_dl_2"),
        patch: { title: "Updated Offline Task" },
      }),
    );
    expect(patchMd).toContain("# Patch task (tsk_dl_2)");
    expect(patchMd).toContain("- Entity ID: tsk_dl_2");
    expect(patchMd).toContain("Updated Offline Task");

    const commentCreateMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId("cmt_dl_1"),
        targetType: "document",
        targetId: "doc_target_1",
        input: {
          targetType: "document",
          targetId: "doc_target_1",
          anchorKind: "text_quote",
          anchor: { quote: "Selected passage" },
          bodyMarkdown: "Review comment body",
        },
      }),
    );
    expect(commentCreateMd).toContain("# Comment (cmt_dl_1)");
    expect(commentCreateMd).toContain("- Target: document:doc_target_1");
    expect(commentCreateMd).toContain("> Selected passage");
    expect(commentCreateMd).toContain("Review comment body");

    const linkFallbackMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "relation.mutate",
        relation: "entity_link",
        action: "create",
        entityId: asLinkId("lnk_dl_1"),
        input: {
          srcType: "task",
          srcId: "tsk_dl_1",
          dstType: "document",
          dstId: "doc_target_1",
          relationKind: "derived_from",
        },
      }),
    );
    expect(linkFallbackMd).toContain("# Sync Mutation (entity_link.create)");
    expect(linkFallbackMd).toContain("```json");
  });

  test("queryMobileOfflineSearch handles empty misses, outline kind, contentText excerpt truncation, and fallback kinds", async () => {
    using db = new Database(":memory:");
    const target: ExpoSqliteStatementTarget = {
      execAsync: (sql) => {
        db.exec(sql);
        return Promise.resolve();
      },
      runAsync: (sql, params) => {
        const stmt = db.prepare(sql);
        try {
          const res = stmt.run(...params);
          return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
        } finally {
          stmt.finalize();
        }
      },
      getFirstAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) => {
        const stmt = db.prepare(sql);
        try {
          return Promise.resolve((stmt.get(...params) as T | undefined) ?? null);
        } finally {
          stmt.finalize();
        }
      },
      getAllAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) => {
        const stmt = db.prepare(sql);
        try {
          return Promise.resolve(stmt.all(...params) as T[]);
        } finally {
          stmt.finalize();
        }
      },
    };
    const expoDb: ExpoSqliteDatabaseLike = {
      ...target,
      async withExclusiveTransactionAsync(task) {
        db.exec("BEGIN IMMEDIATE");
        try {
          await task(target);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
    };
    const executor = createExpoSqliteExecutor(expoDb);
    await ensureSqliteSyncSchema(executor);
    const stores = createMobileSharedSyncStores(executor, "ns_helpers_search");

    expect(await queryMobileOfflineSearch(stores, "noSuchTermXYZ")).toEqual([]);

    const longBody = "ExcerptOnlyToken " + "x".repeat(260);
    const nodeId = asOutlineNodeId("nod_helper_outline");
    const outlineId = asDocumentId("doc_helper_outline");
    const fallbackId = asDocumentId("doc_helper_fallback");
    const nowIso = "2026-12-09T12:00:00.000Z";
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${outlineId}`,
        entityType: "document",
        entityId: outlineId,
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: outlineId,
        syncSeq: 1,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: outlineId,
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          kind: "outline",
          title: "Outline Helper Hit",
          slug: "outline-helper-hit",
          contentText: longBody,
          tags: ["alpha", 123],
        },
      },
      {
        key: `document:${fallbackId}`,
        entityType: "document",
        entityId: fallbackId,
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: fallbackId,
        syncSeq: 2,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: fallbackId,
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          kind: "legacy_unknown",
          title: "Fallback Helper Hit",
          slug: "fallback-helper-hit",
          contentText: "HelperMatchToken fallback kind",
          tags: "not-an-array",
        },
      },
    ]);

    // Outline FTS reads live nodes, while the enriched excerpt comes from the parent.
    expect(await queryMobileOfflineSearch(stores, "ExcerptOnlyToken")).toEqual([]);
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `outline_node:${nodeId}`,
        entityType: "outline_node",
        entityId: nodeId,
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: outlineId,
        syncSeq: 3,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: nodeId,
          documentId: outlineId,
          orderKey: "a0",
          contentText: "HelperMatchToken on a live node",
          deletedAt: null,
        },
      },
    ]);
    let getEntityCalls = 0;
    let enrichedSearchCalls = 0;
    const origGetEntity = stores.replicaStore.getEntity.bind(stores.replicaStore);
    const origSearchEnriched = stores.searchIndex.searchEnriched.bind(stores.searchIndex);
    stores.replicaStore.getEntity = async (...args) => {
      getEntityCalls += 1;
      return origGetEntity(...args);
    };
    stores.searchIndex.searchEnriched = async (...args) => {
      enrichedSearchCalls += 1;
      return origSearchEnriched(...args);
    };

    const hits = await queryMobileOfflineSearch(stores, "HelperMatchToken");
    const outlineHit = hits.find((h) => h.id === outlineId);
    expect(outlineHit?.kind).toBe("outline");
    expect(outlineHit?.excerpt).toBe(longBody.slice(0, 240));
    expect(outlineHit?.tags).toEqual(["alpha"]);

    const fallbackHit = hits.find((h) => h.id === fallbackId);
    expect(fallbackHit?.kind).toBe("article");
    expect(fallbackHit?.tags).toEqual([]);
    expect(enrichedSearchCalls).toBe(1);
    expect(getEntityCalls).toBe(0);
  });

  test("truncates oversize dead-letter exports safely without splitting UTF-16 surrogate pairs", () => {
    const hugeBody = "😀".repeat(40_000);
    const rendered = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        op: "prose.patch",
        documentId: asDocumentId("doc_big"),
        baseVersion: 1,
        baseContentSha256: "b".repeat(64),
        contentMarkdown: hugeBody,
        contentSha256: "sha256_big",
        referencedAttachmentIds: [],
      }),
    );
    expect(rendered).toContain("truncated at");
    expect(rendered.length).toBeLessThan(65_000);
    // Verify no lone high surrogate at the truncation cut boundary
    const cutIdx = rendered.indexOf("\n\n> [truncated at");
    expect(cutIdx).toBeGreaterThan(0);
    const charBeforeCut = rendered.charCodeAt(cutIdx - 1);
    expect(charBeforeCut < 0xd800 || charBeforeCut > 0xdbff).toBe(true);
  });
});
