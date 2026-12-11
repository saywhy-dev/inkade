import { describe, expect, test } from "bun:test";
import {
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
  const service = new SyncPushService({
    tx: harness.instance.repos.tx,
    syncRepo: harness.instance.repos.sync,
    spaceRepo: harness.instance.repos.space,
    documentRepo: harness.instance.repos.document,
    outlineRepo: outlineProbe.repo,
    revisionLinkRepo: harness.instance.repos.revisionLink,
    propertySchemaRepo: harness.instance.repos.propertySchema,
    workspaceRepo: harness.instance.repos.workspace,
    preferencesRepo: harness.instance.repos.preferences,
    attachmentRepo: harness.instance.repos.attachment,
    tagRepo: harness.instance.repos.tag,
    sseHub: harness.instance.sseHub,
    documentService: harness.instance.services.document,
    outlineService: harness.instance.services.outline,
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
  return { clientId, protocolVersion: 1, mutations };
}

describe("sync push remediation", () => {
  test("rejects update_content / patch_meta / markdown_task.patch on trashed documents (S07-P1-4)", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_trash_guard";
    const docId = createClientDeterministicId(ID_PREFIXES.document);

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
            contentMarkdown: ["Original body", "", "- [ ] Replay me"].join("\n"),
            tags: ["keep"],
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");
    const task = (
      await instance.repos.outline.listDocumentTasks(owner.workspaceId, {
        sourceEngine: "markdown",
        documentId: docId,
      })
    )[0];
    expect(task).toBeDefined();
    const trashed = await instance.repos.document.trashDocument(owner.workspaceId, docId);
    expect(trashed.trashedAt).not.toBeNull();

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
        makeEnvelope(clientId, `doc:${docId}`, {
          kind: "markdown_task.patch",
          entityId: docId,
          selector: {
            blockKey: task!.task.blockKey,
            title: task!.task.title,
            ...(task!.task.lineIndex !== null ? { lineIndex: task!.task.lineIndex } : {}),
          },
          patch: { checked: true },
        }),
      ]),
    );

    for (const result of results.results) {
      expect(result.status).toBe("rejected");
      expect(result.errorCode).toBe("CONFLICT");
      expect(result.errorMessage).toContain("is in trash and must be restored before updating");
    }

    const after = await instance.repos.document.getDocumentById(owner.workspaceId, docId);
    expect(after?.contentMarkdown).toBe("Original body\n\n- [ ] Replay me");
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

  test("markdown_task.patch finds tasks beyond the old 500-row space window (S07-P2-2)", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_task_window";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const total = 520;
    const lines: string[] = [];
    for (let i = 0; i < total - 1; i += 1) {
      lines.push(`- [ ] open task ${i}`);
    }
    lines.push(`- [x] late completed task ${total - 1}`);

    const createRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          kind: "document.create",
          entityId: docId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Many tasks",
            contentMarkdown: lines.join("\n"),
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");

    const tasks = await instance.repos.outline.listDocumentTasks(owner.workspaceId, {
      sourceEngine: "markdown",
      // Deliberately unbounded: proves the task exists beyond the old 500-row space window.
    });
    const target = tasks.find((row) => row.task.title === `late completed task ${total - 1}`);
    expect(target).toBeDefined();

    const patchRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${docId}`, {
          kind: "markdown_task.patch",
          entityId: docId,
          selector: {
            blockKey: target!.task.blockKey,
            title: target!.task.title,
            ...(target!.task.lineIndex !== null ? { lineIndex: target!.task.lineIndex } : {}),
          },
          patch: { checked: false },
        }),
      ]),
    );
    expect(patchRes.results[0]?.status).toBe("applied");
    const updated = await instance.repos.document.getDocumentById(owner.workspaceId, docId);
    expect(updated?.contentMarkdown).toContain(`- [ ] late completed task ${total - 1}`);
  });
});
