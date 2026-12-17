import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  shiftIsoCalendarDate,
  todayLocalDateString,
  type DocumentRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { emitDailyQuickAppendOpen } from "../../src/features/daily/daily-quick-append-signal.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { emitMockKeyboardEvent } from "../../src/test-utils/rn-mock-host-env.ts";
import {
  ensureRnModuleMocks,
} from "../../src/test-utils/rn-module-mocks.ts";
import { createMobileSeedState } from "../../src/test-utils/rn-mock-fixtures.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

let ConnectScreen: React.ComponentType;
let NativeDailyTabScreen: React.ComponentType;
let InboxTabScreen: React.ComponentType;
let LibraryTabScreen: React.ComponentType;
let NativeThreadsScreen: React.ComponentType;
let LegacyTasksRedirectScreen: React.ComponentType;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ConnectScreen = (await import("../connect.tsx")).default;
  NativeDailyTabScreen = (await import("../(tabs)/daily.tsx")).default;
  InboxTabScreen = (await import("../(tabs)/inbox.tsx")).default;
  LibraryTabScreen = (await import("../(tabs)/library.tsx")).default;
  NativeThreadsScreen = (await import("../threads.tsx")).default;
  LegacyTasksRedirectScreen = (await import("../tasks.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Mobile native screens — Connect & Primary Tabs (5/11)", () => {
  test("1. ConnectScreen renders server URL + token inputs, validates missing token, and connects", async () => {
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    const urlInput = screen.getByPlaceholder(enUS.mobile.connect.serverUrlPlaceholder);
    const tokenInput = screen.getByPlaceholder(enUS.mobile.connect.tokenPlaceholder);
    expect(urlInput.value).toBe("http://127.0.0.1:3456");
    expect(screen.getByTestId("connect-auth-mode-segmented")).toBeTruthy();

    const connectBtn = screen.getByText(enUS.mobile.connect.connectButton).closest("button");
    expect(connectBtn).not.toBeNull();
    await screen.press(connectBtn!);

    await screen.waitFor(() => screen.queryByText(enUS.mobile.connect.missingToken));
    expect(screen.requests.some((r) => r.path === "/api/v1/whoami")).toBe(false);

    await screen.changeText(urlInput, "https://mock.inkade.test");
    await screen.changeText(tokenInput, "tok_live_verified");
    await screen.press(connectBtn!);

    await screen.waitFor(() => useAppStore.getState().connection.status === "connected");
    expect(screen.requests.some((r) => r.path === "/api/v1/health")).toBe(true);
    expect(screen.requests.some((r) => r.path === "/api/v1/whoami")).toBe(true);
    expect(
      screen.routerCalls.some((c) => c.method === "replace" && c.target === "/(tabs)/daily"),
    ).toBe(true);
  });

  test("2. NativeDailyTabScreen hides the quick append dock at rest, expands it on the FAB signal, and restores the single dock after sending", async () => {
    const screen = await renderMobileScreen(<NativeDailyTabScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite"));
    expect(screen.getByText(enUS.mobile.daily.today)).toBeTruthy();
    expect(screen.getByTestId("daily-focus-progress-ring")).toBeTruthy();
    expect(screen.getByTestId("daily-resurfacing-strip")).toBeTruthy();

    // Rest state hides the second-layer quick append dock and its full-capture shortcut.
    expect(screen.queryByTestId("daily-quick-append-dock")).toBeNull();
    expect(screen.queryByTestId("daily-open-full-capture-btn")).toBeNull();
    expect(
      screen.document.querySelector(`[placeholder="${enUS.mobile.daily.quickAppendPlaceholder}"]`),
    ).toBeNull();

    // 7-day strip renders 7 date selector buttons inside the week strip region.
    const weekStrip = screen.getByAriaLabel(enUS.daily.weekStripAria);
    expect(weekStrip.querySelectorAll("button").length).toBe(7);

    // Another screen raising the keyboard must not mount the dock: only the FAB signal does.
    await act(async () => {
      emitMockKeyboardEvent("keyboardWillShow");
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    expect(screen.queryByTestId("daily-quick-append-dock")).toBeNull();
    expect(
      screen.document.querySelector(`[placeholder="${enUS.mobile.daily.quickAppendPlaceholder}"]`),
    ).toBeNull();
    await act(async () => {
      emitMockKeyboardEvent("keyboardWillHide");
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });

    // Pressing the floating + emits the quick append open signal.
    await act(async () => {
      emitDailyQuickAppendOpen();
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    const appendDock = await screen.waitFor(() => screen.queryByTestId("daily-quick-append-dock"));
    expect(appendDock).toBeTruthy();
    expect(screen.getByTestId("daily-open-full-capture-btn")).toBeTruthy();

    // Quick append interaction clears input, appends optimistically, and enqueues daily.append.
    const appendInput = screen.getByPlaceholder(enUS.mobile.daily.quickAppendPlaceholder);
    await screen.changeText(appendInput, "Follow up with mobile QA");
    const saveBtn = screen.getByAriaLabel(enUS.mobile.common.save);
    await screen.press(saveBtn);

    await screen.waitFor(() => screen.queryByText("Follow up with mobile QA"));
    await screen.waitFor(() => screen.queryByTestId("daily-quick-append-dock") === null);
    expect(appendInput.value).toBe("");
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "daily.append") ||
        screen.requests.some((r) => r.path === "/api/v1/sync/push"),
    ).toBe(true);
  });

  test("2b. quick append dock dismisses itself without submitting and never stacks over the jump-today pill", async () => {
    const yesterday = shiftIsoCalendarDate(todayLocalDateString(), -1) ?? todayLocalDateString();
    const screen = await renderMobileScreen(<NativeDailyTabScreen />, {
      routeParams: { date: yesterday },
    });
    activeScreen = screen;

    expect(screen.getByTestId("daily-jump-today-pill")).toBeTruthy();

    await act(async () => {
      emitDailyQuickAppendOpen();
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    await screen.waitFor(() => screen.queryByTestId("daily-quick-append-dock"));
    expect(screen.queryByTestId("daily-jump-today-pill")).toBeNull();

    await screen.changeText(
      screen.getByPlaceholder(enUS.mobile.daily.quickAppendDayPlaceholder),
      "Unsaved thought",
    );
    await screen.press(screen.getByTestId("daily-quick-append-dismiss-btn"));

    await screen.waitFor(() => screen.queryByTestId("daily-quick-append-dock") === null);
    expect(screen.getByTestId("daily-jump-today-pill")).toBeTruthy();
    expect(screen.requests.some((r) => r.path === "/api/v1/sync/push" && JSON.stringify(r.body).includes("Unsaved thought"))).toBe(false);
  });

  test("3. InboxTabScreen renders unified 4-segment triage (pending/clips/snoozed/sync) and archives via triage dock", async () => {
    const screen = await renderMobileScreen(<InboxTabScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("inbox-header")).toBeTruthy();
    expect(screen.getByTestId("inbox-segmented-control")).toBeTruthy();
    expect(screen.getByTestId("inbox-seg-pending")).toBeTruthy();
    expect(screen.getByTestId("inbox-seg-clips")).toBeTruthy();
    expect(screen.getByTestId("inbox-seg-snoozed")).toBeTruthy();
    expect(screen.getByTestId("inbox-seg-sync")).toBeTruthy();

    // Default "pending" segment surfaces seeded pending ADE approval item.
    const approvalRow = await screen.waitFor(() =>
      screen.queryByTestId("inbox-approval-thr_approval_1"),
    );
    expect(approvalRow).toBeTruthy();

    // Switch across snoozed -> sync -> clips.
    await screen.press(screen.getByTestId("inbox-seg-snoozed"));
    await screen.waitFor(() => screen.queryByTestId("inbox-approval-thr_approval_1") === null);

    await screen.press(screen.getByTestId("inbox-seg-clips"));
    const clipRow = await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1"));
    expect(clipRow.textContent).toContain("React Native Performance Deep Dive");

    // Switch filter buckets: Sync panel -> Clips.
    await screen.press(screen.getByTestId("inbox-seg-sync"));
    await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1") === null);

    await screen.press(screen.getByTestId("inbox-seg-clips"));
    await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1"));

    // Open ClipReaderSheet and trigger Archive triage interaction.
    await screen.press(screen.getByTestId("inbox-row-doc_clip_1"));
    const archiveBtn = await screen.waitFor(() => screen.queryByTestId("clip-reader-archive-btn"));
    expect(screen.getByTestId("clip-reader-triage-dock")).toBeTruthy();
    await screen.press(archiveBtn);

    await screen.waitFor(() => screen.queryByText(enUS.mobile.inbox.archivedUndo));
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "object.patch" && m.op.entityType === "document") ||
        screen.requests.some((r) => r.path === "/api/v1/sync/push"),
    ).toBe(true);
  });

  test("4. LibraryTabScreen renders spaces & docs, paginates via onEndReached, and switches to Highlights & Trash", async () => {
    const baseSeed = createMobileSeedState();
    const extraPageTwoDoc: DocumentRecord = {
      id: asDocumentId("doc_page_two"),
      workspaceId: asWorkspaceId("ws_main"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      visibility: "user",
      title: "Page Two Deep Reference",
      slug: "page-two-deep-reference",
      dailyDate: null,
      contentMarkdown: "Loaded lazily on second page.",
      contentText: "Loaded lazily on second page.",
      excerpt: "Loaded lazily on second page.",
      tags: ["mobile"],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-11-10T08:00:00.000Z",
      updatedAt: "2026-11-10T08:00:00.000Z",
    };

    const screen = await renderMobileScreen(<LibraryTabScreen />, {
      seedData: {
        documents: [...baseSeed.documents, extraPageTwoDoc],
        documentPageSize: 2,
      },
    });
    activeScreen = screen;

    expect(screen.getByTestId("library-header")).toBeTruthy();
    expect(screen.getByTestId("library-seg-documents")).toBeTruthy();
    expect(screen.getByTestId("library-seg-projects")).toBeTruthy();
    expect(screen.getByTestId("library-seg-highlights")).toBeTruthy();
    expect(screen.getByTestId("library-seg-trash")).toBeTruthy();
    expect(screen.queryByTestId("library-seg-tasks")).toBeNull();
    await screen.waitFor(() => screen.queryByTestId("library-space-spc_research"));
    await screen.waitFor(() => screen.queryByText("Mobile Architecture Blueprint"));
    expect(screen.queryByText("Page Two Deep Reference")).toBeNull();

    // Trigger infinite pagination callback (`onEndReached`).
    await screen.press(screen.getByTestId("legend-list-end-reached"));
    await screen.waitFor(() => screen.queryByText("Page Two Deep Reference"));
    expect(
      screen.requests.some((r) => r.path === "/api/v1/documents" && r.search.includes("offset=2")),
    ).toBe(true);

    // Switch to Projects view.
    await screen.press(screen.getByTestId("library-seg-projects"));
    await screen.waitFor(() => screen.queryByText("Enterprise Mobile Kernel"));

    // Switch to Highlights view.
    await screen.press(screen.getByTestId("library-seg-highlights"));
    await screen.waitFor(() =>
      screen.queryByText("Offline-first sync preserves every user edit."),
    );

    // Switch to Trash view.
    await screen.press(screen.getByTestId("library-seg-trash"));
    await screen.waitFor(() => screen.queryByText("Archived Legacy Draft"));
  });

  test("4b. Library trash ignores the space chip hidden by LibraryFilterBar", async () => {
    const screen = await renderMobileScreen(<LibraryTabScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("library-space-spc_inbox"));
    expect(screen.getByTestId("library-space-filter-bar")).toBeTruthy();
    await screen.press(screen.getByTestId("library-space-spc_inbox"));
    await screen.waitFor(
      () => screen.getByTestId("library-space-spc_inbox").getAttribute("aria-selected") === "true",
    );

    await screen.press(screen.getByTestId("library-seg-trash"));
    await screen.waitFor(() => screen.queryByTestId("library-space-filter-bar") === null);
    // The trashed Research doc must remain visible even though Inbox is still the selected space.
    await screen.waitFor(() => screen.queryByText("Archived Legacy Draft"));
    expect(screen.queryByText("Trash is empty")).toBeNull();
  });

  test("5. NativeThreadsScreen renders seeded ADE bindings, filters by status, and opens ThreadDetailSheet", async () => {
    const screen = await renderMobileScreen(<NativeThreadsScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("threads-header")).toBeTruthy();
    expect(screen.getByTestId("threads-segmented-control")).toBeTruthy();

    await screen.waitFor(() => screen.queryByTestId("thread-card-thr_approval_1"));
    expect(screen.getByTestId("thread-card-thr_running_1")).toBeTruthy();
    expect(screen.getByText("Refactor Mobile Sync Controller")).toBeTruthy();

    // Filter to Running only -> hides waiting-approval thread.
    await screen.press(screen.getByTestId("threads-seg-running"));
    await screen.waitFor(() => screen.queryByTestId("thread-card-thr_approval_1") === null);
    expect(screen.getByTestId("thread-card-thr_running_1")).toBeTruthy();

    // Filter to Waiting/Approval -> shows approval-gated thread and opens detail sheet on tap.
    await screen.press(screen.getByTestId("threads-seg-waiting"));
    const approvalCard = await screen.waitFor(() =>
      screen.queryByTestId("thread-card-thr_approval_1"),
    );
    expect(screen.queryByTestId("thread-card-thr_running_1")).toBeNull();

    await screen.press(approvalCard);
    await screen.waitFor(() =>
      screen.queryByText("Ready to update transport retries after approval."),
    );
    expect(screen.getByText("Patch transport retries")).toBeTruthy();
    expect(screen.getByText(enUS.threads.runtimeDetails)).toBeTruthy();
  });

  test("6. Legacy /tasks route redirects into /(tabs)/tasks while preserving deep-link params", async () => {
    const screen = await renderMobileScreen(<LegacyTasksRedirectScreen />, {
      routeParams: { taskId: "tsk_legacy_1", projectId: "prj_legacy_2" },
    });
    activeScreen = screen;
    const redirect = await screen.waitFor(() =>
      screen.queryByTestId("expo-router-redirect"),
    );
    expect(redirect.getAttribute("data-href")).toBe(
      "/(tabs)/tasks?projectId=prj_legacy_2&taskId=tsk_legacy_1",
    );
  });

  test("7. Library legacy ?view=tasks redirects to /(tabs)/tasks without mounting NativeTasksList", async () => {
    const screen = await renderMobileScreen(<LibraryTabScreen />, {
      routeParams: { view: "tasks" },
      routeLocation: { pathname: "/(tabs)/library", segmentList: ["(tabs)", "library"] },
    });
    activeScreen = screen;

    await screen.waitFor(() =>
      screen.routerCalls.some((call) => call.method === "replace" && call.target === "/(tabs)/tasks"),
    );
    expect(screen.queryByTestId("tasks-list")).toBeNull();
    expect(screen.queryByTestId("tasks-project-filter-bar")).toBeNull();
  });
});
