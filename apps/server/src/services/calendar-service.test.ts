import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";

registerAutoCleanup();

const TZ_TEST_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Inkade Calendar TZ Test//EN",
  "BEGIN:VEVENT",
  "UID:shanghai-early-morning@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTSTART:20260614T170000Z",
  "DURATION:PT1H",
  "SUMMARY:01:00 CST Morning Brief",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:shanghai-next-day-morning@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTSTART:20260615T170000Z",
  "DURATION:PT1H",
  "SUMMARY:01:00 CST June 16 Event",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:allday-june14@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTSTART;VALUE=DATE:20260614",
  "DTEND;VALUE=DATE:20260615",
  "SUMMARY:June 14 Holiday",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:allday-june15@example.com",
  "DTSTAMP:20260601T000000Z",
  "DTSTART;VALUE=DATE:20260615",
  "DTEND;VALUE=DATE:20260616",
  "SUMMARY:June 15 Focus Day",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("CalendarService timezone & UTC instant window boundaries", () => {
  test("listEvents respects caller timezone for plain YYYY-MM-DD and avoids all-day UTC spillover", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-cal-tz-events-",
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(TZ_TEST_ICS, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });

    const owner = makeOwnerPrincipal();
    await instance.services.calendar.createSubscription(owner, {
      name: "TZ Feed",
      url: "https://calendar.example.com/tz.ics",
      color: "#0ea5e9",
      enabled: true,
    });

    // 2026-06-15 in Asia/Shanghai (+08:00) spans [2026-06-14T16:00Z, 2026-06-15T16:00Z)
    const shanghaiEvents = await instance.services.calendar.listEvents(owner, {
      start: "2026-06-15",
      end: "2026-06-15",
      timezone: "Asia/Shanghai",
    });
    expect(shanghaiEvents.map((ev) => ev.uid)).toEqual([
      "shanghai-early-morning@example.com",
      "allday-june15@example.com",
    ]);

    // UTC day 2026-06-15 misses 17:00Z June 14 and includes 17:00Z June 15 instead
    const utcEvents = await instance.services.calendar.listEvents(owner, {
      start: "2026-06-15",
      end: "2026-06-15",
      timezone: "UTC",
    });
    expect(utcEvents.map((ev) => ev.uid)).toEqual([
      "allday-june15@example.com",
      "shanghai-next-day-morning@example.com",
    ]);
  });

  test("schedule-overview route maps UTC instant window boundaries into caller timezone for tasks and events", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-cal-tz-overview-",
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(TZ_TEST_ICS, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });

    const owner = makeOwnerPrincipal();
    await instance.services.calendar.createSubscription(owner, {
      name: "TZ Feed",
      url: "https://calendar.example.com/tz.ics",
      color: "#0ea5e9",
      enabled: true,
    });

    await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "June 14 UTC Leakage Task",
      scheduledDate: "2026-06-14",
      parseQuickSyntax: false,
    });
    await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "June 15 Target Task",
      scheduledDate: "2026-06-15",
      scheduledStartMin: 60,
      durationMin: 30,
      parseQuickSyntax: false,
    });
    await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "June 16 Next Day Task",
      scheduledDate: "2026-06-16",
      parseQuickSyntax: false,
    });

    // Exclusive midnight UTC boundaries for 2026-06-15 Asia/Shanghai (+08:00)
    const params = new URLSearchParams({
      start: "2026-06-14T16:00:00.000Z",
      end: "2026-06-15T16:00:00.000Z",
      timezone: "Asia/Shanghai",
    });
    const res = await instance.app.request(`/api/v1/calendar/schedule-overview?${params.toString()}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      events: Array<{ uid: string }>;
      tasks: Array<{ title: string; scheduledDate: string | null }>;
    };
    expect(body.tasks.map((t) => t.title)).toEqual(["June 15 Target Task"]);
    expect(body.events.map((e) => e.uid)).toEqual([
      "shanghai-early-morning@example.com",
      "allday-june15@example.com",
    ]);

    // Offset-only exclusive midnight boundary without explicit timezone query must also subtract 1ns
    const offsetTasks = await instance.services.calendar.listScheduledTasks(owner, {
      start: "2026-06-15T00:00:00+08:00",
      end: "2026-06-16T00:00:00+08:00",
    });
    expect(offsetTasks.map((t) => t.title)).toEqual(["June 15 Target Task"]);
  });
});
