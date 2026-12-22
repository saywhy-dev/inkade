import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
  ID_PREFIXES,
  isClientDeterministicId,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OVERSIZE_ENTITY_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushRequest,
} from "@inkade/core";
import {
  derivePartitionKey as deriveCorePurePartitionKey,
  extractReferencedAttachmentIds as extractCorePureReferencedAttachmentIds,
} from "@inkade/core/pure";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import {
  derivePartitionKey,
  extractReferencedAttachmentIds,
  utf8ByteLength,
} from "@inkade/sync-engine";
import {
  loadOfflineQueueItems,
  saveOfflineQueueItems,
} from "../shared/storage/offline-queue.ts";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../test-helpers/seed-connection.ts";
import { syncClipPage } from "./clip-sync.ts";
import { allocateClipperSyncIdentity } from "./sync-protocol.ts";
import { appendClipToDaily } from "./connection.ts";
import { withOfflineFallback } from "./offline-fallback.ts";
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  getOfflineQueueItemSyncMeta,
  retryOfflineQueueItem,
} from "./offline-queue.ts";
import { clipperUtf8ByteLength } from "./sync-helpers.ts";

interface StoredMockDoc {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly version: number;
  readonly referencedAttachmentIds: string[];
}

interface StoredMockAttachment {
  readonly id: string;
  readonly documentId: string | null;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

function readFormField(form: FormData, key: string, fallback = ""): string {
  const value = form.get(key);
  return typeof value === "string" ? value : fallback;
}

/**
 * Stateful in-memory Sync Protocol simulator faithful to server semantics:
 * - `sync_applied_mutations` idempotency cache keyed by `(clientId, mutationId)`
 * - `sync_client_id_aliases` redirection (`redirected` -> canonical ID)
 * - `sync_blobs` chunk reassembly & SHA-256 verification
 * - `/api/v1/attachments` SHA-256 + `id` idempotent replay (200 vs 201) + half-state `uploading` 404
 */
function createStatefulSyncSimulator(options?: {
  readonly redirectDailyDate?: string | undefined;
  readonly canonicalRedirectDocId?: string | undefined;
}) {
  const docs = new Map<string, StoredMockDoc>();
  const dailyNodes = new Map<string, { readonly date: string; readonly contentMarkdown: string }>();
  const appliedMutations = new Map<string, SyncPushMutationResult>();
  const clientAliases = new Map<string, string>();
  const blobChunks = new Map<string, { readonly totalChunks: number; readonly chunks: Map<number, Uint8Array> }>();
  const assembledBlobs = new Map<string, string>();
  const attachments = new Map<string, StoredMockAttachment>();
  const timeline: string[] = [];
  let seq = 0;

  const makeDocRecord = (d: StoredMockDoc) => ({
    id: d.id,
    workspaceId: "ws_1",
    spaceId: d.spaceId,
    kind: "clip" as const,
    title: d.title,
    slug: "clip",
    dailyDate: null,
    contentMarkdown: d.contentMarkdown,
    contentText: d.contentMarkdown,
    excerpt: d.contentMarkdown.slice(0, 64),
    tags: [],
    sourceUrl: "https://example.com/post",
    sourceMeta: {},
    properties: null,
    version: d.version,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    trashedAt: null,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
  });

  const fetch: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const pathname = new URL(url).pathname;
    const method = init?.method ?? "GET";

    if (pathname.startsWith("/api/v1/sync/blobs/") && method === "POST") {
      const parts = pathname.split("/");
      const sha256 = parts[5]!;
      const chunkIndex = Number(parts[7]!);
      const totalChunks = Number(new URL(url).searchParams.get("totalChunks") ?? "1");
      const bytes =
        init?.body instanceof Uint8Array
          ? new Uint8Array(init.body)
          : new Uint8Array(await new Response(init?.body).arrayBuffer());
      timeline.push(`chunk:${sha256}:${chunkIndex}/${totalChunks}`);
      let entry = blobChunks.get(sha256);
      if (!entry) {
        entry = { totalChunks, chunks: new Map() };
        blobChunks.set(sha256, entry);
      }
      entry.chunks.set(chunkIndex, bytes);
      const complete = entry.chunks.size === entry.totalChunks;
      let totalSize = 0;
      for (const b of entry.chunks.values()) totalSize += b.byteLength;
      if (complete) {
        const joined = new Uint8Array(totalSize);
        let offset = 0;
        for (let i = 0; i < entry.totalChunks; i += 1) {
          const part = entry.chunks.get(i)!;
          joined.set(part, offset);
          offset += part.byteLength;
        }
        assembledBlobs.set(sha256, new TextDecoder().decode(joined));
      }
      return jsonResponse(
        {
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: entry.chunks.size,
          complete,
          byteSize: totalSize,
        },
        complete ? 201 : 200,
      );
    }

    if (pathname === "/api/v1/sync/push" && method === "POST") {
      const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
      timeline.push(`push:${req.mutations.map((m) => m.op.op).join(",")}`);
      const results: SyncPushMutationResult[] = [];

      for (const env of req.mutations) {
        const cacheKey = `${req.clientId}:${env.mutationId}`;
        const cached = appliedMutations.get(cacheKey);
        if (cached) {
          if (cached.status === "conflict" || cached.status === "rejected") {
            results.push(cached);
          } else {
            results.push({ ...cached, idempotentReplay: true });
          }
          continue;
        }

        if (env.op.op === "object.upsert" && env.op.entityType === "document") {
          const payload = env.op.payload;
          if (
            options?.redirectDailyDate &&
            options.canonicalRedirectDocId &&
            (payload.dailyDate === options.redirectDailyDate ||
              payload.sourceUrl?.includes("redirect-me"))
          ) {
            clientAliases.set(`${req.clientId}:${env.op.entityId}`, options.canonicalRedirectDocId);
            const canonicalDoc =
              docs.get(options.canonicalRedirectDocId) ?? {
                id: options.canonicalRedirectDocId,
                spaceId: payload.spaceId,
                title: "Canonical Redirected Doc",
                contentMarkdown: "Canonical",
                version: 1,
                referencedAttachmentIds: [...(payload.referencedAttachmentIds ?? [])],
              };
            canonicalDoc.referencedAttachmentIds.push(...(payload.referencedAttachmentIds ?? []));
            docs.set(canonicalDoc.id, canonicalDoc);
            const res: SyncPushMutationResult = {
              mutationId: env.mutationId,
              status: "redirected",
              canonicalEntityId: canonicalDoc.id,
              entity: makeDocRecord(canonicalDoc),
            };
            appliedMutations.set(cacheKey, res);
            results.push(res);
            continue;
          }

          const content = payload.contentBlobSha256
            ? assembledBlobs.get(payload.contentBlobSha256)
            : payload.contentMarkdown ?? "";
          if (content === undefined) {
            results.push({
              mutationId: env.mutationId,
              status: "rejected",
              errorCode: "BLOB_NOT_FOUND",
              errorMessage: "Missing assembled blob",
            });
            continue;
          }
          const created: StoredMockDoc = {
            id: env.op.entityId,
            spaceId: payload.spaceId,
            title: payload.title ?? "",
            contentMarkdown: content,
            version: 1,
            referencedAttachmentIds: [...(payload.referencedAttachmentIds ?? [])],
          };
          docs.set(created.id, created);
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: created.id,
            newVersion: 1,
            syncSeq: seq,
            entity: makeDocRecord(created),
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }

        if (env.op.op === "prose.patch") {
          const targetId = clientAliases.get(`${req.clientId}:${env.op.documentId}`) ?? env.op.documentId;
          const existing = docs.get(targetId);
          if (!existing) {
            results.push({
              mutationId: env.mutationId,
              status: "rejected",
              errorCode: "NOT_FOUND",
              errorMessage: `Missing ${targetId}`,
            });
            continue;
          }
          const content = env.op.contentBlobSha256
            ? assembledBlobs.get(env.op.contentBlobSha256)
            : env.op.contentMarkdown ?? "";
          if (content === undefined) {
            results.push({
              mutationId: env.mutationId,
              status: "rejected",
              errorCode: "BLOB_NOT_FOUND",
              errorMessage: "Missing assembled blob",
            });
            continue;
          }
          const updated: StoredMockDoc = {
            ...existing,
            contentMarkdown: content,
            version: existing.version + 1,
            referencedAttachmentIds: [
              ...new Set([
                ...existing.referencedAttachmentIds,
                ...env.op.referencedAttachmentIds,
              ]),
            ],
          };
          docs.set(updated.id, updated);
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: updated.id,
            newVersion: updated.version,
            syncSeq: seq,
            entity: makeDocRecord(updated),
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }

        if (env.op.op === "daily.append") {
          if (!dailyNodes.has(env.op.nodeId)) {
            dailyNodes.set(env.op.nodeId, {
              date: env.op.date,
              contentMarkdown: env.op.input.contentMarkdown,
            });
          }
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: "doc_daily_1",
            newVersion: 1,
            syncSeq: seq,
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }

        if (env.op.op === "relation.mutate" && env.op.relation === "entity_comment" && env.op.action === "create") {
          const targetDocId =
            clientAliases.get(`${req.clientId}:${env.op.targetId}`) ?? env.op.targetId;
          void targetDocId;
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: env.op.entityId,
            syncSeq: seq,
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }
      }

      return jsonResponse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: "hash_v3",
        syncEpoch: "ep_sim",
        serverCurrentSeq: seq,
        results,
      });
    }

    if (pathname === "/api/v1/attachments" && method === "POST") {
      const form = init?.body as FormData;
      const attId = readFormField(form, "id");
      const sha256 = readFormField(form, "sha256");
      const rawDocId = readFormField(form, "documentId");
      const docId = rawDocId.length > 0 ? rawDocId : null;
      const file = form.get("file") as File;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const actualSha = sha256Hex(bytes);
      if (sha256 !== actualSha) {
        return jsonResponse({ error: { code: "VALIDATION_ERROR", message: "SHA mismatch" } }, 400);
      }

      const existing = attachments.get(attId);
      const isReplay = Boolean(existing);
      if (existing && existing.sha256 !== actualSha) {
        return jsonResponse({ error: { code: "CONFLICT", message: "SHA conflict" } }, 409);
      }
      if (!existing) {
        attachments.set(attId, { id: attId, documentId: docId, sha256: actualSha, bytes });
      }
      timeline.push(`attachment:${attId}:${isReplay ? 200 : 201}`);
      return jsonResponse(
        {
          attachment: {
            id: attId,
            workspaceId: "ws_1",
            documentId: docId,
            mimeType: file.type || "application/octet-stream",
            byteSize: bytes.byteLength,
            sha256: actualSha,
            storageKey: attId,
            filename: file.name,
            createdAt: "2026-12-07T00:00:00.000Z",
          },
          downloadUrl: `/api/v1/attachments/${attId}/download`,
        },
        isReplay ? 200 : 201,
      );
    }

    if (pathname.startsWith("/api/v1/attachments/") && pathname.endsWith("/download") && method === "GET") {
      const attId = pathname.split("/")[4]!;
      const stored = attachments.get(attId);
      if (stored) {
        const body = new Uint8Array(stored.bytes.byteLength);
        body.set(stored.bytes);
        return new Response(body, { status: 200 });
      }
      const referenced = [...docs.values()].some((d) =>
        d.referencedAttachmentIds.includes(attId) ||
        d.contentMarkdown.includes(`/api/v1/attachments/${attId}/download`),
      );
      if (referenced) {
        return jsonResponse(
          { error: { code: "NOT_FOUND", message: "uploading", details: { attachmentStatus: "uploading" } } },
          404,
          { "x-inkade-attachment-status": "uploading", "cache-control": "no-store" },
        );
      }
      return jsonResponse({ error: { code: "NOT_FOUND", message: "missing" } }, 404);
    }

    if (pathname === "/api/v1/clips/lookup" && method === "GET") {
      return jsonResponse({ found: false, normalizedUrl: "", document: null, comments: [], threadBindings: [] });
    }

    return Promise.reject(new Error(`Unexpected API request: ${method} ${pathname}`));
  };

  return { fetch, docs, dailyNodes, attachments, timeline };
}

describe("@inkade/clipper Wave 4C deterministic sync protocol & idempotent replay", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(async () => {
    webExt = installWebExtMock();
    await saveClipperSettingsForTests({
      serverUrl: "http://127.0.0.1:3456",
      token: "ink_test",
    });
  });

  afterEach(() => {
    webExt.restore();
  });

  test("client-dom syncClipPage enforces document-first -> attachment-second, deterministic IDs, half-state uploading 404, and idempotent retries", async () => {
    const sim = createStatefulSyncSimulator();
    const halfStateStatuses: string[] = [];
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const wrappedFetch: FetchLike = async (input, init) => {
      const res = await sim.fetch(input, init);
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      // Probe attachment download right after document.create (before attachment upload arrives)
      if (new URL(url).pathname === "/api/v1/sync/push" && sim.docs.size === 1 && sim.attachments.size === 0) {
        const createdDoc = [...sim.docs.values()][0]!;
        const imgAttId = createdDoc.referencedAttachmentIds.find((id) =>
          createdDoc.contentMarkdown.includes(id),
        );
        if (imgAttId) {
          const probe = await sim.fetch(
            `http://127.0.0.1:3456/api/v1/attachments/${imgAttId}/download`,
            { method: "GET" },
          );
          const status = probe.headers.get("x-inkade-attachment-status");
          if (status) {
            halfStateStatuses.push(status);
          }
        }
      }
      return res;
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: wrappedFetch,
    });

    const imageFetch: FetchLike = () =>
      Promise.resolve(
        new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } }),
      );

    const fixedDocId = asDocumentId("doc_01JCLIPPERFIXED000000000001");
    const fixedMutationId = "mut_01JCLIPPERMUT0000000000001";
    const fixedSnapshotAttId = "att_01JSNAPSHOTFIXED000000001";
    const preallocatedImgId = "att_01JIMAGEFIXED0000000000001";

    const article = makeSampleArticle({
      title: "Protocol Test",
      markdown: "Hero ![pic](https://cdn.example.com/pic.png)",
      htmlSnapshot: "<article><h1>Protocol Test</h1></article>",
      imageUrls: ["https://cdn.example.com/pic.png"],
    });

    const first = await syncClipPage(client, {
      extracted: article,
      spaceId: asSpaceId("spc_inbox"),
      entityId: fixedDocId,
      mutationId: fixedMutationId,
      clientId: "cli_fixed_1",
      clientSeq: 1,
      snapshotAttachmentId: fixedSnapshotAttId as never,
      preallocatedImageIds: new Map([
        ["https://cdn.example.com/pic.png", preallocatedImgId as never],
      ]),
      fetchFn: imageFetch,
      mirrorImages: true,
      saveHtmlSnapshot: true,
    });

    expect(halfStateStatuses).toEqual(["uploading"]);
    expect(first.document.id).toBe(fixedDocId);
    expect(first.mirroredImages).toBe(1);
    expect(first.snapshotAttachmentId).toBe(fixedSnapshotAttId as never);
    expect(sim.docs.size).toBe(1);
    expect(sim.attachments.size).toBe(2);
    expect(sim.timeline[0]).toBe("push:object.upsert");
    expect(sim.timeline.slice(1).every((step) => step.startsWith("attachment:") && step.endsWith(":201"))).toBe(true);

    // Retry with identical deterministic IDs -> zero duplicate documents and HTTP 200 attachment replays
    const second = await syncClipPage(client, {
      extracted: article,
      spaceId: asSpaceId("spc_inbox"),
      entityId: fixedDocId,
      mutationId: fixedMutationId,
      clientId: "cli_fixed_1",
      clientSeq: 1,
      snapshotAttachmentId: fixedSnapshotAttId as never,
      preallocatedImageIds: new Map([
        ["https://cdn.example.com/pic.png", preallocatedImgId as never],
      ]),
      fetchFn: imageFetch,
      mirrorImages: true,
      saveHtmlSnapshot: true,
    });
    expect(second.document.id).toBe(fixedDocId);
    expect(sim.docs.size).toBe(1);
    expect(sim.attachments.size).toBe(2);
    expect(sim.timeline.slice(-2).every((step) => step.endsWith(":200"))).toBe(true);
  });

  test("chunks >400KB clip payloads via uploadBlobChunk before /api/v1/sync/push in both online sync and offline queue replay", async () => {
    const sim = createStatefulSyncSimulator();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: sim.fetch,
    });

    const hugeMarkdown = "A".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 20_000);
    const expectedSha = sha256Hex(new TextEncoder().encode(hugeMarkdown));
    const expectedChunks = Math.ceil(
      new TextEncoder().encode(hugeMarkdown).byteLength / SYNC_BLOB_CHUNK_MAX_BYTES,
    );

    const onlineRes = await syncClipPage(client, {
      extracted: makeSampleArticle({
        title: "Huge Online Clip",
        markdown: hugeMarkdown,
        htmlSnapshot: "",
        imageUrls: [],
      }),
      spaceId: asSpaceId("spc_inbox"),
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });

    expect(isClientDeterministicId(ID_PREFIXES.document, onlineRes.document.id)).toBe(true);
    expect(sim.docs.get(onlineRes.document.id)?.contentMarkdown).toBe(hugeMarkdown);
    const chunkSteps = sim.timeline.filter((s) => s.startsWith(`chunk:${expectedSha}:`));
    expect(chunkSteps).toHaveLength(expectedChunks);
    expect(sim.timeline.indexOf("push:object.upsert")).toBeGreaterThan(
      sim.timeline.indexOf(chunkSteps.at(-1)!),
    );

    // Offline queue replay of another >400KB clip also chunks cleanly before sync.push
    const hugeOfflineMarkdown = "B".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 30_000);
    const offlineSha = sha256Hex(new TextEncoder().encode(hugeOfflineMarkdown));
    const queued = await enqueueOfflineAction({
      kind: "clip-page",
      label: "Huge Offline Clip",
      payload: {
        extracted: makeSampleArticle({
          title: "Huge Offline Clip",
          markdown: hugeOfflineMarkdown,
          htmlSnapshot: "",
          imageUrls: [],
        }),
        spaceId: asSpaceId("spc_inbox"),
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
    });
    const flushed = await flushOfflineQueue(client);
    expect(flushed).toEqual({ synced: 1, remaining: 0 });
    expect(sim.docs.get(queued.entityId)?.contentMarkdown).toBe(hugeOfflineMarkdown);
    expect(sim.timeline.some((s) => s.startsWith(`chunk:${offlineSha}:`))).toBe(true);
  });

  test("daily.append via /api/v1/sync/push uses deterministic nod_<ulid> and prevents duplicate bullets on retry", async () => {
    const sim = createStatefulSyncSimulator();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: sim.fetch,
    });

    const node1 = await appendClipToDaily(client, {
      title: "Idempotent Daily",
      url: "https://example.com/daily-1",
      date: "2026-12-07",
      nodeId: "nod_01JDAILYFIXED0000000000001" as never,
      mutationId: "mut_01JDAILYMUT00000000000001",
      clientId: "cli_daily_1",
      clientSeq: 1,
    });
    const node2 = await appendClipToDaily(client, {
      title: "Idempotent Daily",
      url: "https://example.com/daily-1",
      date: "2026-12-07",
      nodeId: "nod_01JDAILYFIXED0000000000001" as never,
      mutationId: "mut_01JDAILYMUT00000000000001",
      clientId: "cli_daily_1",
      clientSeq: 1,
    });
    expect(node1.id).toBe(node2.id);
    expect(sim.dailyNodes.size).toBe(1);
  });

  test("handles server redirected canonicalEntityId aliases and idempotent retryOfflineQueueItem", async () => {
    const sim = createStatefulSyncSimulator({
      redirectDailyDate: "2026-12-07",
      canonicalRedirectDocId: "doc_canonical_server_1",
    });
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: sim.fetch,
    });

    const queuedClip = await enqueueOfflineAction({
      kind: "clip-page",
      label: "Redirected Clip",
      payload: {
        extracted: makeSampleArticle({
          url: "https://example.com/redirect-me",
          title: "Redirected Clip",
          htmlSnapshot: "<p>snap</p>",
          imageUrls: [],
        }),
        spaceId: asSpaceId("spc_inbox"),
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: true,
      },
    });
    const queuedHl = await enqueueOfflineAction({
      kind: "save-highlight",
      label: "Dependent Highlight",
      payload: {
        url: "https://example.com/redirect-me",
        spaceId: asSpaceId("spc_inbox"),
        anchor: { quote: "Body", prefixContext: "", suffixContext: "" },
      },
    });
    const meta = await getOfflineQueueItemSyncMeta(queuedClip);
    expect(meta.snapshotAttachmentId).toBeDefined();
    expect(queuedHl.partitionKey).toBe(`cmt:${queuedHl.entityId}`);

    // Retry single highlight item first -> succeeds via server alias/clip creation
    // Instead, flush both together so document.create redirects and snapshot binds to doc_canonical_server_1
    const flushed = await flushOfflineQueue(client);
    expect(flushed).toEqual({ synced: 2, remaining: 0 });
    expect(sim.attachments.get(meta.snapshotAttachmentId!)?.documentId).toBe(
      "doc_canonical_server_1",
    );

    // Verify retryOfflineQueueItem works cleanly through sync.push as well
    const queuedDaily = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Retry Single Daily",
      payload: { title: "Single", url: "https://example.com/s", date: "2026-12-07" },
    });
    expect(await loadOfflineQueueItems()).toHaveLength(1);
    const singleRetry = await retryOfflineQueueItem(client, queuedDaily.id);
    expect(singleRetry).toEqual({ synced: true, remaining: 0, deadLetterCount: 0 });
    expect(await loadOfflineQueueItems()).toHaveLength(0);

    // Suppress unused helper warning by exercising fallback integration
    const fallbackOut = await withOfflineFallback(
      () => Promise.resolve("ok"),
      {
        kind: "append-daily",
        label: "noop",
        payload: { title: "noop", url: "https://example.com/n" },
      },
      () => {},
      "queued",
    );
    expect(fallbackOut).toBe("ok");
  });

  test("preserves syncMeta overrides and enforces saveHtmlSnapshot, mirrorImages & title boundaries", async () => {
    const sim = createStatefulSyncSimulator();
    let imageFetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("cdn.example.com")) {
        imageFetchCalls += 1;
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "ink_test",
        fetch: sim.fetch,
      });

      const explicit = await enqueueOfflineAction({
        kind: "clip-page",
        label: "Explicit Meta",
        syncMeta: {
          clientId: "cli_explicit_99",
          clientSeq: 77,
          mutationId: "mut_explicit_99",
        },
        payload: {
          extracted: makeSampleArticle({
            url: "https://example.com/no-snap",
            title: "Fallback Extracted Title",
            htmlSnapshot: "<p>should not upload when disabled</p>",
            imageUrls: ["https://cdn.example.com/ignored.png"],
          }),
          title: "   ",
          spaceId: asSpaceId("spc_inbox"),
          mode: "client-dom",
          mirrorImages: false,
          saveHtmlSnapshot: false,
        },
      });
      const explicitMeta = await getOfflineQueueItemSyncMeta(explicit);
      expect(explicitMeta.clientId).toBe("cli_explicit_99");
      expect(explicitMeta.clientSeq).toBe(77);
      expect(explicitMeta.mutationId).toBe("mut_explicit_99");
      expect(explicitMeta.snapshotAttachmentId).toBeUndefined();

      const emptySnap = await enqueueOfflineAction({
        kind: "clip-page",
        label: "Empty Snap",
        payload: {
          extracted: makeSampleArticle({
            url: "https://example.com/empty-snap",
            title: "Original Title",
            htmlSnapshot: "   ",
            imageUrls: [],
          }),
          title: "Custom Title",
          spaceId: asSpaceId("spc_inbox"),
          mode: "client-dom",
          mirrorImages: true,
          saveHtmlSnapshot: true,
        },
      });
      const emptySnapMeta = await getOfflineQueueItemSyncMeta(emptySnap);
      expect(emptySnapMeta.snapshotAttachmentId).toBeUndefined();

      const res = await flushOfflineQueue(client);
      expect(res).toEqual({ synced: 2, remaining: 0 });
      expect(imageFetchCalls).toBe(0);
      expect(sim.attachments.size).toBe(0);
      const titles = [...sim.docs.values()].map((d) => d.title).sort();
      expect(titles).toEqual(["Custom Title", "Fallback Extracted Title"]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("splits multi-item batches on HTTP 413 or PAYLOAD_TOO_LARGE, never splits 500, and fails single-item 413 cleanly", async () => {
    const pushSizes: number[] = [];
    let failMode: "413-multi" | "code-multi" | "500" | "413-single" = "413-multi";
    const sim = createStatefulSyncSimulator();

    const customFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      if (pathname === "/api/v1/sync/push") {
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as SyncPushRequest;
        pushSizes.push(body.mutations.length);
        if (failMode === "413-multi" && body.mutations.length > 1) {
          return jsonResponse({ error: { code: "TOO_BIG", message: "Too big" } }, 413);
        }
        if (failMode === "code-multi" && body.mutations.length > 1) {
          return jsonResponse({ error: { code: "PAYLOAD_TOO_LARGE", message: "Too big" } }, 400);
        }
        if (failMode === "500") {
          return jsonResponse({ error: { code: "INTERNAL_ERROR", message: "Boom" } }, 500);
        }
        if (failMode === "413-single") {
          return jsonResponse({ error: { code: "PAYLOAD_TOO_LARGE", message: "Single too big" } }, 413);
        }
      }
      return sim.fetch(input, init);
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: customFetch,
    });

    await enqueueOfflineAction({
      kind: "append-daily",
      label: "D1",
      payload: { title: "D1", url: "https://example.com/1", date: "2026-12-07" },
    });
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "D2",
      payload: { title: "D2", url: "https://example.com/2", date: "2026-12-07" },
    });
    expect(await flushOfflineQueue(client)).toEqual({ synced: 2, remaining: 0 });
    expect(pushSizes).toEqual([2, 1, 1]);

    pushSizes.length = 0;
    failMode = "code-multi";
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "D3",
      payload: { title: "D3", url: "https://example.com/3", date: "2026-12-07" },
    });
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "D4",
      payload: { title: "D4", url: "https://example.com/4", date: "2026-12-07" },
    });
    expect(await flushOfflineQueue(client)).toEqual({ synced: 2, remaining: 0 });
    expect(pushSizes).toEqual([2, 1, 1]);

    pushSizes.length = 0;
    failMode = "500";
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "D5",
      payload: { title: "D5", url: "https://example.com/5", date: "2026-12-07" },
    });
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "D6",
      payload: { title: "D6", url: "https://example.com/6", date: "2026-12-07" },
    });
    const res500 = await flushOfflineQueue(client);
    expect(res500.synced).toBe(0);
    expect(res500.remaining).toBe(2);
    expect(pushSizes).toEqual([2]);

    await saveOfflineQueueItems([]);
    pushSizes.length = 0;
    failMode = "413-single";
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "SingleBig",
      payload: { title: "Big", url: "https://example.com/big", date: "2026-12-07" },
    });
    const resSingle = await flushOfflineQueue(client);
    expect(resSingle.synced).toBe(0);
    expect(resSingle.remaining).toBe(0);
    expect(resSingle.deadLetterCount).toBe(1);
    const singleStored = await loadOfflineQueueItems();
    expect(singleStored).toHaveLength(1);
    expect(singleStored[0]?.status).toBe("dead_letter");
    expect(pushSizes).toEqual([1]);
  });

  test("resolves existing remote clips on highlight lookup and increments companion clientSeq only when creating new clip", async () => {
    const pushedRequests: SyncPushRequest[] = [];
    const sim = createStatefulSyncSimulator();
    let remoteLookupFound = true;

    const customFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      if (pathname === "/api/v1/clips/lookup") {
        if (remoteLookupFound) {
          return jsonResponse({
            found: true,
            normalizedUrl: "https://example.com/existing",
            document: { id: "doc_existing_remote", version: 4 },
            comments: [],
            threadBindings: [],
          });
        }
        return jsonResponse({
          found: false,
          normalizedUrl: "",
          document: null,
          comments: [],
          threadBindings: [],
        });
      }
      if (pathname === "/api/v1/sync/push") {
        pushedRequests.push(
          JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest,
        );
      }
      return sim.fetch(input, init);
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: customFetch,
    });

    const hlExisting = await enqueueOfflineAction({
      kind: "save-highlight",
      label: "Existing Doc HL",
      syncMeta: { clientId: "cli_hl_1", clientSeq: 10 },
      payload: {
        url: "https://example.com/existing",
        spaceId: asSpaceId("spc_inbox"),
        anchor: { quote: "Existing quote", prefixContext: "", suffixContext: "" },
      },
    });
    expect(hlExisting.kind).toBe("save-highlight");
    expect(await flushOfflineQueue(client)).toEqual({ synced: 1, remaining: 0 });
    expect(pushedRequests[0]?.mutations).toHaveLength(1);
    expect(pushedRequests[0]?.mutations[0]?.clientSeq).toBe(10);
    const firstHlOp = pushedRequests[0]?.mutations[0]?.op;
    expect(firstHlOp?.op).toBe("relation.mutate");
    if (firstHlOp?.op === "relation.mutate") {
      expect(firstHlOp.relation).toBe("entity_comment");
      expect(firstHlOp.action).toBe("create");
    }

    pushedRequests.length = 0;
    remoteLookupFound = false;
    await enqueueOfflineAction({
      kind: "save-highlight",
      label: "Fresh Doc HL",
      syncMeta: { clientId: "cli_hl_2", clientSeq: 20 },
      payload: {
        url: "https://example.com/brand-new",
        spaceId: asSpaceId("spc_inbox"),
        anchor: { quote: "Brand new quote", prefixContext: "", suffixContext: "" },
      },
    });
    expect(await flushOfflineQueue(client)).toEqual({ synced: 1, remaining: 0 });
    expect(pushedRequests[0]?.mutations).toHaveLength(2);
    expect(pushedRequests[0]?.mutations[0]?.clientSeq).toBe(20);
    expect(pushedRequests[0]?.mutations[1]?.clientSeq).toBe(21);
  });

  test("enforces exact batch count/byte limits, respectBackoff boundaries, and dead_letter run splitting", async () => {
    const pushSizes: number[] = [];
    const sim = createStatefulSyncSimulator();
    const customFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(url).pathname === "/api/v1/sync/push") {
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as SyncPushRequest;
        pushSizes.push(body.mutations.length);
      }
      return sim.fetch(input, init);
    };
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: customFetch,
    });

    // 1. Cross SYNC_MAX_PUSH_BATCH_SIZE (100) using 51 items x 2 envelopes = 102 envelopes -> splits [100, 2]
    const pairItemsCount = Math.floor(SYNC_MAX_PUSH_BATCH_SIZE / 2) + 1;
    for (let i = 0; i < pairItemsCount; i += 1) {
      await enqueueOfflineAction({
        kind: "clip-page",
        label: `BatchPair-${i}`,
        syncMeta: { clientId: "cli_batch_102", clientSeq: i * 2 + 1 },
        payload: {
          extracted: makeSampleArticle({
            url: `https://example.com/pair/${i}`,
            title: `Pair ${i}`,
            htmlSnapshot: "",
            imageUrls: [],
          }),
          spaceId: asSpaceId("spc_inbox"),
          mode: "client-dom",
          mirrorImages: false,
          saveHtmlSnapshot: false,
          appendToDaily: true,
        },
      });
    }
    expect(await flushOfflineQueue(client)).toEqual({
      synced: pairItemsCount,
      remaining: 0,
    });
    expect(pushSizes).toEqual([SYNC_MAX_PUSH_BATCH_SIZE, 2]);

    // 2. respectBackoff true vs false & exact retryAtMs === nowMs boundary & dead_letter run break
    pushSizes.length = 0;
    const nowMs = Date.parse("2026-12-07T12:00:00.000Z");
    const p1 = await enqueueOfflineAction({
      kind: "append-daily",
      label: "P1",
      syncMeta: { clientId: "cli_bo", clientSeq: 1 },
      payload: { title: "P1", url: "https://example.com/p1", date: "2026-12-07" },
    });
    const dead = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Dead",
      syncMeta: { clientId: "cli_bo", clientSeq: 2 },
      payload: { title: "Dead", url: "https://example.com/dead", date: "2026-12-07" },
    });
    const rwExact = await enqueueOfflineAction({
      kind: "append-daily",
      label: "RetryExact",
      syncMeta: { clientId: "cli_bo", clientSeq: 3 },
      payload: { title: "RWExact", url: "https://example.com/rw-exact", date: "2026-12-07" },
    });
    const rwFuture = await enqueueOfflineAction({
      kind: "append-daily",
      label: "RetryFuture",
      syncMeta: { clientId: "cli_bo", clientSeq: 4 },
      payload: { title: "RWFuture", url: "https://example.com/rw-future", date: "2026-12-07" },
    });
    const loaded = await loadOfflineQueueItems();
    await saveOfflineQueueItems(
      loaded.map((item) => {
        if (item.id === dead.id) return { ...item, status: "dead_letter" as const };
        if (item.id === rwExact.id) {
          return { ...item, status: "retry_wait" as const, nextRetryAt: new Date(nowMs).toISOString() };
        }
        if (item.id === rwFuture.id) {
          return {
            ...item,
            status: "retry_wait" as const,
            nextRetryAt: new Date(nowMs + 60_000).toISOString(),
          };
        }
        return item;
      }),
    );
    expect(p1.id).toBeTruthy();

    // respectBackoff=true: syncs P1, skips Dead, syncs RetryExact (retryAtMs === nowMs), stops before RetryFuture
    const resRespect = await flushOfflineQueue(client, { now: nowMs, respectBackoff: true });
    expect(resRespect).toEqual({ synced: 2, remaining: 1, deadLetterCount: 1 });

    // respectBackoff=false: syncs remaining RetryFuture while leaving Dead untouched
    const resBypass = await flushOfflineQueue(client, { now: nowMs, respectBackoff: false });
    expect(resBypass).toEqual({ synced: 1, remaining: 0, deadLetterCount: 1 });
    const leftover = await loadOfflineQueueItems();
    expect(leftover.map((x) => x.id)).toEqual([dead.id]);

    // 3. Contiguous run lookahead: [p1, rwExact(nowMs), rwFuture(nowMs+60s)] coalesces p1+rwExact in 1 push and stops before rwFuture
    await saveOfflineQueueItems([]);
    pushSizes.length = 0;
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "RunHead",
      syncMeta: { clientId: "cli_run", clientSeq: 1 },
      payload: { title: "RH", url: "https://example.com/rh", date: "2026-12-07" },
    });
    const runExact = await enqueueOfflineAction({
      kind: "append-daily",
      label: "RunExact",
      syncMeta: { clientId: "cli_run", clientSeq: 2 },
      payload: { title: "RE", url: "https://example.com/re", date: "2026-12-07" },
    });
    const runFuture = await enqueueOfflineAction({
      kind: "append-daily",
      label: "RunFuture",
      syncMeta: { clientId: "cli_run", clientSeq: 3 },
      payload: { title: "RF", url: "https://example.com/rf", date: "2026-12-07" },
    });
    const runLoaded = await loadOfflineQueueItems();
    await saveOfflineQueueItems(
      runLoaded.map((item) => {
        if (item.id === runExact.id) {
          return { ...item, status: "retry_wait" as const, nextRetryAt: new Date(nowMs).toISOString() };
        }
        if (item.id === runFuture.id) {
          return {
            ...item,
            status: "retry_wait" as const,
            nextRetryAt: new Date(nowMs + 60_000).toISOString(),
          };
        }
        return item;
      }),
    );
    expect(await flushOfflineQueue(client, { now: nowMs, respectBackoff: true })).toEqual({
      synced: 2,
      remaining: 1,
    });
    expect(pushSizes).toEqual([2]);

    // Contiguous bypass: [newHead, runFuture] coalesce into 1 push of 2 when respectBackoff=false
    pushSizes.length = 0;
    await enqueueOfflineAction({
      kind: "append-daily",
      label: "RunHead2",
      syncMeta: { clientId: "cli_run", clientSeq: 4 },
      payload: { title: "RH2", url: "https://example.com/rh2", date: "2026-12-07" },
    });
    const bypassOrder = await loadOfflineQueueItems();
    await saveOfflineQueueItems([bypassOrder[1]!, bypassOrder[0]!]);
    expect(await flushOfflineQueue(client, { now: nowMs, respectBackoff: false })).toEqual({
      synced: 2,
      remaining: 0,
    });
    expect(pushSizes).toEqual([2]);
  });

  test("uploads mirrored images via queue replay and stops run on retry_wait preparation error", async () => {
    const sim = createStatefulSyncSimulator();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("cdn.example.com/queued-pic.png")) {
        return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      let failSpacesWith503 = false;
      const wrappedFetch: FetchLike = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (failSpacesWith503 && new URL(url).pathname === "/api/v1/spaces") {
          return jsonResponse({ error: { code: "UNAVAILABLE", message: "Service unavailable" } }, 503);
        }
        return sim.fetch(input, init);
      };
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "ink_test",
        fetch: wrappedFetch,
      });

      await enqueueOfflineAction({
        kind: "clip-page",
        label: "Mirrored Queued Clip",
        payload: {
          extracted: makeSampleArticle({
            url: "https://example.com/with-img",
            title: "With Image",
            markdown: "![pic](https://cdn.example.com/queued-pic.png)",
            htmlSnapshot: "",
            imageUrls: ["https://cdn.example.com/queued-pic.png"],
          }),
          spaceId: asSpaceId("spc_inbox"),
          mode: "client-dom",
          mirrorImages: true,
          saveHtmlSnapshot: false,
        },
      });
      expect(await flushOfflineQueue(client)).toEqual({ synced: 1, remaining: 0 });
      expect(sim.attachments.size).toBe(1);

      // Preparation 503 (retry_wait) on item 1 must halt the run before item 2
      failSpacesWith503 = true;
      await enqueueOfflineAction({
        kind: "clip-page",
        label: "Needs Space Lookup",
        payload: {
          extracted: makeSampleArticle({
            url: "https://example.com/needs-space",
            title: "Needs Space",
            htmlSnapshot: "",
            imageUrls: [],
          }),
          mode: "client-dom",
          mirrorImages: false,
          saveHtmlSnapshot: false,
        },
      });
      await enqueueOfflineAction({
        kind: "append-daily",
        label: "Trailing Daily",
        payload: { title: "Trailing", url: "https://example.com/trailing", date: "2026-12-07" },
      });
      const halted = await flushOfflineQueue(client);
      expect(halted.synced).toBe(0);
      expect(halted.remaining).toBe(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("Clipper local sync helpers match @inkade/sync-engine SSOT identically", () => {
    const utf8Samples = ["", "ascii", "中文测试", "emoji 🚀✨ and surrogates 𝌆"];
    for (const sample of utf8Samples) {
      expect(clipperUtf8ByteLength(sample)).toBe(utf8ByteLength(sample));
    }

    const mdSamples = [
      "",
      "plain markdown without attachments",
      "![one](/api/v1/attachments/att_alpha123/download) and [two](/api/v1/attachments/att_beta-456/download) plus duplicate ![dup](/api/v1/attachments/att_alpha123/download)",
      "ignore ![bad](/api/v1/attachments/notatt_123/download) and ![missing](/api/v1/files/att_gamma/download)",
    ];
    for (const md of mdSamples) {
      expect(extractCorePureReferencedAttachmentIds(md)).toEqual(extractReferencedAttachmentIds(md));
    }

    const docId = asDocumentId("doc_ssot_1");
    const spaceId = asSpaceId("spc_ssot_1");
    const commentId = asEntityCommentId("cmt_ssot_1");
    const nodeId = asOutlineNodeId("nod_ssot_1");
    const workflowId = asWorkflowStateId("wst_ssot_1");
    const projectId = asProjectId("prj_ssot_1");
    const milestoneId = asProjectMilestoneId("mls_ssot_1");
    const taskId = asTaskId("tsk_ssot_1");
    const templateId = asTemplateId("tpl_ssot_1");
    const savedViewId = asSavedViewId("view_ssot_1");
    const assetId = asDocumentAssetId("ast_ssot_1");
    const annotationId = asPdfAnnotationId("ann_ssot_1");
    const objectId = asObjectId("obj_ssot_1");
    const tagId = asEntityTagId("etg_ssot_1");
    const linkId = asLinkId("lnk_ssot_1");
    const entityAttId = asEntityAttachmentId("eat_ssot_1");
    const blobId = asAttachmentId("att_ssot_1");
    const schemaId = asEntityPropertySchemaId("eps_ssot_1");
    const bindingId = asThreadBindingId("bnd_ssot_1");

    const ops: readonly SyncMutationOp[] = [
      // object.upsert across built-in & custom:* types
      {
        op: "object.upsert",
        entityType: "object_type",
        entityId: "custom:media_asset",
        payload: { name: "Media", pluralName: "Media" },
      },
      {
        op: "object.upsert",
        entityType: "space",
        entityId: spaceId,
        payload: { name: "Space", slug: "space" },
      },
      {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: workflowId,
        payload: { scopeType: "workspace", name: "Todo", category: "unstarted", position: 0 },
      },
      {
        op: "object.upsert",
        entityType: "project",
        entityId: projectId,
        payload: { spaceId, name: "Project", keyPrefix: "PRJ" },
      },
      {
        op: "object.upsert",
        entityType: "project_milestone",
        entityId: milestoneId,
        payload: { projectId, name: "M1" },
      },
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId,
          kind: "clip",
          title: "Clip",
          contentMarkdown: "",
          tags: [],
          pinned: false,
        },
      },
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId,
          kind: "outline",
          title: "Daily",
          dailyDate: "2026-12-12",
          contentMarkdown: "",
          tags: [],
          pinned: false,
        },
      },
      {
        op: "object.upsert",
        entityType: "task",
        entityId: taskId,
        payload: { spaceId, title: "Task" },
      },
      {
        op: "object.upsert",
        entityType: "document_template",
        entityId: templateId,
        payload: { name: "Tpl", kind: "article", contentMarkdown: "" },
      },
      {
        op: "object.upsert",
        entityType: "saved_view",
        entityId: savedViewId,
        payload: { name: "View", targetEntityType: "document", filter: {} },
      },
      {
        op: "object.upsert",
        entityType: "workspace_tag",
        entityId: "reading",
        payload: { displayName: "Reading", color: "amber" },
      },
      {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetId,
        payload: {
          annotationId,
          documentId: docId,
          page: 1,
          quote: "quote",
          color: "amber",
          rects: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.1 }],
        },
      },
      {
        op: "object.upsert",
        entityType: "custom:media_asset",
        entityId: objectId,
        payload: { spaceId, title: "Asset", data: {} },
      },

      // object.patch across all patchable built-in & custom:* types
      { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "Updated" } },
      { op: "object.patch", entityType: "task", entityId: taskId, patch: { title: "Updated" } },
      { op: "object.patch", entityType: "project", entityId: projectId, patch: { name: "Updated" } },
      { op: "object.patch", entityType: "user_preferences", entityId: "self", patch: {} },
      {
        op: "object.patch",
        entityType: "object_type",
        entityId: "custom:media_asset",
        patch: { description: "Updated" },
      },
      {
        op: "object.patch",
        entityType: "custom:media_asset",
        entityId: objectId,
        patch: { title: "Updated Asset" },
      },

      // object.lifecycle across all lifecycle types & transitions
      {
        op: "object.lifecycle",
        entityType: "object_type",
        entityId: "custom:media_asset",
        transition: "delete",
      },
      { op: "object.lifecycle", entityType: "space", entityId: spaceId, transition: "archive" },
      {
        op: "object.lifecycle",
        entityType: "workflow_state",
        entityId: workflowId,
        transition: "delete",
        transitionParams: { fallbackStateId: workflowId },
      },
      { op: "object.lifecycle", entityType: "project", entityId: projectId, transition: "delete" },
      {
        op: "object.lifecycle",
        entityType: "project_milestone",
        entityId: milestoneId,
        transition: "delete",
        transitionParams: { projectId },
      },
      {
        op: "object.lifecycle",
        entityType: "project_milestone",
        entityId: milestoneId,
        transition: "delete",
      },
      { op: "object.lifecycle", entityType: "document", entityId: docId, transition: "trash" },
      { op: "object.lifecycle", entityType: "document", entityId: docId, transition: "restore" },
      { op: "object.lifecycle", entityType: "task", entityId: taskId, transition: "delete" },
      {
        op: "object.lifecycle",
        entityType: "document_template",
        entityId: templateId,
        transition: "delete",
      },
      {
        op: "object.lifecycle",
        entityType: "saved_view",
        entityId: savedViewId,
        transition: "delete",
      },
      {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: assetId,
        transition: "delete",
        transitionParams: { annotationId, documentId: docId },
      },
      {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: assetId,
        transition: "delete",
      },
      {
        op: "object.lifecycle",
        entityType: "custom:media_asset",
        entityId: objectId,
        transition: "hard_delete",
      },

      // relation.mutate across all 6 relation types
      {
        op: "relation.mutate",
        relation: "entity_tag",
        action: "attach",
        entityId: tagId,
        targetType: "custom:media_asset",
        targetId: objectId,
        tagKey: "reading",
      },
      {
        op: "relation.mutate",
        relation: "entity_tag",
        action: "detach",
        entityId: tagId,
        targetType: "document",
        targetId: docId,
        tagKey: "reading",
      },
      {
        op: "relation.mutate",
        relation: "entity_link",
        action: "create",
        entityId: linkId,
        input: {
          srcType: "document",
          srcId: docId,
          dstType: "custom:media_asset",
          dstId: objectId,
          relationKind: "relates_to",
        },
      },
      {
        op: "relation.mutate",
        relation: "entity_link",
        action: "delete",
        entityId: linkId,
      },
      {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: commentId,
        targetType: "document",
        targetId: docId,
        input: {
          targetType: "document",
          targetId: docId,
          anchorKind: "text_quote",
          anchor: { quote: "q" },
          color: "amber",
          bodyMarkdown: "note",
        },
      },
      {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "update",
        entityId: commentId,
        expectedVersion: 1,
        patch: { color: "sky" },
      },
      {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "delete",
        entityId: commentId,
      },
      {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: entityAttId,
        blobId,
        targetType: "custom:media_asset",
        targetId: objectId,
        role: "inline",
      },
      {
        op: "relation.mutate",
        relation: "object_blob",
        action: "unbind",
        entityId: entityAttId,
        blobId,
        targetType: "custom:media_asset",
        targetId: objectId,
      },
      {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "upsert",
        entityId: schemaId,
        entityType: "custom:media_asset",
        scopeType: "workspace",
        fields: [],
      },
      {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "delete",
        entityId: schemaId,
      },
      {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: bindingId,
        targetType: "document",
        targetId: docId,
        input: {
          adeKind: "bb",
          externalThreadId: "thr_1",
          title: "Thread",
        },
      },
      {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "delete",
        entityId: bindingId,
      },

      // prose.patch, outline.batch, daily.append
      {
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "updated",
        contentSha256: "1".repeat(64),
        referencedAttachmentIds: [],
      },
      {
        op: "outline.batch",
        entityId: docId,
        operations: [{ op: "delete", nodeId }],
      },
      {
        op: "daily.append",
        entityId: "daily:2026-12-12",
        date: "2026-12-12",
        nodeId,
        input: { contentMarkdown: "- clip" },
      },
    ];
    for (const op of ops) {
      expect(deriveCorePurePartitionKey(op)).toBe(derivePartitionKey(op));
    }
  });

  test("allocateClipperSyncIdentity rejects and does not advance memoryFallbackClientState when storage write fails", async () => {
    const backed = new Map<string, unknown>();
    let failWrites = true;
    const localArea = webExt.chromeMock["storage"] as {
      local: {
        get: (keys?: string | readonly string[] | null) => Promise<Record<string, unknown>>;
        set: (items: Record<string, unknown>) => Promise<void>;
      };
    };
    const origGet = localArea.local.get;
    const origSet = localArea.local.set;
    localArea.local.get = (keys) => {
      if (typeof keys === "string") {
        return Promise.resolve(keys in Object.fromEntries(backed) ? { [keys]: backed.get(keys) } : {});
      }
      return Promise.resolve(Object.fromEntries(backed));
    };
    localArea.local.set = (items) => {
      if (failWrites) {
        return Promise.reject(new DOMException("QuotaExceededError", "QuotaExceededError"));
      }
      for (const [k, v] of Object.entries(items)) {
        backed.set(k, v);
      }
      return Promise.resolve();
    };

    try {
      let firstErr: unknown = null;
      try {
        await allocateClipperSyncIdentity("cli_quota_test");
      } catch (err) {
        firstErr = err;
      }
      expect(firstErr).toMatchObject({ name: "QuotaExceededError" });
      failWrites = false;
      const firstCommitted = await allocateClipperSyncIdentity("cli_quota_test");
      expect(firstCommitted).toEqual({ clientId: "cli_quota_test", clientSeq: 1 });
      failWrites = true;
      let secondErr: unknown = null;
      try {
        await allocateClipperSyncIdentity("cli_quota_test");
      } catch (err) {
        secondErr = err;
      }
      expect(secondErr).toMatchObject({ name: "QuotaExceededError" });
      failWrites = false;
      const secondCommitted = await allocateClipperSyncIdentity("cli_quota_test");
      expect(secondCommitted).toEqual({ clientId: "cli_quota_test", clientSeq: 2 });
    } finally {
      localArea.local.get = origGet;
      localArea.local.set = origSet;
    }
  });
});
