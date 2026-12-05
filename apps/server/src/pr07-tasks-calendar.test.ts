import { afterEach, describe, expect, test } from "bun:test";
import { asUserId, extractMarkdownTasks } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "./app.ts";
import { OutlineService } from "./services/outline-service.ts";
import { SseHub } from "./realtime/sse-hub.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";
import type { Principal } from "./types.ts";

afterEach(cleanupAllTestServers);

function buildOwnerPrincipal(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    actorType: "human",
    actorId: userId,
  };
}

describe("PR-07: Cross-engine recurring reversibility, fence-safe creation, and ICS RECURRENCE-ID overrides", () => {
  test("outline recurring task keeps edited spawned occurrence on uncheck and avoids duplicate spawn on re-check", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pr07-outline-edit-" });
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Outline Recurrence Edit Guard",
    });

    const source = await sdk.outlineNodes.create({
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Weekly planning",
      checked: false,
      scheduledDate: "2026-11-25",
      priority: "p2",
      recurrenceRule: "weekly",
    });

    const completed = await sdk.tasks.update(source.id, { checked: true });
    const firstSpawnedId = completed.spawnedNextNode?.id;
    expect(firstSpawnedId).toBeTruthy();

    // Slightly edit the spawned next occurrence (updates updatedAt > createdAt)
    await new Promise((r) => setTimeout(r, 5));
    await sdk.outlineNodes.update(firstSpawnedId!, {
      contentMarkdown: "Weekly planning (with agenda)",
    });

    // Unchecking source preserves edited spawned occurrence and keeps spawnedNextNodeId link
    const unchecked = await sdk.tasks.update(source.id, { checked: false });
    expect(unchecked.node.checked).toBe(false);
    expect(unchecked.deletedSpawnedNodeId).toBeUndefined();
    expect(unchecked.node.spawnedNextNodeId).toBe(firstSpawnedId);

    const nodesAfterUncheck = await sdk.outlineNodes.list(doc.id);
    expect(nodesAfterUncheck.filter((n) => n.scheduledDate === "2026-12-02")).toHaveLength(1);

    // Re-checking source must NOT spawn a duplicate occurrence
    const rechecked = await sdk.tasks.update(source.id, { checked: true });
    expect(rechecked.node.checked).toBe(true);
    expect(rechecked.spawnedNextNode).toBeUndefined();
    expect(rechecked.node.spawnedNextNodeId).toBe(firstSpawnedId);

    const nodesAfterRecheck = await sdk.outlineNodes.list(doc.id);
    const dec02Nodes = nodesAfterRecheck.filter((n) => n.scheduledDate === "2026-12-02");
    expect(dec02Nodes).toHaveLength(1);
    expect(dec02Nodes[0]?.contentMarkdown).toBe("Weekly planning (with agenda)");
  });

  test("outline recurring task serializes concurrent completion toggles in tx without duplicate spawns", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pr07-outline-conc-" });
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Concurrent Toggle Outline",
    });

    const source = await sdk.outlineNodes.create({
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Daily triage",
      checked: false,
      scheduledDate: "2026-11-25",
      recurrenceRule: "daily",
    });

    const [resA, resB] = await Promise.all([
      sdk.tasks.update(source.id, { checked: true }),
      sdk.tasks.update(source.id, { checked: true }),
    ]);

    const spawnedIds = [resA.spawnedNextNode?.id, resB.spawnedNextNode?.id].filter(Boolean);
    expect(spawnedIds).toHaveLength(1);

    const nodes = await sdk.outlineNodes.list(doc.id);
    const decNodes = nodes.filter((n) => n.scheduledDate === "2026-11-26");
    expect(decNodes).toHaveLength(1);
    expect(nodes.find((n) => n.id === source.id)?.spawnedNextNodeId).toBe(decNodes[0]?.id);
  });

  test("outline recurring undo propagates unexpected repository errors instead of swallowing them", async () => {
    const { instance } = await startTestServer({ prefix: "inkade-pr07-outline-err-" });
    const principal = buildOwnerPrincipal();

    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Error Propagation Doc",
    });
    const source = await instance.services.outline.createNode(principal, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Check error handling",
      checked: false,
      scheduledDate: "2026-11-25",
      recurrenceRule: "daily",
    });
    const completed = await instance.services.outline.updateNodeWithResult(principal, source.id, {
      checked: true,
    });
    expect(completed.spawnedNextNode).toBeTruthy();

    const failingOutlineRepo = new Proxy(instance.repos.outline, {
      get(target, prop, receiver): unknown {
        if (prop === "softDeleteOutlineNode") {
          return () => Promise.reject(new Error("simulated sqlite disk I/O error"));
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(target, args)
          : value;
      },
    });
    const faultyService = new OutlineService(
      {
        tx: instance.repos.tx,
        documentRepo: instance.repos.document,
        outlineRepo: failingOutlineRepo,
        revisionLinkRepo: instance.repos.revisionLink,
        workspaceRepo: instance.repos.workspace,
        spaceRepo: instance.repos.space,
        searchFtsRepo: instance.repos.searchFts,
      },
      new SseHub({ spaceRepo: instance.repos.space }),
    );

    let caughtError: unknown;
    try {
      await faultyService.updateNodeWithResult(principal, source.id, { checked: false });
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toContain("simulated sqlite disk I/O error");

    // Transaction rolled back: source node stays checked and linked to untouched spawned node
    const afterRollback = await instance.repos.outline.getOutlineNodeById(doc.id, source.id);
    expect(afterRollback?.checked).toBe(true);
    expect(afterRollback?.spawnedNextNodeId).toBe(completed.spawnedNextNode!.id);
  });

  test("markdown recurring task removes unedited spawned line on uncheck and avoids duplicate append on re-check", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pr07-md-recur-" });
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Markdown Recurrence Doc",
      contentMarkdown: [
        "# Sprint Checklist",
        "",
        "- [ ] Weekly report 📅2026-11-25 ⏰10:00-10:30 !p2 🔁weekly",
        "",
      ].join("\n"),
    });

    const initialTasks = await sdk.tasks.list({ sourceEngine: "markdown" });
    const mdTask = initialTasks.find((t) => t.document.id === doc.id);
    expect(mdTask?.taskId).toBeTruthy();
    const mdTaskId = mdTask!.taskId!;

    // 1. Complete -> spawns 2026-12-02 line
    const completed = await sdk.tasks.update(mdTaskId, { checked: true });
    expect(completed.spawnedNextNode?.scheduledDate).toBe("2026-12-02");
    const docAfterComplete = await sdk.documents.get(doc.id);
    expect(extractMarkdownTasks(docAfterComplete.contentMarkdown)).toHaveLength(2);

    // 2. Uncheck -> removes unedited spawned line cleanly
    const unchecked = await sdk.tasks.update(mdTaskId, { checked: false });
    expect(unchecked.node.checked).toBe(false);
    expect(unchecked.deletedSpawnedNodeId).toBeTruthy();
    const docAfterUncheck = await sdk.documents.get(doc.id);
    const tasksAfterUncheck = extractMarkdownTasks(docAfterUncheck.contentMarkdown);
    expect(tasksAfterUncheck).toHaveLength(1);
    expect(tasksAfterUncheck[0]?.completed).toBe(false);

    // 3. Re-check -> spawns exactly ONE 2026-12-02 line
    await sdk.tasks.update(mdTaskId, { checked: true });
    const docAfterRecheck = await sdk.documents.get(doc.id);
    const tasksAfterRecheck = extractMarkdownTasks(docAfterRecheck.contentMarkdown);
    expect(tasksAfterRecheck).toHaveLength(2);
    expect(tasksAfterRecheck.filter((t) => t.scheduledDate === "2026-12-02")).toHaveLength(1);

    // 4. Edit spawned line (change priority/time), uncheck source, re-check source -> still NO duplicate!
    const editedMarkdown = docAfterRecheck.contentMarkdown.replace(
      "📅2026-12-02 ⏰10:00-10:30 !p2",
      "📅2026-12-02 ⏰14:00-14:30 !p1",
    );
    await sdk.documents.update(doc.id, { contentMarkdown: editedMarkdown });

    const latestTasks = await sdk.tasks.list({ sourceEngine: "markdown" });
    const sourceTaskNow = latestTasks.find(
      (t) => t.document.id === doc.id && t.node.scheduledDate === "2026-11-25",
    )!;
    const sourceTaskId = sourceTaskNow.taskId!;
    await sdk.tasks.update(sourceTaskId, { checked: false });
    const docAfterEditedUncheck = await sdk.documents.get(doc.id);
    expect(extractMarkdownTasks(docAfterEditedUncheck.contentMarkdown)).toHaveLength(2);

    await sdk.tasks.update(sourceTaskId, { checked: true });
    const docAfterEditedRecheck = await sdk.documents.get(doc.id);
    const finalTasks = extractMarkdownTasks(docAfterEditedRecheck.contentMarkdown);
    expect(finalTasks).toHaveLength(2);
    expect(finalTasks.filter((t) => t.scheduledDate === "2026-12-02")).toHaveLength(1);
    expect(finalTasks.find((t) => t.scheduledDate === "2026-12-02")?.priority).toBe("p1");
  });

  test("markdown recurring task serializes concurrent completion toggles without duplicate appends", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pr07-md-conc-" });
    const sdk = createInkadeClient({ baseUrl });

    const doc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Concurrent Markdown Recurrence",
      contentMarkdown: "# Daily\n\n- [ ] Water plants 📅2026-11-25 🔁daily\n",
    });
    const tasks = await sdk.tasks.list({ sourceEngine: "markdown" });
    const target = tasks.find((t) => t.document.id === doc.id)!;
    const targetTaskId = target.taskId!;

    const [r1, r2] = await Promise.all([
      sdk.tasks.update(targetTaskId, { checked: true }),
      sdk.tasks.update(targetTaskId, { checked: true }),
    ]);

    const spawnedCount = [r1.spawnedNextNode, r2.spawnedNextNode].filter(Boolean).length;
    expect(spawnedCount).toBe(1);

    const updatedDoc = await sdk.documents.get(doc.id);
    const extracted = extractMarkdownTasks(updatedDoc.contentMarkdown);
    expect(extracted).toHaveLength(2);
    expect(extracted.filter((t) => t.scheduledDate === "2026-11-26")).toHaveLength(1);
  });

  test("unclosed fenced code block in Markdown auto-closes cleanly on task creation without 500 or dirty version bump", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pr07-fence-" });
    const sdk = createInkadeClient({ baseUrl });

    // Empty-task document ending inside an unclosed ```ts fence
    const fencedDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Unclosed Fence Note",
      contentMarkdown: "# Snippet\n\n```ts\nconst answer = 42;",
    });
    expect(fencedDoc.version).toBe(1);

    const created = await sdk.tasks.create({
      documentId: fencedDoc.id,
      title: "Add unit test",
      scheduledDate: "2026-12-06",
      priority: "p1",
      parseQuickSyntax: false,
    });
    expect(created.node.contentMarkdown).toBe("Add unit test");
    expect(created.node.scheduledDate).toBe("2026-12-06");
    expect(created.document.version).toBe(2);
    expect(created.document.contentMarkdown).toContain("```\n\n- [ ] Add unit test 📅2026-12-06 !p1\n");

    const listed = await sdk.tasks.list({ sourceEngine: "markdown" });
    expect(
      listed.some((t) => t.document.id === fencedDoc.id && t.node.contentMarkdown === "Add unit test"),
    ).toBe(true);

    // If a task line cannot be extracted (e.g., blank/newline control input), DB version must NOT bump
    const docBeforeBadCreate = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Validation Guard Note",
      contentMarkdown: "# Guard\n\nExisting text.\n",
    });
    const badRes = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documentId: docBeforeBadCreate.id,
        title: "First line\n```",
        parseQuickSyntax: false,
      }),
    });
    // Multi-line title fails extraction check cleanly before DB write (400), version stays 1
    expect(badRes.status).toBe(400);
    const afterBadDoc = await sdk.documents.get(docBeforeBadCreate.id);
    expect(afterBadDoc.version).toBe(1);
    expect(afterBadDoc.contentMarkdown).toBe("# Guard\n\nExisting text.\n");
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
      // Master daily standup Nov 24..27 at 09:00 NY (14:00Z)
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART;TZID=America/New_York:20261124T090000",
      "DURATION:PT30M",
      "SUMMARY:Daily Standup",
      "RRULE:FREQ=DAILY;COUNT=4",
      "END:VEVENT",
      // Rescheduled override for Nov 25 -> moved to 11:00 NY (16:00Z), lower SEQUENCE
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "SEQUENCE:1",
      "DTSTAMP:20261124T010000Z",
      "RECURRENCE-ID;TZID=America/New_York:20261125T090000",
      "DTSTART;TZID=America/New_York:20261125T110000",
      "DURATION:PT45M",
      "SUMMARY:Daily Standup (Old Move)",
      "END:VEVENT",
      // Higher SEQUENCE override for Nov 25 -> moved to 13:00 NY (18:00Z)
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "SEQUENCE:2",
      "DTSTAMP:20261124T020000Z",
      "RECURRENCE-ID;TZID=America/New_York:20261125T090000",
      "DTSTART;TZID=America/New_York:20261125T130000",
      "DURATION:PT45M",
      "SUMMARY:Daily Standup (Moved to 1pm)",
      "END:VEVENT",
      // Cancelled override for Nov 26 (without DTSTART, per RFC 5545)
      "BEGIN:VEVENT",
      "UID:standup-uid@example.com",
      "DTSTAMP:20261124T030000Z",
      "RECURRENCE-ID;TZID=America/New_York:20261126T090000",
      "STATUS:CANCELLED",
      "SUMMARY:Daily Standup",
      "END:VEVENT",
      // All-day recurring event with rescheduled all-day override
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
      // Normal non-recurring event stays intact
      "BEGIN:VEVENT",
      "UID:oneoff@example.com",
      "DTSTAMP:20261124T000000Z",
      "DTSTART:20261126T150000Z",
      "DURATION:PT1H",
      "SUMMARY:Design Review",
      "END:VEVENT",
      // Cancelled standalone event is omitted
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

    const { app, ready } = createInkadeApp({
      dbPath: ":memory:",
      localAutoAuth: true,
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(icsWithOverrides, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });
    await ready;

    const createSubRes = await app.request("/api/v1/calendar-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Override Feed",
        url: "https://calendar.example.com/overrides.ics",
        color: "#10b981",
      }),
    });
    expect(createSubRes.status).toBe(201);

    const eventsRes = await app.request(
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

    // Unique instance IDs across all returned events
    const ids = events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);

    const standupEvents = events.filter((e) => e.uid === "standup-uid@example.com");
    expect(standupEvents.map((e) => ({ title: e.title, startAt: e.startAt }))).toEqual([
      { title: "Daily Standup", startAt: "2026-11-24T14:00:00Z" },
      { title: "Daily Standup (Moved to 1pm)", startAt: "2026-11-25T18:00:00.000Z" },
      { title: "Daily Standup", startAt: "2026-11-27T14:00:00Z" },
    ]);
    // No phantom occurrence at 2026-11-25T14:00:00Z and no cancelled occurrence at 2026-11-26T14:00:00Z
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

    const { app, ready } = createInkadeApp({
      dbPath: ":memory:",
      localAutoAuth: true,
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(icsThisAndFuture, {
            status: 200,
            headers: { "Content-Type": "text/calendar" },
          }),
        ),
    });
    await ready;

    const createSubRes = await app.request("/api/v1/calendar-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Future Split Feed",
        url: "https://calendar.example.com/future.ics",
      }),
    });
    expect(createSubRes.status).toBe(201);

    const eventsRes = await app.request(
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
