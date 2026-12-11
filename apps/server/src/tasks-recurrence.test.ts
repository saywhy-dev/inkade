import { describe, expect, test } from "bun:test";
import { computeNextRecurrenceDate, formatUtcIsoDate } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { SseHub } from "./realtime/sse-hub.ts";
import { TaskService } from "./services/task-service.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "./test/harness.ts";

registerAutoCleanup();

describe("V2 Tasks recurrence reversibility, completion vs schedule modes & ICS RECURRENCE-ID overrides", () => {
  test("recurring task preserves edited spawned occurrence (version > 1) on uncheck", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-recur-v2-edit-" });
    const sdk = createInkadeClient({ baseUrl });

    const source = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Weekly planning",
      scheduledDate: "2026-11-25",
      priority: "p2",
      recurrenceRule: "weekly",
      parseQuickSyntax: false,
    });

    const completed = await sdk.tasks.complete(source.id, true);
    const firstSpawnedId = completed.spawnedNextTaskId;
    expect(firstSpawnedId).toMatch(/^tsk_/);

    // Edit spawned child -> version bumps to 2 (> 1)
    const editedChild = await sdk.tasks.update(firstSpawnedId!, {
      title: "Weekly planning (with agenda)",
    });
    expect(editedChild.version).toBeGreaterThan(1);

    // Uncompleting source preserves edited spawned occurrence (never trashes version > 1 child)
    const unchecked = await sdk.tasks.complete(source.id, false);
    expect(unchecked.completedAt).toBeNull();
    expect(unchecked.spawnedNextTaskId).toBeNull();

    const preservedChild = await sdk.tasks.get(firstSpawnedId!);
    expect(preservedChild.trashedAt).toBeNull();
    expect(preservedChild.title).toBe("Weekly planning (with agenda)");
    expect(preservedChild.scheduledDate).toBe("2026-12-02");
  });

  test("recurring task serializes concurrent completion toggles in tx without duplicate spawns", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-recur-v2-conc-" });
    const sdk = createInkadeClient({ baseUrl });

    const source = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Daily triage",
      scheduledDate: "2026-11-25",
      recurrenceRule: "daily",
      parseQuickSyntax: false,
    });

    const [resA, resB] = await Promise.all([
      sdk.tasks.complete(source.id, true),
      sdk.tasks.complete(source.id, true),
    ]);

    expect(resA.spawnedNextTaskId).toMatch(/^tsk_/);
    expect(resB.spawnedNextTaskId).toBe(resA.spawnedNextTaskId);

    const decTasks = await sdk.tasks.list({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      scheduledDate: "2026-11-26",
    });
    expect(decTasks.filter((t) => t.title === "Daily triage")).toHaveLength(1);
    const refreshedSource = await sdk.tasks.get(source.id);
    expect(refreshedSource.spawnedNextTaskId).toBe(decTasks[0]!.id);
  });

  test("recurring undo propagates unexpected repository errors and rolls back transaction atomically", async () => {
    const { instance } = await createTestApp({ inMemory: true, prefix: "inkade-recur-v2-err-" });
    const principal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    const source = await instance.services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Check error handling",
      scheduledDate: "2026-11-25",
      recurrenceRule: "daily",
      parseQuickSyntax: false,
    });
    const completed = await instance.services.task.completeTask(principal, source.id, true);
    expect(completed.spawnedNextTaskId).toMatch(/^tsk_/);

    const failingTaskRepo = new Proxy(instance.repos.task, {
      get(target, prop, receiver): unknown {
        if (prop === "trashTaskTree") {
          return () => Promise.reject(new Error("simulated sqlite disk I/O error"));
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(target, args)
          : value;
      },
    });
    const faultyTaskService = new TaskService({
      tx: instance.repos.tx,
      taskRepo: failingTaskRepo,
      workflowStateRepo: instance.repos.workflowState,
      projectRepo: instance.repos.project,
      taskReminderRepo: instance.repos.taskReminder,
      focusSessionRepo: instance.repos.focusSession,
      taskAssignmentRepo: instance.repos.taskAssignment,
      threadBindingRepo: instance.repos.threadBinding,
      entityTagRepo: instance.repos.entityTag,
      entityLinkRepo: instance.repos.entityLink,
      spaceRepo: instance.repos.space,
      documentRepo: instance.repos.document,
      tagRepo: instance.repos.tag,
      sseHub: new SseHub({ spaceRepo: instance.repos.space }),
    });

    let caughtErr: unknown;
    try {
      await faultyTaskService.completeTask(principal, source.id, false);
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(Error);
    expect((caughtErr as Error).message).toContain("simulated sqlite disk I/O error");

    // Transaction rolled back: source remains completed and linked to untouched spawned child
    const afterRollback = await instance.repos.task.getTaskById(source.workspaceId, source.id);
    expect(afterRollback?.completedAt).not.toBeNull();
    expect(afterRollback?.spawnedNextTaskId).toBe(completed.spawnedNextTaskId);
  });

  test("supports completion-mode vs schedule-mode recurrence and cleanly replaces trashed unedited children", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-recur-v2-mode-" });
    const sdk = createInkadeClient({ baseUrl });

    const scheduleTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Weekly sprint checkpoint",
      scheduledDate: "2026-11-25",
      scheduledStartMin: 600,
      durationMin: 30,
      priority: "p2",
      recurrenceRule: "weekly",
      recurrenceMode: "schedule",
      parseQuickSyntax: false,
    });

    // 1. Complete -> spawns 2026-12-02 preserving timeblock & priority
    const completed = await sdk.tasks.complete(scheduleTask.id, true);
    const firstChild = await sdk.tasks.get(completed.spawnedNextTaskId!);
    expect(firstChild.scheduledDate).toBe("2026-12-02");
    expect(firstChild.scheduledStartMin).toBe(600);
    expect(firstChild.durationMin).toBe(30);
    expect(firstChild.priority).toBe("p2");

    // 2. Uncheck -> trashes unedited version=1 spawned child cleanly
    const unchecked = await sdk.tasks.complete(scheduleTask.id, false);
    expect(unchecked.spawnedNextTaskId).toBeNull();
    const listAfterUncheck = await sdk.tasks.list({
      spaceId: DEFAULT_SPACE_IDS.research,
      scheduledDate: "2026-12-02",
    });
    expect(listAfterUncheck.some((t) => t.id === firstChild.id)).toBe(false);

    // 3. Re-check -> spawns exactly ONE 2026-12-02 task
    const rechecked = await sdk.tasks.complete(scheduleTask.id, true);
    expect(rechecked.spawnedNextTaskId).toMatch(/^tsk_/);
    const listAfterRecheck = await sdk.tasks.list({
      spaceId: DEFAULT_SPACE_IDS.research,
      scheduledDate: "2026-12-02",
    });
    expect(listAfterRecheck.filter((t) => t.title === "Weekly sprint checkpoint")).toHaveLength(1);

    // 4. Completion-mode recurrence anchors next date from today rather than stale scheduledDate
    const completionModeTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Water office plants",
      scheduledDate: "2026-01-10",
      recurrenceRule: "daily",
      recurrenceMode: "completion",
      parseQuickSyntax: false,
    });
    const doneCompletion = await sdk.tasks.complete(completionModeTask.id, true);
    const spawnedCompletion = await sdk.tasks.get(doneCompletion.spawnedNextTaskId!);
    const expectedCompletionNext = computeNextRecurrenceDate(formatUtcIsoDate(new Date()), "daily");
    expect(spawnedCompletion.scheduledDate).toBe(expectedCompletionNext);
  });

  test("validates invalid task payloads cleanly without partial writes on POST /api/v1/tasks", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-recur-v2-guard-" });
    const sdk = createInkadeClient({ baseUrl });

    const beforeTasks = await sdk.tasks.list({ spaceId: DEFAULT_SPACE_IDS.research });

    const created = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Add unit test",
      scheduledDate: "2026-12-06",
      priority: "p1",
      parseQuickSyntax: false,
    });
    expect(created.title).toBe("Add unit test");
    expect(created.scheduledDate).toBe("2026-12-06");
    expect(created.priority).toBe("p1");
    expect(created.version).toBe(1);

    // Invalid empty title & missing spaceId fail cleanly with 400 before DB write
    const badRes = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "   ",
        parseQuickSyntax: false,
      }),
    });
    expect(badRes.status).toBe(400);

    const afterTasks = await sdk.tasks.list({ spaceId: DEFAULT_SPACE_IDS.research });
    expect(afterTasks).toHaveLength(beforeTasks.length + 1);
  });

  test("ICS RECURRENCE-ID overrides reschedule or cancel single occurrences without phantom duplicates", async () => {
    const icsWithOverrides = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Inkade Test//EN",
      "BEGIN:VTIMEZONE",
      "TZID:America/New_York",
      "BEGIN:STANDARD",
      "DTSTART:19701101T020000",
      "TZOFFSETFROM:-0400",
      "TZOFFSETTO:-0500",
      "END:STANDARD",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART;TZID=America/New_York:20261124T090000",
      "DURATION:PT30M",
      "SUMMARY:Daily Standup",
      "RRULE:FREQ=DAILY;COUNT=4",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "SEQUENCE:1",
      "DTSTAMP:20261124T010000Z",
      "RECURRENCE-ID;TZID=America/New_York:20261125T090000",
      "DTSTART;TZID=America/New_York:20261125T110000",
      "DURATION:PT45M",
      "SUMMARY:Daily Standup (Old Move)",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "SEQUENCE:2",
      "DTSTAMP:20261124T020000Z",
      "RECURRENCE-ID;TZID=America/New_York:20261125T090000",
      "DTSTART;TZID=America/New_York:20261125T130000",
      "DURATION:PT45M",
      "SUMMARY:Daily Standup (Moved to 1pm)",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "DTSTAMP:20261124T030000Z",
      "RECURRENCE-ID;TZID=America/New_York:20261126T090000",
      "STATUS:CANCELLED",
      "SUMMARY:Daily Standup",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:allday-uid@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART;VALUE=DATE:20261124",
      "RRULE:FREQ=DAILY;COUNT=2",
      "SUMMARY:Release Window",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:allday-uid@example.com",
      "DTSTAMP:20261124T010000Z",
      "RECURRENCE-ID;VALUE=DATE:20261125",
      "DTSTART;VALUE=DATE:20261128",
      "SUMMARY:Release Window (Moved)",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:oneoff@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART:20261126T150000Z",
      "DURATION:PT1H",
      "SUMMARY:Design Review",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:cancelled-oneoff@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART:20261126T170000Z",
      "DURATION:PT1H",
      "STATUS:CANCELLED",
      "SUMMARY:Cancelled Review",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-recur-ics-override-",
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(icsWithOverrides, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });

    const createSubRes = await instance.app.request("/api/v1/calendar-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Override Feed",
        url: "https://calendar.example.com/overrides.ics",
        color: "#10b981",
      }),
    });
    expect(createSubRes.status).toBe(201);

    const eventsRes = await instance.app.request(
      "/api/v1/calendar-events?start=2026-11-24&end=2026-11-28",
    );
    expect(eventsRes.status).toBe(200);
    const { events } = (await eventsRes.json()) as {
      events: Array<{
        id: string;
        uid: string;
        title: string;
        startAt: string;
        endAt: string;
        allDay: boolean;
        recurring: boolean;
      }>;
    };

    const ids = events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);

    const standupEvents = events.filter((e) => e.uid === "standup-uid@example.com");
    expect(standupEvents.map((e) => ({ title: e.title, startAt: e.startAt }))).toEqual([
      { title: "Daily Standup", startAt: "2026-11-24T14:00:00Z" },
      { title: "Daily Standup (Moved to 1pm)", startAt: "2026-11-25T18:00:00.000Z" },
      { title: "Daily Standup", startAt: "2026-11-27T14:00:00Z" },
    ]);
    expect(standupEvents.some((e) => e.startAt.startsWith("2026-11-25T14:00:00"))).toBe(false);
    expect(standupEvents.some((e) => e.startAt.startsWith("2026-11-26"))).toBe(false);

    const alldayEvents = events.filter((e) => e.uid === "allday-uid@example.com");
    expect(alldayEvents.map((e) => ({ title: e.title, startAt: e.startAt }))).toEqual([
      { title: "Release Window", startAt: "2026-11-24" },
      { title: "Release Window (Moved)", startAt: "2026-11-28" },
    ]);

    const oneoffEvents = events.filter((e) => e.uid === "oneoff@example.com");
    expect(oneoffEvents).toHaveLength(1);
    expect(oneoffEvents[0]?.title).toBe("Design Review");

    expect(events.some((e) => e.uid === "cancelled-oneoff@example.com")).toBe(false);
  });

  test("ICS RECURRENCE-ID with RANGE=THISANDFUTURE suppresses master occurrences from cutoff onward", async () => {
    const icsThisAndFuture = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Inkade Test//EN",
      "BEGIN:VEVENT",
      "UID:future-split@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART:20261124T100000Z",
      "DURATION:PT1H",
      "SUMMARY:Series Original",
      "RRULE:FREQ=DAILY;COUNT=4",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:future-split@example.com",
      "DTSTAMP:20261125T000000Z",
      "RECURRENCE-ID;RANGE=THISANDFUTURE:20261126T100000Z",
      "DTSTART:20261126T120000Z",
      "DURATION:PT1H",
      "SUMMARY:Series New Time",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-recur-ics-future-",
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(icsThisAndFuture, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });

    const createSubRes = await instance.app.request("/api/v1/calendar-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Future Split Feed",
        url: "https://calendar.example.com/future.ics",
      }),
    });
    expect(createSubRes.status).toBe(201);

    const eventsRes = await instance.app.request(
      "/api/v1/calendar-events?start=2026-11-24&end=2026-11-28",
    );
    expect(eventsRes.status).toBe(200);
    const { events } = (await eventsRes.json()) as {
      events: Array<{ title: string; startAt: string }>;
    };
    expect(events.map((e) => ({ title: e.title, startAt: e.startAt }))).toEqual([
      { title: "Series Original", startAt: "2026-11-24T10:00:00Z" },
      { title: "Series Original", startAt: "2026-11-25T10:00:00Z" },
      { title: "Series New Time", startAt: "2026-11-26T12:00:00.000Z" },
    ]);
  });
});
