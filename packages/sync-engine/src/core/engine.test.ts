import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asUserId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  createClientDeterministicId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type AttachmentRecord,
  type DocumentRecord,
  type OpenEntityType,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncPullCvrRoots,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type {
  ActiveEditorRebaseBridge,
  ActiveEditorRebaseEvent,
  LeaderElectionEvent,
  LeaderElector,
  OutboxMutationRecord,
  SyncAuthAction,
  SyncOversizeEntityPayload,
  SyncSearchDocInput,
  SyncSearchEnrichedHit,
  SyncSearchEnrichedQueryOptions,
  SyncSearchIndex,
  SyncTransport,
  SyncTransportUploadAttachmentInput,
} from "../types/index.ts";
import {
  AttachmentSyncManager,
  checkAccountSwitchGuard,
  computeSyncNamespace,
  createSdkSyncTransport,
  DEFAULT_ORPHAN_BLOB_GRACE_MS,
  derivePartitionKey,
  detectDomainMigration,
  enqueueWithCompaction,
  getOpTier,
  MemoryOutboxStore,
  MemoryReplicaStore,
  packPushBatch,
  settlePushResult,
  SingleTabLeaderElector,
  SyncEngine,
  SyncEngineOperationError,
} from "../index.ts";
import { getSyncOpContainerEntityId } from "./engine-helpers.ts";

const WS_ID = asWorkspaceId("ws_test01");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const SPC_B = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA2");

function makeDocRecord(
  id: string,
  overrides?: Partial<DocumentRecord>,
): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: WS_ID,
    spaceId: SPC_A,
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: "Test Doc",
    icon: null,
    docStatus: null,
    slug: "test-doc",
    dailyDate: null,
    excerpt: "Hello",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    contentMarkdown: "Hello",
    contentText: "Hello",
    ...overrides,
  };
}

class MemorySearchIndex implements SyncSearchIndex {
  readonly docs = new Map<string, SyncSearchDocInput>();
  clearedCount = 0;

  upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void> {
    for (const d of docs) {
      this.docs.set(d.id, d);
    }
    return Promise.resolve();
  }

  removeDocuments(docIds: readonly ReturnType<typeof asDocumentId>[]): Promise<void> {
    for (const id of docIds) {
      this.docs.delete(id);
    }
    return Promise.resolve();
  }

  replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void> {
    this.docs.clear();
    return this.upsertDocuments(docs);
  }

  searchEnriched(
    query: string,
    options?: SyncSearchEnrichedQueryOptions,
  ): Promise<SyncSearchEnrichedHit[]> {
    if (options?.signal?.aborted) {
      const err = new Error("Search operation aborted");
      err.name = "AbortError";
      return Promise.reject(err);
    }
    const cleanQuery = query.trim().toLowerCase();
    if (!cleanQuery || (options?.spaceIds !== undefined && options.spaceIds.length === 0)) {
      return Promise.resolve([]);
    }
    const spaceFilter = options?.spaceIds ? new Set(options.spaceIds) : null;
    const tagFilter = options?.tag?.replace(/^#+/, "").trim().toLowerCase() ?? "";
    const limit = Math.max(0, Math.floor(options?.limit ?? 20));
    const hits: SyncSearchEnrichedHit[] = [];
    for (const doc of this.docs.values()) {
      if (hits.length >= limit) break;
      if (spaceFilter && !spaceFilter.has(doc.spaceId)) continue;
      if (
        tagFilter.length > 0 &&
        !doc.tags.some((t) => {
          const clean = t.replace(/^#+/, "").trim().toLowerCase();
          return clean === tagFilter || clean.startsWith(`${tagFilter}/`);
        })
      ) {
        continue;
      }
      const haystack = `${doc.title}\n${doc.contentText}\n${doc.tags.join(" ")}`.toLowerCase();
      if (!haystack.includes(cleanQuery)) continue;
      hits.push({
        id: doc.id,
        spaceId: doc.spaceId,
        updatedAt: doc.updatedAt,
        score: 1,
        terms: [cleanQuery],
        title: doc.title,
        slug: "",
        kind: "article",
        excerpt: doc.contentText.slice(0, 240),
        tags: [...doc.tags],
      });
    }
    return Promise.resolve(hits);
  }

  clear(): Promise<void> {
    this.clearedCount += 1;
    this.docs.clear();
    return Promise.resolve();
  }

  getStats(): Promise<{ readonly docCount: number; readonly estimatedBytes: number }> {
    return Promise.resolve({ docCount: this.docs.size, estimatedBytes: this.docs.size * 64 });
  }
}

interface MockTransportHandlers {
  push?: (req: SyncPushRequest, signal?: AbortSignal) => Promise<SyncPushResponse>;
  pull?: (req: SyncPullRequest, signal?: AbortSignal) => Promise<SyncPullResponse>;
  checksums?: (
    req: SyncChecksumsRequest,
    signal?: AbortSignal,
  ) => Promise<SyncChecksumsResponse>;
  uploadBlobChunk?: (
    sha256: string,
    index: number,
    totalChunks: number,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ) => Promise<{
    readonly sha256: string;
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly receivedChunks: number;
    readonly complete: boolean;
    readonly byteSize: number;
  }>;
  getOversizeEntity?: (
    entityType: OpenEntityType,
    entityId: string,
    signal?: AbortSignal,
  ) => Promise<SyncOversizeEntityPayload>;
  uploadAttachment?: (
    input: SyncTransportUploadAttachmentInput,
    signal?: AbortSignal,
  ) => Promise<{ readonly attachment: AttachmentRecord }>;
}

function createMockTransport(handlers: MockTransportHandlers): SyncTransport {
  return {
    push(req, options) {
      if (handlers.push) return handlers.push(req, options?.signal);
      return Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "evt_epoch1",
        serverCurrentSeq: 1,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          canonicalEntityId: getSyncOpContainerEntityId(m.op),
          newVersion: 1,
          syncSeq: 1,
        })),
        workspaceSchemaVersion: 1,
      });
    },
    pull(req, options) {
      if (handlers.pull) return handlers.pull(req, options?.signal);
      return Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_1",
        syncEpoch: "evt_epoch1",
        serverCurrentSeq: req.lastSyncSeq,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
        ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
          ? { bootstrapStartSeq: req.lastSyncSeq }
          : {}),
        scopeHash: "scope_1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: req.lastSyncSeq,
      });
    },
    checksums(req, options) {
      if (handlers.checksums) return handlers.checksums(req, options?.signal);
      return Promise.resolve({
        syncEpoch: req.syncEpoch,
        serverCurrentSeq: req.clientSyncSeq,
        stale: false,
        buckets: [],
      });
    },
    uploadBlobChunk(sha256, index, totalChunks, bytes, options) {
      if (handlers.uploadBlobChunk) {
        return handlers.uploadBlobChunk(sha256, index, totalChunks, bytes, options?.signal);
      }
      return Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: index + 1,
        complete: index + 1 === totalChunks,
        byteSize: bytes.byteLength,
      });
    },
    getOversizeEntity(entityType, entityId, options) {
      if (handlers.getOversizeEntity) {
        return handlers.getOversizeEntity(entityType, entityId, options?.signal);
      }
      return Promise.reject(new Error(`Unexpected getOversizeEntity ${entityType}:${entityId}`));
    },
    uploadAttachment(input, options) {
      if (handlers.uploadAttachment) return handlers.uploadAttachment(input, options?.signal);
      return Promise.resolve({
        attachment: {
          id: input.id,
          workspaceId: WS_ID,
          documentId: input.documentId ?? null,
          mimeType: input.mimeType,
          byteSize: input.bytes.byteLength,
          sha256: input.sha256,
          storageKey: `att/${input.id}`,
          filename: input.filename,
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
          createdAt: "2026-12-07T00:00:00.000Z",
        },
      });
    },
  };
}

function makeReadyMeta(overrides?: Partial<{
  protocolVersion: number;
  lastSeq: number;
  syncEpoch: string;
  scopeHash: string;
  lastChecksumAt: number | null;
}>) {
  return {
    key: "primary" as const,
    protocolVersion: overrides?.protocolVersion ?? LOCAL_SYNC_STORAGE_VERSION,
    syncEpoch: overrides?.syncEpoch ?? "evt_epoch1",
    lastSeq: overrides?.lastSeq ?? 10,
    scopeHash: overrides?.scopeHash ?? "scope_1",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: 10,
    bootstrapCursor: null,
    lastChecksumAt: overrides?.lastChecksumAt ?? null,
    lastPullAt: 1000,
    lastPushAt: 1000,
    serverInstanceId: "srv_1",
  };
}

describe("namespace, domain migration, and account switch guard", () => {
  test("computeSyncNamespace uses serverInstanceId with serverOrigin fallback and 24-char slice", () => {
    const withInstance = computeSyncNamespace({
      serverInstanceId: "inst_abc",
      serverOrigin: "https://a.example.com",
      workspaceId: WS_ID,
      principalId: "user:usr_1",
    });
    expect(withInstance).toBe(
      sha256Hex(`${LOCAL_SYNC_STORAGE_VERSION}|inst_abc|${WS_ID}|user:usr_1`).slice(0, 24),
    );
    expect(withInstance.length).toBe(24);

    const changedDomainSameInstance = computeSyncNamespace({
      serverInstanceId: "inst_abc",
      serverOrigin: "https://b.example.com",
      workspaceId: WS_ID,
      principalId: "user:usr_1",
    });
    expect(changedDomainSameInstance).toBe(withInstance);

    const originFallback = computeSyncNamespace({
      serverInstanceId: null,
      serverOrigin: "https://a.example.com",
      workspaceId: WS_ID,
      principalId: "user:usr_1",
    });
    expect(originFallback).toBe(
      sha256Hex(`${LOCAL_SYNC_STORAGE_VERSION}|https://a.example.com|${WS_ID}|user:usr_1`).slice(0, 24),
    );
  });

  test("detectDomainMigration identifies origin migration on matching instance/workspace/principal", () => {
    const stored = {
      namespace: "ns_1",
      serverInstanceId: "inst_1",
      serverOrigin: "https://old.example.com",
      workspaceId: WS_ID,
      principalId: "user:usr_1",
      updatedAt: "2026-12-07T00:00:00.000Z",
    };

    expect(
      detectDomainMigration(stored, {
        serverOrigin: "https://new.example.com",
        serverInstanceId: "inst_1",
        workspaceId: WS_ID,
        principalId: "user:usr_1",
      }),
    ).toEqual({
      migrated: true,
      previousOrigin: "https://old.example.com",
      nextOrigin: "https://new.example.com",
    });

    expect(
      detectDomainMigration(stored, {
        serverOrigin: "https://new.example.com",
        serverInstanceId: "inst_other",
        workspaceId: WS_ID,
        principalId: "user:usr_1",
      }),
    ).toEqual({ migrated: false });
  });

  test("checkAccountSwitchGuard blocks on pending mutations, dead letters, or un-uploaded blobs", async () => {
    const outbox = new MemoryOutboxStore("ns_guard");
    expect(await checkAccountSwitchGuard(outbox)).toEqual({
      blocked: false,
      pendingCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
    });

    const attId = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    await outbox.putPendingBlob({
      attachmentId: attId,
      documentId: null,
      filename: "a.png",
      mimeType: "image/png",
      byteSize: 3,
      sha256: sha256Hex("abc"),
      bytes: new Uint8Array([1, 2, 3]),
      status: "uploaded",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });
    expect((await checkAccountSwitchGuard(outbox)).blocked).toBe(false);

    await outbox.updatePendingBlob(attId, { status: "pending_upload" });
    expect(await checkAccountSwitchGuard(outbox)).toEqual({
      blocked: true,
      pendingCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 1,
      mergeReviewCount: 0,
    });

    await outbox.putDeadLetter({
      mutationId: "mut_dead",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: "topo:spaces",
      dependsOn: [],
      op: { op: "object.lifecycle", entityType: "space", entityId: SPC_A, transition: "delete" },
      errorCode: "FORBIDDEN",
      errorMessage: "Denied",
      failedAt: "2026-12-07T00:00:00.000Z",
      retryable: false,
    });
    expect(await checkAccountSwitchGuard(outbox)).toEqual({
      blocked: true,
      pendingCount: 0,
      conflictCount: 0,
      deadLetterCount: 1,
      pendingBlobCount: 1,
      mergeReviewCount: 0,
    });
  });

  test("checkAccountSwitchGuard counts conflicts and unresolved merge reviews, and ignores dismissed reviews", async () => {
    const outbox = new MemoryOutboxStore("ns_guard_conflicts");
    const record = {
      mutationId: "mut_conflict",
      clientId: "cli_1",
      clientSeq: 2,
      partitionKey: "doc:doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      dependsOn: [],
      op: {
        op: "prose.patch" as const,
        documentId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
        baseVersion: 1,
        baseContentSha256: sha256Hex("base"),
        contentMarkdown: "UNSENT42",
        contentSha256: sha256Hex("UNSENT42"),
        referencedAttachmentIds: [],
      },
      status: "conflict" as const,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(record);
    expect(await checkAccountSwitchGuard(outbox)).toMatchObject({
      blocked: true,
      pendingCount: 0,
      conflictCount: 1,
    });

    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation(record.mutationId);
    });
    expect((await checkAccountSwitchGuard(outbox)).blocked).toBe(false);

    const review = {
      id: "amr_01ARZ3NDEKTSV4RRFFQ69G5FA1",
      documentId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
      baseVersion: 1,
      mergedVersion: 2,
      baseContentMarkdown: "base",
      mergedContentMarkdown: "merged",
      orphanedCommentIds: [],
      mergedAt: "2026-12-07T00:00:00.000Z",
      dismissed: false,
    };
    await outbox.putMergeReview(review);
    expect(await checkAccountSwitchGuard(outbox)).toMatchObject({
      blocked: true,
      mergeReviewCount: 1,
    });

    await outbox.dismissMergeReview(review.id);
    expect(await checkAccountSwitchGuard(outbox)).toMatchObject({
      blocked: false,
      mergeReviewCount: 0,
    });
  });


});

describe("partitioner, dependencies, tiered packing, and outbox compaction", () => {
  test("derivePartitionKey and getOpTier classify all operation families accurately", () => {
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const tskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const cmtId = asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const tplId = asTemplateId("tpl_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const viewId = asSavedViewId("view_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const nodId = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA1");

    expect(
      derivePartitionKey({
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId: SPC_A, kind: "outline", title: "Daily", dailyDate: "2026-12-07", contentMarkdown: "" },
      }),
    ).toBe("daily:2026-12-07");

    expect(
      derivePartitionKey({
        op: "object.upsert",
        entityType: "task",
        entityId: tskId,
        payload: { spaceId: SPC_A, title: "Inbox Task" },
      }),
    ).toBe(`tsk:${tskId}`);

    expect(
      derivePartitionKey({
        op: "daily.append",
        entityId: "daily:2026-12-07",
        date: "2026-12-07",
        nodeId: nodId,
        input: { contentMarkdown: "Task" },
      }),
    ).toBe("daily:2026-12-07");

    expect(
      derivePartitionKey({
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: cmtId,
        targetType: "document",
        targetId: docId,
        spaceId: SPC_A,
        input: {
          targetType: "document",
          targetId: docId,
          bodyMarkdown: "Note",
        },
      }),
    ).toBe(`cmt:${cmtId}`);

    expect(derivePartitionKey({ op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "A" } })).toBe(
      "topo:spaces",
    );
    expect(derivePartitionKey({ op: "object.lifecycle", entityType: "document_template", entityId: tplId, transition: "delete" })).toBe(
      `tpl:${tplId}`,
    );
    expect(derivePartitionKey({ op: "object.lifecycle", entityType: "saved_view", entityId: viewId, transition: "delete" })).toBe(
      `view:${viewId}`,
    );
    expect(derivePartitionKey({ op: "object.patch", entityType: "user_preferences", entityId: "user:1", patch: {} })).toBe(
      "prefs:self",
    );

    expect(getOpTier({ op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "A" } })).toBe(1);
    expect(getOpTier({ op: "object.lifecycle", entityType: "document_template", entityId: tplId, transition: "delete" })).toBe(2);
    expect(
      getOpTier({
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId: SPC_A, kind: "article", title: "T", contentMarkdown: "" },
      }),
    ).toBe(3);
    expect(getOpTier({ op: "object.lifecycle", entityType: "document", entityId: docId, transition: "trash" })).toBe(4);
  });

  test("deriveMutationDependencies and packPushBatch enforce causal tiers and isolate blocked partitions", async () => {
    const outbox = new MemoryOutboxStore("ns_pack");
    const doc1 = createClientDeterministicId(ID_PREFIXES.document);
    const doc2 = createClientDeterministicId(ID_PREFIXES.document);
    const blockedDoc = createClientDeterministicId(ID_PREFIXES.document);

    // Enqueue child update BEFORE space create? Actually space create first, then doc1, then view, then mirror.
    const mSpace = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: { op: "object.upsert", entityType: "space", entityId: SPC_B, payload: { name: "Space B" } },
      nowIso: "2026-12-07T00:00:00.000Z",
      nowMs: 1000,
    });
    const mSchema = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "upsert",
        entityId: asEntityPropertySchemaId("eps_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
        entityType: "document",
        scopeType: "space",
        scopeId: SPC_B,
        fields: [],
      },
      nowIso: "2026-12-07T00:00:01.000Z",
      nowMs: 1001,
    });
    const mDoc1Create = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: doc1,
        payload: { spaceId: SPC_B, kind: "outline", title: "Doc1", contentMarkdown: "" },
      },
      nowIso: "2026-12-07T00:00:02.000Z",
      nowMs: 1002,
    });
    expect(mDoc1Create.dependsOn).toContain(mSpace.mutationId);
    expect(mDoc1Create.dependsOn).toContain(mSchema.mutationId);

    const mirrorNod = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const mOutlineDoc1 = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "outline.batch",
        entityId: doc1,
        operations: [{ op: "create", id: mirrorNod, parentNodeId: null, contentMarkdown: "Origin" }],
      },
      nowIso: "2026-12-07T00:00:03.000Z",
      nowMs: 1003,
    });
    const mDoc2Create = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: doc2,
        payload: { spaceId: SPC_B, kind: "outline", title: "Doc2", contentMarkdown: "" },
      },
      nowIso: "2026-12-07T00:00:04.000Z",
      nowMs: 1004,
    });
    const mOutlineMirror = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "outline.batch",
        entityId: doc2,
        operations: [
          {
            op: "create",
            id: createClientDeterministicId(ID_PREFIXES.outlineNode),
            parentNodeId: null,
            mirrorOfNodeId: mirrorNod,
            contentMarkdown: "Mirror",
          },
        ],
      },
      nowIso: "2026-12-07T00:00:05.000Z",
      nowMs: 1005,
    });
    expect(mOutlineMirror.dependsOn).toContain(mDoc2Create.mutationId);
    expect(mOutlineMirror.dependsOn).toContain(mOutlineDoc1.mutationId);

    // Add a conflicted partition that must NOT block healthy partitions.
    await outbox.enqueue({
      mutationId: "mut_conflict_head",
      clientId: "cli_1",
      clientSeq: 99,
      partitionKey: `doc:${blockedDoc}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: blockedDoc,
        baseVersion: 1,
        baseContentSha256: sha256Hex("base"),
        contentMarkdown: "conflict",
        contentSha256: sha256Hex("conflict"),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:06.000Z",
      updatedAt: "2026-12-07T00:00:06.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const all = await outbox.listMutations();
    const packed = packPushBatch(all, { now: 2000, maxItems: 50, maxBytes: 512 * 1024 });
    const packedIds = packed.map((m) => m.mutationId);
    expect(packedIds).not.toContain("mut_conflict_head");
    expect(packedIds.indexOf(mSpace.mutationId)).toBeLessThan(
      packedIds.indexOf(mDoc1Create.mutationId),
    );
    expect(packedIds.indexOf(mSchema.mutationId)).toBeLessThan(
      packedIds.indexOf(mDoc1Create.mutationId),
    );
    expect(packedIds.indexOf(mOutlineDoc1.mutationId)).toBeLessThan(
      packedIds.indexOf(mOutlineMirror.mutationId),
    );

    // Large single item is never starved even if maxBytes is tiny.
    const hugeDoc = createClientDeterministicId(ID_PREFIXES.document);
    const largeMutation: OutboxMutationRecord = {
      mutationId: "mut_huge",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${hugeDoc}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: hugeDoc,
        baseVersion: 1,
        baseContentSha256: sha256Hex("base"),
        contentMarkdown: "x".repeat(5000),
        contentSha256: sha256Hex("x".repeat(5000)),
        referencedAttachmentIds: [],
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const hugeBatch = packPushBatch([largeMutation], { now: 2000, maxItems: 10, maxBytes: 100 });
    expect(hugeBatch.length).toBe(1);
    expect(hugeBatch[0]?.mutationId).toBe("mut_huge");
  });

  test("OutboxCompactor preserves <=1 pending update_content across interleaved ops and respects trash/restore boundary", async () => {
    const outbox = new MemoryOutboxStore("ns_compact");
    const docNew = createClientDeterministicId(ID_PREFIXES.document);
    const docExisting = createClientDeterministicId(ID_PREFIXES.document);
    const att1 = createClientDeterministicId(ID_PREFIXES.attachment);
    const att2 = createClientDeterministicId(ID_PREFIXES.attachment);

    // 1. Fold prose.patch into pending object.upsert(document)
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docNew,
        payload: {
          spaceId: SPC_A,
          kind: "outline",
          title: "Daily",
          dailyDate: "2026-12-07",
          referencedAttachmentIds: [att1],
          contentMarkdown: "v1",
        },
      },
      nowIso: "2026-12-07T00:00:00.000Z",
      nowMs: 1000,
    });
    const foldedCreate = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "prose.patch",
        documentId: docNew,
        baseVersion: 1,
        baseContentSha256: sha256Hex("v1"),
        contentMarkdown: "v2",
        contentSha256: sha256Hex("v2"),
        referencedAttachmentIds: [att2],
      },
      nowIso: "2026-12-07T00:00:01.000Z",
      nowMs: 1001,
    });
    expect(foldedCreate.op.op).toBe("object.upsert");
    if (foldedCreate.op.op === "object.upsert" && foldedCreate.op.entityType === "document") {
      expect(foldedCreate.op.payload.contentMarkdown).toBe("v2");
      expect(foldedCreate.op.payload.referencedAttachmentIds).toEqual([att1, att2]);
    }
    expect((await outbox.listMutations()).length).toBe(1);

    // 2. Interleaved document patch + entity_comment.create + prose.patch keeps exactly 1 pending prose.patch
    const u1 = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "prose.patch",
        documentId: docExisting,
        baseVersion: 4,
        baseContentSha256: sha256Hex("base4"),
        contentMarkdown: "body 1",
        contentSha256: sha256Hex("body 1"),
        referencedAttachmentIds: [],
      },
      nowIso: "2026-12-07T00:00:02.000Z",
      nowMs: 1002,
    });
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docExisting,
        patch: { title: "First", addTags: ["a", "b"] },
      },
      nowIso: "2026-12-07T00:00:03.000Z",
      nowMs: 1003,
    });
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: createClientDeterministicId(ID_PREFIXES.entityComment),
        targetType: "document",
        targetId: docExisting,
        spaceId: SPC_A,
        input: {
          targetType: "document",
          targetId: docExisting,
          bodyMarkdown: "body",
        },
      },
      nowIso: "2026-12-07T00:00:04.000Z",
      nowMs: 1004,
    });
    const u2 = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "prose.patch",
        documentId: docExisting,
        baseVersion: 5,
        baseContentSha256: sha256Hex("body 1"),
        contentMarkdown: "body 2",
        contentSha256: sha256Hex("body 2"),
        referencedAttachmentIds: [],
      },
      nowIso: "2026-12-07T00:00:05.000Z",
      nowMs: 1005,
    });
    expect(u2.mutationId).toBe(u1.mutationId);
    if (u2.op.op === "prose.patch") {
      expect(u2.op.baseVersion).toBe(4);
      expect(u2.op.contentMarkdown).toBe("body 2");
    }

    // 3. Coalesce patch before trash, do NOT coalesce across trash
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docExisting,
        patch: { title: "Second", addTags: ["c"], removeTags: ["a"] },
      },
      nowIso: "2026-12-07T00:00:06.000Z",
      nowMs: 1006,
    });
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: { op: "object.lifecycle", entityType: "document", entityId: docExisting, transition: "trash" },
      nowIso: "2026-12-07T00:00:07.000Z",
      nowMs: 1007,
    });
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: { op: "object.patch", entityType: "document", entityId: docExisting, patch: { title: "AfterTrash" } },
      nowIso: "2026-12-07T00:00:08.000Z",
      nowMs: 1008,
    });

    const docExistingMuts = await outbox.listMutations({ partitionKey: `doc:${docExisting}` });
    const patchMuts = docExistingMuts.filter((m) => m.op.op === "object.patch" && m.op.entityType === "document");
    expect(patchMuts.length).toBe(2);
    if (patchMuts[0]?.op.op === "object.patch" && patchMuts[0].op.entityType === "document") {
      expect(patchMuts[0].op.patch.title).toBe("Second");
      expect(patchMuts[0].op.patch.addTags).toEqual(["b", "c"]);
      expect(patchMuts[0].op.patch.removeTags).toEqual(["a"]);
    }

    // 4. Preferences patch deep merge
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: "user:1",
        patch: { layout: { sidebarMode: "doc" }, library: { sortBy: "title" } },
      },
      nowIso: "2026-12-07T00:00:09.000Z",
      nowMs: 1009,
    });
    const pref2 = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: "user:1",
        patch: { layout: { showFormatBar: true } },
      },
      nowIso: "2026-12-07T00:00:10.000Z",
      nowMs: 1010,
    });
    if (pref2.op.op === "object.patch" && pref2.op.entityType === "user_preferences") {
      expect(pref2.op.patch.layout?.sidebarMode).toBe("doc");
      expect(pref2.op.patch.layout?.showFormatBar).toBe(true);
      expect(pref2.op.patch.library?.sortBy).toBe("title");
    }
  });
});

describe("SyncEngine lifecycle, bootstrap, delta, oversize, CVR, checksums, and auth", () => {
  test("Two-stage bootstrap locks bootstrapStartSeq so concurrent writes are caught by trailing Mode B delta", async () => {
    const replica = new MemoryReplicaStore("ns_boot");
    const outbox = new MemoryOutboxStore("ns_boot");
    const search = new MemorySearchIndex();
    const docHot = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1", { title: "Hot" });
    const docCold = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2", { title: "Cold" });
    const docConcurrent = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA3", {
      title: "Concurrent During Bootstrap",
    });

    const pullModes: string[] = [];
    const transport = createMockTransport({
      pull: (req) => {
        pullModes.push(`${req.mode}:${req.cursor ?? "start"}:${req.lastSyncSeq}`);
        if (req.mode === "bootstrap_hot") {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_ep1",
            serverCurrentSeq: 10,
            bootstrapStartSeq: 10,
            scopeHash: "sh_1",
            entries: [
              {
                entityType: "document",
                entityId: docHot.id,
                op: "put",
                syncSeq: 5,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docHot.id,
                data: docHot,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 10,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        if (req.mode === "bootstrap_full" && !req.cursor) {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_ep1",
            serverCurrentSeq: 10,
            bootstrapStartSeq: 10,
            scopeHash: "sh_1",
            entries: [
              {
                entityType: "document",
                entityId: docHot.id,
                op: "put",
                syncSeq: 5,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docHot.id,
                data: docHot,
              },
            ],
            hasMore: true,
            nextCursor: "cur_full_p2",
            appliedSeq: 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        if (req.mode === "bootstrap_full" && req.cursor === "cur_full_p2") {
          // Concurrent write bumped server seq to 11 during pagination, while snapshotSeq stays 10!
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_ep1",
            serverCurrentSeq: 11,
            bootstrapStartSeq: 10,
            scopeHash: "sh_1",
            entries: [
              {
                entityType: "document",
                entityId: docCold.id,
                op: "put",
                syncSeq: 9,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docCold.id,
                data: docCold,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 10,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        // Trailing Mode B delta catches seq 11!
        expect(req.mode).toBe("delta");
        expect(req.lastSyncSeq).toBe(10);
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_ep1",
          serverCurrentSeq: 11,
          scopeHash: "sh_1",
          entries: [
            {
              entityType: "document",
              entityId: docConcurrent.id,
              op: "put",
              syncSeq: 11,
              spaceId: SPC_A,
              scopeRootType: "document",
              scopeRootId: docConcurrent.id,
              data: docConcurrent,
            },
          ],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 11,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      checksums: (req) => {
        expect(req.clientSyncSeq).toBe(11);
        const entities = [
          { id: docHot.id, seq: 5 },
          { id: docCold.id, seq: 9 },
          { id: docConcurrent.id, seq: 11 },
        ];
        const byBucket = new Map<number, { count: number; hi: number; lo: number }>();
        for (const e of entities) {
          const c = computeSyncEntityChecksum(e.id, e.seq);
          const prev = byBucket.get(c.bucket) ?? { count: 0, hi: 0, lo: 0 };
          byBucket.set(c.bucket, {
            count: prev.count + 1,
            hi: prev.hi + c.hashHi,
            lo: prev.lo + c.hashLo,
          });
        }
        return Promise.resolve({
          syncEpoch: "evt_ep1",
          serverCurrentSeq: 11,
          stale: false,
          buckets: [...byBucket.entries()].map(([bucket, v]) => ({
            entityType: "document" as const,
            bucket,
            count: v.count,
            hashHiSum: v.hi,
            hashLoSum: v.lo,
          })),
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_boot",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      searchIndex: search,
      now: () => 50_000,
    });
    await engine.start();
    await engine.syncNow();

    expect(pullModes).toEqual([
      "bootstrap_hot:start:0",
      "bootstrap_full:start:0",
      "bootstrap_full:cur_full_p2:0",
      "delta:start:10",
    ]);
    expect(engine.getState().bootstrapComplete).toBe(true);
    expect(engine.getState().lastSeq).toBe(11);
    expect(await replica.getEntity("document", docHot.id)).not.toBeNull();
    expect(await replica.getEntity("document", docCold.id)).not.toBeNull();
    expect(await replica.getEntity("document", docConcurrent.id)).not.toBeNull();
    expect(search.docs.size).toBe(3);
    await engine.stop();
  });

  test(">400KB outbound chunk upload, >400KB pull streaming + SHA-256 verification, and 413 batch halving", async () => {
    const replica = new MemoryReplicaStore("ns_big");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox = new MemoryOutboxStore("ns_big");

    const hugeMarkdown = "A".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 20_000);
    const hugeSha = sha256Hex(hugeMarkdown);
    const docHugeId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const docSmall1 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2");
    const docSmall2 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA3");
    const docPullOversize = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA4", {
      contentMarkdown: "B".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 5_000),
      version: 2,
    });
    const pullOversizeSha = sha256Hex(JSON.stringify(docPullOversize));

    const uploadedChunks: Array<{ sha256: string; index: number; total: number; bytes: number }> = [];
    const pushBatchSizes: number[] = [];
    let pushedHugeEnvelopeBlobSha: string | undefined;
    let pushedHugeInline: string | undefined;

    const transport = createMockTransport({
      uploadBlobChunk: (sha256, index, totalChunks, bytes) => {
        uploadedChunks.push({ sha256, index, total: totalChunks, bytes: bytes.byteLength });
        return Promise.resolve({
          sha256,
          chunkIndex: index,
          totalChunks,
          receivedChunks: index + 1,
          complete: index + 1 === totalChunks,
          byteSize: bytes.byteLength,
        });
      },
      push: (req) => {
        pushBatchSizes.push(req.mutations.length);
        if (req.mutations.length > 1) {
          const err = new Error("Payload Too Large") as Error & { status: number };
          err.status = 413;
          return Promise.reject(err);
        }
        const m = req.mutations[0]!;
        if (m.op.op === "prose.patch" && m.op.documentId === docHugeId) {
          pushedHugeEnvelopeBlobSha = m.op.contentBlobSha256;
          pushedHugeInline = m.op.contentMarkdown;
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          results: [
            {
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: getSyncOpContainerEntityId(m.op),
              newVersion: 2,
              syncSeq: 12,
            },
          ],
          workspaceSchemaVersion: 1,
        });
      },
      pull: (req) => {
        if (req.mode === "delta" && req.lastSyncSeq === 10) {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_epoch1",
            serverCurrentSeq: 13,
            scopeHash: "scope_1",
            entries: [
              {
                entityType: "document",
                entityId: docPullOversize.id,
                op: "put",
                syncSeq: 13,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docPullOversize.id,
                oversize: true,
                contentUrl: `/api/v1/sync/entities/document/${docPullOversize.id}`,
                contentSha256: pullOversizeSha,
                byteSize: JSON.stringify(docPullOversize).length,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 13,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 13,
          scopeHash: "scope_1",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 13,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      getOversizeEntity: () =>
        Promise.resolve({
          entityType: "document",
          entityId: docPullOversize.id,
          contentSha256: pullOversizeSha,
          data: docPullOversize,
        }),
    });

    const engine = new SyncEngine({
      namespace: "ns_big",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      checksumCooldownMs: 10_000_000,
      now: () => 100_000,
    });
    await engine.start();
    await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docHugeId,
      baseVersion: 1,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: hugeMarkdown,
      contentSha256: hugeSha,
      referencedAttachmentIds: [],
    });
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docSmall1,
      patch: { title: "S1" },
    });
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docSmall2,
      patch: { title: "S2" },
    });

    await engine.syncNow();

    // Batch 1 (size 3) uploads 2 chunks, hits HTTP 413, halves to 1, and the next POST re-uploads both chunks.
    expect(uploadedChunks.length).toBe(4);
    expect(uploadedChunks[0]?.bytes).toBe(SYNC_BLOB_CHUNK_MAX_BYTES);
    expect(uploadedChunks[0]?.sha256).toBe(hugeSha);
    expect(pushedHugeEnvelopeBlobSha).toBe(hugeSha);
    expect(pushedHugeInline).toBeUndefined();
    expect(pushBatchSizes[0]).toBe(3);
    expect(pushBatchSizes).toContain(1);
    expect((await outbox.listMutations()).length).toBe(0);

    const pulledStored = await replica.getEntity<DocumentRecord>("document", docPullOversize.id);
    expect(pulledStored?.oversize).toBe(true);
    expect(pulledStored?.data.contentMarkdown.length).toBe(SYNC_OVERSIZE_ENTITY_BYTES + 5_000);

    // Verify SHA-256 mismatch on oversize pull fails cleanly without storing bad data
    const badDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA5");
    const badTransport = createMockTransport({
      pull: () =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 14,
          bootstrapStartSeq: null,
          scopeHash: "scope_1",
          rebootstrapRequired: false,
          rebootstrapReason: null,
          entries: [
            {
              entityType: "document",
              entityId: badDocId,
              op: "put",
              syncSeq: 14,
              scopeRootType: "document",
              scopeRootId: badDocId,
              spaceId: null,
              oversize: true,
              contentUrl: `/api/v1/sync/entities/document/${badDocId}`,
              contentSha256: sha256Hex("expected"),
              byteSize: 500_000,
            },
          ],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 14,
        }),
      getOversizeEntity: () =>
        Promise.resolve({
          entityType: "document",
          entityId: badDocId,
          contentSha256: sha256Hex("expected"),
          data: makeDocRecord(badDocId, { contentMarkdown: "corrupted" }),
        }),
    });
    const engineBad = new SyncEngine({
      namespace: "ns_big",
      replicaStore: replica,
      outboxStore: outbox,
      transport: badTransport,
    });
    await engineBad.start();
    await engineBad.syncNow();
    expect(await replica.getEntity("document", badDocId)).toBeNull();
    expect(engineBad.getState().lastError).toContain("SHA-256 mismatch");
    await engine.stop();
    await engineBad.stop();
  });

  test("Mode C root CVR cascades deletions on scope narrowing and rebootstrapRequired preserves outbox", async () => {
    const replica = new MemoryReplicaStore("ns_cvr");
    const outbox = new MemoryOutboxStore("ns_cvr");
    const search = new MemorySearchIndex();

    const docRevoked = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1", {
      spaceId: SPC_B,
      title: "Secret",
    });
    const docKept = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2", {
      spaceId: SPC_A,
      title: "Allowed",
    });
    const docNew = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA3", {
      spaceId: SPC_A,
      title: "Newly Widened",
    });

    await replica.applyEntriesMonotonic(
      [
        {
          key: `space:${SPC_A}`,
          entityType: "space",
          entityId: SPC_A,
          spaceId: SPC_A,
          scopeRootType: "space",
          scopeRootId: SPC_A,
          syncSeq: 1,
          version: null,
          updatedAt: "2026-12-07T00:00:00.000Z",
          data: { id: SPC_A },
        },
        {
          key: `space:${SPC_B}`,
          entityType: "space",
          entityId: SPC_B,
          spaceId: SPC_B,
          scopeRootType: "space",
          scopeRootId: SPC_B,
          syncSeq: 2,
          version: null,
          updatedAt: "2026-12-07T00:00:00.000Z",
          data: { id: SPC_B },
        },
        {
          key: `document:${docRevoked.id}`,
          entityType: "document",
          entityId: docRevoked.id,
          spaceId: SPC_B,
          scopeRootType: "document",
          scopeRootId: docRevoked.id,
          syncSeq: 3,
          version: 1,
          updatedAt: docRevoked.updatedAt,
          data: docRevoked,
        },
        {
          key: `outline_node:nod_child_revoked_123456`,
          entityType: "outline_node",
          entityId: "nod_child_revoked_123456",
          spaceId: SPC_B,
          scopeRootType: "document",
          scopeRootId: docRevoked.id,
          syncSeq: 4,
          version: null,
          updatedAt: docRevoked.updatedAt,
          data: { id: "nod_child_revoked_123456" },
        },
        {
          key: `document:${docKept.id}`,
          entityType: "document",
          entityId: docKept.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docKept.id,
          syncSeq: 5,
          version: 1,
          updatedAt: docKept.updatedAt,
          data: docKept,
        },
      ],
      [],
      makeReadyMeta({ lastSeq: 10, scopeHash: "scope_old", lastChecksumAt: 99_999 }),
    );
    await search.upsertDocuments([
      {
        id: docRevoked.id,
        spaceId: SPC_B,
        title: "Secret",
        contentText: "Secret",
        tags: [],
        updatedAt: docRevoked.updatedAt,
      },
      {
        id: docKept.id,
        spaceId: SPC_A,
        title: "Allowed",
        contentText: "Allowed",
        tags: [],
        updatedAt: docKept.updatedAt,
      },
    ]);

    let cvrCalledWith: SyncPullCvrRoots | undefined;
    let triggerRebootstrap = false;
    const transport = createMockTransport({
      pull: (req) => {
        if (req.mode === "cvr_reconcile") {
          cvrCalledWith = req.cvrRoots;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_epoch1",
            serverCurrentSeq: 10,
            scopeHash: "scope_new",
            entries: [
              {
                entityType: "space",
                entityId: SPC_B,
                op: "del",
                syncSeq: 10,
                spaceId: SPC_B,
                scopeRootType: "space",
                scopeRootId: SPC_B,
              },
              {
                entityType: "document",
                entityId: docNew.id,
                op: "put",
                syncSeq: 10,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docNew.id,
                data: docNew,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        if (triggerRebootstrap && req.mode === "delta") {
          triggerRebootstrap = false;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_epoch_2",
            serverCurrentSeq: 20,
            scopeHash: "scope_new",
            rebootstrapRequired: true,
            rebootstrapReason: "epoch_mismatch",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            bootstrapStartSeq: null,
          });
        }
        if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_epoch_2",
            serverCurrentSeq: 20,
            bootstrapStartSeq: 20,
            scopeHash: "scope_new",
            entries: [
              {
                entityType: "document",
                entityId: docKept.id,
                op: "put",
                syncSeq: 20,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docKept.id,
                data: docKept,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 20,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 10,
          scopeHash: "scope_new",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 10,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_cvr",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      searchIndex: search,
      now: () => 100_000,
    });
    await engine.start();
    await engine.syncNow();

    expect(cvrCalledWith?.roots.find((r) => r.entityType === "space")?.entityIds).toEqual([SPC_A, SPC_B]);
    expect(cvrCalledWith?.roots.find((r) => r.entityType === "document")?.entityIds).toEqual([docRevoked.id, docKept.id]);
    expect(await replica.getEntity("space", SPC_B)).toBeNull();
    expect(await replica.getEntity("document", docRevoked.id)).toBeNull();
    expect(await replica.getEntity("outline_node", "nod_child_revoked_123456")).toBeNull();
    expect(await replica.getEntity("document", docNew.id)).not.toBeNull();
    expect(search.docs.has(docRevoked.id)).toBe(false);
    expect(search.docs.has(docNew.id)).toBe(true);

    // Now simulate rebootstrapRequired while outbox has an offline mutation:
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docKept.id,
      patch: { title: "Local Pending" },
    });
    // Temporarily fail push so pull runs or set offline/re-check via direct pull phase with server rejecting or skipping push:
    // Actually push runs before pull; let's test rebootstrap on an idle outbox + verify a blocked/conflict outbox record survives!
    await outbox.enqueue({
      mutationId: "mut_keep_across_rebootstrap",
      clientId: "cli_1",
      clientSeq: 500,
      partitionKey: `doc:${docKept.id}`,
      dependsOn: [],
      op: { op: "object.patch", entityType: "document", entityId: docKept.id, patch: { pinned: true } },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    // Clear pending one so push doesn't fail/consume, conflict one stays in outbox!
    const allMuts = await outbox.listMutations({ status: "pending" });
    await outbox.runAtomicOutboxTx(async (tx) => {
      for (const m of allMuts) await tx.deleteMutation(m.mutationId);
    });
    triggerRebootstrap = true;
    await engine.syncNow();

    expect(engine.getState().syncEpoch).toBe("evt_epoch_2");
    expect(await replica.getEntity("document", docNew.id)).toBeNull();
    expect(await replica.getEntity("document", docKept.id)).not.toBeNull();
    expect(await outbox.getMutation("mut_keep_across_rebootstrap")).not.toBeNull();
    await engine.stop();
  });

  test("15-min checksum drift repair pulls only drifted bucket and removes phantom local entity", async () => {
    const replica = new MemoryReplicaStore("ns_chk");
    const outbox = new MemoryOutboxStore("ns_chk");
    const docMissing = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1", { title: "Missing" });
    const docPhantom = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2", { title: "Phantom" });

    // Local has phantom at seq 8, missing docMissing at seq 9
    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${docPhantom.id}`,
          entityType: "document",
          entityId: docPhantom.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docPhantom.id,
          syncSeq: 8,
          version: 1,
          updatedAt: docPhantom.updatedAt,
          data: docPhantom,
        },
      ],
      [],
      makeReadyMeta({ lastSeq: 10, lastChecksumAt: 0 }),
    );

    const serverChk = computeSyncEntityChecksum(docMissing.id, 9);
    let checksumCalls = 0;
    const repairedBuckets: number[][] = [];
    let currentTime = 20 * 60 * 1000;

    const transport = createMockTransport({
      checksums: () => {
        checksumCalls += 1;
        return Promise.resolve({
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 10,
          stale: false,
          buckets: [
            {
              entityType: "document",
              bucket: serverChk.bucket,
              count: 1,
              hashHiSum: serverChk.hashHi,
              hashLoSum: serverChk.hashLo,
            },
          ],
        });
      },
      pull: (req) => {
        if (req.bucketFilter) {
          repairedBuckets.push([...req.bucketFilter.buckets]);
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "evt_epoch1",
            serverCurrentSeq: 10,
            scopeHash: "scope_1",
            entries: [
              {
                entityType: "document",
                entityId: docMissing.id,
                op: "put",
                syncSeq: 9,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docMissing.id,
                data: docMissing,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 10,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 10,
          scopeHash: "scope_1",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 10,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_chk",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => currentTime,
    });
    await engine.start();
    await engine.syncNow();

    expect(checksumCalls).toBe(1);
    expect(repairedBuckets.length).toBe(1);
    expect(await replica.getEntity("document", docMissing.id)).not.toBeNull();
    // If docPhantom happened to share the same bucket, phantom delete removed it; if different bucket, its bucket also drifted and repaired!
    expect(await replica.getEntity("document", docPhantom.id)).toBeNull();

    // Within 15-minute cooldown, checksums is skipped
    currentTime += 5 * 60 * 1000;
    await engine.syncNow();
    expect(checksumCalls).toBe(1);

    // Past 15-minute cooldown, checksums runs again
    currentTime += 11 * 60 * 1000;
    await engine.syncNow();
    expect(checksumCalls).toBe(2);
    await engine.stop();
  });

  test("401 SESSION_EXPIRED pauses while preserving stores and resumes on relogin; TOKEN_REVOKED wipes replica/search only", async () => {
    const replica = new MemoryReplicaStore("ns_auth");
    const outbox = new MemoryOutboxStore("ns_auth");
    const search = new MemorySearchIndex();
    const doc = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${doc.id}`,
          entityType: "document",
          entityId: doc.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: doc.id,
          syncSeq: 5,
          version: 1,
          updatedAt: doc.updatedAt,
          data: doc,
        },
      ],
      [],
      makeReadyMeta({ lastSeq: 5 }),
    );
    await search.upsertDocuments([
      {
        id: doc.id,
        spaceId: SPC_A,
        title: doc.title,
        contentText: doc.contentText,
        tags: [],
        updatedAt: doc.updatedAt,
      },
    ]);

    let authMode: "expired" | "ok" | "revoked" = "expired";
    const authActions: SyncAuthAction[] = [];
    let revokedCleaned = false;

    const transport = createMockTransport({
      push: (req) => {
        if (authMode === "expired") {
          const err = new Error("Expired") as Error & { status: number; code: string };
          err.status = 401;
          err.code = "SESSION_EXPIRED";
          return Promise.reject(err);
        }
        if (authMode === "revoked") {
          const err = new Error("Revoked") as Error & { status: number; code: string };
          err.status = 401;
          err.code = "TOKEN_REVOKED";
          return Promise.reject(err);
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 6,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: getSyncOpContainerEntityId(m.op),
            newVersion: 2,
            syncSeq: 6,
          })),
          workspaceSchemaVersion: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_auth",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      searchIndex: search,
      onAuthAction: (action) => {
        authActions.push(action);
      },
      onRevokedCleanup: () => {
        revokedCleaned = true;
      },
    });
    await engine.start();
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: doc.id,
      patch: { title: "Draft" },
    });
    await engine.syncNow();

    expect(engine.getState().phase).toBe("paused_session_expired");
    expect(authActions[0]?.kind).toBe("session_expired");
    expect(await replica.getEntity("document", doc.id)).not.toBeNull();
    expect((await outbox.listMutations()).length).toBe(1);
    expect(search.docs.size).toBe(1);

    // Relogin resumes cleanly
    authMode = "ok";
    await engine.resumeAfterRelogin();
    expect(engine.getState().phase).toBe("idle");
    expect((await outbox.listMutations()).length).toBe(0);

    // Token revocation wipes replica & search while preserving outbox for escape export
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: doc.id,
      patch: { title: "Escape Draft" },
    });
    authMode = "revoked";
    await engine.syncNow();

    expect(engine.getState().phase).toBe("revoked");
    expect(authActions[1]?.kind).toBe("token_revoked");
    expect(revokedCleaned).toBe(true);
    expect(await replica.getEntity("document", doc.id)).toBeNull();
    expect(search.docs.size).toBe(0);
    const bundle = await engine.exportEscapeBundle();
    expect(bundle.mutations.length).toBe(1);
    await engine.stop();
  });

  test("8s Lie-Fi timeout circuit breaker applies exponential backoff (1s->2s->4s->8s->16s->30s) and logs diagnostic", async () => {
    const replica = new MemoryReplicaStore("ns_liefi");
    await replica.putMeta(makeReadyMeta());
    const outbox = new MemoryOutboxStore("ns_liefi");
    let nowMs = 1_000_000;

    const transport = createMockTransport({
      push: (_req, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Aborted", "TimeoutError"));
            },
            { once: true },
          );
        }),
    });

    const engine = new SyncEngine({
      namespace: "ns_liefi",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      requestTimeoutMs: 25,
      now: () => nowMs,
    });
    await engine.start();
    const mut = await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
      patch: { title: "Timeout" },
    });

    const expectedDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      await engine.syncNow();
      const stored = await outbox.getMutation(mut.mutationId);
      expect(stored?.status).toBe("pending");
      expect(stored?.retryCount).toBe(i + 1);
      expect(stored?.nextRetryAt).toBe(nowMs + expectedDelays[i]!);
      nowMs = stored!.nextRetryAt;
    }

    const diags = await engine.listDiagnostics();
    expect(diags.length).toBeGreaterThanOrEqual(expectedDelays.length);
    await engine.stop();
  });
});

describe("A->B->C rebase, conflicts, redirects, dead letters, attachments, drafts, quota & diagnostics", () => {
  test("A->B->C merged rebase updates B, invokes editorRebaseBridge, creates MergeReview, and supports rollbackMergeReview", async () => {
    const replica = new MemoryReplicaStore("ns_rebase");
    const outbox = new MemoryOutboxStore("ns_rebase");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const baseMd = "# Title\n\n## Section A\nBase A\n\n## Section B\nBase B\n";
    const localAMd = "# Title\n\n## Section A\nLocal A\n\n## Section B\nBase B\n";
    const localBMd = "# Title\n\n## Section A\nLocal A + B\n\n## Section B\nBase B\n";
    const serverMergedMd = "# Title\n\n## Section A\nLocal A\n\n## Section B\nServer B\n";

    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 5,
          version: 1,
          updatedAt: "2026-12-07T00:00:00.000Z",
          data: makeDocRecord(docId, { version: 1, contentMarkdown: baseMd }),
        },
      ],
      [],
      makeReadyMeta({ lastSeq: 5, lastChecksumAt: 99_999 }),
    );

    const editorEvents: ActiveEditorRebaseEvent[] = [];
    const bridge: ActiveEditorRebaseBridge = {
      applyNonDestructiveRebase: (ev) => {
        editorEvents.push(ev);
        return Promise.resolve({ applied: true, currentSha256: ev.expectedBaseSha256 });
      },
    };

    let pushCount = 0;
    const pushedOps: Array<{ baseVersion: number; contentMarkdown?: string | undefined }> = [];
    const transport = createMockTransport({
      push: (req) => {
        pushCount += 1;
        const m = req.mutations[0]!;
        if (m.op.op === "prose.patch") {
          pushedOps.push({
            baseVersion: m.op.baseVersion,
            contentMarkdown: m.op.contentMarkdown,
          });
        }
        if (pushCount === 1) {
          // Concurrent user edit B arrives while A is in-flight!
          return Promise.resolve().then(async () => {
            await engine.enqueueMutation({
              op: "prose.patch",
              documentId: docId,
              baseVersion: 1,
              baseContentSha256: sha256Hex(localAMd),
              contentMarkdown: localBMd,
              contentSha256: sha256Hex(localBMd),
              referencedAttachmentIds: [],
            });
            return {
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: "evt_epoch1",
              serverCurrentSeq: 6,
              results: [
                {
                  mutationId: m.mutationId,
                  status: "merged" as const,
                  canonicalEntityId: docId,
                  newVersion: 3,
                  syncSeq: 6,
                  entity: makeDocRecord(docId, {
                    version: 3,
                    contentMarkdown: serverMergedMd,
                  }),
                  mergeReview: {
                    documentId: docId,
                    baseVersion: 1,
                    mergedVersion: 3,
                    mergedByAgentOrMultiSection: true,
                    autoMergedSections: 2,
                    orphanedCommentIds: [asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5FA1")],
                    mergedAt: "2026-12-07T00:01:00.000Z",
                  },
                },
              ],
              workspaceSchemaVersion: 1,
            };
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 7,
          results: [
            {
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: docId,
              newVersion: 4,
              syncSeq: 7,
              entity: makeDocRecord(docId, {
                version: 4,
                contentMarkdown:
                  m.op.op === "prose.patch"
                    ? (m.op.contentMarkdown ?? "")
                    : "",
              }),
            },
          ],
          workspaceSchemaVersion: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_rebase",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      editorRebaseBridge: bridge,
      now: () => 5_000,
    });
    await engine.start();
    await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(baseMd),
      contentMarkdown: localAMd,
      contentSha256: sha256Hex(localAMd),
      referencedAttachmentIds: [],
    });
    await engine.syncNow();

    // A merged at v3, B rebased cleanly onto v3 and pushed immediately in the same push loop!
    expect(pushCount).toBe(2);
    expect(pushedOps[0]?.baseVersion).toBe(1);
    expect(pushedOps[1]?.baseVersion).toBe(3);
    expect(pushedOps[1]?.contentMarkdown).toContain("Local A + B");
    expect(pushedOps[1]?.contentMarkdown).toContain("Server B");
    expect(editorEvents.length).toBe(1);
    expect(editorEvents[0]?.expectedBaseSha256).toBe(sha256Hex(localAMd));
    expect(editorEvents[0]?.mergedVersion).toBe(3);
    expect(editorEvents[0]?.orphanedCommentIds).toEqual([
      asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
    ]);

    const reviews = await engine.listMergeReviews();
    expect(reviews.length).toBe(1);
    expect(reviews[0]?.baseContentMarkdown).toBe(localAMd);

    const rollbackMut = await engine.rollbackMergeReview(reviews[0]!.id);
    if (rollbackMut.op.op === "prose.patch") {
      expect(rollbackMut.op.baseVersion).toBe(4);
      expect(rollbackMut.op.contentMarkdown).toBe(localAMd);
    }
    expect((await engine.listMergeReviews())[0]?.dismissed).toBe(true);
    await engine.stop();
  });

  test("Conflict folds queued B into A, pauses only conflicted partition, and resolves via all 4 modes", async () => {
    const replica = new MemoryReplicaStore("ns_conf");
    const outbox = new MemoryOutboxStore("ns_conf");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));

    const docConflict = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const docOther = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2");

    const engineRef: { current: SyncEngine | undefined } = { current: undefined };
    const pushedDocIds: string[] = [];
    let simulateConflict = true;
    let injectFollowupOnce = true;

    const transport = createMockTransport({
      push: async (req) => {
        const results: SyncPushMutationResult[] = [];
        for (const m of req.mutations) {
          const primaryId = getSyncOpContainerEntityId(m.op);
          pushedDocIds.push(primaryId);
          if (primaryId === docConflict && simulateConflict) {
            if (injectFollowupOnce) {
              injectFollowupOnce = false;
              // Simulate user typing B while A is in-flight!
              await engineRef.current?.enqueueMutation({
                op: "prose.patch",
                documentId: docConflict,
                baseVersion: 1,
                baseContentSha256: sha256Hex("base"),
                contentMarkdown: "local A + B",
                contentSha256: sha256Hex("local A + B"),
                referencedAttachmentIds: [],
              });
            }
            results.push({
              mutationId: m.mutationId,
              status: "conflict",
              canonicalEntityId: docConflict,
              conflict: {
                reason: "overlapping_changes",
                baseVersion: 1,
                serverVersion: 3,
                ancestorMarkdown: "base",
                serverMarkdown: "server C",
                localMarkdown:
                  m.op.op === "prose.patch"
                    ? (m.op.contentMarkdown ?? "local A")
                    : "local A",
              },
            });
          } else {
            results.push({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: primaryId,
              newVersion: 4,
              syncSeq: 12,
              entity: makeDocRecord(primaryId, { version: 4 }),
            });
          }
        }
        return {
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          results,
          workspaceSchemaVersion: 1,
        };
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_conf",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => 50_000,
    });
    engineRef.current = engine;
    await engine.start();

    const mConflict = await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docConflict,
      baseVersion: 1,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: "local A",
      contentSha256: sha256Hex("local A"),
      referencedAttachmentIds: [],
    });
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docOther,
      patch: { title: "Healthy Partition" },
    });
    await engine.syncNow();

    // Conflict folded B into A and left ONLY A in conflict, while docOther synced cleanly.
    const conflicts = await outbox.listMutations({ status: "conflict" });
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]?.mutationId).toBe(mConflict.mutationId);
    expect(conflicts[0]?.conflictDetail?.localContentMarkdown).toBe("local A + B");
    expect((await outbox.listMutations({ partitionKey: `doc:${docConflict}` })).length).toBe(1);
    expect((await outbox.listMutations({ partitionKey: `doc:${docOther}` })).length).toBe(0);

    // 1. KeepLocal mints a fresh mutationId (never reuses conflicted mutationId) and updates baseVersion
    await engine.resolveConflictKeepLocal(mConflict.mutationId);
    expect(await outbox.getMutation(mConflict.mutationId)).toBeNull();
    let pendingList = await outbox.listMutations({ partitionKey: `doc:${docConflict}`, status: "pending" });
    expect(pendingList).toHaveLength(1);
    let kept = pendingList[0];
    expect(kept?.mutationId).not.toBe(mConflict.mutationId);
    expect(kept?.derivedFromMutationId).toBe(mConflict.mutationId);
    if (kept?.op.op === "prose.patch") {
      expect(kept.op.baseVersion).toBe(3);
      expect(kept.op.contentMarkdown).toBe("local A + B");
    }

    // Re-trigger conflict to test ManualMerge (also mints a fresh mutationId)
    await engine.syncNow();
    const keptIdAfterKeepLocal = kept!.mutationId;
    await engine.resolveConflictManualMerge(keptIdAfterKeepLocal, "manual merged");
    expect(await outbox.getMutation(keptIdAfterKeepLocal)).toBeNull();
    pendingList = await outbox.listMutations({ partitionKey: `doc:${docConflict}`, status: "pending" });
    expect(pendingList).toHaveLength(1);
    kept = pendingList[0];
    expect(kept?.mutationId).not.toBe(keptIdAfterKeepLocal);
    expect(kept?.derivedFromMutationId).toBe(keptIdAfterKeepLocal);
    if (kept?.op.op === "prose.patch") {
      expect(kept.op.contentMarkdown).toBe("manual merged");
      expect(kept.op.baseVersion).toBe(3);
    }

    // Re-trigger conflict to test DuplicateAsNew
    await engine.syncNow();
    const keptIdAfterManualMerge = kept!.mutationId;
    const dupCreate = await engine.resolveConflictDuplicateAsNew(keptIdAfterManualMerge, {
      spaceId: SPC_A,
      title: "Conflict Copy",
      kind: "article",
    });
    expect(await outbox.getMutation(keptIdAfterManualMerge)).toBeNull();
    expect((await replica.getEntity<DocumentRecord>("document", docConflict))?.data.contentMarkdown).toBe(
      "server C",
    );
    expect(dupCreate.op.op).toBe("object.upsert");
    if (dupCreate.op.op === "object.upsert" && dupCreate.op.entityType === "document") {
      expect(dupCreate.op.payload.sourceMeta).toEqual({ duplicateOf: docConflict });
      expect(dupCreate.op.payload.contentMarkdown).toBe("manual merged");
    }

    // AcceptServer directly
    simulateConflict = true;
    const m2 = await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docConflict,
      baseVersion: 3,
      baseContentSha256: sha256Hex("server C"),
      contentMarkdown: "discard me",
      contentSha256: sha256Hex("discard me"),
      referencedAttachmentIds: [],
    });
    // Clear dupCreate so push runs cleanly on m2
    await outbox.runAtomicOutboxTx(async (tx) => tx.deleteMutation(dupCreate.mutationId));
    await engine.syncNow();
    await engine.resolveConflictAcceptServer(m2.mutationId);
    expect(await outbox.getMutation(m2.mutationId)).toBeNull();
    simulateConflict = false;
    await engine.stop();
  });

  test("Daily redirect rewrites outbox aliases & blobs, and rejected mutation dead-letters & blocks transitive dependents", async () => {
    const replica = new MemoryReplicaStore("ns_redir");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox = new MemoryOutboxStore("ns_redir");

    const clientDailyDoc = createClientDeterministicId(ID_PREFIXES.document);
    const canonicalDailyDoc = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA9");
    const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const badSpaceId = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA9");
    const blockedDocId = createClientDeterministicId(ID_PREFIXES.document);

    const staged = await (async () => {
      const eng = new SyncEngine({
        namespace: "ns_redir",
        replicaStore: replica,
        outboxStore: outbox,
        transport: createMockTransport({}),
      });
      return eng.stageOfflineAttachment({
        documentId: clientDailyDoc,
        filename: "pic.png",
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2, 3, 4]),
      });
    })();

    const uploadedDocIds: Array<string | undefined> = [];
    const pushedEntityIds: string[] = [];
    const engineRef: { current: SyncEngine | undefined } = { current: undefined };
    let queuedOutlineDuringInFlight = false;

    const transport = createMockTransport({
      push: async (req) => {
        const results: SyncPushMutationResult[] = [];
        for (const m of req.mutations) {
          const primaryId = getSyncOpContainerEntityId(m.op);
          pushedEntityIds.push(primaryId);
          if (m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === clientDailyDoc) {
            if (!queuedOutlineDuringInFlight) {
              queuedOutlineDuringInFlight = true;
              // Enqueue child outline.batch while document create is in-flight so settlePushResult
              // must rewrite the outbox op & partitionKey to canonicalDailyDoc before the next batch!
              await engineRef.current?.enqueueMutation({
                op: "outline.batch",
                entityId: clientDailyDoc,
                operations: [{ op: "create", id: nodeId, parentNodeId: null, contentMarkdown: "Task" }],
              });
            }
            results.push({
              mutationId: m.mutationId,
              status: "redirected",
              entityType: "document",
              entityId: clientDailyDoc,
              canonicalEntityId: canonicalDailyDoc,
              entity: makeDocRecord(canonicalDailyDoc, {
                kind: "outline",
                dailyDate: "2026-12-07",
                contentMarkdown: `![pic](/api/v1/attachments/${staged.attachmentId}/download)`,
              }),
            });
          } else if (m.op.op === "object.upsert" && m.op.entityType === "space" && m.op.entityId === badSpaceId) {
            results.push({
              mutationId: m.mutationId,
              status: "rejected",
              errorCode: "FORBIDDEN",
              errorMessage: "No permission to create space",
            });
          } else if (
            m.op.op === "object.upsert" &&
            m.op.entityType === "document" &&
            m.op.payload.spaceId === badSpaceId
          ) {
            results.push({
              mutationId: m.mutationId,
              status: "rejected",
              errorCode: "NOT_FOUND",
              errorMessage: "Space not found",
            });
          } else {
            results.push({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: primaryId,
              newVersion: 2,
              syncSeq: 15,
            });
          }
        }
        return {
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 15,
          results,
          workspaceSchemaVersion: 1,
        };
      },
      uploadAttachment: (input) => {
        uploadedDocIds.push(input.documentId);
        return Promise.resolve({
          attachment: {
            id: input.id,
            workspaceId: WS_ID,
            documentId: input.documentId ?? null,
            mimeType: input.mimeType,
            byteSize: input.bytes.byteLength,
            sha256: input.sha256,
            storageKey: `att/${input.id}`,
            filename: input.filename,
            extractedText: null,
            extractionStatus: "none",
            uploadedByActorKey: null,
            draftLeaseExpiresAt: null,
            deletedAt: null,
            createdAt: "2026-12-07T00:00:00.000Z",
          },
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_redir",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => 50_000,
    });
    engineRef.current = engine;
    await engine.start();

    await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: clientDailyDoc,
      payload: {
        spaceId: SPC_A,
        kind: "outline",
        dailyDate: "2026-12-07",
        referencedAttachmentIds: [staged.attachmentId],
        title: "2026-12-07",
        contentMarkdown: `![pic](${staged.downloadUrl})`,
      },
    });
    const mBadSpace = await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "space",
      entityId: badSpaceId,
      payload: { name: "Forbidden" },
    });
    const mBlockedDoc = await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: blockedDocId,
      payload: { spaceId: badSpaceId, kind: "article", title: "Blocked", contentMarkdown: "" },
    });

    await engine.syncNow();

    // Redirected outline.batch pushed to canonicalDailyDoc, blob uploaded with canonicalDailyDoc!
    expect(pushedEntityIds).toContain(canonicalDailyDoc);
    expect(uploadedDocIds).toEqual([canonicalDailyDoc]);

    // Dead letter & blocked_by_dependency
    const dls = await outbox.listDeadLetters();
    expect(dls.length).toBe(1);
    expect(dls[0]?.mutationId).toBe(mBadSpace.mutationId);
    expect(dls[0]?.retryable).toBe(false);

    const blockedMut = await outbox.getMutation(mBlockedDoc.mutationId);
    expect(blockedMut?.status).toBe("blocked_by_dependency");
    expect(blockedMut?.lastErrorCode).toBe("DEPENDENCY_DEAD_LETTERED");

    // Retry dead letter unblocks dependent cleanly
    await engine.retryDeadLetter(mBadSpace.mutationId);
    expect((await outbox.listDeadLetters()).length).toBe(0);
    expect((await outbox.getMutation(mBadSpace.mutationId))?.status).toBe("pending");
    expect((await outbox.getMutation(mBlockedDoc.mutationId))?.status).toBe("pending");

    // Re-reject and discard dead letter with explicit preview confirmation to drop dependent cleanly
    await engine.syncNow();
    const badSpacePreview = await engine.previewDiscardDeadLetter(mBadSpace.mutationId);
    expect(badSpacePreview.affectedMutationIds).toEqual([mBadSpace.mutationId, mBlockedDoc.mutationId]);
    await engine.discardDeadLetter(mBadSpace.mutationId, {
      dependentAction: "drop",
      expectedAffectedIds: badSpacePreview.affectedMutationIds,
    });
    expect((await outbox.listDeadLetters()).length).toBe(0);
    expect(await outbox.getMutation(mBlockedDoc.mutationId)).toBeNull();
    await engine.stop();
  });

  test("Attachment create-first ordering, orphan skipping, undo-stack revival, and 24h GC", async () => {
    const replica = new MemoryReplicaStore("ns_att");
    const outbox = new MemoryOutboxStore("ns_att");
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const attId = createClientDeterministicId(ID_PREFIXES.attachment);
    const uploaded: string[] = [];
    let inUndoStack = false;

    const transport = createMockTransport({
      uploadAttachment: (input) => {
        uploaded.push(input.id);
        return Promise.resolve({
          attachment: {
            id: input.id,
            workspaceId: WS_ID,
            documentId: input.documentId ?? null,
            mimeType: input.mimeType,
            byteSize: input.bytes.byteLength,
            sha256: input.sha256,
            storageKey: `att/${input.id}`,
            filename: input.filename,
            extractedText: null,
            extractionStatus: "none",
            uploadedByActorKey: null,
            draftLeaseExpiresAt: null,
            deletedAt: null,
            createdAt: "2026-12-07T00:00:00.000Z",
          },
        });
      },
    });

    const mgr = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport,
    });

    await outbox.putPendingBlob({
      attachmentId: attId,
      documentId: docId,
      filename: "img.png",
      mimeType: "image/png",
      byteSize: 2,
      sha256: sha256Hex("hi"),
      bytes: new Uint8Array([1, 2]),
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });

    // Pending document create blocks blob upload!
    const mCreate = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId: SPC_A,
          kind: "article",
          title: "Img Doc",
          contentMarkdown: `![img](/api/v1/attachments/${attId}/download)`,
        },
      },
      nowIso: "2026-12-07T00:00:00.000Z",
      nowMs: 1000,
    });

    const flush1 = await mgr.flushPendingBlobs({ nowMs: 1000 });
    expect(flush1.deferredIds).toEqual([attId]);
    expect(uploaded.length).toBe(0);

    // Settle document create -> doc in replica, BUT now user removed attachment in latest update!
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: mCreate,
      result: {
        mutationId: mCreate.mutationId,
        status: "applied",
        canonicalEntityId: docId,
        newVersion: 1,
        syncSeq: 1,
        entity: makeDocRecord(docId, {
          contentMarkdown: `![img](/api/v1/attachments/${attId}/download)`,
        }),
      },
      nowIso: "2026-12-07T00:01:00.000Z",
    });
    await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      op: {
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: sha256Hex(`![img](/api/v1/attachments/${attId}/download)`),
        contentMarkdown: "Deleted image",
        contentSha256: sha256Hex("Deleted image"),
        referencedAttachmentIds: [],
      },
      nowIso: "2026-12-07T00:02:00.000Z",
      nowMs: 2000,
    });

    const flush2 = await mgr.flushPendingBlobs({ nowMs: 2000 });
    expect(flush2.orphanedIds).toEqual([attId]);
    expect(uploaded.length).toBe(0);
    expect((await outbox.getPendingBlob(attId))?.orphanedAt).not.toBeNull();

    // If present in undo stack, GC revives it and prevents deletion even past 24h!
    inUndoStack = true;
    const gcRevive = await mgr.runOrphanBlobGc({
      nowMs: 2000 + DEFAULT_ORPHAN_BLOB_GRACE_MS + 1000,
      isInUndoStack: () => inUndoStack,
    });
    expect(gcRevive.revivedCount).toBe(1);
    expect((await outbox.getPendingBlob(attId))?.orphanedAt).toBeNull();

    // Once out of undo stack, mark orphan then delete after 24h grace!
    inUndoStack = false;
    const tMark = 10_000_000;
    const gcMark = await mgr.runOrphanBlobGc({ nowMs: tMark });
    expect(gcMark.markedOrphanCount).toBe(1);
    expect(await outbox.getPendingBlob(attId)).not.toBeNull();

    const gcBefore24h = await mgr.runOrphanBlobGc({
      nowMs: tMark + DEFAULT_ORPHAN_BLOB_GRACE_MS - 1,
    });
    expect(gcBefore24h.deletedCount).toBe(0);

    const gcAfter24h = await mgr.runOrphanBlobGc({
      nowMs: tMark + DEFAULT_ORPHAN_BLOB_GRACE_MS,
    });
    expect(gcAfter24h.deletedCount).toBe(1);
    expect(await outbox.getPendingBlob(attId)).toBeNull();
  });

  test("Debounced drafts, follower isolation, quota degradation, 50-entry diagnostic ring, and SDK transport adapter", async () => {
    const replica = new MemoryReplicaStore("ns_misc");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox = new MemoryOutboxStore("ns_misc");

    // Follower elector never triggers network transport
    const leaderFlag = false;
    const broadcasts: LeaderElectionEvent[] = [];
    const followerElector: LeaderElector = {
      get isLeader() {
        return leaderFlag;
      },
      start(onChange) {
        onChange(leaderFlag);
        return Promise.resolve();
      },
      broadcast(ev) {
        broadcasts.push(ev);
      },
      release() {
        return Promise.resolve();
      },
    };

    let pushCount = 0;
    const followerEngine = new SyncEngine({
      namespace: "ns_misc",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: followerElector,
      transport: createMockTransport({
        push: () => {
          pushCount += 1;
          return Promise.reject(new Error("Follower must never push"));
        },
      }),
      localDebounceMs: 20,
    });

    await followerEngine.start();
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    followerEngine.enqueueDraftContent({
      documentId: docId,
      baseVersion: 1,
      contentMarkdown: "keystroke 1",
    });
    followerEngine.enqueueDraftContent({
      documentId: docId,
      baseVersion: 1,
      contentMarkdown: "keystroke 12",
    });
    await followerEngine.flushLocalDraftsNow();
    await followerEngine.syncNow();
    expect(pushCount).toBe(0);
    expect(broadcasts.some((b) => b.type === "sync_poke")).toBe(true);
    expect((await outbox.listMutations()).length).toBe(1);

    // 50-entry diagnostic ring buffer
    for (let i = 0; i < 65; i += 1) {
      await outbox.appendDiagnostic({
        id: `d_${i}`,
        timestamp: "2026-12-07T00:00:00.000Z",
        level: "info",
        phase: "pull",
        message: `msg_${i}`,
      });
    }
    const diags = await outbox.listDiagnostics();
    expect(diags.length).toBe(50);
    expect(diags[0]?.id).toBe("d_15");
    expect(diags[49]?.id).toBe("d_64");

    // QuotaExceededError degradation
    const quotaReplica = new MemoryReplicaStore("ns_quota");
    const quotaOutbox = new MemoryOutboxStore("ns_quota");
    const quotaSearch = new MemorySearchIndex();
    const origApply = quotaReplica.applyEntriesMonotonic.bind(quotaReplica);
    let quotaCalls = 0;
    quotaReplica.applyEntriesMonotonic = (entries, deletes, meta) => {
      quotaCalls += 1;
      if (quotaCalls <= 3) {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return origApply(entries, deletes, meta);
    };
    const degradedLevels: number[] = [];
    const quotaEngine = new SyncEngine({
      namespace: "ns_quota",
      replicaStore: quotaReplica,
      outboxStore: quotaOutbox,
      searchIndex: quotaSearch,
      leaderElector: new SingleTabLeaderElector(),
      transport: createMockTransport({}),
      onQuotaDegraded: (level) => {
        degradedLevels.push(level);
      },
    });
    await quotaEngine.start();
    await quotaEngine.syncNow();
    expect(degradedLevels).toEqual([1, 2, 3]);
    expect(quotaEngine.getState().phase).toBe("degraded_quota");
    expect(quotaEngine.getState().quotaDegradedLevel).toBe(3);

    // SDK transport structural adapter
    const sdkTransport = createSdkSyncTransport({
      auth: {
        whoami: () =>
          Promise.resolve({
            workspaceId: WS_ID,
            serverInstanceId: "srv_sdk",
            principalKind: "user",
            tokenId: null,
            userId: asUserId("usr_1"),
          }),
      },
      sync: {
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep",
            serverCurrentSeq: 1,
            results: req.mutations.map((m) => ({ mutationId: m.mutationId, status: "applied" })),
            workspaceSchemaVersion: 1,
          }),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_sdk",
            syncEpoch: "ep",
            serverCurrentSeq: 0,
            scopeHash: "s",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        checksums: () =>
          Promise.resolve({ syncEpoch: "ep", serverCurrentSeq: 0, stale: false, buckets: [] }),
        uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) =>
          Promise.resolve({
            sha256,
            chunkIndex,
            totalChunks,
            receivedChunks: 1,
            complete: true,
            byteSize: bytes.byteLength,
          }),
        getOversizeEntity: (entityType, entityId) =>
          Promise.resolve({ entityType, entityId, contentSha256: "abc", data: {} }),
      },
      attachments: {
        upload: (input) =>
          Promise.resolve({
            attachment: {
              id: input.id ?? asAttachmentId("att_1"),
              workspaceId: WS_ID,
              documentId: input.documentId ?? null,
              mimeType: input.mimeType ?? "application/octet-stream",
              byteSize: 1,
              sha256: input.sha256 ?? "abc",
              storageKey: "k",
              filename: input.filename,
              extractedText: null,
              extractionStatus: "none",
              uploadedByActorKey: null,
              draftLeaseExpiresAt: null,
              deletedAt: null,
              createdAt: "2026-12-07T00:00:00.000Z",
            },
          }),
      },
    });
    const whoami = await sdkTransport.whoami?.();
    expect(whoami).toEqual({
      workspaceId: WS_ID,
      actorKey: "user:usr_1",
      serverInstanceId: "srv_sdk",
    });

    await followerEngine.stop();
    await quotaEngine.stop();
  });

  test("rebuildReplicaOnly skips /sync/checksums right after bootstrap and on immediate subsequent syncs, avoiding 429", async () => {
    const replica = new MemoryReplicaStore("ns_rebuild_429");
    const outbox = new MemoryOutboxStore("ns_rebuild_429");
    const doc = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1", { title: "Safe Doc" });
    let checksumCalls = 0;
    const currentTime = 1_000_000;

    const transport = createMockTransport({
      pull: (req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "ep_rb",
          serverCurrentSeq: 3,
          bootstrapStartSeq: 3,
          scopeHash: "sh_rb",
          entries:
            req.mode === "bootstrap_full"
              ? [
                  {
                    entityType: "document",
                    entityId: doc.id,
                    op: "put",
                    syncSeq: 3,
                    spaceId: SPC_A,
                    scopeRootType: "document",
                    scopeRootId: doc.id,
                    data: doc,
                  },
                ]
              : [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 3,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        }),
      checksums: () => {
        checksumCalls += 1;
        return Promise.reject(Object.assign(new Error("429 Too Many Requests"), { status: 429, code: "RATE_LIMITED" }));
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_rebuild_429",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => currentTime,
    });
    await engine.start();
    await engine.rebuildReplicaOnly();
    // Immediate subsequent sync within the 15-minute cooldown must still skip /sync/checksums.
    await engine.syncNow();

    expect(checksumCalls).toBe(0);
    expect(engine.getState().lastError).toBeNull();
    expect(await replica.getEntity("document", doc.id)).not.toBeNull();
    await engine.stop();
  });

  test("verifyAndRepairReplica verifies drifted buckets and surfaces honest errors on 429/pending/offline", async () => {
    const replica = new MemoryReplicaStore("ns_verify_honest");
    const outbox = new MemoryOutboxStore("ns_verify_honest");
    const docServer = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FA8", { title: "Recovered" });
    const chk = computeSyncEntityChecksum(docServer.id, 12);

    let mode: "rate_limited" | "stale_then_ready" | "drift_repair" = "rate_limited";
    let staleCount = 0;

    const transport = createMockTransport({
      pull: (req) => {
        if (req.bucketFilter) {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "ep_v",
            serverCurrentSeq: 12,
            scopeHash: "sh_v",
            entries: [
              {
                entityType: "document",
                entityId: docServer.id,
                op: "put",
                syncSeq: 12,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: docServer.id,
                data: docServer,
              },
            ],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 12,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "ep_v",
          serverCurrentSeq: 12,
          scopeHash: "sh_v",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 12,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      checksums: () => {
        if (mode === "rate_limited") {
          return Promise.reject(
            Object.assign(new Error("Too Many Requests"), { status: 429, code: "RATE_LIMITED" }),
          );
        }
        if (mode === "stale_then_ready") {
          staleCount += 1;
          if (staleCount === 1) {
            return Promise.resolve({
              syncEpoch: "ep_v",
              serverCurrentSeq: 12,
              stale: true,
              buckets: [],
            });
          }
          return Promise.resolve({
            syncEpoch: "ep_v",
            serverCurrentSeq: 12,
            stale: true,
            buckets: [],
          });
        }
        return Promise.resolve({
          syncEpoch: "ep_v",
          serverCurrentSeq: 12,
          stale: false,
          buckets: [
            {
              entityType: "document",
              bucket: chk.bucket,
              count: 1,
              hashHiSum: chk.hashHi,
              hashLoSum: chk.hashLo,
            },
          ],
        });
      },
    });

    await replica.applyEntriesMonotonic(
      [],
      [],
      makeReadyMeta({ syncEpoch: "ep_v", lastSeq: 12, lastChecksumAt: 0 }),
    );
    const engine = new SyncEngine({
      namespace: "ns_verify_honest",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => 1_500_000,
    });
    await engine.start();

    let rateLimitedErr: unknown = null;
    try {
      await engine.verifyAndRepairReplica();
    } catch (err) {
      rateLimitedErr = err;
    }
    expect(rateLimitedErr).toMatchObject({
      name: "SyncEngineOperationError",
      code: "RATE_LIMITED",
    });

    mode = "stale_then_ready";
    let staleErr: unknown = null;
    try {
      await engine.verifyAndRepairReplica();
    } catch (err) {
      staleErr = err;
    }
    expect(staleErr).toMatchObject({
      name: "SyncEngineOperationError",
      code: "REPLICA_STALE",
    });

    mode = "drift_repair";
    const result = await engine.verifyAndRepairReplica();
    expect(result.repaired).toBe(true);
    expect(result.driftedBuckets).toBeGreaterThanOrEqual(1);
    expect(await replica.getEntity("document", docServer.id)).not.toBeNull();

    engine.setOnline(false);
    let offlineErr: unknown = null;
    try {
      await engine.verifyAndRepairReplica();
    } catch (err) {
      offlineErr = err;
    }
    expect(offlineErr).toBeInstanceOf(SyncEngineOperationError);
    await engine.stop();
  });

  test("settlePushResult classifies all permanent server rejection codes as non-retryable dead letters", async () => {
    const permanentCodes = [
      "UNAUTHORIZED",
      "SESSION_EXPIRED",
      "TOKEN_REVOKED",
      "FORBIDDEN",
      "NOT_FOUND",
      "VALIDATION_ERROR",
      "CONFLICT",
      "VERSION_CONFLICT",
      "INVALID_PARENT_CYCLE",
      "SECTION_NOT_FOUND",
      "HARD_DELETE_BLOCKED",
    ] as const;

    const replica = new MemoryReplicaStore("ns_perm_rej");
    const outbox = new MemoryOutboxStore("ns_perm_rej");

    for (let i = 0; i < permanentCodes.length; i += 1) {
      const code = permanentCodes[i]!;
      const suffix = String(i).padStart(2, "0");
      const docId = asDocumentId(`doc_01ARZ3NDEKTSV4RRFFQ69G5F${suffix}`);
      const rec = await enqueueWithCompaction(outbox, {
        clientId: "cli_1",
        op: { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "T" } },
        nowIso: "2026-12-07T00:00:00.000Z",
        nowMs: 1000 + i,
      });
      await settlePushResult({
        replicaStore: replica,
        outboxStore: outbox,
        mutation: rec,
        result: {
          mutationId: rec.mutationId,
          status: "rejected",
          errorCode: code,
          errorMessage: `Rejected with ${code}`,
        },
        nowIso: "2026-12-07T00:00:01.000Z",
      });
    }

    const dead = await outbox.listDeadLetters();
    expect(dead.length).toBe(permanentCodes.length);
    for (const item of dead) {
      expect(item.retryable).toBe(false);
    }
  });

  test("a VERSION_CONFLICT-rejected task patch is rebased without its stale token instead of dead-lettered", async () => {
    const replica = new MemoryReplicaStore("ns_task_version_rebase");
    const outbox = new MemoryOutboxStore("ns_task_version_rebase");
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FB1");
    const rec = await enqueueWithCompaction(outbox, {
      clientId: "cli_rebase",
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 1,
        patch: { completed: false },
      },
      nowIso: "2026-12-07T00:00:00.000Z",
      nowMs: 1000,
    });

    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: rec,
      result: {
        mutationId: rec.mutationId,
        status: "rejected",
        errorCode: "VERSION_CONFLICT",
        errorMessage: "Task version mismatch (expected 1, got 2)",
      },
      nowIso: "2026-12-07T00:00:01.000Z",
    });

    expect(await outbox.listDeadLetters()).toHaveLength(0);
    const remaining = await outbox.listMutations();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.mutationId).toBe(rec.mutationId);
    expect(remaining[0]?.status).toBe("pending");
    expect(remaining[0]?.op).toEqual({
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      patch: { completed: false },
    });

    // A token-free rebased patch cannot loop back into the rebase branch.
    const rebased = remaining[0]!;
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: rebased,
      result: {
        mutationId: rebased.mutationId,
        status: "rejected",
        errorCode: "VERSION_CONFLICT",
        errorMessage: "still conflicted",
      },
      nowIso: "2026-12-07T00:00:02.000Z",
    });
    expect(await outbox.listMutations()).toHaveLength(0);
    expect(await outbox.listDeadLetters()).toHaveLength(1);

    // Non-task ops keep the fail-closed dead-letter contract on version conflicts.
    const docRec = await enqueueWithCompaction(outbox, {
      clientId: "cli_rebase",
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB2"),
        expectedVersion: 3,
        patch: { title: "stale" },
      },
      nowIso: "2026-12-07T00:00:03.000Z",
      nowMs: 3000,
    });
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: docRec,
      result: {
        mutationId: docRec.mutationId,
        status: "rejected",
        errorCode: "VERSION_CONFLICT",
        errorMessage: "document version mismatch",
      },
      nowIso: "2026-12-07T00:00:04.000Z",
    });
    expect(await outbox.listMutations()).toHaveLength(0);
    expect(await outbox.listDeadLetters()).toHaveLength(2);
  });

  test("rapid online/offline flapping aborts in-flight push without backoff penalty and converges immediately on reconnect", async () => {
    const replica = new MemoryReplicaStore("ns_flap");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox = new MemoryOutboxStore("ns_flap");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

    let pushAttempts = 0;
    let firstAttemptAborted = false;
    let resolveFirstPushStarted!: () => void;
    const firstPushStarted = new Promise<void>((r) => {
      resolveFirstPushStarted = r;
    });

    const transport = createMockTransport({
      push: async (req, signal) => {
        pushAttempts += 1;
        if (pushAttempts === 1) {
          resolveFirstPushStarted();
          return new Promise<SyncPushResponse>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              firstAttemptAborted = true;
              reject(new Error("aborted by offline flap"));
            });
          });
        }
        return {
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied",
            canonicalEntityId: getSyncOpContainerEntityId(m.op),
            newVersion: 2,
            syncSeq: 12,
          })),
          workspaceSchemaVersion: 1,
        };
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_flap",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 60_000,
      now: () => 50_000,
    });
    await engine.start();

    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docId,
      patch: { title: "Flap Test" },
    });
    await firstPushStarted;

    // Rapid offline -> online flap while push #1 is still in flight
    engine.setOnline(false);
    engine.setOnline(true);

    // Must converge promptly without waiting for 60s fallback timer
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (engine.getState().pendingCount === 0 && engine.getState().inFlightCount === 0) break;
      await Bun.sleep(20);
    }

    expect(firstAttemptAborted).toBe(true);
    expect(pushAttempts).toBe(2);
    expect(engine.getState().pendingCount).toBe(0);
    expect(engine.getState().inFlightCount).toBe(0);
    await engine.stop();
  });

  test("over-limit explicit group cannot leave any queued member or projected state", async () => {
    const namespace = "ns_intact_intent";
    const replicaStore = new MemoryReplicaStore(namespace);
    const outboxStore = new MemoryOutboxStore(namespace);
    const engine = new SyncEngine({
      namespace, replicaStore, outboxStore, transport: createMockTransport({}), initialOnline: false,
    });
    await engine.start();
    try {
      const ops = Array.from({ length: 101 }, (_, i) => ({
        op: "object.patch" as const, entityType: "task" as const,
        entityId: asTaskId("tsk_atomic_" + i), patch: { scheduledDate: "2026-12-25" },
      }));
      const before = await engine.enqueueMutationGroup(ops.slice(0, 100), "grp_exact");
      expect(before).toHaveLength(100);
      const doc = makeDocRecord("doc_atomic_projection");
      const error = await engine.enqueueMutationGroupWithProjection({
        groupId: "grp_over", ops,
        projection: { puts: [{
          key: "document:" + doc.id, entityType: "document", entityId: doc.id,
          scopeRootType: "document", scopeRootId: doc.id, spaceId: doc.spaceId,
          data: doc, version: doc.version, syncSeq: 1, updatedAt: doc.updatedAt,
        }] },
      }).then(() => null, (err: unknown) => err);
      expect(error).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect(await outboxStore.listMutations()).toEqual([...before]);
      expect(await replicaStore.getEntity("document", doc.id)).toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("contradictory duplicate ACK never confirms a write while an unrelated singleton settles", async () => {
    const namespace = "ns_ambiguous_result";
    const replicaStore = new MemoryReplicaStore(namespace);
    await replicaStore.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outboxStore = new MemoryOutboxStore(namespace);
    const target = asTaskId("tsk_ack_ambiguous");
    const other = asTaskId("tsk_ack_control");
    const sent: string[] = [];
    const transport = createMockTransport({
      push: (req) => {
        const results: SyncPushMutationResult[] = [];
        for (const { mutationId, op } of req.mutations) {
          sent.push(mutationId);
          if (getSyncOpContainerEntityId(op) === target) {
            results.push({ mutationId, status: "rejected", errorCode: "FORBIDDEN" });
          }
          results.unshift({ mutationId, status: "applied", newVersion: 2 });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1", serverCurrentSeq: 10, results: results.reverse(),
          workspaceSchemaVersion: 1,
        });
      },
    });
    const engine = new SyncEngine({
      namespace, replicaStore, outboxStore, transport, initialOnline: false, now: () => 50_000,
    });
    await engine.start();
    try {
      const enqueue = (entityId: typeof target) => engine.enqueueMutation({
        op: "object.patch", entityType: "task", entityId, patch: { title: "retain my intent" },
      });
      const ambiguous = await enqueue(target);
      const confirmed = await enqueue(other);
      engine.setOnline(true);
      await engine.syncNow();
      expect(sent.toSorted()).toEqual([ambiguous.mutationId, confirmed.mutationId].toSorted());
      expect(engine.getSettledMutationVersion(confirmed.mutationId)).toBe(2);
      expect(await outboxStore.getMutation(confirmed.mutationId)).toBeNull();
      expect(engine.getSettledMutationVersion(ambiguous.mutationId)).toBeUndefined();
      const unresolved = await outboxStore.getMutation(ambiguous.mutationId);
      expect(unresolved).toMatchObject({ status: "pending", op: ambiguous.op });
      expect(unresolved?.nextRetryAt).toBeGreaterThan(50_000);
      expect(await outboxStore.listDeadLetters()).toEqual([]);
    } finally {
      await engine.stop();
    }
  });

  test("HTTP validation rejection retains the dead letter but removes the optimistic-only document", async () => {
    const namespace = "ns_ghost_bad_request";
    const replicaStore = new MemoryReplicaStore(namespace);
    await replicaStore.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outboxStore = new MemoryOutboxStore(namespace);
    const doc = makeDocRecord("doc_rejected_projection");
    const transport = createMockTransport({
      push: () => Promise.reject(Object.assign(new Error("bad document"), { status: 400 })),
    });
    const engine = new SyncEngine({ namespace, replicaStore, outboxStore, transport, initialOnline: false, now: () => 50_000 });
    await engine.start();
    try {
      const { record } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert", entityType: "document", entityId: doc.id,
          payload: { spaceId: SPC_A, kind: "article", title: doc.title, contentMarkdown: doc.contentMarkdown },
        },
        projection: { puts: [{
          key: "document:" + doc.id, entityType: "document", entityId: doc.id, data: doc,
          scopeRootType: "document", scopeRootId: doc.id, spaceId: SPC_A, syncSeq: 0,
          version: doc.version, updatedAt: doc.updatedAt,
        }] },
      });
      expect(await replicaStore.getEntity("document", doc.id)).not.toBeNull();
      engine.setOnline(true);
      await engine.syncNow();
      expect(await outboxStore.listDeadLetters()).toMatchObject([{
        mutationId: record.mutationId, op: record.op, errorCode: "VALIDATION_ERROR",
      }]);
      expect(await replicaStore.getEntity("document", doc.id)).toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("single-mutation HTTP 413 dead-letters cleanly as PAYLOAD_TOO_LARGE instead of looping silently", async () => {
    const replica = new MemoryReplicaStore("ns_413_single");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox = new MemoryOutboxStore("ns_413_single");
    const docA = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2");
    const docB = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA3");

    const transport = createMockTransport({
      push: (req) => {
        if (req.mutations.some((m) => getSyncOpContainerEntityId(m.op) === docA)) {
          return Promise.reject(Object.assign(new Error("Payload Too Large"), { status: 413 }));
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 20,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied",
            canonicalEntityId: getSyncOpContainerEntityId(m.op),
            newVersion: 2,
            syncSeq: 20,
          })),
          workspaceSchemaVersion: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_413_single",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => 50_000,
    });
    await engine.start();

    const hugeMarkdown = `# Oversized Body\n\n${"X".repeat(20 * 1024)}`;
    await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docA,
      baseVersion: 1,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: hugeMarkdown,
      contentSha256: sha256Hex(hugeMarkdown),
      referencedAttachmentIds: [],
    });
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docB,
      patch: { title: "Normal Doc" },
    });
    await engine.syncNow();

    const dead = await outbox.listDeadLetters();
    expect(dead).toHaveLength(1);
    expect(dead[0]?.errorCode).toBe("PAYLOAD_TOO_LARGE");
    expect(dead[0] ? getSyncOpContainerEntityId(dead[0].op) : null).toBe(docA);
    // Independent mutation docB still applied cleanly!
    expect(engine.getState().pendingCount).toBe(0);
    expect(engine.getState().deadLetterCount).toBe(1);
    await engine.stop();
  });

  test("proxy-level HTTP 413 on tiny healthy mutations retains them pending instead of dead-lettering, and HTTP 400 bisects and dead-letters only the poison mutation", async () => {
    const replica413 = new MemoryReplicaStore("ns_413_proxy_tiny");
    await replica413.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox413 = new MemoryOutboxStore("ns_413_proxy_tiny");
    const spTiny = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA9");

    const engine413 = new SyncEngine({
      namespace: "ns_413_proxy_tiny",
      replicaStore: replica413,
      outboxStore: outbox413,
      transport: createMockTransport({
        push: () => Promise.reject(Object.assign(new Error("Proxy 413"), { status: 413 })),
      }),
      now: () => 50_000,
    });
    await engine413.start();
    await engine413.enqueueMutation({ op: "object.upsert", entityType: "space", entityId: spTiny, payload: { name: "Tiny" } });
    await engine413.syncNow().catch(() => undefined);
    expect(await outbox413.listDeadLetters()).toHaveLength(0);
    expect(engine413.getState().pendingCount).toBe(1);
    await engine413.stop();

    // Batch-level HTTP 400 validation poison: bisect to isolate poison op into DLQ while healthy sibling syncs
    const replica400 = new MemoryReplicaStore("ns_400_poison");
    await replica400.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox400 = new MemoryOutboxStore("ns_400_poison");
    const docBad = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB1");
    const docGood = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB2");

    const engine400 = new SyncEngine({
      namespace: "ns_400_poison",
      replicaStore: replica400,
      outboxStore: outbox400,
      transport: createMockTransport({
        push: (req) => {
          if (req.mutations.some((m) => getSyncOpContainerEntityId(m.op) === docBad)) {
            return Promise.reject(
              Object.assign(new Error("Request validation failed"), {
                status: 400,
                code: "VALIDATION_ERROR",
              }),
            );
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "evt_epoch1",
            serverCurrentSeq: 30,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: getSyncOpContainerEntityId(m.op),
              newVersion: 2,
              syncSeq: 30,
            })),
            workspaceSchemaVersion: 1,
          });
        },
      }),
      now: () => 50_000,
    });
    await engine400.start();
    await engine400.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docBad,
      patch: { title: "Poison Doc" },
    });
    await engine400.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docGood,
      patch: { title: "Healthy Sibling" },
    });
    await engine400.syncNow();
    const dead400 = await outbox400.listDeadLetters();
    expect(dead400).toHaveLength(1);
    expect(dead400[0]?.errorCode).toBe("VALIDATION_ERROR");
    expect(dead400[0] ? getSyncOpContainerEntityId(dead400[0].op) : null).toBe(docBad);
    expect(engine400.getState().pendingCount).toBe(0);
    await engine400.stop();
  });

  test("discardDeadLetter prunes local-only optimistic replica doc, and offline conflict resolutions persist to replicaStore", async () => {
    const replica = new MemoryReplicaStore("ns_dlq_conflict");
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const outbox = new MemoryOutboxStore("ns_dlq_conflict");

    // 1. Local-only optimistic doc discarded from DLQ must be removed from replicaStore
    const ghostDocId = createClientDeterministicId(ID_PREFIXES.document);
    await replica.applyEntriesMonotonic([
      {
        key: `document:${ghostDocId}`,
        entityType: "document",
        entityId: ghostDocId,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: ghostDocId,
        syncSeq: 0,
        version: 1,
        updatedAt: "2026-12-07T00:00:00.000Z",
        data: makeDocRecord(ghostDocId, { title: "Ghost Optimistic Doc" }),
      },
    ]);
    await outbox.putDeadLetter({
      mutationId: "mut_ghost_1",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${ghostDocId}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: ghostDocId,
        payload: { spaceId: SPC_A, kind: "article", title: "Ghost Optimistic Doc", contentMarkdown: "" },
      },
      errorCode: "FORBIDDEN",
      errorMessage: "Denied",
      failedAt: "2026-12-07T00:00:01.000Z",
      retryable: false,
      groupId: null,
      derivedFromMutationId: null,
    });

    const engine = new SyncEngine({
      namespace: "ns_dlq_conflict",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createMockTransport({}),
      initialOnline: false,
      now: () => 50_000,
    });
    await engine.start();

    await engine.discardDeadLetter("mut_ghost_1");
    expect(await replica.getEntity("document", ghostDocId)).toBeNull();

    // 2. Offline resolveConflictManualMerge & resolveConflictDuplicateAsNew update replicaStore immediately
    const doc1 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA4");
    const doc2 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA5");
    await replica.applyEntriesMonotonic([
      {
        key: `document:${doc1}`,
        entityType: "document",
        entityId: doc1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: doc1,
        syncSeq: 5,
        version: 2,
        updatedAt: "2026-12-07T00:00:00.000Z",
        data: makeDocRecord(doc1, { title: "Doc 1", contentMarkdown: "Server v2", version: 2 }),
      },
      {
        key: `document:${doc2}`,
        entityType: "document",
        entityId: doc2,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: doc2,
        syncSeq: 6,
        version: 3,
        updatedAt: "2026-12-07T00:00:00.000Z",
        data: makeDocRecord(doc2, { title: "Doc 2", contentMarkdown: "Server v3", version: 3 }),
      },
    ]);

    await outbox.enqueue({
      mutationId: "mut_conf_merge",
      clientId: "cli_1",
      clientSeq: 2,
      partitionKey: `doc:${doc1}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: doc1,
        baseVersion: 1,
        baseContentSha256: sha256Hex("Server v1"),
        contentMarkdown: "Local v1",
        contentSha256: sha256Hex("Local v1"),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      conflictDetail: {
        entityId: doc1,
        serverVersion: 2,
        serverContentMarkdown: "Server v2",
        localContentMarkdown: "Local v1",
        baseVersion: 1,
        reason: "overlap",
        detectedAt: "2026-12-07T00:00:00.000Z",
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    await outbox.enqueue({
      mutationId: "mut_conf_dup",
      clientId: "cli_1",
      clientSeq: 3,
      partitionKey: `doc:${doc2}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: doc2,
        baseVersion: 2,
        baseContentSha256: sha256Hex("Server v2"),
        contentMarkdown: "Local Fork Content",
        contentSha256: sha256Hex("Local Fork Content"),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      conflictDetail: {
        entityId: doc2,
        serverVersion: 3,
        serverContentMarkdown: "Server v3",
        localContentMarkdown: "Local Fork Content",
        baseVersion: 2,
        reason: "overlap",
        detectedAt: "2026-12-07T00:00:00.000Z",
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });

    await engine.resolveConflictManualMerge("mut_conf_merge", "Merged Offline Body");
    const mergedReplica = await replica.getEntity<{ contentMarkdown: string }>("document", doc1);
    expect(mergedReplica?.data.contentMarkdown).toBe("Merged Offline Body");

    const dupMut = await engine.resolveConflictDuplicateAsNew("mut_conf_dup", {
      spaceId: SPC_A,
      kind: "article",
      title: "Doc 2 (Local Copy)",
    });
    const dupReplica = await replica.getEntity<{ title: string; contentMarkdown: string }>(
      "document",
      getSyncOpContainerEntityId(dupMut.op),
    );
    expect(dupReplica?.data.title).toBe("Doc 2 (Local Copy)");
    expect(dupReplica?.data.contentMarkdown).toBe("Local Fork Content");
    await engine.stop();
  });

  test("discardDeadLetter (drop/unblock), discardBlockedMutation, and rollbackMergeReview prune optimistic creations cleanly", async () => {
    const replica = new MemoryReplicaStore("ns_dl_branches");
    const outbox = new MemoryOutboxStore("ns_dl_branches");
    const removedSearchIds: string[] = [];
    const searchIndex: SyncSearchIndex = {
      clear: () => Promise.resolve(),
      upsertDocuments: () => Promise.resolve(),
      removeDocuments: (ids) => {
        removedSearchIds.push(...ids);
        return Promise.resolve();
      },
      replaceAll: () => Promise.resolve(),
      getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
    };
    await replica.putMeta(makeReadyMeta({ lastChecksumAt: 99_999 }));
    const engine = new SyncEngine({
      namespace: "ns_dl_branches",
      replicaStore: replica,
      outboxStore: outbox,
      searchIndex,
      transport: createMockTransport({}),
      initialOnline: false,
      now: () => 10_000,
    });
    await engine.start();
    try {
      const docOpt = asDocumentId("doc_dl_opt");
      const spcOpt = asSpaceId("spc_dl_opt");
      const dayNodeId = asOutlineNodeId("nod_dl_day");
      await replica.applyEntriesMonotonic([
        {
          key: `document:${docOpt}`, entityType: "document", entityId: docOpt, spaceId: SPC_A,
          scopeRootType: "document", scopeRootId: docOpt, syncSeq: 0, version: 1,
          updatedAt: "2026-12-20T00:00:00.000Z", data: makeDocRecord(docOpt),
        },
        {
          key: `space:${spcOpt}`, entityType: "space", entityId: spcOpt, spaceId: spcOpt,
          scopeRootType: "space", scopeRootId: spcOpt, syncSeq: 0, version: 1,
          updatedAt: "2026-12-20T00:00:00.000Z", data: { id: spcOpt, name: "Tmp" },
        },
        {
          key: `outline_node:${dayNodeId}`, entityType: "outline_node", entityId: dayNodeId, spaceId: SPC_A,
          scopeRootType: "document", scopeRootId: docOpt, syncSeq: 0, version: 1,
          updatedAt: "2026-12-20T00:00:00.000Z", data: { id: dayNodeId, documentId: docOpt, contentMarkdown: "tmp" },
        },
      ]);

      await outbox.putDeadLetter({
        mutationId: "dl_doc_opt", clientId: "c1", clientSeq: 1, partitionKey: `doc:${docOpt}`, groupId: "grp_dl_drop",
        dependsOn: [], op: { op: "object.upsert", entityType: "document", entityId: docOpt, payload: { spaceId: SPC_A, kind: "article", title: "Opt", contentMarkdown: "x" } },
        errorCode: "VALIDATION_ERROR", errorMessage: "bad", failedAt: "2026-12-20T00:00:00.000Z", retryable: false,
        derivedFromMutationId: null,
      });
      await outbox.enqueue({
        mutationId: "dl_child_drop", clientId: "c1", clientSeq: 2, partitionKey: `spc:${spcOpt}`, groupId: "grp_dl_drop",
        dependsOn: ["dl_doc_opt"], op: { op: "object.upsert", entityType: "space", entityId: spcOpt, payload: { name: "Tmp", slug: "tmp" } },
        status: "blocked_by_dependency", retryCount: 0, nextRetryAt: 0, createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      const dropPreview = await engine.previewDiscardDeadLetter("dl_doc_opt");
      await engine.discardDeadLetter("dl_doc_opt", {
        dependentAction: "drop",
        expectedAffectedIds: dropPreview.affectedMutationIds,
      });
      expect(await replica.getEntity("document", docOpt)).toBeNull();
      expect(await replica.getEntity("space", spcOpt)).toBeNull();
      expect(removedSearchIds).toContain(docOpt);

      // Keep-detached path and discardBlockedMutation (no-op + real delete)
      await outbox.putDeadLetter({
        mutationId: "dl_unblock_root", clientId: "c1", clientSeq: 3, partitionKey: "tsk:u1", dependsOn: [],
        op: { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_u1"), patch: { title: "root" } },
        errorCode: "FORBIDDEN", errorMessage: "denied", failedAt: "2026-12-20T00:00:00.000Z", retryable: false,
        groupId: null,
        derivedFromMutationId: null,
      });
      await outbox.enqueue({
        mutationId: "blk_dep_1", clientId: "c1", clientSeq: 4, partitionKey: "tsk:u2", dependsOn: ["dl_unblock_root"],
        op: { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_u2"), patch: { title: "dep" } },
        status: "blocked_by_dependency", retryCount: 0, nextRetryAt: 0, createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      const detachPreview = await engine.previewDiscardDeadLetter("dl_unblock_root");
      await engine.discardDeadLetter("dl_unblock_root", {
        dependentAction: "keep_detached",
        expectedAffectedIds: detachPreview.affectedMutationIds,
      });
      expect((await outbox.getMutation("blk_dep_1"))?.status).toBe("pending");

      await outbox.enqueue({
        mutationId: "blk_daily_drop", clientId: "c1", clientSeq: 5, partitionKey: "daily:2026-12-20", dependsOn: [],
        op: { op: "daily.append", date: "2026-12-20", entityId: docOpt, nodeId: dayNodeId, input: { contentMarkdown: "tmp" } },
        status: "blocked_by_dependency", retryCount: 0, nextRetryAt: 0, createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      await engine.discardBlockedMutation("blk_dep_1"); // pending -> no-op
      expect(await outbox.getMutation("blk_dep_1")).not.toBeNull();
      expect(engine.wasMutationDiscarded("blk_dep_1")).toBe(false);
      await engine.discardBlockedMutation("blk_daily_drop");
      expect(await outbox.getMutation("blk_daily_drop")).toBeNull();
      expect(engine.wasMutationDiscarded("blk_daily_drop")).toBe(true);

      // rollbackMergeReview creates prose.patch using replica contentSha256 and dismisses review
      const revDoc = asDocumentId("doc_rev_rb");
      await replica.applyEntriesMonotonic([{
        key: `document:${revDoc}`, entityType: "document", entityId: revDoc, spaceId: SPC_A,
        scopeRootType: "document", scopeRootId: revDoc, syncSeq: 2, version: 4,
        updatedAt: "2026-12-20T00:00:00.000Z",
        data: makeDocRecord(revDoc, { contentMarkdown: "merged body", version: 4 }),
      }]);
      await outbox.putMergeReview({
        id: "rev_1", documentId: revDoc, baseVersion: 3, mergedVersion: 4,
        baseContentMarkdown: "base body", mergedContentMarkdown: "merged body",
        orphanedCommentIds: [], mergedAt: "2026-12-20T00:00:00.000Z", dismissed: false,
      });
      const rbMut = await engine.rollbackMergeReview("rev_1");
      expect(rbMut.op.op).toBe("prose.patch");
      expect((await outbox.listMergeReviews()).every((r) => r.dismissed)).toBe(true);
    } finally {
      await engine.stop();
    }
  });

  test("F-P1-11: cross-clientId in_flight prose.patch does not chain/rewrite base and triggers server conflict", async () => {
    const replica = new MemoryReplicaStore("ns_cross_client_eng");
    const outbox = new MemoryOutboxStore("ns_cross_client_eng");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FZ1");
    const baseMd = "# Doc\n\nBase body\n";
    const tabAMd = "# Doc\n\nTab A body\n";
    const tabBMd = "# Doc\n\nTab B body\n";

    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-07T00:00:00.000Z",
          data: makeDocRecord(docId, { version: 1, contentMarkdown: baseMd }),
        },
      ],
      [],
      makeReadyMeta({ lastSeq: 1, lastChecksumAt: 99_999 }),
    );

    let pushCount = 0;
    const pushedBaseVersions: number[] = [];
    const transport = createMockTransport({
      push: (req) => {
        pushCount += 1;
        const m = req.mutations[0]!;
        if (m.op.op === "prose.patch") pushedBaseVersions.push(m.op.baseVersion);
        if (pushCount === 1) {
          return Promise.resolve().then(async () => {
            await enqueueWithCompaction(outbox, {
              clientId: "cli_tab_b",
              nowIso: "2026-12-07T00:00:01.000Z",
              nowMs: 5_001,
              op: {
                op: "prose.patch",
                documentId: docId,
                baseVersion: 1,
                baseContentSha256: sha256Hex(baseMd),
                contentMarkdown: tabBMd,
                contentSha256: sha256Hex(tabBMd),
                referencedAttachmentIds: [],
              },
            });
            return {
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: "evt_epoch1",
              serverCurrentSeq: 2,
              results: [
                {
                  mutationId: m.mutationId,
                  status: "applied" as const,
                  canonicalEntityId: docId,
                  newVersion: 2,
                  syncSeq: 2,
                  entity: makeDocRecord(docId, { version: 2, contentMarkdown: tabAMd }),
                },
              ],
              workspaceSchemaVersion: 1,
            };
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 2,
          results: [
            {
              mutationId: m.mutationId,
              status: "conflict" as const,
              canonicalEntityId: docId,
              conflict: {
                reason: "version_conflict" as const,
                baseVersion: 1,
                serverVersion: 2,
                ancestorMarkdown: baseMd,
                serverMarkdown: tabAMd,
                localMarkdown: tabBMd,
              },
            },
          ],
          workspaceSchemaVersion: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "ns_cross_client_eng",
      clientId: "cli_tab_a",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => 5_000,
    });
    await engine.start();
    await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(baseMd),
      contentMarkdown: tabAMd,
      contentSha256: sha256Hex(tabAMd),
      referencedAttachmentIds: [],
    });
    await engine.syncNow();

    expect(pushCount).toBe(2);
    expect(pushedBaseVersions).toEqual([1, 1]);
    const conflicts = await outbox.listMutations({ status: "conflict" });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.derivedFromMutationId).toBeNull();
    expect((await replica.getEntity("document", docId))?.data).toMatchObject({
      contentMarkdown: tabAMd,
    });
    await engine.stop();
  });

  test("F-P2-25: checksum repair overwrites ahead local sync_seq and triggers rebootstrap if drift persists", async () => {
    const replica = new MemoryReplicaStore("ns_chk_fp225");
    const outbox = new MemoryOutboxStore("ns_chk_fp225");
    const docTruth = makeDocRecord("doc_01ARZ3NDEKTSV4RRFFQ69G5FZ2", {
      title: "Server Truth",
      version: 2,
    });
    const staleLocal = makeDocRecord(docTruth.id, { title: "Stale Ahead", version: 9 });
    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${docTruth.id}`,
          entityType: "document",
          entityId: docTruth.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docTruth.id,
          syncSeq: 50,
          version: 9,
          updatedAt: staleLocal.updatedAt,
          data: staleLocal,
        },
      ],
      [],
      makeReadyMeta({ lastSeq: 50, lastChecksumAt: 0 }),
    );
    const serverChk = computeSyncEntityChecksum(docTruth.id, 12);
    const transport = createMockTransport({
      checksums: () =>
        Promise.resolve({
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          stale: false,
          buckets: [
            {
              entityType: "document",
              bucket: serverChk.bucket,
              count: 1,
              hashHiSum: serverChk.hashHi,
              hashLoSum: serverChk.hashLo,
            },
          ],
        }),
      pull: (req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          scopeHash: "scope_1",
          entries: req.bucketFilter
            ? [
                {
                  entityType: "document",
                  entityId: docTruth.id,
                  op: "put",
                  syncSeq: 12,
                  spaceId: SPC_A,
                  scopeRootType: "document",
                  scopeRootId: docTruth.id,
                  data: docTruth,
                },
              ]
            : [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 12,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        }),
    });
    const engine = new SyncEngine({
      namespace: "ns_chk_fp225",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => 20 * 60 * 1000,
    });
    await engine.start();
    const repairedRes = await engine.verifyAndRepairReplica();
    expect(repairedRes.repaired).toBe(true);
    expect(repairedRes.rebootstrapped).toBeUndefined();
    const afterAuth = await replica.getEntity("document", docTruth.id);
    expect(afterAuth?.syncSeq).toBe(12);
    expect((afterAuth?.data as { title?: string }).title).toBe("Server Truth");
    await engine.stop();

    // Persistent drift (bucket pull returns wrong syncSeq) must rebootstrap instead of lying repaired: true
    const r2 = new MemoryReplicaStore("ns_chk_fp225_reboot");
    const o2 = new MemoryOutboxStore("ns_chk_fp225_reboot");
    await r2.applyEntriesMonotonic([], [], makeReadyMeta({ lastSeq: 10, lastChecksumAt: 0 }));
    const driftTransport = createMockTransport({
      checksums: () =>
        Promise.resolve({
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          stale: false,
          buckets: [
            {
              entityType: "document",
              bucket: serverChk.bucket,
              count: 1,
              hashHiSum: serverChk.hashHi,
              hashLoSum: serverChk.hashLo,
            },
          ],
        }),
      pull: (req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_epoch1",
          serverCurrentSeq: 12,
          scopeHash: "scope_1",
          entries: req.bucketFilter
            ? []
            : [
                {
                  entityType: "document",
                  entityId: docTruth.id,
                  op: "put",
                  syncSeq: 12,
                  spaceId: SPC_A,
                  scopeRootType: "document",
                  scopeRootId: docTruth.id,
                  data: docTruth,
                },
              ],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 12,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        }),
    });
    const engine2 = new SyncEngine({
      namespace: "ns_chk_fp225_reboot",
      replicaStore: r2,
      outboxStore: o2,
      transport: driftTransport,
      now: () => 20 * 60 * 1000,
    });
    await engine2.start();
    const rebootRes = await engine2.verifyAndRepairReplica();
    expect(rebootRes.repaired).toBe(false);
    expect(rebootRes.rebootstrapped).toBe(true);
    await engine2.stop();
  });
});
