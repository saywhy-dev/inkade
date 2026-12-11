import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  createClientDeterministicId,
  createDailyTemplateNodeId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  sha256Hex,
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
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

class MemoryBlobReader implements SyncBlobReader {
  private readonly blobs = new Map<string, string>();

  set(workspaceId: string, sha256: string, utf8: string): void {
    this.blobs.set(`${workspaceId}:${sha256.toLowerCase()}`, utf8);
  }

  readAssembledUtf8(workspaceId: string, sha256: string): Promise<string | null> {
    return Promise.resolve(this.blobs.get(`${workspaceId}:${sha256.toLowerCase()}`) ?? null);
  }
}

async function setupSyncPushHarness() {
  const harness = await createTestApp({
    prefix: "inkade-sync-push-",
    inMemory: true,
  });
  const blobReader = new MemoryBlobReader();
  const { repos, services, sseHub } = harness.instance;
  const service = new SyncPushService({
    tx: repos.tx,
    syncRepo: repos.sync,
    spaceRepo: repos.space,
    documentRepo: repos.document,
    outlineRepo: repos.outline,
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
    blobReader,
    searchFtsRepo: repos.searchFts,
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
    protocolVersion: 2,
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
      kind: "space.upsert",
      entityId: spaceId,
      input: { name: "Offline Space", parentId: null },
    });
    const mutDocA = makeEnvelope(clientId, `doc:${docAId}`, {
      kind: "document.create",
      entityId: docAId,
      input: {
        spaceId,
        kind: "article",
        title: "Offline Article A",
        contentMarkdown: "Hello offline world",
        tags: ["sync"],
      },
    });
    const mutBad = makeEnvelope(clientId, `doc:${missingDocId}`, {
      kind: "document.update_content",
      entityId: missingDocId,
      baseVersion: 1,
      contentMarkdown: "Missing doc",
      contentSha256: sha256Hex("Missing doc"),
    });
    const mutDocB = makeEnvelope(clientId, `doc:${docBId}`, {
      kind: "document.create",
      entityId: docBId,
      input: {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Offline Article B",
        contentMarkdown: "Still succeeds despite mutBad",
        tags: [],
      },
    });

    const firstRes = await service.push(
      owner,
      makePushRequest(clientId, [mutSpace, mutDocA, mutBad, mutDocB]),
    );
    expect(firstRes.protocolVersion).toBe(2);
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
      kind: "document.create",
      entityId: docAId,
      input: {
        spaceId,
        kind: "article",
        title: "Offline Article A",
        contentMarkdown: "Hello offline world",
        tags: [],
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
          kind: "document.create",
          entityId: asDocumentId("doc_short"),
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Bad ID",
            contentMarkdown: "",
          },
        }),
      ]),
    );
    expect(shortIdRes.results[0]?.status).toBe("rejected");
    expect(shortIdRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    // Cross-workspace ID collision protection
    const foreignWs = await instance.repos.workspace.ensureWorkspace({
      id: asWorkspaceId("ws_foreign_sync_test"),
      slug: "foreign-sync-test",
      name: "Foreign Sync Test",
      ownerUserId: owner.kind === "user" ? owner.userId : owner.actorId,
    });
    const foreignSpace = await instance.repos.space.createSpace(foreignWs.id, {
      name: "Foreign Space",
    });
    const foreignDocId = createClientDeterministicId(ID_PREFIXES.document);
    await instance.repos.document.createDocument(
      foreignWs.id,
      { spaceId: foreignSpace.id, kind: "article", title: "Foreign Doc", contentMarkdown: "Secret" },
      { id: foreignDocId },
    );

    const crossWsCreate = await service.push(
      owner,
      makePushRequest(clientId, [
        makeEnvelope(clientId, `doc:${foreignDocId}`, {
          kind: "document.create",
          entityId: foreignDocId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Hijack attempt",
            contentMarkdown: "Overwrite",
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
          kind: "document.create",
          entityId: docAId,
          dailyDate,
          input: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: `Daily · ${dailyDate}`,
            dailyDate,
            contentMarkdown: "",
          },
        }),
        makeEnvelope("cli_device_1", `daily:${dailyDate}`, {
          kind: "outline.batch",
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
          kind: "document.create",
          entityId: docBId,
          dailyDate,
          input: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: `Daily · ${dailyDate}`,
            dailyDate,
            contentMarkdown: "",
          },
        }),
        makeEnvelope("cli_device_2", `daily:${dailyDate}`, {
          kind: "outline.batch",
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
          kind: "entity_comment.create",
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
    const redirectedComment = await instance.repos.entityComment.getCommentById(
      owner.workspaceId,
      dev2CommentId,
    );
    expect(redirectedComment?.targetId).toBe(docAId);

    const mergedDailyNodes = await instance.repos.outline.listOutlineNodes(docAId);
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
          kind: "outline.batch",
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
    const nodesAfterFollowUp = await instance.repos.outline.listOutlineNodes(docAId);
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
    await instance.repos.attachment.createAttachment(owner.workspaceId, {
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
          kind: "document.create",
          entityId: docId,
          contentBlobSha256: blobSha,
          referencedAttachmentIds: [attId],
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Merge Test",
            contentMarkdown: "",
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
          kind: "document.create",
          entityId: docId,
          contentBlobSha256: blobSha,
          referencedAttachmentIds: [attId],
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Merge Test",
            contentMarkdown: "",
          },
        }),
      ]),
    );
    expect(createRes.results[0]?.status).toBe("applied");
    const attBindings = await instance.repos.entityAttachment.listBindingsForAttachment(
      owner.workspaceId,
      attId,
    );
    expect(attBindings.some((b) => b.entityType === "document" && b.entityId === docId)).toBe(true);

    // Add two open comments (one in Section A kept intact, one in Section B altered by server) + one resolved comment
    const cmtSurviving = await instance.repos.entityComment.createComment(owner.workspaceId, {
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
    const cmtOrphanCandidate = await instance.repos.entityComment.createComment(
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
    const cmtResolved = await instance.repos.entityComment.createComment(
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
    await instance.repos.entityComment.updateCommentStatus(owner.workspaceId, cmtResolved.id, {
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
          kind: "document.update_content",
          entityId: docId,
          baseVersion: 1,
          contentMarkdown: localMarkdown,
          contentSha256: sha256Hex(localMarkdown),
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

    const cmtSurvivingAfter = await instance.repos.entityComment.getCommentById(
      owner.workspaceId,
      cmtSurviving.id,
    );
    const cmtOrphanAfter = await instance.repos.entityComment.getCommentById(
      owner.workspaceId,
      cmtOrphanCandidate.id,
    );
    const cmtResolvedAfter = await instance.repos.entityComment.getCommentById(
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
          kind: "document.update_content",
          entityId: docId,
          baseVersion: 1,
          contentMarkdown: mergedDoc.contentMarkdown,
          contentSha256: sha256Hex(mergedDoc.contentMarkdown),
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
          kind: "document.update_content",
          entityId: docId,
          baseVersion: 1,
          contentMarkdown: overlapLocal,
          contentSha256: sha256Hex(overlapLocal),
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
          kind: "document.update_content",
          entityId: docId,
          baseVersion: 0,
          contentMarkdown: "v0 stale",
          contentSha256: sha256Hex("v0 stale"),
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
          kind: "document.create",
          entityId: tableDocId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Table AST Guard",
            contentMarkdown: tableV1,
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
          kind: "document.update_content",
          entityId: tableDocId,
          baseVersion: 1,
          contentMarkdown: brokenTableLocal,
          contentSha256: sha256Hex(brokenTableLocal),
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
          kind: "document.create",
          entityId: targetId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Old Title",
            contentMarkdown: "Target body",
            tags: ["alpha", "keep"],
            properties: { status: "draft", removeMe: "x" },
          },
        }),
        makeEnvelope("cli_meta", `doc:${sourceId}`, {
          kind: "document.create",
          entityId: sourceId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Task & Link Source",
            contentMarkdown: "See [[Old Title]].",
            tags: [],
          },
        }),
        makeEnvelope("cli_meta", `task:${weeklyTaskId}`, {
          kind: "task.create",
          entityId: weeklyTaskId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Weekly sync",
            dueDate: "2026-12-06",
            recurrenceRule: "weekly",
            parseQuickSyntax: false,
          },
        }),
        makeEnvelope("cli_meta", `task:${coffeeTaskId}`, {
          kind: "task.create",
          entityId: coffeeTaskId,
          input: {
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
          kind: "document.patch_meta",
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

    const sourceAfterRename = await instance.repos.document.getDocumentById(owner.workspaceId, sourceId);
    expect(sourceAfterRename?.contentMarkdown).toContain("[[Renamed Title]]");

    // task.update checks recurring task and spawns next occurrence without touching "Buy coffee"
    const taskPatchRes = await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `task:${weeklyTaskId}`, {
          kind: "task.update",
          entityId: weeklyTaskId,
          patch: { completed: true },
        }),
      ]),
    );
    expect(taskPatchRes.results[0]?.status).toBe("applied");
    const completedWeekly = await instance.repos.task.getTaskById(owner.workspaceId, weeklyTaskId);
    expect(completedWeekly?.completedAt).not.toBeNull();
    expect(completedWeekly?.spawnedNextTaskId).not.toBeNull();
    const spawnedNext = await instance.repos.task.getTaskById(
      owner.workspaceId,
      completedWeekly!.spawnedNextTaskId!,
    );
    expect(spawnedNext?.title).toBe("Weekly sync");
    expect(spawnedNext?.dueDate).toBe("2026-12-13");
    const untouchedCoffee = await instance.repos.task.getTaskById(owner.workspaceId, coffeeTaskId);
    expect(untouchedCoffee?.completedAt).toBeNull();

    // Trash & restore (including idempotent re-trash/re-restore)
    const trashRes = await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `doc:${targetId}`, { kind: "document.trash", entityId: targetId }),
        makeEnvelope("cli_meta", `doc:${targetId}`, { kind: "document.trash", entityId: targetId }),
        makeEnvelope("cli_meta", `doc:${targetId}`, { kind: "document.restore", entityId: targetId }),
        makeEnvelope("cli_meta", `doc:${targetId}`, { kind: "document.restore", entityId: targetId }),
      ]),
    );
    expect(trashRes.results.every((r) => r.status === "applied")).toBe(true);
    const restoredDoc = await instance.repos.document.getDocumentById(owner.workspaceId, targetId);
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
    const secretSpace = await instance.repos.space.createSpace(owner.workspaceId, {
      name: "Secret Mirror Space",
    });
    await instance.repos.document.createDocument(
      owner.workspaceId,
      { spaceId: secretSpace.id, kind: "outline", title: "Secret Outline", contentMarkdown: "" },
      { id: secretDocId },
    );
    const secretNode = await instance.repos.outline.createOutlineNode(owner.workspaceId, {
      documentId: secretDocId,
      parentNodeId: null,
      contentMarkdown: "Secret source",
    });

    await service.push(
      owner,
      makePushRequest("cli_outline", [
        makeEnvelope("cli_outline", `doc:${outlineId}`, {
          kind: "document.create",
          entityId: outlineId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "outline",
            title: "Outline Resilience",
            contentMarkdown: "",
          },
        }),
        makeEnvelope("cli_outline", `doc:${outlineId}`, {
          kind: "outline.batch",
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
    await instance.repos.outline.softDeleteOutlineNode(owner.workspaceId, outlineId, deletedCollapseOnlyId);
    await instance.repos.outline.softDeleteOutlineNode(owner.workspaceId, outlineId, deletedParentId);
    await instance.repos.outline.softDeleteOutlineNode(owner.workspaceId, outlineId, deletedRefId);

    const orphanCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const fallbackOrderCreateId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const missingDeleteId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    // Run resilient batch: cycle move, deleted-parent create, deleted-sibling fallback create, idempotent delete, collapse skip, edit-wins resurrect, recurrence check
    const batchRes = await service.push(
      owner,
      makePushRequest("cli_outline", [
        makeEnvelope("cli_outline", `doc:${outlineId}`, {
          kind: "outline.batch",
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

    const nodes = await instance.repos.outline.listOutlineNodes(outlineId);
    const byId = new Map<string, OutlineNode>(nodes.map((n) => [n.id, n]));
    expect(byId.get(parentId)?.parentNodeId).toBeNull();
    expect(byId.get(orphanCreateId)?.parentNodeId).toBeNull();
    expect(byId.get(fallbackOrderCreateId)?.orderKey).toBe("a0");
    expect(byId.has(deletedCollapseOnlyId)).toBe(false);
    expect(byId.get(deletedResurrectId)?.deletedAt).toBeNull();
    expect(byId.get(deletedResurrectId)?.parentNodeId).toBe(parentId);
    expect(byId.get(deletedResurrectId)?.contentMarkdown).toBe("Resurrected content edit");
    expect(byId.get(recurringId)?.checked).toBe(true);

    // Unauthorized cross-document mirrorOfNodeId is skipped + warned instead of failing batch
    const limitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    const mirrorAttemptNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const mirrorRes = await service.push(
      limitedToken,
      makePushRequest("cli_scoped_mirror", [
        makeEnvelope("cli_scoped_mirror", `doc:${outlineId}`, {
          kind: "outline.batch",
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
    expect(mirrorRes.results[0]?.status).toBe("rejected");
    expect(mirrorRes.results[0]?.errorCode).toBe("FORBIDDEN");
    const mirrorCreated = await instance.repos.outline.getOutlineNodeById(outlineId, mirrorAttemptNodeId);
    expect(mirrorCreated).toBeNull();

    // daily.append auto-creates Daily and appends idempotently by op.nodeId
    const dailyAppendDate = "2026-12-08";
    const dailyAppendNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dailyAppendOp: SyncMutationOp = {
      kind: "daily.append",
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
    const dailyNodes = await instance.repos.outline.listOutlineNodes(targetDailyId);
    expect(dailyNodes.filter((n) => n.id === dailyAppendNodeId)).toHaveLength(1);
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
          kind: "entity_comment.create",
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
          kind: "entity_comment.create",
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
          kind: "entity_comment.update",
          entityId: cmtMatchId,
          patch: { bodyMarkdown: "Patched note", status: "resolved" },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "entity_comment.create",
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
    const fetchedOrphan = await instance.repos.entityComment.getCommentById(
      owner.workspaceId,
      cmtOrphanId,
    );
    const fetchedMatch = await instance.repos.entityComment.getCommentById(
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
          kind: "space.upsert",
          entityId: newSpaceId,
          input: { name: "Ephemeral Space", parentId: null },
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          kind: "entity_property_schema.upsert",
          entityId: schemaClientA,
          entityType: "document",
          scopeType: "space",
          scopeId: newSpaceId,
          fields: [{ key: "status", label: "Status", type: "text", options: [] }],
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          kind: "entity_property_schema.upsert",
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
          kind: "space.archive",
          entityId: newSpaceId,
          archived: true,
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          kind: "space.delete",
          entityId: newSpaceId,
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
          kind: "document_template.upsert",
          entityId: tplId,
          input: { name: "Sync Template", kind: "article", contentMarkdown: "# {{title}}" },
        }),
        makeEnvelope("cli_entities", `view:${viewId}`, {
          kind: "saved_view.upsert",
          entityId: viewId,
          input: { name: "Sync View", filter: { kind: "article" } },
        }),
      ]),
    );
    expect(adminEntitiesRes.results.every((r) => r.status === "applied")).toBe(true);

    // 4. preferences.patch strict principalKey isolation
    const prefOk = await service.push(
      scopedWriter,
      makePushRequest("cli_prefs", [
        makeEnvelope("cli_prefs", "prefs", {
          kind: "preferences.patch",
          entityId: `token:${scopedWriter.kind === "token" ? scopedWriter.tokenId : ""}`,
          patch: { appearance: { accentPreset: "sage" } },
        }),
      ]),
    );
    expect(prefOk.results[0]?.status).toBe("applied");

    const prefCrossPrincipal = await service.push(
      scopedWriter,
      makePushRequest("cli_prefs", [
        makeEnvelope("cli_prefs", "prefs", {
          kind: "preferences.patch",
          entityId: `user:${owner.kind === "user" ? owner.userId : owner.actorId}`,
          patch: { appearance: { accentPreset: "terracotta" } },
        }),
      ]),
    );
    expect(prefCrossPrincipal.results[0]?.status).toBe("rejected");
    expect(prefCrossPrincipal.results[0]?.errorCode).toBe("FORBIDDEN");

    // 5. pdf_annotation.upsert + companion outline_node in single transaction + pdf_annotation.delete
    const pdfDocId = createClientDeterministicId(ID_PREFIXES.document);
    await instance.repos.document.createDocument(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "outline", title: "PDF Study", contentMarkdown: "" },
      { id: pdfDocId },
    );
    const pdfAtt = await instance.repos.attachment.createAttachment(owner.workspaceId, {
      mimeType: "application/pdf",
      byteSize: 200,
      sha256: sha256Hex("pdf"),
      storageKey: "attachments/sample.pdf",
      filename: "sample.pdf",
    });
    const pdfAsset = await instance.repos.attachment.createDocumentAsset(owner.workspaceId, {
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
          kind: "pdf_annotation.upsert",
          entityId: ann1Id,
          assetId: pdfAsset.id,
          documentId: pdfDocId,
          noteNodeId: ann1NodeId,
          input: {
            page: 1,
            rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
            quote: "First quote",
            color: "amber",
          },
        }),
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          kind: "pdf_annotation.upsert",
          entityId: ann2Id,
          assetId: pdfAsset.id,
          documentId: pdfDocId,
          noteNodeId: ann2NodeId,
          input: {
            page: 2,
            rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.05 }],
            quote: "Second quote",
            color: "rose",
          },
        }),
        // Element-level update to ann1 must preserve ann2 and update companion outline_node idempotently
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          kind: "pdf_annotation.upsert",
          entityId: ann1Id,
          assetId: pdfAsset.id,
          documentId: pdfDocId,
          noteNodeId: ann1NodeId,
          input: {
            quote: "Updated first quote",
            color: "emerald",
          },
        }),
      ]),
    );
    expect(pdfRes.results.every((r) => r.status === "applied")).toBe(true);

    const updatedAsset = await instance.repos.attachment.getDocumentAssetById(
      owner.workspaceId,
      pdfAsset.id,
    );
    expect(updatedAsset?.annotations).toHaveLength(2);
    expect(updatedAsset?.annotations.find((a) => a.id === ann1Id)?.quote).toBe("Updated first quote");
    expect(updatedAsset?.annotations.find((a) => a.id === ann2Id)?.quote).toBe("Second quote");

    const companionNode1 = await instance.repos.outline.getOutlineNodeById(pdfDocId, ann1NodeId);
    expect(companionNode1?.contentMarkdown).toContain("Updated first quote");

    const pdfDelRes = await service.push(
      owner,
      makePushRequest("cli_pdf", [
        makeEnvelope("cli_pdf", `doc:${pdfDocId}`, {
          kind: "pdf_annotation.delete",
          entityId: ann2Id,
          assetId: pdfAsset.id,
          documentId: pdfDocId,
        }),
      ]),
    );
    expect(pdfDelRes.results[0]?.status).toBe("applied");
    const assetAfterDel = await instance.repos.attachment.getDocumentAssetById(
      owner.workspaceId,
      pdfAsset.id,
    );
    expect(assetAfterDel?.annotations.map((a) => a.id)).toEqual([ann1Id]);

    // Cleanup comments & templates & views
    const cleanRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "entity_comment.delete",
          entityId: cmtReplyId,
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "entity_comment.delete",
          entityId: cmtMatchId,
        }),
        makeEnvelope("cli_entities", `tpl:${tplId}`, {
          kind: "document_template.delete",
          entityId: tplId,
        }),
        makeEnvelope("cli_entities", `view:${viewId}`, {
          kind: "saved_view.delete",
          entityId: viewId,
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
          kind: "document.trash",
          entityId: inboxDoc.id,
        }),
        // Forbidden: removing allowlisted tag violates scope
        makeEnvelope("cli_scope", `doc:${researchDoc.id}`, {
          kind: "document.patch_meta",
          entityId: researchDoc.id,
          patch: { removeTags: ["allowed-tag"] },
        }),
        // Forbidden: root space creation outside whitelist
        makeEnvelope("cli_scope", "topo:spaces", {
          kind: "space.upsert",
          entityId: newSpaceId,
          input: { name: "Unauthorized Space", parentId: null },
        }),
        // Forbidden: admin-only template
        makeEnvelope("cli_scope", `tpl:${tplId}`, {
          kind: "document_template.upsert",
          entityId: tplId,
          input: { name: "No Admin", kind: "article", contentMarkdown: "hi" },
        }),
        // Allowed: updating researchDoc within scope succeeds in the same batch!
        makeEnvelope("cli_scope", `doc:${researchDoc.id}`, {
          kind: "document.update_content",
          entityId: researchDoc.id,
          baseVersion: 1,
          contentMarkdown: "Updated inside scope",
          contentSha256: sha256Hex("Updated inside scope"),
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
          kind: "document.restore",
          entityId: researchDoc.id,
        }),
        makeEnvelope("cli_ro", `doc:${researchDoc.id}`, {
          kind: "entity_comment.create",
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
            kind: "document.create",
            entityId: docAId,
            input: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Secret Research Doc",
              contentMarkdown: "# Secret\nTop secret body",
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
            kind: "document.create",
            entityId: docBId,
            input: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Unauthorized Probe",
              contentMarkdown: "probe",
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
          kind: "document.update_content",
          entityId: docAId,
          baseVersion: 1,
          contentMarkdown: "SERVER-V2\n",
          contentSha256: sha256Hex("SERVER-V2\n"),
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
            kind: "document.update_content",
            entityId: docAId,
            baseVersion: 1,
            contentMarkdown: "LOCAL-STALE\n",
            contentSha256: sha256Hex("LOCAL-STALE\n"),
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
            kind: "document.update_content",
            entityId: docAId,
            baseVersion: 2,
            contentMarkdown: "RESOLVED-MANUAL-MERGE\n",
            contentSha256: sha256Hex("RESOLVED-MANUAL-MERGE\n"),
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
            kind: "project.create",
            entityId: projectId,
            input: {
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
            kind: "project_milestone.upsert",
            entityId: milestoneId,
            projectId,
            input: { name: "Milestone 1" },
          }),
          groupId: "grp_create_work_1",
        },
        {
          ...makeEnvelope("cli_v2_work", `prj:${projectId}`, {
            kind: "task.create",
            entityId: taskId,
            input: {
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
    const savedTask = await instance.repos.task.getTaskById(owner.workspaceId, taskId);
    expect(savedTask?.taskKey).toBe(assigned?.taskKey);

    // Atomic groupId rollback: 1st op succeeds in-tx, 2nd op fails -> 1st op MUST roll back cleanly!
    const rollbackDocId = createClientDeterministicId(ID_PREFIXES.document);
    const rollbackTaskId = createClientDeterministicId(ID_PREFIXES.task);
    const rollbackRes = await service.push(
      owner,
      makePushRequest("cli_v2_work", [
        {
          ...makeEnvelope("cli_v2_work", "grp:rollback", {
            kind: "document.create",
            entityId: rollbackDocId,
            input: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Should Roll Back",
              contentMarkdown: "atomic",
            },
          }),
          groupId: "grp_rollback_test",
        },
        {
          ...makeEnvelope("cli_v2_work", "grp:rollback", {
            kind: "task.create",
            entityId: rollbackTaskId,
            input: {
              spaceId: asSpaceId("spc_does_not_exist"),
              title: "Triggers Rollback",
            },
          }),
          groupId: "grp_rollback_test",
        },
      ]),
    );
    expect(rollbackRes.results.every((r) => r.status === "rejected")).toBe(true);
    const leakedDoc = await instance.repos.document.getDocumentById(owner.workspaceId, rollbackDocId);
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
        kind: "project_milestone.upsert",
        entityId: msSec.id,
        projectId: prjPub.id,
        input: { name: "Hijacked Name" },
      }),
      makeEnvelope("cli_probe_2a", `prj:${prjPub.id}`, {
        kind: "project_milestone.delete",
        entityId: msSec.id,
        projectId: prjPub.id,
      }),
    ]);

    expect(pushRes.results[0]?.status).toBe("rejected");
    expect(pushRes.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(pushRes.results[1]?.status).toBe("rejected");
    expect(pushRes.results[1]?.errorCode).toBe("NOT_FOUND");
    const intact = await instance.repos.project.getMilestoneById(owner.workspaceId, msSec.id);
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
        kind: "attachment.bind_entity",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        attachmentId: fixture.attDocSecId,
        targetType: "document",
        targetId: fixture.docPubId,
        role: "inline",
      }),
      makeEnvelope("cli_probe_2b", `doc:${fixture.docPubId}`, {
        kind: "attachment.bind_entity",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        attachmentId: fixture.attTaskSecId,
        targetType: "document",
        targetId: fixture.docPubId,
        role: "inline",
      }),
      makeEnvelope("cli_probe_2b", `doc:${fixture.docPubId}`, {
        kind: "attachment.bind_entity",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        attachmentId: fixture.attPrjSecId,
        targetType: "document",
        targetId: fixture.docPubId,
        role: "inline",
      }),
      makeEnvelope("cli_probe_2b", "doc:steal1", {
        kind: "document.create",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        referencedAttachmentIds: [fixture.attDocSecId],
        input: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Steal Doc Att", contentMarkdown: "x" },
      }),
      makeEnvelope("cli_probe_2b", "doc:steal2", {
        kind: "document.create",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        referencedAttachmentIds: [fixture.attTaskSecId],
        input: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Steal Task Att", contentMarkdown: "x" },
      }),
      makeEnvelope("cli_probe_2b", "doc:missing", {
        kind: "document.create",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        referencedAttachmentIds: [attMissingId],
        input: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Missing Att", contentMarkdown: "x" },
      }),
    ]);

    expect(stolenBind.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(stolenBind.results[1]?.errorCode).toBe("NOT_FOUND");
    expect(stolenBind.results[2]?.errorCode).toBe("NOT_FOUND");
    expect(stolenBind.results[3]?.status).toBe("applied");
    expect(stolenBind.results[4]?.status).toBe("applied");
    expect(stolenBind.results[5]?.status).toBe("applied");

    for (const attId of [fixture.attDocSecId, fixture.attTaskSecId, fixture.attPrjSecId]) {
      const bindings = await instance.repos.entityAttachment.listBindingsForAttachment(asWorkspaceId("ws_default"), attId);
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
        kind: "document.create",
        entityId: createClientDeterministicId(ID_PREFIXES.document),
        referencedAttachmentIds: [attOrphanPub.id],
        input: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "No Att Perm", contentMarkdown: "x" },
      }),
    ]);
    expect(docOnlyPush.results[0]?.status).toBe("rejected");
    expect(docOnlyPush.results[0]?.errorCode).toBe("FORBIDDEN");

    // 2. REST bind + Sync attachment.bind_entity reject all 4 foreign/unbound-from-hidden attachments with 404/NOT_FOUND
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
          kind: "attachment.bind_entity",
          entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
          attachmentId: attId,
          targetType: "document",
          targetId: docPub.id,
          role: "inline",
        }),
      ]);
      expect(syncBind.results[0]?.status).toBe("rejected");
      expect(syncBind.results[0]?.errorCode).toBe("NOT_FOUND");
    }

    // 3. document.create(referencedAttachmentIds) is 100% isomorphic between attDocSec/foreign orphans and attMissingId
    const refIdsToTest = [...foreignAttIds, attMissingId];
    const refRes = await postHttpSyncPush(
      baseUrl,
      pubTok,
      "cli_r2_ref_oracle",
      refIdsToTest.map((attId, idx) =>
        makeEnvelope("cli_r2_ref_oracle", `doc:ref_${idx}`, {
          kind: "document.create",
          entityId: createClientDeterministicId(ID_PREFIXES.document),
          referencedAttachmentIds: [attId],
          input: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: `Ref ${idx}`, contentMarkdown: "x" },
        }),
      ),
    );
    expect(refRes.results.every((r) => r.status === "applied")).toBe(true);
    for (const attId of foreignAttIds) {
      const activeBindings = await instance.repos.entityAttachment.listBindingsForAttachment(owner.workspaceId, attId);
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
        kind: "document.create",
        entityId: ownDocId,
        referencedAttachmentIds: [attOrphanPub.id],
        input: { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Own Orphan Ref", contentMarkdown: "ok" },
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
    const wfsSec = await instance.repos.workflowState.createWorkflowState(owner.workspaceId, {
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.inbox,
      name: "Hidden Sec State",
      category: "started",
      position: 51,
    });
    const cmtSec = await instance.repos.entityComment.createComment(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      targetType: "document",
      targetId: docSec.id,
      anchorKind: "entity",
      bodyMarkdown: "Secret comment",
      authorType: "human",
      authorId: owner.actorId,
      authorName: "Owner",
    });
    const lnkSec = await instance.repos.entityLink.createLink(owner.workspaceId, {
      srcType: "document",
      srcId: docSec.id,
      srcSpaceId: DEFAULT_SPACE_IDS.inbox,
      dstType: "document",
      dstId: docSec.id,
      dstSpaceId: DEFAULT_SPACE_IDS.inbox,
      relationKind: "relates_to",
    });
    const epsSecId = createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
    await instance.repos.entityProperty.upsertPropertySchema(owner.workspaceId, {
      id: epsSecId,
      spaceId: DEFAULT_SPACE_IDS.inbox,
      entityType: "document",
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.inbox,
      fields: [{ key: "sec_field", label: "Sec Field", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
    });
    const secPdfAtt = await instance.repos.attachment.createAttachment(owner.workspaceId, {
      filename: "sec-pdf.pdf",
      mimeType: "application/pdf",
      byteSize: 4,
      sha256: sha256Hex("secpdf"),
      storageKey: "sec-pdf.pdf",
    });
    const secAnnId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const assetSec = await instance.repos.attachment.createDocumentAsset(owner.workspaceId, {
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
      makeEnvelope("cli_r2_p11", `task:${taskPub.id}`, { kind: "task.update", entityId: taskPub.id, patch: { statusId: wfsSec.id } }),
      makeEnvelope("cli_r2_p11", `task:${taskPub.id}`, { kind: "task.update", entityId: taskPub.id, patch: { statusId: missingWfs } }),
      makeEnvelope("cli_r2_p11", "task:new1", { kind: "task.create", entityId: createClientDeterministicId(ID_PREFIXES.task), input: { spaceId: DEFAULT_SPACE_IDS.research, title: "A", statusId: wfsSec.id } }),
      makeEnvelope("cli_r2_p11", "task:new2", { kind: "task.create", entityId: createClientDeterministicId(ID_PREFIXES.task), input: { spaceId: DEFAULT_SPACE_IDS.research, title: "B", statusId: missingWfs } }),
      makeEnvelope("cli_r2_p11", `task:${taskSec.id}`, { kind: "task.delete", entityId: taskSec.id, hard: false }),
      makeEnvelope("cli_r2_p11", `task:${missingTask}`, { kind: "task.delete", entityId: missingTask, hard: false }),
      makeEnvelope("cli_r2_p11", `task:${taskSec.id}`, { kind: "task.delete", entityId: taskSec.id, hard: true }),
      makeEnvelope("cli_r2_p11", `task:${missingTask}`, { kind: "task.delete", entityId: missingTask, hard: true }),
      makeEnvelope("cli_r2_p11", `prj:${prjSec.id}`, { kind: "project.delete", entityId: prjSec.id }),
      makeEnvelope("cli_r2_p11", `prj:${missingPrj}`, { kind: "project.delete", entityId: missingPrj }),
      makeEnvelope("cli_r2_p11", `prj:${prjPub.id}`, { kind: "project_milestone.delete", entityId: msSec.id, projectId: prjPub.id }),
      makeEnvelope("cli_r2_p11", `prj:${prjPub.id}`, { kind: "project_milestone.delete", entityId: missingMs, projectId: prjPub.id }),
      makeEnvelope("cli_r2_p11", `cmt:${cmtSec.id}`, { kind: "entity_comment.delete", entityId: cmtSec.id }),
      makeEnvelope("cli_r2_p11", `cmt:${missingCmt}`, { kind: "entity_comment.delete", entityId: missingCmt }),
      makeEnvelope("cli_r2_p11", `lnk:${lnkSec.id}`, { kind: "entity_link.delete", entityId: lnkSec.id }),
      makeEnvelope("cli_r2_p11", `lnk:${missingLnk}`, { kind: "entity_link.delete", entityId: missingLnk }),
      makeEnvelope("cli_r2_p11", `eps:${epsSecId}`, { kind: "entity_property_schema.delete", entityId: epsSecId }),
      makeEnvelope("cli_r2_p11", `eps:${missingEps}`, { kind: "entity_property_schema.delete", entityId: missingEps }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        kind: "pdf_annotation.upsert",
        entityId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
        assetId: assetSec.id,
        documentId: docPub.id,
        input: { page: 1, rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }], quote: "x" },
      }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        kind: "pdf_annotation.upsert",
        entityId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
        assetId: missingAst,
        documentId: docPub.id,
        input: { page: 1, rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }], quote: "x" },
      }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        kind: "pdf_annotation.delete",
        entityId: secAnnId,
        assetId: assetSec.id,
        documentId: docPub.id,
      }),
      makeEnvelope("cli_r2_p11", `doc:${docPub.id}`, {
        kind: "pdf_annotation.delete",
        entityId: secAnnId,
        assetId: missingAst,
        documentId: docPub.id,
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
    expect(oraclePush.results[6]?.errorCode).toBe("HARD_DELETE_BLOCKED");
    expect(oraclePush.results[8]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[10]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[12]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[14]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[16]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[18]?.errorCode).toBe("NOT_FOUND");
    expect(oraclePush.results[20]?.errorCode).toBe("NOT_FOUND");

    // Admin with spaceIds: [research] and denyHardDelete: false also sees identical NOT_FOUND for taskSec vs missingTask on hard: true
    const { rawToken: pubAdminTok } = await adminSdk.tokens.create({
      name: "r2-p11-pub-admin",
      scope: { permission: "admin", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: false },
    });
    const hardAdminRes = await postHttpSyncPush(baseUrl, pubAdminTok, "cli_r2_p11_admin", [
      makeEnvelope("cli_r2_p11_admin", `task:${taskSec.id}`, { kind: "task.delete", entityId: taskSec.id, hard: true }),
      makeEnvelope("cli_r2_p11_admin", `task:${missingTask}`, { kind: "task.delete", entityId: missingTask, hard: true }),
    ]);
    expect(hardAdminRes.results.map((r) => r.errorCode)).toEqual(["NOT_FOUND", "NOT_FOUND"]);

    // Token with allowedEntityTypes: ["document"] cannot probe existence of visible tasks/projects/comments/links/assets via delete/upsert
    const { rawToken: docOnlyTok } = await adminSdk.tokens.create({
      name: "r2-p11-doc-only",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: ["document"] },
    });
    const pubPdfAtt = await instance.repos.attachment.createAttachment(owner.workspaceId, {
      filename: "pub-pdf.pdf",
      mimeType: "application/pdf",
      byteSize: 4,
      sha256: sha256Hex("pubpdf"),
      storageKey: "pub-pdf.pdf",
    });
    const pubAnnId = createClientDeterministicId(ID_PREFIXES.pdfAnnotation);
    const assetPub = await instance.repos.attachment.createDocumentAsset(owner.workspaceId, {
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
      makeEnvelope("cli_r2_p11_doconly", `task:${taskPub.id}`, { kind: "task.delete", entityId: taskPub.id, hard: false }),
      makeEnvelope("cli_r2_p11_doconly", `prj:${prjPub.id}`, { kind: "project.delete", entityId: prjPub.id }),
      makeEnvelope("cli_r2_p11_doconly", `doc:${docPub.id}`, {
        kind: "pdf_annotation.upsert",
        entityId: createClientDeterministicId(ID_PREFIXES.pdfAnnotation),
        assetId: assetPub.id,
        documentId: docPub.id,
        input: { page: 1, rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }], quote: "x" },
      }),
      makeEnvelope("cli_r2_p11_doconly", `doc:${docPub.id}`, {
        kind: "pdf_annotation.delete",
        entityId: pubAnnId,
        assetId: assetPub.id,
        documentId: docPub.id,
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
    const wfsSec = await instance.repos.workflowState.createWorkflowState(owner.workspaceId, {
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
        kind: "document.patch_meta",
        entityId: docSec.id,
        patch: { title: "Probe" },
      }),
      makeEnvelope("cli_probe_2c", `doc:${missingDocId}`, {
        kind: "document.patch_meta",
        entityId: missingDocId,
        patch: { title: "Probe" },
      }),
      makeEnvelope("cli_probe_2c", `wfs:${wfsSec.id}`, {
        kind: "workflow_state.delete",
        entityId: wfsSec.id,
        fallbackStateId: missingFallbackId,
      }),
      makeEnvelope("cli_probe_2c", `wfs:${missingWfsId}`, {
        kind: "workflow_state.delete",
        entityId: missingWfsId,
        fallbackStateId: missingFallbackId,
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
        kind: "document.patch_meta",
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
        kind: "attachment.unbind_entity",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        attachmentId: uploaded.attachment.id,
        targetType: "document",
        targetId: docPub.id,
      }),
    ]);
    expect(deniedRes.results[0]?.status).toBe("rejected");
    expect(deniedRes.results[0]?.errorCode).toBe("FORBIDDEN");

    const okRes = await postHttpSyncPush(baseUrl, fullTok, "cli_probe_7_ok", [
      makeEnvelope("cli_probe_7_ok", `doc:${docPub.id}`, {
        kind: "attachment.unbind_entity",
        entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
        attachmentId: uploaded.attachment.id,
        targetType: "document",
        targetId: docPub.id,
      }),
    ]);
    expect(okRes.results[0]?.status).toBe("applied");
    expect(await instance.services.search.search(owner, { q: "syncUnbindGhostKeywordOmega99" })).toHaveLength(0);
  });

  test("[R2 P1-2] direct services.syncPush.push (without HTTP router) purges att:* FTS entries on attachment.unbind_entity", async () => {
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
          kind: "attachment.unbind_entity",
          entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
          attachmentId: uploaded.attachment.id,
          targetType: "document",
          targetId: docPub.id,
        }),
      ]),
    );
    expect(pushRes.results[0]?.status).toBe("applied");

    const hitsAfter = await instance.services.search.search(owner, { q: "directServiceUnbindNeedle449" });
    expect(hitsAfter).toHaveLength(0);
  });
});
