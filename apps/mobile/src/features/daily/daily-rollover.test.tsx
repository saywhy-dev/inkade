import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTemplateId,
  asWorkspaceId,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
  todayLocalDateString,
  type DocumentRecord,
  type DocumentTemplate,
  type OutlineNode,
} from "@inkade/core";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { resolveMobileSyncDotStatus } from "./daily-helpers.ts";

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
});
