import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_USER_SCOPE, asUserId } from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
} from "@inkade/db";
import { createCommandPipeline } from "../application/command-pipeline.ts";
import { defineCommand } from "../application/command-contract.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import { SseHub } from "../realtime/sse-hub.ts";
import {
  CalendarService,
  type CalendarEventSink,
  type CalendarSubscriptionRefreshResult,
} from "./calendar-service.ts";

describe("CalendarService ICS fetch deadline", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  test("aborts a stalled ICS body after headers and cancels the upstream stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-cal-ics-deadline-"));
    const bundle = createSqliteDatabase(join(dir, "cal.db"));
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel);
    cleanups.push(() => {
      bundle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    });

    let upstreamCancelled = false;
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("BEGIN:VCALENDAR\nVERSION:2.0\n"));
        // Upstream flushes headers and a chunk, then stalls forever.
      },
      cancel() {
        upstreamCancelled = true;
      },
    });
    const ownerId = asUserId("usr_local_owner");
    let publishCalls = 0;
    const sseHub: CalendarEventSink = {
      publish() {
        publishCalls += 1;
      },
    };

    const calendar = new CalendarService({
      kernel,
      sseHub,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: () =>
        Promise.resolve(
          new Response(stalled, {
            status: 200,
            headers: { "content-type": "text/calendar" },
          }),
        ),
      icsFetchTimeoutMs: 40,
    });

    const started = Date.now();
    const { subscription } = await calendar.createSubscription(
      {
        kind: "user",
        userId: ownerId,
        workspaceId: DEFAULT_WORKSPACE_ID,
        workspaceRole: "owner",
        scope: ADMIN_USER_SCOPE,
        actorType: "human",
        actorId: ownerId,
      },
      { name: "Stalled feed", url: "https://calendar.example.com/stalled.ics" },
    );

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(upstreamCancelled).toBe(true);
    expect(subscription.lastError).toBeTruthy();
    // A failed refresh records `lastError` without poking SSE consumers with a fake sync.
    expect(publishCalls).toBe(0);
  });
});

const ICS_FIXTURE = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Inkade//Calendar Deferral Test//EN",
  "BEGIN:VEVENT",
  "UID:calendar-deferral-event",
  "DTSTAMP:20260210T090000Z",
  "DTSTART:20260211T090000Z",
  "DTEND:20260211T100000Z",
  "SUMMARY:Deferred refresh",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("CalendarService post-commit ICS refresh & SSE deferral", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  async function createHarness(ics: string) {
    const dir = mkdtempSync(join(tmpdir(), "inkade-cal-deferral-"));
    const bundle = createSqliteDatabase(join(dir, "cal.db"));
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel);
    cleanups.push(() => {
      bundle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    });

    let fetchCount = 0;
    let fetchedInsideTransaction: boolean | null = null;
    let publishCalls = 0;
    const sseHub = new SseHub({ spaces: kernel });
    sseHub.onPublish(() => {
      publishCalls += 1;
    });
    const calendar = new CalendarService({
      kernel,
      sseHub,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: () => {
        fetchCount += 1;
        fetchedInsideTransaction = bundle.sqlite.inTransaction;
        return Promise.resolve(
          new Response(ics, { status: 200, headers: { "content-type": "text/calendar" } }),
        );
      },
    });

    const ownerId = asUserId("usr_local_owner");
    const owner = {
      kind: "user" as const,
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner" as const,
      scope: ADMIN_USER_SCOPE,
      actorType: "human" as const,
      actorId: ownerId,
    };
    return {
      kernel,
      calendar,
      sseHub,
      owner,
      fetchCount: () => fetchCount,
      fetchedInsideTransaction: () => fetchedInsideTransaction,
      publishCalls: () => publishCalls,
    };
  }

  test("the route seam validates in prepare and refreshes only after the commit", async () => {
    const h = await createHarness(ICS_FIXTURE);
    const pipeline = createCommandPipeline({ kernel: h.kernel, sseHub: h.sseHub });
    const createSubscription = defineCommand<
      { readonly name: string; readonly url: string },
      undefined,
      CalendarSubscriptionRefreshResult
    >({
      kind: "test.calendar.create",
      prepare: async ({ input }) => {
        await h.calendar.validateSubscriptionUrl(input.url);
        return undefined;
      },
      commit: ({ principal, input, execCtx }) =>
        h.calendar.createSubscription(principal, input, execCtx, {
          skipUrlValidation: true,
          skipInitialRefresh: true,
        }),
    });

    const created = await pipeline.run(
      createSubscription,
      h.owner,
      { name: "Deferred feed", url: "https://calendar.example.com/deferred.ics" },
      createExecutionContext({ transport: "rest" }),
    );

    // The commit persisted the row only: no ICS HTTP happened inside the write transaction.
    expect(h.fetchCount()).toBe(0);
    expect(created.subscription.name).toBe("Deferred feed");

    const refreshed = await h.calendar.refreshSubscription(h.owner, created.subscription.id);
    expect(h.fetchCount()).toBe(1);
    expect(h.fetchedInsideTransaction()).toBe(false);
    expect(refreshed.syncedCount).toBe(1);
    expect(refreshed.subscription.lastError).toBeNull();
  });

  test("a pipeline-owned create without skipInitialRefresh defers the fetch to post-commit", async () => {
    const h = await createHarness(ICS_FIXTURE);
    const queue = createPostCommitQueue();
    const ctx = createExecutionContext({ transport: "rest", postCommit: queue });

    const created = await h.calendar.createSubscription(
      h.owner,
      { name: "Queued feed", url: "https://calendar.example.com/queued.ics" },
      ctx,
    );

    expect(h.fetchCount()).toBe(0);
    expect(created.syncedCount).toBe(0);
    expect(queue.pendingCounts().cleanups).toBe(1);

    await queue.flush({ syncAudit: h.kernel.syncAudit, publish: () => undefined });

    expect(h.fetchCount()).toBe(1);
    expect(h.fetchedInsideTransaction()).toBe(false);
    const reloaded = await h.kernel.work.getCalendarSubscriptionById(
      DEFAULT_WORKSPACE_ID,
      created.subscription.id,
    );
    expect(reloaded?.lastSyncedAt).toBeTruthy();
    expect(reloaded?.lastError).toBeNull();
  });

  test("subscription write SSE is deferred to post-commit and dropped on rollback", async () => {
    const h = await createHarness(ICS_FIXTURE);
    const subscription = await h.kernel.work.createCalendarSubscription(DEFAULT_WORKSPACE_ID, {
      name: "SSE feed",
      url: "https://calendar.example.com/sse.ics",
      enabled: true,
    });

    const queue = createPostCommitQueue();
    const ctx = createExecutionContext({ transport: "rest", postCommit: queue });
    await h.calendar.updateSubscription(h.owner, subscription.id, { name: "Renamed" }, ctx);

    expect(h.publishCalls()).toBe(0);
    expect(queue.pendingCounts().sseEvents).toBe(1);
    await queue.flush({ syncAudit: h.kernel.syncAudit, publish: () => undefined });
    expect(h.publishCalls()).toBe(1);

    const rollbackQueue = createPostCommitQueue();
    const rollbackCtx = createExecutionContext({ transport: "rest", postCommit: rollbackQueue });
    await h.calendar.deleteSubscription(h.owner, subscription.id, rollbackCtx);
    rollbackQueue.discard();
    expect(rollbackQueue.pendingCounts().sseEvents).toBe(0);
    expect(h.publishCalls()).toBe(1);
  });
});
