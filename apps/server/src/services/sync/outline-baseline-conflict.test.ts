/**
 * P0-04 regression: field-level baseline conflict detection for concurrent outline edits.
 *
 * Both entries (online `outline.batch` and offline `sync.push` `outline.batch`) must use the same
 * compare-and-write rules: different nodes / disjoint fields merge, same-field divergence and
 * edit-vs-delete conflict with both sides preserved, replay is idempotent.
 */
import { describe, expect, test } from "bun:test";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  asThreadBindingId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

class NoopBlobReader implements SyncBlobReader {
  readAssembledUtf8(): Promise<null> {
    return Promise.resolve(null);
  }

  releaseAssembledBlob(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

let seq = 1;
function envelope(clientId: string, op: SyncMutationOp, mutationId?: string): SyncMutationEnvelope {
  return {
    mutationId: mutationId ?? `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq: seq++,
    partitionKey: `doc:${op.op === "daily.append" ? op.nodeId : op.op === "prose.patch" ? op.documentId : op.entityId}`,
    createdAt: new Date().toISOString(),
    op,
  };
}

function pushRequest(clientId: string, mutations: readonly SyncMutationEnvelope[]): SyncPushRequest {
  return { clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations };
}

/** Snapshot a replica node as the baseline carried by an update/delete operation. */
function baseOf(node: OutlineNode) {
  return {
    baseFields: {
      contentMarkdown: node.contentMarkdown,
      noteMarkdown: node.noteMarkdown ?? null,
      checked: node.checked,
      collapsed: node.collapsed,
      embeddedEntity: node.embeddedEntity ?? null,
      mirrorOfNodeId: node.mirrorOfNodeId ?? null,
      rolledOverToDocId: node.rolledOverToDocId ?? null,
    },
    baseUpdatedAt: node.updatedAt,
    baseDeletedAt: node.deletedAt,
  };
}

function updateOp(
  _docId: DocumentId,
  node: OutlineNode,
  patch: Record<string, unknown>,
): SyncOutlineBatchOperation {
  return {
    op: "update",
    nodeId: node.id,
    ...patch,
    ...baseOf(node),
  } as unknown as SyncOutlineBatchOperation;
}

function deleteOp(_docId: DocumentId, node: OutlineNode): SyncOutlineBatchOperation {
  return { op: "delete", nodeId: node.id, ...baseOf(node) } as unknown as SyncOutlineBatchOperation;
}

async function seedOutline() {
  const harness = await createTestApp({ prefix: "inkade-p0-04-baseline-", inMemory: true });
  const { instance } = harness;
  const owner = makeOwnerPrincipal();
  const doc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "P0-04 concurrent decision",
    contentMarkdown: "",
  });
  const node = await instance.services.outline.createNode(owner, {
    documentId: doc.id,
    parentNodeId: null,
    contentMarkdown: "v5 decision",
    noteMarkdown: "base note",
    checked: false,
    sourceBindingId: asThreadBindingId(createClientDeterministicId(ID_PREFIXES.threadBinding)),
  });
  const service = new SyncPushService({
    kernel: instance.kernel,
    sseHub: instance.sseHub,
    documentService: instance.services.document,
    outlineService: instance.services.outline,
    blobReader: new NoopBlobReader(),
  });
  return { harness, instance, owner, doc, node, service };
}

async function readNode(
  instance: Awaited<ReturnType<typeof createTestApp>>["instance"],
  doc: DocumentRecord,
  nodeId: OutlineNode["id"],
): Promise<OutlineNode> {
  const nodes = await instance.kernel.proseTree.listOutlineNodes(doc.id, { includeDeleted: true });
  const found = nodes.find((candidate) => candidate.id === nodeId);
  if (!found) throw new Error(`Outline node ${nodeId} not found`);
  return found;
}

async function pushOutlineUpdate(
  service: SyncPushService,
  owner: ReturnType<typeof makeOwnerPrincipal>,
  clientId: string,
  doc: DocumentRecord,
  node: OutlineNode,
  patch: Record<string, unknown>,
) {
  const res = await service.push(
    owner,
    pushRequest(clientId, [
      envelope(clientId, {
        op: "outline.batch",
        entityId: doc.id,
        operations: [updateOp(doc.id, node, patch)],
      }),
    ]),
  );
  return res.results[0];
}

describe("P0-04 outline baseline conflicts", () => {
  for (const first of ["web", "android"] as const) {
    test(`offline same-node same-field divergence reports conflict in ${first}-first order (no silent overwrite)`, async () => {
      const { instance, owner, doc, node, service } = await seedOutline();
      const webPatch = { contentMarkdown: "WebDecision93" };
      const androidPatch = { contentMarkdown: "OFFLINE_M22" };
      const firstPatch = first === "web" ? webPatch : androidPatch;
      const secondPatch = first === "web" ? androidPatch : webPatch;

      const firstRes = await pushOutlineUpdate(service, owner, "cli_first", doc, node, firstPatch);
      expect(firstRes?.status).toBe("applied");
      const secondRes = await pushOutlineUpdate(service, owner, "cli_second", doc, node, secondPatch);
      expect(secondRes?.status).toBe("conflict");
      expect(secondRes?.conflict).toBeDefined();

      const docNodes = await instance.kernel.proseTree.listOutlineNodes(doc.id);
      const stored = docNodes.find((n) => n.id === node.id);
      expect(stored?.contentMarkdown).toBe(Object.values(firstPatch)[0]);
      expect(docNodes.some((n) => n.contentMarkdown === Object.values(secondPatch)[0])).toBe(false);
      expect(secondRes?.conflict?.serverMarkdown).toBe(Object.values(firstPatch)[0]);
      expect(secondRes?.conflict?.localMarkdown).toBe(Object.values(secondPatch)[0]);
      expect(secondRes?.conflict?.ancestorMarkdown).toBe("v5 decision");
    });
  }

  for (const first of ["content", "note"] as const) {
    test(`offline disjoint fields on the same node auto-merge (${first}-first order)`, async () => {
      const { instance, owner, doc, node, service } = await seedOutline();
      const contentPatch = { contentMarkdown: "WebDecision93" };
      const notePatch = { noteMarkdown: "Android note M22" };
      const firstPatch = first === "content" ? contentPatch : notePatch;
      const secondPatch = first === "content" ? notePatch : contentPatch;

      expect((await pushOutlineUpdate(service, owner, "cli_first", doc, node, firstPatch))?.status).toBe("applied");
      expect((await pushOutlineUpdate(service, owner, "cli_second", doc, node, secondPatch))?.status).toBe("applied");
      const stored = (await instance.kernel.proseTree.listOutlineNodes(doc.id)).find((n) => n.id === node.id);
      expect(stored?.contentMarkdown).toBe("WebDecision93");
      expect(stored?.noteMarkdown).toBe("Android note M22");
    });
  }

  test("offline different nodes never conflict", async () => {
    const { instance, owner, doc, node, service } = await seedOutline();
    const other = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "other node",
    });
    expect((await pushOutlineUpdate(service, owner, "cli_a", doc, node, { contentMarkdown: "WebDecision93" }))?.status).toBe("applied");
    expect((await pushOutlineUpdate(service, owner, "cli_b", doc, other, { contentMarkdown: "OFFLINE_M22" }))?.status).toBe("applied");
    const nodes = await instance.kernel.proseTree.listOutlineNodes(doc.id);
    expect(nodes.find((n) => n.id === node.id)?.contentMarkdown).toBe("WebDecision93");
    expect(nodes.find((n) => n.id === other.id)?.contentMarkdown).toBe("OFFLINE_M22");
  });

  for (const scenario of ["delete_then_edit", "edit_then_delete"] as const) {
    test(`offline ${scenario} keeps both sides in a conflict`, async () => {
      const { instance, owner, doc, node, service } = await seedOutline();
      const deleteEnvelope = envelope("cli_delete", {
        op: "outline.batch",
        entityId: doc.id,
        operations: [deleteOp(doc.id, node)],
      });
      const editEnvelope = envelope("cli_edit", {
        op: "outline.batch",
        entityId: doc.id,
        operations: [updateOp(doc.id, node, { contentMarkdown: "WebDecision93" })],
      });
      const first = scenario === "delete_then_edit" ? deleteEnvelope : editEnvelope;
      const second = scenario === "delete_then_edit" ? editEnvelope : deleteEnvelope;
      const firstRes = await service.push(owner, pushRequest(first.clientId, [first]));
      const secondRes = await service.push(owner, pushRequest(second.clientId, [second]));
      expect(firstRes.results[0]?.status).toBe("applied");
      expect(secondRes.results[0]?.status).toBe("conflict");
      const stored = (await instance.kernel.proseTree.listOutlineNodes(doc.id)).find((n) => n.id === node.id);
      expect(stored).not.toBeNull();
      expect(secondRes.results[0]?.conflict?.localMarkdown).toContain(scenario === "delete_then_edit" ? "WebDecision93" : "v5 decision");
    });
  }

  test("replaying the same mutation and identical content never bumps document version or node id", async () => {
    const { instance, owner, doc, node, service } = await seedOutline();
    const mutation = envelope("cli_replay", {
      op: "outline.batch",
      entityId: doc.id,
      operations: [updateOp(doc.id, node, { contentMarkdown: "WebDecision93" })],
    }, "mut_p0_04_replay");
    const first = await service.push(owner, pushRequest("cli_replay", [mutation]));
    expect(first.results[0]?.status).toBe("applied");
    const afterFirst = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    const replay = await service.push(owner, pushRequest("cli_replay", [mutation]));
    expect(replay.results[0]?.status).toBe("applied");
    const afterReplay = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterReplay?.version).toBe(afterFirst?.version);

    const sameContent = envelope("cli_replay_2", {
      op: "outline.batch",
      entityId: doc.id,
      operations: [updateOp(doc.id, node, { contentMarkdown: "WebDecision93" })],
    });
    const sameRes = await service.push(owner, pushRequest("cli_replay_2", [sameContent]));
    expect(sameRes.results[0]?.status).toBe("applied");
    const afterSame = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterSame?.version).toBe(afterFirst?.version);
    const nodes = await instance.kernel.proseTree.listOutlineNodes(doc.id);
    expect(nodes.filter((n) => n.id === node.id)).toHaveLength(1);
    expect(nodes[0]?.sourceBindingId).toBe(node.sourceBindingId);
  });

  test("online REST batch uses the same baseline comparison and returns 409 CONFLICT", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-p0-04-http-" });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Online baseline",
      contentMarkdown: "",
    });
    const node = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "v5 decision",
    });
    const { rawToken } = await (await import("@inkade/sdk")).createInkadeClient({ baseUrl }).tokens.create({
      name: "p0-04-baseline-token",
      scope: { permission: "admin", spaceIds: "*" },
    });
    async function post(operations: readonly SyncOutlineBatchOperation[]) {
      return fetch(`${baseUrl}/api/v1/outline-nodes/batch`, {
        method: "POST",
        headers: { authorization: `Bearer ${rawToken}`, "content-type": "application/json" },
        body: JSON.stringify({ documentId: doc.id, operations }),
      });
    }
    const first = await post([updateOp(doc.id, node, { contentMarkdown: "WebDecision93" })]);
    expect(first.status).toBe(200);
    const second = await post([updateOp(doc.id, node, { contentMarkdown: "OFFLINE_M22" })]);
    expect(second.status).toBe(409);
    const body = (await second.json()) as {
      error?: { code?: string; details?: { conflict?: { serverMarkdown?: string; localMarkdown?: string } } };
    };
    expect(body.error?.code).toBe("CONFLICT");
    expect(body.error?.details?.conflict?.serverMarkdown).toBe("WebDecision93");
    expect(body.error?.details?.conflict?.localMarkdown).toBe("OFFLINE_M22");
    const stored = (await instance.kernel.proseTree.listOutlineNodes(doc.id)).find((n) => n.id === node.id);
    expect(stored?.contentMarkdown).toBe("WebDecision93");
  });

  test("offline push over HTTP preserves baselines through sync push schema validation", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-p0-04-push-http-" });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "HTTP push baseline",
      contentMarkdown: "",
    });
    const node = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "v5 decision",
    });
    const { createInkadeClient } = await import("@inkade/sdk");
    const { rawToken } = await createInkadeClient({ baseUrl }).tokens.create({
      name: "p0-04-push-token",
      scope: { permission: "admin", spaceIds: "*" },
    });
    async function push(clientId: string, contentMarkdown: string) {
      const res = await fetch(`${baseUrl}/api/v1/sync/push`, {
        method: "POST",
        headers: { authorization: `Bearer ${rawToken}`, "content-type": "application/json" },
        body: JSON.stringify(
          pushRequest(clientId, [
            envelope(clientId, {
              op: "outline.batch",
              entityId: doc.id,
              operations: [updateOp(doc.id, node, { contentMarkdown })],
            }),
          ]),
        ),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { results: { status: string; conflict?: { serverMarkdown?: string; localMarkdown?: string } }[] }).results[0];
    }
    expect((await push("cli_http_a", "WebDecision93"))?.status).toBe("applied");
    const second = await push("cli_http_b", "OFFLINE_M22");
    expect(second?.status).toBe("conflict");
    expect(second?.conflict?.serverMarkdown).toBe("WebDecision93");
    expect(second?.conflict?.localMarkdown).toBe("OFFLINE_M22");
  });

  test("online service throws structured CONFLICT without writing (shared core)", async () => {
    const { instance, owner, doc, node } = await seedOutline();
    await instance.services.outline.batchMutate(owner, {
      documentId: doc.id,
      operations: [updateOp(doc.id, node, { contentMarkdown: "WebDecision93" })],
    });
    let thrown: unknown;
    try {
      await instance.services.outline.batchMutate(owner, {
        documentId: doc.id,
        operations: [updateOp(doc.id, node, { contentMarkdown: "OFFLINE_M22" })],
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InkadeError);
    expect((thrown as InkadeError).code).toBe("CONFLICT");
    const stored = (await instance.kernel.proseTree.listOutlineNodes(doc.id)).find((n) => n.id === node.id);
    expect(stored?.contentMarkdown).toBe("WebDecision93");
  });

  test("edit_after_delete keep-local re-push resurrects the deleted node with the local content", async () => {
    const { instance, owner, doc, node, service } = await seedOutline();
    await instance.services.outline.softDeleteNode(owner, node.id, doc.id);
    const deleted = await readNode(instance, doc, node.id);
    expect(deleted.deletedAt).not.toBeNull();

    const res = await pushOutlineUpdate(service, owner, "cli_keep_local", doc, deleted, {
      contentMarkdown: "OFFLINE_M22",
    });
    expect(res?.status).toBe("applied");
    const revived = await readNode(instance, doc, node.id);
    expect(revived.deletedAt).toBeNull();
    expect(revived.contentMarkdown).toBe("OFFLINE_M22");
    expect(revived.id).toBe(node.id);
  });

  test("edit_after_delete manual-merge re-push resurrects the node with the merged content", async () => {
    const { instance, owner, doc, node, service } = await seedOutline();
    await instance.services.outline.softDeleteNode(owner, node.id, doc.id);
    const deleted = await readNode(instance, doc, node.id);

    const res = await pushOutlineUpdate(service, owner, "cli_manual_merge", doc, deleted, {
      contentMarkdown: "merged decision",
    });
    expect(res?.status).toBe("applied");
    const revived = await readNode(instance, doc, node.id);
    expect(revived.deletedAt).toBeNull();
    expect(revived.contentMarkdown).toBe("merged decision");
  });

  test("resurrecting a deleted child with no alive ancestor attaches it to the root without reviving parent or descendants", async () => {
    const { instance, owner, doc, service } = await seedOutline();
    const parent = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "P",
    });
    const child = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: parent.id,
      contentMarkdown: "C",
    });
    const grandchild = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: child.id,
      contentMarkdown: "D",
    });
    await instance.services.outline.softDeleteNode(owner, parent.id, doc.id);
    const deletedChild = await readNode(instance, doc, child.id);
    expect(deletedChild.deletedAt).not.toBeNull();

    const res = await pushOutlineUpdate(service, owner, "cli_child", doc, deletedChild, {
      contentMarkdown: "C revived",
    });
    expect(res?.status).toBe("applied");

    const revivedChild = await readNode(instance, doc, child.id);
    expect(revivedChild.deletedAt).toBeNull();
    expect(revivedChild.contentMarkdown).toBe("C revived");
    expect(revivedChild.parentNodeId).toBeNull();
    expect((await readNode(instance, doc, parent.id)).deletedAt).not.toBeNull();
    expect((await readNode(instance, doc, grandchild.id)).deletedAt).not.toBeNull();
  });

  test("a resurrected child hangs under the alive grandparent when the deleted parent sits below it", async () => {
    const { instance, owner, doc, service } = await seedOutline();
    const grand = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "G",
    });
    const parent = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: grand.id,
      contentMarkdown: "P",
    });
    const child = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: parent.id,
      contentMarkdown: "C",
    });
    const grandchild = await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: child.id,
      contentMarkdown: "D",
    });
    await instance.services.outline.softDeleteNode(owner, parent.id, doc.id);
    const deletedChild = await readNode(instance, doc, child.id);

    const res = await pushOutlineUpdate(service, owner, "cli_child_grand", doc, deletedChild, {
      contentMarkdown: "C revived",
    });
    expect(res?.status).toBe("applied");

    const revivedChild = await readNode(instance, doc, child.id);
    expect(revivedChild.deletedAt).toBeNull();
    expect(revivedChild.parentNodeId).toBe(grand.id);
    expect((await readNode(instance, doc, grand.id)).deletedAt).toBeNull();
    expect((await readNode(instance, doc, parent.id)).deletedAt).not.toBeNull();
    expect((await readNode(instance, doc, grandchild.id)).deletedAt).not.toBeNull();
  });

  test("a collapse-only update on a deleted node is skipped and never resurrects it", async () => {
    const { instance, owner, doc, node, service } = await seedOutline();
    await instance.services.outline.softDeleteNode(owner, node.id, doc.id);
    const deleted = await readNode(instance, doc, node.id);

    const res = await pushOutlineUpdate(service, owner, "cli_collapse", doc, deleted, {
      collapsed: true,
    });
    expect(res?.status).toBe("applied");
    expect(res?.warnings?.some((warning) => warning.includes("collapse-only"))).toBe(true);
    const after = await readNode(instance, doc, node.id);
    expect(after.deletedAt).not.toBeNull();
  });
});
