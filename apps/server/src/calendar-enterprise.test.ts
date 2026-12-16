import { describe, expect, test } from "bun:test";
import { asCalendarSubId, type CalendarSubscription } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  CalendarRefreshScheduler,
  DEFAULT_CALENDAR_REFRESH_INTERVAL_MS,
  resolveCalendarRefreshCronExpression,
  type CalendarRefreshSchedulerOutcome,
} from "./services/calendar-refresh-scheduler.ts";
import { serializeTasksToIcsFeed } from "./services/calendar-ics-export.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "./test/harness.ts";

registerAutoCleanup();

const EXTERNAL_FEED_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Inkade Test External//EN",
  "BEGIN:VEVENT",
  "UID:external-strategy@example.com",
  "DTSTAMP:20260501T000000Z",
  "DTSTART:20260504T130000Z",
  "DURATION:PT1H",
  "SUMMARY:External Strategy Review",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const HIDDEN_CANARY = "HIDDEN-CANARY-PRIVATE-BOARD";

async function createExternalSubscription(
  instance: Awaited<ReturnType<typeof createTestApp>>["instance"],
): Promise<CalendarSubscription> {
  const created = await instance.services.calendar.createSubscription(makeOwnerPrincipal(), {
    name: "Team External Feed",
    url: "https://calendar.example.com/team.ics",
    color: "#0ea5e9",
    enabled: true,
  });
  return created.subscription;
}

describe("CalendarService enterprise agenda scope & outbound ICS feed", () => {
  test("scoped spaceIds principal keeps authorized tasks plus enabled external calendars", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-scoped-overview-",
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(EXTERNAL_FEED_ICS, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });
    const owner = makeOwnerPrincipal();
    const hiddenSpace = await instance.services.space.createSpace(owner, {
      name: "Private Board",
      slug: "private-board",
    });

    const visibleTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Visible planning block",
      scheduledDate: "2026-05-04",
      scheduledStartMin: 540,
      durationMin: 60,
    });
    const hiddenTask = await instance.services.task.createTask(owner, {
      spaceId: hiddenSpace.id,
      title: HIDDEN_CANARY,
      scheduledDate: "2026-05-04",
      scheduledStartMin: 600,
    });

    await createExternalSubscription(instance);

    const scoped = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
    });
    const overview = await instance.services.calendar.getScheduleOverview(scoped, {
      start: "2026-05-01",
      end: "2026-05-10",
    });

    expect(overview.tasks.map((item) => item.taskId)).toEqual([visibleTask.id]);
    expect(overview.tasks.some((item) => item.taskId === hiddenTask.id)).toBe(false);
    expect(overview.events.map((event) => event.title)).toContain("External Strategy Review");
    expect(overview.events.every((event) => event.readOnly)).toBe(true);

    // Zero-scope and entity-type-denied principals still fail closed on external calendars.
    const zeroScope = makeScopedPrincipal({ permission: "read", spaceIds: [] });
    const zeroOverview = await instance.services.calendar.getScheduleOverview(zeroScope, {
      start: "2026-05-01",
      end: "2026-05-10",
    });
    expect(zeroOverview.tasks).toEqual([]);
    expect(zeroOverview.events).toEqual([]);

    const documentOnly = makeScopedPrincipal({
      permission: "read",
      spaceIds: "*",
      allowedEntityTypes: ["document"],
    });
    const documentOnlyOverview = await instance.services.calendar.getScheduleOverview(
      documentOnly,
      { start: "2026-05-01", end: "2026-05-10" },
    );
    expect(documentOnlyOverview.events).toEqual([]);
  });

  test("GET /api/v1/calendar/feed.ics returns scoped RFC5545 payload with RRULE and zero leaks", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-ics-feed-",
    });
    const owner = makeOwnerPrincipal();
    const hiddenSpace = await instance.services.space.createSpace(owner, {
      name: "Hidden Space",
      slug: "hidden-space",
    });

    const recurringTimed = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Weekly planning canary",
      scheduledDate: "2026-05-04",
      scheduledStartMin: 540,
      durationMin: 45,
      recurrenceRule: "weekly",
    });
    const allDayDue = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Release window, all day; with punctuation",
      dueDate: "2026-05-06",
    });
    const completed = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Finished retro",
      scheduledDate: "2026-05-07",
      scheduledStartMin: 600,
      durationMin: 30,
    });
    await instance.services.task.completeTask(owner, completed.id);
    const hiddenTask = await instance.services.task.createTask(owner, {
      spaceId: hiddenSpace.id,
      title: HIDDEN_CANARY,
      scheduledDate: "2026-05-08",
      scheduledStartMin: 660,
    });

    const tokenRes = await instance.app.request("/api/v1/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "agenda-feed-reader",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      }),
    });
    expect(tokenRes.status).toBe(201);
    const { rawToken } = (await tokenRes.json()) as { rawToken: string };

    const feedRes = await instance.app.request(
      "/api/v1/calendar/feed.ics?start=2026-05-01&end=2026-05-10&includeCompleted=true&timezone=UTC",
      { headers: { Authorization: `Bearer ${rawToken}` } },
    );
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("content-type")).toContain("text/calendar");
    expect(feedRes.headers.get("content-disposition")).toBe(
      'inline; filename="inkade-schedule.ics"',
    );
    const ics = await feedRes.text();

    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.trimEnd().endsWith("END:VCALENDAR")).toBe(true);
    expect(ics).toContain("VERSION:2.0");
    expect(ics).toContain("PRODID:-//Inkade//Agenda//EN");
    expect(ics).toContain("X-WR-CALNAME:Inkade Schedule");
    expect(ics).toContain(`UID:task-${recurringTimed.id}@inkade`);
    expect(ics).toContain(`UID:task-${allDayDue.id}@inkade`);
    expect(ics).toContain("DTSTART:20260504T090000Z");
    expect(ics).toContain("DTEND:20260504T094500Z");
    expect(ics).toContain("RRULE:FREQ=WEEKLY");
    expect(ics).toContain(`DTSTART;VALUE=DATE:20260506`);
    expect(ics).toContain(`DTEND;VALUE=DATE:20260507`);
    expect(ics).toContain("STATUS:COMPLETED");
    expect(ics).toContain("SUMMARY:Release window\\, all day\\; with punctuation");

    // Out-of-scope space title/id never leaks through the fail-closed scope pushdown.
    expect(ics).not.toContain(HIDDEN_CANARY);
    expect(ics).not.toContain(hiddenTask.id);
    expect(ics).not.toContain(`UID:task-${hiddenTask.id}@inkade`);

    // Malformed windows fail closed instead of widening the scope.
    const inverted = await instance.app.request(
      "/api/v1/calendar/feed.ics?start=2026-05-10&end=2026-05-01",
      { headers: { Authorization: `Bearer ${rawToken}` } },
    );
    expect(inverted.status).toBe(200);
    expect(await inverted.text()).not.toContain("BEGIN:VEVENT");

    // Malformed date bounds are rejected instead of silently widening the window.
    const malformed = await instance.app.request(
      "/api/v1/calendar/feed.ics?start=not-a-date&end=2026-05-10",
      { headers: { Authorization: `Bearer ${rawToken}` } },
    );
    expect(malformed.status).toBe(400);
  });

  test("multi-day spans intersect range queries and export an exclusive all-day DTEND", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-multiday-",
    });
    const owner = makeOwnerPrincipal();
    const span = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Design sprint",
      scheduledDate: "2026-05-04",
      scheduledEndDate: "2026-05-08",
    });
    const single = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Review",
      scheduledDate: "2026-05-06",
    });

    // The window only overlaps the tail of the span, so the task must still be returned.
    const tailWindow = await instance.services.calendar.listScheduledTasks(owner, {
      start: "2026-05-06",
      end: "2026-05-07",
    });
    expect(tailWindow.map((item) => item.taskId).sort()).toEqual(
      [single.id, span.id].sort(),
    );
    expect(tailWindow.find((item) => item.taskId === span.id)?.scheduledEndDate).toBe(
      "2026-05-08",
    );

    // A window strictly inside the span (neither boundary is its start) also hits.
    const middleWindow = await instance.services.calendar.listScheduledTasks(owner, {
      start: "2026-05-05",
      end: "2026-05-05",
    });
    expect(middleWindow.map((item) => item.taskId)).toEqual([span.id]);

    const afterSpan = await instance.services.calendar.listScheduledTasks(owner, {
      start: "2026-05-09",
      end: "2026-05-12",
    });
    expect(afterSpan).toEqual([]);

    const feedRes = await instance.app.request(
      "/api/v1/calendar/feed.ics?start=2026-05-06&end=2026-05-07&timezone=UTC",
    );
    expect(feedRes.status).toBe(200);
    const ics = await feedRes.text();
    expect(ics).toContain("SUMMARY:Design sprint");
    expect(ics).toContain("DTSTART;VALUE=DATE:20260504");
    // RFC 5545 DTEND is exclusive: the span ends on the 8th, so DTEND is the 9th.
    expect(ics).toContain("DTEND;VALUE=DATE:20260509");
    expect(ics).not.toContain("DTEND;VALUE=DATE:20260505");
  });

  test("rejects inverted scheduled spans with 400 on create, update, and reschedule", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-span-validation-",
    });
    const createRes = await instance.app.request("/api/v1/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Inverted span",
        scheduledDate: "2026-05-08",
        scheduledEndDate: "2026-05-04",
      }),
    });
    expect(createRes.status).toBe(400);

    const owner = makeOwnerPrincipal();
    const task = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Valid span",
      scheduledDate: "2026-05-04",
      scheduledEndDate: "2026-05-08",
    });
    const patchRes = await instance.app.request(`/api/v1/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduledEndDate: "2026-05-01" }),
    });
    expect(patchRes.status).toBe(400);

    const rescheduleRes = await instance.app.request("/api/v1/tasks/reschedule", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        taskId: task.id,
        scheduledDate: "2026-05-08",
        scheduledEndDate: "2026-05-04",
      }),
    });
    expect(rescheduleRes.status).toBe(400);

    // The rejected writes never mutated the stored span.
    const reloaded = await instance.services.task.getTask(owner, task.id);
    expect(reloaded.scheduledDate).toBe("2026-05-04");
    expect(reloaded.scheduledEndDate).toBe("2026-05-08");
  });

  test("GET /api/v1/calendar/schedule-overview returns scoped tasks for the Agenda view", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-overview-route-",
    });
    const owner = makeOwnerPrincipal();
    const task = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Route projection task",
      scheduledDate: "2026-06-02",
      scheduledStartMin: 780,
    });

    const res = await instance.app.request(
      "/api/v1/calendar/schedule-overview?start=2026-06-01&end=2026-06-07",
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      tasks: Array<{ taskId: string; title: string }>;
      events: unknown[];
    };
    expect(payload.tasks.map((item) => item.taskId)).toContain(task.id);
    expect(payload.events).toEqual([]);
  });
});

describe("calendar-ics-export", () => {
  test("folds long lines and escapes RFC5545 text without splitting UTF-8", () => {
    const longTitle = `季度规划 ${"非常长的标题".repeat(20)}`;
    const ics = serializeTasksToIcsFeed(
      [
        {
          taskId: "tsk_export_1",
          title: longTitle,
          scheduledDate: "2026-05-04",
          scheduledStartMin: 540,
          durationMin: 60,
        },
      ],
      { now: "2026-05-01T00:00:00.000Z", timezone: "UTC" },
    );
    const lines = ics.split("\r\n").filter((line) => line.length > 0);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain(`SUMMARY:${longTitle}`);
    expect(ics).toContain("DTSTAMP:20260501T000000Z");
  });

  test("converts local wall-clock starts to UTC using the requested timezone", () => {
    const ics = serializeTasksToIcsFeed(
      [
        {
          taskId: "tsk_export_tz",
          title: "Morning block",
          scheduledDate: "2026-05-04",
          scheduledStartMin: 540,
          durationMin: 90,
        },
      ],
      { now: "2026-05-01T00:00:00.000Z", timezone: "America/New_York" },
    );
    expect(ics).toContain("X-WR-TIMEZONE:America/New_York");
    expect(ics).toContain("DTSTART:20260504T130000Z");
    expect(ics).toContain("DTEND:20260504T143000Z");
  });

  test("emits an exclusive DTEND for multi-day all-day spans", () => {
    const ics = serializeTasksToIcsFeed(
      [
        {
          taskId: "tsk_span",
          title: "Sprint",
          scheduledDate: "2026-05-04",
          scheduledEndDate: "2026-05-08",
        },
        {
          taskId: "tsk_span_single",
          title: "One day",
          scheduledDate: "2026-05-10",
          scheduledEndDate: "2026-05-10",
        },
        {
          taskId: "tsk_span_timed",
          title: "Timed",
          scheduledDate: "2026-05-12",
          scheduledEndDate: "2026-05-14",
          scheduledStartMin: 540,
          durationMin: 60,
        },
        {
          taskId: "tsk_span_inverted",
          title: "Legacy inverted",
          scheduledDate: "2026-05-16",
          scheduledEndDate: "2026-05-14",
        },
      ],
      { now: "2026-05-01T00:00:00.000Z", timezone: "UTC" },
    );
    expect(ics).toContain("DTSTART;VALUE=DATE:20260504");
    expect(ics).toContain("DTEND;VALUE=DATE:20260509");
    expect(ics).toContain("DTSTART;VALUE=DATE:20260510");
    expect(ics).toContain("DTEND;VALUE=DATE:20260511");
    // Timed events keep their minute-precision window; the all-day end date never leaks in.
    expect(ics).toContain("DTSTART:20260512T090000Z");
    expect(ics).toContain("DTEND:20260512T100000Z");
    // A legacy inverted span degrades to a single all-day block instead of a negative DTEND.
    expect(ics).toContain("DTSTART;VALUE=DATE:20260516");
    expect(ics).toContain("DTEND;VALUE=DATE:20260517");
  });

  test("omits unscheduled tasks and defaults timed durations to 30 minutes", () => {
    const ics = serializeTasksToIcsFeed(
      [
        { taskId: "tsk_unscheduled", title: "Backlog item" },
        {
          taskId: "tsk_no_duration",
          title: "Quick sync",
          scheduledDate: "2026-05-04",
          scheduledStartMin: 600,
        },
      ],
      { now: "2026-05-01T00:00:00.000Z" },
    );
    expect(ics).not.toContain("Backlog item");
    expect(ics).toContain("DTSTART:20260504T100000Z");
    expect(ics).toContain("DTEND:20260504T103000Z");
  });
});

describe("CalendarRefreshScheduler", () => {
  test("resolves a croner expression for the default 15 minute cadence", () => {
    expect(DEFAULT_CALENDAR_REFRESH_INTERVAL_MS).toBe(15 * 60 * 1000);
    expect(resolveCalendarRefreshCronExpression(DEFAULT_CALENDAR_REFRESH_INTERVAL_MS)).toBe(
      "*/15 * * * *",
    );
    expect(resolveCalendarRefreshCronExpression(30_000)).toBe("*/30 * * * * *");
    expect(resolveCalendarRefreshCronExpression(90_000)).toBe("*/2 * * * *");
    expect(() => resolveCalendarRefreshCronExpression(100)).toThrow();
  });

  test("one tick refreshes enabled subscriptions and skips disabled rows", async () => {
    const refreshed: string[] = [];
    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID],
      intervalMs: 60_000,
      listEnabledSubscriptions: () =>
        Promise.resolve([
          { id: asCalendarSubId("csub_enabled_a"), name: "A", enabled: true },
          { id: asCalendarSubId("csub_disabled_b"), name: "B", enabled: false },
        ]),
      refreshSubscription: (_workspaceId, subscriptionId) => {
        refreshed.push(subscriptionId);
        return Promise.resolve({ subscription: { lastError: null }, syncedCount: 1 });
      },
    });

    const summary = await scheduler.runTick();
    expect(refreshed).toEqual(["csub_enabled_a"]);
    expect(summary.disabledSkipped).toBe(1);
    expect(summary.attempted).toBe(1);
    scheduler.stop();
  });

  test("the croner timer fires ticks and stop() halts them", async () => {
    let ticks = 0;
    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID],
      intervalMs: 1_000,
      listEnabledSubscriptions: () =>
        Promise.resolve([{ id: asCalendarSubId("csub_timer"), enabled: true }]),
      refreshSubscription: () => {
        ticks += 1;
        return Promise.resolve({ subscription: { lastError: null }, syncedCount: 0 });
      },
    });

    scheduler.start();
    await Bun.sleep(1_400);
    scheduler.stop();
    expect(ticks).toBeGreaterThanOrEqual(1);

    const settled = ticks;
    await Bun.sleep(1_200);
    expect(ticks).toBe(settled);
  });

  test("one tick refreshes every listed subscription and reports a clean summary", async () => {
    const refreshed: string[] = [];
    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID],
      intervalMs: 60_000,
      listEnabledSubscriptions: () =>
        Promise.resolve([
          { id: asCalendarSubId("csub_tick_a"), name: "A" },
          { id: asCalendarSubId("csub_tick_b"), name: "B" },
        ]),
      refreshSubscription: (_workspaceId, subscriptionId) => {
        refreshed.push(subscriptionId);
        return Promise.resolve({ subscription: { lastError: null }, syncedCount: 3 });
      },
    });

    const summary = await scheduler.runTick();
    expect(refreshed).toEqual(["csub_tick_a", "csub_tick_b"]);
    expect(summary).toEqual({
      reentrantSkipped: false,
      workspaces: 1,
      attempted: 2,
      refreshed: 2,
      failed: 0,
      backoffSkipped: 0,
      disabledSkipped: 0,
      missing: 0,
    });
    scheduler.stop();
  });

  test("isolates a failing subscription, backs it off, then retries after the window", async () => {
    let clock = 1_000_000;
    const attempts = new Map<string, number>();
    const outcomes: Record<string, "ok" | "fail"> = { csub_bad: "fail", csub_good: "ok" };
    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID],
      intervalMs: 60_000,
      now: () => clock,
      listEnabledSubscriptions: () =>
        Promise.resolve([
          { id: asCalendarSubId("csub_bad"), name: "Broken feed" },
          { id: asCalendarSubId("csub_good"), name: "Healthy feed" },
        ]),
      refreshSubscription: (_workspaceId, subscriptionId) => {
        attempts.set(subscriptionId, (attempts.get(subscriptionId) ?? 0) + 1);
        const outcome = outcomes[subscriptionId];
        const result: CalendarRefreshSchedulerOutcome = {
          subscription: {
            lastError: outcome === "fail" ? "HTTP 503 Service Unavailable" : null,
          },
          syncedCount: outcome === "fail" ? 0 : 2,
        };
        return Promise.resolve(result);
      },
    });

    const first = await scheduler.runTick();
    expect(first.attempted).toBe(2);
    expect(first.refreshed).toBe(1);
    expect(first.failed).toBe(1);
    expect(attempts.get("csub_good")).toBe(1);

    // Within the backoff window the broken feed is skipped, the healthy one still refreshes.
    clock += 30_000;
    const second = await scheduler.runTick();
    expect(second.attempted).toBe(1);
    expect(second.refreshed).toBe(1);
    expect(second.backoffSkipped).toBe(1);
    expect(attempts.get("csub_bad")).toBe(1);

    // After the backoff expires the failing feed is retried and, once healthy, recovered.
    clock += 60_000;
    outcomes["csub_bad"] = "ok";
    const third = await scheduler.runTick();
    expect(third.attempted).toBe(2);
    expect(third.refreshed).toBe(2);
    expect(third.failed).toBe(0);
    expect(attempts.get("csub_bad")).toBe(2);

    scheduler.stop();
  });

  test("rejects overlapping ticks and treats a vanished subscription as missing", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID],
      intervalMs: 60_000,
      listEnabledSubscriptions: () =>
        Promise.resolve([
          { id: asCalendarSubId("csub_slow") },
          { id: asCalendarSubId("csub_deleted") },
        ]),
      refreshSubscription: async (_workspaceId, subscriptionId) => {
        if (subscriptionId === "csub_slow") {
          await gate;
          return { subscription: { lastError: null }, syncedCount: 1 };
        }
        return null;
      },
    });

    const inFlight = scheduler.runTick();
    const overlapping = await scheduler.runTick();
    expect(overlapping.reentrantSkipped).toBe(true);
    expect(overlapping.attempted).toBe(0);

    release?.();
    const summary = await inFlight;
    expect(summary.reentrantSkipped).toBe(false);
    expect(summary.refreshed).toBe(1);
    expect(summary.missing).toBe(1);
    scheduler.stop();
  });

  test("start() installs a single timer and stop() disposes it", () => {
    const scheduler = new CalendarRefreshScheduler({
      workspaceIds: [DEFAULT_WORKSPACE_ID],
      intervalMs: 60_000,
      listEnabledSubscriptions: () => Promise.resolve([]),
      refreshSubscription: () => Promise.resolve(null),
    });
    expect(scheduler.isStarted()).toBe(false);
    scheduler.start();
    scheduler.start();
    expect(scheduler.isStarted()).toBe(true);
    scheduler.stop();
    expect(scheduler.isStarted()).toBe(false);
    scheduler.stop();
    expect(scheduler.isStarted()).toBe(false);
  });

  test("app lifecycle keeps the timer off by default and stops it on close", async () => {
    const disabled = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-scheduler-off-",
    });
    expect(disabled.instance.calendarRefreshScheduler.isStarted()).toBe(false);

    const enabled = await createTestApp({
      inMemory: true,
      prefix: "inkade-calendar-scheduler-on-",
      enableCalendarRefreshScheduler: true,
    });
    expect(enabled.instance.calendarRefreshScheduler.isStarted()).toBe(true);
    await enabled.cleanup();
    expect(enabled.instance.calendarRefreshScheduler.isStarted()).toBe(false);
  });
});
