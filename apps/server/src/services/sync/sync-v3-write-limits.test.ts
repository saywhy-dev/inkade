import { describe, expect, test } from "bun:test";
import {
  createClientDeterministicId,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type TaskId,
} from "@inkade/core";
import {
  DOCUMENT_TAGS_MAX_COUNT,
  TASK_TAGS_MAX_COUNT,
} from "@inkade/core/validators";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

function makeTags(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function makeInlineTags(count: number, prefix: string): string {
  return makeTags(count, prefix).map((tag) => `#${tag}`).join(" ");
}

describe("R6 Sync V3 merged final-state limits", () => {
  test("handleDocumentPatchMeta enforces merged explicit + inline tags and title limit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-sync-patch-meta-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const seed = await kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Patch Meta Direct",
        tags: makeTags(180, "pd"),
        contentMarkdown: makeInlineTags(19, "qi"),
      },
      { id: docId, actorType: "human", actorId: owner.actorId },
    );

    // Exact 200 (180 explicit + 19 inline + 1 added) succeeds
    const fitRes = await services.syncPush.push(owner, {
      clientId: "cli_pm_fit",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_pm_fit",
          clientId: "cli_pm_fit",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: docId,
            patch: { addTags: ["pm_exact_200"] },
          },
        },
      ],
    });
    expect(fitRes.results[0]?.status).toBe("applied");

    // 201 (add 1 more tag) rejects with VALIDATION_ERROR and keeps version unchanged
    const afterFit = await kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    const overRes = await services.syncPush.push(owner, {
      clientId: "cli_pm_over",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_pm_over",
          clientId: "cli_pm_over",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: docId,
            patch: { addTags: ["pm_over_201"] },
          },
        },
      ],
    });
    expect(overRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    const afterOver = await kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    expect(afterOver?.version).toBe(afterFit?.version);
    expect(afterOver?.tags).toHaveLength(DOCUMENT_TAGS_MAX_COUNT);
    expect(seed.id).toBe(docId);
  });

  test("preserveOfflineDailyPayloadOnRedirect enforces merged tags and title limits", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-sync-daily-redirect-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const dailyDate = "2028-06-01";
    const canonicalDoc = await kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: dailyDate,
        dailyDate,
        contentMarkdown: `Morning notes ${makeInlineTags(20, "di")}`,
        tags: makeTags(179, "de"),
      },
      {
        id: createClientDeterministicId(ID_PREFIXES.document),
        actorType: "human",
        actorId: owner.actorId,
      },
    );

    // Exact 200 (179 explicit + 20 inline + 1 redirected explicit tag) succeeds
    const fitOfflineId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const fitRes = await services.syncPush.push(owner, {
      clientId: "cli_dr_fit",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_dr_fit",
          clientId: "cli_dr_fit",
          clientSeq: 1,
          partitionKey: `doc:${fitOfflineId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: fitOfflineId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Daily Fit",
              dailyDate,
              tags: ["dr_fit_200"],
              contentMarkdown: "Afternoon fit",
            },
          },
        },
      ],
    });
    expect(fitRes.results[0]?.status).toBe("redirected");
    const afterFit = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDoc.id);

    // Redirect adding 1 more tag (total 201) rejects with VALIDATION_ERROR and leaves doc untouched
    const overOfflineId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const overRes = await services.syncPush.push(owner, {
      clientId: "cli_dr_over",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_dr_over",
          clientId: "cli_dr_over",
          clientSeq: 1,
          partitionKey: `doc:${overOfflineId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: overOfflineId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Daily Over",
              dailyDate,
              tags: ["dr_over_201"],
              contentMarkdown: "Should not persist",
            },
          },
        },
      ],
    });
    expect(overRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    const afterOver = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDoc.id);
    expect(afterOver?.version).toBe(afterFit?.version);
    expect(afterOver?.contentMarkdown).not.toContain("Should not persist");
  });

  test("handleDocumentUpdateContent three-way merge enforces merged explicit + inline tags limit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-sync-merge-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const baseMarkdown = "# Title\n\n## Alpha\nbase alpha\n\n## Beta\nbase beta\n";
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Merge Limits Doc",
      tags: makeTags(199, "mg"),
      contentMarkdown: baseMarkdown,
    });
    const baseVersion = doc.version;
    const baseSha = sha256Hex(baseMarkdown);

    // Server edits Alpha section (creates v2)
    const serverMarkdown = "# Title\n\n## Alpha\nserver alpha\n\n## Beta\nbase beta\n";
    await services.document.updateDocument(owner, doc.id, {
      contentMarkdown: serverMarkdown,
      expectedVersion: baseVersion,
    });
    const serverDoc = await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(serverDoc?.version).toBe(baseVersion + 1);

    // Client offline edit on Beta adds 2 inline tags -> 199 explicit + 2 inline = 201 -> rejected
    const localOverMarkdown =
      "# Title\n\n## Alpha\nbase alpha\n\n## Beta\nclient #mg_over1 #mg_over2\n";
    const overRes = await services.syncPush.push(owner, {
      clientId: "cli_mg_over",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_mg_over",
          clientId: "cli_mg_over",
          clientSeq: 1,
          partitionKey: `doc:${doc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "prose.patch",
            documentId: doc.id,
            baseVersion,
            baseContentSha256: baseSha,
            contentMarkdown: localOverMarkdown,
            contentSha256: sha256Hex(localOverMarkdown),
            referencedAttachmentIds: [],
          },
        },
      ],
    });
    expect(overRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    const afterOver = await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterOver?.version).toBe(serverDoc?.version);

    // Client offline edit on Beta adds 1 inline tag -> 199 explicit + 1 inline = 200 -> merged!
    const localFitMarkdown = "# Title\n\n## Alpha\nbase alpha\n\n## Beta\nclient #mg_fit1\n";
    const fitRes = await services.syncPush.push(owner, {
      clientId: "cli_mg_fit",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_mg_fit",
          clientId: "cli_mg_fit",
          clientSeq: 1,
          partitionKey: `doc:${doc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "prose.patch",
            documentId: doc.id,
            baseVersion,
            baseContentSha256: baseSha,
            contentMarkdown: localFitMarkdown,
            contentSha256: sha256Hex(localFitMarkdown),
            referencedAttachmentIds: [],
          },
        },
      ],
    });
    expect(fitRes.results[0]?.status).toBe("merged");
    expect(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).toBe(2 * 1024 * 1024);
  });

  test("handleTaskCreate enforces merged explicit + quick-syntax inline tags limit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-sync-task-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();

    const fitTaskId = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
    const fitRes = await services.syncPush.push(owner, {
      clientId: "cli_tsk_fit",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_tsk_fit",
          clientId: "cli_tsk_fit",
          clientSeq: 1,
          partitionKey: `task:${fitTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "task",
            entityId: fitTaskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              title: "Task exact #tk_exact_100",
              tags: makeTags(TASK_TAGS_MAX_COUNT - 1, "tk"),
              parseQuickSyntax: true,
            },
          },
        },
      ],
    });
    expect(fitRes.results[0]?.status).toBe("applied");

    const overTaskId = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
    const overRes = await services.syncPush.push(owner, {
      clientId: "cli_tsk_over",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_tsk_over",
          clientId: "cli_tsk_over",
          clientSeq: 1,
          partitionKey: `task:${overTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "task",
            entityId: overTaskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              title: "Task over #tk_over_101",
              tags: makeTags(TASK_TAGS_MAX_COUNT, "tk"),
              parseQuickSyntax: true,
            },
          },
        },
      ],
    });
    expect(overRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(await kernel.work.getTaskById(owner.workspaceId, overTaskId)).toBeNull();
  });

  test("handleDocumentPatchMeta enforces merged explicit + outline_nodes inline tags on outline docs", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-sync-outline-meta-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const outline = await services.outline.getOrCreateDailyOutline(owner, "2028-07-01");
    await services.outline.createNode(owner, {
      documentId: outline.document.id,
      parentNodeId: null,
      contentMarkdown: makeInlineTags(19, "oi"),
    });

    // Exact 200 (181 explicit + 19 inline on outline_nodes) succeeds
    const fitRes = await services.syncPush.push(owner, {
      clientId: "cli_om_fit",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_om_fit",
          clientId: "cli_om_fit",
          clientSeq: 1,
          partitionKey: `doc:${outline.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: outline.document.id,
            patch: { addTags: makeTags(181, "oe") },
          },
        },
      ],
    });
    expect(fitRes.results[0]?.status).toBe("applied");

    // 201 (remove synced inline tag oi0 from explicit tags while #oi0 still lives in outline_nodes, then add 1 tag)
    const afterFit = await kernel.proseTree.getDocumentById(owner.workspaceId, outline.document.id);
    const overRes = await services.syncPush.push(owner, {
      clientId: "cli_om_over",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_om_over",
          clientId: "cli_om_over",
          clientSeq: 1,
          partitionKey: `doc:${outline.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: outline.document.id,
            patch: { removeTags: ["oi0"], addTags: ["oe_over_201"] },
          },
        },
      ],
    });
    expect(overRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    const afterOver = await kernel.proseTree.getDocumentById(owner.workspaceId, outline.document.id);
    expect(afterOver?.version).toBe(afterFit?.version);
    expect(afterOver?.tags).toHaveLength(DOCUMENT_TAGS_MAX_COUNT);
  });

  test("syncPermittedMirrorSiblings rejects Sync V3 outline update that pushes a mirror sibling past the 2 MiB limit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-sync-mirror-limit-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();

    const smallOutline = await services.outline.getOrCreateDailyOutline(owner, "2028-07-02");
    const bigSiblingOutline = await services.outline.getOrCreateDailyOutline(owner, "2028-07-03");
    const sourceNode = await services.outline.createNode(owner, {
      documentId: smallOutline.document.id,
      parentNodeId: null,
      contentMarkdown: "tiny-sync-mirror",
    });
    const mirrorRes = await services.outline.createMirrorNode(owner, sourceNode.id, {
      targetDocumentId: bigSiblingOutline.document.id,
      parentNodeId: null,
    });
    const chunk = "m".repeat(200_000);
    await services.outline.batchMutate(owner, {
      documentId: bigSiblingOutline.document.id,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create",
        tempId: `sm_big_${i}`,
        parentNodeId: null,
        contentMarkdown: chunk,
      })),
    });

    const overRes = await services.syncPush.push(owner, {
      clientId: "cli_sync_mirror_over",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_sync_mirror_over",
          clientId: "cli_sync_mirror_over",
          clientSeq: 1,
          partitionKey: `doc:${smallOutline.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: smallOutline.document.id,
            operations: [
              {
                op: "update",
                nodeId: sourceNode.id,
                contentMarkdown: "x".repeat(150_000),
              },
            ],
          },
        },
      ],
    });
    expect(overRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    const sourceAfter = await kernel.proseTree.getOutlineNodeById(
      smallOutline.document.id,
      sourceNode.id,
    );
    const mirrorAfter = await kernel.proseTree.getOutlineNodeById(
      bigSiblingOutline.document.id,
      mirrorRes.node.id,
    );
    expect(sourceAfter?.contentMarkdown).toBe("tiny-sync-mirror");
    expect(mirrorAfter?.contentMarkdown).toBe("tiny-sync-mirror");
  });
});
