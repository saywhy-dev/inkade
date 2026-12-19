import { describe, expect, test } from "bun:test";
import {
  asUserId,
  createClientDeterministicId,
  DEFAULT_LOCAL_OWNER_ID,
  ID_PREFIXES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type TaskRecord,
} from "@inkade/core";
import { createSqliteDatabase, DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "./test/harness.ts";

registerAutoCleanup();

describe("V2 Task Sync Engine Push/Pull/Conflict, TokenScope & Read-Only ICS Calendar API", () => {
  test("pushes task.create/task.update/task.delete via sync engine, reconciles recurrence, rejects stale baseVersion, and pulls across clients", async () => {
    const {
      instance: { app },
    } = await createTestApp({ inMemory: true, localAutoAuth: true });

    const fetchInProcess = (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.request(req));
    };
    const clientA = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: fetchInProcess,
    });
    const clientB = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: fetchInProcess,
    });

    const deterministicTaskId = createClientDeterministicId(ID_PREFIXES.task);

    // Offline replay & sync.push: create task -> complete + timeblock update
    const push1 = await clientA.sync.push({
      clientId: "cli_sync_tasks_a",
      mutations: [
        {
          mutationId: "mut_tsk_create_1",
          clientId: "cli_sync_tasks_a",
          clientSeq: 1,
          partitionKey: `task:${deterministicTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "task",
            entityId: deterministicTaskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              title: "Migrate SQLite indexes",
              priority: "p1",
              recurrenceRule: "weekly",
              parseQuickSyntax: false,
            },
          },
        },
        {
          mutationId: "mut_tsk_complete_1",
          clientId: "cli_sync_tasks_a",
          clientSeq: 2,
          partitionKey: `task:${deterministicTaskId}`,
          dependsOn: ["mut_tsk_create_1"],
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "task",
            entityId: deterministicTaskId,
            expectedVersion: 1,
            patch: {
              completed: true,
              scheduledDate: "2026-11-26",
              scheduledStartMin: 14 * 60 + 30,
              durationMin: 90,
              dueDate: "2026-11-29",
            },
          },
        },
      ],
    });
    expect(push1.results).toHaveLength(2);
    expect(push1.results[0]?.status).toBe("applied");
    expect(push1.results[1]?.status).toBe("applied");
    // Completing recurring task increments version for the update + recurrence link update (1 -> 3)
    expect(push1.results[1]?.newVersion).toBe(3);

    const syncedTask = await clientA.tasks.get(deterministicTaskId);
    expect(syncedTask.version).toBe(3);
    expect(syncedTask.completedAt).not.toBeNull();
    expect(syncedTask.scheduledStartMin).toBe(870);
    expect(syncedTask.durationMin).toBe(90);
    expect(syncedTask.dueDate).toBe("2026-11-29");
    expect(syncedTask.spawnedNextTaskId).toMatch(/^tsk_/);

    // Replaying exact mutationId is idempotent
    const replay = await clientA.sync.push({
      clientId: "cli_sync_tasks_a",
      mutations: [
        {
          mutationId: "mut_tsk_complete_1",
          clientId: "cli_sync_tasks_a",
          clientSeq: 2,
          partitionKey: `task:${deterministicTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "task",
            entityId: deterministicTaskId,
            expectedVersion: 1,
            patch: { completed: true },
          },
        },
      ],
    });
    expect(replay.results[0]?.status).toBe("applied");
    expect(replay.results[0]?.idempotentReplay).toBe(true);

    // Offline Client B pushing stale baseVersion=1 gets a metadata version conflict, then succeeds with version=3
    const conflictPush = await clientB.sync.push({
      clientId: "cli_sync_tasks_b",
      mutations: [
        {
          mutationId: "mut_tsk_conflict_1",
          clientId: "cli_sync_tasks_b",
          clientSeq: 1,
          partitionKey: `task:${deterministicTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "task",
            entityId: deterministicTaskId,
            expectedVersion: 1,
            patch: { priority: "p3" },
          },
        },
      ],
    });
    expect(conflictPush.results[0]?.status).toBe("conflict");
    expect(conflictPush.results[0]?.newVersion).toBe(3);
    expect(conflictPush.results[0]?.conflict).toMatchObject({
      reason: "metadata_version_conflict",
      baseVersion: 1,
      serverVersion: 3,
    });
    expect(conflictPush.results[0]?.entity).toMatchObject({
      id: deterministicTaskId,
      version: 3,
    });

    const pullRes = await clientB.sync.pull({
      clientId: "cli_sync_tasks_b",
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    const pulledTaskIds = pullRes.entries
      .filter((r) => r.entityType === "task" && r.op === "put")
      .map((r) => r.entityId);
    expect(pulledTaskIds).toContain(deterministicTaskId);
    expect(pulledTaskIds).toContain(syncedTask.spawnedNextTaskId!);

    const resolvedPush = await clientB.sync.push({
      clientId: "cli_sync_tasks_b",
      mutations: [
        {
          mutationId: "mut_tsk_retry_1",
          clientId: "cli_sync_tasks_b",
          clientSeq: 2,
          partitionKey: `task:${deterministicTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "task",
            entityId: deterministicTaskId,
            expectedVersion: 3,
            patch: { priority: "p2" },
          },
        },
        {
          mutationId: "mut_tsk_delete_spawned",
          clientId: "cli_sync_tasks_b",
          clientSeq: 3,
          partitionKey: `task:${syncedTask.spawnedNextTaskId!}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "task",
            entityId: syncedTask.spawnedNextTaskId!,
            transition: "delete",
          },
        },
      ],
    });
    expect(resolvedPush.results[0]?.status).toBe("applied");
    expect(resolvedPush.results[1]?.status).toBe("applied");
    const updatedAfterConflict = await clientA.tasks.get(deterministicTaskId);
    expect(updatedAfterConflict.priority).toBe("p2");
    expect(updatedAfterConflict.version).toBe(4);
  });

  test("enforces TokenScope across /api/v1/tasks queries, mutations, and sync task ops", async () => {
    const {
      instance: { app, services },
    } = await createTestApp({
      inMemory: true,
      localAutoAuth: false,
    });
    const adminPrincipal = makeOwnerPrincipal();
    const secretTask = await services.task.createTask(adminPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Confidential item",
      tags: ["secret"],
      parseQuickSyntax: false,
    });
    await services.task.createTask(adminPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Public project task",
      tags: ["public"],
      parseQuickSyntax: false,
    });

    const projectsReadToken = await services.token.createToken(adminPrincipal, {
      name: "Projects Read Token",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.projects],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const projectsWriteToken = await services.token.createToken(adminPrincipal, {
      name: "Projects Write Token",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.projects],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const scopedListRes = await app.request("/api/v1/tasks", {
      headers: { Authorization: `Bearer ${projectsReadToken.rawToken}` },
    });
    expect(scopedListRes.status).toBe(200);
    const { tasks } = (await scopedListRes.json()) as {
      tasks: Array<TaskRecord>;
    };
    expect(tasks.some((t) => t.title === "Confidential item")).toBe(false);
    expect(tasks.some((t) => t.title === "Public project task")).toBe(true);

    const deniedPatchRes = await app.request(`/api/v1/tasks/${secretTask.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${projectsWriteToken.rawToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ scheduledDate: "2026-11-27" }),
    });
    expect(deniedPatchRes.status).toBe(404);

    // Sync push targeting unauthorized research space is rejected
    const scopedClient = createInkadeClient({
      baseUrl: "http://inkade.test",
      token: projectsWriteToken.rawToken,
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return Promise.resolve(app.request(req));
      },
    });
    const blockedSyncTaskId = createClientDeterministicId(ID_PREFIXES.task);
    const deniedPush = await scopedClient.sync.push({
      clientId: "cli_scoped_projects",
      mutations: [
        {
          mutationId: "mut_denied_research_tsk",
          clientId: "cli_scoped_projects",
          clientSeq: 1,
          partitionKey: `task:${blockedSyncTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "task",
            entityId: blockedSyncTaskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              title: "Unauthorized research write",
              parseQuickSyntax: false,
            },
          },
        },
      ],
    });
    expect(deniedPush.results[0]?.status).toBe("rejected");
  });

  test("parses ICS calendar subscription, honors 304 ETag cache, expands RRULE with EXDATE, and exposes read-only events", async () => {
    let fetchCount = 0;
    const sampleIcs = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Inkade Test//EN",
      "BEGIN:VEVENT",
      "UID:weekly-sync-1",
      "DTSTAMP:20261125T000000Z",
      "DTSTART;TZID=UTC:20261124T100000Z",
      "DURATION:PT1H",
      "SUMMARY:Weekly Sync",
      "LOCATION:Zoom",
      "RRULE:FREQ=DAILY;COUNT=4",
      "EXDATE:20261125T100000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const {
      instance: { app },
    } = await createTestApp({
      inMemory: true,
      localAutoAuth: true,
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: (_url, init) => {
        fetchCount++;
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        if (hdrs["If-None-Match"] === '"v1"') {
          return Promise.resolve(new Response(null, { status: 304 }));
        }
        return Promise.resolve(
          new Response(sampleIcs, {
            status: 200,
            headers: {
              "Content-Type": "text/calendar",
              ETag: '"v1"',
              "Last-Modified": "Wed, 25 Nov 2026 00:00:00 GMT",
            },
          }),
        );
      },
    });

    const createSubRes = await app.request("/api/v1/calendar-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Work ICS",
        url: "https://calendar.example.com/work.ics",
        color: "#0ea5e9",
      }),
    });
    expect(createSubRes.status).toBe(201);
    const { subscription, syncedCount } = (await createSubRes.json()) as {
      subscription: { id: string; etag: string | null; lastError: string | null };
      syncedCount: number;
    };
    expect(syncedCount).toBe(1);
    expect(subscription.etag).toBe('"v1"');
    expect(subscription.lastError).toBeNull();

    const refreshRes = await app.request(`/api/v1/calendar-subscriptions/${subscription.id}/refresh`, {
      method: "POST",
    });
    expect(refreshRes.status).toBe(200);
    expect(fetchCount).toBe(2);

    const eventsRes = await app.request(
      "/api/v1/calendar-events?start=2026-11-24&end=2026-11-27",
    );
    expect(eventsRes.status).toBe(200);
    const { events } = (await eventsRes.json()) as {
      events: Array<{ title: string; startAt: string; readOnly: boolean; recurring: boolean }>;
    };
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.readOnly === true && e.recurring === true)).toBe(true);
    expect(events.map((e) => e.startAt)).toEqual([
      "2026-11-24T10:00:00Z",
      "2026-11-26T10:00:00Z",
      "2026-11-27T10:00:00Z",
    ]);
  });

  test("enforces workspace-wide scope on calendar subscription reads and writes", async () => {
    const sampleIcs = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Inkade Test//EN",
      "BEGIN:VEVENT",
      "UID:scoped-sync-1",
      "DTSTAMP:20261125T000000Z",
      "DTSTART:20261124T100000Z",
      "DURATION:PT1H",
      "SUMMARY:Scoped Event",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const {
      instance: { app, services },
    } = await createTestApp({
      inMemory: true,
      localAutoAuth: false,
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(sampleIcs, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });

    const adminPrincipal = makeOwnerPrincipal();

    const singleSpaceWriteToken = await services.token.createToken(adminPrincipal, {
      name: "Single Space Write Token",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const globalReadToken = await services.token.createToken(adminPrincipal, {
      name: "Global Read Token",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const globalWriteToken = await services.token.createToken(adminPrincipal, {
      name: "Global Write Token",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    expect(
      (
        await app.request("/api/v1/calendar-subscriptions", {
          headers: { Authorization: `Bearer ${singleSpaceWriteToken.rawToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request("/api/v1/calendar-events?start=2026-11-24&end=2026-11-25", {
          headers: { Authorization: `Bearer ${singleSpaceWriteToken.rawToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request("/api/v1/calendar-subscriptions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${singleSpaceWriteToken.rawToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: "Blocked ICS",
            url: "https://calendar.example.com/blocked.ics",
          }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request("/api/v1/calendar-subscriptions", {
          headers: { Authorization: `Bearer ${globalReadToken.rawToken}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/v1/calendar-events?start=2026-11-24&end=2026-11-25", {
          headers: { Authorization: `Bearer ${globalReadToken.rawToken}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/v1/calendar-subscriptions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${globalReadToken.rawToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: "Readonly Blocked ICS",
            url: "https://calendar.example.com/blocked.ics",
          }),
        })
      ).status,
    ).toBe(403);

    const createdRes = await app.request("/api/v1/calendar-subscriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${globalWriteToken.rawToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Global ICS",
        url: "https://calendar.example.com/global.ics",
      }),
    });
    expect(createdRes.status).toBe(201);
    const { subscription } = (await createdRes.json()) as { subscription: { id: string } };
    expect(
      (
        await app.request(`/api/v1/calendar-subscriptions/${subscription.id}/refresh`, {
          method: "POST",
          headers: { Authorization: `Bearer ${globalReadToken.rawToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/v1/calendar-subscriptions/${subscription.id}/refresh`, {
          method: "POST",
          headers: { Authorization: `Bearer ${globalWriteToken.rawToken}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/v1/calendar-subscriptions/${subscription.id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${globalWriteToken.rawToken}` },
        })
      ).status,
    ).toBe(200);
  });

  test("enforces transactional batch task rollback and independent Linear dual-track human/agent delegation", async () => {
    const dbBundle = createSqliteDatabase(":memory:");
    try {
      const {
        instance: { app, kernel, services },
      } = await createTestApp({ dbBundle, localAutoAuth: true });
      const sdk = createInkadeClient({
        baseUrl: "http://inkade.test",
        fetch: (input: string | URL | Request, init?: RequestInit) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return Promise.resolve(app.request(req));
        },
      });
      const adminPrincipal = makeOwnerPrincipal();

      const taskA = await services.task.createTask(adminPrincipal, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Batch task alpha",
        parseQuickSyntax: false,
      });
      const taskB = await services.task.createTask(adminPrincipal, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Batch task beta",
        parseQuickSyntax: false,
      });

      // Unknown workflow statusId in POST /api/v1/tasks/batch aborts cleanly without partial updates
      const badBatchRes = await app.request("/api/v1/tasks/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskIds: [taskA.id, taskB.id],
          priority: "p1",
          statusId: "wst_nonexistent",
        }),
      });
      expect(badBatchRes.status).toBe(404);
      const afterBadBatchA = await sdk.tasks.get(taskA.id);
      const afterBadBatchB = await sdk.tasks.get(taskB.id);
      expect(afterBadBatchA.priority).toBe("none");
      expect(afterBadBatchB.priority).toBe("none");

      // Linear dual-track: human assigneeId & agent delegatedBindingId operate independently
      const ownerId = asUserId(DEFAULT_LOCAL_OWNER_ID);
      await sdk.tasks.assign(taskA.id, { assigneeId: ownerId });
      const delegated = await sdk.tasks.delegate(taskA.id, {
        adeKind: "claude-code",
        externalThreadId: "cc_linear_dual_track_1",
        title: "Dual-track agent worker",
      });
      expect(delegated.task.assigneeId).toBe(ownerId);
      expect(delegated.task.delegatedBindingId).toBe(delegated.binding.id);

      const assignments = await sdk.tasks.listAssignments(taskA.id);
      expect(assignments.length).toBeGreaterThanOrEqual(1);

      const released = await sdk.tasks.releaseDelegate(taskA.id, { reason: "user_revoked" });
      expect(released.delegatedBindingId).toBeNull();
      expect(released.assigneeId).toBe(ownerId);

      // Clean DB repo state remains readable
      const repoCheck = await kernel.work.getTaskById(taskA.workspaceId, taskA.id);
      expect(repoCheck?.assigneeId).toBe(ownerId);
    } finally {
      dbBundle.sqlite.close();
    }
  });
});
