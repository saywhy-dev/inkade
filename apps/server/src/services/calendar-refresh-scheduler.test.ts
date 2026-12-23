import { describe, expect, test } from "bun:test";
import { asCalendarSubId, asUserId, asWorkspaceId } from "@inkade/core";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createTestApp, registerAutoCleanup } from "../test/harness.ts";
import { CalendarRefreshScheduler } from "./calendar-refresh-scheduler.ts";

registerAutoCleanup();

describe("CalendarRefreshScheduler multi-workspace & cancellation", () => {
  test("dynamically resolves newly created workspaces, deduplicates IDs, and isolates provider errors", async () => {
    const wsSecond = asWorkspaceId("ws_cal_dynamic_2");
    let workspaceIds = [DEFAULT_WORKSPACE_ID];
    const listedWorkspaces: string[] = [];
    const refreshed: string[] = [];
    let shouldFailProvider = false;

    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: () => {
        if (shouldFailProvider) throw new Error("workspace query failed");
        return [...workspaceIds, workspaceIds[0]!];
      },
      intervalMs: 60_000,
      listEnabledSubscriptions: (workspaceId) => {
        listedWorkspaces.push(workspaceId);
        return Promise.resolve([
          { id: asCalendarSubId(`csub_${workspaceId}`), enabled: true },
        ]);
      },
      refreshSubscription: (workspaceId, subscriptionId) => {
        refreshed.push(`${workspaceId}:${subscriptionId}`);
        return Promise.resolve({ subscription: { lastError: null }, syncedCount: 1 });
      },
    });

    const first = await scheduler.runTick();
    expect(first.workspaces).toBe(1);
    expect(listedWorkspaces).toEqual([DEFAULT_WORKSPACE_ID]);

    workspaceIds = [DEFAULT_WORKSPACE_ID, wsSecond];
    const second = await scheduler.runTick();
    expect(second.workspaces).toBe(2);
    expect(second.refreshed).toBe(2);
    expect(refreshed).toContain(`${wsSecond}:csub_${wsSecond}`);

    shouldFailProvider = true;
    const failed = await scheduler.runTick();
    expect(failed.workspaces).toBe(0);
    expect(failed.failed).toBe(1);
    scheduler.stop();
  });

  test("single-flight guard skips overlapping ticks even while async workspace provider is pending", async () => {
    let releaseProvider: (() => void) | undefined;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let providerCalls = 0;

    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: async () => {
        providerCalls += 1;
        await providerGate;
        return [DEFAULT_WORKSPACE_ID];
      },
      intervalMs: 60_000,
      listEnabledSubscriptions: () => Promise.resolve([]),
      refreshSubscription: () => Promise.resolve(null),
    });

    const first = scheduler.runTick();
    const overlapping = await scheduler.runTick();
    expect(overlapping.reentrantSkipped).toBe(true);
    expect(providerCalls).toBe(1);

    releaseProvider?.();
    const finished = await first;
    expect(finished.reentrantSkipped).toBe(false);
    expect(finished.workspaces).toBe(1);
    scheduler.stop();
  });

  test("stop() and AbortSignal immediately cancel an active tick before visiting remaining workspaces", async () => {
    const wsSecond = asWorkspaceId("ws_cal_cancel_2");
    const visited: string[] = [];
    const controller = new AbortController();
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markEntered: (() => void) | undefined;
    const firstEntered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });

    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID, wsSecond],
      intervalMs: 60_000,
      signal: controller.signal,
      listEnabledSubscriptions: async (workspaceId) => {
        visited.push(workspaceId);
        if (workspaceId === DEFAULT_WORKSPACE_ID) {
          markEntered?.();
          await firstGate;
        }
        return [{ id: asCalendarSubId(`csub_${workspaceId}`), enabled: true }];
      },
      refreshSubscription: () => Promise.resolve({ subscription: { lastError: null }, syncedCount: 1 }),
    });

    scheduler.start();
    const tick = scheduler.runTick();
    await firstEntered;
    controller.abort();
    expect(scheduler.isStarted()).toBe(false);
    releaseFirst?.();
    await tick;
    expect(visited).toEqual([DEFAULT_WORKSPACE_ID]);

    const afterAbort = await scheduler.runTick();
    expect(afterAbort.workspaces).toBe(0);
    scheduler.start();
    expect(scheduler.isStarted()).toBe(false);
  });

  test("app wiring discovers runtime-created non-default workspaces", async () => {
    const harness = await createTestApp({
      prefix: "inkade-cal-multiws-app-",
      inMemory: true,
    });
    const extraWorkspace = await harness.instance.kernel.workspaceAuth.createWorkspace({
      slug: "extra-cal-ws",
      name: "Extra Calendar WS",
      ownerUserId: asUserId("usr_extra_cal_owner"),
    });
    const summary = await harness.instance.calendarRefreshScheduler.runTick();
    expect(summary.workspaces).toBeGreaterThanOrEqual(2);
    expect(await harness.instance.kernel.workspaceAuth.listWorkspaceIds()).toContain(
      extraWorkspace.id,
    );
  });
});
