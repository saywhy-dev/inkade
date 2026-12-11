import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asUserId,
  asWorkspaceId,
  type SavedViewFilter,
  type WorkspaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { workspaces } from "../../schema/sqlite.ts";
import { createSqliteDocumentRepo } from "./document.repo.ts";
import { createSqliteEntityCommentRepo } from "./entity-comment.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteOutlineRepo } from "./outline.repo.ts";
import { createSqliteSavedViewRepo } from "./saved-view.repo.ts";
import { createSqliteSpaceRepo } from "./space.repo.ts";
import { createSqliteSyncRepo } from "./sync.repo.ts";
import { createSqliteTagRepo } from "./tag.repo.ts";
import { createSqliteTaskRepo } from "./task.repo.ts";
import { createSqliteThreadBindingRepo } from "./thread-binding.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const tempDirs: string[] = [];

function createTestEnv(wsId: WorkspaceId, slug: string, name: string) {
  const dir = mkdtempSync(join(tmpdir(), "inkade-wave0-db-"));
  tempDirs.push(dir);
  const { sqlite, db } = createSqliteDatabase(join(dir, "test.db"));
  const ctx: SqliteRepoContext = {
    sqlite,
    db,
    tx: new SqliteTransactionRunner(sqlite),
  };
  const ts = "2026-12-11T00:00:00.000Z";
  db.insert(workspaces)
    .values({
      id: wsId,
      slug,
      name,
      ownerUserId: asUserId("usr_1"),
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  return {
    sqlite,
    db,
    wsId,
    spaceRepo: createSqliteSpaceRepo(ctx),
    docRepo: createSqliteDocumentRepo(ctx),
    outlineRepo: createSqliteOutlineRepo(ctx),
    taskRepo: createSqliteTaskRepo(ctx),
    savedViewRepo: createSqliteSavedViewRepo(ctx),
    threadBindingRepo: createSqliteThreadBindingRepo(ctx),
    entityCommentRepo: createSqliteEntityCommentRepo(ctx),
    tagRepo: createSqliteTagRepo(ctx),
    syncRepo: createSqliteSyncRepo(ctx),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 0 -> Enterprise Kernel V2 SQLite repositories", () => {
  it("persists document icon/docStatus, entity comment anchorKind, first-class tasks, thread bindings, and space summary", async () => {
    const wsId = asWorkspaceId("ws_test1");
    const env = createTestEnv(wsId, "test-ws", "Test");
    try {
      const spaceA = await env.spaceRepo.createSpace(wsId, { name: "Engineering" });
      const spaceB = await env.spaceRepo.createSpace(wsId, { name: "Private" });

      const article = await env.docRepo.createDocument(wsId, {
        spaceId: spaceA.id,
        kind: "article",
        title: "Design Doc",
        icon: "📐",
        docStatus: "draft",
        pinned: true,
        contentMarkdown: "Key architecture assumption #roadmap\n\n```\n#roadmap\n```",
        tags: ["roadmap", "core"],
      });
      expect(article.icon).toBe("📐");
      expect(article.docStatus).toBe("draft");

      const updated = await env.docRepo.updateDocument(wsId, article.id, {
        docStatus: "evergreen",
        icon: null,
      });
      expect(updated.docStatus).toBe("evergreen");
      expect(updated.icon).toBeUndefined();

      const hiddenDoc = await env.docRepo.createDocument(wsId, {
        spaceId: spaceB.id,
        kind: "article",
        title: "Secret Note",
        contentMarkdown: "Secret #secret-only",
        tags: ["secret-only"],
      });

      const docDiscussion = await env.entityCommentRepo.createComment(wsId, {
        spaceId: spaceA.id,
        targetType: "document",
        targetId: article.id,
        anchorKind: "entity",
        authorType: "agent",
        authorName: "Reviewer",
        bodyMarkdown: "Addressed section 2.",
      });
      expect(docDiscussion.anchorKind).toBe("entity");

      const daily = await env.docRepo.getOrCreateDailyOutline(wsId, spaceA.id, "2026-12-11");
      const firstClassTask = await env.taskRepo.createTask(wsId, {
        spaceId: spaceA.id,
        title: "Follow up on design doc #roadmap",
        priority: "p2",
      });
      expect(firstClassTask.tags).toContain("roadmap");

      await env.outlineRepo.createOutlineNode(wsId, {
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: "Embedded follow up",
        embeddedEntity: { entityType: "task", entityId: firstClassTask.id },
      });

      await env.threadBindingRepo.upsertThreadBinding(wsId, {
        target: { entityType: "document", entityId: article.id },
        externalThreadId: "thr_wait",
        title: "Architecture review",
        status: "waiting_input",
      });

      const summaryA = await env.spaceRepo.getSpaceSummary(wsId, spaceA.id);
      expect(summaryA.documentCount).toBe(2);
      expect(summaryA.openTaskCount).toBe(1);
      expect(summaryA.completedTaskCount).toBe(0);
      expect(summaryA.waitingThreadCount).toBe(1);
      expect(summaryA.openCommentCount).toBe(1);
      expect(summaryA.pinnedDocuments.map((d) => d.id)).toEqual([article.id]);

      const scopedSummaryEmpty = await env.spaceRepo.getSpaceSummary(wsId, spaceA.id, {
        spaceIds: [spaceB.id],
      });
      expect(scopedSummaryEmpty.documentCount).toBe(0);
      expect(scopedSummaryEmpty.openCommentCount).toBe(0);

      const repliesA = await env.entityCommentRepo.listInboxCommentReplies(wsId, {
        spaceIds: [spaceA.id],
      });
      expect(repliesA).toHaveLength(1);
      expect(repliesA[0]?.anchorKind).toBe("entity");
      const repliesHidden = await env.entityCommentRepo.listInboxCommentReplies(wsId, {
        spaceIds: [spaceB.id],
      });
      expect(repliesHidden).toHaveLength(0);
      expect(hiddenDoc.id).toBeDefined();
    } finally {
      env.sqlite.close();
    }
  });

  it("manages workspace tags, atomic renames across docs/tasks/savedViews, and deleteTag", async () => {
    const wsId = asWorkspaceId("ws_tags");
    const env = createTestEnv(wsId, "tags-ws", "Tags");
    try {
      const spaceA = await env.spaceRepo.createSpace(wsId, { name: "Space A" });
      const spaceB = await env.spaceRepo.createSpace(wsId, { name: "Space B" });

      const article = await env.docRepo.createDocument(wsId, {
        spaceId: spaceA.id,
        kind: "article",
        title: "Tag Test",
        contentMarkdown: "Paragraph #legacy and inline `#legacy` code.",
        tags: ["legacy"],
      });
      const outline = await env.docRepo.createDocument(wsId, {
        spaceId: spaceA.id,
        kind: "outline",
        title: "Outline Tags",
        contentMarkdown: "- Task #legacy",
        tags: ["legacy"],
      });
      await env.outlineRepo.createOutlineNode(wsId, {
        documentId: outline.id,
        parentNodeId: null,
        contentMarkdown: "Ship item #legacy",
        noteMarkdown: "See details `#legacy` vs #legacy",
        checked: false,
        collapsed: false,
        authorType: "human",
      });
      const nativeTask = await env.taskRepo.createTask(wsId, {
        spaceId: spaceA.id,
        title: "First-class tagged task",
        descriptionMarkdown: "Refactor #legacy path",
        tags: ["legacy"],
      });
      await env.docRepo.createDocument(wsId, {
        spaceId: spaceB.id,
        kind: "article",
        title: "Space B Doc",
        tags: ["b-only"],
      });

      const filter: SavedViewFilter = {
        target: "tasks",
        tag: "legacy",
        rules: [{ dimId: "tag", operator: "is_any_of", values: ["legacy", "core"] }],
        taskFilter: {
          tag: "legacy",
          rules: [{ dimId: "tag", operator: "is", values: ["legacy"] }],
        },
      };
      const view = await env.savedViewRepo.createSavedView(wsId, {
        targetEntityType: "task",
        name: "Legacy View",
        filter,
        displayMode: "table",
      });

      await env.tagRepo.upsertTagMeta(wsId, "legacy", {
        displayName: "Legacy",
        color: "#f59e0b",
        icon: "tag",
        description: "Old tag",
      });

      const scopedTagsB = await env.tagRepo.listTags(wsId, ["*"], { spaceIds: [spaceB.id] });
      expect(scopedTagsB.map((t) => t.tagKey)).toEqual(["b-only"]);

      const outOfScope = await env.tagRepo.countOutOfScopeTaggedEntities(wsId, "legacy", ["*"], {
        spaceIds: [spaceB.id],
      });
      expect(outOfScope).toBe(3);

      const renamed = await env.tagRepo.renameOrMergeTag(wsId, "legacy", "modern", {
        displayName: "Modern",
        color: "#10b981",
      });
      expect(renamed.tag.tagKey).toBe("modern");
      expect(renamed.tag.count).toBe(3);
      expect(renamed.affectedEntities).toContainEqual({ entityType: "document", entityId: article.id });
      expect(renamed.affectedEntities).toContainEqual({ entityType: "document", entityId: outline.id });
      expect(renamed.affectedEntities).toContainEqual({ entityType: "task", entityId: nativeTask.id });
      expect(renamed.updatedSavedViewIds).toEqual([view.id]);

      const reloadedArticle = await env.docRepo.getDocumentById(wsId, article.id);
      expect(reloadedArticle?.contentMarkdown).toBe("Paragraph #modern and inline `#legacy` code.");
      expect(reloadedArticle?.tags).toContain("modern");
      expect(reloadedArticle?.tags).not.toContain("legacy");

      const nodes = await env.outlineRepo.listOutlineNodes(outline.id);
      expect(nodes[0]?.contentMarkdown).toBe("Ship item #modern");
      expect(nodes[0]?.noteMarkdown).toBe("See details `#legacy` vs #modern");

      const reloadedTask = await env.taskRepo.getTaskById(wsId, nativeTask.id);
      expect(reloadedTask?.tags).toContain("modern");
      expect(reloadedTask?.tags).not.toContain("legacy");
      expect(reloadedTask?.descriptionMarkdown).toBe("Refactor #modern path");

      const views = await env.savedViewRepo.listSavedViews(wsId);
      const reloadedView = views.find((v) => v.id === view.id);
      expect(reloadedView?.filter.tag).toBe("modern");
      expect(reloadedView?.filter.rules?.[0]?.values).toEqual(["modern", "core"]);
      expect(reloadedView?.filter.taskFilter?.tag).toBe("modern");

      // Sync snapshot includes workspace_tag
      const snap = await env.syncRepo.getBootstrapSnapshot(
        wsId,
        { allowedSpaceIds: "*", principalKey: "human:usr_1" },
        { mode: "bootstrap_full" },
      );
      const tagSyncItem = snap.candidates.find(
        (item) => item.entityType === "workspace_tag" && item.entityId === "modern",
      );
      expect(tagSyncItem).toBeDefined();

      // deleteTag clears metadata and tags across documents & tasks
      const delRes = await env.tagRepo.deleteTag(wsId, "modern");
      expect(delRes.deleted).toBe(true);
      expect(delRes.affectedEntities).toHaveLength(3);
      const afterDelArticle = await env.docRepo.getDocumentById(wsId, asDocumentId(article.id));
      expect(afterDelArticle?.tags).not.toContain("modern");
      expect(afterDelArticle?.contentMarkdown).not.toContain("#modern");
      expect(afterDelArticle?.contentMarkdown).toContain("`#legacy`");
      expect((await env.taskRepo.getTaskById(wsId, nativeTask.id))?.tags).toEqual([]);
    } finally {
      env.sqlite.close();
    }
  });

  it("emits sync_changelog entries for outline nodes, documents, and native tasks on atomic tag rename and delete", async () => {
    const wsId = asWorkspaceId("ws_task_sync");
    const env = createTestEnv(wsId, "task-sync-ws", "Task Sync");
    try {
      const space = await env.spaceRepo.createSpace(wsId, { name: "Work" });

      const outline = await env.docRepo.createDocument(wsId, {
        spaceId: space.id,
        kind: "outline",
        title: "Task Host Outline",
        contentMarkdown: "",
        tags: ["task-old"],
      });
      const taskNode = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: outline.id,
        parentNodeId: null,
        contentMarkdown: "Follow up #task-old",
        checked: false,
        collapsed: false,
        authorType: "human",
      });

      const nativeTask = await env.taskRepo.createTask(wsId, {
        spaceId: space.id,
        title: "First-class sync task",
        tags: ["task-old"],
      });

      const seqBeforeRename = (await env.syncRepo.getWorkspaceState(wsId))?.currentSeq ?? 0;
      await env.tagRepo.renameOrMergeTag(wsId, "task-old", "task-new");

      const renameChanges = await env.syncRepo.listChangelogSince(wsId, seqBeforeRename);
      expect(
        renameChanges.some(
          (c) => c.entityType === "outline_node" && c.entityId === taskNode.id && c.op === "put",
        ),
      ).toBe(true);
      expect(
        renameChanges.some(
          (c) => c.entityType === "document" && c.entityId === outline.id && c.op === "put",
        ),
      ).toBe(true);
      expect(
        renameChanges.some(
          (c) => c.entityType === "task" && c.entityId === nativeTask.id && c.op === "put",
        ),
      ).toBe(true);
      expect((await env.taskRepo.getTaskById(wsId, nativeTask.id))?.tags).toEqual(["task-new"]);

      const seqBeforeDelete = (await env.syncRepo.getWorkspaceState(wsId))?.currentSeq ?? 0;
      await env.tagRepo.deleteTag(wsId, "task-new");

      const deleteChanges = await env.syncRepo.listChangelogSince(wsId, seqBeforeDelete);
      expect(
        deleteChanges.some(
          (c) => c.entityType === "outline_node" && c.entityId === taskNode.id && c.op === "put",
        ),
      ).toBe(true);
      expect(
        deleteChanges.some(
          (c) => c.entityType === "document" && c.entityId === outline.id && c.op === "put",
        ),
      ).toBe(true);
      expect(
        deleteChanges.some(
          (c) => c.entityType === "task" && c.entityId === nativeTask.id && c.op === "put",
        ),
      ).toBe(true);
      expect((await env.taskRepo.getTaskById(wsId, nativeTask.id))?.tags).toEqual([]);
    } finally {
      env.sqlite.close();
    }
  });
});
