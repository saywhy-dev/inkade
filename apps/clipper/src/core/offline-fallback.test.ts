import { beforeEach, describe, expect, test } from "bun:test";
import { InkadeApiError } from "@inkade/sdk";
import { t } from "@inkade/i18n";
import { CLIPPER_OFFLINE_QUEUE_KEY } from "../shared/storage/area.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { withOfflineFallback } from "./offline-fallback.ts";

let memoryStore: Record<string, unknown> = {};

function installMockStorage(): void {
  memoryStore = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: (key: string) => Promise.resolve({ [key]: memoryStore[key] }),
        set: (patch: Record<string, unknown>) => {
          Object.assign(memoryStore, patch);
          return Promise.resolve();
        },
      },
    },
    action: {
      setBadgeBackgroundColor: () => Promise.resolve(),
      setBadgeText: () => Promise.resolve(),
    },
  };
}

const INGEST_PAYLOAD = {
  kind: "ingest-url" as const,
  label: "Example page",
  payload: { url: "https://example.com/page", tags: [] },
};

describe("apps/clipper withOfflineFallback", () => {
  beforeEach(() => {
    installMockStorage();
  });

  test("returns the action result and never touches the queue on success", async () => {
    const queued: string[] = [];
    const result = await withOfflineFallback(
      () => Promise.resolve("clip-created"),
      INGEST_PAYLOAD,
      (message) => {
        queued.push(message);
      },
    );

    expect(result).toBe("clip-created");
    expect(queued).toEqual([]);
    expect(await loadOfflineQueueItems()).toHaveLength(0);
    expect(memoryStore[CLIPPER_OFFLINE_QUEUE_KEY] ?? []).toHaveLength(0);
  });

  test("a retryable network error enqueues the payload and reports the queued message", async () => {
    const queued: string[] = [];
    const result = await withOfflineFallback<string>(
      () => Promise.reject(new TypeError("Failed to fetch")),
      INGEST_PAYLOAD,
      (message) => {
        queued.push(message);
      },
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
    ).catch((caught: unknown) => caught);

    expect(error).toBe(failure);
    expect(queued).toEqual([]);
    expect(await loadOfflineQueueItems()).toHaveLength(0);
  });
});
