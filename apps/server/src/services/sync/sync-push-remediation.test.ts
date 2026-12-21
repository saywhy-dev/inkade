import { describe, expect, test } from "bun:test";
import {
  asTaskId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, type ProseTreeStore } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

class MemoryBlobReader implements SyncBlobReader {
  readAssembledUtf8(): Promise<null> {
    return Promise.resolve(null);
  }

  releaseAssembledBlob(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

interface OutlineProbe {
  readonly proseTree: Pick<ProseTreeStore, "listOutlineNodes">;
  reset(): void;
  readonly listOutlineNodesCalls: number;
}

function probeOutlineNodes(inner: Pick<ProseTreeStore, "listOutlineNodes">): OutlineProbe {
  let listOutlineNodesCalls = 0;
  const original = inner.listOutlineNodes.bind(inner);
  inner.listOutlineNodes = (...args: Parameters<ProseTreeStore["listOutlineNodes"]>) => {
    listOutlineNodesCalls += 1;
    return original(...args);
  };
  const proseTree = inner;
  return {
    proseTree,
    reset() {
      listOutlineNodesCalls = 0;
    },
    get listOutlineNodesCalls() {
      return listOutlineNodesCalls;
    },
  };
}

async function setupSyncPushHarness() {
  const harness = await createTestApp({ prefix: "inkade-sync-remediation-", inMemory: true });
  const outlineProbe = probeOutlineNodes(harness.instance.kernel.proseTree);
  const { kernel, services, sseHub } = harness.instance;
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader: new MemoryBlobReader(),
  });
  return { harness, instance: harness.instance, service, outlineProbe };
}

let seqCounter = 1;
function makeEnvelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
  mutationId = `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
): SyncMutationEnvelope {
  return {
    mutationId,
    clientId,
    clientSeq: seqCounter++,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

function makePushRequest(
  clientId: string,
  mutations: readonly SyncMutationEnvelope[],
): SyncPushRequest {
  return { clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations };
}

describe("sync push remediation", () => {
  test("rejects update_content / patch_meta on trashed documents and task.update on trashed tasks (S07-P1-4)", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_trash_guard";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const createRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Trash guard",
            contentMarkdown: "Original body",
            tags: ["keep"],
            pinned: false,
          },
        }),
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: taskId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Trashed task guard",
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");
    expect(createRes.results[1]?.status).toBe("applied");

    const trashed = await instance.kernel.proseTree.trashDocument(owner.workspaceId, docId);
    expect(trashed.trashedAt).not.toBeNull();
    await instance.kernel.work.updateTask(owner.workspaceId, taskId, { trashed: true });

    const content = "overwritten while trashed";
    const results = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          op: "prose.patch",
          documentId: docId,
          baseVersion: trashed.version,
          baseContentSha256: sha256Hex("Original body"),
          contentMarkdown: content,
          contentSha256: sha256Hex(content),
          referencedAttachmentIds: [],
        }),
        makeEnvelope(clientId, `doc:${docId}`, {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          patch: { title: "Renamed while trashed", addTags: ["offline"], pinned: true },
        }),
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.patch",
          entityType: "task",
          entityId: taskId,
          patch: { title: "Updated while trashed", completed: true },
        }),
      ]),
    );

    expect(results.results[0]?.status).toBe("rejected");
    expect(results.results[0]?.errorCode).toBe("CONFLICT");
    expect(results.results[0]?.errorMessage).toContain("is in trash and must be restored before updating");
    expect(results.results[1]?.status).toBe("rejected");
    expect(results.results[1]?.errorCode).toBe("CONFLICT");
    expect(results.results[2]?.status).toBe("rejected");
    expect(results.results[2]?.errorCode).toBe("NOT_FOUND");

    const after = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    expect(after?.contentMarkdown).toBe("Original body");
    expect(after?.title).toBe("Trash guard");
    expect(after?.pinned).toBe(false);
    expect(after?.tags).toEqual(["keep"]);
    expect(after?.trashedAt).not.toBeNull();
    // `document.restore` remains the only revival path.
    const restoreRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: docId,
          transition: "restore",
        }),
      ]),
    );
    expect(restoreRes.results[0]?.status).toBe("applied");
    expect((restoreRes.results[0]?.entity as DocumentRecord).trashedAt).toBeNull();
  });

  test("outline.batch loads the node table once per batch, not once per sub-op (S07-P2-1)", async () => {
    const { instance, service, outlineProbe } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_outline_batch";
    const docId = createClientDeterministicId(ID_PREFIXES.document);

    const createRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Batch outline",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");

    const nodeIds = Array.from({ length: 30 }, () =>
      createClientDeterministicId(ID_PREFIXES.outlineNode),
    );
    for (const [index, nodeId] of nodeIds.entries()) {
      await instance.kernel.proseTree.createOutlineNode(
        owner.workspaceId,
        {
          documentId: docId,
          parentNodeId: null,
          contentMarkdown: `node ${index}`,
        },
        { id: nodeId, recordRevision: false },
      );
    }

    outlineProbe.reset();
    const batchRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          op: "outline.batch",
          entityId: docId,
          operations: nodeIds.slice(0, 20).map((nodeId, index) => ({
            op: "update" as const,
            nodeId,
            contentMarkdown: `updated ${index}`,
          })),
        }),
      ]),
    );
    expect(batchRes.results[0]?.status).toBe("applied");
    expect(outlineProbe.listOutlineNodesCalls).toBe(1);

    const nodes = await instance.kernel.proseTree.listOutlineNodes(docId);
    expect(nodes.filter((node) => node.contentMarkdown.startsWith("updated"))).toHaveLength(20);
  });

  test("task.update updates tasks beyond the old 500-row space window (S07-P2-2)", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_task_window";
    const total = 520;
    const taskIds: string[] = [];

    for (let i = 0; i < total; i += 1) {
      const taskId = createClientDeterministicId(ID_PREFIXES.task);
      await instance.kernel.work.createTask(
        owner.workspaceId,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: `window task ${i}`,
        },
        { id: taskId },
      );
      taskIds.push(taskId);
    }

    const lateTaskId = asTaskId(taskIds[total - 1]!);
    const lateBefore = await instance.kernel.work.getTaskById(owner.workspaceId, lateTaskId);
    expect(lateBefore).not.toBeNull();

    const patchRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `task:${lateTaskId}`, {
          op: "object.patch",
          entityType: "task",
          entityId: lateTaskId,
          patch: { completed: true, priority: "p1" },
        }),
      ]),
    );
    expect(patchRes.results[0]?.status).toBe("applied");
    const updated = await instance.kernel.work.getTaskById(owner.workspaceId, lateTaskId);
    expect(updated?.completedAt).not.toBeNull();
    expect(updated?.priority).toBe("p1");
  });

  test("returns structured conflict with authoritative entity for stale document object.patch without rejecting healthy siblings", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_patch_iso";
    const docs = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        instance.kernel.proseTree.createDocument(owner.workspaceId, {
          spaceId: DEFAULT_SPACE_IDS.inbox,
          kind: "clip",
          title: `Batch Clip ${i}`,
          contentMarkdown: `# Batch Clip ${i}`,
          tags: [],
        }),
      ),
    );
    const conflictDoc = docs[2]!;
    await instance.kernel.proseTree.updateDocument(
      owner.workspaceId,
      conflictDoc.id,
      { title: "Remote Edited Title", expectedVersion: conflictDoc.version },
      { actorType: "human", actorId: owner.actorId },
    );

    const pushRes = await service.push(
      owner,
      makePushRequest(
        clientId,
        docs.map((doc) =>
          makeEnvelope(clientId, `doc:${doc.id}`, {
            op: "object.patch",
            entityType: "document",
            entityId: doc.id,
            expectedVersion: doc.version,
            patch: { triagePatch: { archived: true } },
          }),
        ),
      ),
    );

    expect(pushRes.results.map((r) => r.status)).toEqual([
      "applied",
      "applied",
      "conflict",
      "applied",
      "applied",
    ]);
    const conflictRes = pushRes.results[2]!;
    expect(conflictRes.conflict?.reason).toBe("metadata_version_conflict");
    expect(conflictRes.conflict?.baseVersion).toBe(conflictDoc.version);
    expect(conflictRes.conflict?.serverVersion).toBe(conflictDoc.version + 1);
    expect((conflictRes.entity as DocumentRecord | undefined)?.title).toBe("Remote Edited Title");
    expect((conflictRes.entity as DocumentRecord | undefined)?.triage?.archived ?? false).toBe(false);

    // Other 4 applied docs committed cleanly while conflicted doc stayed untouched
    for (const [i, doc] of docs.entries()) {
      const saved = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
      expect(saved?.triage?.archived ?? false).toBe(i !== 2);
    }
  });
});
