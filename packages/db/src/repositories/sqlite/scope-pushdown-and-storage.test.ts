import { describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
} from "../../index.ts";
import {
  buildDrizzleDocumentScopeConditions,
  buildSqlDocumentScopePushdown,
  escapeSqlLike,
  toSqlLikePattern,
} from "./scope-pushdown.ts";

describe("sqlite scope pushdown, storage stats & repository contracts", () => {
  test("scope-pushdown escapes LIKE wildcards and enforces empty slices and tag allowlists", () => {
    expect(escapeSqlLike("100%_done\\path")).toBe("100\\%\\_done\\\\path");
    expect(toSqlLikePattern("a_b%c\\d")).toBe("%a\\_b\\%c\\\\d%");

    expect(
      buildDrizzleDocumentScopeConditions(asWorkspaceId("ws_1"), {
        spaceIds: [],
      }),
    ).toBeNull();
    expect(
      buildDrizzleDocumentScopeConditions(asWorkspaceId("ws_1"), {
        allowedKinds: [],
      }),
    ).toBeNull();
    expect(
      buildDrizzleDocumentScopeConditions(asWorkspaceId("ws_1"), {
        tags: [],
      }),
    ).toBeNull();
    // Empty `tagAllowlist` is the documented deny-all scope: never silently dropped.
    expect(
      buildDrizzleDocumentScopeConditions(asWorkspaceId("ws_1"), {
        tagAllowlist: [],
      }),
    ).toBeNull();

    const active = buildDrizzleDocumentScopeConditions(asWorkspaceId("ws_1"), {
      spaceIds: [asSpaceId("spc_1")],
      allowedKinds: ["article", "clip"],
      tagAllowlist: ["work"],
    });
    expect(active).not.toBeNull();
    expect(active!.length).toBeGreaterThanOrEqual(4);

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];
    const ok = buildSqlDocumentScopePushdown(
      whereClauses,
      params,
      {
        spaceIds: [asSpaceId("spc_1")],
        allowedKinds: ["article"],
        tagAllowlist: ["alpha", "beta"],
      },
      {
        docIdExpr: "d.id",
        spaceIdCol: "d.space_id",
        kindCol: "d.kind",
      },
    );
    expect(ok).toBe(true);
    expect(whereClauses).toHaveLength(3);
    expect(params).toEqual(["spc_1", "article", "alpha", "beta"]);
    expect(
      buildSqlDocumentScopePushdown(
        [],
        [],
        { allowedKinds: [] },
        { docIdExpr: "d.id", spaceIdCol: "d.space_id", kindCol: "d.kind" },
      ),
    ).toBe(false);
    expect(
      buildSqlDocumentScopePushdown(
        [],
        [],
        { tagAllowlist: [] },
        { docIdExpr: "d.id", spaceIdCol: "d.space_id", kindCol: "d.kind" },
      ),
    ).toBe(false);
    expect(
      buildSqlDocumentScopePushdown(
        [],
        [],
        { tags: [] },
        { docIdExpr: "d.id", spaceIdCol: "d.space_id", kindCol: "d.kind" },
      ),
    ).toBe(false);
  });

  test("repository queries honour an empty tagAllowlist as deny-all across list, FTS search and highlights", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-07" });
      const doc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Classified Merger",
        contentMarkdown: "zebracrossingwire classified merger terms",
        tags: ["classified"],
      });
      await repos.revisionLink.createDocumentHighlight(workspace.id, doc.id, {
        quote: "classified quote",
        noteMarkdown: "classified note",
        color: "amber",
      });

      const denyAll = { tagAllowlist: [] as readonly string[] };

      expect(await repos.document.listDocumentSummaries(workspace.id, denyAll)).toEqual([]);
      expect(await repos.document.listDocuments(workspace.id, denyAll)).toEqual([]);
      expect(await repos.searchFts.searchFts(workspace.id, "zebracrossingwire", denyAll)).toEqual(
        [],
      );
      expect(
        (await repos.revisionLink.listWorkspaceHighlights(workspace.id, denyAll)).highlights,
      ).toEqual([]);

      // Sibling control: an explicit allowlist still sees the document.
      const allowed = { tagAllowlist: ["classified"] as readonly string[] };
      expect((await repos.document.listDocumentSummaries(workspace.id, allowed)).length).toBe(1);
    } finally {
      sqlite.close();
    }
  });

  test("storageStats computes exact UTF-8 byte buckets in SQL and honors visibleDocumentIds", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-06" });

      const articleMd = "# 中文标题\nHello 🚀 Inkade";
      const clipMd = "Clipped snippet — 中文片段 ✨";
      const nodeMd = "Outline item 中文节点 📌";
      const nodeNote = "Note 备注 🔍";
      const trashedMd = "Trashed body 废纸篓 🗑️";

      const art = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "UTF8 Article",
        contentMarkdown: articleMd,
      });
      await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "UTF8 Clip",
        contentMarkdown: clipMd,
      });
      const outline = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.projects,
        kind: "outline",
        title: "UTF8 Outline",
        contentMarkdown: "",
      });
      await repos.outline.createOutlineNode(workspace.id, {
        documentId: outline.id,
        contentMarkdown: nodeMd,
        noteMarkdown: nodeNote,
      });

      const trashedDoc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "To Trash",
        contentMarkdown: trashedMd,
      });
      await repos.document.trashDocument(workspace.id, trashedDoc.id);

      await repos.attachment.createAttachment(workspace.id, {
        documentId: art.id,
        filename: "pic.png",
        mimeType: "image/png",
        byteSize: 4096,
        sha256: "sha_pic",
        storageKey: "att_pic",
      });

      const full = await repos.storageStats.getStorageBuckets(workspace.id);
      const artBucket = full.buckets.find((b) => b.key === "articles");
      const outlineBucket = full.buckets.find((b) => b.key === "outlines");
      const clipBucket = full.buckets.find((b) => b.key === "clips");
      const attBucket = full.buckets.find((b) => b.key === "attachments");

      expect(full.trashedDocumentCount).toBe(1);
      expect(clipBucket?.count).toBe(1);
      expect(clipBucket?.bytes).toBe(Buffer.byteLength(clipMd, "utf8"));
      expect(attBucket?.count).toBe(1);
      expect(attBucket?.bytes).toBe(4096);
      expect(artBucket?.bytes).toBeGreaterThanOrEqual(Buffer.byteLength(articleMd, "utf8"));
      expect(outlineBucket?.bytes).toBeGreaterThanOrEqual(
        Buffer.byteLength(nodeMd, "utf8") + Buffer.byteLength(nodeNote, "utf8"),
      );

      const scoped = await repos.storageStats.getStorageBuckets(workspace.id, {
        visibleDocumentIds: new Set([art.id, outline.id]),
      });
      expect(scoped.clipCount).toBe(0);
      expect(scoped.attachmentCount).toBe(1);
      expect(scoped.trashedDocumentCount).toBe(0);

      const empty = await repos.storageStats.getStorageBuckets(workspace.id, {
        visibleDocumentIds: new Set(),
      });
      expect(empty.totalDocumentCount).toBe(0);
      expect(empty.attachmentCount).toBe(0);
      expect(empty.totalUsedBytes).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  test("mapDocumentAssetRow strips hardcoded HTTP downloadUrl while preserving file metadata", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-06" });

      const companion = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Paper Companion",
        contentMarkdown: "notes",
      });
      const attachment = await repos.attachment.createAttachment(workspace.id, {
        documentId: companion.id,
        filename: "paper.pdf",
        mimeType: "application/pdf",
        byteSize: 2048,
        sha256: "sha_paper",
        storageKey: "att_paper",
      });
      const created = await repos.attachment.createDocumentAsset(workspace.id, {
        attachmentId: attachment.id,
        companionDocumentId: companion.id,
        assetKind: "pdf",
        pageCount: 12,
      });

      expect(created.filename).toBe("paper.pdf");
      expect(created.mimeType).toBe("application/pdf");
      expect(created.byteSize).toBe(2048);
      expect(created.downloadUrl).toBeUndefined();

      const byDoc = await repos.attachment.getDocumentAssetByDocumentId(workspace.id, companion.id);
      expect(byDoc?.downloadUrl).toBeUndefined();

      const list = await repos.attachment.listDocumentAssets(workspace.id, { assetKind: "pdf" });
      expect(list).toHaveLength(1);
      expect(list[0]?.downloadUrl).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  test("flattened schedule, runningSince, and nullable JSON patch transitions preserve semantics", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(sqlite, db);
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-06" });

      const outline = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.projects,
        kind: "outline",
        title: "Tasks",
        contentMarkdown: "",
      });
      const node = await repos.outline.createOutlineNode(workspace.id, {
        documentId: outline.id,
        contentMarkdown: "Task A",
        checked: false,
      });

      const scheduled = await repos.outline.updateOutlineNode(workspace.id, outline.id, node.id, {
        scheduledDate: "2026-12-06",
        scheduledStartMin: 9 * 60,
      });
      expect(scheduled.scheduledSlot).toBe("morning");
      expect(scheduled.scheduledStartMin).toBe(540);

      const clearedTime = await repos.outline.updateOutlineNode(workspace.id, outline.id, node.id, {
        scheduledStartMin: null,
      });
      expect(clearedTime.scheduledSlot).toBeUndefined();
      expect(clearedTime.scheduledStartMin).toBeUndefined();

      const binding = await repos.threadBinding.upsertThreadBinding(workspace.id, {
        documentId: outline.id,
        nodeId: node.id,
        adeKind: "codex",
        externalThreadId: "thr_hygiene_1",
        title: "Hygiene thread",
        status: "running",
      });
      expect(binding.runningSince).not.toBeNull();

      const keptRunning = await repos.threadBinding.updateThreadBinding(workspace.id, binding.id, {
        status: "running",
      });
      expect(keptRunning.runningSince).toBe(binding.runningSince);

      const paused = await repos.threadBinding.updateThreadBinding(workspace.id, binding.id, {
        status: "completed",
      });
      expect(paused.runningSince).toBeUndefined();

      const view = await repos.workspace.createSavedView(workspace.id, {
        name: "All Notes",
        filter: {},
        visibleColumns: ["title", "updatedAt"],
      });
      expect(view.visibleColumns).toEqual(["title", "updatedAt"]);

      const clearedView = await repos.workspace.updateSavedView(workspace.id, view.id, {
        visibleColumns: null,
      });
      expect(clearedView.visibleColumns).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
