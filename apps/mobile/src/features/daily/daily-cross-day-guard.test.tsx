import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
  todayLocalDateString,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createMobileSeedState } from "../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { emitDailyQuickAppendOpen } from "./daily-quick-append-signal.ts";

let DailyScreen: React.ComponentType;
let DailyOutlineStream: typeof import("./DailyOutlineStream.tsx").DailyOutlineStream;
let DailyQuickAppendDock: typeof import("./DailyQuickAppendDock.tsx").DailyQuickAppendDock;
let DailyResurfacingStrip: typeof import("./DailyResurfacingStrip.tsx").DailyResurfacingStrip;
let useDailyTabState: typeof import("./useDailyTabState.ts").useDailyTabState;
let useTodayLocalIso: typeof import("../tasks/useTodayLocalIso.ts").useTodayLocalIso;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DailyScreen = (await import("../../../app/(tabs)/daily.tsx")).default;
  ({ DailyOutlineStream } = await import("./DailyOutlineStream.tsx"));
  ({ DailyQuickAppendDock } = await import("./DailyQuickAppendDock.tsx"));
  ({ DailyResurfacingStrip } = await import("./DailyResurfacingStrip.tsx"));
  ({ useDailyTabState } = await import("./useDailyTabState.ts"));
  ({ useTodayLocalIso } = await import("../tasks/useTodayLocalIso.ts"));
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

function makeNode(
  id: string,
  documentId: DocumentRecord["id"],
  content: string,
  checked: boolean | null = null,
  parentNodeId: OutlineNode["parentNodeId"] = null,
): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId,
    parentNodeId,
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

describe("3A.1 Daily cross-day guard, state reset, midnight refresh & write access", () => {
  test("switching Daily date while new date query is pending never renders or mutates previous day's document", async () => {
    const todayIso = todayLocalDateString();
    const yesterdayIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), -1),
    );
    const docToday = makeDailyDoc("doc_daily_today", todayIso);
    const docYesterday = makeDailyDoc("doc_daily_yesterday", yesterdayIso);
    const todayTodo = makeNode("nod_today_todo", docToday.id, "Today private todo", false);
    const yesterdayNote = makeNode("nod_yest_note", docYesterday.id, "Yesterday note", null);

    let releaseYesterdayFetch!: () => void;
    const yesterdayFetchGate = new Promise<void>((resolve) => {
      releaseYesterdayFetch = resolve;
    });
    const appendCalls: string[] = [];

    const mockClient = {
      getConnectionConfig: () => ({
        baseUrl: "https://mock.inkade.test",
        token: "tok_mock",
        workspaceId: WS,
      }),
      documents: {
        getDaily: async (date: string) => {
          if (date === yesterdayIso) {
            await yesterdayFetchGate;
            return { document: docYesterday, nodes: [yesterdayNote] };
          }
          return { document: docToday, nodes: [todayTodo] };
        },
        list: () => Promise.resolve({ documents: [docToday, docYesterday], total: 2, hasMore: false }),
      },
      spaces: { list: () => Promise.resolve([]) },
      templates: { list: () => Promise.resolve([]) },
      outlineNodes: {
        list: () => Promise.resolve([]),
        batch: (docId: string) => {
          appendCalls.push(docId);
          return Promise.resolve([]);
        },
      },
    } as unknown as InkadeClient;

    const customQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });

    let hookState!: ReturnType<typeof useDailyTabState>;
    function DailyPendingProbe(): React.ReactElement {
      hookState = useDailyTabState(undefined, { quickAppendEnabled: true });
      return (
        <>
          <DailyOutlineStream
            documentId={hookState.dailyDoc?.id}
            dailyDate={hookState.dailyDoc?.dailyDate ?? undefined}
            selectedDate={hookState.selectedDate}
            nodes={hookState.dailyNodes}
            isLoading={hookState.dailyLoading}
            canWrite={hookState.canWriteOutline}
            onOpenFullEdit={() => undefined}
            onOpenWikilink={() => undefined}
            onClickTag={() => undefined}
          />
          {hookState.quickAppendOpen && hookState.canQuickAppend ? (
            <DailyQuickAppendDock
              draftText={hookState.draftText}
              isViewingToday={hookState.isViewingToday}
              isPending={hookState.dailyAppendPending}
              isDailyLoading={hookState.dailyLoading}
              canAppend={hookState.canQuickAppend}
              keyboardHeight={0}
              appendBottomOffset={0}
              hapticsEnabled={false}
              onChangeDraftText={hookState.setDraftText}
              onSubmit={() => void hookState.handleQuickAppend()}
              onDismiss={hookState.closeQuickAppend}
            />
          ) : null}
        </>
      );
    }

    try {
      const screen = await renderMobileScreen(
        <QueryClientProvider client={customQueryClient}>
          <InkadeSdkProvider client={mockClient}>
            <DailyPendingProbe />
          </InkadeSdkProvider>
        </QueryClientProvider>,
      );
      activeScreen = screen;

      await screen.waitFor(() => screen.queryByText("Today private todo"));

      // Open QuickAppend and type an unsent draft on today's page before switching dates.
      act(() => {
        emitDailyQuickAppendOpen();
      });
      const input = (await screen.waitFor(() =>
        screen.queryByTestId("daily-quick-append-input"),
      )) as HTMLInputElement;
      await screen.changeText(input, "Draft belonging to today");
      expect(input.value).toBe("Draft belonging to today");

      // Switch to yesterday while yesterday's fetch is strictly pending.
      act(() => {
        hookState.setSelectedDate(yesterdayIso);
      });

      // Previous day's nodes and unsent QuickAppend dock/draft must NOT leak onto pending yesterday.
      expect(screen.queryByText("Today private todo")).toBeNull();
      expect(screen.queryByTestId("daily-quick-append-dock")).toBeNull();
      expect(hookState.dailyDoc).toBeUndefined();
      expect(hookState.dailyLoading).toBe(true);

      // Re-opening QuickAppend while yesterday is loading must block submit (no mutation sent to today).
      act(() => {
        emitDailyQuickAppendOpen();
      });
      const dockInputAfterSwitch = (await screen.waitFor(() =>
        screen.queryByTestId("daily-quick-append-input"),
      )) as HTMLInputElement;
      expect(dockInputAfterSwitch.value).toBe("");
      await screen.changeText(dockInputAfterSwitch, "Must wait for load");
      const saveBtn = screen.getByAriaLabel(enUS.mobile.common.save);
      expect((saveBtn as HTMLButtonElement).disabled).toBe(true);
      await screen.press(saveBtn);
      expect(appendCalls).toHaveLength(0);

      // Resolve yesterday's fetch and verify yesterday's actual document renders cleanly.
      releaseYesterdayFetch();
      await screen.waitFor(() => screen.queryByText("Yesterday note"));
      expect(screen.queryByText("Today private todo")).toBeNull();
    } finally {
      releaseYesterdayFetch();
    }
  });

  test("DailyOutlineStream refuses to display or toggle nodes when dailyDate mismatches selectedDate, and resets zoom focusRoot on date switch", async () => {
    const docA = makeDailyDoc("doc_a", "2026-12-08");
    const parentNode = makeNode("nod_parent", docA.id, "Parent section", null);
    const childTodo = makeNode("nod_child", docA.id, "Child task", false, parentNode.id);

    let setDate!: (next: string) => void;
    let setProps!: (next: { readonly date: string; readonly docDate: string; readonly loading: boolean }) => void;

    function OutlineHarness(): React.ReactElement {
      const [state, setState] = React.useState({
        date: "2026-12-08",
        docDate: "2026-12-08",
        loading: false,
      });
      setDate = (next) => setState((prev) => ({ ...prev, date: next }));
      setProps = setState;
      return (
        <DailyOutlineStream
          documentId={docA.id}
          dailyDate={state.docDate}
          selectedDate={state.date}
          nodes={[parentNode, childTodo]}
          isLoading={state.loading}
          onOpenFullEdit={() => undefined}
          onOpenWikilink={() => undefined}
          onClickTag={() => undefined}
        />
      );
    }

    const screen = await renderMobileScreen(<OutlineHarness />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByText("Parent section"));
    // Default read-only: tapping a parent bullet toggles collapse instead of opening full edit.
    const parentBullet = screen.getByTestId(`daily-outline-bullet-${parentNode.id}`);
    await screen.press(parentBullet);
    await screen.waitFor(() => screen.queryByText("Child task") === null);
    await screen.press(parentBullet);
    await screen.waitFor(() => screen.queryByText("Child task"));

    // Long-pressing a parent bullet zooms into its subtree -> sets focusRootId.
    await screen.longPress(parentBullet);
    await screen.waitFor(() =>
      screen.container.querySelector(`[aria-label="${enUS.mobile.common.back}"]`),
    );
    // Explicit zoom button also enters subtree focus without relying on hidden long-press.
    await screen.press(screen.container.querySelector(`[aria-label="${enUS.mobile.common.back}"]`)!);
    await screen.waitFor(() => screen.queryByTestId(`daily-outline-zoom-${parentNode.id}`));
    await screen.press(screen.getByTestId(`daily-outline-zoom-${parentNode.id}`));
    await screen.waitFor(() =>
      screen.container.querySelector(`[aria-label="${enUS.mobile.common.back}"]`),
    );

    // Simulate switching date while stale docDate from 2026-12-08 is still passed: nodes MUST NOT render.
    act(() => {
      setDate("2026-12-09");
    });
    expect(screen.queryByText("Child task")).toBeNull();
    expect(screen.container.querySelector(`[aria-label="${enUS.mobile.common.back}"]`)).toBeNull();

    // Switching back with matching date shows root view (focusRootId was reset on selectedDate change).
    act(() => {
      setProps({ date: "2026-12-08", docDate: "2026-12-08", loading: false });
    });
    await screen.waitFor(() => screen.queryByText("Parent section"));
    expect(screen.container.querySelector(`[aria-label="${enUS.mobile.common.back}"]`)).toBeNull();
  });

  test("DailyResurfacingStrip resets expanded/keep state on selectedDate switch and hides during loading", async () => {
    const todayIso = "2026-12-08";
    const docOld: DocumentRecord = {
      ...makeDailyDoc("doc_old", "2026-11-20"),
      title: "Resurfaced historical note",
      contentMarkdown: "Historical context",
      contentText: "Historical context",
      excerpt: "Historical context",
    };

    let setHarnessState!: (next: { readonly date: string; readonly loading: boolean }) => void;
    function StripHarness(): React.ReactElement {
      const [state, setState] = React.useState({ date: todayIso, loading: false });
      setHarnessState = setState;
      return (
        <DailyResurfacingStrip
          selectedDate={state.date}
          isLoading={state.loading}
          documentId={asDocumentId("doc_daily_today")}
          workspaceDocs={[docOld]}
          todayDate={todayIso}
          onOpenDocument={() => undefined}
        />
      );
    }

    const screen = await renderMobileScreen(<StripHarness />, { isOnline: false });
    activeScreen = screen;

    const toggle = await screen.waitFor(() => screen.queryByTestId("daily-resurfacing-toggle"));
    await screen.press(toggle);
    await screen.waitFor(() => screen.queryByTestId("daily-resurface-card-doc_old"));

    act(() => {
      setHarnessState({ date: "2026-12-07", loading: true });
    });
    expect(screen.queryByTestId("daily-resurfacing-strip")).toBeNull();

    act(() => {
      setHarnessState({ date: "2026-12-07", loading: false });
    });
    await screen.waitFor(() => screen.queryByTestId("daily-resurfacing-toggle"));
    expect(screen.queryByTestId("daily-resurface-card-doc_old")).toBeNull();
  });

  test("useTodayLocalIso refreshes automatically when AppState returns active across midnight", async () => {
    const rn = await import("react-native");
    let listener: ((state: string) => void) | null = null;
    const appStateObj = rn.AppState as unknown as {
      addEventListener: typeof rn.AppState.addEventListener;
    };
    const origAdd = appStateObj.addEventListener.bind(appStateObj);
    appStateObj.addEventListener =
      ((_event: string, cb: (state: string) => void) => {
        listener = cb;
        return { remove: () => { listener = null; } };
      }) as typeof rn.AppState.addEventListener;

    const realNow = Date;
    let fakeDay = 8;
    const FakeDate = class extends Date {
      constructor(...args: unknown[]) {
        if (args.length === 0) {
          super(2026, 11, fakeDay, 23, 59, 59);
        } else {
          super(...(args as [number, number, number]));
        }
      }
      static override now(): number {
        return new realNow(2026, 11, fakeDay, 23, 59, 59).getTime();
      }
    };
    globalThis.Date = FakeDate as DateConstructor;

    let latestToday = "";
    function ClockProbe(): React.ReactElement | null {
      latestToday = useTodayLocalIso();
      return null;
    }

    try {
      const screen = await renderMobileScreen(<ClockProbe />);
      activeScreen = screen;
      expect(latestToday).toBe("2026-12-08");

      fakeDay = 9;
      act(() => {
        listener?.("active");
      });
      await screen.waitFor(() => (latestToday === "2026-12-09" ? true : null));
      expect(latestToday).toBe("2026-12-09");
    } finally {
      globalThis.Date = realNow;
      appStateObj.addEventListener = origAdd;
    }
  });

  test("useTodayLocalIso re-arms midnight timer when an early timer wakeup fires before date rolls over", async () => {
    const realNow = Date;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let fakeHour = 23;
    let fakeMin = 59;
    let fakeSec = 50;
    let fakeDay = 8;
    const scheduledCallbacks: Array<() => void> = [];

    const FakeDate = class extends Date {
      constructor(...args: unknown[]) {
        if (args.length === 0) {
          super(2026, 11, fakeDay, fakeHour, fakeMin, fakeSec);
        } else {
          super(...(args as [number, number, number]));
        }
      }
      static override now(): number {
        return new realNow(2026, 11, fakeDay, fakeHour, fakeMin, fakeSec).getTime();
      }
    };
    globalThis.Date = FakeDate as DateConstructor;
    globalThis.setTimeout = ((cb: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof cb === "function" && typeof delay === "number" && delay >= 500) {
        scheduledCallbacks.push(() => {
          Reflect.apply(cb, undefined, args);
        });
        return scheduledCallbacks.length as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(cb, delay, ...args);
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
      if (typeof id === "number" && id <= scheduledCallbacks.length) return;
      realClearTimeout(id);
    }) as typeof clearTimeout;

    let latestToday = "";
    function TimerProbe(): React.ReactElement | null {
      latestToday = useTodayLocalIso();
      return null;
    }

    try {
      const screen = await renderMobileScreen(<TimerProbe />);
      activeScreen = screen;
      expect(latestToday).toBe("2026-12-08");
      expect(scheduledCallbacks.length).toBeGreaterThanOrEqual(1);

      // Simulate early wake still on 2026-12-08 23:59:59 -> must schedule a follow-up timer
      const beforeCount = scheduledCallbacks.length;
      fakeSec = 59;
      act(() => {
        scheduledCallbacks[scheduledCallbacks.length - 1]?.();
      });
      expect(latestToday).toBe("2026-12-08");
      expect(scheduledCallbacks.length).toBeGreaterThan(beforeCount);

      // Advance past midnight and fire the re-armed timer -> must flip to 2026-12-09
      fakeDay = 9;
      fakeHour = 0;
      fakeMin = 0;
      fakeSec = 1;
      act(() => {
        scheduledCallbacks[scheduledCallbacks.length - 1]?.();
      });
      expect(latestToday).toBe("2026-12-09");
    } finally {
      globalThis.Date = realNow;
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }
  });

  test("read-only scope blocks Daily QuickAppend, outline todo toggle, focus task toggle, and rollover", async () => {
    const baseSeed = createMobileSeedState();
    const todayIso = todayLocalDateString();
    const yesterdayIso = formatLocalIsoDate(
      shiftLocalCalendarDate(parseIsoToLocalCalendarDate(todayIso), -1),
    );
    const docToday = makeDailyDoc("doc_daily_today", todayIso);
    const docYesterday = makeDailyDoc("doc_daily_yesterday", yesterdayIso);
    const yOpen = makeNode("nod_y_open", docYesterday.id, "Yesterday open todo", false);
    const todayTodo = makeNode("nod_t_todo", docToday.id, "Today outline todo", false);

    const screen = await renderMobileScreen(<DailyScreen />, {
      seedData: {
        documents: [docToday, docYesterday],
        dailyNodesByDate: {
          [todayIso]: [todayTodo],
          [yesterdayIso]: [yOpen],
        },
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "read" },
          effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" },
        },
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByText("Today outline todo"));
    expect(screen.queryByTestId("daily-rollover-section")).toBeNull();

    // Emitting quick append signal cannot open dock when read-only.
    act(() => {
      emitDailyQuickAppendOpen();
    });
    expect(screen.queryByTestId("daily-quick-append-dock")).toBeNull();

    // Outline todo checkbox & focus task checkbox are disabled and produce no mutations.
    const outlineCheckbox = screen.getByAriaLabel(enUS.outline.todoMarkCompleteAria);
    expect(
      (outlineCheckbox as HTMLButtonElement).disabled ||
        outlineCheckbox.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    await screen.press(outlineCheckbox);

    const focusCheckbox = screen.getByAriaLabel(/Ship mobile component test suite/);
    expect(focusCheckbox.getAttribute("aria-disabled")).toBe("true");
    await screen.press(focusCheckbox);

    expect(
      screen.requests.filter((req) => req.method === "POST" || req.method === "PATCH"),
    ).toHaveLength(0);
  });
});
