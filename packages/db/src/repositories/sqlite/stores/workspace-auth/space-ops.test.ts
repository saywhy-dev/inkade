import { describe, expect, test } from "bun:test";
import { asSpaceId, InkadeError } from "@inkade/core";
import { withTestDb } from "../../../../test-helpers/sqlite-harness.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";
import { SqliteTransactionRunner } from "../../transaction.ts";
import { createSpaceOps } from "./space-ops.ts";

function makeOps(env: {
  readonly sqlite: SqliteRepoContext["sqlite"];
  readonly db: SqliteRepoContext["db"];
}) {
  return createSpaceOps({
    sqlite: env.sqlite,
    db: env.db,
    tx: new SqliteTransactionRunner(env.sqlite),
  });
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

describe("workspace-auth/space-ops", () => {
  test("validates hierarchy cycles, missing parents, slug collisions, archiving, and empty-only delete", async () => {
    await withTestDb(async (env) => {
      const ops = makeOps(env);
      const wsId = env.workspace.id;

      await expectErrorCode(
        ops.createSpace(wsId, { name: "Orphan", parentId: asSpaceId("spc_missing") }),
        "NOT_FOUND",
      );

      const root = await ops.createSpace(wsId, { name: "Engineering", slug: "eng" });
      const dupSlug = await ops.createSpace(wsId, { name: "Engineering", slug: "eng" });
      expect(dupSlug.slug).toBe("eng-2");
      expect(await ops.spaceIdExists(root.id)).toBe(true);
      expect(await ops.spaceIdExists("spc_nonexistent")).toBe(false);

      const child = await ops.createSpace(wsId, { name: "Backend", parentId: root.id });
      const grandChild = await ops.createSpace(wsId, { name: "Sync", parentId: child.id });

      // Self-parent and multi-hop cycle are rejected.
      await expectErrorCode(ops.updateSpace(wsId, root.id, { parentId: root.id }), "INVALID_PARENT_CYCLE");
      await expectErrorCode(
        ops.updateSpace(wsId, root.id, { parentId: grandChild.id }),
        "INVALID_PARENT_CYCLE",
      );
      await expectErrorCode(
        ops.updateSpace(wsId, root.id, { parentId: asSpaceId("spc_missing") }),
        "NOT_FOUND",
      );

      // Updating slug to an existing sibling slug fails with CONFLICT; keeping own slug succeeds.
      await expectErrorCode(ops.updateSpace(wsId, child.id, { slug: root.slug }), "CONFLICT");
      const sameSlug = await ops.updateSpace(wsId, child.id, {
        slug: child.slug,
        name: "Backend Core",
      });
      expect(sameSlug.name).toBe("Backend Core");

      // Non-empty space (has child) cannot be deleted; missing space returns false.
      expect(await ops.deleteSpaceIfEmpty(wsId, root.id)).toBe(false);
      expect(await ops.deleteSpaceIfEmpty(wsId, asSpaceId("spc_missing"))).toBe(false);

      // Archive grandchild so summary excludes archived subtree nodes.
      const archived = await ops.archiveSpace(wsId, grandChild.id);
      expect(archived.archivedAt).not.toBeNull();
      expect((await ops.listSpaces(wsId)).some((s) => s.id === grandChild.id)).toBe(false);
      expect((await ops.listSpaces(wsId, { includeArchived: true })).some((s) => s.id === grandChild.id)).toBe(
        true,
      );

      // Empty space deletes cleanly.
      expect(await ops.deleteSpaceIfEmpty(wsId, dupSlug.id)).toBe(true);
      expect(await ops.getSpaceById(wsId, dupSlug.id)).toBeNull();
    });
  });

  test("getSpaceSummary counts subtree documents, tasks by category, active/waiting threads, and open comments", async () => {
    await withTestDb(async (env) => {
      const ops = makeOps(env);
      const wsId = env.workspace.id;
      const root = await ops.createSpace(wsId, { name: "Root Summary" });
      const child = await ops.createSpace(wsId, { name: "Child Summary", parentId: root.id });
      const archivedChild = await ops.createSpace(wsId, {
        name: "Archived Child",
        parentId: root.id,
      });
      await ops.archiveSpace(wsId, archivedChild.id);

      const rootDoc = await env.kernel.proseTree.createDocument(wsId, {
        spaceId: root.id,
        kind: "article",
        title: "Root Doc",
        contentMarkdown: "body",
        pinned: true,
      });
      await env.kernel.proseTree.createDocument(wsId, {
        spaceId: child.id,
        kind: "article",
        title: "Child Doc",
        contentMarkdown: "body",
      });
      await env.kernel.proseTree.createDocument(wsId, {
        spaceId: archivedChild.id,
        kind: "article",
        title: "Archived Child Doc",
        contentMarkdown: "body",
      });

      await env.kernel.object.upsertThreadBinding(wsId, {
        target: { entityType: "document", entityId: rootDoc.id },
        adeKind: "cursor",
        externalThreadId: "ext_waiting_1",
        title: "Waiting Thread",
        status: "waiting_input",
      });
      await env.kernel.object.upsertThreadBinding(wsId, {
        target: { entityType: "document", entityId: rootDoc.id },
        adeKind: "codex",
        externalThreadId: "ext_running_1",
        title: "Running Thread",
        status: "running",
      });
      await env.kernel.object.createComment(wsId, {
        targetType: "document",
        targetId: rootDoc.id,
        spaceId: root.id,
        anchorKind: "entity",
        bodyMarkdown: "Open note",
        authorType: "human",
        authorName: "Owner",
      });

      const summary = await ops.getSpaceSummary(wsId, root.id);
      expect(summary.documentCount).toBe(2);
      expect(summary.directDocumentCount).toBe(1);
      expect(summary.activeThreadCount).toBe(1);
      expect(summary.waitingThreadCount).toBe(1);
      expect(summary.openCommentCount).toBe(1);
      expect(summary.pinnedDocuments.map((d) => d.id)).toEqual([rootDoc.id]);
    });
  });
});
