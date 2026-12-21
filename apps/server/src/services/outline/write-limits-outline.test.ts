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
  SYNC_WIRE_PROTOCOL_VERSION,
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
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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

  test("intra-batch create then update enforces merged outline limits and create then delete releases budget", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-intra-batch-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const daily = await services.outline.getOrCreateDailyOutline(owner, "2026-06-10");
    const chunk = "k".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);

    // Seed 10 nodes of 200k each = ~2_000_009 bytes (leaves ~97_143 bytes below 2 MiB)
    await services.outline.batchMutate(owner, {
      documentId: daily.document.id,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create",
        tempId: `intra_seed_${i}`,
        parentNodeId: null,
        contentMarkdown: chunk,
      })),
    });
    const seededCount = (await kernel.proseTree.listOutlineNodes(daily.document.id)).length;

    // P2: Same Sync V3 outline.batch creates a small node(id) then updates that same node(id)
    // to exceed the merged 2 MiB document limit; must reject with zero persistence.
    const intraBypassId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const bypassRes = await services.syncPush.push(owner, {
      clientId: "cli_intra_bypass",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_intra_bypass",
          clientId: "cli_intra_bypass",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: intraBypassId,
                parentNodeId: null,
                contentMarkdown: "tiny",
                checked: null,
                collapsed: false,
              },
              {
                op: "update",
                nodeId: intraBypassId,
                contentMarkdown: "x".repeat(150_000),
              },
            ],
          },
        },
      ],
    });
    expect(bypassRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(await kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(seededCount);

    // Same batch create(id, 150k) then delete(id) leaves merged size unchanged and must succeed.
    const intraDeleteId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const createDeleteRes = await services.syncPush.push(owner, {
      clientId: "cli_intra_delete",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_intra_delete",
          clientId: "cli_intra_delete",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: intraDeleteId,
                parentNodeId: null,
                contentMarkdown: "d".repeat(150_000),
                checked: null,
                collapsed: false,
              },
              {
                op: "delete",
                nodeId: intraDeleteId,
              },
            ],
          },
        },
      ],
    });
    expect(createDeleteRes.results[0]?.status).toBe("applied");

    // Intra-batch create(parent) -> create(child) -> delete(parent) must cascade-exclude child.
    const parentId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const childId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const subtreeDeleteRes = await services.syncPush.push(owner, {
      clientId: "cli_intra_subtree_del",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_intra_subtree_del",
          clientId: "cli_intra_subtree_del",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: parentId,
                parentNodeId: null,
                contentMarkdown: "p",
                checked: null,
                collapsed: false,
              },
              {
                op: "create",
                id: childId,
                parentNodeId: parentId,
                contentMarkdown: "c".repeat(150_000),
                checked: null,
                collapsed: false,
              },
              {
                op: "delete",
                nodeId: parentId,
              },
            ],
          },
        },
      ],
    });
    expect(subtreeDeleteRes.results[0]?.status).toBe("applied");
  });

  test("intra-batch move out of deleted parent preserves moved subtree budget and move into deleted parent frees budget", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-move-limit-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const daily = await services.outline.getOrCreateDailyOutline(owner, "2026-06-20");
    const chunk = "m".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);

    // Seed: oldParent -> bigChild (200k), plus parentToDelete (tiny), plus 9 root nodes (200k each).
    // Total active ~= 2_000_020 bytes (remaining budget ~= 97_132 bytes below 2 MiB).
    const seeded = await services.outline.batchMutate(owner, {
      documentId: daily.document.id,
      operations: [
        { op: "create", tempId: "old_parent", parentNodeId: null, contentMarkdown: "old-parent" },
        { op: "create", tempId: "big_child", parentNodeId: "old_parent", contentMarkdown: chunk },
        { op: "create", tempId: "del_parent", parentNodeId: null, contentMarkdown: "del-parent" },
        ...Array.from({ length: 9 }, (_, i) => ({
          op: "create" as const,
          tempId: `mv_seed_${i}`,
          parentNodeId: null,
          contentMarkdown: chunk,
        })),
      ],
    });
    const oldParentId = seeded.tempIdMap.old_parent!;
    const bigChildId = seeded.tempIdMap.big_child!;
    const delParentId = seeded.tempIdMap.del_parent!;
    const seededCount = (await kernel.proseTree.listOutlineNodes(daily.document.id)).length;

    // 1. Sync V3 bypass: move(bigChild -> root) + delete(oldParent) + create(150k) MUST reject.
    const syncBypassCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const syncBypassRes = await services.syncPush.push(owner, {
      clientId: "cli_move_bypass",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_move_bypass",
          clientId: "cli_move_bypass",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              { op: "move", nodeId: bigChildId, parentNodeId: null },
              { op: "delete", nodeId: oldParentId },
              {
                op: "create",
                id: syncBypassCreateId,
                parentNodeId: null,
                contentMarkdown: "x".repeat(150_000),
                checked: null,
                collapsed: false,
              },
            ],
          },
        },
      ],
    });
    expect(syncBypassRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(await kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(seededCount);

    // 2. REST bypass: move(bigChild -> root) + delete(oldParent) + create(150k) MUST return 400.
    const restBypassRes = await postJson(instance.app, "/api/v1/outline-nodes/batch", {
      documentId: daily.document.id,
      operations: [
        { op: "move", nodeId: bigChildId, parentNodeId: null },
        { op: "delete", nodeId: oldParentId },
        { op: "create", tempId: "over_rest", parentNodeId: null, contentMarkdown: "x".repeat(150_000) },
      ],
    });
    expect(restBypassRes.status).toBe(400);
    expect(await kernel.proseTree.listOutlineNodes(daily.document.id)).toHaveLength(seededCount);

    // 3. Opposite direction (Sync V3): move(bigChild -> delParent) + delete(delParent) + create(150k) MUST succeed.
    const syncFreeCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const syncFreeRes = await services.syncPush.push(owner, {
      clientId: "cli_move_into_del",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_move_into_del",
          clientId: "cli_move_into_del",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              { op: "move", nodeId: bigChildId, parentNodeId: delParentId },
              { op: "delete", nodeId: delParentId },
              {
                op: "create",
                id: syncFreeCreateId,
                parentNodeId: null,
                contentMarkdown: "y".repeat(150_000),
                checked: null,
                collapsed: false,
              },
            ],
          },
        },
      ],
    });
    expect(syncFreeRes.results[0]?.status).toBe("applied");

    // 4. Opposite direction (REST): move(newBig -> newDelParent) + delete(newDelParent) + create(150k) MUST return 200.
    const restDelParent = await services.outline.createNode(owner, {
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: "rest-del-parent",
    });
    const restFreeRes = await postJson(instance.app, "/api/v1/outline-nodes/batch", {
      documentId: daily.document.id,
      operations: [
        { op: "move", nodeId: syncFreeCreateId, parentNodeId: restDelParent.id },
        { op: "delete", nodeId: restDelParent.id },
        { op: "create", tempId: "ok_rest", parentNodeId: null, contentMarkdown: "z".repeat(150_000) },
      ],
    });
    expect(restFreeRes.status).toBe(200);
  });

  test("createNodeOp rolls back the new mirror node atomically when mirror sibling sync exceeds limit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-create-mirror-tx-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();

    const smallOutline = await services.outline.getOrCreateDailyOutline(owner, "2026-06-11");
    const bigSiblingOutline = await services.outline.getOrCreateDailyOutline(owner, "2026-06-12");
    const sourceNode = await services.outline.createNode(owner, {
      documentId: smallOutline.document.id,
      parentNodeId: null,
      contentMarkdown: "tiny-source",
    });
    const mirrorInBig = await services.outline.createMirrorNode(owner, sourceNode.id, {
      targetDocumentId: bigSiblingOutline.document.id,
      parentNodeId: null,
    });
    const chunk = "s".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    await services.outline.batchMutate(owner, {
      documentId: bigSiblingOutline.document.id,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create",
        tempId: `tx_big_${i}`,
        parentNodeId: null,
        contentMarkdown: chunk,
      })),
    });
    const smallCountBefore = (await kernel.proseTree.listOutlineNodes(smallOutline.document.id)).length;
    const bigCountBefore = (await kernel.proseTree.listOutlineNodes(bigSiblingOutline.document.id)).length;
    const emitted: string[] = [];
    const unsubscribe = instance.sseHub.onPublish((event) => {
      if (event.type === "entity.changed") emitted.push(event.type);
    });
    try {
      // Direct service call (outside CommandPipeline's outer HTTP tx) creates a new mirror node
      // in smallOutline that passes smallOutline's own limit, then triggers syncMirrorClusterOp
      // against mirrorInBig in bigSiblingOutline (>2 MiB); createNodeOp MUST wrap mirror sync in
      // the same tx so the new node itself rolls back.
      let threw = false;
      try {
        await services.outline.createNode(owner, {
          documentId: smallOutline.document.id,
          parentNodeId: null,
          contentMarkdown: "z".repeat(150_000),
          mirrorOfNodeId: sourceNode.id,
        });
      } catch (err) {
        threw = true;
        expect((err as { code?: string }).code).toBe("VALIDATION_ERROR");
      }
      expect(threw).toBe(true);
    } finally {
      unsubscribe();
    }

    expect(await kernel.proseTree.listOutlineNodes(smallOutline.document.id)).toHaveLength(
      smallCountBefore,
    );
    expect(await kernel.proseTree.listOutlineNodes(bigSiblingOutline.document.id)).toHaveLength(
      bigCountBefore,
    );
    const sourceAfter = await kernel.proseTree.getOutlineNodeById(
      smallOutline.document.id,
      sourceNode.id,
    );
    const mirrorAfter = await kernel.proseTree.getOutlineNodeById(
      bigSiblingOutline.document.id,
      mirrorInBig.node.id,
    );
    expect(sourceAfter?.contentMarkdown).toBe("tiny-source");
    expect(mirrorAfter?.contentMarkdown).toBe("tiny-source");
    expect(emitted).toHaveLength(0);
  });

  test("Sync V3 create(missing/deleted parent)+delete and resurrect->move->delete cannot bypass 2 MiB outline limits", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-outline-resurrect-bypass-",
      inMemory: true,
    });
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const daily = await services.outline.getOrCreateDailyOutline(owner, "2026-06-21");
    const chunk = "r".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);

    // Seed: liveG (200k) -> delP (will be deleted) -> delC (will be deleted), plus 9 root nodes (200k each).
    // Active total after deleting delP subtree ~= 2_000_000 bytes (remaining budget ~= 97_152 bytes).
    const seeded = await services.outline.batchMutate(owner, {
      documentId: daily.document.id,
      operations: [
        { op: "create", tempId: "live_g", parentNodeId: null, contentMarkdown: chunk },
        { op: "create", tempId: "del_p", parentNodeId: "live_g", contentMarkdown: "del-p" },
        { op: "create", tempId: "del_c", parentNodeId: "del_p", contentMarkdown: "del-c" },
        ...Array.from({ length: 9 }, (_, i) => ({
          op: "create" as const,
          tempId: `res_seed_${i}`,
          parentNodeId: null,
          contentMarkdown: chunk,
        })),
      ],
    });
    const liveGId = seeded.tempIdMap.live_g!;
    const delPId = seeded.tempIdMap.del_p!;
    const delCId = seeded.tempIdMap.del_c!;
    await services.outline.batchMutate(owner, {
      documentId: daily.document.id,
      operations: [{ op: "delete", nodeId: delPId }],
    });

    const activeCountBefore = (await kernel.proseTree.listOutlineNodes(daily.document.id)).filter(
      (n) => n.deletedAt === null,
    ).length;

    // 1. Create under deleted/missing parent + delete that parent MUST reject and persist nothing.
    const createUnderDeletedId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const missingParentId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const createUnderMissingId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const bypassCreateDeleteRes = await services.syncPush.push(owner, {
      clientId: "cli_resurrect_bypass",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_create_deleted_parent",
          clientId: "cli_resurrect_bypass",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: createUnderDeletedId,
                parentNodeId: delPId,
                contentMarkdown: "x".repeat(150_000),
                checked: null,
                collapsed: false,
              },
              { op: "delete", nodeId: delPId },
            ],
          },
        },
        {
          mutationId: "mut_create_missing_parent",
          clientId: "cli_resurrect_bypass",
          clientSeq: 2,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              {
                op: "create",
                id: createUnderMissingId,
                parentNodeId: missingParentId,
                contentMarkdown: "x".repeat(150_000),
                checked: null,
                collapsed: false,
              },
              { op: "delete", nodeId: missingParentId },
            ],
          },
        },
      ],
    });
    expect(bypassCreateDeleteRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
    expect(bypassCreateDeleteRes.results[1]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });

    // 2. Resurrect deleted child C (whose deleted parent P sits under live G), move G -> C (cycle),
    // delete C, and create 150k node MUST reject and keep G intact without persisting >2 MiB.
    const overCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode) as OutlineNodeId;
    const resurrectCycleRes = await services.syncPush.push(owner, {
      clientId: "cli_resurrect_cycle",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_resurrect_move_delete",
          clientId: "cli_resurrect_cycle",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              { op: "update", nodeId: delCId, contentMarkdown: "resurrected-c" },
              { op: "move", nodeId: liveGId, parentNodeId: delCId },
              { op: "delete", nodeId: delCId },
              {
                op: "create",
                id: overCreateId,
                parentNodeId: null,
                contentMarkdown: "y".repeat(150_000),
                checked: null,
                collapsed: false,
              },
            ],
          },
        },
      ],
    });
    expect(resurrectCycleRes.results[0]).toMatchObject({
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });

    const activeNodesAfter = (await kernel.proseTree.listOutlineNodes(daily.document.id)).filter(
      (n) => n.deletedAt === null,
    );
    expect(activeNodesAfter).toHaveLength(activeCountBefore);
    expect(activeNodesAfter.some((n) => n.id === liveGId)).toBe(true);
    expect(activeNodesAfter.some((n) => n.id === overCreateId)).toBe(false);
  });
});
