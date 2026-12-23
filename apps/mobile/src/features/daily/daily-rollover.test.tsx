import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asWorkflowStateId,
  asWorkspaceId,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
  todayLocalDateString,
  type DocumentRecord,
  type DocumentTemplate,
  type OutlineNode,
  type TaskRecord,
} from "@inkade/core";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { createMobileSeedState } from "../../test-utils/rn-mock-fixtures.ts";
import { appendDailyOriginBacklink, resolveMobileSyncDotStatus } from "./daily-helpers.ts";

let DailyScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DailyScreen = (await import("../../../app/(tabs)/daily.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const WS = asWorkspaceId("ws_main");
const SPC = asSpaceId("spc_inbox");
const FIXED_ISO = "2026-12-08T09:00:00.000Z";

function makeDailyDoc(id: string, date: string): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: WS,
    spaceId: SPC,
    kind: "outline",
    visibility: "user",
    title: date,
    slug: `daily-${date}`,
    dailyDate: date,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: ["daily"],
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    version: 1,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    trashedAt: null,
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
  };
}

function makeTodoNode(
  id: string,
  documentId: DocumentRecord["id"],
  content: string,
  checked: boolean,
): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: content,
    contentText: content,
    noteMarkdown: "",
    noteText: "",
    checked,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    deletedAt: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

describe("2A.1 Daily rollover, template banner, and helper contracts", () => {
  test("preserves resolveMobileSyncDotStatus export from daily-helpers.ts", () => {
    expect(resolveMobileSyncDotStatus({ isOnline: false, conflictCount: 0, isSyncingQueue: false })).toBe("offline");
    expect(resolveMobileSyncDotStatus({ isOnline: true, conflictCount: 1, isSyncingQueue: false })).toBe("conflicts");
    expect(resolveMobileSyncDotStatus({ isOnline: true, conflictCount: 0, isSyncingQueue: true })).toBe("syncing");
    expect(resolveMobileSyncDotStatus({ isOnline: true, conflictCount: 0, isSyncingQueue: false })).toBe("synced");
  });

  test("unites Today Focus and Yesterday incomplete rollover inside daily-focus-trough and rolls over via SDK mutation", async () => {
    const todayIso = todayLocalDateString();
    const yesterdayIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), -1),
    );
    const docToday = makeDailyDoc("doc_daily_today", todayIso);
    const docYesterday = makeDailyDoc("doc_daily_yesterday", yesterdayIso);
    const yOpen = makeTodoNode("nod_y_open", docYesterday.id, "Carry over uncompleted review", false);
    const yDone = makeTodoNode("nod_y_done", docYesterday.id, "Already completed yesterday", true);
    const todayNode = makeTodoNode("nod_t_1", docToday.id, "Today main note", false);

    const screen = await renderMobileScreen(<DailyScreen />, {
      seedData: {
        documents: [docToday, docYesterday],
        dailyNodesByDate: {
          [yesterdayIso]: [yOpen, yDone],
          [todayIso]: [todayNode],
        },
      },
    });
    activeScreen = screen;

    const trough = await screen.waitFor(() => screen.queryByTestId("daily-focus-trough"));
    const rollover = await screen.waitFor(() => screen.queryByTestId("daily-rollover-section"));
    expect(trough.contains(rollover)).toBe(true);
    expect(rollover.textContent).toContain("1");

    await screen.press(screen.getByTestId("daily-rollover-action-btn"));
    await screen.waitFor(() =>
      screen.requests.some((req) => req.path === "/api/v1/outline-nodes/rollover") ? true : null,
    );
    const rolloverReq = screen.requests.find((req) => req.path === "/api/v1/outline-nodes/rollover");
    expect(rolloverReq?.body).toEqual({
      fromDocumentId: docYesterday.id,
      toDocumentId: docToday.id,
    });
    await screen.waitFor(() =>
      (screen.seedState.dailyNodesByDate[todayIso] ?? []).some((n) =>
        n.contentText.includes("Carry over uncompleted review"),
      )
        ? true
        : null,
    );
    await screen.waitFor(() =>
      screen.queryByTestId("daily-rollover-section") === null ? true : null,
    );
  });

  test("shows template banner when daily page is empty and applies default outline template", async () => {
    const todayIso = todayLocalDateString();
    const docToday = makeDailyDoc("doc_daily_today", todayIso);
    const defaultTpl: DocumentTemplate = {
      id: asTemplateId("tpl_daily_1"),
      workspaceId: WS,
      kind: "outline",
      name: "Daily Startup",
      description: "",
      contentMarkdown: "## Morning Check-in",
      isDefaultDaily: true,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    };

    const screen = await renderMobileScreen(<DailyScreen />, {
      seedData: {
        documents: [docToday],
        dailyNodesByDate: { [todayIso]: [] },
        templates: [defaultTpl],
      },
    });
    activeScreen = screen;

    const banner = await screen.waitFor(() => screen.queryByTestId("daily-template-banner"));
    expect(banner.textContent).toContain("Daily Startup");

    await screen.press(screen.getByTestId("daily-template-banner-action"));
    await screen.waitFor(() =>
      screen.requests.some((req) => req.path === `/api/v1/templates/${defaultTpl.id}/apply`)
        ? true
        : null,
    );
    await screen.waitFor(() =>
      (screen.seedState.dailyNodesByDate[todayIso] ?? []).some((n) =>
        n.contentText.includes("Template morning check-in"),
      )
        ? true
        : null,
    );
  });

  test("appendDailyOriginBacklink appends [[YYYY-MM-DD]] once without duplication", () => {
    expect(appendDailyOriginBacklink("Buy milk", "2026-12-22")).toBe("Buy milk ([[2026-12-22]])");
    expect(appendDailyOriginBacklink("Buy milk ([[2026-12-22]])", "2026-12-22")).toBe(
      "Buy milk ([[2026-12-22]])",
    );
    expect(appendDailyOriginBacklink("Buy milk", null)).toBe("Buy milk");
  });

  test("renders yesterday unfinished original tasks separately from outline todos and schedules today without mutating dueDate", async () => {
    const todayIso = todayLocalDateString();
    const yesterdayIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), -1),
    );
    const dueIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), 5),
    );
    const docToday = makeDailyDoc("doc_daily_today", todayIso);
    const docYesterday = makeDailyDoc("doc_daily_yesterday", yesterdayIso);
    const yOpenNode = makeTodoNode("nod_y_open", docYesterday.id, "Yesterday outline todo", false);
    const yesterdayTask: TaskRecord = {
      id: asTaskId("tsk_mobile_yest"),
      workspaceId: WS,
      spaceId: SPC,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "IN-1",
      title: "Submit expense report",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("todo"),
      cancelRevertStatusId: null,
      priority: "p2",
      orderKey: "a0",
      dueDate: dueIso,
      dueTimeMin: 1020,
      scheduledDate: yesterdayIso,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "completion",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      properties: null,
      tags: [],
      version: 2,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    };

    const screen = await renderMobileScreen(<DailyScreen />, {
      seedData: {
        documents: [docToday, docYesterday],
        dailyNodesByDate: {
          [yesterdayIso]: [yOpenNode],
          [todayIso]: [],
        },
        tasks: [yesterdayTask],
      },
    });
    activeScreen = screen;

    const tasksBlock = await screen.waitFor(() => screen.queryByTestId("daily-rollover-tasks-block"));
    const outlineBlock = await screen.waitFor(() => screen.queryByTestId("daily-rollover-outline-block"));
    expect(tasksBlock.textContent).toContain("Submit expense report");
    expect(tasksBlock.textContent).toContain(yesterdayIso);
    expect(tasksBlock.textContent).toContain(dueIso);
    expect(outlineBlock.textContent).toContain("1");
    expect(outlineBlock.textContent).toContain(yesterdayIso);

    // No auto-clone or auto-reschedule before explicit user action
    const initialTaskCount = screen.seedState.tasks.length;
    const beforeTask = screen.seedState.tasks.find((item) => item.id === yesterdayTask.id);
    expect(beforeTask?.scheduledDate).toBe(yesterdayIso);
    expect(beforeTask?.dueDate).toBe(dueIso);
    expect(beforeTask?.dueTimeMin).toBe(1020);
    expect(
      screen.requests.filter((req) => req.path.startsWith("/api/v1/tasks") && req.method !== "GET"),
    ).toHaveLength(0);

    await screen.press(screen.getByTestId(`daily-rollover-task-schedule-${yesterdayTask.id}`));
    await screen.waitFor(() => {
      const updated = screen.seedState.tasks.find((item) => item.id === yesterdayTask.id);
      return updated?.scheduledDate === todayIso ? updated : null;
    });

    const afterTask = screen.seedState.tasks.find((item) => item.id === yesterdayTask.id);
    expect(afterTask?.scheduledDate).toBe(todayIso);
    expect(afterTask?.dueDate).toBe(dueIso);
    expect(afterTask?.dueTimeMin).toBe(1020);
    expect(screen.seedState.tasks).toHaveLength(initialTaskCount);
    expect(
      screen.requests.filter((req) => req.path === "/api/v1/tasks" && req.method === "POST"),
    ).toHaveLength(0);
    await screen.waitFor(() =>
      screen.queryByTestId("daily-rollover-tasks-block") === null ? true : null,
    );
  });

  test("keeps yesterday unfinished tasks visible for read-only users while disabling checkbox and schedule button", async () => {
    const todayIso = todayLocalDateString();
    const yesterdayIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), -1),
    );
    const docToday = makeDailyDoc("doc_daily_today", todayIso);
    const readonlyTask: TaskRecord = {
      id: asTaskId("tsk_ro_yest"),
      workspaceId: WS,
      spaceId: SPC,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "IN-9",
      title: "Read-only rollover check",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("todo"),
      cancelRevertStatusId: null,
      priority: "none",
      orderKey: "a0",
      dueDate: null,
      dueTimeMin: null,
      scheduledDate: yesterdayIso,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "completion",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      properties: null,
      tags: [],
      version: 1,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    };

    const baseWhoami = createMobileSeedState().whoami;
    const screen = await renderMobileScreen(<DailyScreen />, {
      seedData: {
        whoami: {
          ...baseWhoami,
          principalKind: "token",
          scope: {
            ...baseWhoami.scope,
            permission: "read",
            denyHardDelete: true,
          },
          effectiveSummary: {
            ...baseWhoami.effectiveSummary,
            permission: "read",
            denyHardDelete: true,
          },
        },
        documents: [docToday],
        dailyNodesByDate: { [todayIso]: [] },
        tasks: [readonlyTask],
      },
    });
    activeScreen = screen;

    const tasksBlock = await screen.waitFor(() => screen.queryByTestId("daily-rollover-tasks-block"));
    expect(tasksBlock.textContent).toContain("Read-only rollover check");

    const scheduleBtn = screen.getByTestId(`daily-rollover-task-schedule-${readonlyTask.id}`);
    expect(scheduleBtn.getAttribute("aria-disabled")).toBe("true");
  });

  test("EXT-8: keeps rollover banner visible and warns when origin backlink batch fails", async () => {
    const todayIso = todayLocalDateString();
    const yesterdayIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), -1),
    );
    const docToday = makeDailyDoc("doc_daily_today_ext8", todayIso);
    const docYesterday = makeDailyDoc("doc_daily_yest_ext8", yesterdayIso);
    const yOpen = makeTodoNode("nod_y_ext8", docYesterday.id, "Needs backlink", false);
    const { InkadeClient } = await import("@inkade/sdk");
    const { InkadeSdkProvider } = await import("@inkade/sdk/react");
    const { createMockInkadeFetch, createMobileSeedState } = await import(
      "../../test-utils/rn-mock-client.ts"
    );
    const { enUS } = await import("@inkade/i18n");
    const { useAppStore } = await import("../../store/app-store.ts");
    const baseSeed = createMobileSeedState({
      documents: [docToday, docYesterday],
      dailyNodesByDate: { [yesterdayIso]: [yOpen], [todayIso]: [] },
    });
    const baseFetch = createMockInkadeFetch(baseSeed);
    const failBatchFetch: typeof baseFetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      if (pathname === "/api/v1/outline-nodes/batch") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (
        pathname === `/api/v1/documents/${docYesterday.id}/nodes` ||
        pathname === `/api/v1/documents/${docYesterday.id}/outline-nodes`
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ nodes: [yOpen] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_ext8",
      preferJsonAttachmentUpload: true,
      fetch: failBatchFetch,
    });
    const origWarn = console.warn;
    console.warn = () => undefined;
    try {
      const screen = await renderMobileScreen(
        <InkadeSdkProvider client={client}>
          <DailyScreen />
        </InkadeSdkProvider>,
        {
          locale: "en-US",
          seedData: {
            documents: [docToday, docYesterday],
            dailyNodesByDate: { [yesterdayIso]: [yOpen], [todayIso]: [] },
          },
        },
      );
      activeScreen = screen;
      await screen.waitFor(() => screen.queryByTestId("daily-rollover-action-btn"));
      await screen.press(screen.getByTestId("daily-rollover-action-btn"));
      const expectedWarning = enUS.mobile.daily.rolloverBacklinkPartialWarning.replace(
        "{{count}}",
        "1",
      );
      await screen.waitFor(() =>
        useAppStore.getState().toasts.some((toast) => toast.message === expectedWarning) ? true : null,
      );
      expect(screen.queryByTestId("daily-rollover-section")).toBeTruthy();
    } finally {
      console.warn = origWarn;
    }
  });
});
