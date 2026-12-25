import { describe, expect, test } from "bun:test";
import {
  asBridgeSessionId,
  asDocumentId,
  asEntityCommentId,
  asLinkId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  createClientDeterministicId,
  createDailyTemplateNodeId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type InkadeEvent,
  type OutlineNode,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import { handleCommentLinkSyncOp } from "./sync-push-comments-links.ts";
import { loadDocumentNodeMap } from "./sync-push-outline-helpers.ts";
import {
  executeOutlineCreateOp,
  executeOutlineDeleteOp,
  executeOutlineMoveOp,
  executeOutlineUpdateOp,
} from "./sync-push-outline-ops.ts";
import type { PreparedSyncBlobRead, SyncBlobKey, SyncBlobReader } from "./types.ts";

registerAutoCleanup();

class MemoryBlobReader implements SyncBlobReader {
  private readonly blobs = new Map<string, string>();

  set(workspaceId: string, sha256: string, utf8: string): void {
    this.blobs.set(`${workspaceId}:${sha256.toLowerCase()}`, utf8);
  }

  readAssembledUtf8(key: SyncBlobKey): Promise<PreparedSyncBlobRead | null> {
    const markdown = this.blobs.get(`${key.workspaceId}:${key.sha256.toLowerCase()}`);
    if (markdown === undefined) return Promise.resolve(null);
    return Promise.resolve({
      markdown,
      receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
    });
  }

  releaseAssembledBlob(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

async function setupSyncPushHarness() {
  const harness = await createTestApp({
    prefix: "inkade-sync-push-",
    inMemory: true,
  });
  const blobReader = new MemoryBlobReader();
  const { kernel, services, sseHub } = harness.instance;
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader,
  });
  return { harness, instance: harness.instance, service, blobReader };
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
  return {
    clientId,
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    mutations,
  };
}

describe("SyncPushService (M1 Sync Push Engine)", () => {
  test("executes per-mutation transactions, coalesces sync.poke, replays idempotently, and isolates single failures/conflicts", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_device_a";

    const publishedPokes: InkadeEvent<"sync.poke">[] = [];
    const unsubscribe = instance.sseHub.onPublish((evt) => {
      if (evt.type === "sync.poke") {
        publishedPokes.push(evt);
      }
    });

    const docAId = createClientDeterministicId(ID_PREFIXES.document);
    const docBId = createClientDeterministicId(ID_PREFIXES.document);
    const spaceId = createClientDeterministicId(ID_PREFIXES.space);
    const missingDocId = createClientDeterministicId(ID_PREFIXES.document);

    const mutSpace = makeEnvelope(clientId, "topo:spaces", {
      op: "object.upsert",
      entityType: "space",
      entityId: spaceId,
      payload: { name: "Offline Space", parentId: null },
    });
    const mutDocA = makeEnvelope(clientId, `doc:${docAId}`, {
      op: "object.upsert",
      entityType: "document",
      entityId: docAId,
      payload: {
        spaceId,
        kind: "article",
        title: "Offline Article A",
        contentMarkdown: "Hello offline world",
        tags: ["sync"],
        pinned: false,
      },
    });
    const mutBad = makeEnvelope(clientId, `doc:${missingDocId}`, {
      op: "prose.patch",
      documentId: missingDocId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(""),
      contentMarkdown: "Missing doc",
      contentSha256: sha256Hex("Missing doc"),
      referencedAttachmentIds: [],
    });
    const mutDocB = makeEnvelope(clientId, `doc:${docBId}`, {
      op: "object.upsert",
      entityType: "document",
      entityId: docBId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Offline Article B",
        contentMarkdown: "Still succeeds despite mutBad",
        tags: [],
        pinned: false,
      },
    });

    const firstRes = await service.push(
      owner,
      makePushRequest(clientId, [mutSpace, mutDocA, mutBad, mutDocB]),
    );
    expect(firstRes.protocolVersion).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    expect(firstRes.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
    expect(firstRes.results).toHaveLength(4);
    expect(firstRes.results[0]?.status).toBe("applied");
    expect(firstRes.results[1]?.status).toBe("applied");
    expect(firstRes.results[2]?.status).toBe("rejected");
    expect(firstRes.results[2]?.errorCode).toBe("NOT_FOUND");
    expect(firstRes.results[3]?.status).toBe("applied");

    // Coalesced into exactly 1 sync.poke for the batch
    expect(publishedPokes).toHaveLength(1);
    expect(publishedPokes[0]?.payload.reason).toBe("sync_push");
    expect(publishedPokes[0]?.payload.syncSeq).toBe(firstRes.serverCurrentSeq);
    expect(publishedPokes[0]?.payload.syncEpoch).toBe(firstRes.syncEpoch);

    // Level-1 idempotent replay for mutDocA
    const replayRes = await service.push(owner, makePushRequest(clientId, [mutDocA]));
    expect(replayRes.results).toHaveLength(1);
    expect(replayRes.results[0]?.status).toBe("applied");
    expect(replayRes.results[0]?.idempotentReplay).toBe(true);
    expect((replayRes.results[0]?.entity as DocumentRecord).id).toBe(docAId);
    expect(publishedPokes).toHaveLength(1);

    // Level-2 deterministic ID idempotency (new mutationId, same entityId)
    const mutDocADup = makeEnvelope(clientId, `doc:${docAId}`, {
      op: "object.upsert",
      entityType: "document",
      entityId: docAId,
      payload: {
        spaceId,
        kind: "article",
        title: "Offline Article A",
        contentMarkdown: "Hello offline world",
        tags: [],
        pinned: false,
      },
    });
    const dupRes = await service.push(owner, makePushRequest(clientId, [mutDocADup]));
    expect(dupRes.results[0]?.status).toBe("applied");
    expect(dupRes.results[0]?.idempotentReplay).toBeUndefined();

    // Short non-deterministic client ID on create must be rejected
    const shortIdRes = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, "doc:doc_short", {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_short"),
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Bad ID",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(shortIdRes.results[0]?.status).toBe("rejected");
    expect(shortIdRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    // Cross-workspace ID collision protection
    const foreignWs = await instance.kernel.workspaceAuth.ensureWorkspace({
      id: asWorkspaceId("ws_foreign_sync_test"),
      slug: "foreign-sync-test",
      name: "Foreign Sync Test",
      ownerUserId: owner.kind === "user" ? owner.userId : owner.actorId,
    });
    const foreignSpace = await instance.kernel.workspaceAuth.createSpace(foreignWs.id, {
      name: "Foreign Space",
    });
    const foreignDocId = createClientDeterministicId(ID_PREFIXES.document);
    await instance.kernel.proseTree.createDocument(
      foreignWs.id,
      { spaceId: foreignSpace.id, kind: "article", title: "Foreign Doc", contentMarkdown: "Secret" },
      { id: foreignDocId },
    );

    const crossWsCreate = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${foreignDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: foreignDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Hijack attempt",
            contentMarkdown: "Overwrite",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(crossWsCreate.results[0]?.status).toBe("rejected");
    expect(crossWsCreate.results[0]?.errorCode).toBe("FORBIDDEN");

    unsubscribe();
  });

  test("handles dual-offline-device Daily natural-key redirection, alias rewriting, and nod_dtpl_* deduplication", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const dailyDate = "2099-12-07";

    // Device 1 creates Daily offline + default template node + own note
    const docAId = createClientDeterministicId(ID_PREFIXES.document);
    const tplNode0 = createDailyTemplateNodeId(owner.workspaceId, dailyDate, "tpl_daily_std", 0);
    const dev1NoteId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const dev1Res = await service.push(
      owner,
      makePushRequest("cli_device_1", [
        makeEnvelope("cli_device_1", `daily:${dailyDate}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docAId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: `Daily · ${dailyDate}`,
            dailyDate,
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
        makeEnvelope("cli_device_1", `daily:${dailyDate}`, {
          op: "outline.batch",
          entityId: docAId,
          dailyDate,
          operations: [
            {
              op: "create",
              id: tplNode0,
              parentNodeId: null,
              contentMarkdown: "Morning priorities",
            },
            {
              op: "create",
              id: dev1NoteId,
              parentNodeId: tplNode0,
              contentMarkdown: "Device 1 task",
              checked: false,
            },
          ],
        }),
      ]),
    );
    expect(dev1Res.results.every((r) => r.status === "applied")).toBe(true);

    // Device 2 offline created its own Daily doc_B, same template node tplNode0, own note, comment, and follow-up batch
    const docBId = createClientDeterministicId(ID_PREFIXES.document);
    const dev2NoteId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dev2CommentId = createClientDeterministicId(ID_PREFIXES.entityComment);

    const dev2Res = await service.push(
      owner,
      makePushRequest("cli_device_2", [
        makeEnvelope("cli_device_2", `daily:${dailyDate}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docBId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: `Daily · ${dailyDate}`,
            dailyDate,
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
        makeEnvelope("cli_device_2", `daily:${dailyDate}`, {
          op: "outline.batch",
          entityId: docBId,
          operations: [
            {
              op: "create",
              id: tplNode0,
              parentNodeId: null,
              contentMarkdown: "Morning priorities",
            },
            {
              op: "create",
              id: dev2NoteId,
              parentNodeId: tplNode0,
              contentMarkdown: "Device 2 task",
              checked: false,
            },
          ],
        }),
        makeEnvelope("cli_device_2", `daily:${dailyDate}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: dev2CommentId,
          targetType: "document",
          targetId: docBId,
          input: {
            targetType: "document",
            targetId: docBId,
            anchorKind: "text_quote",
            anchor: {
              quote: "Morning priorities",
              prefixContext: "",
              suffixContext: "",
            },
            color: "amber",
            bodyMarkdown: "Shared template comment",
          },
        }),
      ]),
    );

    expect(dev2Res.results[0]?.status).toBe("redirected");
    expect(dev2Res.results[0]?.canonicalEntityId).toBe(docAId);
    expect((dev2Res.results[0]?.entity as DocumentRecord).id).toBe(docAId);

    // Subsequent ops referencing docBId transparently rewrote to docAId
    expect(dev2Res.results[1]?.status).toBe("applied");
    expect(dev2Res.results[1]?.canonicalEntityId).toBe(docAId);
    expect(dev2Res.results[2]?.status).toBe("applied");
    expect(dev2Res.results[2]?.canonicalEntityId).toBe(dev2CommentId);
    const redirectedComment = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      dev2CommentId,
    );
    expect(redirectedComment?.targetId).toBe(docAId);

    const mergedDailyNodes = await instance.kernel.proseTree.listOutlineNodes(docAId);
    // tplNode0 appears ONCE (deduped), plus dev1NoteId and dev2NoteId
    expect(mergedDailyNodes.filter((n) => n.id === tplNode0)).toHaveLength(1);
    expect(mergedDailyNodes.some((n) => n.id === dev1NoteId)).toBe(true);
    expect(mergedDailyNodes.some((n) => n.id === dev2NoteId)).toBe(true);
    expect(mergedDailyNodes.find((n) => n.id === dev2NoteId)?.parentNodeId).toBe(tplNode0);

    // Alias persists across future batches from cli_device_2
    const followUpNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const followUpRes = await service.push(
      owner,
      makePushRequest("cli_device_2", [
        makeEnvelope("cli_device_2", `daily:${dailyDate}`, {
          op: "outline.batch",
          entityId: docBId,
          operations: [
            {
              op: "create",
              id: followUpNodeId,
              parentNodeId: null,
              contentMarkdown: "Later in-flight op referencing old docBId",
            },
          ],
        }),
      ]),
    );
    expect(followUpRes.results[0]?.status).toBe("applied");
    const nodesAfterFollowUp = await instance.kernel.proseTree.listOutlineNodes(docAId);
    expect(nodesAfterFollowUp.some((n) => n.id === followUpNodeId)).toBe(true);
  });

  test("executes 3-way merge via node-diff3 + remark AST safety gate, re-anchors entity comments (orphaned vs anchored), binds blobs/attachments, and rejects structural/overlapping conflicts", async () => {
    const { instance, service, blobReader } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const agent = makeScopedPrincipal({ permission: "write", spaceIds: "*" });

    // 1. Missing blob returns BLOB_NOT_FOUND, then succeeds once staged + binds attachment
    const blobContent = "# Staged Document\n\n## Section A\nAlpha baseline\n\n## Section B\nBeta baseline\n";
    const blobSha = sha256Hex(blobContent);
    const attId = createClientDeterministicId(ID_PREFIXES.attachment);
    await instance.kernel.blob.createAttachment(owner.workspaceId, {
      id: attId,
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex(TINY_PNG_BYTES),
      storageKey: `attachments/${attId}.png`,
      filename: "diagram.png",
    });

    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const missingBlobRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${docId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Merge Test",
            contentBlobSha256: blobSha,
            referencedAttachmentIds: [attId],
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(missingBlobRes.results[0]?.status).toBe("rejected");
    expect(missingBlobRes.results[0]?.errorCode).toBe("BLOB_NOT_FOUND");

    blobReader.set(owner.workspaceId, blobSha, blobContent);
    const createRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${docId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Merge Test",
            contentBlobSha256: blobSha,
            referencedAttachmentIds: [attId],
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");
    const attBindings = await instance.kernel.blob.listBindingsForAttachment(
      owner.workspaceId,
      attId,
    );
    expect(attBindings.some((b) => b.entityType === "document" && b.entityId === docId)).toBe(true);

    // Add two open comments (one in Section A kept intact, one in Section B altered by server) + one resolved comment
    const cmtSurviving = await instance.kernel.object.createComment(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      targetType: "document",
      targetId: docId,
      anchorKind: "text_quote",
      anchor: { quote: "Alpha baseline", prefixContext: "Section A\n", suffixContext: "", anchorStatus: "anchored" },
      color: "amber",
      bodyMarkdown: "Keep",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: owner.actorId,
      authorName: owner.actorId,
    });
    const cmtOrphanCandidate = await instance.kernel.object.createComment(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        targetType: "document",
        targetId: docId,
        anchorKind: "text_quote",
        anchor: { quote: "Beta baseline", prefixContext: "Section B\n", suffixContext: "", anchorStatus: "anchored" },
        color: "rose",
        bodyMarkdown: "Will be rewritten by server",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: owner.actorId,
        authorName: owner.actorId,
      },
    );
    const cmtResolved = await instance.kernel.object.createComment(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        targetType: "document",
        targetId: docId,
        anchorKind: "text_quote",
        anchor: { quote: "Beta baseline", prefixContext: "", suffixContext: "", anchorStatus: "anchored" },
        color: "emerald",
        bodyMarkdown: "Already resolved",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: owner.actorId,
        authorName: owner.actorId,
      },
    );
    await instance.kernel.object.updateCommentStatus(owner.workspaceId, cmtResolved.id, {
      status: "resolved",
      resolvedAt: new Date().toISOString(),
      resolvedByType: "human",
    });

    // Server (agent) updates Section B while offline client still has baseVersion: 1
    const serverMarkdownV2 = blobContent.replace("Beta baseline", "Agent rewrote beta completely");
    const preMergeDoc = await instance.services.document.updateDocument(agent, docId, {
      contentMarkdown: serverMarkdownV2,
      expectedVersion: 1,
      changeSummary: "Agent edited Section B",
    });
    expect(preMergeDoc.version).toBe(2);

    // Offline client pushes disjoint edit to Section A against baseVersion: 1
    const localMarkdown = blobContent.replace("Alpha baseline", "Alpha baseline — offline human addendum");
    const mergePushRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${docId}`, {
          op: "prose.patch",
          documentId: docId,
          baseVersion: 1,
          baseContentSha256: blobSha,
          contentMarkdown: localMarkdown,
          contentSha256: sha256Hex(localMarkdown),
          referencedAttachmentIds: [],
        }),
      ]),
    );

    const mergeResult = mergePushRes.results[0]!;
    expect(mergeResult.status).toBe("merged");
    expect(mergeResult.newVersion).toBe(3);
    expect(mergeResult.mergeReview).toBeDefined();
    expect(mergeResult.mergeReview?.baseVersion).toBe(1);
    expect(mergeResult.mergeReview?.mergedVersion).toBe(3);
    expect(mergeResult.mergeReview?.preMergeServerRevisionId).toBeDefined();
    expect(mergeResult.mergeReview?.mergedRevisionId).toBeDefined();
    expect(mergeResult.mergeReview?.serverLastEditedByType).toBe("agent");
    expect(mergeResult.mergeReview?.mergedByAgentOrMultiSection).toBe(true);
    expect(mergeResult.mergeReview?.orphanedCommentIds).toEqual([cmtOrphanCandidate.id]);

    const mergedDoc = mergeResult.entity as DocumentRecord;
    expect(mergedDoc.contentMarkdown).toContain("Alpha baseline — offline human addendum");
    expect(mergedDoc.contentMarkdown).toContain("Agent rewrote beta completely");

    const cmtSurvivingAfter = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      cmtSurviving.id,
    );
    const cmtOrphanAfter = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      cmtOrphanCandidate.id,
    );
    const cmtResolvedAfter = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      cmtResolved.id,
    );
    expect(cmtSurvivingAfter?.anchor?.anchorStatus).toBe("anchored");
    expect(cmtOrphanAfter?.anchor?.anchorStatus).toBe("orphaned");
    expect(cmtResolvedAfter?.anchor?.anchorStatus).toBe("anchored");

    // Zero-conflict hash fast-forward idempotency
    const sameHashRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${docId}`, {
          op: "prose.patch",
          documentId: docId,
          baseVersion: 1,
          baseContentSha256: blobSha,
          contentMarkdown: mergedDoc.contentMarkdown,
          contentSha256: sha256Hex(mergedDoc.contentMarkdown),
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(sameHashRes.results[0]?.status).toBe("applied");
    expect(sameHashRes.results[0]?.newVersion).toBe(3);

    // Overlapping edit -> conflict
    const overlapLocal = blobContent.replace("Beta baseline", "Human local beta edit");
    const overlapRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${docId}`, {
          op: "prose.patch",
          documentId: docId,
          baseVersion: 1,
          baseContentSha256: blobSha,
          contentMarkdown: overlapLocal,
          contentSha256: sha256Hex(overlapLocal),
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(overlapRes.results[0]?.status).toBe("conflict");
    expect(overlapRes.results[0]?.conflict?.reason).toBe("overlapping_changes");
    expect(overlapRes.results[0]?.conflict?.baseVersion).toBe(1);
    expect(overlapRes.results[0]?.conflict?.serverVersion).toBe(3);
    expect(overlapRes.results[0]?.conflict?.ancestorMarkdown).toBe(blobContent);

    // Missing ancestor version -> conflict (ancestor_missing)
    const missingAncRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${docId}`, {
          op: "prose.patch",
          documentId: docId,
          baseVersion: 0,
          baseContentSha256: sha256Hex(""),
          contentMarkdown: "v0 stale",
          contentSha256: sha256Hex("v0 stale"),
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(missingAncRes.results[0]?.status).toBe("conflict");
    expect(missingAncRes.results[0]?.conflict?.reason).toBe("ancestor_missing");

    // AST-integrity downgrade (unclosed fence / broken GFM table) on disjoint merge -> conflict
    const tableDocId = createClientDeterministicId(ID_PREFIXES.document);
    const tableV1 = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nTail line";
    await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${tableDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: tableDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Table AST Guard",
            contentMarkdown: tableV1,
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    await instance.services.document.updateDocument(owner, tableDocId, {
      contentMarkdown: tableV1.replace("Tail line", "Tail updated on server"),
      expectedVersion: 1,
    });
    const brokenTableLocal = "| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n\nTail line";
    const astFailRes = await service.push(
      owner,
      makePushRequest("cli_merge", [
        makeEnvelope("cli_merge", `doc:${tableDocId}`, {
          op: "prose.patch",
          documentId: tableDocId,
          baseVersion: 1,
          baseContentSha256: sha256Hex(tableV1),
          contentMarkdown: brokenTableLocal,
          contentSha256: sha256Hex(brokenTableLocal),
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(astFailRes.results[0]?.status).toBe("conflict");
    expect(astFailRes.results[0]?.conflict?.reason).toBe("ast_integrity_failed");
  });

  test("applies document.patch_meta, trash/restore, and task.update with recurring task spawning", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();

    const targetId = createClientDeterministicId(ID_PREFIXES.document);
    const sourceId = createClientDeterministicId(ID_PREFIXES.document);
    const weeklyTaskId = createClientDeterministicId(ID_PREFIXES.task);
    const coffeeTaskId = createClientDeterministicId(ID_PREFIXES.task);
    await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `doc:${targetId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: targetId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Old Title",
            contentMarkdown: "Target body",
            tags: ["alpha", "keep"],
            pinned: false,
            properties: { status: "draft", removeMe: "x" },
          },
        }),
        makeEnvelope("cli_meta", `doc:${sourceId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: sourceId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Task & Link Source",
            contentMarkdown: "See [[Old Title]].",
            tags: [],
            pinned: false,
          },
        }),
        makeEnvelope("cli_meta", `task:${weeklyTaskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: weeklyTaskId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Weekly sync",
            dueDate: "2026-12-06",
            recurrenceRule: "weekly",
            parseQuickSyntax: false,
          },
        }),
        makeEnvelope("cli_meta", `task:${coffeeTaskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: coffeeTaskId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Buy coffee",
          },
        }),
      ]),
    );

    const patchMetaRes = await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `doc:${targetId}`, {
          op: "object.patch",
          entityType: "document",
          entityId: targetId,
          patch: {
            title: "Renamed Title",
            pinned: true,
            addTags: ["beta"],
            removeTags: ["alpha"],
            propertiesPatch: {
              status: "published",
              removeMe: null,
              trustTier: "owner_authored",
              visibility: "system_hidden",
            },
            triagePatch: { archived: true, markedUnread: false },
            syncBacklinks: true,
          },
        }),
      ]),
    );
    expect(patchMetaRes.results[0]?.status).toBe("applied");
    const patchedTarget = patchMetaRes.results[0]?.entity as DocumentRecord;
    expect(patchedTarget.title).toBe("Renamed Title");
    expect(patchedTarget.pinned).toBe(true);
    expect([...patchedTarget.tags].sort()).toEqual(["beta", "keep"]);
    expect(patchedTarget.properties).toEqual({ status: "published" });
    expect(patchedTarget.triage?.archived).toBe(true);

    const sourceAfterRename = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, sourceId);
    expect(sourceAfterRename?.contentMarkdown).toContain("[[Renamed Title]]");

    // task.update checks recurring task and spawns next occurrence without touching "Buy coffee"
    const taskPatchRes = await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `task:${weeklyTaskId}`, {
          op: "object.patch",
          entityType: "task",
          entityId: weeklyTaskId,
          patch: { completed: true },
        }),
      ]),
    );
    expect(taskPatchRes.results[0]?.status).toBe("applied");
    const completedWeekly = await instance.kernel.work.getTaskById(owner.workspaceId, weeklyTaskId);
    expect(completedWeekly?.completedAt).not.toBeNull();
    expect(completedWeekly?.spawnedNextTaskId).not.toBeNull();
    const spawnedNext = await instance.kernel.work.getTaskById(
      owner.workspaceId,
      completedWeekly!.spawnedNextTaskId!,
    );
    expect(spawnedNext?.title).toBe("Weekly sync");
    expect(spawnedNext?.dueDate).toBe("2026-12-13");
    const untouchedCoffee = await instance.kernel.work.getTaskById(owner.workspaceId, coffeeTaskId);
    expect(untouchedCoffee?.completedAt).toBeNull();

    // Trash & restore (including idempotent re-trash/re-restore)
    const trashRes = await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `doc:${targetId}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: targetId,
          transition: "trash",
        }),
        makeEnvelope("cli_meta", `doc:${targetId}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: targetId,
          transition: "trash",
        }),
        makeEnvelope("cli_meta", `doc:${targetId}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: targetId,
          transition: "restore",
        }),
        makeEnvelope("cli_meta", `doc:${targetId}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: targetId,
          transition: "restore",
        }),
      ]),
    );
    expect(trashRes.results.every((r) => r.status === "applied")).toBe(true);
    const restoredDoc = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, targetId);
    expect(restoredDoc?.trashedAt).toBeNull();
  });

  test("enforces outline.batch tree invariants (cycle fallback, deleted parent/sibling fallback, edit-wins resurrection vs collapse skip, unauthorized mirror skip) and daily.append", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();

    const outlineId = createClientDeterministicId(ID_PREFIXES.document);
    const parentId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const childId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const deletedCollapseOnlyId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const deletedParentId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const deletedResurrectId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const recurringId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const deletedRefId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const secretDocId = createClientDeterministicId(ID_PREFIXES.document);
    const secretSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Secret Mirror Space",
    });
    await instance.kernel.proseTree.createDocument(
      owner.workspaceId,
      { spaceId: secretSpace.id, kind: "outline", title: "Secret Outline", contentMarkdown: "" },
      { id: secretDocId },
    );
    const secretNode = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: secretDocId,
      parentNodeId: null,
      contentMarkdown: "Secret source",
    });

    await service.push(
      owner,
      makePushRequest("cli_outline", [
        makeEnvelope("cli_outline", `doc:${outlineId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: outlineId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "outline",
            title: "Outline Resilience",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
        makeEnvelope("cli_outline", `doc:${outlineId}`, {
          op: "outline.batch",
          entityId: outlineId,
          operations: [
            { op: "create", id: parentId, parentNodeId: null, contentMarkdown: "Parent" },
            { op: "create", id: childId, parentNodeId: parentId, contentMarkdown: "Child" },
            {
              op: "create",
              id: deletedCollapseOnlyId,
              parentNodeId: null,
              contentMarkdown: "Deleted collapse target",
            },
            {
              op: "create",
              id: deletedParentId,
              parentNodeId: parentId,
              contentMarkdown: "Deleted intermediate parent",
            },
            {
              op: "create",
              id: deletedResurrectId,
              parentNodeId: deletedParentId,
              contentMarkdown: "Edited after delete",
              checked: false,
            },
            {
              op: "create",
              id: deletedRefId,
              parentNodeId: null,
              contentMarkdown: "Sibling to be deleted",
            },
            {
              op: "create",
              id: recurringId,
              parentNodeId: null,
              contentMarkdown: "Checked outline node",
              checked: false,
            },
          ],
        }),
      ]),
    );

    // Server soft-deletes deletedCollapseOnlyId, deletedParentId (and subtree deletedResurrectId), and deletedRefId
    await instance.kernel.proseTree.softDeleteOutlineNode(owner.workspaceId, outlineId, deletedCollapseOnlyId);
    await instance.kernel.proseTree.softDeleteOutlineNode(owner.workspaceId, outlineId, deletedParentId);
    await instance.kernel.proseTree.softDeleteOutlineNode(owner.workspaceId, outlineId, deletedRefId);

    const orphanCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const fallbackOrderCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const missingDeleteId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    // Run resilient batch: cycle move, deleted-parent create, deleted-sibling fallback create, idempotent delete, collapse skip, edit-wins resurrect, recurrence check
    const batchRes = await service.push(
      owner,
      makePushRequest("cli_outline", [
        makeEnvelope("cli_outline", `doc:${outlineId}`, {
          op: "outline.batch",
          entityId: outlineId,
          operations: [
            // 1. Cycle move: move parentId under its own descendant childId -> must fall back to root (null) with warning
            { op: "move", nodeId: parentId, parentNodeId: childId },
            // 2. Create under deleted parent -> fall back to root (null) with warning
            {
              op: "create",
              id: orphanCreateId,
              parentNodeId: deletedParentId,
              contentMarkdown: "Attached to root fallback",
            },
            // 3. Create after deleted sibling with explicitOrderKey -> no 404, uses explicitOrderKey + warning
            {
              op: "create",
              id: fallbackOrderCreateId,
              parentNodeId: null,
              afterNodeId: deletedRefId,
              explicitOrderKey: "a0",
              contentMarkdown: "Fallback orderKey item",
            },
            // 4. Delete missing/already-deleted -> idempotent skip
            { op: "delete", nodeId: deletedRefId },
            { op: "delete", nodeId: missingDeleteId },
            // 5. Collapse-only update on deleted node -> skipped (stays deleted)
            { op: "update", nodeId: deletedCollapseOnlyId, collapsed: true },
            // 6. Content edit on deleted node whose direct parent deletedParentId is ALSO deleted -> resurrects under nearest alive ancestor (parentId!)
            {
              op: "update",
              nodeId: deletedResurrectId,
              contentMarkdown: "Resurrected content edit",
            },
            // 7. Complete recurring task -> spawns next occurrence
            { op: "update", nodeId: recurringId, checked: true },
          ],
        }),
      ]),
    );

    expect(batchRes.results[0]?.status).toBe("applied");
    expect((batchRes.results[0]?.warnings?.length ?? 0) >= 4).toBe(true);

    const nodes = await instance.kernel.proseTree.listOutlineNodes(outlineId);
    const byId = new Map<string, OutlineNode>(nodes.map((n) => [n.id, n]));
    expect(byId.get(parentId)?.parentNodeId).toBeNull();
    expect(byId.get(orphanCreateId)?.parentNodeId).toBeNull();
    expect(byId.get(fallbackOrderCreateId)?.orderKey).toBe("a0");
    expect(byId.has(deletedCollapseOnlyId)).toBe(false);
    expect(byId.get(deletedResurrectId)?.deletedAt).toBeNull();
    expect(byId.get(deletedResurrectId)?.parentNodeId).toBe(parentId);
    expect(byId.get(deletedResurrectId)?.contentMarkdown).toBe("Resurrected content edit");
    expect(byId.get(recurringId)?.checked).toBe(true);

    // Unauthorized existing mirrorOfNodeId must be indistinguishable from a missing node ID
    // (no FORBIDDEN existence oracle; both apply without mirrorOfNodeId and emit the same warning shape).
    const limitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    const missingMirrorTargetId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const mirrorAttemptNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const missingAttemptNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const mirrorRes = await service.push(
      limitedToken,
      makePushRequest("cli_scoped_mirror", [
        makeEnvelope("cli_scoped_mirror", `doc:${outlineId}`, {
          op: "outline.batch",
          entityId: outlineId,
          operations: [
            {
              op: "create",
              id: mirrorAttemptNodeId,
              parentNodeId: null,
              contentMarkdown: "Node without unauthorized mirror",
              mirrorOfNodeId: secretNode.id,
            },
          ],
        }),
      ]),
    );
    const missingMirrorRes = await service.push(
      limitedToken,
      makePushRequest("cli_scoped_mirror_missing", [
        makeEnvelope("cli_scoped_mirror_missing", `doc:${outlineId}`, {
          op: "outline.batch",
          entityId: outlineId,
          operations: [
            {
              op: "create",
              id: missingAttemptNodeId,
              parentNodeId: null,
              contentMarkdown: "Node without missing mirror",
              mirrorOfNodeId: missingMirrorTargetId,
            },
          ],
        }),
      ]),
    );
    const unauthorizedResult = mirrorRes.results[0]!;
    const missingResult = missingMirrorRes.results[0]!;
    expect(unauthorizedResult.status).toBe("applied");
    expect(missingResult.status).toBe("applied");
    expect(unauthorizedResult.errorCode).toBeUndefined();
    expect(missingResult.errorCode).toBeUndefined();
    expect(unauthorizedResult.errorMessage).toBeUndefined();
    expect(missingResult.errorMessage).toBeUndefined();
    const normalizeMirrorWarnings = (
      warnings: readonly string[] | undefined,
      targetId: string,
      nodeId: string,
    ) => (warnings ?? []).map((w) => w.replaceAll(targetId, "<target>").replaceAll(nodeId, "<node>"));
    expect(
      normalizeMirrorWarnings(unauthorizedResult.warnings, secretNode.id, mirrorAttemptNodeId),
    ).toEqual(
      normalizeMirrorWarnings(missingResult.warnings, missingMirrorTargetId, missingAttemptNodeId),
    );
    expect(unauthorizedResult.warnings?.length).toBeGreaterThanOrEqual(1);
    const mirrorCreated = await instance.kernel.proseTree.getOutlineNodeById(outlineId, mirrorAttemptNodeId);
    const missingCreated = await instance.kernel.proseTree.getOutlineNodeById(outlineId, missingAttemptNodeId);
    expect(mirrorCreated?.mirrorOfNodeId).toBeNull();
    expect(missingCreated?.mirrorOfNodeId).toBeNull();

    // daily.append auto-creates Daily and appends idempotently by op.nodeId
    const dailyAppendDate = "2026-12-08";
    const dailyAppendNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dailyAppendOp: SyncMutationOp = {
      op: "daily.append",
      entityId: `daily:${dailyAppendDate}`,
      date: dailyAppendDate,
      nodeId: dailyAppendNodeId,
      input: { contentMarkdown: "Quick captured offline task", checked: false },
    };
    const append1 = await service.push(
      owner,
      makePushRequest("cli_daily", [makeEnvelope("cli_daily", `daily:${dailyAppendDate}`, dailyAppendOp)]),
    );
    const append2 = await service.push(
      owner,
      makePushRequest("cli_daily", [makeEnvelope("cli_daily", `daily:${dailyAppendDate}`, dailyAppendOp)]),
    );
    expect(append1.results[0]?.status).toBe("applied");
    expect(append2.results[0]?.status).toBe("applied");
    const targetDailyId = asDocumentId(append1.results[0]!.canonicalEntityId!);
    expect(targetDailyId).toBeDefined();
    const dailyNodes = await instance.kernel.proseTree.listOutlineNodes(targetDailyId);
    expect(dailyNodes.filter((n) => n.id === dailyAppendNodeId)).toHaveLength(1);
  });

  test("syncPermittedMirrorSiblings skips unauthorized mirror targets without leaking document or node IDs", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const limitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });

    const forbiddenDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Forbidden Mirror Host",
      contentMarkdown: "",
    });
    const forbiddenNode = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: forbiddenDoc.id,
      parentNodeId: null,
      contentMarkdown: "Original secret mirror",
    });

    const allowedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Allowed Mirror Host",
      contentMarkdown: "",
    });
    const allowedMirrorNode = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: allowedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Editable mirror copy",
      mirrorOfNodeId: forbiddenNode.id,
    });

    const res = await service.push(
      limitedToken,
      makePushRequest("cli_mirror_redact", [
        makeEnvelope("cli_mirror_redact", `doc:${allowedDoc.id}`, {
          op: "outline.batch",
          entityId: allowedDoc.id,
          operations: [
            {
              op: "update",
              nodeId: allowedMirrorNode.id,
              contentMarkdown: "Updated allowed copy",
            },
          ],
        }),
      ]),
    );

    const item = res.results[0]!;
    expect(item.status).toBe("applied");
    const warnings = item.warnings ?? [];
    expect(warnings).toEqual([]);
    for (const warning of warnings) {
      expect(warning).not.toContain(forbiddenDoc.id);
      expect(warning).not.toContain(forbiddenNode.id);
      expect(warning.toLowerCase()).not.toContain("unauthorized");
    }

    const reloadedForbidden = await instance.kernel.proseTree.getOutlineNodeById(
      forbiddenDoc.id,
      forbiddenNode.id,
    );
    expect(reloadedForbidden?.contentMarkdown).toBe("Original secret mirror");
    const reloadedAllowed = await instance.kernel.proseTree.getOutlineNodeById(
      allowedDoc.id,
      allowedMirrorNode.id,
    );
    expect(reloadedAllowed?.contentMarkdown).toBe("Updated allowed copy");
  });

  test("handles remaining Class A entities (comments, spaces, entity property schemas, templates, views, preferences isolation, single-tx PDF companion node)", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const scopedWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });

    // 1. entity_comment.create anchor check when serverDoc has moved past quote
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Comment Target",
      contentMarkdown: "Initial paragraph text",
    });
    await instance.services.document.updateDocument(owner, doc.id, {
      contentMarkdown: "Updated paragraph with surviving phrase only",
      expectedVersion: 1,
    });

    const cmtOrphanId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const cmtMatchId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const cmtReplyId = createClientDeterministicId(ID_PREFIXES.entityComment);

    const cmtRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: cmtOrphanId,
          targetType: "document",
          targetId: doc.id,
          input: {
            targetType: "document",
            targetId: doc.id,
            anchorKind: "text_quote",
            anchor: {
              quote: "Initial paragraph",
              prefixContext: "",
              suffixContext: "",
            },
            color: "amber",
            bodyMarkdown: "Stale comment",
          },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: cmtMatchId,
          targetType: "document",
          targetId: doc.id,
          input: {
            targetType: "document",
            targetId: doc.id,
            anchorKind: "text_quote",
            anchor: {
              quote: "surviving phrase",
              prefixContext: "",
              suffixContext: "",
            },
            color: "emerald",
            bodyMarkdown: "Still matches",
          },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "update",
          entityId: cmtMatchId,
          patch: { bodyMarkdown: "Patched note", status: "resolved" },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: cmtReplyId,
          targetType: "document",
          targetId: doc.id,
          input: {
            targetType: "document",
            targetId: doc.id,
            parentId: cmtMatchId,
            anchorKind: "entity",
            bodyMarkdown: "Great catch",
          },
        }),
      ]),
    );
    expect(cmtRes.results.every((r) => r.status === "applied")).toBe(true);
    const fetchedOrphan = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      cmtOrphanId,
    );
    const fetchedMatch = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      cmtMatchId,
    );
    expect(fetchedOrphan?.anchor?.anchorStatus).toBe("orphaned");
    expect(fetchedMatch?.anchor?.anchorStatus).toBe("anchored");
    expect(fetchedMatch?.bodyMarkdown).toBe("Patched note");

    // 2. entity_property_schema.upsert + space upsert/archive/delete
    const schemaClientA = createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
    const schemaClientB = createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
    const newSpaceId = createClientDeterministicId(ID_PREFIXES.space);

    const schemaRes1 = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", "topo:spaces", {
          op: "object.upsert",
          entityType: "space",
          entityId: newSpaceId,
          payload: { name: "Ephemeral Space", parentId: null },
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          op: "relation.mutate",
          relation: "entity_property_schema",
          action: "upsert",
          entityId: schemaClientA,
          entityType: "document",
          scopeType: "space",
          scopeId: newSpaceId,
          fields: [{ key: "status", label: "Status", type: "text", options: [] }],
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          op: "relation.mutate",
          relation: "entity_property_schema",
          action: "upsert",
          entityId: schemaClientB,
          entityType: "document",
          scopeType: "space",
          scopeId: newSpaceId,
          fields: [{ key: "priority", label: "Priority", type: "number", options: [] }],
        }),
      ]),
    );
    expect(schemaRes1.results.every((r) => r.status === "applied")).toBe(true);
    expect(schemaRes1.results[1]?.canonicalEntityId).toBe(schemaClientA);
    expect(schemaRes1.results[2]?.canonicalEntityId).toBe(schemaClientA);

    const spaceLifecycleRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", "topo:spaces", {
          op: "object.lifecycle",
          entityType: "space",
          entityId: newSpaceId,
          transition: "archive",
          transitionParams: { archived: true },
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          op: "object.lifecycle",
          entityType: "space",
          entityId: newSpaceId,
          transition: "delete",
        }),
      ]),
    );
    expect(spaceLifecycleRes.results.every((r) => r.status === "applied")).toBe(true);

    // 3. templates & saved views (admin only)
    const tplId = createClientDeterministicId(ID_PREFIXES.template);
    const viewId = createClientDeterministicId(ID_PREFIXES.savedView);
    const adminEntitiesRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", `tpl:${tplId}`, {
          op: "object.upsert",
          entityType: "document_template",
          entityId: tplId,
          payload: { name: "Sync Template", kind: "article", contentMarkdown: "# {{title}}" },
        }),
        makeEnvelope("cli_entities", `view:${viewId}`, {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: viewId,
          payload: { name: "Sync View", filter: { kind: "article" } },
        }),
      ]),
    );
    expect(adminEntitiesRes.results.every((r) => r.status === "applied")).toBe(true);

    // 4. preferences.patch strict principalKey isolation
    const prefOk = await service.push(
      scopedWriter,
      makePushRequest("cli_prefs", [
        makeEnvelope("cli_prefs", "prefs", {
          op: "object.patch",
          entityType: "user_preferences",
          entityId: `token:${scopedWriter.kind === "token" ? scopedWriter.tokenId : ""}`,
          patch: { reader: { paper: "sepia" } },
        }),
      ]),
    );
    expect(prefOk.results[0]?.status).toBe("applied");

    const prefCrossPrincipal = await service.push(
      scopedWriter,
      makePushRequest("cli_prefs", [
        makeEnvelope("cli_prefs", "prefs", {
          op: "object.patch",
          entityType: "user_preferences",
          entityId: `user:${owner.kind === "user" ? owner.userId : owner.actorId}`,
          patch: { layout: { workspaceCanvasWidth: "centered" } },
        }),
      ]),
    );
    expect(prefCrossPrincipal.results[0]?.status).toBe("rejected");
    expect(prefCrossPrincipal.results[0]?.errorCode).toBe("FORBIDDEN");

    // 5. pdf_annotation.upsert + companion outline_node in single transaction + pdf_annotation.delete
    const pdfDocId = createClientDeterministicId(ID_PREFIXES.document);
    await instance.kernel.proseTree.createDocument(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "outline", title: "PDF Study", contentMarkdown: "" },
      { id: pdfDocId },
    );
    const pdfAtt = await instance.kernel.blob.createAttachment(owner.workspaceId, {
      mimeType: "application/pdf",
      byteSize: 200,
      sha256: sha256Hex("pdf"),
      storageKey: "attachments/sample.pdf",
      filename: "sample.pdf",
    });
    const pdfAsset = await instance.kernel.blob.createDocumentAsset(owner.workspaceId, {
      attachmentId: pdfAtt.id,
      companionDocumentId: pdfDocId,
      assetKind: "pdf",
      pageCount: 3,
      annotations: [],
    });

    const ann1Id = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const ann1NodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const ann2Id = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const ann2NodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const pdfRes = await service.push(
      owner,
      makePushRequest("cli_pdf", [
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          op: "object.upsert",
          entityType: "document_asset",
          entityId: pdfAsset.id,
          payload: {
            annotationId: ann1Id,
            documentId: pdfDocId,
            noteNodeId: ann1NodeId,
            page: 1,
            rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
            quote: "First quote",
            color: "amber",
          },
        }),
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          op: "object.upsert",
          entityType: "document_asset",
          entityId: pdfAsset.id,
          payload: {
            annotationId: ann2Id,
            documentId: pdfDocId,
            noteNodeId: ann2NodeId,
            page: 2,
            rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.05 }],
            quote: "Second quote",
            color: "rose",
          },
        }),
        // Element-level update to ann1 must preserve ann2 and update companion outline_node idempotently
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          op: "object.upsert",
          entityType: "document_asset",
          entityId: pdfAsset.id,
          payload: {
            annotationId: ann1Id,
            documentId: pdfDocId,
            noteNodeId: ann1NodeId,
            quote: "Updated first quote",
            color: "emerald",
          },
        }),
      ]),
    );
    expect(pdfRes.results.every((r) => r.status === "applied")).toBe(true);

    const updatedAsset = await instance.kernel.blob.getDocumentAssetById(
      owner.workspaceId,
      pdfAsset.id,
    );
    expect(updatedAsset?.annotations).toHaveLength(2);
    expect(updatedAsset?.annotations.find((a) => a.id === ann1Id)?.quote).toBe("Updated first quote");
    expect(updatedAsset?.annotations.find((a) => a.id === ann2Id)?.quote).toBe("Second quote");

    const companionNode1 = await instance.kernel.proseTree.getOutlineNodeById(pdfDocId, ann1NodeId);
    expect(companionNode1?.contentMarkdown).toContain("Updated first quote");

    const pdfDelRes = await service.push(
      owner,
      makePushRequest("cli_pdf", [
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          op: "object.lifecycle",
          entityType: "document_asset",
          entityId: pdfAsset.id,
          transition: "delete",
          transitionParams: {
            annotationId: ann2Id,
            documentId: pdfDocId,
          },
        }),
      ]),
    );
    expect(pdfDelRes.results[0]?.status).toBe("applied");
    const assetAfterDel = await instance.kernel.blob.getDocumentAssetById(
      owner.workspaceId,
      pdfAsset.id,
    );
    expect(assetAfterDel?.annotations.map((a) => a.id)).toEqual([ann1Id]);

    // Cleanup comments & templates & views
    const cleanRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "delete",
          entityId: cmtReplyId,
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "delete",
          entityId: cmtMatchId,
        }),
        makeEnvelope("cli_entities", `tpl:${tplId}`, {
          op: "object.lifecycle",
          entityType: "document_template",
          entityId: tplId,
          transition: "delete",
        }),
        makeEnvelope("cli_entities", `view:${viewId}`, {
          op: "object.lifecycle",
          entityType: "saved_view",
          entityId: viewId,
          transition: "delete",
        }),
      ]),
    );
    expect(cleanRes.results.every((r) => r.status === "applied")).toBe(true);
  });

  test("enforces ScopeGuard write/append/soft_delete/admin permissions across all mutations without blocking other authorized items", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();

    const researchDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Allowed Scope Doc",
      contentMarkdown: "Allowed body",
      tags: ["allowed-tag"],
    });
    const inboxDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Forbidden Space Doc",
      contentMarkdown: "Secret body",
      tags: ["allowed-tag"],
    });

    const restrictedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["document", "entity_comment", "space"],
      tagAllowlist: ["allowed-tag"],
      denyHardDelete: true,
    });
    const readOnlyToken = makeScopedPrincipal(
      { permission: "read", spaceIds: "*" },
      { tokenId: "tok_readonly" },
    );

    const newSpaceId = createClientDeterministicId(ID_PREFIXES.space);
    const tplId = createClientDeterministicId(ID_PREFIXES.template);

    const res = await service.push(
      restrictedToken,
      makePushRequest("cli_scope", [
        // Forbidden: wrong space
        makeEnvelope("cli_scope", `doc:${inboxDoc.id}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: inboxDoc.id,
          transition: "trash",
        }),
        // Forbidden: removing allowlisted tag violates scope
        makeEnvelope("cli_scope", `doc:${researchDoc.id}`, {
          op: "object.patch",
          entityType: "document",
          entityId: researchDoc.id,
          patch: { removeTags: ["allowed-tag"] },
        }),
        // Forbidden: root space creation outside whitelist
        makeEnvelope("cli_scope", "topo:spaces", {
          op: "object.upsert",
          entityType: "space",
          entityId: newSpaceId,
          payload: { name: "Unauthorized Space", parentId: null },
        }),
        // Forbidden: admin-only template
        makeEnvelope("cli_scope", `tpl:${tplId}`, {
          op: "object.upsert",
          entityType: "document_template",
          entityId: tplId,
          payload: { name: "No Admin", kind: "article", contentMarkdown: "hi" },
        }),
        // Allowed: updating researchDoc within scope succeeds in the same batch!
        makeEnvelope("cli_scope", `doc:${researchDoc.id}`, {
          op: "prose.patch",
          documentId: researchDoc.id,
          baseVersion: 1,
          baseContentSha256: sha256Hex("Allowed body"),
          contentMarkdown: "Updated inside scope",
          contentSha256: sha256Hex("Updated inside scope"),
          referencedAttachmentIds: [],
        }),
      ]),
    );

    expect(res.results[0]?.status).toBe("rejected");
    expect(res.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(res.results[1]?.status).toBe("rejected");
    expect(res.results[1]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[2]?.status).toBe("rejected");
    expect(res.results[2]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[3]?.status).toBe("rejected");
    expect(res.results[3]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[4]?.status).toBe("applied");

    // Read-only token rejected on document.restore and entity_comment.create
    const roRes = await service.push(
      readOnlyToken,
      makePushRequest("cli_ro", [
        makeEnvelope("cli_ro", `doc:${researchDoc.id}`, {
          op: "object.lifecycle",
          entityType: "document",
          entityId: researchDoc.id,
          transition: "restore",
        }),
        makeEnvelope("cli_ro", `doc:${researchDoc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: createClientDeterministicId(ID_PREFIXES.entityComment),
          targetType: "document",
          targetId: researchDoc.id,
          input: {
            targetType: "document",
            targetId: researchDoc.id,
            anchorKind: "text_quote",
            anchor: { quote: "Updated", prefixContext: "", suffixContext: "" },
            color: "amber",
            bodyMarkdown: "",
          },
        }),
      ]),
    );
    expect(roRes.results.every((r) => r.status === "rejected" && r.errorCode === "FORBIDDEN")).toBe(
      true,
    );
  });

  test("idempotency cache is principal/scope-bound (#18) and never caches conflict outcomes (#1)", async () => {
    const { service } = await setupSyncPushHarness();
    const tokenResearch = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      { tokenId: "tok_sync_cache_a" },
    );
    const tokenInbox = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
      { tokenId: "tok_sync_cache_b" },
    );

    const sharedClientId = "cli_shared_cache_test";
    const sharedMutationId = "mut_shared_cache_test";
    const docAId = createClientDeterministicId(ID_PREFIXES.document);
    const docBId = createClientDeterministicId(ID_PREFIXES.document);

    // Token A creates a secret doc in research
    const resA = await service.push(
      tokenResearch,
      makePushRequest(sharedClientId, [
        {
          ...makeEnvelope(sharedClientId, `doc:${docAId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: docAId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Secret Research Doc",
              contentMarkdown: "# Secret\nTop secret body",
              tags: [],
              pinned: false,
            },
          }),
          mutationId: sharedMutationId,
        },
      ]),
    );
    expect(resA.results[0]?.status).toBe("applied");

    // Token B sends the exact same clientId + mutationId targeting research -> MUST be rejected, never replaying Token A's doc!
    const resB = await service.push(
      tokenInbox,
      makePushRequest(sharedClientId, [
        {
          ...makeEnvelope(sharedClientId, `doc:${docBId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: docBId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Unauthorized Probe",
              contentMarkdown: "probe",
              tags: [],
              pinned: false,
            },
          }),
          mutationId: sharedMutationId,
        },
      ]),
    );
    expect(resB.results[0]?.status).toBe("rejected");
    expect(resB.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(resB.results[0]?.idempotentReplay).toBeUndefined();
    expect(JSON.stringify(resB)).not.toContain(docAId);
    expect(JSON.stringify(resB)).not.toContain("Top secret body");

    // #1: Conflict outcomes are NEVER cached in sync_applied_mutations, so re-pushing after resolution applies cleanly
    const v2Res = await service.push(
      tokenResearch,
      makePushRequest("cli_remote_peer", [
        makeEnvelope("cli_remote_peer", `doc:${docAId}`, {
          op: "prose.patch",
          documentId: docAId,
          baseVersion: 1,
          baseContentSha256: sha256Hex("# Secret\nTop secret body"),
          contentMarkdown: "SERVER-V2\n",
          contentSha256: sha256Hex("SERVER-V2\n"),
          referencedAttachmentIds: [],
        }),
      ]),
    );
    expect(v2Res.results[0]?.status).toBe("applied");

    const conflictMutId = "mut_conflict_repush_check";
    const conflictRes = await service.push(
      tokenResearch,
      makePushRequest("cli_local_peer", [
        {
          ...makeEnvelope("cli_local_peer", `doc:${docAId}`, {
            op: "prose.patch",
            documentId: docAId,
            baseVersion: 1,
            baseContentSha256: sha256Hex("# Secret\nTop secret body"),
            contentMarkdown: "LOCAL-STALE\n",
            contentSha256: sha256Hex("LOCAL-STALE\n"),
            referencedAttachmentIds: [],
          }),
          mutationId: conflictMutId,
        },
      ]),
    );
    expect(conflictRes.results[0]?.status).toBe("conflict");

    // Even if a legacy client re-pushes with the same mutationId and updated baseVersion=2, it MUST apply (not replay stale conflict)
    const resolvedRes = await service.push(
      tokenResearch,
      makePushRequest("cli_local_peer", [
        {
          ...makeEnvelope("cli_local_peer", `doc:${docAId}`, {
            op: "prose.patch",
            documentId: docAId,
            baseVersion: 2,
            baseContentSha256: sha256Hex("SERVER-V2\n"),
            contentMarkdown: "RESOLVED-MANUAL-MERGE\n",
            contentSha256: sha256Hex("RESOLVED-MANUAL-MERGE\n"),
            referencedAttachmentIds: [],
          }),
          mutationId: conflictMutId,
        },
      ]),
    );
    expect(resolvedRes.results[0]?.status).toBe("applied");
    expect(resolvedRes.results[0]?.newVersion).toBe(3);
  });

  test("allocates offline task sequenceNumbers & taskKeys (assignedFields) and enforces atomic groupId transaction rollback", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();

    const projectId = createClientDeterministicId(ID_PREFIXES.project);
    const milestoneId = createClientDeterministicId(ID_PREFIXES.projectMilestone);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const workRes = await service.push(
      owner,
      makePushRequest("cli_v2_work", [
        {
          ...makeEnvelope("cli_v2_work", `prj:${projectId}`, {
            op: "object.upsert",
            entityType: "project",
            entityId: projectId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Kernel V2 Sync Project",
              slug: "kernel-v2-sync-project",
              keyPrefix: "KVS",
            },
          }),
          groupId: "grp_create_work_1",
        },
        {
          ...makeEnvelope("cli_v2_work", `prj:${projectId}`, {
            op: "object.upsert",
            entityType: "project_milestone",
            entityId: milestoneId,
            payload: { projectId, name: "Milestone 1" },
          }),
          groupId: "grp_create_work_1",
        },
        {
          ...makeEnvelope("cli_v2_work", `prj:${projectId}`, {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              projectId,
              milestoneId,
              title: "Allocated offline task",
            },
          }),
          groupId: "grp_create_work_1",
        },
      ]),
    );
    expect(workRes.results.every((r) => r.status === "applied")).toBe(true);
    const assigned = workRes.results[2]?.assignedFields as {
      readonly sequenceNumber?: number;
      readonly taskKey?: string;
    };
    expect(typeof assigned?.sequenceNumber).toBe("number");
    expect(assigned?.taskKey).toBe(`KVS-${assigned?.sequenceNumber}`);
    const savedTask = await instance.kernel.work.getTaskById(owner.workspaceId, taskId);
    expect(savedTask?.taskKey).toBe(assigned?.taskKey);

    // Atomic groupId rollback: 1st op succeeds in-tx, 2nd op fails -> 1st op MUST roll back cleanly!
    const rollbackDocId = createClientDeterministicId(ID_PREFIXES.document);
    const rollbackTaskId = createClientDeterministicId(ID_PREFIXES.task);
    const rollbackRes = await service.push(
      owner,
      makePushRequest("cli_v2_work", [
        {
          ...makeEnvelope("cli_v2_work", "grp:rollback", {
            op: "object.upsert",
            entityType: "document",
            entityId: rollbackDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Should Roll Back",
              contentMarkdown: "atomic",
              tags: [],
              pinned: false,
            },
          }),
          groupId: "grp_rollback_test",
        },
        {
          ...makeEnvelope("cli_v2_work", "grp:rollback", {
            op: "object.upsert",
            entityType: "task",
            entityId: rollbackTaskId,
            payload: {
              spaceId: asSpaceId("spc_does_not_exist"),
              title: "Triggers Rollback",
            },
          }),
          groupId: "grp_rollback_test",
        },
      ]),
    );
    expect(rollbackRes.results.every((r) => r.status === "rejected")).toBe(true);
    const leakedDoc = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, rollbackDocId);
    expect(leakedDoc).toBeNull();
    expect(asProjectId(projectId)).toBe(projectId);
    expect(asTaskId(taskId)).toBe(taskId);
    expect(asEntityCommentId(createClientDeterministicId(ID_PREFIXES.entityComment))).toBeDefined();
  });

  async function postHttpSyncPush(
    baseUrl: string,
    token: string,
    clientId: string,
    mutations: readonly SyncMutationEnvelope[],
  ): Promise<SyncPushResponse> {
    const res = await fetch(`${baseUrl}/api/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(makePushRequest(clientId, mutations)),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as SyncPushResponse;
  }

  test("[P0-1 / Probe 2A] rejects cross-project milestone upsert/delete IDOR with NOT_FOUND and keeps victim milestone intact", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-p0-1-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const prjPub = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Public Project",
    });
    const prjSec = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      name: "Secret Project",
    });
    const msSec = await instance.services.project.createMilestone(owner, prjSec.id, {
      name: "Secret Milestone",
    });
    const { rawToken: pubTok } = await adminSdk.tokens.create({
      name: "probe-2a-pub",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
    });

    const pushRes = await postHttpSyncPush(baseUrl, pubTok, "cli_probe_2a", [
      makeEnvelope("cli_probe_2a", `prj:${prjPub.id}`, {
        op: "object.upsert",
        entityType: "project_milestone",
        entityId: msSec.id,
        payload: { projectId: prjPub.id, name: "Hijacked Name" },
      }),
      makeEnvelope("cli_probe_2a", `prj:${prjPub.id}`, {
        op: "object.lifecycle",
        entityType: "project_milestone",
        entityId: msSec.id,
        transition: "delete",
        transitionParams: { projectId: prjPub.id },
      }),
    ]);

    expect(pushRes.results[0]?.status).toBe("rejected");
    expect(pushRes.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(pushRes.results[1]?.status).toBe("rejected");
    expect(pushRes.results[1]?.errorCode).toBe("NOT_FOUND");
    const intact = await instance.kernel.work.getMilestoneById(owner.workspaceId, msSec.id);
    expect(intact?.name).toBe("Secret Milestone");
    expect(intact?.version).toBe(1);
  });

  async function seedProbe2bAttachments(
    instance: Awaited<ReturnType<typeof startTestServer>>["instance"],
  ) {
    const owner = makeOwnerPrincipal();
    const docPub = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Pub Doc",
      contentMarkdown: "pub",
    });
    const docSec = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Sec Doc",
      contentMarkdown: "sec",
    });
    const taskSec = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Sec Task",
    });
    const prjSec = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      name: "Sec Project",
    });
    const attDocSec = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docSec.id, role: "inline" },
      filename: "doc-secret.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const attTaskSec = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "task", entityId: taskSec.id, role: "inline" },
      filename: "task-secret.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const attPrjSec = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "project", entityId: prjSec.id, role: "inline" },
      filename: "prj-secret.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    return {
      docPubId: docPub.id,
      attDocSecId: attDocSec.attachment.id,
      attTaskSecId: attTaskSec.attachment.id,
      attPrjSecId: attPrjSec.attachment.id,
    };
  }

  test("[P0-2 / Probe 2B] blocks cross-space attachment theft from hidden docs and tasks via bind_entity and referencedAttachmentIds", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-p0-2-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const fixture = await seedProbe2bAttachments(instance);
    const { rawToken: pubTok } = await adminSdk.tokens.create({
      name: "probe-2b-pub",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
    });

    const attMissingId = createClientDeterministicId(ID_PREFIXES.attachment);
    const stolenBind = await postHttpSyncPush(baseUrl, pubTok, "cli_probe_2b", [
      makeEnvelope("cli_probe_2b", `doc:${fixture.docPubId}`, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        blobId: fixture.attDocSecId,
        targetType: "document",
        targetId: fixture.docPubId,
        role: "inline",
      }),
      makeEnvelope("cli_probe_2b", `doc:${fixture.docPubId}`, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        blobId: fixture.attTaskSecId,
        targetType: "document",
        targetId: fixture.docPubId,
        role: "inline",
      }),
      makeEnvelope("cli_probe_2b", `doc:${fixture.docPubId}`, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        blobId: fixture.attPrjSecId,
        targetType: "document",
        targetId: fixture.docPubId,
        role: "inline",
      }),
      makeEnvelope("cli_probe_2b", "doc:steal1", {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Steal Doc Att",
          contentMarkdown: "x",
          tags: [],
          pinned: false,
          referencedAttachmentIds: [fixture.attDocSecId],
        },
      }),
      makeEnvelope("cli_probe_2b", "doc:steal2", {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Steal Task Att",
          contentMarkdown: "x",
          tags: [],
          pinned: false,
          referencedAttachmentIds: [fixture.attTaskSecId],
        },
      }),
      makeEnvelope("cli_probe_2b", "doc:missing", {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Missing Att",
          contentMarkdown: "x",
          tags: [],
          pinned: false,
          referencedAttachmentIds: [attMissingId],
        },
      }),
    ]);

    expect(stolenBind.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(stolenBind.results[1]?.errorCode).toBe("NOT_FOUND");
    expect(stolenBind.results[2]?.errorCode).toBe("NOT_FOUND");
    expect(stolenBind.results[3]?.status).toBe("applied");
    expect(stolenBind.results[4]?.status).toBe("applied");
    expect(stolenBind.results[5]?.status).toBe("applied");

    for (const attId of [fixture.attDocSecId, fixture.attTaskSecId, fixture.attPrjSecId]) {
      const bindings = await instance.kernel.blob.listBindingsForAttachment(asWorkspaceId("ws_default"), attId);
      expect(bindings.some((b) => b.spaceId === DEFAULT_SPACE_IDS.research)).toBe(false);
      const dl = await fetch(`${baseUrl}/api/v1/attachments/${attId}/download`, {
        headers: { authorization: `Bearer ${pubTok}` },
      });
      expect(dl.status).toBe(404);
    }
  });

  test("[R2 P0-1] blocks orphan/previously-hidden-unbound attachment hijacking, enforces referencedAttachmentIds scope, and preserves self-orphan binding", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-r2-p0-1-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const docPub = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Pub Target Doc",
      contentMarkdown: "pub",
    });
    const docSec = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Sec Source Doc",
      contentMarkdown: "sec",
    });

    const { rawToken: pubTok } = await adminSdk.tokens.create({
      name: "r2-p01-pub",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
    });
    const { rawToken: secTok } = await adminSdk.tokens.create({
      name: "r2-p01-sec",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.inbox] },
    });
    const { rawToken: spaceDocOnlyTok } = await adminSdk.tokens.create({
      name: "r2-p01-doc-only",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["space", "document"] },
    });

    const secSdk = createInkadeClient({ baseUrl, token: secTok });
    const pubSdk = createInkadeClient({ baseUrl, token: pubTok });

    const attOrphanAdmin = (await instance.services.attachment.uploadAttachment(owner, {
      filename: "admin-orphan.bin",
      mimeType: "application/octet-stream",
      bytes: new TextEncoder().encode("SECRET_ORPHAN_ADMIN_888"),
    })).attachment;
    const attOrphanSecTok = (await secSdk.attachments.upload({
      filename: "sectok-orphan.bin",
      mimeType: "application/octet-stream",
      data: new TextEncoder().encode("SECRET_ORPHAN_SECTOK_111"),
    })).attachment;
    const attUnboundFromSec = (await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docSec.id, role: "inline" },
      filename: "sec-unbound.bin",
      mimeType: "application/octet-stream",
      bytes: new TextEncoder().encode("SECRET_UNBOUND_FROM_SEC_999"),
    })).attachment;
    await instance.services.attachment.unbindFromEntity(owner, attUnboundFromSec.id, {
      entityType: "document",
      entityId: docSec.id,
    });
    const attDocSec = (await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docSec.id, role: "inline" },
      filename: "sec-bound.bin",
      mimeType: "application/octet-stream",
      bytes: new TextEncoder().encode("SECRET_BOUND_DOC_777"),
    })).attachment;
    const attOrphanPub = (await pubSdk.attachments.upload({
      filename: "pub-orphan.bin",
      mimeType: "application/octet-stream",
      data: new TextEncoder().encode("PUB_OWN_ORPHAN_222"),
    })).attachment;
    const attMissingId = createClientDeterministicId(ID_PREFIXES.attachment);

    // 1. spaceDocOnlyTok with referencedAttachmentIds fails with FORBIDDEN
    const docOnlyPush = await postHttpSyncPush(baseUrl, spaceDocOnlyTok, "cli_r2_doc_only", [
      makeEnvelope("cli_r2_doc_only", "doc:only", {
        op: "object.upsert",
        entityType: "document",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "No Att Perm",
          contentMarkdown: "x",
          tags: [],
          pinned: false,
          referencedAttachmentIds: [attOrphanPub.id],
        },
      }),
    ]);
    expect(docOnlyPush.results[0]?.status).toBe("rejected");
    expect(docOnlyPush.results[0]?.errorCode).toBe("FORBIDDEN");

    // 2. REST bind + Sync object_blob.bind reject all 4 foreign/unbound-from-hidden attachments with 404/NOT_FOUND
    const foreignAttIds = [attOrphanAdmin.id, attOrphanSecTok.id, attUnboundFromSec.id, attDocSec.id];
    for (const attId of foreignAttIds) {
      const restBind = await fetch(`${baseUrl}/api/v1/attachments/${attId}/bind`, {
        method: "POST",
        headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
        body: JSON.stringify({ entityType: "document", entityId: docPub.id, role: "inline" }),
      });
      expect(restBind.status).toBe(404);

      const syncBind = await postHttpSyncPush(baseUrl, pubTok, `cli_r2_bind_${attId}`, [
        makeEnvelope(`cli_r2_bind_${attId}`, `doc:${docPub.id}`, {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
          blobId: attId,
          targetType: "document",
          targetId: docPub.id,
          role: "inline",
        }),
      ]);
      expect(syncBind.results[0]?.status).toBe("rejected");
      expect(syncBind.results[0]?.errorCode).toBe("NOT_FOUND");
    }

    // 3. document upsert(referencedAttachmentIds) is 100% isomorphic between attDocSec/foreign orphans and attMissingId
    const refIdsToTest = [...foreignAttIds, attMissingId];
    const refRes = await postHttpSyncPush(
      baseUrl,
      pubTok,
      "cli_r2_ref_oracle",
      refIdsToTest.map((attId, idx) =>
        makeEnvelope("cli_r2_ref_oracle", `doc:ref_${idx}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: createClientDeterministicId(ID_PREFIXES.document),
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: `Ref ${idx}`,
            contentMarkdown: "x",
            tags: [],
            pinned: false,
            referencedAttachmentIds: [attId],
          },
        }),
      ),
    );
    expect(refRes.results.every((r) => r.status === "applied")).toBe(true);
    for (const attId of foreignAttIds) {
      const activeBindings = await instance.kernel.blob.listBindingsForAttachment(owner.workspaceId, attId);
      expect(activeBindings.some((b) => b.spaceId === DEFAULT_SPACE_IDS.research)).toBe(false);
      const dl = await fetch(`${baseUrl}/api/v1/attachments/${attId}/download`, {
        headers: { authorization: `Bearer ${pubTok}` },
      });
      expect(dl.status).toBe(404);
    }

    // 4. pubTok CAN bind & download its own uploaded orphan via REST bind and referencedAttachmentIds
    const ownDocId = createClientDeterministicId(ID_PREFIXES.document);
    const ownRefRes = await postHttpSyncPush(baseUrl, pubTok, "cli_r2_own_ref", [
      makeEnvelope("cli_r2_own_ref", `doc:${ownDocId}`, {
        op: "object.upsert",
        entityType: "document",
        entityId: ownDocId,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Own Orphan Ref",
          contentMarkdown: "ok",
          tags: [],
          pinned: false,
          referencedAttachmentIds: [attOrphanPub.id],
        },
      }),
    ]);
    expect(ownRefRes.results[0]?.status).toBe("applied");
    const ownDl = await fetch(`${baseUrl}/api/v1/attachments/${attOrphanPub.id}/download`, {
      headers: { authorization: `Bearer ${pubTok}` },
    });
    expect(ownDl.status).toBe(200);
    expect(await ownDl.text()).toBe("PUB_OWN_ORPHAN_222");

    const attOrphanPub2 = (await pubSdk.attachments.upload({
      filename: "pub-orphan-2.bin",
      mimeType: "application/octet-stream",
      data: new TextEncoder().encode("PUB_OWN_ORPHAN_333"),
    })).attachment;
    const ownRestBind = await fetch(`${baseUrl}/api/v1/attachments/${attOrphanPub2.id}/bind`, {
      method: "POST",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ entityType: "document", entityId: docPub.id, role: "inline" }),
    });
    expect(ownRestBind.status).toBe(200);

    // 5. Idempotent upload retry with a foreign orphan attachment ID + matching SHA-256 fails closed with 409 CONFLICT
    const adminOrphanBytes = new TextEncoder().encode("SECRET_ORPHAN_ADMIN_888");
    const retrySteal = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
      body: JSON.stringify({
        id: attOrphanAdmin.id,
        sha256: sha256Hex(adminOrphanBytes),
        filename: "stolen.bin",
        mimeType: "application/octet-stream",
        contentBase64: Buffer.from(adminOrphanBytes).toString("base64"),
      }),
    });
    expect(retrySteal.status).toBe(409);
  });

  test("[R2 P1-1] closes Sync Push task.update(statusId) spaceId leak and 8 write/delete existence oracles", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-r2-p1-1-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const docPub = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Pub PDF Companion",
      contentMarkdown: "",
    });
    const docSec = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Sec PDF Companion",
      contentMarkdown: "",
    });
    const prjPub = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Pub Prj",
    });
    const prjSec = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      name: "Sec Prj",
    });
    const msSec = await instance.services.project.createMilestone(owner, prjSec.id, { name: "Sec MS" });
    const taskPub = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Pub Task",
    });
    const taskSec = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Sec Task",
    });
    const wfsSec = await instance.kernel.work.createWorkflowState(owner.workspaceId, {
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.inbox,
      name: "Hidden Sec State",
      category: "started",
      position: 51,
    });
    const cmtSec = await instance.kernel.object.createComment(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      targetType: "document",
      targetId: docSec.id,
      anchorKind: "entity",
      bodyMarkdown: "Secret comment",
      authorType: "human",
      authorId: owner.actorId,
      authorName: "Owner",
    });
    const lnkSec = await instance.kernel.object.createLink(owner.workspaceId, {
      srcType: "document",
      srcId: docSec.id,
      srcSpaceId: DEFAULT_SPACE_IDS.inbox,
      dstType: "document",
      dstId: docSec.id,
      dstSpaceId: DEFAULT_SPACE_IDS.inbox,
      relationKind: "relates_to",
    });
    const epsSecId = createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      id: epsSecId,
      spaceId: DEFAULT_SPACE_IDS.inbox,
      entityType: "document",
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.inbox,
      fields: [{ key: "sec_field", label: "Sec Field", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
    });
    const secPdfAtt = await instance.kernel.blob.createAttachment(owner.workspaceId, {
      filename: "sec-pdf.pdf",
      mimeType: "application/pdf",
      byteSize: 4,
      sha256: sha256Hex("secpdf"),
      storageKey: "sec-pdf.pdf",
    });
    const secAnnId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const assetSec = await instance.kernel.blob.createDocumentAsset(owner.workspaceId, {
      attachmentId: secPdfAtt.id,
      companionDocumentId: docSec.id,
      assetKind: "pdf",
      pageCount: 1,
      annotations: [{
        id: secAnnId,
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
        quote: "Sec Quote",
        color: "amber",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }],
    });

    const { rawToken: pubTok } = await adminSdk.tokens.create({
      name: "r2-p11-pub",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: true },
    });

    const missingWfs = createClientDeterministicId(ID_PREFIXES.workflowState);
    const missingTask = createClientDeterministicId(ID_PREFIXES.task);
    const missingPrj = createClientDeterministicId(ID_PREFIXES.project);
    const missingMs = createClientDeterministicId(ID_PREFIXES.projectMilestone);
    const missingCmt = createClientDeterministicId(ID_PREFIXES.entityComment);
    const missingLnk = createClientDeterministicId(ID_PREFIXES.link);
    const missingEps = createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
    const missingAst = createClientDeterministicId(ID_PREFIXES.documentAsset);

    const oraclePush = await postHttpSyncPush(baseUrl, pubTok, "cli_r2_p11", [
      makeEnvelope("cli_r2_p11", `task:${taskPub.id}`, { op: "object.patch", entityType: "task", entityId: taskPub.id, patch: { statusId: wfsSec.id } }),
      makeEnvelope("cli_r2_p11", `task:${taskPub.id}`, { op: "object.patch", entityType: "task", entityId: taskPub.id, patch: { statusId: missingWfs } }),
      makeEnvelope("cli_r2_p11", "task:new1", { op: "object.upsert", entityType: "task", entityId: createClientDeterministicId(ID_PREFIXES.task), payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "A", statusId: wfsSec.id } }),
      makeEnvelope("cli_r2_p11", "task:new2", { op: "object.upsert", entityType: "task", entityId: createClientDeterministicId(ID_PREFIXES.task), payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "B", statusId: missingWfs } }),
      makeEnvelope("cli_r2_p11", `task:${taskSec.id}`, { op: "object.lifecycle", entityType: "task", entityId: taskSec.id, transition: "delete" }),
      makeEnvelope("cli_r2_p11", `task:${missingTask}`, { op: "object.lifecycle", entityType: "task", entityId: missingTask, transition: "delete" }),
      makeEnvelope("cli_r2_p11", `task:${taskSec.id}`, { op: "object.lifecycle", entityType: "task", entityId: taskSec.id, transition: "hard_delete" }),
      makeEnvelope("cli_r2_p11", `task:${missingTask}`, { op: "object.lifecycle", entityType: "task", entityId: missingTask, transition: "hard_delete" }),
      makeEnvelope("cli_r2_p11", `prj:${prjSec.id}`, { op: "object.lifecycle", entityType: "project", entityId: prjSec.id, transition: "delete" }),
      makeEnvelope("cli_r2_p11", `prj:${missingPrj}`, { op: "object.lifecycle", entityType: "project", entityId: missingPrj, transition: "delete" }),
      makeEnvelope("cli_r2_p11", `prj:${prjPub.id}`, { op: "object.lifecycle", entityType: "project_milestone", entityId: msSec.id, transition: "delete", transitionParams: { projectId: prjPub.id } }),
      makeEnvelope("cli_r2_p11", `prj:${prjPub.id}`, { op: "object.lifecycle", entityType: "project_milestone", entityId: missingMs, transition: "delete", transitionParams: { projectId: prjPub.id } }),
      makeEnvelope("cli_r2_p11", `cmt:${cmtSec.id}`, { op: "relation.mutate", relation: "entity_comment", action: "delete", entityId: cmtSec.id }),
      makeEnvelope("cli_r2_p11", `cmt:${missingCmt}`, { op: "relation.mutate", relation: "entity_comment", action: "delete", entityId: missingCmt }),
      makeEnvelope("cli_r2_p11", `lnk:${lnkSec.id}`, { op: "relation.mutate", relation: "entity_link", action: "delete", entityId: lnkSec.id }),
      makeEnvelope("cli_r2_p11", `lnk:${missingLnk}`, { op: "relation.mutate", relation: "entity_link", action: "delete", entityId: missingLnk }),
      makeEnvelope("cli_r2_p11", `eps:${epsSecId}`, { op: "relation.mutate", relation: "entity_property_schema", action: "delete", entityId: epsSecId }),
      makeEnvelope("cli_r2_p11", `eps:${missingEps}`, { op: "relation.mutate", relation: "entity_property_schema", action: "delete", entityId: missingEps }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetSec.id,
        payload: {
          annotationId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
          documentId: docPub.id,
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }],
          quote: "x",
        },
      }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: missingAst,
        payload: {
          annotationId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
          documentId: docPub.id,
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }],
          quote: "x",
        },
      }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: assetSec.id,
        transition: "delete",
        transitionParams: {
          annotationId: secAnnId,
          documentId: docPub.id,
        },
      }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: missingAst,
        transition: "delete",
        transitionParams: {
          annotationId: secAnnId,
          documentId: docPub.id,
        },
      }),
    ]);

    for (let i = 0; i < oraclePush.results.length; i += 2) {
      const hiddenRes = oraclePush.results[i]!;
      const missingRes = oraclePush.results[i + 1]!;
      expect(hiddenRes.status).toBe("rejected");
      expect(missingRes.status).toBe("rejected");
      expect(hiddenRes.errorCode).toBe(missingRes.errorCode);
      expect(hiddenRes.errorMessage ?? "").not.toContain(DEFAULT_SPACE_IDS.inbox);
      expect(hiddenRes.errorMessage ?? "").not.toContain(docSec.id);
      if (hiddenRes.entityId !== prjSec.id) {
        expect(hiddenRes.errorMessage ?? "").not.toContain(prjSec.id);
      }
    }
    expect(oraclePush.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[2]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[4]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[6]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[8]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[10]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[12]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[14]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[16]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[18]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[20]?.errorCode).toBe("NOT_FOUND");

    // Admin with spaceIds: [research] and denyHardDelete: false also sees identical NOT_FOUND for taskSec vs missingTask on hard_delete
    const { rawToken: pubAdminTok } = await adminSdk.tokens.create({
      name: "r2-p11-pub-admin",
      scope: { permission: "admin", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: false },
    });
    const hardAdminRes = await postHttpSyncPush(baseUrl, pubAdminTok, "cli_r2_p11_admin", [
      makeEnvelope("cli_r2_p11_admin", `task:${taskSec.id}`, { op: "object.lifecycle", entityType: "task", entityId: taskSec.id, transition: "hard_delete" }),
      makeEnvelope("cli_r2_p11_admin", `task:${missingTask}`, { op: "object.lifecycle", entityType: "task", entityId: missingTask, transition: "hard_delete" }),
    ]);
    expect(hardAdminRes.results.map((r) => r.errorCode)).toEqual(["NOT_FOUND", "NOT_FOUND"]);

    // Token with allowedEntityTypes: ["document"] cannot probe existence of visible tasks/projects/comments/links/assets via delete/upsert
    const { rawToken: docOnlyTok } = await adminSdk.tokens.create({
      name: "r2-p11-doc-only",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["document"] },
    });
    const pubPdfAtt = await instance.kernel.blob.createAttachment(owner.workspaceId, {
      filename: "pub-pdf.pdf",
      mimeType: "application/pdf",
      byteSize: 4,
      sha256: sha256Hex("pubpdf"),
      storageKey: "pub-pdf.pdf",
    });
    const pubAnnId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const assetPub = await instance.kernel.blob.createDocumentAsset(owner.workspaceId, {
      attachmentId: pubPdfAtt.id,
      companionDocumentId: docPub.id,
      assetKind: "pdf",
      pageCount: 1,
      annotations: [{
        id: pubAnnId,
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
        quote: "Pub Quote",
        color: "amber",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }],
    });
    const docOnlyRes = await postHttpSyncPush(baseUrl, docOnlyTok, "cli_r2_p11_doconly", [
      makeEnvelope("cli_r2_p11_doconly", `task:${taskPub.id}`, { op: "object.lifecycle", entityType: "task", entityId: taskPub.id, transition: "delete" }),
      makeEnvelope("cli_r2_p11_doconly", `prj:${prjPub.id}`, { op: "object.lifecycle", entityType: "project", entityId: prjPub.id, transition: "delete" }),
      makeEnvelope("cli_r2_p11_doconly", `doc:${docPub.id}`, {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetPub.id,
        payload: {
          annotationId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
          documentId: docPub.id,
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }],
          quote: "x",
        },
      }),
      makeEnvelope("cli_r2_p11_doconly", `doc:${docPub.id}`, {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: assetPub.id,
        transition: "delete",
        transitionParams: {
          annotationId: pubAnnId,
          documentId: docPub.id,
        },
      }),
    ]);
    expect(docOnlyRes.results.map((r) => r.errorCode)).toEqual([
      "NOT_FOUND",
      "NOT_FOUND",
      "NOT_FOUND",
      "NOT_FOUND",
    ]);
  });

  test("[P1-10 / Probe 2C] collapses unseen sync targets to NOT_FOUND while keeping FORBIDDEN for visible read-only targets", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-p1-10-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const docPub = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Visible Pub",
      tags: ["pub"],
      contentMarkdown: "pub",
    });
    const docSec = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Hidden Sec",
      tags: ["sec"],
      contentMarkdown: "sec",
    });
    const wfsSec = await instance.kernel.work.createWorkflowState(owner.workspaceId, {
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.inbox,
      name: "Secret State",
      category: "started",
      position: 50,
    });
    const { rawToken: pubTok } = await adminSdk.tokens.create({
      name: "probe-2c-pub",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["pub"] },
    });
    const { rawToken: roTok } = await adminSdk.tokens.create({
      name: "probe-2c-ro",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research], tagAllowlist: ["pub"] },
    });

    const missingDocId = createClientDeterministicId(ID_PREFIXES.document);
    const missingWfsId = createClientDeterministicId(ID_PREFIXES.workflowState);
    const missingFallbackId = createClientDeterministicId(ID_PREFIXES.workflowState);
    const oracleRes = await postHttpSyncPush(baseUrl, pubTok, "cli_probe_2c", [
      makeEnvelope("cli_probe_2c", `doc:${docSec.id}`, {
        op: "object.patch",
        entityType: "document",
        entityId: docSec.id,
        patch: { title: "Probe" },
      }),
      makeEnvelope("cli_probe_2c", `doc:${missingDocId}`, {
        op: "object.patch",
        entityType: "document",
        entityId: missingDocId,
        patch: { title: "Probe" },
      }),
      makeEnvelope("cli_probe_2c", `wfs:${wfsSec.id}`, {
        op: "object.lifecycle",
        entityType: "workflow_state",
        entityId: wfsSec.id,
        transition: "delete",
        transitionParams: { fallbackStateId: missingFallbackId },
      }),
      makeEnvelope("cli_probe_2c", `wfs:${missingWfsId}`, {
        op: "object.lifecycle",
        entityType: "workflow_state",
        entityId: missingWfsId,
        transition: "delete",
        transitionParams: { fallbackStateId: missingFallbackId },
      }),
    ]);

    expect(oracleRes.results.map((r) => r.errorCode)).toEqual([
      "NOT_FOUND",
      "NOT_FOUND",
      "NOT_FOUND",
      "NOT_FOUND",
    ]);

    const roRes = await postHttpSyncPush(baseUrl, roTok, "cli_probe_2c_ro", [
      makeEnvelope("cli_probe_2c_ro", `doc:${docPub.id}`, {
        op: "object.patch",
        entityType: "document",
        entityId: docPub.id,
        patch: { title: "RO Blocked" },
      }),
    ]);
    expect(roRes.results[0]?.status).toBe("rejected");
    expect(roRes.results[0]?.errorCode).toBe("FORBIDDEN");
  });

  test("[P1-9 / Probe 7 Sync] attachment.unbind_entity checks attachment_meta write scope and purges att:* FTS entries", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-p1-9-sync-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const docPub = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "FTS Unbind Target",
      contentMarkdown: "base",
    });
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docPub.id, role: "inline" },
      filename: "notes.txt",
      mimeType: "text/plain",
      extractedText: "syncUnbindGhostKeywordOmega99",
      bytes: TINY_PNG_BYTES,
    });
    expect(await instance.services.search.search(owner, { q: "syncUnbindGhostKeywordOmega99" })).toHaveLength(1);

    const { rawToken: docOnlyTok } = await adminSdk.tokens.create({
      name: "probe-7-doc-only",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["document"] },
    });
    const { rawToken: fullTok } = await adminSdk.tokens.create({
      name: "probe-7-full",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["*"] },
    });

    const deniedRes = await postHttpSyncPush(baseUrl, docOnlyTok, "cli_probe_7_deny", [
      makeEnvelope("cli_probe_7_deny", `doc:${docPub.id}`, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "unbind",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        blobId: uploaded.attachment.id,
        targetType: "document",
        targetId: docPub.id,
      }),
    ]);
    expect(deniedRes.results[0]?.status).toBe("rejected");
    expect(deniedRes.results[0]?.errorCode).toBe("NOT_FOUND");

    const okRes = await postHttpSyncPush(baseUrl, fullTok, "cli_probe_7_ok", [
      makeEnvelope("cli_probe_7_ok", `doc:${docPub.id}`, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "unbind",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        blobId: uploaded.attachment.id,
        targetType: "document",
        targetId: docPub.id,
      }),
    ]);
    expect(okRes.results[0]?.status).toBe("applied");
    expect(await instance.services.search.search(owner, { q: "syncUnbindGhostKeywordOmega99" })).toHaveLength(0);
  });

  test("[R2 P1-2] direct services.syncPush.push (without HTTP router) purges att:* FTS entries on object_blob.unbind", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-r2-p1-2-direct-", inMemory: true });
    const owner = makeOwnerPrincipal();

    const docPub = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Direct Sync Service Unbind",
      contentMarkdown: "base",
    });
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: docPub.id, role: "inline" },
      filename: "direct.txt",
      mimeType: "text/plain",
      extractedText: "directServiceUnbindNeedle449",
      bytes: TINY_PNG_BYTES,
    });
    const hitsBefore = await instance.services.search.search(owner, { q: "directServiceUnbindNeedle449" });
    expect(hitsBefore).toHaveLength(1);

    const pushRes = await instance.services.syncPush.push(
      owner,
      makePushRequest("cli_r2_direct_svc", [
        makeEnvelope("cli_r2_direct_svc", `doc:${docPub.id}`, {
          op: "relation.mutate",
          relation: "object_blob",
          action: "unbind",
          entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
          blobId: uploaded.attachment.id,
          targetType: "document",
          targetId: docPub.id,
        }),
      ]),
    );
    expect(pushRes.results[0]?.status).toBe("applied");

    const hitsAfter = await instance.services.search.search(owner, { q: "directServiceUnbindNeedle449" });
    expect(hitsAfter).toHaveLength(0);
  });

  test("[W3D P0-1] object.lifecycle(project, delete | hard_delete) rejects write and admin+denyHardDelete tokens fail-closed without deleting project or milestones", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-w3d-p0-1-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const project = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Protected Project P0-1",
    });
    const milestone = await instance.services.project.createMilestone(owner, project.id, {
      name: "Surviving Milestone",
    });

    const { rawToken: writeDefaultTok } = await adminSdk.tokens.create({
      name: "w3d-p0-1-write-default",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["*"] },
    });
    const { rawToken: writeNoDenyFlagTok } = await adminSdk.tokens.create({
      name: "w3d-p0-1-write-nondeny",
      scope: {
        permission: "write",
        denyHardDelete: false,
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["*"],
      },
    });
    const { rawToken: adminNoHardDeleteTok } = await adminSdk.tokens.create({
      name: "w3d-p0-1-admin-no-hard-delete",
      scope: {
        permission: "admin",
        denyHardDelete: true,
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["*"],
      },
    });

    for (const transition of ["delete", "hard_delete"] as const) {
      const writeDefaultRes = await postHttpSyncPush(baseUrl, writeDefaultTok, `cli_p0_1_wd_${transition}`, [
        makeEnvelope(`cli_p0_1_wd_${transition}`, `prj:${project.id}`, {
          op: "object.lifecycle",
          entityType: "project",
          entityId: project.id,
          transition,
        }),
      ]);
      expect(writeDefaultRes.results[0]?.status).toBe("rejected");
      expect(writeDefaultRes.results[0]?.errorCode).toBe("HARD_DELETE_BLOCKED");

      const writeRes = await postHttpSyncPush(baseUrl, writeNoDenyFlagTok, `cli_p0_1_w_${transition}`, [
        makeEnvelope(`cli_p0_1_w_${transition}`, `prj:${project.id}`, {
          op: "object.lifecycle",
          entityType: "project",
          entityId: project.id,
          transition,
        }),
      ]);
      expect(writeRes.results[0]?.status).toBe("rejected");
      expect(writeRes.results[0]?.errorCode).toBe("FORBIDDEN");

      const denyRes = await postHttpSyncPush(baseUrl, adminNoHardDeleteTok, `cli_p0_1_d_${transition}`, [
        makeEnvelope(`cli_p0_1_d_${transition}`, `prj:${project.id}`, {
          op: "object.lifecycle",
          entityType: "project",
          entityId: project.id,
          transition,
        }),
      ]);
      expect(denyRes.results[0]?.status).toBe("rejected");
      expect(denyRes.results[0]?.errorCode).toBe("HARD_DELETE_BLOCKED");
    }

    const survivingProject = await instance.services.project.getProject(owner, project.id);
    expect(survivingProject.id).toBe(project.id);
    expect(survivingProject.name).toBe("Protected Project P0-1");
    const survivingMilestones = await instance.services.project.listMilestones(owner, project.id);
    expect(survivingMilestones.map((m) => m.id)).toEqual([milestone.id]);
  });

  test("rejects missing space on task upsert/patch, masks out-of-scope milestone project, and restores trashed vs live tasks accurately", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-task-sync-edges-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_task_edges";

    const inboxProj = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      name: "Inbox Edge Project",
    });
    const inboxMilestone = await instance.services.project.createMilestone(owner, inboxProj.id, {
      name: "Inbox Milestone",
    });
    const { rawToken: researchTok } = await adminSdk.tokens.create({
      name: "research-task-edges",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["*"] },
    });

    // Missing space on object.upsert (task) reports NOT_FOUND for missing spaceId.
    const badCreateSpace = await instance.services.syncPush.push(owner, {
      clientId,
      mutations: [
        makeEnvelope(clientId, "tsk:bad_create_space", {
          op: "object.upsert",
          entityType: "task",
          entityId: createClientDeterministicId(ID_PREFIXES.task),
          payload: { spaceId: asSpaceId("spc_missing_create_sync"), title: "Bad space" },
        }),
      ],
    });
    expect(badCreateSpace.results[0]?.status).toBe("rejected");
    expect(badCreateSpace.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(badCreateSpace.results[0]?.errorMessage).toContain('Space "spc_missing_create_sync" not found');

    // Out-of-scope milestone hides underlying cross-project detail behind milestone NOT_FOUND.
    const hiddenMsRes = await postHttpSyncPush(baseUrl, researchTok, "cli_res_ms", [
      makeEnvelope("cli_res_ms", "tsk:hidden_ms", {
        op: "object.upsert",
        entityType: "task",
        entityId: createClientDeterministicId(ID_PREFIXES.task),
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          projectId: (await instance.services.project.createProject(owner, {
            spaceId: DEFAULT_SPACE_IDS.research,
            name: "Research Edge Project",
          })).id,
          milestoneId: inboxMilestone.id,
          title: "Cross-space milestone probe",
        },
      }),
    ]);
    expect(hiddenMsRes.results[0]?.status).toBe("rejected");
    expect(hiddenMsRes.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(hiddenMsRes.results[0]?.errorMessage).toContain(inboxMilestone.id);

    // Create task, test bad space patch, trash, restore (trashedAt cleared), and idempotent restore on live task.
    const taskId = createClientDeterministicId(ID_PREFIXES.task);
    await instance.services.syncPush.push(owner, {
      clientId,
      mutations: [
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: taskId,
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Lifecycle task" },
        }),
      ],
    });

    const badPatchSpace = await instance.services.syncPush.push(owner, {
      clientId,
      mutations: [
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.patch",
          entityType: "task",
          entityId: taskId,
          patch: { spaceId: asSpaceId("spc_missing_patch_sync") },
        }),
      ],
    });
    expect(badPatchSpace.results[0]?.status).toBe("rejected");
    expect(badPatchSpace.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(badPatchSpace.results[0]?.errorMessage).toContain('Space "spc_missing_patch_sync" not found');

    const trashRes = await instance.services.syncPush.push(owner, {
      clientId,
      mutations: [
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.lifecycle",
          entityType: "task",
          entityId: taskId,
          transition: "trash",
        }),
      ],
    });
    expect(trashRes.results[0]?.status).toBe("applied");

    const restoreTrashedRes = await instance.services.syncPush.push(owner, {
      clientId,
      mutations: [
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.lifecycle",
          entityType: "task",
          entityId: taskId,
          transition: "restore",
        }),
      ],
    });
    expect(restoreTrashedRes.results[0]?.status).toBe("applied");
    expect((await instance.services.task.getTask(owner, taskId)).trashedAt).toBeNull();
    const versionAfterRestore = (await instance.services.task.getTask(owner, taskId)).version;

    const restoreLiveRes = await instance.services.syncPush.push(owner, {
      clientId,
      mutations: [
        makeEnvelope(clientId, `task:${taskId}`, {
          op: "object.lifecycle",
          entityType: "task",
          entityId: taskId,
          transition: "restore",
        }),
      ],
    });
    expect(restoreLiveRes.results[0]?.status).toBe("applied");
    expect(restoreLiveRes.results[0]?.newVersion).toBe(versionAfterRestore);
  });

  test("outline.batch create with mirrorOfNodeId inherits mirror source embeddedEntity when omitted", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror Embed Parity",
      contentMarkdown: "",
    });
    const embeddedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Embedded Target",
      contentMarkdown: "hello",
    });
    const sourceNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const mirrorNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const res = await service.push(
      owner,
      makePushRequest("cli_mirror_embed", [
        makeEnvelope("cli_mirror_embed", `doc:${doc.id}`, {
          op: "outline.batch",
          entityId: doc.id,
          operations: [
            {
              op: "create",
              id: sourceNodeId,
              parentNodeId: null,
              contentMarkdown: "Source with embed",
              embeddedEntity: { entityType: "document", entityId: embeddedDoc.id },
            },
            {
              op: "create",
              id: mirrorNodeId,
              parentNodeId: null,
              contentMarkdown: "Mirror without explicit embed",
              mirrorOfNodeId: sourceNodeId,
            },
          ],
        }),
      ]),
    );
    expect(res.results[0]?.status).toBe("applied");
    const mirrorNode = await instance.kernel.proseTree.getOutlineNodeById(doc.id, mirrorNodeId);
    expect(mirrorNode?.mirrorOfNodeId).toBe(sourceNodeId);
    expect(mirrorNode?.embeddedEntity).toEqual({ entityType: "document", entityId: embeddedDoc.id });
  });
});

describe("sync-push-comments-links & sync-push-outline-ops direct invariants", () => {
  test("comment create/update/delete enforces author info, fallback binding visibility, deleted-id reuse, parent validation, text_quote anchor status, bridgeSession wake, and version/resolvedByType", async () => {
    const { instance } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const tokenWriter = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
      { workspaceId: wsId, tokenId: "tok_cmt_author" },
    );
    const hiddenSpace = await instance.kernel.workspaceAuth.createSpace(wsId, { name: "Hidden Bind" });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Comment Direct Doc",
      contentMarkdown: "alpha beta gamma quote target delta",
    });
    const otherDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Other Comment Doc",
      contentMarkdown: "other",
    });
    const task = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Task Anchor Target",
      parseQuickSyntax: false,
    });
    const depsNoSvc = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
    };

    // 1. Author info: owner -> human/owner_authored, token -> agent/agent_authored.
    const cOwnerId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const cOwnerRes = await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cOwnerId,
      targetType: "document",
      targetId: doc.id,
      input: {
        targetType: "document",
        targetId: doc.id,
        anchorKind: "text_quote",
        anchor: { quote: "quote target" },
        bodyMarkdown: "owner quote",
      },
    });
    expect(cOwnerRes.status).toBe("applied");
    const cOwnerRow = await instance.kernel.object.getCommentById(wsId, cOwnerId);
    expect(cOwnerRow?.authorType).toBe("human");
    expect(cOwnerRow?.trustTier).toBe("owner_authored");
    expect(cOwnerRow?.anchor?.anchorStatus).toBe("anchored");

    const cAgentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await handleCommentLinkSyncOp(depsNoSvc, tokenWriter, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cAgentId,
      targetType: "document",
      targetId: doc.id,
      input: {
        targetType: "document",
        targetId: doc.id,
        anchorKind: "text_quote",
        anchor: { quote: "missing quote xyz" },
        bodyMarkdown: "agent orphaned quote",
      },
    });
    const cAgentRow = await instance.kernel.object.getCommentById(wsId, cAgentId);
    expect(cAgentRow?.authorType).toBe("agent");
    expect(cAgentRow?.trustTier).toBe("agent_authored");
    expect(cAgentRow?.authorName).toBe(tokenWriter.kind === "token" ? tokenWriter.tokenName : "");
    expect(cAgentRow?.anchor?.anchorStatus).toBe("orphaned");

    // Non-document text_quote anchor skips document anchor matching.
    const cTaskQuoteId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cTaskQuoteId,
      targetType: "task",
      targetId: task.id,
      input: {
        targetType: "task",
        targetId: task.id,
        anchorKind: "text_quote",
        anchor: { quote: "task quote" },
        bodyMarkdown: "task comment",
      },
    });
    expect((await instance.kernel.object.getCommentById(wsId, cTaskQuoteId))?.anchor?.anchorStatus).toBeUndefined();

    // 2. Fallback tryResolveCommentBindingId clears released, failed/canceled/expired, and out-of-scope bindings; keeps active in-scope binding.
    const activeBinding = await instance.kernel.object.upsertThreadBinding(wsId, {
      adeKind: "codex",
      externalThreadId: "thr_cmt_active",
      title: "Active",
      status: "running",
      target: { entityType: "document", entityId: doc.id },
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const failedBinding = await instance.kernel.object.upsertThreadBinding(wsId, {
      adeKind: "codex",
      externalThreadId: "thr_cmt_failed",
      title: "Failed",
      status: "failed",
      target: { entityType: "document", entityId: doc.id },
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const hiddenBinding = await instance.kernel.object.upsertThreadBinding(wsId, {
      adeKind: "codex",
      externalThreadId: "thr_cmt_hidden",
      title: "Hidden",
      status: "running",
      target: { entityType: "document", entityId: otherDoc.id },
      spaceId: hiddenSpace.id,
    });
    const releasedBinding = await instance.kernel.object.upsertThreadBinding(wsId, {
      adeKind: "codex",
      externalThreadId: "thr_cmt_released",
      title: "Released",
      status: "running",
      target: { entityType: "document", entityId: doc.id },
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    await instance.kernel.object.releaseThreadBinding(wsId, releasedBinding.id);

    for (const [label, bId, expected] of [
      ["active", activeBinding.id, activeBinding.id],
      ["failed", failedBinding.id, null],
      ["hidden", hiddenBinding.id, null],
      ["released", releasedBinding.id, null],
    ] as const) {
      const cid = createClientDeterministicId(ID_PREFIXES.entityComment);
      await handleCommentLinkSyncOp(depsNoSvc, tokenWriter, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: cid,
        targetType: "document",
        targetId: doc.id,
        input: {
          targetType: "document",
          targetId: doc.id,
          anchorKind: "entity",
          bodyMarkdown: `bind ${label}`,
          bindingId: bId,
        },
      });
      expect((await instance.kernel.object.getCommentById(wsId, cid))?.bindingId ?? null).toBe(expected);
    }

    // 3. Soft-deleted comment ID can be re-created instead of returning idempotent mutated=false.
    const cReusedId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cReusedId,
      targetType: "document",
      targetId: doc.id,
      input: { targetType: "document", targetId: doc.id, anchorKind: "entity", bodyMarkdown: "v1" },
    });
    const idemRes = await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cReusedId,
      targetType: "document",
      targetId: doc.id,
      input: { targetType: "document", targetId: doc.id, anchorKind: "entity", bodyMarkdown: "v1" },
    });
    expect(idemRes.mutated).toBe(false);
    await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "delete",
      entityId: cReusedId,
    });
    const recreatedId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: recreatedId,
      targetType: "document",
      targetId: doc.id,
      input: { targetType: "document", targetId: doc.id, anchorKind: "entity", bodyMarkdown: "temp" },
    });
    // Deleted parent, missing parent, and cross-target parent all reject NOT_FOUND.
    const otherCommentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: otherCommentId,
      targetType: "document",
      targetId: otherDoc.id,
      input: { targetType: "document", targetId: otherDoc.id, anchorKind: "entity", bodyMarkdown: "other" },
    });
    for (const badParent of [
      createClientDeterministicId(ID_PREFIXES.entityComment),
      cReusedId,
      otherCommentId,
    ]) {
      await expectReject(
        handleCommentLinkSyncOp(depsNoSvc, owner, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: createClientDeterministicId(ID_PREFIXES.entityComment),
          targetType: "document",
          targetId: doc.id,
          input: { targetType: "document", targetId: doc.id, anchorKind: "entity", bodyMarkdown: "child", parentId: badParent },
        }),
        { code: "NOT_FOUND" },
      );
    }

    // 4. entityCommentService wake dispatch triggers when only bridgeSessionId is provided.
    let wakeDispatched = 0;
    const depsWithWake = {
      ...depsNoSvc,
      entityCommentService: {
        tryResolveActiveBinding: () => Promise.resolve(null),
        dispatchMentionWakeForSyncedComment: (_p: unknown, comment: Parameters<typeof instance.kernel.object.getCommentById>[1] extends never ? never : unknown) => {
          wakeDispatched += 1;
          return Promise.resolve(comment as never);
        },
      } as never,
    };
    await handleCommentLinkSyncOp(depsWithWake, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: createClientDeterministicId(ID_PREFIXES.entityComment),
      targetType: "document",
      targetId: doc.id,
      input: {
        targetType: "document",
        targetId: doc.id,
        anchorKind: "entity",
        bodyMarkdown: "@agent hello",
        bridgeSessionId: asBridgeSessionId("bgs_session_1"),
      },
    });
    expect(wakeDispatched).toBe(1);

    // 5. Comment update maps top-level expectedVersion and toggles resolvedByType for resolved/open.
    const resolveRes = await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: cOwnerId,
      expectedVersion: 1,
      patch: { status: "resolved" },
    });
    expect(resolveRes.status).toBe("applied");
    expect((await instance.kernel.object.getCommentById(wsId, cOwnerId))?.resolvedByType).toBe("human");

    const reopenRes = await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: cOwnerId,
      expectedVersion: 2,
      patch: { status: "open" },
    });
    expect(reopenRes.status).toBe("applied");
    expect((await instance.kernel.object.getCommentById(wsId, cOwnerId))?.resolvedByType).toBeNull();

    await expectReject(
      handleCommentLinkSyncOp(depsNoSvc, owner, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "update",
        entityId: cOwnerId,
        expectedVersion: 1,
        patch: { bodyMarkdown: "stale" },
      }),
      { code: "VERSION_CONFLICT" },
    );

    // 6. Entity link update maps top-level expectedVersion and updates/clears dstSpaceId.
    const linkId = createClientDeterministicId(ID_PREFIXES.link);
    await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: linkId,
      input: {
        srcType: "document",
        srcId: doc.id,
        dstType: "document",
        dstId: otherDoc.id,
        relationKind: "wikilink",
      },
    });
    const linkCleared = await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: linkId,
      expectedVersion: 1,
      patch: { dstId: null },
    });
    expect(linkCleared.status).toBe("applied");
    expect((await instance.kernel.object.getLinkById(wsId, linkId))?.dstSpaceId).toBeNull();

    const linkRestored = await handleCommentLinkSyncOp(depsNoSvc, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: linkId,
      expectedVersion: 2,
      patch: { dstId: otherDoc.id },
    });
    expect(linkRestored.status).toBe("applied");
    expect((await instance.kernel.object.getLinkById(wsId, linkId))?.dstSpaceId).toBe(otherDoc.spaceId);

    await expectReject(
      handleCommentLinkSyncOp(depsNoSvc, owner, {
        op: "relation.mutate",
        relation: "entity_link",
        action: "update",
        entityId: linkId,
        expectedVersion: 1,
        patch: { dstId: otherDoc.id },
      }),
      { code: "VERSION_CONFLICT" },
    );
  });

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

  test("outline-ops handles substantive resurrection (checked/mirrorOfNodeId), cross-doc mirror embed inheritance, move/delete guards, orderKey, unchanged short-circuit, and note/mirror updates", async () => {
    const { instance } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const deps = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
    };
    const spaces = await instance.kernel.workspaceAuth.listSpaces(wsId, { includeArchived: true });
    const docA = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Ops A",
      contentMarkdown: "",
    });
    const docB = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Ops B",
      contentMarkdown: "",
    });
    const embeddedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Embedded For Mirror",
      contentMarkdown: "body",
    });

    const nodeMapA = await loadDocumentNodeMap(instance.kernel, docA.id);
    const nodeMapB = await loadDocumentNodeMap(instance.kernel, docB.id);
    const warnings: string[] = [];

    // Create source node with embeddedEntity in docA and a plain node without embeddedEntity.
    const srcNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const plainNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const targetParentId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    expect(
      await executeOutlineCreateOp(
        deps,
        owner,
        docA.id,
        spaces,
        {
          op: "create",
          id: srcNodeId,
          parentNodeId: null,
          contentMarkdown: "Source A",
          embeddedEntity: { entityType: "document", entityId: embeddedDoc.id },
        },
        warnings,
        nodeMapA,
        docA.spaceId,
      ),
    ).toBe(true);
    await executeOutlineCreateOp(
      deps,
      owner,
      docA.id,
      spaces,
      { op: "create", id: plainNodeId, parentNodeId: null, contentMarkdown: "Plain A" },
      warnings,
      nodeMapA,
      docA.spaceId,
    );
    await executeOutlineCreateOp(
      deps,
      owner,
      docA.id,
      spaces,
      { op: "create", id: targetParentId, parentNodeId: null, contentMarkdown: "Parent A" },
      warnings,
      nodeMapA,
      docA.spaceId,
    );

    // Cross-document mirror in docB inherits embeddedEntity from DB lookup when mirrorSource is absent from nodeMapB.
    const crossMirrorId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await executeOutlineCreateOp(
      deps,
      owner,
      docB.id,
      spaces,
      { op: "create", id: crossMirrorId, parentNodeId: null, contentMarkdown: "Cross Mirror", mirrorOfNodeId: srcNodeId },
      warnings,
      nodeMapB,
      docB.spaceId,
    );
    expect(nodeMapB.get(crossMirrorId)?.embeddedEntity).toEqual({
      entityType: "document",
      entityId: embeddedDoc.id,
    });

    // Mirror of plain node (embeddedEntity === null) stays without embeddedEntity.
    const plainMirrorId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await executeOutlineCreateOp(
      deps,
      owner,
      docB.id,
      spaces,
      { op: "create", id: plainMirrorId, parentNodeId: null, contentMarkdown: "Plain Mirror", mirrorOfNodeId: plainNodeId },
      warnings,
      nodeMapB,
      docB.spaceId,
    );
    expect(nodeMapB.get(plainMirrorId)?.embeddedEntity ?? null).toBeNull();

    // Update unchanged short-circuit when omitted fields are undefined.
    expect(
      await executeOutlineUpdateOp(
        deps,
        owner,
        docA,
        spaces,
        { op: "update", nodeId: plainNodeId, contentMarkdown: "Plain A" },
        warnings,
        nodeMapA,
        docA.spaceId,
      ),
    ).toBe(false);

    // Update noteMarkdown & mirrorOfNodeId explicitly; omitting preserves them.
    expect(
      await executeOutlineUpdateOp(
        deps,
        owner,
        docA,
        spaces,
        { op: "update", nodeId: plainNodeId, noteMarkdown: "New note", mirrorOfNodeId: srcNodeId },
        warnings,
        nodeMapA,
        docA.spaceId,
      ),
    ).toBe(true);
    expect(nodeMapA.get(plainNodeId)?.noteMarkdown).toBe("New note");
    expect(nodeMapA.get(plainNodeId)?.mirrorOfNodeId).toBe(srcNodeId);

    // Move with explicit orderKey succeeds; move under soft-deleted parent warns and attaches to root.
    expect(
      await executeOutlineMoveOp(
        deps,
        owner,
        docA.id,
        { op: "move", nodeId: plainNodeId, parentNodeId: targetParentId, orderKey: "a5" },
        warnings,
        nodeMapA,
      ),
    ).toBe(true);
    expect(nodeMapA.get(plainNodeId)?.parentNodeId).toBe(targetParentId);
    expect(nodeMapA.get(plainNodeId)?.orderKey).toBe("a5");

    expect(
      await executeOutlineMoveOp(
        deps,
        owner,
        docA.id,
        { op: "move", nodeId: plainNodeId, parentNodeId: null },
        warnings,
        nodeMapA,
      ),
    ).toBe(true);
    expect(nodeMapA.get(plainNodeId)?.parentNodeId).toBeNull();

    // Delete live node returns true; moving or collapse-only updating deleted node returns false.
    expect(
      await executeOutlineDeleteOp(deps, owner, docA.id, { op: "delete", nodeId: targetParentId }, nodeMapA),
    ).toBe(true);
    expect(
      await executeOutlineMoveOp(
        deps,
        owner,
        docA.id,
        { op: "move", nodeId: targetParentId, parentNodeId: null },
        warnings,
        nodeMapA,
      ),
    ).toBe(false);
    const warnsBefore = warnings.length;
    expect(
      await executeOutlineMoveOp(
        deps,
        owner,
        docA.id,
        { op: "move", nodeId: plainNodeId, parentNodeId: targetParentId },
        warnings,
        nodeMapA,
      ),
    ).toBe(true);
    expect(warnings.slice(warnsBefore).some((w) => w.includes("missing or deleted"))).toBe(true);
    expect(nodeMapA.get(plainNodeId)?.parentNodeId).toBeNull();
    expect(
      await executeOutlineUpdateOp(
        deps,
        owner,
        docA,
        spaces,
        { op: "update", nodeId: targetParentId, collapsed: true },
        warnings,
        nodeMapA,
        docA.spaceId,
      ),
    ).toBe(false);

    // Substantive update with only `checked` resurrects deleted node.
    expect(
      await executeOutlineUpdateOp(
        deps,
        owner,
        docA,
        spaces,
        { op: "update", nodeId: targetParentId, checked: true },
        warnings,
        nodeMapA,
        docA.spaceId,
      ),
    ).toBe(true);
    expect(nodeMapA.get(targetParentId)?.deletedAt).toBeNull();
    expect(nodeMapA.get(targetParentId)?.checked).toBe(true);

    // Substantive update with only `mirrorOfNodeId` resurrects deleted node.
    expect(
      await executeOutlineDeleteOp(deps, owner, docA.id, { op: "delete", nodeId: targetParentId }, nodeMapA),
    ).toBe(true);
    expect(
      await executeOutlineUpdateOp(
        deps,
        owner,
        docA,
        spaces,
        { op: "update", nodeId: targetParentId, mirrorOfNodeId: srcNodeId },
        warnings,
        nodeMapA,
        docA.spaceId,
      ),
    ).toBe(true);
    expect(nodeMapA.get(targetParentId)?.deletedAt).toBeNull();
    expect(nodeMapA.get(targetParentId)?.mirrorOfNodeId).toBe(srcNodeId);
  });

  test("C-P1-40: entity_link.create converges server-derived lnk_w_* slots in place without duplicates", async () => {
    const { instance } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const deps = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
    };

    const target = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Slot Target",
      contentMarkdown: "target body",
    });
    const otherTarget = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Other Target",
      contentMarkdown: "other body",
    });
    const src = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Slot Source",
      contentMarkdown: "First [[Slot Target]] and second [[Slot Target]] and [[Other Target]]",
    });

    // Preserve a manual non-wikilink-prefixed link pointing to the same target.
    const manualId = createClientDeterministicId(ID_PREFIXES.link);
    await instance.kernel.object.createLink(wsId, {
      id: manualId,
      srcType: "document",
      srcId: src.id,
      srcSpaceId: src.spaceId,
      dstType: "document",
      dstId: target.id,
      dstSpaceId: target.spaceId,
      dstUnresolvedKey: "Slot Target",
      relationKind: "wikilink",
      anchor: { anchorText: "manual", contextSnippet: "manual ctx" },
    });
    const relatesId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("relates_keep").slice(0, 20)}`);
    await instance.kernel.object.createLink(wsId, {
      id: relatesId,
      srcType: "document",
      srcId: src.id,
      srcSpaceId: src.spaceId,
      dstType: "document",
      dstId: target.id,
      dstSpaceId: target.spaceId,
      dstUnresolvedKey: "Slot Target",
      relationKind: "relates_to",
    });

    const initialDerived = (await instance.kernel.object.listOutgoingLinks(wsId, "document", src.id))
      .filter((row) => row.relationKind === "wikilink" && row.id.startsWith(`${ID_PREFIXES.link}_w_`));
    const slotTargetDerived = initialDerived.filter((row) => row.dstId === target.id);
    const otherTargetDerived = initialDerived.filter((row) => row.dstId === otherTarget.id);
    expect(slotTargetDerived).toHaveLength(2);
    expect(otherTargetDerived).toHaveLength(1);

    // 1. Incoming non-lnk_w_* wikilink and lnk_w_* relates_to MUST NOT replace server-derived lnk_w_* rows.
    const secondDerived = slotTargetDerived[1]!;
    const firstDerived = slotTargetDerived[0]!;
    const manualSameTargetId = createClientDeterministicId(ID_PREFIXES.link);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: manualSameTargetId,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: target.id,
        dstUnresolvedKey: "Slot Target",
        relationKind: "wikilink",
        anchor: secondDerived.anchor ?? undefined,
      },
    });
    expect(await instance.kernel.object.getLinkById(wsId, secondDerived.id)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, firstDerived.id)).not.toBeNull();

    const relatesPrefixedId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("relates_prefixed_keep").slice(0, 20)}`);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: relatesPrefixedId,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: target.id,
        dstUnresolvedKey: "Slot Target",
        relationKind: "relates_to",
      },
    });
    expect(await instance.kernel.object.getLinkById(wsId, secondDerived.id)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, firstDerived.id)).not.toBeNull();

    // 2. Incoming edited lnk_w_* with exact anchor (reversed key order!) matching the SECOND derived slot replaces ONLY that slot.
    const clientOldSecondId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("client_old_second").slice(0, 20)}`);
    const reversedSecondAnchor = secondDerived.anchor
      ? {
          contextSnippet: secondDerived.anchor.contextSnippet,
          anchorText: secondDerived.anchor.anchorText,
          headingPath: "Extra",
        }
      : undefined;
    const resSecond = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientOldSecondId,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: target.id,
        dstUnresolvedKey: "Slot Target",
        relationKind: "wikilink",
        anchor: reversedSecondAnchor,
      },
    });
    expect(resSecond.status).toBe("applied");
    expect(resSecond.canonicalEntityId).toBe(clientOldSecondId);
    expect(await instance.kernel.object.getLinkById(wsId, secondDerived.id)).toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, firstDerived.id)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, manualId)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, relatesId)).not.toBeNull();

    // 2. Incoming edited lnk_w_* with a different (non-canonical/partial) anchor replaces the FIRST derived slot
    //    and never touches the already-converged clientOldSecondId row.
    const clientOldFirstId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("client_old_first").slice(0, 20)}`);
    const resFirst = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientOldFirstId,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: target.id,
        dstUnresolvedKey: "Slot Target",
        relationKind: "wikilink",
        anchor: { anchorText: "Edited" },
      },
    });
    expect(resFirst.status).toBe("applied");
    expect(resFirst.canonicalEntityId).toBe(clientOldFirstId);
    expect(await instance.kernel.object.getLinkById(wsId, firstDerived.id)).toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, clientOldSecondId)).not.toBeNull();

    // 3. Incoming lnk_w_* matched solely by dstId (no dstUnresolvedKey, no anchor) replaces otherTargetDerived.
    const clientOldOtherId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("client_old_other").slice(0, 20)}`);
    const resOther = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientOldOtherId,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: otherTarget.id,
        relationKind: "wikilink",
      },
    });
    expect(resOther.status).toBe("applied");
    expect(resOther.canonicalEntityId).toBe(clientOldOtherId);
    expect(await instance.kernel.object.getLinkById(wsId, otherTargetDerived[0]!.id)).toBeNull();

    // 4. Non-matching target creates a fresh row without deleting any existing converged/manual links.
    const clientFreshId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("client_fresh_unresolved").slice(0, 20)}`);
    const resFresh = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientFreshId,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstUnresolvedKey: "Non Existent Target",
        relationKind: "wikilink",
      },
    });
    expect(resFresh.status).toBe("applied");
    expect(await instance.kernel.object.getLinkById(wsId, clientOldFirstId)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, clientOldSecondId)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, clientOldOtherId)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, clientFreshId)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, manualId)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, relatesId)).not.toBeNull();

    // 5. Creating an outgoing non-lnk_w_* row with empty dstUnresolvedKey must not be treated as server-derived.
    const nonDerivedManualId = createClientDeterministicId(ID_PREFIXES.link);
    await instance.kernel.object.createLink(wsId, {
      id: nonDerivedManualId,
      srcType: "document",
      srcId: src.id,
      srcSpaceId: src.spaceId,
      dstType: "document",
      dstId: target.id,
      dstSpaceId: target.spaceId,
      relationKind: "wikilink",
    });
    const clientUnrelatedToManual = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("client_no_clobber").slice(0, 20)}`);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientUnrelatedToManual,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: target.id,
        relationKind: "wikilink",
      },
    });
    expect(await instance.kernel.object.getLinkById(wsId, nonDerivedManualId)).not.toBeNull();

    // 6. A lnk_w_* row with empty dstUnresolvedKey is never treated as server-derived either.
    const emptyKeyDerivedLikeId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("empty_key_keep").slice(0, 20)}`);
    await instance.kernel.object.createLink(wsId, {
      id: emptyKeyDerivedLikeId,
      srcType: "document",
      srcId: src.id,
      srcSpaceId: src.spaceId,
      dstType: "document",
      dstId: target.id,
      dstSpaceId: target.spaceId,
      relationKind: "wikilink",
    });
    const clientAfterEmptyKey = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("client_after_empty_key").slice(0, 20)}`);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientAfterEmptyKey,
      input: {
        srcType: "document",
        srcId: src.id,
        dstType: "document",
        dstId: target.id,
        relationKind: "wikilink",
      },
    });
    expect(await instance.kernel.object.getLinkById(wsId, emptyKeyDerivedLikeId)).not.toBeNull();

    // 7. Patch expectedVersion wins over top-level expectedVersion and omitting dstId preserves dstSpaceId.
    const linkUpdatedNoDst = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: clientOldSecondId,
      expectedVersion: 99,
      patch: { expectedVersion: 1, relationKind: "relates_to" },
    });
    expect(linkUpdatedNoDst.status).toBe("applied");
    expect((await instance.kernel.object.getLinkById(wsId, clientOldSecondId))?.dstSpaceId).toBe(target.spaceId);

    const cPatchId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: cPatchId,
      targetType: "document",
      targetId: src.id,
      spaceId: src.spaceId,
      input: { targetType: "document", targetId: src.id, bodyMarkdown: "v1" },
    });
    const cPatchRes = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: cPatchId,
      expectedVersion: 99,
      patch: { expectedVersion: 1, bodyMarkdown: "v2" },
    });
    expect(cPatchRes.status).toBe("applied");

    // 8. Unresolved wikilink (dstId: null) converges strictly via dstUnresolvedKey without clobbering unrelated unresolved rows.
    const unresolvedSrc = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Unresolved Slot Source",
      contentMarkdown: "Pending [[Future A]] and [[Future B]]",
    });
    const unresolvedDerived = (await instance.kernel.object.listOutgoingLinks(wsId, "document", unresolvedSrc.id))
      .filter((row) => row.relationKind === "wikilink" && row.id.startsWith(`${ID_PREFIXES.link}_w_`));
    const futureA = unresolvedDerived.find((r) => r.dstUnresolvedKey === "Future A")!;
    const futureB = unresolvedDerived.find((r) => r.dstUnresolvedKey === "Future B")!;
    expect(futureA.dstId).toBeNull();
    expect(futureB.dstId).toBeNull();

    // Unrelated wikilink with dstUnresolvedKey "Future C" and omitted dstId must NOT clobber Future A or Future B.
    const futureCId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("future_c").slice(0, 20)}`);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: futureCId,
      input: {
        srcType: "document",
        srcId: unresolvedSrc.id,
        dstType: "document",
        dstUnresolvedKey: "Future C",
        relationKind: "wikilink",
      },
    });
    expect(await instance.kernel.object.getLinkById(wsId, futureA.id)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, futureB.id)).not.toBeNull();

    // Matching unresolved wikilink with dstId: null replaces ONLY Future A.
    const clientOldFutureA = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("old_future_a").slice(0, 20)}`);
    const resFutureA = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: clientOldFutureA,
      input: {
        srcType: "document",
        srcId: unresolvedSrc.id,
        dstType: "document",
        dstId: null,
        dstUnresolvedKey: "Future A",
        relationKind: "wikilink",
      },
    });
    expect(resFutureA.status).toBe("applied");
    expect(resFutureA.canonicalEntityId).toBe(clientOldFutureA);
    expect(await instance.kernel.object.getLinkById(wsId, futureA.id)).toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, futureB.id)).not.toBeNull();

    // 9. Different dstType with identical dstUnresolvedKey MUST NOT delete server-derived document wikilink.
    const taskTypeMismatchId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("task_dst_type_keep").slice(0, 20)}`);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: taskTypeMismatchId,
      input: {
        srcType: "document",
        srcId: unresolvedSrc.id,
        dstType: "task",
        dstUnresolvedKey: "Future B",
        relationKind: "wikilink",
      },
    });
    expect(await instance.kernel.object.getLinkById(wsId, futureB.id)).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, taskTypeMismatchId)).not.toBeNull();

    // 10. Two identical-anchor wikilinks to the same target: replacing slot 1 preserves unedited occ=0 deterministically.
    const dupSrc = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Dup Identical Anchor Source",
      contentMarkdown: "[[Future Dup]] [[Future Dup]]",
    });
    const dupDerived = (await instance.kernel.object.listOutgoingLinks(wsId, "document", dupSrc.id))
      .filter((row) => row.relationKind === "wikilink" && row.id.startsWith(`${ID_PREFIXES.link}_w_`));
    expect(dupDerived).toHaveLength(2);
    const dupAnchorJson = JSON.stringify({
      anchorText: dupDerived[0]!.anchor?.anchorText ?? null,
      contextSnippet: dupDerived[0]!.anchor?.contextSnippet ?? null,
    });
    const occ0Id = `${ID_PREFIXES.link}_w_${sha256Hex(`document\x00${dupSrc.id}\x00wikilink\x00future dup\x00${dupAnchorJson}\x00${0}`).slice(0, 20)}`;
    const occ1Id = `${ID_PREFIXES.link}_w_${sha256Hex(`document\x00${dupSrc.id}\x00wikilink\x00future dup\x00${dupAnchorJson}\x00${1}`).slice(0, 20)}`;
    expect(await instance.kernel.object.getLinkById(wsId, asLinkId(occ0Id))).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, asLinkId(occ1Id))).not.toBeNull();

    const editedOcc1OldId = asLinkId(`${ID_PREFIXES.link}_w_${sha256Hex("edited_occ1_old").slice(0, 20)}`);
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: editedOcc1OldId,
      input: {
        srcType: "document",
        srcId: dupSrc.id,
        dstType: "document",
        dstId: null,
        dstUnresolvedKey: "Future Dup",
        relationKind: "wikilink",
        anchor: dupDerived[0]!.anchor ?? undefined,
      },
    });
    // occ=0 MUST stay intact; occ=1 is replaced by editedOcc1OldId.
    expect(await instance.kernel.object.getLinkById(wsId, asLinkId(occ0Id))).not.toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, asLinkId(occ1Id))).toBeNull();
    expect(await instance.kernel.object.getLinkById(wsId, editedOcc1OldId)).not.toBeNull();
  });
});
