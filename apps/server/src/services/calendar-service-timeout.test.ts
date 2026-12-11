import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_USER_SCOPE, asUserId } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
} from "@inkade/db";
import { SseHub } from "../realtime/sse-hub.ts";
import { CalendarService } from "./calendar-service.ts";

describe("CalendarService ICS fetch deadline", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  test("aborts a stalled ICS body after headers and cancels the upstream stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-cal-ics-deadline-"));
    const bundle = createSqliteDatabase(join(dir, "cal.db"));
    const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(repos);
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

    const calendar = new CalendarService({
      calendarRepo: repos.calendar,
      spaceRepo: repos.space,
      taskRepo: repos.task,
      sseHub: new SseHub({ spaceRepo: repos.space }),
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
  });
});
