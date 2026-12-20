import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  createClientDeterministicId,
  createOutlineNodeInputSchema,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  outlineNodeBaselineFieldsSchema,
  syncMutationOpSchema,
  updateOutlineNodeInputSchema,
  type OutlineNodeId,
} from "@inkade/core";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

function makeInlineTags(count: number, prefix: string): string {
  return Array.from({ length: count }, (_, i) => `#${prefix}${i}`).join(" ");
}

async function postJson(
  app: { request(path: string, init?: RequestInit): Response | Promise<Response> },
  path: string,
  body: unknown,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function patchJson(
  app: { request(path: string, init?: RequestInit): Response | Promise<Response> },
  path: string,
  body: unknown,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const res = await app.request(path, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe("R6 outline limits across schemas, REST, MCP (docId-less), and Sync V3", () => {
  test("core Zod schemas enforce noteMarkdown and daily.append contentMarkdown/noteMarkdown bounds", () => {
    const docId = asDocumentId("doc_schema_bounds");
    const exact = "n".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    const over = `${exact}n`;

    expect(
      createOutlineNodeInputSchema.safeParse({
        documentId: docId,
        contentMarkdown: "ok",
        noteMarkdown: exact,
      }).success,
    ).toBe(true);
    expect(
      createOutlineNodeInputSchema.safeParse({
        documentId: docId,
        contentMarkdown: "ok",
        noteMarkdown: over,
      }).success,
    ).toBe(false);

    expect(updateOutlineNodeInputSchema.safeParse({ noteMarkdown: exact }).success).toBe(true);
    expect(updateOutlineNodeInputSchema.safeParse({ noteMarkdown: over }).success).toBe(false);

    expect(outlineNodeBaselineFieldsSchema.safeParse({ noteMarkdown: exact }).success).toBe(true);
    expect(outlineNodeBaselineFieldsSchema.safeParse({ noteMarkdown: over }).success).toBe(false);

    const nodeId = asOutlineNodeId("nod_schema_bounds");
    expect(
      syncMutationOpSchema.safeParse({
        op: "daily.append",
        entityId: docId,
        date: "2026-04-20",
        nodeId,
        input: { contentMarkdown: exact, noteMarkdown: exact },
      }).success,
    ).toBe(true);
    expect(
      syncMutationOpSchema.safeParse({
        op: "daily.append",
        entityId: docId,
        date: "2026-04-20",
        nodeId,
        input: { contentMarkdown: over },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "daily.append",
        entityId: docId,
        date: "2026-04-20",
        nodeId,
        input: { contentMarkdown: "ok", noteMarkdown: over },
      }).success,
    ).toBe(false);
  });

  test("REST outline create/update/batch/rollover enforce per-node and merged outline limits", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-rest-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();

    const daily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-05-01");
    const exact = "a".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);

    // REST create: exact passes, +1 rejects with 400
    const createdOk = await postJson(instance.app, "/api/v1/outline-nodes", {
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: "ok",
      noteMarkdown: exact,
    });
    expect(createdOk.status).toBe(201);
    const createdNodeId = (createdOk.json.node as { id: string }).id as OutlineNodeId;

    const createdOver = await postJson(instance.app, "/api/v1/outline-nodes", {
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: "over",
      noteMarkdown: `${exact}x`,
    });
    expect(createdOver.status).toBe(400);

    // REST patch: +1 noteMarkdown rejects with 400
    const patchedOver = await patchJson(instance.app, `/api/v1/outline-nodes/${createdNodeId}`, {
      noteMarkdown: `${exact}x`,
    });
    expect(patchedOver.status).toBe(400);

    // Seed 9 more 200k nodes via REST batch (total 2_000_002 + newlines = ~2_000_012 <= 2 MiB)
    const batchSeed = await postJson(instance.app, "/api/v1/outline-nodes/batch", {
      documentId: daily.document.id,
      operations: Array.from({ length: 9 }, (_, i) => ({
        op: "create",
        tempId: `s_${i}`,
        parentNodeId: null,
        contentMarkdown: exact,
      })),
    });
    expect(batchSeed.status).toBe(200);
    const beforeCount = (await instance.kernel.proseTree.listOutlineNodes(daily.document.id)).length;

    // REST create pushing merged outline past 2 MiB rejects and persists nothing
    const restMergedCreateOver = await postJson(instance.app, "/api/v1/outline-nodes", {
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: "z".repeat(120_000),
    });
    expect(restMergedCreateOver.status).toBe(400);
    expect(await instance.kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(
      beforeCount,
    );

    // REST patch without documentId pushing merged outline past 2 MiB rejects and keeps node unchanged
    const restMergedPatchOver = await patchJson(
      instance.app,
      `/api/v1/outline-nodes/${createdNodeId}`,
      { contentMarkdown: "z".repeat(150_000) },
    );
    expect(restMergedPatchOver.status).toBe(400);

    // REST batch without top-level documentId pushing merged outline past 2 MiB rejects
    const restDocIdLessBatchOver = await postJson(instance.app, "/api/v1/outline-nodes/batch", {
      operations: [
        { op: "update", nodeId: createdNodeId, contentMarkdown: "z".repeat(150_000) },
      ],
    });
    expect(restDocIdLessBatchOver.status).toBe(400);

    // Verify existing node content was never modified by rejected attempts
    const preserved = await instance.kernel.proseTree.getOutlineNodeById(
      daily.document.id,
      createdNodeId,
    );
    expect(preserved?.contentMarkdown).toBe("ok");

    // REST rollover pushing target outline past 2 MiB rejects with 400 and leaves target untouched
    const sourceDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-05-02");
    await instance.services.outline.createNode(owner, {
      documentId: sourceDaily.document.id,
      parentNodeId: null,
      contentMarkdown: "r".repeat(150_000),
      checked: false,
    });
    const rolloverOver = await postJson(instance.app, "/api/v1/outline-nodes/rollover", {
      fromDocumentId: sourceDaily.document.id,
      toDocumentId: daily.document.id,
    });
    expect(rolloverOver.status).toBe(400);
    expect(await instance.kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(
      beforeCount,
    );

    // Merged inline tags cap (200 pass, 201 reject) on REST outline create
    const tagDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-05-03");
    const seedTags = await postJson(instance.app, "/api/v1/outline-nodes", {
      documentId: tagDaily.document.id,
      parentNodeId: null,
      contentMarkdown: makeInlineTags(199, "ro"),
    });
    expect(seedTags.status).toBe(201);
    const exactTag200 = await postJson(instance.app, "/api/v1/outline-nodes", {
      documentId: tagDaily.document.id,
      parentNodeId: null,
      contentMarkdown: "#ro199",
    });
    expect(exactTag200.status).toBe(201);
    const tag201 = await postJson(instance.app, "/api/v1/outline-nodes", {
      documentId: tagDaily.document.id,
      parentNodeId: null,
      contentMarkdown: "#ro200",
    });
    expect(tag201.status).toBe(400);
  });

  test("Sync V3 outline.batch and daily.append enforce per-node and merged outline limits with zero persistence", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-sync-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const daily = await services.outline.getOrCreateDailyOutline(owner, "2026-05-10");
    const chunk = "c".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);

    // Seed 10 nodes of 200k each = 2_000_000 + 9 newlines = 2_000_009 bytes (fits under 2 MiB = 2_097_152)
    await services.outline.batchMutate(owner, {
      documentId: daily.document.id,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create",
        tempId: `seed_${i}`,
        parentNodeId: null,
        contentMarkdown: chunk,
      })),
    });
    const initialNodes = await kernel.proseTree.listOutlineNodes(daily.document.id);
    const remainingBudget = DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - 2_000_010;
    expect(remainingBudget).toBeGreaterThan(0);

    // Sync V3 outline.batch exact fit passes
    const fitNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const fitRes = await services.syncPush.push(owner, {
      clientId: "cli_r6_outline_fit",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: "mut_r6_outline_fit",
          clientId: "cli_r6_outline_fit",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: fitNodeId,
                parentNodeId: null,
                contentMarkdown: "f".repeat(remainingBudget),
                checked: null,
                collapsed: false,
              },
            ],
          },
        },
      ],
    });
    expect(fitRes.results[0]?.status).toBe("applied");

    // Sync V3 outline.batch +1 over merged 2 MiB rejects with VALIDATION_ERROR and persists nothing
    const overBatchNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const countAfterFit = (await kernel.proseTree.listOutlineNodes(daily.document.id)).length;
    const overBatchRes = await services.syncPush.push(owner, {
      clientId: "cli_r6_outline_over",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: "mut_r6_outline_over",
          clientId: "cli_r6_outline_over",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: overBatchNodeId,
                parentNodeId: null,
                contentMarkdown: "x",
                checked: null,
                collapsed: false,
              },
            ],
          },
        },
      ],
    });
    expect(overBatchRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(await kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(countAfterFit);

    // Sync V3 daily.append +1 over merged 2 MiB rejects with VALIDATION_ERROR and persists nothing
    const overDailyNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const overDailyRes = await services.syncPush.push(owner, {
      clientId: "cli_r6_daily_over",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: "mut_r6_daily_over",
          clientId: "cli_r6_daily_over",
          clientSeq: 1,
          partitionKey: "daily:2026-05-10",
          createdAt: new Date().toISOString(),
          op: {
            op: "daily.append",
            entityId: daily.document.id,
            date: "2026-05-10",
            nodeId: overDailyNodeId,
            input: { contentMarkdown: "y" },
          },
        },
      ],
    });
    expect(overDailyRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(await kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(countAfterFit);
    expect(initialNodes.length).toBe(10);

    // Sync V3 daily.append merged inline tags over 200 rejects
    const tagDaily = await services.outline.getOrCreateDailyOutline(owner, "2026-05-11");
    await services.outline.createNode(owner, {
      documentId: tagDaily.document.id,
      parentNodeId: null,
      contentMarkdown: makeInlineTags(200, "sd"),
    });
    const tagOverRes = await services.syncPush.push(owner, {
      clientId: "cli_r6_daily_tags",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: "mut_r6_daily_tags_over",
          clientId: "cli_r6_daily_tags",
          clientSeq: 1,
          partitionKey: "daily:2026-05-11",
          createdAt: new Date().toISOString(),
          op: {
            op: "daily.append",
            entityId: tagDaily.document.id,
            date: "2026-05-11",
            nodeId: createClientDeterministicId(ID_PREFIXES.outlineNode),
            input: { contentMarkdown: "#sd200" },
          },
        },
      ],
    });
    expect(tagOverRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(await kernel.proseTree.listOutlineNodes(tagDaily.document.id)).toHaveLength(1);
  });

  test("REST PATCH /api/v1/documents/:id enforces explicit + outline_nodes inline tags and mirror cluster enforces sibling outline limits", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-patch-mirror-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();

    // P2: REST PATCH /documents/:id on outline doc merging explicit tags + node inline tags
    const tagOutline = await services.outline.getOrCreateDailyOutline(owner, "2026-06-01");
    await services.outline.createNode(owner, {
      documentId: tagOutline.document.id,
      parentNodeId: null,
      contentMarkdown: makeInlineTags(19, "ni"),
    });
    const explicit181 = Array.from({ length: 181 }, (_, i) => `ne${i}`);
    const patchExact200 = await patchJson(
      instance.app,
      `/api/v1/documents/${tagOutline.document.id}`,
      { tags: explicit181 },
    );
    expect(patchExact200.status).toBe(200);

    const beforeOver = await kernel.proseTree.getDocumentById(
      owner.workspaceId,
      tagOutline.document.id,
    );
    const patchOver201 = await patchJson(
      instance.app,
      `/api/v1/documents/${tagOutline.document.id}`,
      { tags: [...explicit181, "ne_over_201"] },
    );
    expect(patchOver201.status).toBe(400);
    const afterOver = await kernel.proseTree.getDocumentById(
      owner.workspaceId,
      tagOutline.document.id,
    );
    expect(afterOver?.version).toBe(beforeOver?.version);
    expect(afterOver?.tags).toHaveLength(181);

    // P3: Editing a small outline node mirrored into a near-limit sibling outline must fail closed
    const smallOutline = await services.outline.getOrCreateDailyOutline(owner, "2026-06-02");
    const bigSiblingOutline = await services.outline.getOrCreateDailyOutline(owner, "2026-06-03");
    const sourceNode = await services.outline.createNode(owner, {
      documentId: smallOutline.document.id,
      parentNodeId: null,
      contentMarkdown: "tiny",
    });
    const mirrorRes = await services.outline.createMirrorNode(owner, sourceNode.id, {
      targetDocumentId: bigSiblingOutline.document.id,
      parentNodeId: null,
    });
    const chunk = "m".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    await services.outline.batchMutate(owner, {
      documentId: bigSiblingOutline.document.id,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create",
        tempId: `big_${i}`,
        parentNodeId: null,
        contentMarkdown: chunk,
      })),
    });

    const mirrorOver = await patchJson(
      instance.app,
      `/api/v1/outline-nodes/${sourceNode.id}`,
      { contentMarkdown: "x".repeat(150_000) },
    );
    expect(mirrorOver.status).toBe(400);
    const sourceAfter = await kernel.proseTree.getOutlineNodeById(
      smallOutline.document.id,
      sourceNode.id,
    );
    const mirrorAfter = await kernel.proseTree.getOutlineNodeById(
      bigSiblingOutline.document.id,
      mirrorRes.node.id,
    );
    expect(sourceAfter?.contentMarkdown).toBe("tiny");
    expect(mirrorAfter?.contentMarkdown).toBe("tiny");
  });
});
