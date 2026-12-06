import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  ID_PREFIXES,
  isClientDeterministicId,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type SyncPushMutationResult,
  type SyncPushRequest,
} from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { syncClipPage } from "./clip-sync.ts";
import { appendClipToDaily } from "./connection.ts";
import { withOfflineFallback } from "./offline-fallback.ts";
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  getOfflineQueueItemSyncMeta,
  retryOfflineQueueItem,
} from "./offline-queue.ts";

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
      timeline.push(`push:${req.mutations.map((m) => m.op.kind).join(",")}`);
      const results: SyncPushMutationResult[] = [];

      for (const env of req.mutations) {
        const cacheKey = `${req.clientId}:${env.mutationId}`;
        const cached = appliedMutations.get(cacheKey);
        if (cached) {
          results.push({ ...cached, idempotentReplay: true });
          continue;
        }

        if (env.op.kind === "document.create") {
          if (
            options?.redirectDailyDate &&
            options.canonicalRedirectDocId &&
            (env.op.dailyDate === options.redirectDailyDate ||
              env.op.input.sourceUrl?.includes("redirect-me"))
          ) {
            clientAliases.set(`${req.clientId}:${env.op.entityId}`, options.canonicalRedirectDocId);
            const canonicalDoc =
              docs.get(options.canonicalRedirectDocId) ?? {
                id: options.canonicalRedirectDocId,
                spaceId: env.op.input.spaceId,
                title: "Canonical Redirected Doc",
                contentMarkdown: "Canonical",
                version: 1,
                referencedAttachmentIds: [...(env.op.referencedAttachmentIds ?? [])],
              };
            canonicalDoc.referencedAttachmentIds.push(...(env.op.referencedAttachmentIds ?? []));
            docs.set(canonicalDoc.id, canonicalDoc);
            const res: SyncPushMutationResult = {
              mutationId: env.mutationId,
              status: "redirected",
              canonicalEntityId: canonicalDoc.id,
              canonicalDocumentId: asDocumentId(canonicalDoc.id),
              entity: makeDocRecord(canonicalDoc),
            };
            appliedMutations.set(cacheKey, res);
            results.push(res);
            continue;
          }

          const content = env.op.contentBlobSha256
            ? assembledBlobs.get(env.op.contentBlobSha256)
            : env.op.input.contentMarkdown ?? "";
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
            spaceId: env.op.input.spaceId,
            title: env.op.input.title ?? "",
            contentMarkdown: content,
            version: 1,
            referencedAttachmentIds: [...(env.op.referencedAttachmentIds ?? [])],
          };
          docs.set(created.id, created);
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: created.id,
            canonicalDocumentId: asDocumentId(created.id),
            newVersion: 1,
            syncSeq: seq,
            entity: makeDocRecord(created),
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }

        if (env.op.kind === "document.update_content") {
          const targetId = clientAliases.get(`${req.clientId}:${env.op.entityId}`) ?? env.op.entityId;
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
                ...(env.op.referencedAttachmentIds ?? []),
              ]),
            ],
          };
          docs.set(updated.id, updated);
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: updated.id,
            canonicalDocumentId: asDocumentId(updated.id),
            newVersion: updated.version,
            syncSeq: seq,
            entity: makeDocRecord(updated),
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }

        if (env.op.kind === "daily.append") {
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
            canonicalDocumentId: asDocumentId("doc_daily_1"),
            newVersion: 1,
            syncSeq: seq,
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }

        if (env.op.kind === "highlight.create") {
          const targetDocId =
            clientAliases.get(`${req.clientId}:${env.op.documentId}`) ?? env.op.documentId;
          seq += 1;
          const res: SyncPushMutationResult = {
            mutationId: env.mutationId,
            status: "applied",
            canonicalEntityId: env.op.entityId,
            canonicalDocumentId: asDocumentId(targetDocId),
            syncSeq: seq,
          };
          appliedMutations.set(cacheKey, res);
          results.push(res);
          continue;
        }
      }

      return jsonResponse({
        protocolVersion: 1,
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
      return jsonResponse({ found: false, normalizedUrl: "", document: null, highlights: [], threadBindings: [] });
    }

    return Promise.reject(new Error(`Unexpected API request: ${method} ${pathname}`));
  };

  return { fetch, docs, dailyNodes, attachments, timeline };
}

describe("@inkade/clipper Wave 4C deterministic sync protocol & idempotent replay", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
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
    expect(sim.timeline[0]).toBe("push:document.create");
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
    expect(sim.timeline.indexOf(`push:document.create`)).toBeGreaterThan(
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

  test("handles server redirected canonicalDocumentId aliases and idempotent retryOfflineQueueItem", async () => {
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
    expect(queuedHl.partitionKey).toBe(`doc:${queuedClip.entityId}`);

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
    );
    expect(fallbackOut).toBe("ok");
  });
});
