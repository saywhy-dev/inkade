import { describe, expect, test } from "bun:test";
import {
  asTaskId,
  createClientDeterministicId,
  ID_PREFIXES,
  syncMutationOpSchema,
  type DocumentId,
  type OutlineNodeId,
  type TaskId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("Stage 3.1 Sync V3 creative-domain gaps & task VERSION_CONFLICT", () => {
  test("syncDocumentMetaPatchSchema accepts slug, sourceUrl, and sourceMeta and server applies them", async () => {
    const harness = await createTestApp({ prefix: "inkade-s3a-meta-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    await kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Original",
        contentMarkdown: "# Body",
        tags: [],
      },
      { id: docId, actorType: "human", actorId: owner.actorId },
    );

    const parsedOp = syncMutationOpSchema.parse({
      op: "object.patch",
      entityType: "document",
      entityId: docId,
      patch: {
        slug: "renamed-slug",
        sourceUrl: "https://example.com/post",
        sourceMeta: { origin: "offline-clip", edition: 2 },
      },
    });
    const res = await services.syncPush.push(owner, {
      clientId: "cli_s3a_meta",
      mutations: [
        {
          mutationId: "mut_s3a_meta_1",
          clientId: "cli_s3a_meta",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: parsedOp,
        },
      ],
    });
    expect(res.results[0]?.status).toBe("applied");
    const updated = await kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    expect(updated?.slug).toBe("renamed-slug");
    expect(updated?.sourceUrl).toBe("https://example.com/post");
    expect(updated?.sourceMeta).toEqual({ origin: "offline-clip", edition: 2, readingMinutes: 1 });
  });

  test("daily redirect preserves offline content, tags, properties, and title without losing data", async () => {
    const harness = await createTestApp({ prefix: "inkade-s3a-daily-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const dailyDate = "2028-04-01";

    const canonicalOutline = await kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: dailyDate,
        dailyDate,
        contentMarkdown: "",
        tags: ["existing"],
        properties: { mood: "calm" },
      },
      {
        id: createClientDeterministicId(ID_PREFIXES.document),
        actorType: "human",
        actorId: owner.actorId,
      },
    );

    const offlineDailyId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const pushRes = await services.syncPush.push(owner, {
      clientId: "cli_s3a_daily",
      mutations: [
        {
          mutationId: "mut_s3a_daily_redirect",
          clientId: "cli_s3a_daily",
          clientSeq: 1,
          partitionKey: `doc:${offlineDailyId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: offlineDailyId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "outline",
              title: "Saturday Notes",
              dailyDate,
              tags: ["offline-tag", "existing"],
              properties: { location: "tokyo", mood: "should-not-override" },
              contentMarkdown: "Captured while offline on the train",
            },
          },
        },
      ],
    });
    expect(pushRes.results[0]?.status).toBe("redirected");
    expect(pushRes.results[0]?.canonicalEntityId).toBe(canonicalOutline.id);

    const afterDoc = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalOutline.id);
    expect(afterDoc?.title).toBe("Saturday Notes");
    expect([...(afterDoc?.tags ?? [])].sort()).toEqual(["existing", "offline-tag"]);
    expect(afterDoc?.properties).toEqual({ mood: "calm", location: "tokyo" });
    const nodes = await kernel.proseTree.listOutlineNodes(canonicalOutline.id);
    expect(nodes.some((n) => n.contentMarkdown.includes("Captured while offline on the train"))).toBe(
      true,
    );

    // Article daily redirect preserves offline markdown body verbatim via append
    const dailyArticleDate = "2028-04-02";
    const canonicalArticle = await kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: dailyArticleDate,
        dailyDate: dailyArticleDate,
        contentMarkdown: "Server morning note",
        tags: [],
      },
      {
        id: createClientDeterministicId(ID_PREFIXES.document),
        actorType: "human",
        actorId: owner.actorId,
      },
    );
    const offlineArticleId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const articleRes = await services.syncPush.push(owner, {
      clientId: "cli_s3a_daily_art",
      mutations: [
        {
          mutationId: "mut_s3a_daily_art_redirect",
          clientId: "cli_s3a_daily_art",
          clientSeq: 1,
          partitionKey: `doc:${offlineArticleId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: offlineArticleId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Sunday Journal",
              dailyDate: dailyArticleDate,
              tags: ["journal"],
              properties: { weather: "sunny" },
              contentMarkdown: "Offline evening reflection",
            },
          },
        },
      ],
    });
    expect(articleRes.results[0]?.status).toBe("redirected");
    const afterArticle = await kernel.proseTree.getDocumentById(
      owner.workspaceId,
      canonicalArticle.id,
    );
    expect(afterArticle?.contentMarkdown).toContain("Server morning note");
    expect(afterArticle?.contentMarkdown).toContain("Offline evening reflection");
    expect(afterArticle?.tags).toEqual(["journal"]);
    expect(afterArticle?.title).toBe("Sunday Journal");
    expect(afterArticle?.properties).toEqual({ weather: "sunny" });
  });

  test("outline.batch calls reconcileOutlineCommentAnchors to orphan deleted/mismatched comments", async () => {
    const harness = await createTestApp({ prefix: "inkade-s3a-cmt-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const nodeKeep = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const nodeDel = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;

    await kernel.proseTree.createDocument(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "outline", title: "Outline Cmt", contentMarkdown: "" },
      { id: docId, actorType: "human", actorId: owner.actorId },
    );
    await kernel.proseTree.createOutlineNode(
      owner.workspaceId,
      { documentId: docId, parentNodeId: null, contentMarkdown: "Keep this quote intact" },
      { id: nodeKeep, actorType: "human", actorId: owner.actorId },
    );
    await kernel.proseTree.createOutlineNode(
      owner.workspaceId,
      { documentId: docId, parentNodeId: null, contentMarkdown: "Delete this bullet" },
      { id: nodeDel, actorType: "human", actorId: owner.actorId },
    );
    const quoteComment = await kernel.object.createComment(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      targetType: "document",
      targetId: docId,
      anchorKind: "text_quote",
      anchor: { quote: "Keep this quote intact", anchorStatus: "anchored", nodeId: nodeKeep },
      bodyMarkdown: "Check phrasing",
      authorType: "human",
      authorId: owner.actorId,
      authorName: "Owner",
    });
    const nodeComment = await kernel.object.createComment(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      targetType: "outline_node",
      targetId: nodeDel,
      anchorKind: "text_quote",
      anchor: { quote: "Delete this bullet", anchorStatus: "anchored" },
      bodyMarkdown: "Will orphan",
      authorType: "human",
      authorId: owner.actorId,
      authorName: "Owner",
    });

    const batchRes = await services.syncPush.push(owner, {
      clientId: "cli_s3a_outline_cmt",
      mutations: [
        {
          mutationId: "mut_s3a_outline_batch_1",
          clientId: "cli_s3a_outline_cmt",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: docId,
            operations: [
              { op: "update", nodeId: nodeKeep, contentMarkdown: "Completely rewritten line" },
              { op: "delete", nodeId: nodeDel },
            ],
          },
        },
      ],
    });
    expect(batchRes.results[0]?.status).toBe("applied");

    const updatedQuoteCmt = await kernel.object.getCommentById(owner.workspaceId, quoteComment.id);
    const updatedNodeCmt = await kernel.object.getCommentById(owner.workspaceId, nodeComment.id);
    expect(updatedQuoteCmt?.anchor?.anchorStatus).toBe("orphaned");
    expect(updatedNodeCmt?.anchor?.anchorStatus).toBe("orphaned");
  });

  test("sync-push-tasks returns status conflict with server entity for stale patch and lifecycle expectedVersion", async () => {
    const harness = await createTestApp({ prefix: "inkade-s3a-tsk-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const taskId = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
    const created = await kernel.work.createTask(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, title: "V1 Task", priority: "p1" },
      { id: taskId },
    );
    await kernel.work.updateTask(owner.workspaceId, created.id, { title: "V2 Task", priority: "p2" });

    const res = await services.syncPush.push(owner, {
      clientId: "cli_s3a_task_conf",
      mutations: [
        {
          mutationId: "mut_tsk_stale_patch",
          clientId: "cli_s3a_task_conf",
          clientSeq: 1,
          partitionKey: `task:${taskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "task",
            entityId: asTaskId(taskId),
            expectedVersion: 1,
            patch: { priority: "p3" },
          },
        },
        {
          mutationId: "mut_tsk_stale_trash",
          clientId: "cli_s3a_task_conf",
          clientSeq: 2,
          partitionKey: `task:${taskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "task",
            entityId: asTaskId(taskId),
            transition: "trash",
            expectedVersion: 1,
          },
        },
      ],
    });
    expect(res.results[0]?.status).toBe("conflict");
    expect(res.results[0]?.conflict?.baseVersion).toBe(1);
    expect(res.results[0]?.conflict?.serverVersion).toBe(2);
    expect(res.results[0]?.entity).toMatchObject({ id: taskId, priority: "p2", version: 2 });

    expect(res.results[1]?.status).toBe("conflict");
    expect(res.results[1]?.conflict?.serverVersion).toBe(2);

    // Trash task to v3, then attempt restore with stale expectedVersion=1 -> status: "conflict"
    await kernel.work.trashTaskTree(owner.workspaceId, taskId);
    const restoreRes = await services.syncPush.push(owner, {
      clientId: "cli_s3a_task_conf",
      mutations: [
        {
          mutationId: "mut_tsk_stale_restore",
          clientId: "cli_s3a_task_conf",
          clientSeq: 3,
          partitionKey: `task:${taskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "task",
            entityId: asTaskId(taskId),
            transition: "restore",
            expectedVersion: 1,
          },
        },
      ],
    });
    expect(restoreRes.results[0]?.status).toBe("conflict");
    expect(restoreRes.results[0]?.conflict?.baseVersion).toBe(1);
  });
});
