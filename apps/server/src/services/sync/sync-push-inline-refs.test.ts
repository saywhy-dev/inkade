import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  sha256Hex,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import * as inlineBlobRefsModule from "../inline-blob-refs.ts";
import { buildClientAliasKey } from "./sync-push-aliases.ts";
import { handleDocumentSyncOp } from "./sync-push-document.ts";
import {
  createSyncGroupPrepareContext,
  prepareSyncInlineRefs,
  syncInlineRefsKey,
} from "./sync-push-inline-refs.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

describe("sync push inline ref preparation", () => {
  test("prepares outline, daily, task, and comment refs per mutation shape", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-inline-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2]),
      })).attachment.id;
    const blobA = await upload("a.png");
    const blobB = await upload("b.png");

    const batchOp: SyncMutationOp = {
      op: "outline.batch",
      entityId: "doc_batch_host" as never,
      operations: [
        {
          op: "create",
          id: asOutlineNodeId("nod_created"),
          contentMarkdown: `attachment:${blobA}`,
        },
        {
          op: "update",
          nodeId: asOutlineNodeId("nod_updated"),
          contentMarkdown: `attachment:${blobB}`,
        },
        {
          op: "delete",
          nodeId: asOutlineNodeId("nod_deleted"),
        },
      ],
    };
    const batchRefs = await prepareSyncInlineRefs({ kernel }, owner, batchOp);
    expect(batchRefs.get(syncInlineRefsKey("outline_node", "nod_created"))?.authorizedBlobIds).toEqual([blobA]);
    expect(batchRefs.get(syncInlineRefsKey("outline_node", "nod_updated"))?.authorizedBlobIds).toEqual([blobB]);
    expect(batchRefs.has(syncInlineRefsKey("outline_node", "nod_deleted"))).toBe(false);

    const dailyOp: SyncMutationOp = {
      op: "daily.append",
      entityId: "doc_daily_host",
      date: "2026-06-01",
      nodeId: asOutlineNodeId("nod_daily"),
      input: { contentMarkdown: `attachment:${blobA}` },
    };
    const dailyRefs = await prepareSyncInlineRefs({ kernel }, owner, dailyOp);
    expect(dailyRefs.get(syncInlineRefsKey("outline_node", "nod_daily"))?.authorizedBlobIds).toEqual([blobA]);

    const createdTask = await kernel.work.createTask(ws, {
      spaceId: asSpaceId("spc_research"),
      title: "Sync inline task",
      descriptionMarkdown: `attachment:${blobA}`,
    });
    const taskUpdateOp: SyncMutationOp = {
      op: "object.patch",
      entityType: "task",
      entityId: createdTask.id,
      patch: { descriptionMarkdown: `attachment:${blobB}` },
    };
    const taskUpdateRefs = await prepareSyncInlineRefs({ kernel }, owner, taskUpdateOp);
    expect(
      taskUpdateRefs.get(syncInlineRefsKey("task", createdTask.id))?.authorizedBlobIds,
    ).toEqual([blobB]);

    const taskNullPatchOp = {
      op: "object.patch",
      entityType: "task",
      entityId: createdTask.id,
      patch: null,
    } as unknown as SyncMutationOp;
    const taskNullRefs = await prepareSyncInlineRefs({ kernel }, owner, taskNullPatchOp);
    expect(
      taskNullRefs.get(syncInlineRefsKey("task", createdTask.id))?.authorizedBlobIds,
    ).toEqual([blobA]);

    const taskCreateOp: SyncMutationOp = {
      op: "object.upsert",
      entityType: "task",
      entityId: asTaskId("tsk_sync_created"),
      payload: {
        spaceId: asSpaceId("spc_research"),
        title: "Created in sync",
        descriptionMarkdown: `attachment:${blobA}`,
      },
    };
    const taskCreateRefs = await prepareSyncInlineRefs({ kernel }, owner, taskCreateOp);
    expect(
      taskCreateRefs.get(syncInlineRefsKey("task", "tsk_sync_created"))?.authorizedBlobIds,
    ).toEqual([blobA]);

    const commentCreateOp: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: asEntityCommentId("cmt_sync_created"),
      targetType: "document",
      targetId: "doc_host",
      input: {
        targetType: "document",
        targetId: "doc_host",
        bodyMarkdown: `attachment:${blobA}`,
      } as never,
    };
    const commentRefs = await prepareSyncInlineRefs({ kernel }, owner, commentCreateOp);
    expect(
      commentRefs.get(
        syncInlineRefsKey("document", "doc_host", "cmt_sync_created"),
      )?.authorizedBlobIds,
    ).toEqual([blobA]);

    const missingTargetOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: asEntityCommentId("cmt_sync_missing_target"),
      targetType: "",
      targetId: "",
      input: { bodyMarkdown: `attachment:${blobA}` },
    } as unknown as SyncMutationOp;
    const missingTargetRefs = await prepareSyncInlineRefs({ kernel }, owner, missingTargetOp);
    expect(missingTargetRefs.size).toBe(0);

    const commentDoc = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Comment host doc",
      contentMarkdown: "body",
    });
    const createdComment = await kernel.object.createComment(ws, {
      spaceId: asSpaceId("spc_research"),
      targetType: "document",
      targetId: commentDoc.id,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: `attachment:${blobA}`,
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
    });
    const commentUpdateOp: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: createdComment.id,
      patch: { bodyMarkdown: `attachment:${blobB}` },
    };
    const commentUpdateRefs = await prepareSyncInlineRefs({ kernel }, owner, commentUpdateOp);
    expect(
      commentUpdateRefs.get(
        syncInlineRefsKey("document", commentDoc.id, createdComment.id),
      )?.authorizedBlobIds,
    ).toEqual([blobB]);
  });

  test("P1-5: Sync Push outline.batch update preserves untouched noteMarkdown inline_ref and document.update_content retires cleared inline_ref", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-p15-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([3, 4, 5]),
      })).attachment.id;

    const noteImg = await upload("note-img.png");
    const contentImg = await upload("content-img.png");
    const docImg = await upload("doc-img.png");

    // 1. outline.batch update changing only contentMarkdown must keep noteMarkdown inline_ref alive.
    const outlineDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline sync P1-5",
      contentMarkdown: "",
    });
    const node = await services.outline.createNode(owner, {
      documentId: outlineDoc.id,
      contentMarkdown: `![c](/api/v1/attachments/${contentImg}/download)`,
      noteMarkdown: `![n](/api/v1/attachments/${noteImg}/download)`,
    });
    const clientId = "cli_p15_sync";
    const pushOutlineUpdate = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p15_outline_1",
          clientId,
          clientSeq: 1,
          partitionKey: `doc:${outlineDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: asDocumentId(outlineDoc.id),
            operations: [
              {
                op: "update",
                nodeId: node.id,
                contentMarkdown: "updated content without image",
              },
            ],
          },
        },
      ],
    });
    expect(pushOutlineUpdate.results[0]?.status).toBe("applied");
    const nodeBlobs = await kernel.blob.listObjectBlobs(ws, "outline_node", node.id);
    expect(nodeBlobs.some((b) => b.blobId === noteImg && b.deletedAt === null)).toBe(true);
    expect(nodeBlobs.some((b) => b.blobId === contentImg && b.deletedAt === null)).toBe(false);

    // 2. document.update_content (direct + merge) clearing inline image retires old inline_ref.
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const initialBody = `![doc](/api/v1/attachments/${docImg}/download)\n\n## Section A\n\ninitial\n\n## Section B\n\nkeep`;
    const clearedBody = `cleared image\n\n## Section A\n\ninitial\n\n## Section B\n\nkeep`;
    const pushDocCreate = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p15_doc_create",
          clientId,
          clientSeq: 2,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Sync P1-5 doc",
              contentMarkdown: initialBody,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(pushDocCreate.results[0]?.status).toBe("applied");
    expect(
      (await kernel.blob.listObjectBlobs(ws, "document", docId)).some(
        (b) => b.blobId === docImg && b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(true);

    const pushDocClear = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p15_doc_clear",
          clientId,
          clientSeq: 3,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "prose.patch",
            documentId: docId,
            baseVersion: 1,
            baseContentSha256: sha256Hex(initialBody),
            contentMarkdown: clearedBody,
            contentSha256: sha256Hex(clearedBody),
            referencedAttachmentIds: [],
          },
        },
      ],
    });
    expect(pushDocClear.results[0]?.status).toBe("applied");
    expect(
      (await kernel.blob.listObjectBlobs(ws, "document", docId)).some(
        (b) => b.blobId === docImg && b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(false);
  });

  test("[W3D P1-1] object.upsert partial update on custom:* object merges existing summary/data for inline_ref retention & retirement", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3d-p1-1-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2, 3]),
      })).attachment.id;

    const attOld = await upload("custom-old.png");
    const attNew = await upload("custom-new.png");
    const attClear = await upload("custom-clear.png");
    const clientId = "cli_w3d_p1_1";

    await kernel.object.createObjectType(ws, {
      typeId: "custom:invoice",
      name: "Invoice",
      pluralName: "Invoices",
      icon: "file-text",
      capabilities: ["customProperties", "attachments", "comments"],
      defaultLayout: "cards",
      allowAgentWrite: true,
    });

    // (a) existing.data holds attOld; object.upsert updates only summary (attNew) and omits data -> both stay active.
    const invoiceA = createClientDeterministicId(ID_PREFIXES.object);
    const createA = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p1_1_a_create",
          clientId,
          clientSeq: 1,
          partitionKey: `custom:${invoiceA}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "custom:invoice",
            entityId: invoiceA,
            payload: {
              spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
              title: "Invoice A",
              summary: "initial summary",
              data: { receipt: `[[${attOld}]]` },
            },
          },
        },
      ],
    });
    expect(createA.results[0]?.status).toBe("applied");

    const upsertPartialA = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p1_1_a_partial",
          clientId,
          clientSeq: 2,
          partitionKey: `custom:${invoiceA}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "custom:invoice",
            entityId: invoiceA,
            payload: {
              spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
              title: "Invoice A updated",
              summary: `with new [[${attNew}]]`,
            },
          },
        },
      ],
    });
    expect(upsertPartialA.results[0]?.status).toBe("applied");
    const activeA = (await kernel.blob.listObjectBlobs(ws, "custom:invoice", invoiceA))
      .filter((b) => b.source === "inline_ref" && b.deletedAt === null)
      .map((b) => b.blobId);
    expect(activeA).toContain(attOld);
    expect(activeA).toContain(attNew);

    // (b) existing.summary holds attClear; object.upsert clears summary="" and omits data -> attClear inline_ref soft-deleted.
    const invoiceB = createClientDeterministicId(ID_PREFIXES.object);
    const createB = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p1_1_b_create",
          clientId,
          clientSeq: 3,
          partitionKey: `custom:${invoiceB}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "custom:invoice",
            entityId: invoiceB,
            payload: {
              spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
              title: "Invoice B",
              summary: `clear me [[${attClear}]]`,
              data: { amount: 42 },
            },
          },
        },
      ],
    });
    expect(createB.results[0]?.status).toBe("applied");

    const upsertClearB = await services.syncPush.push(owner, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p1_1_b_clear",
          clientId,
          clientSeq: 4,
          partitionKey: `custom:${invoiceB}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "custom:invoice",
            entityId: invoiceB,
            payload: {
              spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
              title: "Invoice B cleared",
              summary: "",
            },
          },
        },
      ],
    });
    expect(upsertClearB.results[0]?.status).toBe("applied");
    const activeB = (await kernel.blob.listObjectBlobs(ws, "custom:invoice", invoiceB))
      .filter((b) => b.source === "inline_ref" && b.deletedAt === null);
    expect(activeB).toHaveLength(0);
    const retiredB = await kernel.blob.listObjectBlobs(ws, "custom:invoice", invoiceB, { includeDeleted: true });
    expect(retiredB.some((b) => b.blobId === attClear && b.source === "inline_ref" && b.deletedAt !== null)).toBe(true);
  });

  test("[W3D P1-2] normalizes aliases before prepareSyncInlineRefs and never calls prepareInlineBlobRefs inside kernel.withTx", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3d-p1-2-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const agentPrincipal = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["*"] },
      { tokenId: "tok_w3d_p1_2", tokenName: "w3d-p1-2-agent", workspaceId: ws },
    );
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(agentPrincipal, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([4, 5, 6]),
      })).attachment.id;

    const attTask = await upload("alias-task.png");
    const attComment = await upload("alias-comment.png");
    const attCustom = await upload("alias-custom.png");
    const attOutline = await upload("alias-outline.png");
    const attDocCreate = await upload("lockfree-doc-create.png");
    const attDocPatch = await upload("lockfree-doc-patch.png");

    await kernel.object.createObjectType(ws, {
      typeId: "custom:note",
      name: "Note",
      pluralName: "Notes",
      icon: "file-text",
      capabilities: ["customProperties", "attachments", "comments"],
      defaultLayout: "cards",
      allowAgentWrite: true,
    });

    const canonicalTask = await kernel.work.createTask(ws, {
      spaceId,
      title: "Canonical Alias Task",
      descriptionMarkdown: "init",
    });
    const canonicalDoc = await services.document.createDocument(owner, {
      spaceId,
      kind: "outline",
      title: "Canonical Alias Outline",
      contentMarkdown: "",
    });
    const canonicalCustom = await kernel.object.createObject(ws, {
      id: createClientDeterministicId(ID_PREFIXES.object),
      typeId: "custom:note",
      spaceId,
      title: "Canonical Custom",
      data: {},
    });

    const clientId = "cli_w3d_p1_2";
    const { principalKey, scopeHash } = buildClientAliasKey(agentPrincipal, clientId);
    const aliasTaskId = asTaskId("tsk_alias_p1_2");
    const aliasDocId = asDocumentId("doc_alias_p1_2");
    const aliasCustomId = asObjectId("obj_alias_p1_2");

    await kernel.syncAudit.upsertClientAlias(ws, {
      principalKey,
      deviceClientId: clientId,
      scopeHash,
      entityType: "task",
      clientEntityId: aliasTaskId,
      canonicalEntityId: canonicalTask.id,
    });
    await kernel.syncAudit.upsertClientAlias(ws, {
      principalKey,
      deviceClientId: clientId,
      scopeHash,
      entityType: "document",
      clientEntityId: aliasDocId,
      canonicalEntityId: canonicalDoc.id,
    });
    await kernel.syncAudit.upsertClientAlias(ws, {
      principalKey,
      deviceClientId: clientId,
      scopeHash,
      entityType: "custom:note",
      clientEntityId: aliasCustomId,
      canonicalEntityId: canonicalCustom.id,
    });

    const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const aliasPush = await services.syncPush.push(agentPrincipal, {
      clientId,
      mutations: [
        {
          mutationId: "mut_p1_2_alias_task",
          clientId,
          clientSeq: 1,
          partitionKey: `task:${aliasTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "task",
            entityId: aliasTaskId,
            patch: { descriptionMarkdown: `task ref [[${attTask}]]` },
          },
        },
        {
          mutationId: "mut_p1_2_alias_custom",
          clientId,
          clientSeq: 2,
          partitionKey: `custom:${aliasCustomId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "custom:note",
            entityId: aliasCustomId,
            payload: { spaceId, title: "Canonical Custom Updated", summary: `custom ref [[${attCustom}]]` },
          },
        },
        {
          mutationId: "mut_p1_2_alias_outline",
          clientId,
          clientSeq: 3,
          partitionKey: `doc:${aliasDocId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: aliasDocId,
            operations: [{ op: "create", id: nodeId, contentMarkdown: `outline [[${attOutline}]]` }],
          },
        },
        {
          mutationId: "mut_p1_2_alias_comment",
          clientId,
          clientSeq: 4,
          partitionKey: `doc:${aliasDocId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "relation.mutate",
            relation: "entity_comment",
            action: "create",
            entityId: asEntityCommentId(commentId),
            targetType: "document",
            targetId: aliasDocId,
            input: {
              targetType: "document",
              targetId: aliasDocId,
              bodyMarkdown: `comment [[${attComment}]]`,
            },
          },
        },
      ],
    });
    expect(aliasPush.results.map((r) => r.status)).toEqual(["applied", "applied", "applied", "applied"]);
    expect((await kernel.blob.listObjectBlobs(ws, "task", canonicalTask.id)).some((b) => b.blobId === attTask && b.deletedAt === null)).toBe(true);
    expect((await kernel.blob.listObjectBlobs(ws, "custom:note", canonicalCustom.id)).some((b) => b.blobId === attCustom && b.deletedAt === null)).toBe(true);
    expect((await kernel.blob.listObjectBlobs(ws, "outline_node", nodeId)).some((b) => b.blobId === attOutline && b.deletedAt === null)).toBe(true);
    expect((await kernel.blob.listObjectBlobs(ws, "document", canonicalDoc.id)).some((b) => b.blobId === attComment && b.sourceRefId === commentId && b.deletedAt === null)).toBe(true);

    // Instrument prepareInlineBlobRefs & kernel.blob.listBindingsForAttachment to assert 0 calls inside tx.
    const txStatesAtPrepare: boolean[] = [];
    const txStatesAtListBindings: boolean[] = [];
    const origPrepare = inlineBlobRefsModule.prepareInlineBlobRefs;
    const prepareSpy = spyOn(inlineBlobRefsModule, "prepareInlineBlobRefs").mockImplementation(
      async (...args) => {
        txStatesAtPrepare.push(kernel.tx.isInTransaction());
        return origPrepare(...args);
      },
    );
    const origListBindings = kernel.blob.listBindingsForAttachment.bind(kernel.blob);
    kernel.blob.listBindingsForAttachment = async (...args) => {
      txStatesAtListBindings.push(kernel.tx.isInTransaction());
      return origListBindings(...args);
    };

    try {
      const freshDocId = createClientDeterministicId(ID_PREFIXES.document);
      const v1Body = `![img](att:${attDocCreate})`;
      const v2Body = `![img2](att:${attDocPatch})`;

      const upsertRes = await services.syncPush.push(agentPrincipal, {
        clientId,
        mutations: [
          {
            mutationId: "mut_p1_2_doc_upsert",
            clientId,
            clientSeq: 5,
            partitionKey: `doc:${freshDocId}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "object.upsert",
              entityType: "document",
              entityId: freshDocId,
              payload: {
                spaceId,
                kind: "article",
                title: "Lockfree Doc",
                contentMarkdown: v1Body,
                referencedAttachmentIds: [asAttachmentId(attDocCreate)],
              },
            },
          },
        ],
      });
      expect(upsertRes.results[0]?.status).toBe("applied");

      const patchRes = await services.syncPush.push(agentPrincipal, {
        clientId,
        mutations: [
          {
            mutationId: "mut_p1_2_doc_patch",
            clientId,
            clientSeq: 6,
            partitionKey: `doc:${freshDocId}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "prose.patch",
              documentId: freshDocId,
              baseVersion: 1,
              baseContentSha256: sha256Hex(v1Body),
              contentMarkdown: v2Body,
              contentSha256: sha256Hex(v2Body),
              referencedAttachmentIds: [asAttachmentId(attDocPatch)],
            },
          },
        ],
      });
      expect(patchRes.results[0]?.status).toBe("applied");
      const docBlobs = await kernel.blob.listObjectBlobs(ws, "document", freshDocId);
      expect(docBlobs.some((b) => b.blobId === attDocPatch && b.deletedAt === null)).toBe(true);
      expect(docBlobs.some((b) => b.blobId === attDocCreate && b.deletedAt === null)).toBe(false);

      expect(txStatesAtListBindings.length).toBeGreaterThan(0);
      expect(txStatesAtListBindings.every((inTx) => inTx === false)).toBe(true);
      expect(txStatesAtPrepare.every((inTx) => inTx === false)).toBe(true);
    } finally {
      prepareSpy.mockRestore();
      kernel.blob.listBindingsForAttachment = origListBindings;
    }
  });

  test("[W3D P1-2] atomic group predicts daily redirect alias & overlays uncommitted entity texts without in-tx prepare", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3d-p1-2-grp-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const dailyDate = "2026-04-01";
    const dailyCanon = await services.outline.getOrCreateDailyOutline(owner, dailyDate);
    const agentPrincipal = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [dailyCanon.document.spaceId, spaceId],
        allowedEntityTypes: ["*"],
      },
      { tokenId: "tok_w3d_p1_2_grp", tokenName: "w3d-p1-2-grp-agent", workspaceId: ws },
    );
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(agentPrincipal, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([7, 8, 9]),
      })).attachment.id;

    const attNoteExisting = await upload("note-existing.png");
    const attNodeNewContent = await upload("node-new-content.png");
    const attCustomSummaryOld = await upload("custom-summary-old.png");
    const attCustomData = await upload("custom-data.png");
    const attCustomSummaryNext = await upload("custom-summary-next.png");
    const attTaskDesc = await upload("task-desc.png");
    const attCommentInit = await upload("comment-init.png");
    const attCommentNext = await upload("comment-next.png");

    await kernel.object.createObjectType(ws, {
      typeId: "custom:note",
      name: "Note",
      pluralName: "Notes",
      icon: "file-text",
      capabilities: ["customProperties", "attachments", "comments"],
      defaultLayout: "cards",
      allowAgentWrite: true,
    });

    const existingNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await kernel.proseTree.createOutlineNode(
      ws,
      {
        documentId: dailyCanon.document.id,
        parentNodeId: null,
        contentMarkdown: "initial line",
        noteMarkdown: `![note](att:${attNoteExisting})`,
      },
      { id: existingNodeId, actorType: "human", actorId: owner.actorId, recordRevision: true },
    );

    const txStatesAtListBindings: boolean[] = [];
    const origListBindings = kernel.blob.listBindingsForAttachment.bind(kernel.blob);
    kernel.blob.listBindingsForAttachment = async (...args) => {
      txStatesAtListBindings.push(kernel.tx.isInTransaction());
      return origListBindings(...args);
    };

    try {
      const clientDailyDocId = createClientDeterministicId(ID_PREFIXES.document);
      const customObjId = createClientDeterministicId(ID_PREFIXES.object);
      const taskId = createClientDeterministicId(ID_PREFIXES.task);
      const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
      const clientId = "cli_p1_2_group";
      const now = new Date().toISOString();

      const res = await services.syncPush.push(agentPrincipal, {
        clientId,
        mutations: [
          {
            mutationId: "grp_m1_daily_redirect",
            clientId,
            clientSeq: 1,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "object.upsert",
              entityType: "document",
              entityId: clientDailyDocId,
              payload: {
                spaceId: dailyCanon.document.spaceId,
                kind: "outline",
                title: dailyDate,
                dailyDate,
                contentMarkdown: "",
              },
            },
          },
          {
            mutationId: "grp_m2_outline_update_via_alias",
            clientId,
            clientSeq: 2,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "outline.batch",
              entityId: clientDailyDocId,
              operations: [
                {
                  op: "update",
                  nodeId: existingNodeId,
                  contentMarkdown: `updated line [[${attNodeNewContent}]]`,
                },
              ],
            },
          },
          {
            mutationId: "grp_m3_custom_create",
            clientId,
            clientSeq: 3,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "object.upsert",
              entityType: "custom:note",
              entityId: customObjId,
              payload: {
                spaceId,
                title: "Group Custom",
                summary: `[[${attCustomSummaryOld}]]`,
                data: { details: `[[${attCustomData}]]` },
              },
            },
          },
          {
            mutationId: "grp_m4_custom_patch_summary",
            clientId,
            clientSeq: 4,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "object.patch",
              entityType: "custom:note",
              entityId: customObjId,
              patch: { summary: `[[${attCustomSummaryNext}]]` },
            },
          },
          {
            mutationId: "grp_m5_task_create",
            clientId,
            clientSeq: 5,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "object.upsert",
              entityType: "task",
              entityId: taskId,
              payload: {
                spaceId,
                title: "Group Task",
                descriptionMarkdown: `[[${attTaskDesc}]]`,
              },
            },
          },
          {
            mutationId: "grp_m6_task_patch_title_only",
            clientId,
            clientSeq: 6,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "object.patch",
              entityType: "task",
              entityId: taskId,
              patch: { title: "Group Task Renamed" },
            },
          },
          {
            mutationId: "grp_m7_comment_create",
            clientId,
            clientSeq: 7,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "relation.mutate",
              relation: "entity_comment",
              action: "create",
              entityId: commentId,
              targetType: "document",
              targetId: clientDailyDocId,
              input: {
                targetType: "document",
                targetId: clientDailyDocId,
                bodyMarkdown: `[[${attCommentInit}]]`,
              },
            },
          },
          {
            mutationId: "grp_m8_comment_update",
            clientId,
            clientSeq: 8,
            groupId: "grp_p1_2_atomic",
            partitionKey: "global:p1_2",
            createdAt: now,
            op: {
              op: "relation.mutate",
              relation: "entity_comment",
              action: "update",
              entityId: commentId,
              patch: { bodyMarkdown: `[[${attCommentNext}]]` },
            },
          },
        ],
      });

      expect(res.results[0]?.status).toBe("redirected");
      expect(res.results.slice(1).map((r) => r.status)).toEqual([
        "applied",
        "applied",
        "applied",
        "applied",
        "applied",
        "applied",
        "applied",
      ]);

      const nodeBlobs = (await kernel.blob.listObjectBlobs(ws, "outline_node", existingNodeId))
        .filter((b) => b.deletedAt === null)
        .map((b) => b.blobId);
      expect(nodeBlobs).toContain(attNoteExisting);
      expect(nodeBlobs).toContain(attNodeNewContent);

      const customBlobs = (await kernel.blob.listObjectBlobs(ws, "custom:note", customObjId))
        .filter((b) => b.deletedAt === null)
        .map((b) => b.blobId);
      expect(customBlobs).toContain(attCustomData);
      expect(customBlobs).toContain(attCustomSummaryNext);
      expect(customBlobs).not.toContain(attCustomSummaryOld);

      const taskBlobs = (await kernel.blob.listObjectBlobs(ws, "task", taskId))
        .filter((b) => b.deletedAt === null)
        .map((b) => b.blobId);
      expect(taskBlobs).toEqual([attTaskDesc]);

      const commentBlobs = (await kernel.blob.listObjectBlobs(ws, "document", dailyCanon.document.id))
        .filter((b) => b.sourceRefId === commentId && b.deletedAt === null)
        .map((b) => b.blobId);
      expect(commentBlobs).toEqual([attCommentNext]);

      expect(txStatesAtListBindings.length).toBeGreaterThan(0);
      expect(txStatesAtListBindings.every((inTx) => inTx === false)).toBe(true);
    } finally {
      kernel.blob.listBindingsForAttachment = origListBindings;
    }
  });

  test("[W3D P1-2] bindReferencedAttachments rejects direct in-tx style call without preparedInlineRefs", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3d-p1-2-failclosed-", inMemory: true });
    const { kernel, sseHub, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "direct.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    });

    let caught: unknown = null;
    try {
      await handleDocumentSyncOp(
        {
          kernel,
          sseHub,
          documentService: services.document,
          outlineService: services.outline,
        },
        owner,
        buildClientAliasKey(owner, "cli_direct_call"),
        {
          op: "object.upsert",
          entityType: "document",
          entityId: createClientDeterministicId(ID_PREFIXES.document),
          payload: {
            spaceId,
            kind: "article",
            title: "Direct Unprepared Doc",
            contentMarkdown: `![img](att:${uploaded.attachment.id})`,
            referencedAttachmentIds: [uploaded.attachment.id],
          },
        },
        { kind: "none" },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof InkadeError ? caught.code : null).toBe("INTERNAL_ERROR");
    expect(caught instanceof InkadeError ? caught.message : "").toContain(
      "Document inline blob references must be prepared outside the write transaction",
    );
  });

  test("covers depth guard, lifecycle trash/delete group tombstones, prose.patch texts, and daily alias dual keys", async () => {
    const harness = await createTestApp({ prefix: "inkade-inline-refs-edges-", inMemory: true });
    try {
      const { kernel, services } = harness.instance;
      const owner = makeOwnerPrincipal();
      const spaceId = DEFAULT_SPACE_IDS.research;
      const upload = async (filename: string) =>
        (await services.attachment.uploadAttachment(owner, {
          filename,
          mimeType: "image/png",
          bytes: new Uint8Array([9, 8, 7]),
        })).attachment.id;

      const attShallow = await upload("shallow.png");
      const attDeep = await upload("deep.png");

      const deepObjId = asObjectId("obj_deep_guard_probe");
      const deepRefs = await prepareSyncInlineRefs({ kernel }, owner, {
        op: "object.upsert",
        entityType: "custom:note",
        entityId: deepObjId,
        payload: {
          spaceId,
          title: "Depth guard",
          data: {
            shallow: `attachment:${attShallow}`,
            nullField: null,
            undefArr: [null, undefined],
            l1: { l2: { l3: { l4: { l5: { l6: { l7: { l8: { l9: `attachment:${attDeep}` } } } } } } } },
          },
        },
      });
      expect(deepRefs.get(syncInlineRefsKey("custom:note", deepObjId))?.authorizedBlobIds).toEqual([attShallow]);

      const groupCtx = createSyncGroupPrepareContext();
      groupCtx.pendingDocuments.set("doc_keep_trash", "keep markdown");
      groupCtx.pendingDocuments.set("doc_del_clear", "clear markdown");
      await prepareSyncInlineRefs(
        { kernel },
        owner,
        { op: "object.lifecycle", entityType: "document", entityId: asDocumentId("doc_keep_trash"), transition: "trash" },
        { groupContext: groupCtx },
      );
      expect(groupCtx.pendingDocuments.get("doc_keep_trash")).toBe("keep markdown");
      await prepareSyncInlineRefs(
        { kernel },
        owner,
        { op: "object.lifecycle", entityType: "document", entityId: asDocumentId("doc_del_clear"), transition: "delete" },
        { groupContext: groupCtx },
      );
      expect(groupCtx.pendingDocuments.get("doc_del_clear")).toBeNull();

      const canonicalDaily = await services.outline.getOrCreateDailyOutline(owner, "2026-07-15");
      const clientDailyId = asDocumentId("doc_client_daily_dual_key");
      const dailyRefs = await prepareSyncInlineRefs({ kernel }, owner, {
        op: "object.upsert",
        entityType: "document",
        entityId: clientDailyId,
        payload: {
          spaceId: canonicalDaily.document.spaceId,
          kind: "outline",
          dailyDate: "2026-07-15",
          title: "2026-07-15",
          contentMarkdown: `attachment:${attShallow}`,
        },
      });
      expect(dailyRefs.get(syncInlineRefsKey("document", clientDailyId))?.authorizedBlobIds).toEqual([attShallow]);
      expect(dailyRefs.get(syncInlineRefsKey("document", canonicalDaily.document.id))?.authorizedBlobIds).toEqual([
        attShallow,
      ]);

      const existingDoc = await services.document.createDocument(owner, {
        spaceId,
        kind: "article",
        title: "Prose spy check",
        contentMarkdown: `attachment:${attDeep}`,
      });
      const capturedTexts: Array<readonly string[]> = [];
      const capturedPreviousTexts: Array<readonly string[] | undefined> = [];
      const origPrepare = inlineBlobRefsModule.prepareInlineBlobRefs;
      const prepareSpy = spyOn(inlineBlobRefsModule, "prepareInlineBlobRefs").mockImplementation(
        async (k, p, texts, allSpaces, explicitIds, prevTexts) => {
          capturedTexts.push(texts);
          capturedPreviousTexts.push(prevTexts);
          return origPrepare(k, p, texts, allSpaces, explicitIds, prevTexts);
        },
      );
      try {
        await prepareSyncInlineRefs({ kernel }, owner, {
          op: "prose.patch",
          documentId: existingDoc.id,
          baseVersion: 1,
          baseContentSha256: sha256Hex(`attachment:${attDeep}`),
          contentMarkdown: `attachment:${attShallow}`,
          contentSha256: sha256Hex(`attachment:${attShallow}`),
          referencedAttachmentIds: [],
        });
        expect(capturedTexts[0]).toEqual([`attachment:${attShallow}`, `attachment:${attDeep}`]);
        expect(capturedPreviousTexts[0]).toEqual([`attachment:${attDeep}`]);

        // Brand-new document upsert has no targetMarkdown, so texts/previousTexts must omit it (kills L348).
        await prepareSyncInlineRefs({ kernel }, owner, {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_brand_new_inline"),
          payload: {
            spaceId,
            kind: "article",
            title: "Brand new inline doc",
            contentMarkdown: `attachment:${attShallow}`,
          },
        });
        expect(capturedTexts[1]).toEqual([`attachment:${attShallow}`]);
        expect(capturedPreviousTexts[1]).toEqual([]);

        // Existing document upsert has targetMarkdown, so previousTexts must carry it (kills L348).
        await prepareSyncInlineRefs({ kernel }, owner, {
          op: "object.upsert",
          entityType: "document",
          entityId: existingDoc.id,
          payload: {
            spaceId,
            kind: "article",
            title: "Existing inline doc upsert",
            contentMarkdown: `attachment:${attShallow}`,
          },
        });
        expect(capturedPreviousTexts[2]).toEqual([`attachment:${attDeep}`]);
      } finally {
        prepareSpy.mockRestore();
      }

      // Partial missing target (targetType set, targetId empty) must skip comment ref preparation (kills L230).
      const halfMissingCommentRefs = await prepareSyncInlineRefs({ kernel }, owner, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId("cmt_sync_half_missing"),
        targetType: "document",
        targetId: "",
        input: { bodyMarkdown: `attachment:${attShallow}` },
      } as unknown as SyncMutationOp);
      expect(halfMissingCommentRefs.size).toBe(0);
    } finally {
      await cleanupAllTestServers();
    }
  });
});
