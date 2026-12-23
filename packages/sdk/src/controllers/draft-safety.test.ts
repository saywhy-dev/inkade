import { describe, expect, test } from "bun:test";
import {
  DraftSafetyController,
  makeDraftStorageKey,
  type DraftClock,
  type DraftFlushErrorEvent,
  type DraftStorageAdapter,
  type DraftTimerHandle,
  type PersistedDraftRecord,
} from "./draft-safety.ts";

interface FakeTimer {
  readonly id: number;
  readonly fireAt: number;
  readonly fn: () => void;
  cancelled: boolean;
}

class FakeDraftClock implements DraftClock {
  private currentMs = 1_700_000_000_000;
  private nextId = 1;
  private readonly timers: FakeTimer[] = [];

  now(): number {
    return this.currentMs;
  }

  setTimeout(fn: () => void, ms: number): DraftTimerHandle {
    const entry: FakeTimer = {
      id: this.nextId++,
      fireAt: this.currentMs + ms,
      fn,
      cancelled: false,
    };
    this.timers.push(entry);
    return entry;
  }

  clearTimeout(handle: DraftTimerHandle): void {
    const entry = handle as FakeTimer;
    entry.cancelled = true;
  }

  advanceBy(ms: number): void {
    this.currentMs += ms;
    const due = this.timers
      .filter((t) => !t.cancelled && t.fireAt <= this.currentMs)
      .sort((a, b) => a.fireAt - b.fireAt);
    for (const timer of due) {
      if (!timer.cancelled) {
        timer.cancelled = true;
        timer.fn();
      }
    }
  }

  activeTimerCount(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }
}

class MemoryDraftStorage<T = { readonly markdown: string }> implements DraftStorageAdapter<T> {
  readonly records = new Map<string, PersistedDraftRecord<T>>();
  readonly savedRevisions: number[] = [];
  failSaveError: Error | null = null;
  syncThrowSaveError: Error | null = null;
  failDeleteError: Error | null = null;
  pendingGate: { resolve: () => void; reject: (err: unknown) => void } | null = null;
  deleteGate: { resolve: () => void; reject: (err: unknown) => void } | null = null;
  deferSave = false;
  deferDelete = false;

  saveDraft(record: PersistedDraftRecord<T>): Promise<void> | void {
    this.savedRevisions.push(record.revision);
    if (this.syncThrowSaveError) {
      throw this.syncThrowSaveError;
    }
    if (this.failSaveError) {
      return Promise.reject(this.failSaveError);
    }
    if (this.deferSave) {
      return new Promise<void>((resolve, reject) => {
        this.pendingGate = {
          resolve: () => {
            this.records.set(record.key, record);
            resolve();
          },
          reject,
        };
      });
    }
    this.records.set(record.key, record);
  }

  loadDraft(
    entityType: string,
    entityId: string,
    ownerKey?: string,
  ): PersistedDraftRecord<T> | null {
    return this.records.get(makeDraftStorageKey(entityType, entityId, ownerKey)) ?? null;
  }

  deleteDraft(entityType: string, entityId: string, ownerKey?: string): Promise<void> | void {
    const key = makeDraftStorageKey(entityType, entityId, ownerKey);
    if (this.failDeleteError) {
      return Promise.reject(this.failDeleteError);
    }
    if (this.deferDelete) {
      return new Promise<void>((resolve, reject) => {
        this.deleteGate = {
          resolve: () => {
            this.records.delete(key);
            resolve();
          },
          reject,
        };
      });
    }
    this.records.delete(key);
  }

  listDrafts(ownerKey?: string): readonly PersistedDraftRecord<T>[] {
    const all = [...this.records.values()];
    return ownerKey === undefined ? all : all.filter((d) => d.ownerKey === ownerKey);
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("DraftSafetyController (Task 1.2)", () => {
  test("debounces rapid edits, coalesces timers, and transitions dirty -> persisted on ack", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const snapshots: number[] = [];
    const controller = new DraftSafetyController({
      storage,
      debounceMs: 400,
      clock,
    });
    const unsub = controller.subscribe((snap) => {
      snapshots.push(snap.dirtyCount);
    });

    const s1 = controller.markDirty({
      entityType: "document",
      entityId: "doc_1",
      ownerKey: "acct_a",
      namespace: "ns_a",
      payload: { markdown: "draft 1" },
    });
    expect(s1.dirty).toBe(true);
    expect(s1.status).toBe("dirty");
    expect(controller.isDirty()).toBe(true);
    expect(controller.isDirty("document", "doc_1", "acct_a")).toBe(true);
    expect(controller.isDirty("document", "doc_missing", "acct_a")).toBe(false);
    expect(clock.activeTimerCount()).toBe(1);

    clock.advanceBy(200);
    controller.markDirty({
      entityType: "document",
      entityId: "doc_1",
      ownerKey: "acct_a",
      namespace: "ns_a",
      payload: { markdown: "draft 2" },
    });
    expect(clock.activeTimerCount()).toBe(1);
    expect(storage.savedRevisions).toEqual([]);

    clock.advanceBy(399);
    expect(storage.savedRevisions).toEqual([]);
    clock.advanceBy(1);
    await flushMicrotasks();

    expect(storage.savedRevisions).toEqual([2]);
    const finalState = controller.getEntityState("document", "doc_1", "acct_a");
    expect(finalState.status).toBe("persisted");
    expect(finalState.dirty).toBe(false);
    expect(finalState.acknowledgedRevision).toBe(2);
    expect(finalState.lastAcknowledgedDraft?.payload.markdown).toBe("draft 2");
    expect(controller.isDirty()).toBe(false);
    expect(snapshots.length).toBeGreaterThan(0);

    unsub();
    controller.dispose();
  });

  test("handlePlatformSuspend triggers synchronous save start and honors pagehide/visibilitychange/AppState", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const controller = new DraftSafetyController({ storage, debounceMs: 500, clock });

    controller.markDirty({
      entityType: "document",
      entityId: "doc_sync",
      ownerKey: "owner_1",
      payload: { markdown: "urgent pagehide save" },
    });

    // Trigger pagehide flush and check synchronous write start on the caller's tick
    const promise = controller.handlePlatformSuspend("pagehide");
    expect(storage.savedRevisions).toEqual([1]);
    const summary = await promise;
    expect(summary).toEqual({
      reason: "pagehide",
      attempted: 1,
      persisted: 1,
      failed: 0,
      errors: [],
    });

    controller.markDirty({
      entityType: "outline_node",
      entityId: "nod_1",
      ownerKey: "owner_1",
      payload: { markdown: "background edit" },
    });
    const bg = await controller.handlePlatformSuspend("app_background");
    expect(bg.reason).toBe("app_background");
    expect(bg.persisted).toBe(1);

    const idle = await controller.handlePlatformSuspend("visibilitychange");
    expect(idle.attempted).toBe(0);
    expect(controller.getSnapshot().lastFlush?.reason).toBe("visibilitychange");
  });

  test("never marks unacknowledged edits persisted on save failure or mid-flight newer edit or interrupted flush", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const errors: DraftFlushErrorEvent[] = [];
    const controller = new DraftSafetyController({
      storage,
      debounceMs: 300,
      clock,
      onFlushError: (ev) => errors.push(ev),
    });

    // Case 1: Storage rejection leaves unacknowledged draft marked failed & dirty
    storage.failSaveError = new Error("quota exceeded");
    controller.markDirty({
      entityType: "document",
      entityId: "doc_fail",
      ownerKey: "owner_1",
      payload: { markdown: "must not be marked saved" },
    });
    const failedSummary = await controller.handlePlatformSuspend("app_inactive");
    expect(failedSummary.failed).toBe(1);
    expect(failedSummary.persisted).toBe(0);
    expect(failedSummary.errors[0]?.error).toContain("quota exceeded");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.reason).toBe("app_inactive");

    const afterFail = controller.getEntityState("document", "doc_fail", "owner_1");
    expect(afterFail.status).toBe("failed");
    expect(afterFail.dirty).toBe(true);
    expect(afterFail.lastAcknowledgedDraft).toBeNull();
    expect(afterFail.acknowledgedRevision).toBe(0);
    expect(afterFail.lastError).toBe("quota exceeded");
    expect(controller.getSnapshot().failedCount).toBe(1);

    // Retrying flush once storage recovers succeeds and clears failure
    storage.failSaveError = null;
    const retrySummary = await controller.flushNow("manual");
    expect(retrySummary.persisted).toBe(1);
    expect(retrySummary.failed).toBe(0);
    expect(controller.getEntityState("document", "doc_fail", "owner_1").status).toBe("persisted");
    expect(controller.getEntityState("document", "doc_fail", "owner_1").lastError).toBeNull();

    // Case 2: In-flight save (unresolved when suspend interrupts) must NOT mark r2 persisted
    storage.deferSave = true;
    controller.markDirty({
      entityType: "document",
      entityId: "doc_race",
      ownerKey: "owner_1",
      payload: { markdown: "rev 1 payload" },
      immediate: true,
    });
    expect(controller.getEntityState("document", "doc_race", "owner_1").status).toBe("persisting");
    expect(controller.getEntityState("document", "doc_race", "owner_1").lastAcknowledgedDraft).toBeNull();
    expect(controller.getSnapshot().persistingCount).toBe(1);

    // Concurrent edit while rev 1 is still in-flight
    controller.markDirty({
      entityType: "document",
      entityId: "doc_race",
      ownerKey: "owner_1",
      payload: { markdown: "rev 2 unacknowledged" },
    });
    storage.pendingGate?.resolve();
    await flushMicrotasks();

    // Rev 1 resolved on disk, but rev 2 has NOT resolved -> stays dirty!
    const midState = controller.getEntityState("document", "doc_race", "owner_1");
    expect(midState.acknowledgedRevision).toBe(1);
    expect(midState.lastAcknowledgedDraft?.payload.markdown).toBe("rev 1 payload");
    expect(midState.dirtyRevision).toBe(2);
    expect(midState.status).toBe("dirty");
    expect(midState.dirty).toBe(true);

    // Interrupted/truncated save for rev 2 rejects: preserves rev 1 ack only, marks failed
    storage.deferSave = false;
    storage.failSaveError = new Error("pagehide truncated");
    const entryRes = await controller.flushEntityNow("document", "doc_race", "pagehide", "owner_1");
    expect(entryRes.persisted).toBe(false);
    expect(controller.getEntityState("document", "doc_race", "owner_1").lastAcknowledgedDraft?.payload.markdown).toBe(
      "rev 1 payload",
    );
    expect(controller.getEntityState("document", "doc_race", "owner_1").status).toBe("failed");
  });

  test("crash recovery isolates drafts by owner, sorts newest first, and supports markClean / resolve", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const writer = new DraftSafetyController({ storage, debounceMs: 50, clock });

    writer.markDirty({
      entityType: "document",
      entityId: "doc_a1",
      ownerKey: "owner_a",
      payload: { markdown: "A1" },
      immediate: true,
    });
    clock.advanceBy(1000);
    writer.markDirty({
      entityType: "document",
      entityId: "doc_a2",
      ownerKey: "owner_a",
      payload: { markdown: "A2" },
      immediate: true,
    });
    writer.markDirty({
      entityType: "document",
      entityId: "doc_b1",
      ownerKey: "owner_b",
      payload: { markdown: "B1" },
      immediate: true,
    });
    await flushMicrotasks();
    writer.dispose();

    // Fresh controller after crash restart recovers strictly per ownerKey
    const restarted = new DraftSafetyController({ storage, debounceMs: 50, clock });
    const aDrafts = await restarted.recoverAllDrafts("owner_a");
    expect(aDrafts.map((d) => d.entityId)).toEqual(["doc_a2", "doc_a1"]);

    expect(await restarted.recoverDraft("document", "doc_b1", "owner_a")).toBeNull();
    const recoveredOne = await restarted.recoverDraft("document", "doc_a1", "owner_a");
    expect(recoveredOne?.payload.markdown).toBe("A1");

    // Wrong-owner leaked storage entry is filtered out by recoverDraft/recoverAllDrafts
    storage.records.set(makeDraftStorageKey("document", "leaked", "owner_a"), {
      key: makeDraftStorageKey("document", "leaked", "owner_a"),
      entityType: "document",
      entityId: "leaked",
      ownerKey: "owner_b",
      revision: 9,
      payload: { markdown: "B secret" },
      savedAt: new Date(clock.now()).toISOString(),
    });
    expect(await restarted.recoverDraft("document", "leaked", "owner_a")).toBeNull();

    await restarted.resolveRecoveredDraft("document", "doc_a1", "owner_a");
    expect(storage.loadDraft("document", "doc_a1", "owner_a")).toBeNull();
    expect(restarted.getEntityState("document", "doc_a1", "owner_a").lastAcknowledgedDraft).toBeNull();

    await restarted.markClean("document", "doc_a2", "owner_a");
    expect(storage.loadDraft("document", "doc_a2", "owner_a")).toBeNull();
    expect(restarted.getEntityState("document", "doc_a2", "owner_a").status).toBe("clean");

    // Flushing unknown entity returns clean no-op
    const noop = await restarted.flushEntityNow("document", "missing", "manual", "owner_a");
    expect(noop.persisted).toBe(true);
    expect(noop.revision).toBe(0);

    restarted.dispose();
    expect(() =>
      restarted.markDirty({ entityType: "document", entityId: "doc_x", payload: { markdown: "x" } }),
    ).toThrow("disposed");
    const afterDisposeFlush = await restarted.flushEntityNow("document", "doc_a2", "manual", "owner_a");
    expect(afterDisposeFlush.persisted).toBe(false);
    expect(afterDisposeFlush.error).toContain("disposed");
  });

  test("markClean suppresses late resolving in-flight saves from overwriting clean state", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    storage.deferSave = true;
    const controller = new DraftSafetyController({ storage, debounceMs: 50, clock });

    controller.markDirty({
      entityType: "document",
      entityId: "doc_clean_race",
      ownerKey: "owner_1",
      payload: { markdown: "old draft" },
      immediate: true,
    });
    await controller.markClean("document", "doc_clean_race", "owner_1");
    storage.pendingGate?.resolve();
    await flushMicrotasks();

    const state = controller.getEntityState("document", "doc_clean_race", "owner_1");
    expect(state.status).toBe("clean");
    expect(state.dirty).toBe(false);
    expect(state.lastAcknowledgedDraft).toBeNull();
    expect(storage.loadDraft("document", "doc_clean_race", "owner_1")).toBeNull();

    const restarted = new DraftSafetyController({ storage, debounceMs: 50, clock });
    expect(await restarted.recoverDraft("document", "doc_clean_race", "owner_1")).toBeNull();
  });

  test("markClean preserves disk draft on deletePersisted: false and never deletes subsequent markDirty drafts", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    storage.deferSave = true;
    const controller = new DraftSafetyController({ storage, debounceMs: 50, clock });

    // Case 1: deletePersisted: false with an in-flight save preserves the persisted draft on disk
    controller.markDirty({
      entityType: "document",
      entityId: "doc_keep_persisted",
      ownerKey: "owner_1",
      payload: { markdown: "keep me on disk" },
      immediate: true,
    });
    await controller.markClean("document", "doc_keep_persisted", "owner_1", { deletePersisted: false });
    storage.pendingGate?.resolve();
    await flushMicrotasks();

    expect(controller.getEntityState("document", "doc_keep_persisted", "owner_1").status).toBe("clean");
    expect(storage.loadDraft("document", "doc_keep_persisted", "owner_1")?.payload.markdown).toBe("keep me on disk");
    const restartedKeep = new DraftSafetyController({ storage, debounceMs: 50, clock });
    expect((await restartedKeep.recoverDraft("document", "doc_keep_persisted", "owner_1"))?.payload.markdown).toBe(
      "keep me on disk",
    );

    // Case 2: markDirty immediately after markClean while old saveDraft is still in-flight
    storage.deferSave = true;
    controller.markDirty({
      entityType: "document",
      entityId: "doc_clean_then_dirty",
      ownerKey: "owner_1",
      payload: { markdown: "stale rev 1" },
      immediate: true,
    });
    const oldSaveGate = storage.pendingGate;
    await controller.markClean("document", "doc_clean_then_dirty", "owner_1");
    storage.pendingGate = null;
    storage.deferSave = false;

    // Immediately dirty rev 2 before rev 1 resolves
    controller.markDirty({
      entityType: "document",
      entityId: "doc_clean_then_dirty",
      ownerKey: "owner_1",
      payload: { markdown: "fresh rev 2" },
      immediate: true,
    });
    oldSaveGate?.resolve();
    await flushMicrotasks();

    const freshState = controller.getEntityState("document", "doc_clean_then_dirty", "owner_1");
    expect(freshState.status).toBe("persisted");
    expect(freshState.dirty).toBe(false);
    expect(storage.loadDraft("document", "doc_clean_then_dirty", "owner_1")?.payload.markdown).toBe("fresh rev 2");
    const restartedFresh = new DraftSafetyController({ storage, debounceMs: 50, clock });
    expect((await restartedFresh.recoverDraft("document", "doc_clean_then_dirty", "owner_1"))?.payload.markdown).toBe(
      "fresh rev 2",
    );

    // Case 3: markDirty while markClean's async deleteDraft is still in-flight serializes save after delete
    storage.deferDelete = true;
    const asyncCleanPromise = controller.markClean("document", "doc_async_del", "owner_1");
    controller.markDirty({
      entityType: "document",
      entityId: "doc_async_del",
      ownerKey: "owner_1",
      payload: { markdown: "post-delete draft" },
      immediate: true,
    });
    storage.deleteGate?.resolve();
    await asyncCleanPromise;
    await flushMicrotasks();

    expect(storage.loadDraft("document", "doc_async_del", "owner_1")?.payload.markdown).toBe("post-delete draft");

    // Case 4: rejected deleteDraft clears tracking so subsequent flush succeeds cleanly
    storage.deferDelete = false;
    storage.failDeleteError = new Error("delete denied");
    let deleteErr: unknown = null;
    try {
      await controller.markClean("document", "doc_async_del", "owner_1");
    } catch (error) {
      deleteErr = error;
    }
    expect(deleteErr instanceof Error ? deleteErr.message : String(deleteErr)).toContain("delete denied");
    storage.failDeleteError = null;
    controller.markDirty({
      entityType: "document",
      entityId: "doc_async_del",
      ownerKey: "owner_1",
      payload: { markdown: "recovered after delete err" },
      immediate: true,
    });
    await flushMicrotasks();
    expect(storage.loadDraft("document", "doc_async_del", "owner_1")?.payload.markdown).toBe(
      "recovered after delete err",
    );
  });

  test("handles optional ownerKey/namespace omission, same-timestamp sort tie-break, concurrent deduplication, and failed+clean races", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const controller = new DraftSafetyController({ storage, debounceMs: 50, clock });

    // Unknown state preserves optional property omission
    const unseen = controller.getEntityState("document", "unseen");
    expect("ownerKey" in unseen).toBe(false);
    expect(controller.getSnapshot().persistingCount).toBe(0);

    // Dirty without ownerKey or namespace; then update namespace on second markDirty
    const d1 = controller.markDirty({ entityType: "document", entityId: "doc_bare", payload: { markdown: "v1" } });
    expect("ownerKey" in d1).toBe(false);
    expect("namespace" in d1).toBe(false);
    expect(controller.isDirty("document")).toBe(true); // missing entityId scans global dirty

    const d2 = controller.markDirty({
      entityType: "document",
      entityId: "doc_bare",
      namespace: "ns_updated",
      payload: { markdown: "v2" },
    });
    expect(d2.namespace).toBe("ns_updated");

    // In-flight deduplication on SAME revision + no-op flush after clean persist
    storage.deferSave = true;
    const revLenBeforeDedup = storage.savedRevisions.length;
    const pA = controller.flushEntityNow("document", "doc_bare", "manual");
    const pB = controller.flushEntityNow("document", "doc_bare", "manual");
    expect(storage.savedRevisions).toHaveLength(revLenBeforeDedup + 1);
    storage.pendingGate?.resolve();
    const [resA, resB] = await Promise.all([pA, pB]);
    expect(resA).toEqual(resB);
    expect(resA.persisted).toBe(true);
    expect(storage.records.get(makeDraftStorageKey("document", "doc_bare"))?.namespace).toBe("ns_updated");

    // Flushing already-persisted entry is a clean no-op
    storage.deferSave = false;
    const countBefore = storage.savedRevisions.length;
    const noopRes = await controller.flushEntityNow("document", "doc_bare", "manual");
    expect(noopRes.persisted).toBe(true);
    expect(storage.savedRevisions).toHaveLength(countBefore);

    // markClean with deletePersisted: false preserves stored record
    await controller.markClean("document", "doc_bare", undefined, { deletePersisted: false });
    expect(storage.loadDraft("document", "doc_bare")).not.toBeNull();
    expect(controller.getEntityState("document", "doc_bare").lastAcknowledgedDraft).not.toBeNull();

    // Failing in-flight save interrupted by markClean stays clean (not failed)
    storage.deferSave = true;
    controller.markDirty({
      entityType: "document",
      entityId: "doc_fail_clean",
      ownerKey: "owner_1",
      payload: { markdown: "fail race" },
      immediate: true,
    });
    await controller.markClean("document", "doc_fail_clean", "owner_1");
    storage.pendingGate?.reject(new Error("aborted"));
    await flushMicrotasks();
    expect(controller.getEntityState("document", "doc_fail_clean", "owner_1").status).toBe("clean");

    // resolveRecoveredDraft while dirty keeps dirty status; recoverDraft/recoverAllDrafts preserve active dirty edits
    storage.deferSave = false;
    storage.records.set(makeDraftStorageKey("document", "doc_t1", "o1"), {
      key: makeDraftStorageKey("document", "doc_t1", "o1"),
      entityType: "document",
      entityId: "doc_t1",
      ownerKey: "o1",
      revision: 1,
      payload: { markdown: "old rev" },
      savedAt: "2026-01-01T00:00:00.000Z",
    });
    storage.records.set(makeDraftStorageKey("document", "doc_t2", "o2"), {
      key: makeDraftStorageKey("document", "doc_t2", "o2"),
      entityType: "document",
      entityId: "doc_t2",
      ownerKey: "o2",
      revision: 3,
      payload: { markdown: "newer rev" },
      savedAt: "2026-01-01T00:00:00.000Z",
    });
    const unownedAll = await controller.recoverAllDrafts();
    expect(unownedAll.map((r) => r.revision)).toEqual([3, 1, 2]);

    controller.markDirty({
      entityType: "document",
      entityId: "doc_t1",
      ownerKey: "o1",
      payload: { markdown: "active local edit" },
    });
    await controller.recoverDraft("document", "doc_t1", "o1");
    await controller.resolveRecoveredDraft("document", "doc_t1", "o1");
    expect(controller.getEntityState("document", "doc_t1", "o1").dirty).toBe(true);
    expect(controller.getEntityState("document", "doc_t1", "o1").status).toBe("dirty");

    // flushNow resets controller lastError once subsequent flush succeeds
    storage.failSaveError = new Error("disk error");
    await controller.flushNow("manual");
    expect(controller.getSnapshot().lastError).toContain("disk error");
    storage.failSaveError = null;
    await controller.flushNow("manual");
    expect(controller.getSnapshot().lastError).toBeNull();
  });

  test("synchronous saveDraft throw never leaves settled inFlightPromise across consecutive flushNow() calls", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const flushErrors: DraftFlushErrorEvent[] = [];
    const controller = new DraftSafetyController({
      storage,
      debounceMs: 100,
      clock,
      onFlushError: (ev) => flushErrors.push(ev),
    });

    storage.syncThrowSaveError = new Error("sync quota exceeded");
    controller.markDirty({
      entityType: "document",
      entityId: "doc_sync_throw",
      ownerKey: "owner_1",
      payload: { markdown: "unsaved sync draft" },
    });

    const first = await controller.flushNow("manual");
    expect(first).toEqual({
      reason: "manual",
      attempted: 1,
      persisted: 0,
      failed: 1,
      errors: [{ key: makeDraftStorageKey("document", "doc_sync_throw", "owner_1"), error: "sync quota exceeded" }],
    });
    expect(storage.savedRevisions).toEqual([1]);

    // Second consecutive flushNow() must not hang in a settled inFlightPromise microtask loop.
    const second = await controller.flushNow("manual");
    expect(second.failed).toBe(1);
    expect(second.persisted).toBe(0);
    expect(storage.savedRevisions).toEqual([1, 1]);
    expect(flushErrors).toHaveLength(2);
    expect(controller.getEntityState("document", "doc_sync_throw", "owner_1")).toMatchObject({
      status: "failed",
      dirty: true,
      acknowledgedRevision: 0,
      lastAcknowledgedDraft: null,
      lastError: "sync quota exceeded",
    });

    // Once storage recovers, a subsequent flushNow() persists cleanly.
    storage.syncThrowSaveError = null;
    const recovered = await controller.flushNow("pagehide");
    expect(recovered.persisted).toBe(1);
    expect(recovered.failed).toBe(0);
    expect(storage.savedRevisions).toEqual([1, 1, 1]);
    expect(controller.getEntityState("document", "doc_sync_throw", "owner_1")).toMatchObject({
      status: "persisted",
      dirty: false,
      acknowledgedRevision: 1,
      lastError: null,
    });
    expect(controller.getSnapshot().lastError).toBeNull();
    controller.dispose();
  });

  test("markClean with expectedRevision preserves a newer concurrent draft while clearing a matching revision", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const controller = new DraftSafetyController({ storage, debounceMs: 50, clock });

    const r1 = controller.markDirty({
      entityType: "document",
      entityId: "doc_rev_guard",
      ownerKey: "owner_a",
      payload: { markdown: "overwrite target rev 1" },
      immediate: true,
    });
    await flushMicrotasks();
    expect(storage.loadDraft("document", "doc_rev_guard", "owner_a")?.payload.markdown).toBe(
      "overwrite target rev 1",
    );

    // Concurrent edit advances dirtyRevision beyond r1 before r1's ACK calls markClean.
    controller.markDirty({
      entityType: "document",
      entityId: "doc_rev_guard",
      ownerKey: "owner_a",
      payload: { markdown: "concurrent new draft rev 2" },
      immediate: true,
    });
    await flushMicrotasks();

    await controller.markClean("document", "doc_rev_guard", "owner_a", {
      expectedRevision: r1.dirtyRevision,
    });
    const afterStaleClean = controller.getEntityState("document", "doc_rev_guard", "owner_a");
    expect(afterStaleClean.dirtyRevision).toBe(2);
    expect(afterStaleClean.status).toBe("persisted");
    expect(storage.loadDraft("document", "doc_rev_guard", "owner_a")?.payload.markdown).toBe(
      "concurrent new draft rev 2",
    );

    // Matching revision clears cleanly.
    await controller.markClean("document", "doc_rev_guard", "owner_a", {
      expectedRevision: afterStaleClean.dirtyRevision,
    });
    expect(controller.getEntityState("document", "doc_rev_guard", "owner_a").status).toBe("clean");
    expect(storage.loadDraft("document", "doc_rev_guard", "owner_a")).toBeNull();
    controller.dispose();
  });

  test("markClean with recoveryConfirmed: false preserves both in-memory and persisted draft until recovery is confirmed", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const controller = new DraftSafetyController({ storage, debounceMs: 50, clock });

    controller.markDirty({
      entityType: "document",
      entityId: "doc_partial_att",
      ownerKey: "owner_a",
      payload: { markdown: "body saved, attachment still failing" },
      immediate: true,
    });
    await flushMicrotasks();

    await controller.markClean("document", "doc_partial_att", "owner_a", {
      recoveryConfirmed: false,
    });
    expect(storage.loadDraft("document", "doc_partial_att", "owner_a")?.payload.markdown).toBe(
      "body saved, attachment still failing",
    );
    expect(controller.getEntityState("document", "doc_partial_att", "owner_a").status).toBe(
      "persisted",
    );

    await controller.markClean("document", "doc_partial_att", "owner_a", {
      recoveryConfirmed: true,
    });
    expect(storage.loadDraft("document", "doc_partial_att", "owner_a")).toBeNull();
    expect(controller.getEntityState("document", "doc_partial_att", "owner_a").status).toBe("clean");
    controller.dispose();
  });

  test("treats markClean-superseded in-flight saves as non-failures without overwriting lastError", async () => {
    const clock = new FakeDraftClock();
    const storage = new MemoryDraftStorage();
    const controller = new DraftSafetyController({ storage, debounceMs: 50, clock });

    // Seed a real lastError first so we verify a subsequent superseded flush neither replaces nor wipes it.
    storage.failSaveError = new Error("real disk failure");
    controller.markDirty({
      entityType: "document",
      entityId: "doc_err",
      ownerKey: "owner_a",
      payload: { markdown: "will fail" },
    });
    const failedSummary = await controller.flushNow("manual");
    expect(failedSummary.failed).toBe(1);
    expect(controller.getSnapshot().lastError).toContain("real disk failure");

    // Clear failing doc, then trigger a save that is superseded by markClean mid-flight.
    await controller.markClean("document", "doc_err", "owner_a");
    storage.failSaveError = null;
    storage.deferSave = true;
    controller.markDirty({
      entityType: "document",
      entityId: "doc_sup",
      ownerKey: "owner_a",
      payload: { markdown: "superseded payload" },
    });
    const flushPromise = controller.flushNow("manual");
    const entityFlushPromise = controller.flushEntityNow("document", "doc_sup", "manual", "owner_a");
    await controller.markClean("document", "doc_sup", "owner_a");
    storage.pendingGate?.resolve();

    const [entryResult, summary] = await Promise.all([entityFlushPromise, flushPromise]);
    expect(entryResult).toEqual({
      key: makeDraftStorageKey("document", "doc_sup", "owner_a"),
      persisted: false,
      revision: 1,
      superseded: true,
    });
    expect(summary).toEqual({
      reason: "manual",
      attempted: 1,
      persisted: 0,
      failed: 0,
      errors: [],
    });
    expect(controller.getSnapshot().lastError).toContain("real disk failure");
    controller.dispose();
  });
});
