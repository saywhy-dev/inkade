import { describe, expect, test } from "bun:test";
import { asEntityCommentId, asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { registerAutoCleanup, startTestServer } from "../../test/harness.ts";

registerAutoCleanup();

describe("S4.3a entity create Idempotency-Key coverage (K09)", () => {
  test("spaces, projects, objects, entity-links, and outline nodes return 201 once, 200 on replay, and 409 on payload mismatch", async () => {
    const server = await startTestServer({ prefix: "inkade-s43a-idem-", inMemory: true });
    const pokes: string[] = [];
    server.instance.sseHub.onPublish((evt) => {
      if (evt.type === "sync.poke") pokes.push((evt.payload as { reason: string }).reason);
    });
    const postJson = (path: string, body: unknown, key: string) =>
      server.instance.app.request(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify(body),
      });

    // 1. Space create
    const spaceBody = { parentId: null, name: "Idem Space", slug: "idem-space" };
    const space1 = await postJson("/api/v1/spaces", spaceBody, "idem-space-key-001");
    expect(space1.status).toBe(201);
    const createdSpace = (await space1.json()) as { space: { id: string; name: string } };
    const space2 = await postJson("/api/v1/spaces", spaceBody, "idem-space-key-001");
    expect(space2.status).toBe(200);
    expect(((await space2.json()) as { space: { id: string } }).space.id).toBe(createdSpace.space.id);
    const spaceMismatch = await postJson(
      "/api/v1/spaces",
      { ...spaceBody, name: "Different Space" },
      "idem-space-key-001",
    );
    expect(spaceMismatch.status).toBe(409);

    // Distinct idempotency key with same space name must NOT silently skip (no name-based dedupe).
    const spaceDistinct = await postJson(
      "/api/v1/spaces",
      { parentId: null, name: "Idem Space", slug: "idem-space-2" },
      "idem-space-key-002",
    );
    expect(spaceDistinct.status).toBe(201);
    expect(((await spaceDistinct.json()) as { space: { id: string } }).space.id).not.toBe(
      createdSpace.space.id,
    );

    // 2. Project create
    const projectBody = {
      spaceId: createdSpace.space.id,
      name: "Idem Project",
      keyPrefix: "IDM",
    };
    const proj1 = await postJson("/api/v1/projects", projectBody, "idem-project-key-001");
    expect(proj1.status).toBe(201);
    const createdProject = (await proj1.json()) as { project: { id: string } };
    const proj2 = await postJson("/api/v1/projects", projectBody, "idem-project-key-001");
    expect(proj2.status).toBe(200);
    const replayedProjectBody = (await proj2.json()) as { project: { id: string; taskStats?: unknown } };
    expect(replayedProjectBody.project.id).toBe(createdProject.project.id);
    expect(replayedProjectBody.project.taskStats).toBeUndefined();
    const projMismatch = await postJson(
      "/api/v1/projects",
      { ...projectBody, name: "Other Project" },
      "idem-project-key-001",
    );
    expect(projMismatch.status).toBe(409);

    // 3. Object create
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    await client.objectTypes.create({
      typeId: "custom:idem_item",
      name: "Idem Item",
      pluralName: "Idem Items",
      allowAgentWrite: true,
    });
    const objBody = {
      typeId: "custom:idem_item",
      spaceId: createdSpace.space.id,
      title: "Idem Object",
      data: { score: 42 },
    };
    const obj1 = await postJson("/api/v1/objects", objBody, "idem-object-key-001");
    expect(obj1.status).toBe(201);
    const createdObj = (await obj1.json()) as { object: { id: string } };
    const obj2 = await postJson("/api/v1/objects", objBody, "idem-object-key-001");
    expect(obj2.status).toBe(200);
    expect(((await obj2.json()) as { object: { id: string } }).object.id).toBe(createdObj.object.id);
    const objMismatch = await postJson(
      "/api/v1/objects",
      { ...objBody, title: "Changed Object" },
      "idem-object-key-001",
    );
    expect(objMismatch.status).toBe(409);

    // Same title with a new key MUST create a second distinct object.
    const objDistinct = await client.objects.create(
      {
        typeId: "custom:idem_item",
        spaceId: asSpaceId(createdSpace.space.id),
        title: "Idem Object",
        data: { score: 42 },
      },
      { idempotencyKey: "idem-object-key-002" },
    );
    expect(objDistinct.id).not.toBe(createdObj.object.id);

    // 4. Entity link create
    const doc = await client.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Link Source",
      contentMarkdown: "Body",
    });
    const linkBody = {
      srcType: "document",
      srcId: doc.id,
      dstType: "project",
      dstId: createdProject.project.id,
      relationKind: "relates_to",
    };
    const link1 = await postJson("/api/v1/entity-links", linkBody, "idem-link-key-001");
    expect(link1.status).toBe(201);
    const createdLink = (await link1.json()) as { link: { id: string } };
    const link2 = await postJson("/api/v1/entity-links", linkBody, "idem-link-key-001");
    expect(link2.status).toBe(200);
    expect(((await link2.json()) as { link: { id: string } }).link.id).toBe(createdLink.link.id);
    const linkMismatch = await postJson(
      "/api/v1/entity-links",
      { ...linkBody, relationKind: "blocks" },
      "idem-link-key-001",
    );
    expect(linkMismatch.status).toBe(409);

    // 5. Outline node create & batch create
    const outlineDoc = await client.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "Idem Outline",
      contentMarkdown: "",
    });
    const nodeBody = {
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Idempotent root node",
    };
    const node1 = await postJson("/api/v1/outline-nodes", nodeBody, "idem-node-key-001");
    expect(node1.status).toBe(201);
    const createdNode = (await node1.json()) as { node: { id: string } };
    const node2 = await postJson("/api/v1/outline-nodes", nodeBody, "idem-node-key-001");
    expect(node2.status).toBe(200);
    expect(((await node2.json()) as { node: { id: string } }).node.id).toBe(createdNode.node.id);
    const nodeMismatch = await postJson(
      "/api/v1/outline-nodes",
      { ...nodeBody, contentMarkdown: "Changed node" },
      "idem-node-key-001",
    );
    expect(nodeMismatch.status).toBe(409);

    const batchBody = {
      documentId: outlineDoc.id,
      operations: [
        { op: "create", tempId: "tmp_1", parentNodeId: null, contentMarkdown: "Batch root" },
        { op: "create", tempId: "tmp_2", parentNodeId: "tmp_1", contentMarkdown: "Batch child" },
      ],
    };
    const batch1 = await postJson("/api/v1/outline-nodes/batch", batchBody, "idem-batch-key-001");
    expect(batch1.status).toBe(200);
    const batchRes1 = (await batch1.json()) as { tempIdMap: Record<string, string>; created: unknown[] };
    const batch2 = await postJson("/api/v1/outline-nodes/batch", batchBody, "idem-batch-key-001");
    expect(batch2.status).toBe(200);
    const batchRes2 = (await batch2.json()) as { tempIdMap: Record<string, string>; created: unknown[] };
    expect(batchRes2.tempIdMap).toEqual(batchRes1.tempIdMap);
    expect((await client.outlineNodes.list(outlineDoc.id)).filter((n) => n.deletedAt === null)).toHaveLength(3);

    // 6. SDK create(..., { idempotencyKey }) replays cleanly through real server
    const sdkSpace1 = await client.spaces.create(
      { parentId: null, name: "SDK Idem Space", slug: "sdk-idem-space" },
      { idempotencyKey: "sdk-idem-space-001" },
    );
    const sdkSpace2 = await client.spaces.create(
      { parentId: null, name: "SDK Idem Space", slug: "sdk-idem-space" },
      { idempotencyKey: "sdk-idem-space-001" },
    );
    expect(sdkSpace2.id).toBe(sdkSpace1.id);

    const sdkProj1 = await client.projects.create(
      { spaceId: sdkSpace1.id, name: "SDK Idem Project", keyPrefix: "SIP" },
      { idempotencyKey: "sdk-idem-project-001" },
    );
    const sdkProj2 = await client.projects.create(
      { spaceId: sdkSpace1.id, name: "SDK Idem Project", keyPrefix: "SIP" },
      { idempotencyKey: "sdk-idem-project-001" },
    );
    expect(sdkProj2.id).toBe(sdkProj1.id);

    const sdkLink1 = await client.links.create(
      {
        srcType: "document",
        srcId: doc.id,
        dstType: "project",
        dstId: sdkProj1.id,
        relationKind: "relates_to",
      },
      { idempotencyKey: "sdk-idem-link-001" },
    );
    const sdkLink2 = await client.links.create(
      {
        srcType: "document",
        srcId: doc.id,
        dstType: "project",
        dstId: sdkProj1.id,
        relationKind: "relates_to",
      },
      { idempotencyKey: "sdk-idem-link-001" },
    );
    expect(sdkLink2.id).toBe(sdkLink1.id);

    // Every replay emitted zero extra pokes (13 real writes total).
    // Real writes: space1, spaceDistinct, proj1, objectType, obj1, objDistinct, doc, link1, outlineDoc, node1, batch1, sdkSpace1, sdkProj1, sdkLink1 = 14
    expect(pokes.length).toBe(14);
  });

  test("replaying a deleted resource fails closed with 409 CONFLICT", async () => {
    const server = await startTestServer({ prefix: "inkade-s43a-deleted-", inMemory: true });
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const project = await client.projects.create(
      {
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        name: "Ephemeral Project",
        keyPrefix: "EPH",
      },
      { idempotencyKey: "idem-ephemeral-proj-1" },
    );
    await client.projects.delete(project.id);

    const replay = await server.instance.app.request(`${server.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": "idem-ephemeral-proj-1",
      },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        name: "Ephemeral Project",
        keyPrefix: "EPH",
      }),
    });
    expect(replay.status).toBe(409);

    // Trashed custom object replay fails closed with 409 CONFLICT.
    await client.objectTypes.create({
      typeId: "custom:ephemeral_item",
      name: "Ephemeral Item",
      pluralName: "Ephemeral Items",
      allowAgentWrite: true,
    });
    const objBody = {
      typeId: "custom:ephemeral_item",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Trash Me",
      data: {},
    };
    const objRes = await server.instance.app.request(`${server.baseUrl}/api/v1/objects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": "idem-ephemeral-obj-1",
      },
      body: JSON.stringify(objBody),
    });
    expect(objRes.status).toBe(201);
    const createdObj = (await objRes.json()) as { object: { id: string } };
    const trashRes = await server.instance.app.request(
      `${server.baseUrl}/api/v1/objects/${createdObj.object.id}`,
      { method: "DELETE" },
    );
    expect(trashRes.status).toBe(200);
    const objReplay = await server.instance.app.request(`${server.baseUrl}/api/v1/objects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": "idem-ephemeral-obj-1",
      },
      body: JSON.stringify(objBody),
    });
    expect(objReplay.status).toBe(409);

    // Outline batch replay fails closed with 409 CONFLICT if any created child node is deleted.
    const outlineDoc = await client.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "Ephemeral Batch Outline",
      contentMarkdown: "",
    });
    const batchBody = {
      documentId: outlineDoc.id,
      operations: [
        { op: "create", tempId: "tmp_root", parentNodeId: null, contentMarkdown: "Root" },
        { op: "create", tempId: "tmp_child", parentNodeId: "tmp_root", contentMarkdown: "Child" },
      ],
    };
    const batchRes = await server.instance.app.request(
      `${server.baseUrl}/api/v1/outline-nodes/batch`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "idem-ephemeral-batch-1",
        },
        body: JSON.stringify(batchBody),
      },
    );
    expect(batchRes.status).toBe(200);
    const batchPayload = (await batchRes.json()) as { tempIdMap: Record<string, string> };
    const childNodeId = batchPayload.tempIdMap["tmp_child"]!;
    const delNodeRes = await server.instance.app.request(
      `${server.baseUrl}/api/v1/outline-nodes/${childNodeId}`,
      { method: "DELETE" },
    );
    expect(delNodeRes.status).toBe(200);
    const batchReplay = await server.instance.app.request(
      `${server.baseUrl}/api/v1/outline-nodes/batch`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "idem-ephemeral-batch-1",
        },
        body: JSON.stringify(batchBody),
      },
    );
    expect(batchReplay.status).toBe(409);
  });

  test("POST /api/v1/attachments enforces Idempotency-Key (201 once, 200 replay, 409 mismatch)", async () => {
    const server = await startTestServer({ prefix: "inkade-s43fix-att-idem-", inMemory: true });
    const contentBase64 = Buffer.from("idempotent-attachment-bytes").toString("base64");
    const uploadBody = {
      filename: "proof.txt",
      mimeType: "text/plain",
      contentBase64,
    };
    const postUpload = (body: unknown, key: string) =>
      server.instance.app.request(`${server.baseUrl}/api/v1/attachments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(body),
      });

    const first = await postUpload(uploadBody, "idem-attachment-key-001");
    expect(first.status).toBe(201);
    const firstJson = (await first.json()) as { attachment: { id: string } };

    const replay = await postUpload(uploadBody, "idem-attachment-key-001");
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as { attachment: { id: string } };
    expect(replayJson.attachment.id).toBe(firstJson.attachment.id);

    const mismatch = await postUpload(
      { ...uploadBody, filename: "different.txt" },
      "idem-attachment-key-001",
    );
    expect(mismatch.status).toBe(409);
  });

  test("comments create/reply enforce Idempotency-Key and validated deterministic cmt_* ids", async () => {
    const server = await startTestServer({ prefix: "inkade-comment-idem-", inMemory: true });
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const doc = await client.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Comment Idempotency Host",
      contentMarkdown: "body",
    });
    const post = (path: string, body: unknown, key?: string) =>
      server.instance.app.request(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });

    const commentBody = {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Root comment",
    };
    const first = await post("/api/v1/comments", commentBody, "idem-comment-key-001");
    expect(first.status).toBe(201);
    const created = (await first.json()) as { comment: { id: string } };
    const replay = await post("/api/v1/comments", commentBody, "idem-comment-key-001");
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { comment: { id: string } }).comment.id).toBe(
      created.comment.id,
    );
    const mismatch = await post(
      "/api/v1/comments",
      { ...commentBody, bodyMarkdown: "Changed" },
      "idem-comment-key-001",
    );
    expect(mismatch.status).toBe(409);

    const replyBody = { bodyMarkdown: "Reply text" };
    const replyPath = `/api/v1/comments/${created.comment.id}/replies`;
    const reply1 = await post(replyPath, replyBody, "idem-reply-key-001");
    expect(reply1.status).toBe(201);
    const createdReply = (await reply1.json()) as { comment: { id: string; parentId: string } };
    expect(createdReply.comment.parentId).toBe(created.comment.id);
    const reply2 = await post(replyPath, replyBody, "idem-reply-key-001");
    expect(reply2.status).toBe(200);
    expect(((await reply2.json()) as { comment: { id: string } }).comment.id).toBe(
      createdReply.comment.id,
    );
    const replyMismatch = await post(
      replyPath,
      { bodyMarkdown: "Changed reply" },
      "idem-reply-key-001",
    );
    expect(replyMismatch.status).toBe(409);

    const deterministicId = "cmt_deterministic_001";
    const deterministic = await client.comments.create({
      id: asEntityCommentId(deterministicId),
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Deterministic",
    });
    expect(deterministic.id).toBe(asEntityCommentId(deterministicId));
    const invalidDeterministic = await post("/api/v1/comments", {
      ...commentBody,
      id: "cmt_short",
    });
    expect(invalidDeterministic.status).toBe(400);

    const sdk1 = await client.comments.create(
      {
        targetType: "document",
        targetId: doc.id,
        anchorKind: "entity",
        bodyMarkdown: "SDK keyed",
      },
      { idempotencyKey: "sdk-comment-key-001" },
    );
    const sdk2 = await client.comments.create(
      {
        targetType: "document",
        targetId: doc.id,
        anchorKind: "entity",
        bodyMarkdown: "SDK keyed",
      },
      { idempotencyKey: "sdk-comment-key-001" },
    );
    expect(sdk2.id).toBe(sdk1.id);
  });

  test("attachment idempotent replay restores the binding field of the first upload", async () => {
    const server = await startTestServer({ prefix: "inkade-att-binding-replay-", inMemory: true });
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const doc = await client.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Attachment Binding Replay Host",
      contentMarkdown: "body",
    });
    const uploadBody = {
      filename: "bound.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("bound-bytes").toString("base64"),
      entityType: "document",
      entityId: doc.id,
    };
    const postUpload = () =>
      server.instance.app.request(`${server.baseUrl}/api/v1/attachments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "idem-bound-attachment-001",
        },
        body: JSON.stringify(uploadBody),
      });
    const first = await postUpload();
    expect(first.status).toBe(201);
    const firstJson = (await first.json()) as {
      attachment: { id: string };
      binding?: { id: string; entityId: string; role: string };
    };
    expect(firstJson.binding?.entityId).toBe(doc.id);
    const replay = await postUpload();
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as {
      attachment: { id: string };
      binding?: { id: string; entityId: string; role: string };
    };
    expect(replayJson.attachment.id).toBe(firstJson.attachment.id);
    expect(replayJson.binding).toEqual(firstJson.binding);
  });

  test("outline batch replay checks pure update survival and propagates infrastructure errors", async () => {
    const server = await startTestServer({ prefix: "inkade-outline-replay-edge-", inMemory: true });
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const doc = await client.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "Pure Update Outline",
      contentMarkdown: "",
    });
    const node = await client.outlineNodes.create({
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Original",
    });
    const batchBody = {
      documentId: doc.id,
      operations: [{ op: "update", nodeId: node.id, contentMarkdown: "Updated" }],
    };
    const sendBatch = (key: string) =>
      server.instance.app.request(`${server.baseUrl}/api/v1/outline-nodes/batch`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify(batchBody),
      });
    expect((await sendBatch("idem-pure-update-001")).status).toBe(200);
    expect((await sendBatch("idem-pure-update-001")).status).toBe(200);

    const originalListNodes = server.instance.services.outline.listNodes.bind(
      server.instance.services.outline,
    );
    server.instance.services.outline.listNodes = () =>
      Promise.reject(new Error("simulated infrastructure failure"));
    try {
      const infra = await sendBatch("idem-pure-update-001");
      expect(infra.status).toBe(500);
    } finally {
      server.instance.services.outline.listNodes = originalListNodes;
    }

    const del = await server.instance.app.request(
      `${server.baseUrl}/api/v1/outline-nodes/${node.id}`,
      { method: "DELETE" },
    );
    expect(del.status).toBe(200);
    expect((await sendBatch("idem-pure-update-001")).status).toBe(409);
  });
});
