import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  classifyPushBatchAcks,
  createClientDeterministicId,
  DEFAULT_HOST_KIND,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  parseDocumentOnceCached,
  PENDING_THREAD_PREFIX,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationOp,
  type OpenEntityType,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import { ClientAliasLookup } from "./sync-push-alias-lookup.ts";
import { rewriteOpWithAliases } from "./sync-push-alias-rewrite.ts";
import { handleDocumentSyncOp } from "./sync-push-document.ts";
import {
  bindReferencedAttachments,
  handleDocumentHardDelete,
  handleDocumentTrash,
  resolveSyncActorMeta,
} from "./sync-push-document-helpers.ts";
import { handleEntityKernelSyncOp } from "./sync-push-entity-kernel.ts";
import { createSyncMutationCommand } from "./sync-push-commands.ts";
import { createSyncGroupPrepareContext } from "./sync-push-inline-refs.ts";
import { handleOutlineSyncOp } from "./sync-push-outline.ts";
import { handlePdfAnnotationDelete, handlePdfAnnotationUpsert } from "./sync-push-pdf-entities.ts";
import { SyncPushService } from "./sync-push-service.ts";
import { handleWorkItemSyncOp } from "./sync-push-work-items.ts";
import {
  handleDocumentTemplateUpsert,
  handleSavedViewUpsert,
  handleSpaceArchive,
  handleSpaceDelete,
  handleSpaceUpsert,
  handleWorkspaceTagUpsert,
} from "./sync-push-workspace-entities.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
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

async function expectReject(
  promise: Promise<unknown>,
  expected: Record<string, unknown>,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toMatchObject(expected);
}

async function expectRejectThrow(promise: Promise<unknown>): Promise<void> {
  let rejected = false;
  try {
    await promise;
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);
}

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

  test("rewriteOpWithAliases maps every entity type, optional field, null/undefined passthrough, relation, lifecycle, and outline sub-op", () => {
    const ws = asWorkspaceId("ws_alias_rw");
    const rec = (entityType: OpenEntityType | "pdf_annotation", clientEntityId: string, canonicalEntityId: string) => ({
      workspaceId: ws,
      principalKey: "user:u1",
      deviceClientId: "cli_1",
      scopeHash: "h1",
      entityType: entityType as OpenEntityType,
      clientEntityId,
      canonicalEntityId,
      createdAt: "",
    });
    const aliases = new ClientAliasLookup([
      rec("space", "spc_c", "spc_s"),
      rec("project", "prj_c", "prj_s"),
      rec("project_milestone", "mls_c", "mls_s"),
      rec("workflow_state", "wfs_c", "wfs_s"),
      rec("document", "doc_c", "doc_s"),
      rec("task", "tsk_c", "tsk_s"),
      rec("document_template", "tpl_c", "tpl_s"),
      rec("saved_view", "view_c", "view_s"),
      rec("document_asset", "das_c", "das_s"),
      rec("pdf_annotation", "pan_c", "pan_s"),
      rec("outline_node", "on_c", "on_s"),
      rec("entity_tag", "etg_c", "etg_s"),
      rec("entity_link", "lnk_c", "lnk_s"),
      rec("entity_comment", "cmt_c", "cmt_s"),
      rec("object_blob", "ob_c", "ob_s"),
      rec("attachment_meta", "att_c", "att_s"),
      rec("entity_property_schema", "eps_c", "eps_s"),
      rec("thread_binding", "thr_c", "thr_s"),
      rec("custom:card", "obj_c", "obj_s"),
    ]);

    // workflow_state upsert: space, project, and workspace scopeId handling
    expect(
      rewriteOpWithAliases(
        { op: "object.upsert", entityType: "workflow_state", entityId: asWorkflowStateId("wfs_c"), payload: { scopeType: "space", scopeId: asSpaceId("spc_c"), name: "S", category: "unstarted" } },
        aliases,
      ),
    ).toMatchObject({ entityId: "wfs_s", payload: { scopeId: "spc_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.upsert", entityType: "workflow_state", entityId: asWorkflowStateId("wfs_c"), payload: { scopeType: "project", scopeId: asProjectId("prj_c"), name: "P", category: "unstarted" } },
        aliases,
      ),
    ).toMatchObject({ entityId: "wfs_s", payload: { scopeId: "prj_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.upsert", entityType: "workflow_state", entityId: asWorkflowStateId("wfs_c"), payload: { scopeType: "workspace", scopeId: null, name: "W", category: "unstarted" } },
        aliases,
      ),
    ).toMatchObject({ entityId: "wfs_s", payload: { scopeId: null } });

    // task upsert with milestoneId & parentTaskId (set + null + omitted)
    expect(
      rewriteOpWithAliases(
        { op: "object.upsert", entityType: "task", entityId: asTaskId("tsk_c"), payload: { spaceId: asSpaceId("spc_c"), title: "T", milestoneId: asProjectMilestoneId("mls_c"), parentTaskId: asTaskId("tsk_c") } },
        aliases,
      ),
    ).toMatchObject({ entityId: "tsk_s", payload: { spaceId: "spc_s", milestoneId: "mls_s", parentTaskId: "tsk_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.upsert", entityType: "task", entityId: asTaskId("tsk_c"), payload: { spaceId: asSpaceId("spc_c"), title: "T", milestoneId: null, parentTaskId: null } },
        aliases,
      ),
    ).toMatchObject({ payload: { milestoneId: null, parentTaskId: null } });

    // custom object upsert/patch with spaceId, parentId, coverBlobId
    expect(
      rewriteOpWithAliases(
        { op: "object.upsert", entityType: "custom:card", entityId: asObjectId("obj_c"), payload: { title: "Card", spaceId: asSpaceId("spc_c"), parentId: asObjectId("obj_c"), coverBlobId: asAttachmentId("att_c") } },
        aliases,
      ),
    ).toMatchObject({ entityId: "obj_s", payload: { spaceId: "spc_s", parentId: "obj_s", coverBlobId: "att_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.patch", entityType: "custom:card", entityId: asObjectId("obj_c"), patch: { spaceId: asSpaceId("spc_c"), coverBlobId: asAttachmentId("att_c") } },
        aliases,
      ),
    ).toMatchObject({ entityId: "obj_s", patch: { spaceId: "spc_s", coverBlobId: "att_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.patch", entityType: "custom:card", entityId: asObjectId("obj_c"), patch: {} },
        aliases,
      ),
    ).toMatchObject({ entityId: "obj_s", patch: {} });

    // document & task patch
    expect(
      rewriteOpWithAliases(
        { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_c"), patch: { spaceId: asSpaceId("spc_c") } },
        aliases,
      ),
    ).toMatchObject({ entityId: "doc_s", patch: { spaceId: "spc_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_c"), patch: { title: "Only" } },
        aliases,
      ),
    ).toMatchObject({ entityId: "doc_s", patch: { title: "Only" } });
    expect(
      rewriteOpWithAliases(
        { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_c"), patch: { spaceId: asSpaceId("spc_c"), milestoneId: asProjectMilestoneId("mls_c"), parentTaskId: asTaskId("tsk_c") } },
        aliases,
      ),
    ).toMatchObject({ entityId: "tsk_s", patch: { spaceId: "spc_s", milestoneId: "mls_s", parentTaskId: "tsk_s" } });

    // object.lifecycle with transitionParams (fallbackStateId, annotationId, projectId, documentId) and without
    expect(
      rewriteOpWithAliases(
        {
          op: "object.lifecycle",
          entityType: "document_asset",
          entityId: asDocumentAssetId("das_c"),
          transition: "delete",
          transitionParams: {
            fallbackStateId: asWorkflowStateId("wfs_c"),
            annotationId: asPdfAnnotationId("pan_c"),
            projectId: asProjectId("prj_c"),
            documentId: asDocumentId("doc_c"),
          },
        },
        aliases,
      ),
    ).toMatchObject({
      entityId: "das_s",
      transitionParams: { fallbackStateId: "wfs_s", annotationId: "pan_s", projectId: "prj_s", documentId: "doc_s" },
    });
    expect(
      rewriteOpWithAliases(
        { op: "object.lifecycle", entityType: "document", entityId: asDocumentId("doc_c"), transition: "trash" },
        aliases,
      ),
    ).toMatchObject({ entityId: "doc_s" });

    // relation.mutate: entity_tag attach/detach, entity_comment create/update, entity_property_schema, thread_binding
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: asEntityTagId("etg_c"), targetType: "document", targetId: asDocumentId("doc_c"), tagKey: "t", spaceId: asSpaceId("spc_c") },
        aliases,
      ),
    ).toMatchObject({ entityId: "etg_s", targetId: "doc_s", spaceId: "spc_s" });
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "entity_tag", action: "detach", entityId: asEntityTagId("etg_c"), targetType: "document", targetId: asDocumentId("doc_c"), tagKey: "t" },
        aliases,
      ),
    ).toMatchObject({ entityId: "etg_s", targetId: "doc_s" });
    expect(
      rewriteOpWithAliases(
        {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: asEntityCommentId("cmt_c"),
          targetType: "document",
          targetId: asDocumentId("doc_c"),
          spaceId: asSpaceId("spc_c"),
          input: { targetType: "document", targetId: asDocumentId("doc_c"), anchorKind: "entity", bodyMarkdown: "hi", parentId: asEntityCommentId("cmt_c") },
        },
        aliases,
      ),
    ).toMatchObject({ entityId: "cmt_s", targetId: "doc_s", spaceId: "spc_s", input: { parentId: "cmt_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: asEntityCommentId("cmt_c"), patch: { bodyMarkdown: "edited" } },
        aliases,
      ),
    ).toMatchObject({ entityId: "cmt_s" });
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: asEntityPropertySchemaId("eps_c"), entityType: "document", scopeType: "space", scopeId: "spc_c", fields: [] },
        aliases,
      ),
    ).toMatchObject({ entityId: "eps_s", scopeId: "spc_s" });
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: asEntityPropertySchemaId("eps_c"), entityType: "document", scopeType: "workspace", scopeId: null, fields: [] },
        aliases,
      ),
    ).toMatchObject({ entityId: "eps_s", scopeId: null });
    expect(
      rewriteOpWithAliases(
        {
          op: "relation.mutate",
          relation: "thread_binding",
          action: "upsert",
          entityId: asThreadBindingId("thr_c"),
          targetType: "task",
          targetId: asTaskId("tsk_c"),
          spaceId: asSpaceId("spc_c"),
          input: { adeKind: "codex", externalThreadId: "e1", title: "T", status: "queued", parentBindingId: asThreadBindingId("thr_c") },
        },
        aliases,
      ),
    ).toMatchObject({ entityId: "thr_s", targetId: "tsk_s", input: { parentBindingId: "thr_s" } });
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "thread_binding", action: "delete", entityId: asThreadBindingId("thr_c"), targetType: "task", targetId: asTaskId("tsk_c") },
        aliases,
      ),
    ).toMatchObject({ entityId: "thr_s", targetId: "tsk_s" });
    expect(
      rewriteOpWithAliases(
        { op: "relation.mutate", relation: "thread_binding", action: "delete", entityId: asThreadBindingId("thr_c") },
        aliases,
      ),
    ).toMatchObject({ entityId: "thr_s" });

    // outline.batch create/update/move/delete with embeddedEntity (null vs object), parentNodeId, rolledOverToDocId, beforeNodeId
    const rewrittenBatch = rewriteOpWithAliases(
      {
        op: "outline.batch",
        entityId: asDocumentId("doc_c"),
        operations: [
          { op: "create", id: asOutlineNodeId("on_c"), parentNodeId: asOutlineNodeId("on_c"), contentMarkdown: "c", embeddedEntity: null },
          { op: "create", id: asOutlineNodeId("on_c"), parentNodeId: null, contentMarkdown: "c2", embeddedEntity: { entityType: "document", entityId: "doc_c" } },
          { op: "update", nodeId: asOutlineNodeId("on_c"), rolledOverToDocId: asDocumentId("doc_c"), embeddedEntity: { entityType: "task", entityId: "tsk_c" } },
          { op: "move", nodeId: asOutlineNodeId("on_c"), parentNodeId: asOutlineNodeId("on_c"), afterNodeId: asOutlineNodeId("on_c"), beforeNodeId: asOutlineNodeId("on_c") },
          { op: "delete", nodeId: asOutlineNodeId("on_c") },
        ],
      },
      aliases,
    ) as Extract<SyncMutationOp, { op: "outline.batch" }>;
    expect(rewrittenBatch.entityId).toBe(asDocumentId("doc_s"));
    expect(rewrittenBatch.operations[0]).toMatchObject({ id: "on_s", parentNodeId: "on_s", embeddedEntity: null });
    expect(rewrittenBatch.operations[1]).toMatchObject({ embeddedEntity: { entityType: "document", entityId: "doc_s" } });
    expect(rewrittenBatch.operations[2]).toMatchObject({ nodeId: "on_s", rolledOverToDocId: "doc_s", embeddedEntity: { entityId: "tsk_s" } });
    expect(rewrittenBatch.operations[3]).toMatchObject({ nodeId: "on_s", parentNodeId: "on_s", afterNodeId: "on_s", beforeNodeId: "on_s" });
    expect(rewrittenBatch.operations[4]).toMatchObject({ nodeId: "on_s" });

    // Sanity check remaining alias mappings via template/savedView/objectBlob/link/entityTag ids
    expect(aliases.template(asTemplateId("tpl_c"))).toBe(asTemplateId("tpl_s"));
    expect(aliases.savedView(asSavedViewId("view_c"))).toBe(asSavedViewId("view_s"));
    expect(aliases.objectBlob(asEntityAttachmentId("ob_c"))).toBe(asEntityAttachmentId("ob_s"));
    expect(aliases.link(asLinkId("lnk_c"))).toBe(asLinkId("lnk_s"));
  });

  test("entity-kernel, pdf-entities, work-items, and workspace-entities cover authorization, duplicate guards, version conflicts, and optional fields", async () => {
    const { instance } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const deps = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
    };
    const hiddenSpace = await instance.kernel.workspaceAuth.createSpace(wsId, { name: "Hidden Kernel" });
    const researchWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
      { workspaceId: wsId, tokenId: "tok_kernel_res" },
    );
    const reader = makeScopedPrincipal(
      { permission: "read", spaceIds: "*" },
      { workspaceId: wsId, tokenId: "tok_kernel_rd" },
    );

    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Kernel Target Doc",
      contentMarkdown: "body",
    });
    const docOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "PDF Outline Doc",
      contentMarkdown: "",
    });
    const hiddenDoc = await instance.services.document.createDocument(owner, {
      spaceId: hiddenSpace.id,
      kind: "article",
      title: "Hidden PDF Doc",
      contentMarkdown: "secret",
    });
    const att = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "k.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex(TINY_PNG_BYTES),
      storageKey: `${wsId}/k.png`,
    });

    // --- entity-kernel: tag allowlist, detach mutated true/false, blob bind duplicate/sourceRefId, schema delete, thread_binding target change/default adeKind ---
    const taggedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged Kernel Doc",
      contentMarkdown: "body",
      tags: ["oktag"],
    });
    const tagAllowAgent = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["oktag"] },
      { workspaceId: wsId, tokenId: "tok_tag_lim" },
    );
    await expectReject(
      handleEntityKernelSyncOp(deps, tagAllowAgent, {
        op: "relation.mutate",
        relation: "entity_tag",
        action: "attach",
        entityId: createClientDeterministicId(ID_PREFIXES.entityTag),
        targetType: "document",
        targetId: taggedDoc.id,
        tagKey: "forbidden",
      }), { code: "FORBIDDEN" });
    const attachedRes = await handleEntityKernelSyncOp(deps, tagAllowAgent, {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "attach",
      entityId: createClientDeterministicId(ID_PREFIXES.entityTag),
      targetType: "document",
      targetId: taggedDoc.id,
      tagKey: "oktag",
    });
    expect(attachedRes.mutated).toBe(true);
    expect(
      (
        await handleEntityKernelSyncOp(deps, tagAllowAgent, {
          op: "relation.mutate",
          relation: "entity_tag",
          action: "detach",
          entityId: createClientDeterministicId(ID_PREFIXES.entityTag),
          targetType: "document",
          targetId: taggedDoc.id,
          tagKey: "oktag",
        })
      ).mutated,
    ).toBe(true);
    expect(
      (
        await handleEntityKernelSyncOp(deps, owner, {
          op: "relation.mutate",
          relation: "entity_tag",
          action: "detach",
          entityId: createClientDeterministicId(ID_PREFIXES.entityTag),
          targetType: "document",
          targetId: taggedDoc.id,
          tagKey: "oktag",
        })
      ).mutated,
    ).toBe(false);

    const bind1 = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
      blobId: att.id,
      targetType: "document",
      targetId: doc.id,
      role: "inline",
      source: "inline_ref",
      sourceRefId: "ref_a",
    });
    expect(bind1.mutated).toBe(true);
    // Duplicate tuple with different entityId returns mutated=false.
    const dupBind = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
      blobId: att.id,
      targetType: "document",
      targetId: doc.id,
      role: "inline",
      source: "inline_ref",
      sourceRefId: "ref_a",
    });
    expect(dupBind.mutated).toBe(false);
    expect(dupBind.canonicalEntityId).toBe(bind1.canonicalEntityId);
    // Different sourceRefId creates a separate binding.
    const bind2 = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
      blobId: att.id,
      targetType: "document",
      targetId: doc.id,
      role: "inline",
      source: "inline_ref",
      sourceRefId: "ref_b",
    });
    expect(bind2.mutated).toBe(true);
    const unbindOne = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "object_blob",
      action: "unbind",
      entityId: asEntityAttachmentId(bind2.canonicalEntityId!),
      blobId: att.id,
      targetType: "document",
      targetId: doc.id,
      role: "inline",
      sourceRefId: "ref_b",
    });
    expect(unbindOne.mutated).toBe(true);
    const remainingBlobs = await instance.kernel.blob.listObjectBlobs(wsId, "document", doc.id);
    expect(remainingBlobs.filter((b) => b.blobId === att.id && b.deletedAt === null).map((b) => b.sourceRefId)).toEqual(["ref_a"]);
    const unbindMiss = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "object_blob",
      action: "unbind",
      entityId: asEntityAttachmentId(bind2.canonicalEntityId!),
      blobId: att.id,
      targetType: "document",
      targetId: doc.id,
      role: "inline",
      sourceRefId: "ref_missing",
    });
    expect(unbindMiss.mutated).toBe(false);

    // Property schema delete clears existing fields and rejects missing id.
    const schemaId = createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
    await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: schemaId,
      entityType: "document",
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.research,
      fields: [{ key: "phase", label: "Phase", type: "text", options: [] }],
    });
    expect(
      (
        await handleEntityKernelSyncOp(deps, owner, {
          op: "relation.mutate",
          relation: "entity_property_schema",
          action: "delete",
          entityId: schemaId,
        })
      ).mutated,
    ).toBe(true);
    await expectReject(
      handleEntityKernelSyncOp(deps, owner, {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "delete",
        entityId: createClientDeterministicId(ID_PREFIXES.entityPropertySchema),
      }), { code: "NOT_FOUND" });

    // Thread binding upsert: patch-only update without title/externalThreadId, retargeting, default adeKind conflict.
    const tbId = createClientDeterministicId(ID_PREFIXES.threadBinding);
    await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: tbId,
      targetType: "document",
      targetId: doc.id,
      input: { adeKind: DEFAULT_HOST_KIND, externalThreadId: "thr_ek_1", title: "TB1", status: "queued" },
    });
    // Default adeKind (omitted -> DEFAULT_HOST_KIND) collides with existing binding; explicit different adeKind does not.
    await expectReject(
      handleEntityKernelSyncOp(deps, owner, {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: createClientDeterministicId(ID_PREFIXES.threadBinding),
        targetType: "document",
        targetId: doc.id,
        input: { externalThreadId: "thr_ek_1", title: "DefaultKindConflict", status: "queued" } as never,
      }), { code: "CONFLICT" });
    const otherKindTb = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: createClientDeterministicId(ID_PREFIXES.threadBinding),
      targetType: "document",
      targetId: doc.id,
      input: { adeKind: "codex", externalThreadId: "thr_ek_1", title: "OtherKindOk", status: "queued" },
    });
    expect(otherKindTb.status).toBe("applied");

    // In-place upsert with externalThreadId + title updates title; without title preserves existing title.
    await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: tbId,
      targetType: "document",
      targetId: doc.id,
      input: { adeKind: DEFAULT_HOST_KIND, externalThreadId: "thr_ek_1", title: "TB1 Renamed", status: "queued" },
    });
    expect((await instance.kernel.object.getThreadBindingById(wsId, tbId))?.title).toBe("TB1 Renamed");
    await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: tbId,
      targetType: "document",
      targetId: doc.id,
      input: { externalThreadId: "thr_ek_1", status: "running" } as never,
    });
    expect((await instance.kernel.object.getThreadBindingById(wsId, tbId))?.title).toBe("TB1 Renamed");

    // Retargeting a binding whose previous target is hidden from caller must fail closed NOT_FOUND.
    const hiddenTbId = createClientDeterministicId(ID_PREFIXES.threadBinding);
    await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: hiddenTbId,
      targetType: "document",
      targetId: hiddenDoc.id,
      input: { adeKind: "codex", externalThreadId: "thr_ek_hidden", title: "HiddenTB", status: "queued" },
    });
    await expectReject(
      handleEntityKernelSyncOp(deps, researchWriter, {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: hiddenTbId,
        targetType: "document",
        targetId: doc.id,
        input: { status: "running" },
      }), { code: "NOT_FOUND" });

    const tbPatched = await handleEntityKernelSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: tbId,
      targetType: "document",
      targetId: docOutline.id,
      input: { status: "running" },
    });
    expect(tbPatched.status).toBe("applied");

    // --- pdf-entities: validation errors, resurrection, article vs outline companion note, ownership visibility ---
    const pdfAtt = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "sample.pdf",
      mimeType: "application/pdf",
      byteSize: 128,
      sha256: sha256Hex("sample-pdf-bytes"),
      storageKey: `${wsId}/sample.pdf`,
    });
    const assetOutline = await instance.kernel.blob.createDocumentAsset(wsId, {
      attachmentId: pdfAtt.id,
      companionDocumentId: docOutline.id,
      assetKind: "pdf",
      pageCount: 2,
    });
    const pdfAtt2 = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "article.pdf",
      mimeType: "application/pdf",
      byteSize: 128,
      sha256: sha256Hex("article-pdf-bytes"),
      storageKey: `${wsId}/article.pdf`,
    });
    const assetArticle = await instance.kernel.blob.createDocumentAsset(wsId, {
      attachmentId: pdfAtt2.id,
      companionDocumentId: doc.id,
      assetKind: "pdf",
      pageCount: 1,
    });
    const pdfAttHidden = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "hidden.pdf",
      mimeType: "application/pdf",
      byteSize: 64,
      sha256: sha256Hex("hidden-pdf-bytes"),
      storageKey: `${wsId}/hidden.pdf`,
    });
    const assetHidden = await instance.kernel.blob.createDocumentAsset(wsId, {
      attachmentId: pdfAttHidden.id,
      companionDocumentId: hiddenDoc.id,
      assetKind: "pdf",
      pageCount: 1,
    });
    const pdfAttOrphan = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "orphan.pdf",
      mimeType: "application/pdf",
      byteSize: 64,
      sha256: sha256Hex("orphan-pdf-bytes"),
      storageKey: `${wsId}/orphan.pdf`,
    });
    const assetOrphan = await instance.kernel.blob.createDocumentAsset(wsId, {
      attachmentId: pdfAttOrphan.id,
      companionDocumentId: null,
      assetKind: "pdf",
      pageCount: 1,
    });

    const annMissingFieldId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    for (const badPayload of [
      { documentId: docOutline.id, annotationId: annMissingFieldId, rects: [{ x: 0, y: 0, width: 1, height: 1 }], quote: "q" },
      { documentId: docOutline.id, annotationId: annMissingFieldId, page: 1, rects: [], quote: "q" },
      { documentId: docOutline.id, annotationId: annMissingFieldId, page: 1, rects: [{ x: 0, y: 0, width: 1, height: 1 }], quote: "" },
    ]) {
      await expectReject(
        handlePdfAnnotationUpsert(deps, owner, {
          op: "object.upsert",
          entityType: "document_asset",
          entityId: assetOutline.id,
          payload: badPayload,
        }), { code: "VALIDATION_ERROR" });
    }

    // Restricted token cannot probe orphan, hidden, or doc-only DocumentAsset ownership.
    await expectReject(
      handlePdfAnnotationUpsert(deps, researchWriter, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetOrphan.id,
        payload: { documentId: docOutline.id, annotationId: annMissingFieldId, page: 1, rects: [{ x: 0, y: 0, width: 1, height: 1 }], quote: "q" },
      }), { code: "NOT_FOUND" });
    await expectReject(
      handlePdfAnnotationUpsert(deps, researchWriter, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetHidden.id,
        payload: { documentId: docOutline.id, annotationId: annMissingFieldId, page: 1, rects: [{ x: 0, y: 0, width: 1, height: 1 }], quote: "q" },
      }), { code: "NOT_FOUND" });
    const docOnlyWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["document"] },
      { workspaceId: wsId, tokenId: "tok_pdf_doconly" },
    );
    await expectReject(
      handlePdfAnnotationUpsert(deps, docOnlyWriter, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetArticle.id,
        payload: { documentId: docOutline.id, annotationId: annMissingFieldId, page: 1, rects: [{ x: 0, y: 0, width: 1, height: 1 }], quote: "q" },
      }), { code: "NOT_FOUND" });
    // Mismatched asset owned by another readable doc rejects FORBIDDEN.
    await expectReject(
      handlePdfAnnotationUpsert(deps, researchWriter, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetArticle.id,
        payload: { documentId: docOutline.id, annotationId: annMissingFieldId, page: 1, rects: [{ x: 0, y: 0, width: 1, height: 1 }], quote: "q" },
      }), { code: "FORBIDDEN" });

    // Upsert with noteNodeId on outline creates companion node; delete soft-deletes; re-upsert resurrects.
    const annId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const noteNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await handlePdfAnnotationUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "document_asset",
      entityId: assetOutline.id,
      payload: {
        documentId: docOutline.id,
        annotationId: annId,
        noteNodeId,
        page: 1,
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
        quote: "first quote",
      },
    });
    expect((await instance.kernel.proseTree.getOutlineNodeById(docOutline.id, noteNodeId))?.deletedAt).toBeNull();
    await handlePdfAnnotationDelete(deps, owner, {
      op: "object.lifecycle",
      entityType: "document_asset",
      entityId: assetOutline.id,
      transition: "delete",
      transitionParams: { documentId: docOutline.id, annotationId: annId },
    });
    expect((await instance.kernel.proseTree.getOutlineNodeById(docOutline.id, noteNodeId))?.deletedAt).not.toBeNull();
    await handlePdfAnnotationUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "document_asset",
      entityId: assetOutline.id,
      payload: {
        documentId: docOutline.id,
        annotationId: annId,
        noteNodeId,
        page: 1,
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
        quote: "resurrected quote",
      },
    });
    expect((await instance.kernel.proseTree.getOutlineNodeById(docOutline.id, noteNodeId))?.deletedAt).toBeNull();

    // Article asset with noteNodeId: null skips outline companion creation; delete missing annotation rejects NOT_FOUND.
    const artAnnId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    await handlePdfAnnotationUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "document_asset",
      entityId: assetArticle.id,
      payload: {
        documentId: doc.id,
        annotationId: artAnnId,
        noteNodeId: null,
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
        quote: "article quote",
      },
    });
    await expectReject(
      handlePdfAnnotationDelete(deps, owner, {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: assetArticle.id,
        transition: "delete",
        transitionParams: { documentId: doc.id, annotationId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation) },
      }), { code: "NOT_FOUND" });

    // --- work-items: project create conflict, update expectedVersion/spaceId, delete tagAllowlist/version, archive/restore version, milestone version, workflow_state scopes ---
    const prjId = createClientDeterministicId(ID_PREFIXES.project);
    await handleWorkItemSyncOp(deps, owner, {
      op: "object.upsert",
      entityType: "project",
      entityId: prjId,
      payload: { spaceId: DEFAULT_SPACE_IDS.research, name: "Work Item Prj" },
    });
    const projectsOnlyWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.projects] },
      { workspaceId: wsId, tokenId: "tok_wi_prj" },
    );
    await expectReject(
      handleWorkItemSyncOp(deps, projectsOnlyWriter, {
        op: "object.upsert",
        entityType: "project",
        entityId: prjId,
        payload: { spaceId: DEFAULT_SPACE_IDS.projects, name: "Clash" },
      }), { code: "CONFLICT" });
    await expectReject(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.patch",
        entityType: "project",
        entityId: prjId,
        expectedVersion: 99,
        patch: { name: "Stale" },
      }), { errorCode: "VERSION_CONFLICT" });
    await expectReject(
      handleWorkItemSyncOp(deps, researchWriter, {
        op: "object.patch",
        entityType: "project",
        entityId: prjId,
        patch: { spaceId: hiddenSpace.id },
      }), { code: "NOT_FOUND" });
    await expectReject(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.patch",
        entityType: "project",
        entityId: prjId,
        patch: { spaceId: createClientDeterministicId(ID_PREFIXES.space) },
      }), { code: "NOT_FOUND" });
    await handleWorkItemSyncOp(deps, owner, {
      op: "object.patch",
      entityType: "project",
      entityId: prjId,
      expectedVersion: 1,
      patch: { spaceId: DEFAULT_SPACE_IDS.projects },
    });

    const mlsId = createClientDeterministicId(ID_PREFIXES.projectMilestone);
    await handleWorkItemSyncOp(deps, owner, {
      op: "object.upsert",
      entityType: "project_milestone",
      entityId: mlsId,
      payload: { projectId: prjId, name: "M1" },
    });
    await expectReject(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.lifecycle",
        entityType: "project_milestone",
        entityId: mlsId,
        transition: "delete",
        expectedVersion: 99,
        transitionParams: { projectId: prjId },
      }), { errorCode: "VERSION_CONFLICT" });
    const mlsDelOk = await handleWorkItemSyncOp(deps, owner, {
      op: "object.lifecycle",
      entityType: "project_milestone",
      entityId: mlsId,
      transition: "delete",
      expectedVersion: 1,
      transitionParams: { projectId: prjId },
    });
    expect(mlsDelOk.mutated).toBe(true);
    await expectReject(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.lifecycle",
        entityType: "project",
        entityId: prjId,
        transition: "archive",
        expectedVersion: 99,
      }), { errorCode: "VERSION_CONFLICT" });
    await handleWorkItemSyncOp(deps, owner, {
      op: "object.lifecycle",
      entityType: "project",
      entityId: prjId,
      transition: "archive",
      expectedVersion: 2,
    });
    await handleWorkItemSyncOp(deps, owner, {
      op: "object.lifecycle",
      entityType: "project",
      entityId: prjId,
      transition: "restore",
      expectedVersion: 3,
    });
    await expectReject(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.lifecycle",
        entityType: "project",
        entityId: prjId,
        transition: "delete",
        expectedVersion: 99,
      }), { errorCode: "VERSION_CONFLICT" });

    // Project tagAllowlist delete check & workflow_state scope checks
    await instance.kernel.object.attachTag(
      wsId,
      DEFAULT_SPACE_IDS.projects,
      { entityType: "project", entityId: prjId },
      "locked_prj",
    );
    const tagAdminProjects = makeScopedPrincipal(
      { permission: "admin", spaceIds: [DEFAULT_SPACE_IDS.projects], tagAllowlist: ["other_tag"], denyHardDelete: false },
      { workspaceId: wsId, tokenId: "tok_wi_tag_adm" },
    );
    await expectReject(
      handleWorkItemSyncOp(deps, tagAdminProjects, {
        op: "object.lifecycle",
        entityType: "project",
        entityId: prjId,
        transition: "delete",
      }), { errorCode: "NOT_FOUND" });
    const matchingTagAdmin = makeScopedPrincipal(
      { permission: "admin", spaceIds: [DEFAULT_SPACE_IDS.projects], tagAllowlist: ["locked_prj"], denyHardDelete: false },
      { workspaceId: wsId, tokenId: "tok_wi_tag_ok" },
    );
    const prjDelByTagAdmin = await handleWorkItemSyncOp(deps, matchingTagAdmin, {
      op: "object.lifecycle",
      entityType: "project",
      entityId: prjId,
      transition: "delete",
    });
    expect(prjDelByTagAdmin.mutated).toBe(true);

    await expectReject(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: createClientDeterministicId(ID_PREFIXES.workflowState),
        payload: { scopeType: "space", scopeId: createClientDeterministicId(ID_PREFIXES.space), name: "Bad", category: "unstarted" },
      }), { code: "NOT_FOUND" });
    await expectReject(
      handleWorkItemSyncOp(deps, projectsOnlyWriter, {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: createClientDeterministicId(ID_PREFIXES.workflowState),
        payload: { scopeType: "space", scopeId: hiddenSpace.id, name: "HiddenSpaceWF", category: "unstarted" },
      }), { code: "NOT_FOUND" });
    await expectRejectThrow(
      handleWorkItemSyncOp(deps, owner, {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: createClientDeterministicId(ID_PREFIXES.workflowState),
        payload: { scopeType: "project", scopeId: null, name: "BadPrj", category: "unstarted" },
      }),
    );
    const spaceWfId = createClientDeterministicId(ID_PREFIXES.workflowState);
    await handleWorkItemSyncOp(deps, owner, {
      op: "object.upsert",
      entityType: "workflow_state",
      entityId: spaceWfId,
      payload: { scopeType: "space", scopeId: DEFAULT_SPACE_IDS.projects, name: "SpaceWF", category: "unstarted" },
    });
    const wsStates = await instance.kernel.work.listWorkflowStates(wsId);
    const wsFallback = wsStates.find((s) => s.scopeType === "workspace")!;
    await expectReject(
      handleWorkItemSyncOp(deps, projectsOnlyWriter, {
        op: "object.lifecycle",
        entityType: "workflow_state",
        entityId: spaceWfId,
        transition: "delete",
        transitionParams: { fallbackStateId: wsFallback.id },
      }), { code: "NOT_FOUND" });
    const wildcardWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: "*" },
      { workspaceId: wsId, tokenId: "tok_wi_wc" },
    );
    await expectReject(
      handleWorkItemSyncOp(deps, wildcardWriter, {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: createClientDeterministicId(ID_PREFIXES.workflowState),
        payload: { scopeType: "workspace", scopeId: null, name: "DeniedWS", category: "unstarted" },
      }), { code: "FORBIDDEN" });
    await handleWorkItemSyncOp(deps, wildcardWriter, {
      op: "object.lifecycle",
      entityType: "workflow_state",
      entityId: spaceWfId,
      transition: "delete",
      transitionParams: { fallbackStateId: wsFallback.id },
    });

    // --- workspace-entities: spaces, templates, saved views, workspace tags ---
    await expectReject(
      handleSpaceUpsert(deps, owner, {
        op: "object.upsert",
        entityType: "space",
        entityId: "bad_space_id" as never,
        payload: { name: "Invalid" },
      }), { code: "VALIDATION_ERROR" });
    await expectReject(
      handleSpaceUpsert(deps, owner, {
        op: "object.upsert",
        entityType: "space",
        entityId: createClientDeterministicId(ID_PREFIXES.space),
        payload: { name: "Orphan", parentId: createClientDeterministicId(ID_PREFIXES.space) },
      }), { code: "NOT_FOUND" });
    await expectReject(
      handleSpaceUpsert(deps, researchWriter, {
        op: "object.upsert",
        entityType: "space",
        entityId: createClientDeterministicId(ID_PREFIXES.space),
        payload: { name: "HiddenParent", parentId: hiddenSpace.id },
      }), { code: "NOT_FOUND" });
    const childSpaceId = createClientDeterministicId(ID_PREFIXES.space);
    await handleSpaceUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "space",
      entityId: childSpaceId,
      payload: { name: "Child Space", parentId: DEFAULT_SPACE_IDS.research },
    });
    const unarchiveLive = await handleSpaceArchive(deps, owner, {
      op: "object.lifecycle",
      entityType: "space",
      entityId: childSpaceId,
      transition: "archive",
      transitionParams: { archived: false },
    });
    expect(unarchiveLive.mutated).toBe(false);
    expect(unarchiveLive.warnings).toBeUndefined();
    expect(
      (
        await handleSpaceArchive(deps, owner, {
          op: "object.lifecycle",
          entityType: "space",
          entityId: childSpaceId,
          transition: "archive",
        })
      ).mutated,
    ).toBe(true);
    const unarchiveDone = await handleSpaceArchive(deps, owner, {
      op: "object.lifecycle",
      entityType: "space",
      entityId: childSpaceId,
      transition: "archive",
      transitionParams: { archived: false },
    });
    expect(unarchiveDone.mutated).toBe(false);
    expect(unarchiveDone.warnings?.length).toBe(1);
    expect(
      (
        await handleSpaceDelete(deps, owner, {
          op: "object.lifecycle",
          entityType: "space",
          entityId: childSpaceId,
          transition: "delete",
        })
      ).mutated,
    ).toBe(true);

    // Template validation + isDefaultDaily
    await expectReject(
      handleDocumentTemplateUpsert(deps, owner, {
        op: "object.upsert",
        entityType: "document_template",
        entityId: createClientDeterministicId(ID_PREFIXES.template),
        payload: { name: "NoKind" },
      }), { code: "VALIDATION_ERROR" });
    const tplId = createClientDeterministicId(ID_PREFIXES.template);
    await handleDocumentTemplateUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "document_template",
      entityId: tplId,
      payload: { name: "Daily Tpl", kind: "outline", isDefaultDaily: true },
    });
    expect((await instance.kernel.workspaceAuth.getDocumentTemplateById(wsId, tplId))?.isDefaultDaily).toBe(true);

    // SavedView create/update with sortRules (default dir desc), null visibleColumns, color, displayMode, columnWidths, sortOrder
    const viewId = createClientDeterministicId(ID_PREFIXES.savedView);
    await handleSavedViewUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "saved_view",
      entityId: viewId,
      payload: {
        name: "Full View",
        color: "#112233",
        displayMode: "table",
        visibleColumns: null,
        columnWidths: { title: 240 },
        sortRules: [{ field: "updatedAt" }],
        sortOrder: 5,
      },
    });
    const createdView = await instance.kernel.object.getSavedViewById(wsId, viewId);
    expect(createdView?.sortRules).toEqual([{ field: "updatedAt", dir: "desc" }]);
    expect(createdView?.visibleColumns).toBeNull();
    await handleSavedViewUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "saved_view",
      entityId: viewId,
      payload: {
        name: "Updated View",
        color: "#445566",
        displayMode: "board",
        columnWidths: { title: 300 },
        sortRules: null,
        sortOrder: 9,
      },
    });
    const updatedView = await instance.kernel.object.getSavedViewById(wsId, viewId);
    expect(updatedView?.name).toBe("Updated View");
    expect(updatedView?.color).toBe("#445566");
    expect(updatedView?.displayMode).toBe("board");
    expect(updatedView?.sortOrder).toBe(9);
    expect(updatedView?.sortRules).toBeNull();

    // WorkspaceTag: read denied, empty targetTag rejected, displayName/icon preserved, outOfScopeTarget rejected
    await expectReject(
      handleWorkspaceTagUpsert(deps, reader, {
        op: "object.upsert",
        entityType: "workspace_tag",
        entityId: "ws_tag_a",
        payload: { displayName: "Nope" },
      }), { code: "FORBIDDEN" });
    await expectReject(
      handleWorkspaceTagUpsert(deps, owner, {
        op: "object.upsert",
        entityType: "workspace_tag",
        entityId: "ws_tag_a",
        payload: { renameTo: "   " },
      }), { code: "VALIDATION_ERROR" });
    await handleWorkspaceTagUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "workspace_tag",
      entityId: "ws_tag_meta",
      payload: { displayName: "Tag Display", icon: "star" },
    });
    await handleWorkspaceTagUpsert(deps, owner, {
      op: "object.upsert",
      entityType: "workspace_tag",
      entityId: "ws_tag_meta",
      payload: { description: "desc only" },
    });
    const tagMetaAfter = await instance.kernel.object.getTagMeta(wsId, "ws_tag_meta");
    expect(tagMetaAfter?.displayName).toBe("Tag Display");
    expect(tagMetaAfter?.icon).toBe("star");
    await instance.kernel.object.attachTag(
      wsId,
      hiddenSpace.id,
      { entityType: "document", entityId: hiddenDoc.id },
      "dst_hidden",
    );
    await expectReject(
      handleWorkspaceTagUpsert(
        deps,
        makeScopedPrincipal(
          { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["src_ok", "dst_hidden"] },
          { workspaceId: wsId, tokenId: "tok_tag_dst_oos" },
        ),
        {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "src_ok",
          payload: { mergeInto: "dst_hidden" },
        },
      ), { code: "FORBIDDEN" });
  });

  test("sync-push-document & sync-push-document-helpers cover daily redirect properties/title/blank append/tags, patch meta, actor meta, inline blob binding, and trash/hardDelete versions", async () => {
    const { instance } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const tokenWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.daily] },
      { workspaceId: wsId, tokenId: "tok_doc_meta" },
    );
    const deps = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
    };
    const aliasKey = { principalKey: `user:${owner.actorId}`, deviceClientId: "cli_doc_dir", scopeHash: "h" };
    const noBody = { kind: "none" as const };

    // resolveSyncActorMeta differentiates token (agent) and user (human).
    expect(resolveSyncActorMeta(tokenWriter)).toEqual({
      actorType: "agent",
      actorId: tokenWriter.kind === "token" ? tokenWriter.tokenId : "",
    });
    expect(resolveSyncActorMeta(owner)).toEqual({
      actorType: "human",
      actorId: owner.kind === "user" ? owner.userId : "",
    });

    // Daily redirect: properties ignore null/undefined & existing keys; no-op returns mutated=false; equal dailyDate title ignored; blank canonical gets no leading newlines.
    await instance.kernel.object.upsertPropertySchema(wsId, {
      entityType: "document",
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.daily,
      spaceId: DEFAULT_SPACE_IDS.daily,
      fields: [
        { key: "keepKey", label: "Keep", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false },
        { key: "newKey", label: "New", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false },
        { key: "nullKey", label: "Null", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false },
      ],
    });
    const dailyBlank = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      dailyDate: "2026-11-10",
      title: "2026-11-10",
      contentMarkdown: "   ",
      tags: ["keep"],
      properties: { keepKey: "orig" },
    });
    const noOpRedirect = await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate: "2026-11-10",
          title: "2026-11-10",
          contentMarkdown: "",
          tags: [],
          pinned: false,
          properties: { keepKey: "override_ignored", nullKey: null, undefKey: undefined },
        },
      },
      noBody,
    );
    expect(noOpRedirect.status).toBe("redirected");
    expect(noOpRedirect.mutated).toBe(false);
    expect((await instance.kernel.proseTree.getDocumentById(wsId, dailyBlank.id))?.properties).toEqual({ keepKey: "orig" });

    // Title-only redirect adopts non-date title.
    const titleRedirect = await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate: "2026-11-10",
          title: "Adopted Daily Title",
          contentMarkdown: "",
          tags: [],
          pinned: false,
        },
      },
      noBody,
    );
    expect(titleRedirect.mutated).toBe(true);
    expect((await instance.kernel.proseTree.getDocumentById(wsId, dailyBlank.id))?.title).toBe("Adopted Daily Title");

    // Properties-only redirect adds newKey while preserving keepKey and tags.
    const propRedirect = await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate: "2026-11-10",
          title: "2026-11-10",
          contentMarkdown: "",
          tags: [],
          pinned: false,
          properties: { keepKey: "ignored", nullKey: null, newKey: "added" },
        },
      },
      noBody,
    );
    expect(propRedirect.mutated).toBe(true);
    const afterPropDoc = await instance.kernel.proseTree.getDocumentById(wsId, dailyBlank.id);
    expect(afterPropDoc?.properties).toEqual({ keepKey: "orig", newKey: "added" });
    expect(afterPropDoc?.tags).toEqual(["keep"]);

    // Content redirect into whitespace-only canonical produces no leading "\n\n", preserves existing tags when omitted, and reuses matching preparedParsedMarkdown.
    const contentRedirect = await handleDocumentSyncOp(
      {
        ...deps,
        preparedParsedMarkdown: {
          markdown: "fresh daily line",
          parsed: parseDocumentOnceCached("fresh daily line"),
        },
      },
      owner,
      aliasKey,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate: "2026-11-10",
          title: "2026-11-10",
          contentMarkdown: "fresh daily line",
          tags: [],
          pinned: false,
        },
      },
      noBody,
    );
    expect(contentRedirect.mutated).toBe(true);
    const afterContentDoc = await instance.kernel.proseTree.getDocumentById(wsId, dailyBlank.id);
    expect(afterContentDoc?.contentMarkdown).toBe("fresh daily line");
    expect(afterContentDoc?.tags).toEqual(["keep"]);

    // When payload.tags adds a new tag on daily redirect, nextTags is persisted.
    await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate: "2026-11-10",
          title: "2026-11-10",
          contentMarkdown: "",
          tags: ["redirected_new"],
          pinned: false,
        },
      },
      noBody,
    );
    expect((await instance.kernel.proseTree.getDocumentById(wsId, dailyBlank.id))?.tags).toContain("redirected_new");

    // When nextArticleContent === incomingContent (empty canonical), preparedParsedMarkdown.parsed is reused directly.
    const emptyDailyForParsed = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      dailyDate: "2026-11-12",
      title: "2026-11-12",
      contentMarkdown: "",
      tags: Array.from({ length: 199 }, (_, i) => `pp${i}`),
    });
    expect(emptyDailyForParsed.id).toBeTruthy();
    const baseParsed = parseDocumentOnceCached("reused body");
    await expectReject(
      handleDocumentSyncOp(
        {
          ...deps,
          preparedParsedMarkdown: {
            markdown: "reused body",
            parsed: { ...baseParsed, inlineTags: ["extra_parsed_1", "extra_parsed_2"] },
          },
        },
        owner,
        aliasKey,
        {
          op: "object.upsert",
          entityType: "document",
          entityId: createClientDeterministicId(ID_PREFIXES.document),
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            dailyDate: "2026-11-12",
            title: "2026-11-12",
            contentMarkdown: "reused body",
            tags: [],
            pinned: false,
          },
        },
        noBody,
      ), { code: "VALIDATION_ERROR" });

    // Superseded daily redirect with attachment ref binds against canonical contentMarkdown instead of incoming content.
    const attDaily = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "daily.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex(TINY_PNG_BYTES),
      storageKey: `${wsId}/daily.png`,
    });
    const attSupIgnored = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "sup-ignored.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex("sup-ignored-png"),
      storageKey: `${wsId}/sup-ignored.png`,
    });
    const supEntityId = createClientDeterministicId(ID_PREFIXES.document);
    await handleDocumentSyncOp(
      {
        ...deps,
        isDailyRedirectSuperseded: () => true,
        preparedInlineRefs: new Map([
          [`document:${supEntityId}`, { authorizedBlobIds: [attDaily.id, attSupIgnored.id], hasBlobMarker: true }],
        ]),
      },
      owner,
      aliasKey,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: supEntityId,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate: "2026-11-10",
          title: "2026-11-10",
          contentMarkdown: `superseded ![](/api/v1/attachments/${attSupIgnored.id})`,
          tags: [],
          pinned: false,
          referencedAttachmentIds: [attDaily.id],
        },
      },
      noBody,
    );
    const boundOnDaily = await instance.kernel.blob.listObjectBlobs(wsId, "document", dailyBlank.id);
    expect(boundOnDaily.some((b) => b.blobId === attSupIgnored.id && b.deletedAt === null)).toBe(false);

    // Outline daily redirect with no content change but live node inline tags triggers merged outline limit check (L314).
    const dailyOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "outline",
      dailyDate: "2026-11-11",
      title: "2026-11-11",
      contentMarkdown: "",
      tags: Array.from({ length: 198 }, (_, i) => `dt${i}`),
    });
    const liveDailyNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const liveNowIso = new Date().toISOString();
    await instance.kernel.proseTree.upsertOutlineNodeFromSnapshot(
      dailyOutline.id,
      {
        id: liveDailyNodeId,
        documentId: dailyOutline.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "live #live_dt_1 #live_dt_2",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
        embeddedEntity: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        contentText: "",
        noteText: "",
        sourceBindingId: null,
        mirrorCount: null,
        authorType: "human",
        authorId: owner.actorId,
        createdAt: liveNowIso,
        updatedAt: liveNowIso,
        deletedAt: null,
      },
      {
        contentText: "live #live_dt_1 #live_dt_2",
        noteMarkdown: "",
        noteText: "",
        updatedAt: liveNowIso,
      },
    );
    await expectReject(
      handleDocumentSyncOp(
        deps,
        owner,
        aliasKey,
        {
          op: "object.upsert",
          entityType: "document",
          entityId: createClientDeterministicId(ID_PREFIXES.document),
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            dailyDate: "2026-11-11",
            title: "2026-11-11",
            contentMarkdown: "",
            tags: ["one_extra_tag"],
            pinned: false,
          },
        },
        noBody,
      ), { code: "VALIDATION_ERROR" });

    // Outline patch counts live nodes (rejects overflow) while ignoring soft-deleted nodes (L681).
    const outlinePatchLimitDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "outline",
      title: "Outline Soft Delete Limit",
      contentMarkdown: "",
      tags: Array.from({ length: 199 }, (_, i) => `ol${i}`),
    });
    const deadNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const nowIso = new Date().toISOString();
    await instance.kernel.proseTree.upsertOutlineNodeFromSnapshot(
      outlinePatchLimitDoc.id,
      {
        id: deadNodeId,
        documentId: outlinePatchLimitDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "dead #dead_tag_1 #dead_tag_2",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
        embeddedEntity: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        contentText: "",
        noteText: "",
        sourceBindingId: null,
        mirrorCount: null,
        authorType: "human",
        authorId: owner.actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: nowIso,
      },
      {
        contentText: "dead #dead_tag_1 #dead_tag_2",
        noteMarkdown: "",
        noteText: "",
        updatedAt: nowIso,
      },
    );
    instance.sqlite.query("UPDATE outline_nodes SET deleted_at = ? WHERE id = ?").run(nowIso, deadNodeId);
    const outlinePatchOk = await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.patch",
        entityType: "document",
        entityId: outlinePatchLimitDoc.id,
        patch: { addTags: ["one_more_ok"] },
      },
      noBody,
    );
    expect(outlinePatchOk.status).toBe("applied");

    // Adding a live node pushes outlinePatchLimitDoc past 200 tags when patching.
    await instance.kernel.proseTree.upsertOutlineNodeFromSnapshot(
      outlinePatchLimitDoc.id,
      {
        id: createClientDeterministicId(ID_PREFIXES.outlineNode),
        documentId: outlinePatchLimitDoc.id,
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "alive #alive_overflow",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
        embeddedEntity: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        contentText: "",
        noteText: "",
        sourceBindingId: null,
        mirrorCount: null,
        authorType: "human",
        authorId: owner.actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      },
      {
        contentText: "alive #alive_overflow",
        noteMarkdown: "",
        noteText: "",
        updatedAt: nowIso,
      },
    );
    await expectReject(
      handleDocumentSyncOp(
        deps,
        owner,
        aliasKey,
        {
          op: "object.patch",
          entityType: "document",
          entityId: outlinePatchLimitDoc.id,
          patch: { addTags: ["still_over"] },
        },
        noBody,
      ), { code: "VALIDATION_ERROR" });

    // Patch meta: version conflict reports serverLastEditedByType; title-only preserves icon/pinned/tags/triage; removeTags ignores blanks; move space validates spaceId & schema.
    const patchedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Patch Target",
      contentMarkdown: "body",
      icon: "🧪",
      pinned: true,
      tags: ["keep_tag", "drop_tag"],
    });
    await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.patch",
        entityType: "document",
        entityId: patchedDoc.id,
        patch: { title: "Title Only", removeTags: ["", "  ", "drop_tag"] },
      },
      noBody,
    );
    const afterMeta = await instance.kernel.proseTree.getDocumentById(wsId, patchedDoc.id);
    expect(afterMeta?.icon).toBe("🧪");
    expect(afterMeta?.pinned).toBe(true);
    expect(afterMeta?.tags).toEqual(["keep_tag"]);

    const conflictHuman = await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.patch",
        entityType: "document",
        entityId: patchedDoc.id,
        expectedVersion: 1,
        patch: { title: "Stale Human" },
      },
      noBody,
    );
    expect(conflictHuman.status).toBe("conflict");
    expect(conflictHuman.conflict?.serverLastEditedByType).toBe("human");

    const movedDocRes = await handleDocumentSyncOp(
      deps,
      owner,
      aliasKey,
      {
        op: "object.patch",
        entityType: "document",
        entityId: patchedDoc.id,
        expectedVersion: afterMeta!.version,
        patch: { spaceId: DEFAULT_SPACE_IDS.daily },
      },
      noBody,
    );
    expect(movedDocRes.status).toBe("applied");

    const hiddenSpace = await instance.kernel.workspaceAuth.createSpace(wsId, { name: "Hidden Patch" });
    await expectReject(
      handleDocumentSyncOp(
        deps,
        tokenWriter,
        aliasKey,
        {
          op: "object.patch",
          entityType: "document",
          entityId: patchedDoc.id,
          patch: { spaceId: hiddenSpace.id },
        },
        noBody,
      ), { code: "NOT_FOUND" });
    await expectReject(
      handleDocumentSyncOp(
        deps,
        owner,
        aliasKey,
        {
          op: "object.patch",
          entityType: "document",
          entityId: patchedDoc.id,
          patch: { spaceId: createClientDeterministicId(ID_PREFIXES.space) },
        },
        noBody,
      ), { code: "NOT_FOUND" });

    // bindReferencedAttachments: fast path without att_, missing preparedInlineRefs error, no-auth bypass when authorizedBlobIds empty & attachmentIds undefined, conflict detection for active other entity.
    const docOther = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Other Att Doc",
      contentMarkdown: "plain",
    });
    const attBound = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "b.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex("att-bound-bytes"),
      storageKey: `${wsId}/b.png`,
    });
    await bindReferencedAttachments(deps, owner, docOther, undefined, "no attachments here");
    await expectReject(
      bindReferencedAttachments(deps, owner, docOther, undefined, `![](/api/v1/attachments/${attBound.id})`), { code: "INTERNAL_ERROR" });

    const docOnlyWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["document"] },
      { workspaceId: wsId, tokenId: "tok_no_att_scope" },
    );
    await bindReferencedAttachments(
      {
        ...deps,
        preparedInlineRefs: new Map([
          [`document:${docOther.id}`, { authorizedBlobIds: [], hasBlobMarker: true }],
        ]),
      },
      docOnlyWriter,
      docOther,
      undefined,
      `![](/api/v1/attachments/${attBound.id})`,
    );
    await expectReject(
      bindReferencedAttachments(
        {
          ...deps,
          preparedInlineRefs: new Map([
            [`document:${docOther.id}`, { authorizedBlobIds: [], hasBlobMarker: true }],
          ]),
        },
        docOnlyWriter,
        docOther,
        [attBound.id],
        "no inline marker",
      ), { code: "FORBIDDEN" });

    // Binding conflict against another live document rejects CONFLICT; self-binding succeeds.
    const docHolder = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Holder Doc",
      contentMarkdown: "holder",
    });
    await instance.kernel.blob.bindObjectBlob(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.entityAttachment),
      spaceId: docHolder.spaceId,
      objectType: "document",
      objectId: docHolder.id,
      blobId: attBound.id,
      role: "inline",
      source: "inline_ref",
      sourceRefId: "",
    });
    await bindReferencedAttachments(
      {
        ...deps,
        preparedInlineRefs: new Map([
          [`document:${docHolder.id}`, { authorizedBlobIds: [attBound.id], hasBlobMarker: true }],
        ]),
      },
      owner,
      docHolder,
      [attBound.id],
      `![](/api/v1/attachments/${attBound.id})`,
    );
    await expectReject(
      bindReferencedAttachments(
        {
          ...deps,
          preparedInlineRefs: new Map([
            [`document:${docOther.id}`, { authorizedBlobIds: [attBound.id], hasBlobMarker: true }],
          ]),
        },
        owner,
        docOther,
        [attBound.id],
        `![](/api/v1/attachments/${attBound.id})`,
      ), { code: "CONFLICT" });

    // Trash & hardDelete enforce expectedVersion strictly.
    await expectReject(
      handleDocumentTrash(deps, owner, {
        op: "object.lifecycle",
        entityType: "document",
        entityId: docOther.id,
        transition: "trash",
        expectedVersion: 99,
      }), { code: "VERSION_CONFLICT" });
    const trashedRes = await handleDocumentTrash(deps, owner, {
      op: "object.lifecycle",
      entityType: "document",
      entityId: docOther.id,
      transition: "trash",
      expectedVersion: docOther.version,
    });
    expect(trashedRes.mutated).toBe(true);
    const trashedDoc = (await instance.kernel.proseTree.getDocumentById(wsId, docOther.id))!;
    await expectReject(
      handleDocumentHardDelete(
        deps,
        owner,
        {
          op: "object.lifecycle",
          entityType: "document",
          entityId: docOther.id,
          transition: "hard_delete",
          expectedVersion: 99,
          transitionParams: { expectedTrashGeneration: trashedDoc.trashGeneration! },
        },
        createExecutionContext({ transport: "rest", postCommit: createPostCommitQueue() }),
      ), { code: "VERSION_CONFLICT" });
  });

  test("sync-push-outline & sync-push-commands cover append-only scopes, inline tag checks, baseline conflicts, limits, no-op warnings, soft-deleted nodes, daily orderKey/embed, and inline body overflow", async () => {
    const { instance } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const indexedDocs: string[] = [];
    const service = new SyncPushService({
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
      blobReader: noopBlobReader,
      onDocumentChanged: (_ws, docId) => {
        indexedDocs.push(docId);
      },
    });
    const appendOnly = makeScopedPrincipal(
      { permission: "append", spaceIds: [DEFAULT_SPACE_IDS.research] },
      { workspaceId: wsId, tokenId: "tok_outline_append" },
    );
    const tagLimited = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["ok"] },
      { workspaceId: wsId, tokenId: "tok_outline_tag" },
    );
    const hiddenSpace = await instance.kernel.workspaceAuth.createSpace(wsId, { name: "Hidden Cmds" });
    const researchWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
      { workspaceId: wsId, tokenId: "tok_cmd_res" },
    );

    const outlineDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Guard Direct",
      contentMarkdown: "",
      tags: ["ok"],
    });
    const embeddedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Daily Embed",
      contentMarkdown: "ok",
    });

    // 1. Append-only scope allows pure create outline.batch, denies mixed update/move/delete.
    const createdNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const createOk = await service.push(appendOnly, {
      clientId: "cli_out_app",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_out_${mutationCounter++}`,
          clientId: "cli_out_app",
          clientSeq: mutationCounter,
          partitionKey: `doc:${outlineDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: outlineDoc.id,
            operations: [{ op: "create", id: createdNodeId, parentNodeId: null, contentMarkdown: "append ok" }],
          },
        },
      ],
    });
    expect(createOk.results[0]?.status).toBe("applied");
    expect(createOk.results[0]?.warnings).toBeUndefined();

    const updateDenied = await service.push(appendOnly, {
      clientId: "cli_out_app",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_out_${mutationCounter++}`,
          clientId: "cli_out_app",
          clientSeq: mutationCounter,
          partitionKey: `doc:${outlineDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: outlineDoc.id,
            operations: [{ op: "update", nodeId: createdNodeId, contentMarkdown: "denied" }],
          },
        },
      ],
    });
    expect(updateDenied.results[0]?.status).toBe("rejected");
    expect(updateDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    // 2. Inline #tag check rejects blocked tag on create and update (not move/delete).
    const tagCreateDenied = await service.push(tagLimited, {
      clientId: "cli_out_tag",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_out_${mutationCounter++}`,
          clientId: "cli_out_tag",
          clientSeq: mutationCounter,
          partitionKey: `doc:${outlineDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: outlineDoc.id,
            operations: [{ op: "create", id: createClientDeterministicId(ID_PREFIXES.outlineNode), parentNodeId: null, contentMarkdown: "#blocked" }],
          },
        },
      ],
    });
    expect(tagCreateDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    const tagUpdateDenied = await service.push(tagLimited, {
      clientId: "cli_out_tag",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_out_${mutationCounter++}`,
          clientId: "cli_out_tag",
          clientSeq: mutationCounter,
          partitionKey: `doc:${outlineDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: outlineDoc.id,
            operations: [{ op: "update", nodeId: createdNodeId, noteMarkdown: "#blocked" }],
          },
        },
      ],
    });
    expect(tagUpdateDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    // 3. No-op outline.batch (moving missing node) emits warning, does not bump version or record revision.
    const verBeforeNoOp = (await instance.kernel.proseTree.getDocumentById(wsId, outlineDoc.id))!.version;
    const noOpBatch = await pushOp(service, "cli_out_noop", `doc:${outlineDoc.id}`, {
      op: "outline.batch",
      entityId: outlineDoc.id,
      operations: [{ op: "move", nodeId: createClientDeterministicId(ID_PREFIXES.outlineNode), parentNodeId: null }],
    });
    expect(noOpBatch.status).toBe("applied");
    expect((noOpBatch.warnings?.length ?? 0) > 0).toBe(true);
    expect((await instance.kernel.proseTree.getDocumentById(wsId, outlineDoc.id))!.version).toBe(verBeforeNoOp);

    // 4. OutlineBaselineConflictError returns conflict status (not rejected).
    await pushOp(service, "cli_out_base", `doc:${outlineDoc.id}`, {
      op: "outline.batch",
      entityId: outlineDoc.id,
      operations: [{ op: "update", nodeId: createdNodeId, contentMarkdown: "v2 updated" }],
    });
    const conflictBatch = await pushOp(service, "cli_out_base", `doc:${outlineDoc.id}`, {
      op: "outline.batch",
      entityId: outlineDoc.id,
      operations: [
        {
          op: "update",
          nodeId: createdNodeId,
          contentMarkdown: "stale baseline",
          baseFields: { contentMarkdown: "append ok" },
        },
      ],
    });
    expect(conflictBatch.status).toBe("conflict");

    // 5. Over-limit node create & update trigger VALIDATION_ERROR; direct handleOutlineSyncOp omits warnings when empty and reports mutated=false on no-op.
    const tooLongCreate = await pushOp(service, "cli_out_lim", `doc:${outlineDoc.id}`, {
      op: "outline.batch",
      entityId: outlineDoc.id,
      operations: [
        {
          op: "create",
          id: createClientDeterministicId(ID_PREFIXES.outlineNode),
          parentNodeId: null,
          contentMarkdown: "c".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH + 1),
        },
      ],
    });
    expect(tooLongCreate.status).toBe("rejected");
    expect(tooLongCreate.errorCode).toBe("VALIDATION_ERROR");

    const tooLongUpdate = await pushOp(service, "cli_out_lim", `doc:${outlineDoc.id}`, {
      op: "outline.batch",
      entityId: outlineDoc.id,
      operations: [{ op: "update", nodeId: createdNodeId, contentMarkdown: "x".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH + 1) }],
    });
    expect(tooLongUpdate.status).toBe("rejected");
    expect(tooLongUpdate.errorCode).toBe("VALIDATION_ERROR");

    const directOutlineDeps = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
    };
    const directPostCommit = createPostCommitQueue();
    const directExecCtx = createExecutionContext({ transport: "rest", postCommit: directPostCommit });
    const directClean = await handleOutlineSyncOp(
      directOutlineDeps,
      owner,
      {
        op: "outline.batch",
        entityId: outlineDoc.id,
        operations: [
          { op: "create", id: createClientDeterministicId(ID_PREFIXES.outlineNode), parentNodeId: null, contentMarkdown: "clean direct" },
        ],
      },
      directExecCtx,
    );
    expect(directClean.warnings).toBeUndefined();
    expect(directClean.mutated).toBe(true);
    const directNoOp = await handleOutlineSyncOp(
      directOutlineDeps,
      owner,
      {
        op: "outline.batch",
        entityId: outlineDoc.id,
        operations: [{ op: "move", nodeId: createClientDeterministicId(ID_PREFIXES.outlineNode), parentNodeId: null }],
      },
      directExecCtx,
    );
    expect(directNoOp.mutated).toBe(false);
    expect((directNoOp.warnings?.length ?? 0) > 0).toBe(true);

    // 5b. No-op outline.batch skips post-batch liveNodesAfter check (L156); active outline update ignores soft-deleted node (L157).
    const preOverDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Pre-over Outline",
      contentMarkdown: "",
      tags: Array.from({ length: 199 }, (_, i) => `po${i}`),
    });
    const overNow = new Date().toISOString();
    const deadOutlineNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const liveOutlineNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await instance.kernel.proseTree.upsertOutlineNodeFromSnapshot(
      preOverDoc.id,
      {
        id: deadOutlineNodeId,
        documentId: preOverDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "dead #dead_po_1 #dead_po_2",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
        embeddedEntity: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        contentText: "",
        noteText: "",
        sourceBindingId: null,
        mirrorCount: null,
        authorType: "human",
        authorId: owner.actorId,
        createdAt: overNow,
        updatedAt: overNow,
        deletedAt: overNow,
      },
      { contentText: "dead #dead_po_1 #dead_po_2", noteMarkdown: "", noteText: "", updatedAt: overNow },
    );
    instance.sqlite.query("UPDATE outline_nodes SET deleted_at = ? WHERE id = ?").run(overNow, deadOutlineNodeId);
    await instance.kernel.proseTree.upsertOutlineNodeFromSnapshot(
      preOverDoc.id,
      {
        id: liveOutlineNodeId,
        documentId: preOverDoc.id,
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "live #live_po_1",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
        embeddedEntity: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        contentText: "",
        noteText: "",
        sourceBindingId: null,
        mirrorCount: null,
        authorType: "human",
        authorId: owner.actorId,
        createdAt: overNow,
        updatedAt: overNow,
        deletedAt: null,
      },
      { contentText: "live #live_po_1", noteMarkdown: "", noteText: "", updatedAt: overNow },
    );
    const noopOnDeadOver = await handleOutlineSyncOp(
      directOutlineDeps,
      owner,
      {
        op: "outline.batch",
        entityId: preOverDoc.id,
        operations: [{ op: "move", nodeId: createClientDeterministicId(ID_PREFIXES.outlineNode), parentNodeId: null }],
      },
      directExecCtx,
    );
    expect(noopOnDeadOver.mutated).toBe(false);
    const updateIgnoresDead = await handleOutlineSyncOp(
      directOutlineDeps,
      owner,
      {
        op: "outline.batch",
        entityId: preOverDoc.id,
        operations: [{ op: "update", nodeId: liveOutlineNodeId, contentMarkdown: "live #live_po_1 updated" }],
      },
      directExecCtx,
    );
    expect(updateIgnoresDead.mutated).toBe(true);

    // 6. daily.append preserves explicit orderKey & embeddedEntity and ignores soft-deleted sibling nodes (L242).
    const dailyOutlineWithDead = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "outline",
      dailyDate: "2026-12-19",
      title: "2026-12-19",
      contentMarkdown: "",
      tags: Array.from({ length: 199 }, (_, i) => `do${i}`),
    });
    const deadDailyNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await instance.kernel.proseTree.upsertOutlineNodeFromSnapshot(
      dailyOutlineWithDead.id,
      {
        id: deadDailyNodeId,
        documentId: dailyOutlineWithDead.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "dead #dd1 #dd2",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
        embeddedEntity: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        contentText: "",
        noteText: "",
        sourceBindingId: null,
        mirrorCount: null,
        authorType: "human",
        authorId: owner.actorId,
        createdAt: overNow,
        updatedAt: overNow,
        deletedAt: overNow,
      },
      { contentText: "dead #dd1 #dd2", noteMarkdown: "", noteText: "", updatedAt: overNow },
    );
    instance.sqlite.query("UPDATE outline_nodes SET deleted_at = ? WHERE id = ?").run(overNow, deadDailyNodeId);
    const dailyNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dailyRes = await pushOp(service, "cli_daily_fields", "daily:2026-12-19", {
      op: "daily.append",
      entityId: createClientDeterministicId(ID_PREFIXES.document),
      nodeId: dailyNodeId,
      date: "2026-12-19",
      input: {
        contentMarkdown: "daily #one_ok",
        orderKey: "a5",
        embeddedEntity: { entityType: "document", entityId: embeddedDoc.id },
      },
    });
    expect(dailyRes.status).toBe("applied");
    const dailyNode = await instance.kernel.proseTree.getOutlineNodeById(asDocumentId(dailyRes.canonicalEntityId!), dailyNodeId);
    expect(dailyNode?.orderKey).toBe("a5");
    expect(dailyNode?.embeddedEntity).toEqual({ entityType: "document", entityId: embeddedDoc.id });
    expect(indexedDocs).toContain(dailyRes.canonicalEntityId!);

    // 7. sync-push-commands: inline overflow on denied space rejects NOT_FOUND (never body_too_large VALIDATION_ERROR);
    //    document_asset upsert triggers onDocumentChanged via canonicalDocumentId.
    const hugeBody = "h".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH + 10);
    const deniedOverflow = await service.push(researchWriter, {
      clientId: "cli_cmd_ovf",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_cmd_${mutationCounter++}`,
          clientId: "cli_cmd_ovf",
          clientSeq: mutationCounter,
          partitionKey: "doc:denied",
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: createClientDeterministicId(ID_PREFIXES.document),
            payload: {
              spaceId: hiddenSpace.id,
              kind: "article",
              title: "Hidden Overflow",
              contentMarkdown: hugeBody,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(deniedOverflow.results[0]?.status).toBe("rejected");
    expect(["NOT_FOUND", "FORBIDDEN"]).toContain(deniedOverflow.results[0]?.errorCode ?? "");

    const groupOvfDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Group Ovf",
      contentMarkdown: "base",
    });
    const grpOvfRes = await service.push(owner, {
      clientId: "cli_cmd_grp_ovf",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_cmd_${mutationCounter++}`,
          clientId: "cli_cmd_grp_ovf",
          clientSeq: mutationCounter,
          partitionKey: `doc:${groupOvfDoc.id}`,
          groupId: "grp_ovf",
          createdAt: new Date().toISOString(),
          op: {
            op: "prose.patch",
            documentId: groupOvfDoc.id,
            baseVersion: groupOvfDoc.version,
            baseContentSha256: sha256Hex(groupOvfDoc.contentMarkdown),
            contentMarkdown: hugeBody,
            contentSha256: sha256Hex(hugeBody),
            referencedAttachmentIds: [],
          },
        },
      ],
    });
    expect(grpOvfRes.results[0]?.status).toBe("rejected");
    expect(grpOvfRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    const pdfAtt = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "cmd.pdf",
      mimeType: "application/pdf",
      byteSize: 64,
      sha256: sha256Hex("cmd-pdf"),
      storageKey: `${wsId}/cmd.pdf`,
    });
    const pdfAsset = await instance.kernel.blob.createDocumentAsset(wsId, {
      attachmentId: pdfAtt.id,
      companionDocumentId: embeddedDoc.id,
      assetKind: "pdf",
      pageCount: 1,
    });
    indexedDocs.length = 0;
    const pdfUpsertRes = await pushOp(service, "cli_cmd_pdf", `doc:${embeddedDoc.id}`, {
      op: "object.upsert",
      entityType: "document_asset",
      entityId: pdfAsset.id,
      payload: {
        documentId: embeddedDoc.id,
        annotationId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
        quote: "indexed via canonicalDocumentId",
      },
    });
    expect(pdfUpsertRes.status).toBe("applied");
    expect(indexedDocs).toContain(embeddedDoc.id);

    // 8. createSyncMutationCommand.prepare directly verifies denied inline overflow (L278) & groupContext uncertain marker on prose.patch overflow (L290).
    const cmd = createSyncMutationCommand({
      deps: directOutlineDeps,
      loadReplayResult: () => Promise.resolve(null),
      rewriteWithCurrentAliases: (_ws, _ak, op) => Promise.resolve(op),
      materializeHandledResult: () => Promise.reject(new Error("unused")),
      persistAppliedOutcome: () => Promise.resolve(),
    });
    const deniedPrep = await cmd.prepare!({
      kernel: instance.kernel,
      principal: researchWriter,
      input: {
        envelope: {
          mutationId: `mut_prep_denied_${mutationCounter++}`,
          clientId: "cli_prep_ovf",
          clientSeq: mutationCounter,
          partitionKey: "doc:denied",
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: createClientDeterministicId(ID_PREFIXES.document),
            payload: {
              spaceId: hiddenSpace.id,
              kind: "article",
              title: "Hidden",
              contentMarkdown: hugeBody,
              tags: [],
              pinned: false,
            },
          },
        },
        idempotencyClientKey: "prep_k",
        aliasKey: { principalKey: `tok:${researchWriter.actorId}`, deviceClientId: "cli_prep_ovf", scopeHash: "h" },
        replay: null,
      },
      execCtx: directExecCtx,
      postCommit: directPostCommit,
    });
    expect(deniedPrep.stagedBody.kind).toBe("denied");

    const grpCtx = createSyncGroupPrepareContext();
    const patchOvfPrep = await cmd.prepare!({
      kernel: instance.kernel,
      principal: owner,
      input: {
        envelope: {
          mutationId: `mut_prep_grp_${mutationCounter++}`,
          clientId: "cli_prep_ovf",
          clientSeq: mutationCounter,
          partitionKey: `doc:${groupOvfDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "prose.patch",
            documentId: groupOvfDoc.id,
            baseVersion: groupOvfDoc.version,
            baseContentSha256: sha256Hex(groupOvfDoc.contentMarkdown),
            contentMarkdown: hugeBody,
            contentSha256: sha256Hex(hugeBody),
            referencedAttachmentIds: [],
          },
        },
        idempotencyClientKey: "prep_k",
        aliasKey: { principalKey: `user:${owner.actorId}`, deviceClientId: "cli_prep_ovf", scopeHash: "h" },
        replay: null,
        groupContext: grpCtx,
      },
      execCtx: directExecCtx,
      postCommit: directPostCommit,
    });
    expect(patchOvfPrep.stagedBody.kind).toBe("body_too_large");
    expect(grpCtx.pendingDocumentTargets.get(groupOvfDoc.id)?.kind).toBe("uncertain");

    // 9. createSyncMutationCommand.commit remaps preparedInlineRefs for daily.append (L198), entity_comment.create (L212/L213),
    //    and refuses to overwrite an already-present nextKey (L238).
    const attRemapA = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "remap-a.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex("remap-a"),
      storageKey: `${wsId}/remap-a.png`,
    });
    const attRemapB = await instance.kernel.blob.createAttachment(wsId, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      filename: "remap-b.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex("remap-b"),
      storageKey: `${wsId}/remap-b.png`,
    });
    const nodeClientId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const nodeCanonId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dailyClientOp: SyncMutationOp = {
      op: "daily.append",
      entityId: createClientDeterministicId(ID_PREFIXES.document),
      nodeId: nodeClientId,
      date: "2026-10-15",
      input: { contentMarkdown: `daily ![](/api/v1/attachments/${attRemapA.id})` },
    };
    const dailyCanonOp: SyncMutationOp = { ...dailyClientOp, nodeId: nodeCanonId };
    const dailyCmd = createSyncMutationCommand({
      deps: directOutlineDeps,
      loadReplayResult: () => Promise.resolve(null),
      rewriteWithCurrentAliases: () => Promise.resolve(dailyCanonOp),
      materializeHandledResult: (_ws, env, _op, handled) =>
        Promise.resolve({
          mutationId: env.mutationId,
          status: "applied",
          entityType: "document",
          entityId: handled.canonicalEntityId ?? nodeCanonId,
          syncSeq: 1,
        }),
      persistAppliedOutcome: () => Promise.resolve(),
    });
    await dailyCmd.commit({
      kernel: instance.kernel,
      principal: owner,
      input: {
        envelope: {
          mutationId: `mut_remap_daily_${mutationCounter++}`,
          clientId: "cli_remap",
          clientSeq: mutationCounter,
          partitionKey: "daily:2026-10-15",
          createdAt: new Date().toISOString(),
          op: dailyClientOp,
        },
        idempotencyClientKey: "remap_k",
        aliasKey: { principalKey: `user:${owner.actorId}`, deviceClientId: "cli_remap", scopeHash: "h" },
      },
      prepared: {
        stagedBody: { kind: "none" },
        preparedOp: dailyClientOp,
        inlineRefs: new Map([
          [`outline_node:${nodeClientId}`, { authorizedBlobIds: [attRemapA.id], hasBlobMarker: true }],
        ]),
      },
      execCtx: directExecCtx,
      postCommit: directPostCommit,
    });
    const boundDailyCanon = await instance.kernel.blob.listObjectBlobs(wsId, "outline_node", nodeCanonId);
    expect(boundDailyCanon.some((b) => b.blobId === attRemapA.id && b.deletedAt === null)).toBe(true);

    // Existing nextKey entry must NOT be overwritten by prevKey entry (L238).
    const nodeClientId2 = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const nodeCanonId2 = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dailyClientOp2: SyncMutationOp = {
      op: "daily.append",
      entityId: createClientDeterministicId(ID_PREFIXES.document),
      nodeId: nodeClientId2,
      date: "2026-10-16",
      input: { contentMarkdown: `daily ![](/api/v1/attachments/${attRemapB.id})` },
    };
    const dailyCanonOp2: SyncMutationOp = { ...dailyClientOp2, nodeId: nodeCanonId2 };
    const dailyCmd2 = createSyncMutationCommand({
      deps: directOutlineDeps,
      loadReplayResult: () => Promise.resolve(null),
      rewriteWithCurrentAliases: () => Promise.resolve(dailyCanonOp2),
      materializeHandledResult: (_ws, env, _op, handled) =>
        Promise.resolve({
          mutationId: env.mutationId,
          status: "applied",
          entityType: "document",
          entityId: handled.canonicalEntityId ?? nodeCanonId2,
          syncSeq: 1,
        }),
      persistAppliedOutcome: () => Promise.resolve(),
    });
    await dailyCmd2.commit({
      kernel: instance.kernel,
      principal: owner,
      input: {
        envelope: {
          mutationId: `mut_remap_daily2_${mutationCounter++}`,
          clientId: "cli_remap",
          clientSeq: mutationCounter,
          partitionKey: "daily:2026-10-16",
          createdAt: new Date().toISOString(),
          op: dailyClientOp2,
        },
        idempotencyClientKey: "remap_k",
        aliasKey: { principalKey: `user:${owner.actorId}`, deviceClientId: "cli_remap", scopeHash: "h" },
      },
      prepared: {
        stagedBody: { kind: "none" },
        preparedOp: dailyClientOp2,
        inlineRefs: new Map([
          [`outline_node:${nodeClientId2}`, { authorizedBlobIds: [attRemapA.id], hasBlobMarker: true }],
          [`outline_node:${nodeCanonId2}`, { authorizedBlobIds: [attRemapB.id], hasBlobMarker: true }],
        ]),
      },
      execCtx: directExecCtx,
      postCommit: directPostCommit,
    });
    const boundDailyCanon2 = await instance.kernel.blob.listObjectBlobs(wsId, "outline_node", nodeCanonId2);
    expect(boundDailyCanon2.some((b) => b.blobId === attRemapB.id && b.deletedAt === null)).toBe(true);
    expect(boundDailyCanon2.some((b) => b.blobId === attRemapA.id && b.deletedAt === null)).toBe(false);

    // entity_comment.create remaps targetId+entityId inlineRefs (L212/L213).
    const cmtClientId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const cmtDocAliasId = createClientDeterministicId(ID_PREFIXES.document);
    const cmtClientOp: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cmtClientId,
      targetType: "document",
      targetId: cmtDocAliasId,
      input: {
        targetType: "document",
        targetId: cmtDocAliasId,
        anchorKind: "entity",
        bodyMarkdown: `comment ![](/api/v1/attachments/${attRemapA.id})`,
      },
    };
    const cmtCanonOp: SyncMutationOp = {
      ...cmtClientOp,
      targetId: embeddedDoc.id,
      input: { ...cmtClientOp.input, targetId: embeddedDoc.id },
    };
    const cmtCmd = createSyncMutationCommand({
      deps: directOutlineDeps,
      loadReplayResult: () => Promise.resolve(null),
      rewriteWithCurrentAliases: () => Promise.resolve(cmtCanonOp),
      materializeHandledResult: (_ws, env, _op, handled) =>
        Promise.resolve({
          mutationId: env.mutationId,
          status: "applied",
          entityType: "entity_comment",
          entityId: handled.canonicalEntityId ?? cmtClientId,
          syncSeq: 1,
        }),
      persistAppliedOutcome: () => Promise.resolve(),
    });
    await cmtCmd.commit({
      kernel: instance.kernel,
      principal: owner,
      input: {
        envelope: {
          mutationId: `mut_remap_cmt_${mutationCounter++}`,
          clientId: "cli_remap",
          clientSeq: mutationCounter,
          partitionKey: `doc:${embeddedDoc.id}`,
          createdAt: new Date().toISOString(),
          op: cmtClientOp,
        },
        idempotencyClientKey: "remap_k",
        aliasKey: { principalKey: `user:${owner.actorId}`, deviceClientId: "cli_remap", scopeHash: "h" },
      },
      prepared: {
        stagedBody: { kind: "none" },
        preparedOp: cmtClientOp,
        inlineRefs: new Map([
          [`document:${cmtDocAliasId}:${cmtClientId}`, { authorizedBlobIds: [attRemapA.id], hasBlobMarker: true }],
        ]),
      },
      execCtx: directExecCtx,
      postCommit: directPostCommit,
    });
    const boundCmt = await instance.kernel.blob.listObjectBlobs(wsId, "document", embeddedDoc.id);
    expect(boundCmt.some((b) => b.blobId === attRemapA.id && b.sourceRefId === cmtClientId && b.deletedAt === null)).toBe(true);
  });
});
