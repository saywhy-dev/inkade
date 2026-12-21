import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  classifyPushBatchAcks,
  createClientDeterministicId,
  ID_PREFIXES,
  PENDING_THREAD_PREFIX,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

const noopBlobReader: SyncBlobReader = {
  readAssembledUtf8: () => Promise.resolve(null),
  releaseAssembledBlob: () => Promise.resolve(false),
};

async function setupHarness() {
  const harness = await createTestApp({ prefix: "inkade-sync-integrity-", inMemory: true });
  const { kernel, services, sseHub } = harness.instance;
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader: noopBlobReader,
  });
  return { instance: harness.instance, service };
}

let mutationCounter = 1;

async function pushOp(
  service: SyncPushService,
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
): Promise<Awaited<ReturnType<SyncPushService["push"]>>["results"][number]> {
  const response = await service.push(makeOwnerPrincipal(), {
    clientId,
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    mutations: [
      {
        mutationId: `mut_integrity_${mutationCounter++}`,
        clientId,
        clientSeq: mutationCounter,
        partitionKey,
        createdAt: new Date().toISOString(),
        op,
      },
    ],
  });
  return response.results[0]!;
}

describe("Sync push dual-engine write integrity", () => {
  test("document.update_content rejects outline documents exactly like the REST/MCP path and leaves no illegal revision, dirty FTS or version bump", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;

    const doc = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "outline guard",
      contentMarkdown: "",
    });
    await instance.kernel.proseTree.ensureOutlineBaselineRevision(doc);
    await instance.kernel.proseTree.createOutlineNode(wsId, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "原始节点内容",
      noteMarkdown: "",
      collapsed: false,
      checked: null,
    });

    const before = await instance.kernel.proseTree.getDocumentById(wsId, doc.id);
    const bogus = "- 全新的内容，完全替换\n- 第二行\n";
    const result = await pushOp(service, "cli_outline_guard", `doc:${doc.id}`, {
      op: "prose.patch",
      documentId: doc.id,
      baseVersion: before!.version,
      baseContentSha256: sha256Hex(before!.contentMarkdown),
      contentMarkdown: bogus,
      contentSha256: sha256Hex(bogus),
      referencedAttachmentIds: [],
    });

    expect(result.status).toBe("rejected");
    expect(result.errorCode).toBe("VALIDATION_ERROR");
    expect(result.errorMessage).toContain("outline node operations");

    const after = await instance.kernel.proseTree.getDocumentById(wsId, doc.id);
    expect(after!.version).toBe(before!.version);
    expect(after!.contentMarkdown).toBe(before!.contentMarkdown);

    const nodes = await instance.kernel.proseTree.listOutlineNodes(doc.id);
    expect(nodes.map((node) => node.contentMarkdown)).toEqual(["原始节点内容"]);

    const latestRevision = await instance.kernel.proseTree.getLatestRevision(doc.id);
    expect(latestRevision?.contentMarkdown).not.toBe(bogus);
    const rawRevision = instance.sqlite
      .query<
        { content_markdown: string; outline_snapshot_json: string | null },
        [string]
      >(
        "SELECT content_markdown, outline_snapshot_json FROM document_revisions WHERE document_id = ? ORDER BY version DESC LIMIT 1",
      )
      .get(doc.id);
    expect(rawRevision?.content_markdown).not.toBe(bogus);
    expect(rawRevision?.outline_snapshot_json).not.toBeNull();

    const ftsRow = instance.sqlite
      .query<{ body: string }, [string]>("SELECT body FROM search_fts WHERE entity_key = ?")
      .get(`doc:${doc.id}`);
    expect(ftsRow?.body ?? "").not.toContain("全新的内容");
  });

  test("outline.batch echoes the document's own entity_seq so local document syncSeq matches server checksums and bucket verification converges", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;

    const doc = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "entity seq drift",
      contentMarkdown: "",
    });
    await instance.kernel.proseTree.ensureOutlineBaselineRevision(doc);

    const nodeIds = Array.from({ length: 5 }, () =>
      createClientDeterministicId(ID_PREFIXES.outlineNode),
    );
    const result = await pushOp(service, "cli_outline_seq", `doc:${doc.id}`, {
      op: "outline.batch",
      entityId: doc.id,
      operations: nodeIds.map((nodeId, index) => ({
        op: "create" as const,
        id: nodeId,
        parentNodeId: index === 0 ? null : nodeIds[index - 1]!,
        contentMarkdown: `offline node ${index}`,
        noteMarkdown: "",
        collapsed: false,
        checked: null,
      })),
    });

    expect(result.status).toBe("applied");
    const serverDocSeq = await instance.kernel.syncAudit.getEntityChecksumSeq(wsId, "document", doc.id);
    expect(serverDocSeq).not.toBeNull();
    expect(result.syncSeq).toBe(serverDocSeq!);

    // The document's own changelog entry must exist so other clients learn the new version too.
    const changelog = await instance.kernel.syncAudit.listChangelogSince(wsId, 0, { limit: 2000 });
    const docRow = changelog.find(
      (row) => row.entityType === "document" && row.entityId === doc.id,
    );
    expect(docRow?.op).toBe("put");
    expect(docRow?.syncSeq).toBe(serverDocSeq!);

    // Every outline node written by the batch also owns a checksum row.
    for (const nodeId of nodeIds) {
      const nodeSeq = await instance.kernel.syncAudit.getEntityChecksumSeq(wsId, "outline_node", nodeId);
      expect(nodeSeq).not.toBeNull();
    }
  });

  test("daily.append echoes the daily document's entity_seq and records its changelog put", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const op: SyncMutationOp = {
      op: "daily.append",
      entityId: createClientDeterministicId(ID_PREFIXES.document),
      nodeId,
      date: "2026-12-08",
      input: {
        contentMarkdown: "daily offline node",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
      },
    };
    const result = await pushOp(service, "cli_daily_seq", "daily:2026-12-08", op);
    expect(result.status).toBe("applied");
    const dailyDocId = asDocumentId(result.canonicalEntityId!);
    expect(result).toMatchObject({ entityType: "document", entityId: nodeId, entity: { id: dailyDocId } });
    const frozen = [{ mutationId: result.mutationId, op }];
    expect(classifyPushBatchAcks(frozen, [result]).settled).toHaveLength(1);
    const wrongType = classifyPushBatchAcks(frozen, [{ ...result, entityType: "outline_node" }]);
    expect(wrongType.mismatchedTargetMutationIds).toEqual([result.mutationId]);
    expect(wrongType.deferred).toEqual(frozen);
    const serverDocSeq = await instance.kernel.syncAudit.getEntityChecksumSeq(
      wsId,
      "document",
      dailyDocId,
    );
    expect(serverDocSeq).not.toBeNull();
    expect(result.syncSeq).toBe(serverDocSeq!);

    const changelog = await instance.kernel.syncAudit.listChangelogSince(wsId, 0, { limit: 2000 });
    const docRow = changelog.find(
      (row) => row.entityType === "document" && row.entityId === dailyDocId,
    );
    expect(docRow?.op).toBe("put");
    expect(docRow?.syncSeq).toBe(serverDocSeq!);
  });

  test("thread_binding sync upsert/delete guards externalThreadId conflicts, queued->running promotion, targetType mismatch, and missing space schema rejection", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;

    const created = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Sync V3 binding mutation guard",
      parseQuickSyntax: false,
    });
    const priorStatusId = created.statusId;

    const delegated = await instance.services.task.delegateToAgent(owner, created.id, {
      adeKind: "codex",
      title: "Queued Sync Delegation",
    });
    expect(delegated.binding.externalThreadId.startsWith(PENDING_THREAD_PREFIX)).toBe(true);
    expect(delegated.binding.targetTitle).toBe(created.title);
    expect(delegated.task.statusId).toBe(priorStatusId);

    // 1. In-place upsert updating externalThreadId while staying queued succeeds (no false CONFLICT) and does NOT promote task.
    const stayQueuedRes = await pushOp(service, "cli_binding_kernel", `task:${created.id}`, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: delegated.binding.id,
      targetType: "task",
      targetId: created.id,
      input: {
        adeKind: "codex",
        externalThreadId: "thr_integrity_sync_1",
        title: "Still Queued Binding",
        status: "queued",
      },
    });
    expect(stayQueuedRes.status).toBe("applied");
    const taskAfterQueued = await instance.kernel.work.getTaskById(wsId, created.id);
    expect(taskAfterQueued?.statusId).toBe(priorStatusId);

    // 2. Different entityId reusing the same externalThreadId must reject with CONFLICT.
    const hijackRes = await pushOp(service, "cli_binding_kernel", `task:${created.id}`, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: createClientDeterministicId(ID_PREFIXES.threadBinding),
      targetType: "task",
      targetId: created.id,
      input: {
        adeKind: "codex",
        externalThreadId: "thr_integrity_sync_1",
        title: "Hijack Attempt",
        status: "running",
      },
    });
    expect(hijackRes.status).toBe("rejected");
    expect(hijackRes.errorCode).toBe("CONFLICT");

    // 3. In-place upsert transitioning queued -> running promotes the task and captures cancelRevertStatusId.
    const promoteRes = await pushOp(service, "cli_binding_kernel", `task:${created.id}`, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: delegated.binding.id,
      targetType: "task",
      targetId: created.id,
      input: {
        adeKind: "codex",
        externalThreadId: "thr_integrity_sync_1",
        title: "Running Sync Binding",
        status: "running",
      },
    });
    expect(promoteRes.status).toBe("applied");
    const promotedTask = await instance.kernel.work.getTaskById(wsId, created.id);
    const states = await instance.kernel.work.listWorkflowStates(wsId);
    expect(states.find((s) => s.id === promotedTask?.statusId)?.category).toBe("started");
    expect(promotedTask?.cancelRevertStatusId).toBe(priorStatusId);

    // 4. Delete with mismatched targetType must reject with NOT_FOUND and leave binding intact.
    const badDeleteRes = await pushOp(service, "cli_binding_kernel", `task:${created.id}`, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "delete",
      entityId: delegated.binding.id,
      targetType: "document",
      targetId: created.id,
    });
    expect(badDeleteRes.status).toBe("rejected");
    expect(badDeleteRes.errorCode).toBe("NOT_FOUND");
    expect(await instance.kernel.object.getThreadBindingById(wsId, delegated.binding.id)).not.toBeNull();

    // 5. Space-scoped entity_property_schema targeting a nonexistent spaceId must reject with NOT_FOUND.
    const missingSpaceSchemaRes = await pushOp(
      service,
      "cli_binding_kernel",
      "schema:missing_space",
      {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "upsert",
        entityId: createClientDeterministicId(ID_PREFIXES.entityPropertySchema),
        entityType: "task",
        scopeType: "space",
        scopeId: createClientDeterministicId(ID_PREFIXES.space),
        fields: [
          {
            key: "custom_guard",
            label: "Guard",
            type: "text",
            options: [],
          },
        ],
      },
    );
    expect(missingSpaceSchemaRes.status).toBe("rejected");
    expect(missingSpaceSchemaRes.errorCode).toBe("NOT_FOUND");
  });
});
