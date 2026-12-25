import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, InkadeError } from "@inkade/core";
import { withTestDb } from "../../../test-helpers/sqlite-harness.ts";
import type { SqliteRepoContext } from "../helpers/common.ts";
import { SqliteTransactionRunner } from "../transaction.ts";
import { createSpaceOps } from "./workspace-auth/space-ops.ts";
import { DocumentOps } from "./prose-tree/document-ops.ts";

function makeCtx(env: {
  readonly sqlite: SqliteRepoContext["sqlite"];
  readonly db: SqliteRepoContext["db"];
}): SqliteRepoContext {
  return {
    sqlite: env.sqlite,
    db: env.db,
    tx: new SqliteTransactionRunner(env.sqlite),
  };
}

async function expectErrorCode(
  promise: Promise<unknown>,
  code: InkadeError["code"],
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected InkadeError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(InkadeError);
    expect((err as InkadeError).code).toBe(code);
  }
}

describe("stores mutation hardening", () => {
  test("space-ops: asymmetric archived subtree, open vs canceled tasks, guidanceDocId validation, parentId update, and isSpaceEmpty", async () => {
    await withTestDb(async (env) => {
      const ctx = makeCtx(env);
      const ops = createSpaceOps(ctx);
      const wsId = env.workspace.id;

      // 1. L428: isSpaceEmpty returns true for empty existing space, false for missing space.
      const emptySpace = await ops.createSpace(wsId, { name: "Empty Space" });
      expect(await ops.isSpaceEmpty(wsId, emptySpace.id)).toBe(true);
      expect(await ops.isSpaceEmpty(wsId, asSpaceId("spc_missing_empty_check"))).toBe(false);

      // 2. L375: invalid guidanceDocId on updateSpace is rejected.
      await expectErrorCode(
        ops.updateSpace(wsId, emptySpace.id, {
          guidanceDocId: asDocumentId("doc_nonexistent_guidance"),
        }),
        "NOT_FOUND",
      );

      // 3. L384: parentId updates when provided and persists when omitted.
      const parentA = await ops.createSpace(wsId, { name: "Parent A" });
      const parentB = await ops.createSpace(wsId, { name: "Parent B" });
      const child = await ops.createSpace(wsId, { name: "Movable Child", parentId: parentA.id });
      const renamedOnly = await ops.updateSpace(wsId, child.id, { name: "Movable Child Renamed" });
      expect(renamedOnly.parentId).toBe(parentA.id);
      const moved = await ops.updateSpace(wsId, child.id, { parentId: parentB.id });
      expect(moved.parentId).toBe(parentB.id);
      const detached = await ops.updateSpace(wsId, child.id, { parentId: null });
      expect(detached.parentId).toBeNull();

      // 4. L104: active child has 2 docs, archived child has 1 doc (asymmetric so !== vs === is caught).
      const root = await ops.createSpace(wsId, { name: "Summary Root" });
      const activeChild = await ops.createSpace(wsId, { name: "Active Child", parentId: root.id });
      const archivedChild = await ops.createSpace(wsId, { name: "Archived Child", parentId: root.id });
      await ops.archiveSpace(wsId, archivedChild.id);

      await env.kernel.proseTree.createDocument(wsId, {
        spaceId: root.id,
        kind: "article",
        title: "Root Doc",
        contentMarkdown: "r",
      });
      await env.kernel.proseTree.createDocument(wsId, {
        spaceId: activeChild.id,
        kind: "article",
        title: "Active Doc 1",
        contentMarkdown: "a1",
      });
      await env.kernel.proseTree.createDocument(wsId, {
        spaceId: activeChild.id,
        kind: "article",
        title: "Active Doc 2",
        contentMarkdown: "a2",
      });
      await env.kernel.proseTree.createDocument(wsId, {
        spaceId: archivedChild.id,
        kind: "article",
        title: "Archived Doc",
        contentMarkdown: "x",
      });

      // 5. L174: openTaskCount includes active tasks, excludes completed & canceled tasks.
      const states = await env.kernel.work.listWorkflowStates(wsId);
      const openState = states.find((s) => s.category === "unstarted" || s.category === "backlog");
      const completedState = states.find((s) => s.category === "completed");
      const canceledState = states.find((s) => s.category === "canceled");
      expect(openState).toBeDefined();
      expect(completedState).toBeDefined();
      expect(canceledState).toBeDefined();

      await env.kernel.work.createTask(wsId, {
        spaceId: root.id,
        title: "Open Task 1",
        statusId: openState!.id,
      });
      await env.kernel.work.createTask(wsId, {
        spaceId: root.id,
        title: "Open Task 2",
        statusId: openState!.id,
      });
      await env.kernel.work.createTask(wsId, {
        spaceId: root.id,
        title: "Done Task",
        statusId: completedState!.id,
      });
      await env.kernel.work.createTask(wsId, {
        spaceId: root.id,
        title: "Canceled Task",
        statusId: canceledState!.id,
      });

      const summary = await ops.getSpaceSummary(wsId, root.id);
      expect(summary.documentCount).toBe(3);
      expect(summary.directDocumentCount).toBe(1);
      expect(summary.openTaskCount).toBe(2);
      expect(summary.completedTaskCount).toBe(1);

      // Task-only space is not empty.
      const taskOnlySpace = await ops.createSpace(wsId, { name: "Task Only" });
      await env.kernel.work.createTask(wsId, {
        spaceId: taskOnlySpace.id,
        title: "Blocking Task",
        statusId: openState!.id,
      });
      expect(await ops.isSpaceEmpty(wsId, taskOnlySpace.id)).toBe(false);
      expect(await ops.deleteSpaceIfEmpty(wsId, taskOnlySpace.id)).toBe(false);
    });
  });

  test("document-ops: list limit, sortBy space join, freshness meta, slug spaceId filter, guidance unbind, and restore timestamp orphan guard", async () => {
    await withTestDb(async (env) => {
      const ctx = makeCtx(env);
      const docOps = new DocumentOps(ctx);
      const spaceOps = createSpaceOps(ctx);
      const wsId = env.workspace.id;

      const spaceAlpha = await spaceOps.createSpace(wsId, { name: "Alpha Space" });
      const spaceZeta = await spaceOps.createSpace(wsId, { name: "Zeta Space" });

      const docA = await docOps.createDocument(wsId, {
        spaceId: spaceAlpha.id,
        kind: "article",
        title: "Doc Alpha",
        slug: "shared-slug",
        contentMarkdown: "alpha body",
        tags: ["tag-a"],
      });
      const docZ = await docOps.createDocument(wsId, {
        spaceId: spaceZeta.id,
        kind: "article",
        title: "Doc Zeta",
        slug: "shared-slug",
        contentMarkdown: "zeta body",
      });
      await docOps.createDocument(wsId, {
        spaceId: spaceAlpha.id,
        kind: "article",
        title: "Third Doc",
        contentMarkdown: "third",
      });

      // 1. L95: limit !== null actually restricts returned summary rows.
      const limited = await docOps.listDocumentSummaries(wsId, { limit: 1 });
      expect(limited).toHaveLength(1);

      // 2. L128: sortBy "space" joins spaces and orders by space name.
      const sorted = await docOps.listDocuments(wsId, { sortBy: "space", sortDir: "asc" });
      const orderedSpaceIds = sorted.map((d) => d.spaceId);
      expect(orderedSpaceIds.indexOf(spaceAlpha.id)).toBeLessThan(
        orderedSpaceIds.lastIndexOf(spaceZeta.id),
      );

      // 3. L209: getDocumentIndexFreshnessMeta returns metadata for existing doc, null for missing.
      const meta = await docOps.getDocumentIndexFreshnessMeta(wsId, docA.id);
      expect(meta?.id).toBe(docA.id);
      expect(meta?.spaceId).toBe(spaceAlpha.id);
      expect(meta?.tags).toEqual(["tag-a"]);
      expect(await docOps.getDocumentIndexFreshnessMeta(wsId, asDocumentId("doc_missing_meta"))).toBeNull();

      // 4. L262: findActiveDocumentsBySlug respects options.spaceId.
      const alphaOnly = await docOps.findActiveDocumentsBySlug(wsId, "shared-slug", {
        spaceId: spaceAlpha.id,
      });
      expect(alphaOnly.map((d) => d.id)).toEqual([docA.id]);
      expect(alphaOnly.map((d) => d.id)).not.toContain(docZ.id);

      // 5. L332: updating a guidance doc while keeping ownerAttestedHash preserves binding; clearing hash unbinds.
      const attestedDoc = await docOps.attestDocumentOwner(wsId, docA.id, {
        attestedBy: env.workspace.ownerUserId,
        attestedAt: "2026-12-01T00:00:00.000Z",
      });
      expect(attestedDoc.ownerAttestedHash).not.toBeNull();
      await spaceOps.updateSpace(wsId, spaceAlpha.id, { guidanceDocId: docA.id });
      await docOps.updateDocument(wsId, docA.id, { pinned: true });
      expect((await spaceOps.getSpaceById(wsId, spaceAlpha.id))?.guidanceDocId).toBe(docA.id);
      await docOps.updateDocument(
        wsId,
        docA.id,
        { contentMarkdown: "alpha body modified" },
        { ownerAttestedHash: null },
      );
      expect((await spaceOps.getSpaceById(wsId, spaceAlpha.id))?.guidanceDocId).toBeNull();

      // 6. L393 & L418: restoreDocumentCreatedAt / UpdatedAt throw NOT_FOUND if objects root is missing.
      const origTs = "2025-01-02T03:04:05.000Z";
      await docOps.restoreDocumentCreatedAt(wsId, docZ.id, origTs);
      await docOps.restoreDocumentUpdatedAt(wsId, docZ.id, origTs);
      env.sqlite.exec("PRAGMA foreign_keys = OFF");
      try {
        env.sqlite
          .query("DELETE FROM objects WHERE id = ? AND type_id = 'document' AND workspace_id = ?")
          .run(docZ.id, wsId);
        await expectErrorCode(
          docOps.restoreDocumentCreatedAt(wsId, docZ.id, origTs),
          "NOT_FOUND",
        );
        await expectErrorCode(
          docOps.restoreDocumentUpdatedAt(wsId, docZ.id, origTs),
          "NOT_FOUND",
        );
      } finally {
        env.sqlite.exec("PRAGMA foreign_keys = ON");
      }
    });
  });
});
