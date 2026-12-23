import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { CLIPPER_OFFLINE_QUEUE_KEY } from "../../shared/storage/area.ts";
import { saveOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import {
  CLIPPER_UNCONFIGURED_SCOPE_KEY,
  computeClipperConnectionScopeKey,
  matchesClipperQueueScope,
} from "../../shared/storage/scope.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../../test-helpers/seed-connection.ts";
import { collectScopeArtifacts } from "../scope-quarantine.ts";
import { flushOfflineQueueWithSnapshot } from "./flush-runner.ts";
import { ensureClipperStorageMigrated } from "./storage-migration.ts";
import {
  findEarliestRetryAtMs,
  OFFLINE_QUEUE_RETRY_ALARM_NAME,
  syncOfflineQueueRetryAlarm,
} from "./retry-alarm.ts";
import { readClipperQueueSnapshot } from "./snapshot.ts";
import {
  clearOfflineQueueWithSnapshot,
  enqueueOfflineActionWithSnapshot,
  isForeignScopeQueueItem,
  removeOfflineQueueItemWithSnapshot,
} from "./storage.ts";

const SCOPE_A = computeClipperConnectionScopeKey("https://a.inkade.test", "tok_a");
const SCOPE_B = computeClipperConnectionScopeKey("https://b.inkade.test", "tok_b");

function makeQueueItem(overrides: Partial<ClipperOfflineQueueItem> & { readonly id: string }): ClipperOfflineQueueItem {
  return {
    kind: "ingest-url",
    payload: { url: `https://example.com/${overrides.id}`, tags: [] },
    label: overrides.id,
    createdAt: "2026-12-01T00:00:00.000Z",
    attempts: 0,
    status: "pending",
    nextRetryAt: null,
    lastError: null,
    ...overrides,
  } as ClipperOfflineQueueItem;
}

describe("Slice 4.3 clipper hardening", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  test("unifies scope visibility, foreign ownership, and quarantine collection across all scope cases", async () => {
    const cases: Array<{
      readonly targetScope: string | undefined;
      readonly activeScope: string | null;
      readonly expectedMatch: boolean;
    }> = [
      { targetScope: undefined, activeScope: null, expectedMatch: true },
      { targetScope: CLIPPER_UNCONFIGURED_SCOPE_KEY, activeScope: null, expectedMatch: true },
      { targetScope: SCOPE_A, activeScope: null, expectedMatch: false },
      { targetScope: undefined, activeScope: SCOPE_A, expectedMatch: false },
      { targetScope: CLIPPER_UNCONFIGURED_SCOPE_KEY, activeScope: SCOPE_A, expectedMatch: false },
      { targetScope: SCOPE_A, activeScope: SCOPE_A, expectedMatch: true },
      { targetScope: SCOPE_B, activeScope: SCOPE_A, expectedMatch: false },
    ];

    for (const row of cases) {
      const item = makeQueueItem({
        id: "oq_case",
        ...(row.targetScope === undefined ? {} : { targetScope: row.targetScope }),
      });
      expect(matchesClipperQueueScope(row.targetScope, row.activeScope)).toBe(row.expectedMatch);
      expect(isForeignScopeQueueItem(item, row.activeScope)).toBe(!row.expectedMatch);
    }

    await saveClipperSettingsForTests({
      serverUrl: "https://a.inkade.test",
      token: "tok_a",
      defaultSpaceId: asSpaceId("spc_inbox"),
    });
    await saveOfflineQueueItems([
      makeQueueItem({ id: "oq_unscoped" }),
      makeQueueItem({ id: "oq_unconfigured", targetScope: CLIPPER_UNCONFIGURED_SCOPE_KEY }),
      makeQueueItem({ id: "oq_scope_a", targetScope: SCOPE_A }),
      makeQueueItem({ id: "oq_scope_b", targetScope: SCOPE_B }),
    ]);

    const snapshot = await readClipperQueueSnapshot();
    expect(snapshot.scopeKey).toBe(SCOPE_A);
    expect(snapshot.items.map((item) => item.id)).toEqual(["oq_scope_a"]);

    const artifacts = await collectScopeArtifacts(SCOPE_A);
    expect(artifacts.queue.map((item) => item.id)).toEqual(["oq_scope_a"]);
  });

  test("schedules chrome.alarms idempotently for retry_wait.nextRetryAt and clears when empty", async () => {
    const created: Array<{ readonly name: string; readonly when?: number }> = [];
    const cleared: string[] = [];
    let scheduledAlarm: { readonly name: string; readonly scheduledTime?: number } | undefined;

    webExt.chromeMock["alarms"] = {
      create: (name: string, info: { readonly when?: number }) => {
        created.push({ name, ...(info.when !== undefined ? { when: info.when } : {}) });
        scheduledAlarm = { name, ...(info.when !== undefined ? { scheduledTime: info.when } : {}) };
      },
      clear: (name: string) => {
        cleared.push(name);
        scheduledAlarm = undefined;
        return Promise.resolve(true);
      },
      get: (name: string) =>
        Promise.resolve(scheduledAlarm?.name === name ? scheduledAlarm : undefined),
    };

    const nowMs = Date.UTC(2026, 11, 23, 12, 0, 0);
    const laterIso = new Date(nowMs + 30_000).toISOString();
    const earlierIso = new Date(nowMs + 10_000).toISOString();
    const pastIso = new Date(nowMs - 5_000).toISOString();

    const makeRetryableItem = (
      overrides: Partial<ClipperOfflineQueueItem> & { readonly id: string; readonly date?: string },
    ): ClipperOfflineQueueItem =>
      ({
        kind: "append-daily",
        payload: {
          contentMarkdown: `Note ${overrides.id}`,
          date: overrides.date ?? `2026-12-${String(10 + overrides.id.length).padStart(2, "0")}`,
        },
        label: overrides.id,
        createdAt: "2026-12-01T00:00:00.000Z",
        attempts: 1,
        status: "retry_wait",
        nextRetryAt: null,
        lastError: null,
        ...overrides,
      }) as ClipperOfflineQueueItem;

    const itemsWithRetries = [
      makeRetryableItem({ id: "oq_dead", status: "dead_letter", nextRetryAt: earlierIso, date: "2026-12-01" }),
      makeRetryableItem({ id: "oq_later", status: "retry_wait", nextRetryAt: laterIso, date: "2026-12-02" }),
      // Stale retry_wait in the SAME partition behind oq_later must not trigger a 1s hot loop.
      makeRetryableItem({ id: "oq_blocked_past", status: "retry_wait", nextRetryAt: pastIso, date: "2026-12-02" }),
      makeRetryableItem({ id: "oq_earlier", status: "retry_wait", nextRetryAt: earlierIso, date: "2026-12-03" }),
      makeRetryableItem({ id: "oq_bad_date", status: "retry_wait", nextRetryAt: "not-a-date", date: "2026-12-04" }),
      // Unconfirmed ingest-url cannot auto-flush and must not schedule a background alarm.
      makeQueueItem({ id: "oq_unconfirmed", status: "retry_wait", nextRetryAt: pastIso }),
    ];
    expect(findEarliestRetryAtMs(itemsWithRetries)).toBe(nowMs + 10_000);

    await syncOfflineQueueRetryAlarm(itemsWithRetries, nowMs);
    expect(created).toEqual([{ name: OFFLINE_QUEUE_RETRY_ALARM_NAME, when: nowMs + 10_000 }]);

    // Re-syncing the same earliest retry time is idempotent and skips a redundant create.
    await syncOfflineQueueRetryAlarm(itemsWithRetries, nowMs);
    expect(created).toHaveLength(1);

    // A past-due actionable retry clamps to now + 1000ms so alarms.create always receives a future timestamp.
    await syncOfflineQueueRetryAlarm(
      [makeRetryableItem({ id: "oq_past", status: "retry_wait", nextRetryAt: pastIso, date: "2026-12-05" })],
      nowMs,
    );
    expect(created.at(-1)).toEqual({
      name: OFFLINE_QUEUE_RETRY_ALARM_NAME,
      when: nowMs + 1_000,
    });

    await syncOfflineQueueRetryAlarm([makeRetryableItem({ id: "oq_pending", status: "pending", date: "2026-12-06" })], nowMs);
    expect(cleared).toContain(OFFLINE_QUEUE_RETRY_ALARM_NAME);
  });

  test("reuses commitClipperQueueItemsLocked snapshot without extra queue storage reads", async () => {
    const createdAlarms: Array<{ readonly name: string; readonly when?: number }> = [];
    webExt.chromeMock["alarms"] = {
      create: (name: string, info: { readonly when?: number }) => {
        createdAlarms.push({ name, ...(info.when !== undefined ? { when: info.when } : {}) });
      },
      clear: () => Promise.resolve(true),
      get: () => Promise.resolve(undefined),
    };

    await saveClipperSettingsForTests({
      serverUrl: "https://a.inkade.test",
      token: "tok_a",
      defaultSpaceId: asSpaceId("spc_inbox"),
    });

    let queueReads = 0;
    const originalGet = webExt.local.get.bind(webExt.local);
    webExt.local.get = async (keys) => {
      if (
        keys === CLIPPER_OFFLINE_QUEUE_KEY ||
        (Array.isArray(keys) && keys.includes(CLIPPER_OFFLINE_QUEUE_KEY))
      ) {
        queueReads += 1;
      }
      return originalGet(keys);
    };

    const enqueued = await enqueueOfflineActionWithSnapshot({
      kind: "clip-page",
      label: "Snapshot Reuse",
      payload: {
        extracted: makeSampleArticle({ url: "https://example.com/reuse" }),
        spaceId: asSpaceId("spc_inbox"),
        tags: [],
        mode: "client-dom",
      },
    });
    expect(enqueued.snapshot.items.map((item) => item.id)).toEqual([enqueued.item.id]);
    // Exactly 1 read before write + 1 read inside commitClipperQueueItemsLocked (zero extra post-commit read).
    expect(queueReads).toBe(2);

    // Prime one-time v3->v4 migration check so queueReads measures only flush's own storage reads.
    await ensureClipperStorageMigrated();
    queueReads = 0;
    const failingClient = createInkadeClient({
      baseUrl: "https://a.inkade.test",
      token: "tok_a",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const flushed = await flushOfflineQueueWithSnapshot(failingClient);
    expect(flushed.result.synced).toBe(0);
    expect(flushed.snapshot.counts.retryWait).toBe(1);
    // 1 migration check (`ensureClipperStorageMigrated`) + 1 load + 1 commit snapshot (0 extra post-commit read).
    expect(queueReads).toBe(3);
    expect(createdAlarms.at(-1)?.name).toBe(OFFLINE_QUEUE_RETRY_ALARM_NAME);

    queueReads = 0;
    const removed = await removeOfflineQueueItemWithSnapshot(enqueued.item.id);
    expect(removed.snapshot.counts.total).toBe(0);
    // Exactly 1 read before write + 1 read inside commitClipperQueueItemsLocked.
    expect(queueReads).toBe(2);

    queueReads = 0;
    const cleared = await clearOfflineQueueWithSnapshot();
    expect(cleared.counts.total).toBe(0);
    // clear writes [] directly and reads once inside commitClipperQueueItemsLocked.
    expect(queueReads).toBe(1);
  });
});
