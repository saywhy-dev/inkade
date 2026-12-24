import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId, ID_PREFIXES, isClientDeterministicId, type SyncPushRequest } from "@inkade/core";
import { t } from "@inkade/i18n";
import { createInkadeClient, InkadeApiError, type FetchLike } from "@inkade/sdk";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { syncClipPage } from "./clip-sync.ts";
import { withOfflineFallback } from "./offline-fallback.ts";
import { getOfflineQueueItemSyncMeta } from "./offline-queue.ts";
import { isRetryableNetworkError } from "./offline-queue-policy.ts";

const INGEST_PAYLOAD = {
  kind: "ingest-url" as const,
  label: "Example page",
  payload: { url: "https://example.com/page", tags: [] },
};

describe("apps/clipper withOfflineFallback", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("returns the action result and never touches the queue on success", async () => {
    const queued: string[] = [];
    const result = await withOfflineFallback(
      () => Promise.resolve("clip-created"),
      INGEST_PAYLOAD,
      (message) => {
        queued.push(message);
      },
      t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
    );

    expect(result).toBe("clip-created");
    expect(queued).toEqual([]);
    expect(await loadOfflineQueueItems()).toHaveLength(0);
  });

  test("a retryable network error enqueues the payload with deterministic sync metadata and reports the queued message", async () => {
    const queued: string[] = [];
    const result = await withOfflineFallback<string>(
      () => Promise.reject(new TypeError("Failed to fetch")),
      INGEST_PAYLOAD,
      (message) => {
        queued.push(message);
      },
      t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
    );

    expect(result).toBeNull();
    expect(queued).toEqual([
      t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
    ]);
    const items = await loadOfflineQueueItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("ingest-url");
    expect(items[0]?.label).toBe(INGEST_PAYLOAD.label);
    expect(items[0]?.status).toBe("pending");
    expect(items[0]?.lastError?.message).toBe("Failed to fetch");

    const meta = await getOfflineQueueItemSyncMeta(items[0]!);
    expect(meta.mutationId.startsWith("mut_")).toBe(true);
    expect(meta.clientId.startsWith("cli_")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.document, meta.entityId)).toBe(true);
  });

  test("reuses attempted doc_<ulid> & mutationId when online syncClipPage drops mid-flight before fallback enqueue", async () => {
    const pushedRequests: SyncPushRequest[] = [];
    const flakyFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/sync/push") && init?.method === "POST") {
        pushedRequests.push(
          JSON.parse(typeof init.body === "string" ? init.body : "{}") as SyncPushRequest,
        );
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return Promise.reject(new Error(`Unexpected API call: ${url}`));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: flakyFetch,
    });
    const sample = makeSampleArticle({ imageUrls: [] });
    const offlinePayload = {
      extracted: sample,
      spaceId: asSpaceId("spc_inbox"),
      tags: ["resilient"],
      mode: "client-dom" as const,
      mirrorImages: false,
      saveHtmlSnapshot: true,
    };

    const queued: string[] = [];
    const outcome = await withOfflineFallback(
      () => syncClipPage(client, offlinePayload),
      { kind: "clip-page", label: sample.title, payload: offlinePayload },
      (message) => {
        queued.push(message);
      },
      t("clipper.clipQueuedOffline", { title: sample.title }),
    );

    expect(outcome).toBeNull();
    expect(queued).toHaveLength(1);
    expect(pushedRequests).toHaveLength(1);
    const attemptedMut = pushedRequests[0]!.mutations[0]!;
    expect(attemptedMut.op.op).toBe("object.upsert");

    const items = await loadOfflineQueueItems();
    expect(items).toHaveLength(1);
    const queuedMeta = await getOfflineQueueItemSyncMeta(items[0]!);
    expect(queuedMeta.mutationId).toBe(attemptedMut.mutationId);
    expect(queuedMeta.entityId).toBe(
      attemptedMut.op.op === "prose.patch" ? attemptedMut.op.documentId : attemptedMut.op.entityId,
    );
    expect(queuedMeta.clientId).toBe(attemptedMut.clientId);
    expect(queuedMeta.partitionKey).toBe(attemptedMut.partitionKey);
  });

  test("programming TypeErrors are not treated as retryable network failures", async () => {
    for (const message of [
      "Cannot read properties of undefined (reading 'markdown')",
      "x is not a function",
    ]) {
      const queued: string[] = [];
      const bug = new TypeError(message);
      const error = await withOfflineFallback(
        () => Promise.reject(bug),
        INGEST_PAYLOAD,
        (msg) => {
          queued.push(msg);
        },
        "queued",
      ).catch((caught: unknown) => caught);
      expect(error).toBe(bug);
      expect(queued).toEqual([]);
      expect(await loadOfflineQueueItems()).toHaveLength(0);
    }
    expect(isRetryableNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(isRetryableNetworkError(new TypeError("fetch failed"))).toBe(true);
  });

  test("a non-retryable error rethrows and enqueues nothing", async () => {
    const queued: string[] = [];
    const failure = new InkadeApiError(400, "BAD_REQUEST", "invalid payload");

    const error = await withOfflineFallback(
      () => Promise.reject(failure),
      INGEST_PAYLOAD,
      (message) => {
        queued.push(message);
      },
      t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
    ).catch((caught: unknown) => caught);

    expect(error).toBe(failure);
    expect(queued).toEqual([]);
    expect(await loadOfflineQueueItems()).toHaveLength(0);
  });

  test("F-P2-32: passes authRequired=true for 401 TOKEN_REVOKED while preserving retry_wait queue contract", async () => {
    const callbacks: Array<{ message: string; authRequired: boolean }> = [];
    const revoked = new InkadeApiError(401, "TOKEN_REVOKED", "revoked");
    const result401 = await withOfflineFallback<string>(
      () => Promise.reject(revoked),
      INGEST_PAYLOAD,
      (message, _snapshot, authRequired) => {
        callbacks.push({ message, authRequired });
      },
      t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
    );
    expect(result401).toBeNull();
    expect(callbacks).toEqual([
      {
        message: t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
        authRequired: true,
      },
    ]);
    const itemsAfter401 = await loadOfflineQueueItems();
    expect(itemsAfter401).toHaveLength(1);
    expect(itemsAfter401[0]?.lastError?.status).toBe(401);
    expect(itemsAfter401[0]?.status).toBe("pending");

    const networkCallbacks: Array<{ message: string; authRequired: boolean }> = [];
    await withOfflineFallback<string>(
      () => Promise.reject(new TypeError("Failed to fetch")),
      INGEST_PAYLOAD,
      (message, _snapshot, authRequired) => {
        networkCallbacks.push({ message, authRequired });
      },
      t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
    );
    expect(networkCallbacks).toEqual([
      {
        message: t("clipper.clipQueuedOffline", { title: INGEST_PAYLOAD.label }),
        authRequired: false,
      },
    ]);
  });
});
