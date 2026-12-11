import { describe, expect, test } from "bun:test";
import {
  asTaskId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  type DocumentRecord,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, type OutlineRepo } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

class MemoryBlobReader implements SyncBlobReader {
  readAssembledUtf8(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

interface OutlineRepoProbe {
  readonly repo: OutlineRepo;
  reset(): void;
  readonly listOutlineNodesCalls: number;
}

function probeOutlineRepo(inner: OutlineRepo): OutlineRepoProbe {
  let listOutlineNodesCalls = 0;
  const original = inner.listOutlineNodes.bind(inner);
  inner.listOutlineNodes = (...args: Parameters<OutlineRepo["listOutlineNodes"]>) => {
    listOutlineNodesCalls += 1;
    return original(...args);
  };
  const repo = inner;
  return {
    repo,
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
  const outlineProbe = probeOutlineRepo(harness.instance.repos.outline);
  const { repos, services, sseHub } = harness.instance;
  const service = new SyncPushService({
    tx: repos.tx,
    syncRepo: repos.sync,
    spaceRepo: repos.space,
    documentRepo: repos.document,
    outlineRepo: outlineProbe.repo,
    revisionRepo: repos.revision,
    taskRepo: repos.task,
    projectRepo: repos.project,
    workflowStateRepo: repos.workflowState,
    entityCommentRepo: repos.entityComment,
    entityLinkRepo: repos.entityLink,
    entityTagRepo: repos.entityTag,
    entityAttachmentRepo: repos.entityAttachment,
    entityPropertyRepo: repos.entityProperty,
    savedViewRepo: repos.savedView,
    workspaceRepo: repos.workspace,
    preferencesRepo: repos.preferences,
    attachmentRepo: repos.attachment,
    tagRepo: repos.tag,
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
  return { clientId, protocolVersion: 2, mutations };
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
          kind: "document.create",
          entityId: docId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Trash guard",
            contentMarkdown: "Original body",
            tags: ["keep"],
          },
        }),
        makeEnvelope(clientId, `task:${taskId}`, {
          kind: "task.create",
          entityId: taskId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Trashed task guard",
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");
    expect(createRes.results[1]?.status).toBe("applied");

    const trashed = await instance.repos.document.trashDocument(owner.workspaceId, docId);
    expect(trashed.trashedAt).not.toBeNull();
    await instance.repos.task.updateTask(owner.workspaceId, taskId, { trashed: true });

    const content = "overwritten while trashed";
    const results = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          kind: "document.update_content",
          entityId: docId,
          baseVersion: trashed.version,
          contentMarkdown: content,
          contentSha256: sha256Hex(content),
        }),
        makeEnvelope(clientId, `doc:${docId}`, {
          kind: "document.patch_meta",
          entityId: docId,
          patch: { title: "Renamed while trashed", addTags: ["offline"], pinned: true },
        }),
        makeEnvelope(clientId, `task:${taskId}`, {
          kind: "task.update",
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

    const after = await instance.repos.document.getDocumentById(owner.workspaceId, docId);
    expect(after?.contentMarkdown).toBe("Original body");
    expect(after?.title).toBe("Trash guard");
    expect(after?.pinned).toBe(false);
    expect(after?.tags).toEqual(["keep"]);
    expect(after?.trashedAt).not.toBeNull();
    // `document.restore` remains the only revival path.
    const restoreRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, { kind: "document.restore", entityId: docId }),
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
          kind: "document.create",
          entityId: docId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Batch outline",
            contentMarkdown: "",
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");

    const nodeIds = Array.from({ length: 30 }, () =>
      createClientDeterministicId(ID_PREFIXES.outlineNode),
    );
    for (const [index, nodeId] of nodeIds.entries()) {
      await instance.repos.outline.createOutlineNode(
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
          kind: "outline.batch",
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

    const nodes = await instance.repos.outline.listOutlineNodes(docId);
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
      await instance.repos.task.createTask(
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
    const lateBefore = await instance.repos.task.getTaskById(owner.workspaceId, lateTaskId);
    expect(lateBefore).not.toBeNull();

    const patchRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `task:${lateTaskId}`, {
          kind: "task.update",
          entityId: lateTaskId,
          patch: { completed: true, priority: "p1" },
        }),
      ]),
    );
    expect(patchRes.results[0]?.status).toBe("applied");
    const updated = await instance.repos.task.getTaskById(owner.workspaceId, lateTaskId);
    expect(updated?.completedAt).not.toBeNull();
    expect(updated?.priority).toBe("p1");
  });
});
