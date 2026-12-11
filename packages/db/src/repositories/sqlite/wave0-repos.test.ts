import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asUserId,
  asWorkspaceId,
  type SavedViewFilter,
} from "@inkade/core";
import { createSqliteDatabase, createSqliteRepositories } from "../../index.ts";

const tempDirs: string[] = [];

function createTestRepos() {
  const dir = mkdtempSync(join(tmpdir(), "inkade-wave0-db-"));
  tempDirs.push(dir);
  const bundle = createSqliteDatabase(join(dir, "test.db"));
  const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
  return { bundle, repos };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 0A SQLite repositories", () => {
  it("persists document icon/docStatus, highlight anchorKind, task provenance, and space summary", async () => {
    const { bundle, repos } = createTestRepos();
    try {
      const wsId = asWorkspaceId("ws_test1");
      await repos.workspace.createWorkspace({
        id: wsId,
        slug: "test-ws",
        name: "Test",
        ownerUserId: asUserId("usr_1"),
      });
      const spaceA = await repos.space.createSpace(wsId, { name: "Engineering" });
      const spaceB = await repos.space.createSpace(wsId, { name: "Private" });

      const article = await repos.document.createDocument(wsId, {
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

      const updated = await repos.document.updateDocument(wsId, article.id, {
        docStatus: "evergreen",
        icon: null,
      });
      expect(updated.docStatus).toBe("evergreen");
      expect(updated.icon).toBeUndefined();

      const hiddenDoc = await repos.document.createDocument(wsId, {
        spaceId: spaceB.id,
        kind: "article",
        title: "Secret Note",
        contentMarkdown: "Secret #secret-only",
        tags: ["secret-only"],
      });

      const docDiscussion = await repos.revisionLink.createDocumentHighlight(wsId, article.id, {
        anchorKind: "document",
        quote: "",
        noteMarkdown: "Whole-doc architecture critique",
      });
      expect(docDiscussion.anchorKind).toBe("document");
      expect(docDiscussion.quote).toBe("");
      await repos.revisionLink.createHighlightComment(wsId, {
        highlightId: docDiscussion.id,
        documentId: article.id,
        authorType: "agent",
        authorName: "Reviewer",
        bodyMarkdown: "Addressed section 2.",
      });

      const daily = await repos.document.getOrCreateDailyOutline(wsId, spaceA.id, "2026-12-11");
      const taskNode = await repos.outline.createOutlineNode(wsId, {
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: "Follow up on design doc #roadmap",
        checked: false,
        collapsed: false,
        authorType: "human",
        sourceDocId: article.id,
        sourceHighlightId: docDiscussion.id,
      });
      expect(taskNode.sourceDocId).toBe(article.id);
      expect(taskNode.sourceHighlightId).toBe(docDiscussion.id);

      const tasksForArticle = await repos.outline.listDocumentTasks(wsId, {
        documentId: article.id,
      });
      expect(tasksForArticle).toHaveLength(1);
      expect(tasksForArticle[0]?.task.sourceDocId).toBe(article.id);
      expect(tasksForArticle[0]?.task.sourceHighlightId).toBe(docDiscussion.id);

      await repos.threadBinding.upsertThreadBinding(wsId, {
        documentId: article.id,
        externalThreadId: "thr_wait",
        title: "Architecture review",
        status: "waiting_input",
      });

      const summaryA = await repos.space.getSpaceSummary(wsId, spaceA.id);
      expect(summaryA.documentCount).toBe(2);
      expect(summaryA.openTaskCount).toBe(1);
      expect(summaryA.completedTaskCount).toBe(0);
      expect(summaryA.waitingThreadCount).toBe(1);
      expect(summaryA.openHighlightCount).toBe(1);
      expect(summaryA.pinnedDocuments.map((d) => d.id)).toEqual([article.id]);

      const scopedSummaryEmpty = await repos.space.getSpaceSummary(wsId, spaceA.id, {
        spaceIds: [spaceB.id],
      });
      expect(scopedSummaryEmpty.documentCount).toBe(0);
      expect(scopedSummaryEmpty.openHighlightCount).toBe(0);

      const repliesA = await repos.revisionLink.listInboxHighlightReplies(wsId, {
        spaceIds: [spaceA.id],
      });
      expect(repliesA).toHaveLength(1);
      expect(repliesA[0]?.anchorKind).toBe("document");
      const repliesHidden = await repos.revisionLink.listInboxHighlightReplies(wsId, {
        spaceIds: [spaceB.id],
      });
      expect(repliesHidden).toHaveLength(0);
      expect(hiddenDoc.id).toBeDefined();
    } finally {
      bundle.sqlite.close();
    }
  });

  it("manages workspace tags, atomic renames across docs/tasks/savedViews, and deleteTag", async () => {
    const { bundle, repos } = createTestRepos();
    try {
      const wsId = asWorkspaceId("ws_tags");
      await repos.workspace.createWorkspace({
        id: wsId,
        slug: "tags-ws",
        name: "Tags",
        ownerUserId: asUserId("usr_1"),
      });
      const spaceA = await repos.space.createSpace(wsId, { name: "Space A" });
      const spaceB = await repos.space.createSpace(wsId, { name: "Space B" });

      const article = await repos.document.createDocument(wsId, {
        spaceId: spaceA.id,
        kind: "article",
        title: "Tag Test",
        contentMarkdown: "Paragraph #legacy and inline `#legacy` code.",
        tags: ["legacy"],
      });
      const outline = await repos.document.createDocument(wsId, {
        spaceId: spaceA.id,
        kind: "outline",
        title: "Outline Tags",
        contentMarkdown: "- Task #legacy",
        tags: ["legacy"],
      });
      await repos.outline.createOutlineNode(wsId, {
        documentId: outline.id,
        parentNodeId: null,
        contentMarkdown: "Ship item #legacy",
        noteMarkdown: "See details `#legacy` vs #legacy",
        checked: false,
        collapsed: false,
        authorType: "human",
      });
      await repos.document.createDocument(wsId, {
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
      const view = await repos.workspace.createSavedView(wsId, {
        name: "Legacy View",
        filter,
        displayMode: "table",
      });

      await repos.tag.upsertTagMeta(wsId, "legacy", {
        displayName: "Legacy",
        color: "#f59e0b",
        icon: "tag",
        description: "Old tag",
      });

      const scopedTagsB = await repos.tag.listTags(wsId, { spaceIds: [spaceB.id] });
      expect(scopedTagsB.map((t) => t.tagKey)).toEqual(["b-only"]);

      const outOfScope = await repos.tag.countOutOfScopeTaggedDocuments(wsId, "legacy", {
        spaceIds: [spaceB.id],
      });
      expect(outOfScope).toBe(2);

      const renamed = await repos.tag.renameOrMergeTag(wsId, "legacy", "modern", {
        displayName: "Modern",
        color: "#10b981",
      });
      expect(renamed.tag.tagKey).toBe("modern");
      expect(renamed.tag.count).toBe(2);
      expect(renamed.affectedDocumentIds).toContain(article.id);
      expect(renamed.affectedDocumentIds).toContain(outline.id);
      expect(renamed.updatedSavedViewIds).toEqual([view.id]);

      const reloadedArticle = await repos.document.getDocumentById(wsId, article.id);
      expect(reloadedArticle?.contentMarkdown).toBe("Paragraph #modern and inline `#legacy` code.");
      expect(reloadedArticle?.tags).toContain("modern");
      expect(reloadedArticle?.tags).not.toContain("legacy");

      const nodes = await repos.outline.listOutlineNodes(outline.id);
      expect(nodes[0]?.contentMarkdown).toBe("Ship item #modern");
      expect(nodes[0]?.noteMarkdown).toBe("See details `#legacy` vs #modern");

      const tasks = await repos.outline.listDocumentTasks(wsId, { documentId: outline.id });
      expect(tasks[0]?.task.tags).toContain("modern");
      expect(tasks[0]?.task.tags).not.toContain("legacy");

      const views = await repos.workspace.listSavedViews(wsId);
      const reloadedView = views.find((v) => v.id === view.id);
      expect(reloadedView?.filter.tag).toBe("modern");
      expect(reloadedView?.filter.rules?.[0]?.values).toEqual(["modern", "core"]);
      expect(reloadedView?.filter.taskFilter?.tag).toBe("modern");

      // Sync snapshot includes workspace_tag
      const snap = await repos.sync.getBootstrapSnapshot(
        wsId,
        { allowedSpaceIds: "*", principalKey: "human:usr_1" },
        { mode: "bootstrap_full" },
      );
      const tagSyncItem = snap.candidates.find(
        (item) => item.entityType === "workspace_tag" && item.entityId === "modern",
      );
      expect(tagSyncItem).toBeDefined();

      // deleteTag clears metadata and tags
      const delRes = await repos.tag.deleteTag(wsId, "modern");
      expect(delRes.deleted).toBe(true);
      expect(delRes.affectedDocumentIds.length).toBe(2);
      const afterDelArticle = await repos.document.getDocumentById(wsId, asDocumentId(article.id));
      expect(afterDelArticle?.tags).not.toContain("modern");
      expect(afterDelArticle?.contentMarkdown).not.toContain("#modern");
      expect(afterDelArticle?.contentMarkdown).toContain("`#legacy`");
    } finally {
      bundle.sqlite.close();
    }
  });

  it("emits sync_changelog entries for task-bearing outline nodes and markdown docs on atomic tag rename and delete", async () => {
    const { bundle, repos } = createTestRepos();
    try {
      const wsId = asWorkspaceId("ws_task_sync");
      await repos.workspace.createWorkspace({
        id: wsId,
        slug: "task-sync-ws",
        name: "Task Sync",
        ownerUserId: asUserId("usr_1"),
      });
      const space = await repos.space.createSpace(wsId, { name: "Work" });

      const outline = await repos.document.createDocument(wsId, {
        spaceId: space.id,
        kind: "outline",
        title: "Task Host Outline",
        contentMarkdown: "",
        tags: ["task-old"],
      });
      // Task node has NO inline #task-old in its text; it inherits the tag into document_tasks.tags_json.
      const taskNode = await repos.outline.createOutlineNode(wsId, {
        documentId: outline.id,
        parentNodeId: null,
        contentMarkdown: "Follow up without inline tag",
        checked: false,
        collapsed: false,
        authorType: "human",
      });

      const mdDoc = await repos.document.createDocument(wsId, {
        spaceId: space.id,
        kind: "article",
        title: "Markdown Task Host",
        contentMarkdown: "- [ ] Sync markdown task",
        tags: [],
      });
      // Seed task-only tag directly on document_tasks so rewriteTaggedDocumentsSync does not touch mdDoc.
      bundle.sqlite
        .query("UPDATE document_tasks SET tags_json = ? WHERE doc_id = ?")
        .run(JSON.stringify(["task-old"]), mdDoc.id);

      const seqBeforeRename = (await repos.sync.getWorkspaceState(wsId))?.currentSeq ?? 0;
      await repos.tag.renameOrMergeTag(wsId, "task-old", "task-new");

      const renameChanges = await repos.sync.listChangelogSince(wsId, seqBeforeRename);
      expect(
        renameChanges.some(
          (c) => c.entityType === "outline_node" && c.entityId === taskNode.id && c.op === "put",
        ),
      ).toBe(true);
      expect(
        renameChanges.some(
          (c) => c.entityType === "document" && c.entityId === mdDoc.id && c.op === "put",
        ),
      ).toBe(true);
      const renamedOutlineTasks = await repos.outline.listDocumentTasks(wsId, {
        documentId: outline.id,
      });
      expect(renamedOutlineTasks[0]?.task.tags).toEqual(["task-new"]);
      const renamedMdTasks = await repos.outline.listDocumentTasks(wsId, { documentId: mdDoc.id });
      expect(renamedMdTasks[0]?.task.tags).toEqual(["task-new"]);

      const seqBeforeDelete = (await repos.sync.getWorkspaceState(wsId))?.currentSeq ?? 0;
      await repos.tag.deleteTag(wsId, "task-new");

      const deleteChanges = await repos.sync.listChangelogSince(wsId, seqBeforeDelete);
      expect(
        deleteChanges.some(
          (c) => c.entityType === "outline_node" && c.entityId === taskNode.id && c.op === "put",
        ),
      ).toBe(true);
      expect(
        deleteChanges.some(
          (c) => c.entityType === "document" && c.entityId === mdDoc.id && c.op === "put",
        ),
      ).toBe(true);
      const deletedOutlineTasks = await repos.outline.listDocumentTasks(wsId, {
        documentId: outline.id,
      });
      expect(deletedOutlineTasks[0]?.task.tags).toEqual([]);
      const deletedMdTasks = await repos.outline.listDocumentTasks(wsId, { documentId: mdDoc.id });
      expect(deletedMdTasks[0]?.task.tags).toEqual([]);
    } finally {
      bundle.sqlite.close();
    }
  });
});
