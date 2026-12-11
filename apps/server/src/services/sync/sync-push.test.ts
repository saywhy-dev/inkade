import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asWorkspaceId,
  createClientDeterministicId,
  createDailyTemplateNodeId,
  ID_PREFIXES,
  sha256Hex,
  type DocumentRecord,
  type InkadeEvent,
  type OutlineNode,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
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
  const service = new SyncPushService({
    tx: harness.instance.repos.tx,
    syncRepo: harness.instance.repos.sync,
    spaceRepo: harness.instance.repos.space,
    documentRepo: harness.instance.repos.document,
    outlineRepo: harness.instance.repos.outline,
    revisionLinkRepo: harness.instance.repos.revisionLink,
    propertySchemaRepo: harness.instance.repos.propertySchema,
    workspaceRepo: harness.instance.repos.workspace,
    preferencesRepo: harness.instance.repos.preferences,
    attachmentRepo: harness.instance.repos.attachment,
    tagRepo: harness.instance.repos.tag,
    sseHub: harness.instance.sseHub,
    documentService: harness.instance.services.document,
    outlineService: harness.instance.services.outline,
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
    protocolVersion: 1,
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
    expect(firstRes.protocolVersion).toBe(1);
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

  test("handles dual-offline-device Daily & tasks_inbox natural-key redirection, alias rewriting, and nod_dtpl_* deduplication", async () => {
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

    // Device 2 offline created its own Daily doc_B, same template node tplNode0, own note, highlight, and follow-up batch
    const docBId = createClientDeterministicId(ID_PREFIXES.document);
    const dev2NoteId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const dev2HighlightId = createClientDeterministicId(ID_PREFIXES.highlight);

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
          kind: "highlight.create",
          entityId: dev2HighlightId,
          documentId: docBId,
          baseDocVersion: 1,
          input: {
            quote: "Morning priorities",
            prefixContext: "",
            suffixContext: "",
            color: "amber",
            noteMarkdown: "Shared template highlight",
          },
        }),
      ]),
    );

    expect(dev2Res.results[0]?.status).toBe("redirected");
    expect(dev2Res.results[0]?.canonicalEntityId).toBe(docAId);
    expect(dev2Res.results[0]?.canonicalDocumentId).toBe(docAId);
    expect((dev2Res.results[0]?.entity as DocumentRecord).id).toBe(docAId);

    // Subsequent ops referencing docBId transparently rewrote to docAId
    expect(dev2Res.results[1]?.status).toBe("applied");
    expect(dev2Res.results[1]?.canonicalDocumentId).toBe(docAId);
    expect(dev2Res.results[2]?.status).toBe("applied");
    expect(dev2Res.results[2]?.canonicalDocumentId).toBe(docAId);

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

    // tasks_inbox natural-key redirection across two offline devices
    const inbox1Id = createClientDeterministicId(ID_PREFIXES.document);
    const inbox2Id = createClientDeterministicId(ID_PREFIXES.document);
    const inbox2NodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const inbox1Res = await service.push(
      owner,
      makePushRequest("cli_inbox_1", [
        makeEnvelope("cli_inbox_1", "singleton:tasks_inbox", {
          kind: "document.create",
          entityId: inbox1Id,
          singletonKind: "tasks_inbox",
          input: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "outline",
            title: "Tasks Inbox",
            contentMarkdown: "",
          },
        }),
      ]),
    );
    expect(inbox1Res.results[0]?.status).toBe("applied");

    const inbox2Res = await service.push(
      owner,
      makePushRequest("cli_inbox_2", [
        makeEnvelope("cli_inbox_2", "singleton:tasks_inbox", {
          kind: "document.create",
          entityId: inbox2Id,
          singletonKind: "tasks_inbox",
          input: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "outline",
            title: "Tasks Inbox",
            contentMarkdown: "",
          },
        }),
        makeEnvelope("cli_inbox_2", "singleton:tasks_inbox", {
          kind: "outline.batch",
          entityId: inbox2Id,
          operations: [
            {
              op: "create",
              id: inbox2NodeId,
              parentNodeId: null,
              contentMarkdown: "Inbox item from device 2",
              checked: false,
            },
          ],
        }),
      ]),
    );
    expect(inbox2Res.results[0]?.status).toBe("redirected");
    expect(inbox2Res.results[0]?.canonicalDocumentId).toBe(inbox1Id);
    expect(inbox2Res.results[1]?.status).toBe("applied");
    const inboxNodes = await instance.repos.outline.listOutlineNodes(inbox1Id);
    expect(inboxNodes.some((n) => n.id === inbox2NodeId)).toBe(true);
  });

  test("executes 3-way merge via node-diff3 + remark AST safety gate, re-anchors highlights (orphaned vs anchored), binds blobs/attachments, and rejects structural/overlapping conflicts", async () => {
    const { instance, service, blobReader } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const agent = makeScopedPrincipal({ permission: "write", spaceIds: "*" });

    // 1. Missing blob returns BLOB_NOT_FOUND, then succeeds once staged + binds attachment
    const blobContent = "# Staged Document\n\n## Section A\nAlpha baseline\n\n## Section B\nBeta baseline\n";
    const blobSha = sha256Hex(blobContent);
    const attId = createClientDeterministicId(ID_PREFIXES.attachment);
    await instance.repos.attachment.createAttachment(owner.workspaceId, {
      id: attId,
      documentId: null,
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
    const boundAtt = await instance.repos.attachment.getAttachmentById(owner.workspaceId, attId);
    expect(boundAtt?.documentId).toBe(docId);

    // Add two open highlights (one in Section A kept intact, one in Section B altered by server) + one resolved highlight
    const hlSurviving = await instance.repos.revisionLink.createDocumentHighlight(owner.workspaceId, docId, {
      quote: "Alpha baseline",
      prefixContext: "Section A\n",
      suffixContext: "",
      color: "amber",
      noteMarkdown: "Keep",
    });
    const hlOrphanCandidate = await instance.repos.revisionLink.createDocumentHighlight(
      owner.workspaceId,
      docId,
      {
        quote: "Beta baseline",
        prefixContext: "Section B\n",
        suffixContext: "",
        color: "rose",
        noteMarkdown: "Will be rewritten by server",
      },
    );
    const hlResolved = await instance.repos.revisionLink.createDocumentHighlight(
      owner.workspaceId,
      docId,
      {
        quote: "Beta baseline",
        prefixContext: "",
        suffixContext: "",
        color: "emerald",
        noteMarkdown: "Already resolved",
      },
    );
    await instance.repos.revisionLink.updateHighlightStatus(owner.workspaceId, hlResolved.id, {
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
    expect(mergeResult.mergeReview?.orphanedHighlightIds).toEqual([hlOrphanCandidate.id]);

    const mergedDoc = mergeResult.entity as DocumentRecord;
    expect(mergedDoc.contentMarkdown).toContain("Alpha baseline — offline human addendum");
    expect(mergedDoc.contentMarkdown).toContain("Agent rewrote beta completely");

    const hlSurvivingAfter = await instance.repos.revisionLink.getDocumentHighlightById(
      owner.workspaceId,
      hlSurviving.id,
    );
    const hlOrphanAfter = await instance.repos.revisionLink.getDocumentHighlightById(
      owner.workspaceId,
      hlOrphanCandidate.id,
    );
    const hlResolvedAfter = await instance.repos.revisionLink.getDocumentHighlightById(
      owner.workspaceId,
      hlResolved.id,
    );
    expect(hlSurvivingAfter?.anchorStatus).toBe("anchored");
    expect(hlOrphanAfter?.anchorStatus).toBe("orphaned");
    expect(hlResolvedAfter?.anchorStatus).toBe("anchored");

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

  test("applies document.patch_meta, trash/restore, and markdown_task.patch with recurring task spawning", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();

    const targetId = createClientDeterministicId(ID_PREFIXES.document);
    const sourceId = createClientDeterministicId(ID_PREFIXES.document);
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
            contentMarkdown: [
              "See [[Old Title]].",
              "",
              "- [ ] Weekly sync 📅2026-12-06 🔁weekly",
              "- [ ] Buy coffee",
            ].join("\n"),
            tags: [],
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

    // markdown_task.patch checks recurring task and spawns next occurrence without touching "Buy coffee"
    const tasks = await instance.repos.outline.listDocumentTasks(owner.workspaceId, {
      sourceEngine: "markdown",
    });
    const weeklyTask = tasks.find(
      (t) => t.task.docId === sourceId && t.task.title === "Weekly sync",
    );
    expect(weeklyTask).toBeDefined();

    const taskPatchRes = await service.push(
      owner,
      makePushRequest("cli_meta", [
        makeEnvelope("cli_meta", `doc:${sourceId}`, {
          kind: "markdown_task.patch",
          entityId: sourceId,
          selector: {
            blockKey: weeklyTask!.task.blockKey,
            title: weeklyTask!.task.title,
            lineIndex: weeklyTask!.task.lineIndex ?? undefined,
          },
          patch: { checked: true },
        }),
      ]),
    );
    expect(taskPatchRes.results[0]?.status).toBe("applied");
    const docAfterTaskPatch = await instance.repos.document.getDocumentById(owner.workspaceId, sourceId);
    expect(taskPatchRes.results[0]?.newVersion).toBe(docAfterTaskPatch?.version);
    expect(docAfterTaskPatch?.contentMarkdown).toContain("- [x] Weekly sync 📅2026-12-06 🔁weekly");
    expect(docAfterTaskPatch?.contentMarkdown).toContain("- [ ] Weekly sync 📅2026-12-13 🔁weekly");
    expect(docAfterTaskPatch?.contentMarkdown).toContain("- [ ] Buy coffee");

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

  test("enforces outline.batch tree invariants (cycle fallback, deleted parent/sibling fallback, edit-wins resurrection vs collapse skip, recurrence, unauthorized mirror skip) and daily.append", async () => {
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
              contentMarkdown: "Recurring outline task",
              checked: false,
              scheduledDate: "2026-12-06",
              recurrenceRule: "daily",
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
    expect(byId.get(recurringId)?.spawnedNextNodeId).toBeTruthy();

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
    expect(mirrorRes.results[0]?.status).toBe("applied");
    expect(mirrorRes.results[0]?.warnings?.some((w) => w.includes("mirror"))).toBe(true);
    const mirrorCreated = await instance.repos.outline.getOutlineNodeById(outlineId, mirrorAttemptNodeId);
    expect(mirrorCreated?.mirrorOfNodeId).toBeNull();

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
    const targetDailyId = append1.results[0]?.canonicalDocumentId;
    expect(targetDailyId).toBeDefined();
    const dailyNodes = await instance.repos.outline.listOutlineNodes(targetDailyId!);
    expect(dailyNodes.filter((n) => n.id === dailyAppendNodeId)).toHaveLength(1);
  });

  test("handles remaining Class A entities (highlights, comments, spaces, schemas, templates, views, preferences isolation, single-tx PDF companion node)", async () => {
    const { instance, service } = await setupSyncPushHarness();
    const owner = makeOwnerPrincipal();
    const scopedWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });

    // 1. highlight.create anchor check when serverDoc.version > baseDocVersion
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Highlight Target",
      contentMarkdown: "Initial paragraph text",
    });
    await instance.services.document.updateDocument(owner, doc.id, {
      contentMarkdown: "Updated paragraph with surviving phrase only",
      expectedVersion: 1,
    });

    const hlOrphanId = createClientDeterministicId(ID_PREFIXES.highlight);
    const hlMatchId = createClientDeterministicId(ID_PREFIXES.highlight);
    const cmtId = createClientDeterministicId(ID_PREFIXES.highlightComment);

    const hlRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "highlight.create",
          entityId: hlOrphanId,
          documentId: doc.id,
          baseDocVersion: 1,
          input: {
            quote: "Initial paragraph",
            prefixContext: "",
            suffixContext: "",
            color: "amber",
            noteMarkdown: "Stale highlight",
          },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "highlight.create",
          entityId: hlMatchId,
          documentId: doc.id,
          baseDocVersion: 1,
          input: {
            quote: "surviving phrase",
            prefixContext: "",
            suffixContext: "",
            color: "emerald",
            noteMarkdown: "Still matches",
          },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "highlight.patch",
          entityId: hlMatchId,
          documentId: doc.id,
          patch: { noteMarkdown: "Patched note", status: "resolved" },
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "highlight_comment.create",
          entityId: cmtId,
          highlightId: hlMatchId,
          documentId: doc.id,
          bodyMarkdown: "Great catch",
        }),
      ]),
    );
    expect(hlRes.results.every((r) => r.status === "applied")).toBe(true);
    const fetchedOrphan = await instance.repos.revisionLink.getDocumentHighlightById(
      owner.workspaceId,
      hlOrphanId,
    );
    const fetchedMatch = await instance.repos.revisionLink.getDocumentHighlightById(
      owner.workspaceId,
      hlMatchId,
    );
    expect(fetchedOrphan?.anchorStatus).toBe("orphaned");
    expect(fetchedMatch?.anchorStatus).toBe("anchored");
    expect(fetchedMatch?.noteMarkdown).toBe("Patched note");

    // 2. space_property_schema.upsert natural key canonicalEntityId + space upsert/archive/delete
    const schemaClientA = createClientDeterministicId(ID_PREFIXES.spacePropertySchema);
    const schemaClientB = createClientDeterministicId(ID_PREFIXES.spacePropertySchema);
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
          kind: "space_property_schema.upsert",
          entityId: schemaClientA,
          spaceId: newSpaceId,
          fields: [{ key: "status", label: "Status", type: "text", options: [] }],
        }),
        makeEnvelope("cli_entities", "topo:spaces", {
          kind: "space_property_schema.upsert",
          entityId: schemaClientB,
          spaceId: newSpaceId,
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
      documentId: pdfDocId,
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

    // Cleanup comments & highlights & templates & views
    const cleanRes = await service.push(
      owner,
      makePushRequest("cli_entities", [
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "highlight_comment.delete",
          entityId: cmtId,
          highlightId: hlMatchId,
          documentId: doc.id,
        }),
        makeEnvelope("cli_entities", `doc:${doc.id}`, {
          kind: "highlight.delete",
          entityId: hlMatchId,
          documentId: doc.id,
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
      allowedKinds: ["article"],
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
    expect(res.results[0]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[1]?.status).toBe("rejected");
    expect(res.results[1]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[2]?.status).toBe("rejected");
    expect(res.results[2]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[3]?.status).toBe("rejected");
    expect(res.results[3]?.errorCode).toBe("FORBIDDEN");
    expect(res.results[4]?.status).toBe("applied");

    // Read-only token rejected on document.restore and highlight.create
    const roRes = await service.push(
      readOnlyToken,
      makePushRequest("cli_ro", [
        makeEnvelope("cli_ro", `doc:${researchDoc.id}`, {
          kind: "document.restore",
          entityId: researchDoc.id,
        }),
        makeEnvelope("cli_ro", `doc:${researchDoc.id}`, {
          kind: "highlight.create",
          entityId: createClientDeterministicId(ID_PREFIXES.highlight),
          documentId: researchDoc.id,
          baseDocVersion: 2,
          input: {
            quote: "Updated",
            prefixContext: "",
            suffixContext: "",
            color: "amber",
            noteMarkdown: "",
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
    expect(resB.results[0]?.errorCode).toBe("FORBIDDEN");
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
});
