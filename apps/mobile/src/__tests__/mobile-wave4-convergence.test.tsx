import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type TaskRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { useAppStore } from "../store/app-store.ts";
import { createMobileSeedState } from "../test-utils/rn-mock-client.ts";
import { emitMockKeyboardEvent } from "../test-utils/rn-mock-host-env.ts";
import {
  ensureRnModuleMocks,
  flushPendingMockModalExits,
  setMockModalDelayedExit,
  setMockReduceMotion,
  setMockRouteParams,
  setMockWindowMetrics,
} from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import { buildMobileTheme, type SurfacePreference } from "../theme/tokens.ts";

let Modal: typeof import("react-native").Modal;
let primitives: typeof import("../components/native/index.ts");
let primitiveHelpers: typeof import("../components/native/native-primitive-helpers.ts");
let ProjectDetailRouteScreen: React.ComponentType;
let TasksScreen: React.ComponentType;
let NativeProjectsList: typeof import("../features/projects/NativeProjectsList.tsx").NativeProjectsList;
let LibraryDocumentsList: typeof import("../features/library/LibraryDocumentsList.tsx").LibraryDocumentsList;
let InboxTriageList: typeof import("../features/inbox/InboxTriageList.tsx").InboxTriageList;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ Modal } = await import("react-native"));
  primitives = await import("../components/native/index.ts");
  primitiveHelpers = await import("../components/native/native-primitive-helpers.ts");
  ProjectDetailRouteScreen = (await import("../../app/project/[projectId].tsx")).default;
  TasksScreen = (await import("../../app/(tabs)/tasks.tsx")).default;
  ({ NativeProjectsList } = await import("../features/projects/NativeProjectsList.tsx"));
  ({ LibraryDocumentsList } = await import("../features/library/LibraryDocumentsList.tsx"));
  ({ InboxTriageList } = await import("../features/inbox/InboxTriageList.tsx"));
});

afterEach(async () => {
  setMockModalDelayedExit(false);
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function buildWave4Task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId(id),
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_inbox"),
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "W4-1",
    orderKey: "0001",
    title: `Wave 4 Task ${id}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId("wst_todo"),
    cancelRevertStatusId: null,
    priority: "none",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: [],
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    createdAt: "2026-12-08T00:00:00.000Z",
    updatedAt: "2026-12-08T00:00:00.000Z",
    ...overrides,
  };
}

function parseRgbChannels(color: string): readonly [number, number, number, number] {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const clean = trimmed.slice(1);
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return [r, g, b, 1];
  }
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    trimmed,
  );
  if (!match) {
    throw new Error(`Unsupported color format in WCAG contrast test: ${color}`);
  }
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] === undefined ? 1 : Number(match[4]),
  ];
}

function compositeOver(fgColor: string, bgColor: string): readonly [number, number, number] {
  const [fr, fg, fb, fa] = parseRgbChannels(fgColor);
  const [br, bg, bb] = parseRgbChannels(bgColor);
  return [
    fr * fa + br * (1 - fa),
    fg * fa + bg * (1 - fa),
    fb * fa + bb * (1 - fa),
  ];
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const channels = rgb.map((raw) => {
    const c = raw / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(
  fgHex: string,
  subtleBgRgba: string,
  backingSurfaceHex: string,
): number {
  const compositedBg = compositeOver(subtleBgRgba, backingSurfaceHex);
  const [fr, fg, fb] = parseRgbChannels(fgHex);
  const l1 = relativeLuminance([fr, fg, fb]);
  const l2 = relativeLuminance(compositedBg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("Wave 4 Primitives, Modal/Keyboard Ergonomics & Governance Convergence", () => {
  test("rn-mock-primitives delayed-exit Modal keeps exiting node mounted until flushPendingMockModalExits", async () => {
    let dismissCount = 0;
    let setVisible!: (next: boolean) => void;

    function StandaloneModalHarness(): React.ReactElement {
      const [visible, updateVisible] = React.useState(true);
      setVisible = updateVisible;
      return (
        <Modal
          visible={visible}
          onDismiss={() => {
            dismissCount += 1;
          }}
        >
          <primitives.MobileButton
            testID="close-standalone-modal"
            label="Close"
            onPress={() => updateVisible(false)}
          />
        </Modal>
      );
    }

    const screen = await renderMobileScreen(<StandaloneModalHarness />, {
      delayedModalExit: true,
    });
    activeScreen = screen;

    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
    act(() => {
      setVisible(false);
    });
    const exitingModal = screen.container.querySelector('[data-rn-modal="true"]');
    expect(exitingModal).not.toBeNull();
    expect(exitingModal?.getAttribute("data-rn-modal-exiting")).toBe("true");
    expect(dismissCount).toBe(0);

    act(() => {
      flushPendingMockModalExits();
    });
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(0);
    expect(dismissCount).toBe(1);
  });

  test("enforces single-Modal invariant across ProjectFormSheet -> ConfirmActionSheet during delayed exit (M-P1-43)", async () => {
    const seed = createMobileSeedState();
    const screen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      reduceMotion: false,
      delayedModalExit: true,
      seedData: {
        whoami: {
          ...seed.whoami,
          scope: { ...seed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...seed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
    });
    activeScreen = screen;

    await screen.press(await screen.waitFor(() => screen.queryByTestId("project-edit-btn")));
    const deleteBtn = await screen.waitFor(() => screen.queryByTestId("project-form-delete-btn"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

    await screen.press(deleteBtn);
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]').length).toBeLessThanOrEqual(1);
    expect(screen.queryByTestId("project-delete-confirm-sheet")).toBeNull();

    act(() => {
      flushPendingMockModalExits();
    });
    await screen.waitFor(() => screen.queryByTestId("project-delete-confirm-sheet"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
    expect(screen.queryByTestId("project-form-sheet")).toBeNull();

    await screen.press(screen.getByTestId("project-delete-confirm-btn"));
    await screen.waitFor(() =>
      screen.requests.some((r) => r.method === "DELETE" && r.path === "/api/v1/projects/prj_mobile"),
    );
  });

  test("enforces single-Modal invariant across AgendaQuickSheet -> TaskDetailSheet and TaskDetailStateSheet -> TaskDetailSheet using harness delayed exit (M-P1-43)", async () => {
    const today = todayLocalDateString();
    const scheduledTask = buildWave4Task("tsk_w4_ag", {
      title: "W4 Agenda Serial Task",
      scheduledDate: today,
      scheduledStartMin: 11 * 60,
      durationMin: 45,
    });

    // 1) MobileAgendaQuickSheet -> TaskDetailSheet
    const agendaScreen = await renderMobileScreen(<TasksScreen />, {
      seedData: { tasks: [scheduledTask] },
      seedReplicaTasks: [scheduledTask],
      isOnline: false,
      reduceMotion: false,
      delayedModalExit: true,
    });
    activeScreen = agendaScreen;

    await agendaScreen.press(agendaScreen.getByTestId("tasks-mode-agenda"));
    const block = await agendaScreen.waitFor(() =>
      agendaScreen.queryByTestId("agenda-task-block-tsk_w4_ag"),
    );
    await agendaScreen.longPress(block);
    await agendaScreen.waitFor(() => agendaScreen.queryByTestId("agenda-quick-sheet"));
    expect(agendaScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

    await agendaScreen.press(agendaScreen.getByText(enUS.mobile.agenda.openDetails));
    expect(agendaScreen.container.querySelectorAll('[data-rn-modal="true"]').length).toBeLessThanOrEqual(1);
    expect(agendaScreen.queryByTestId("task-detail-sheet")).toBeNull();

    act(() => {
      flushPendingMockModalExits();
    });
    const detail = await agendaScreen.waitFor(() => agendaScreen.queryByTestId("task-detail-sheet"));
    expect(detail.textContent).toContain("W4 Agenda Serial Task");
    expect(agendaScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
    await agendaScreen.unmount();
    activeScreen = null;

    // 2) TaskDetailStateSheet -> TaskDetailSheet
    const page1Tasks = Array.from({ length: 205 }, (_, i) =>
      buildWave4Task(`tsk_w4_p1_${i + 1}`, { sequenceNumber: i + 1 }),
    );
    const deepLinkTarget = buildWave4Task("tsk_w4_deep", {
      sequenceNumber: 206,
      title: "W4 Serial Deep Detail Task",
    });

    setMockRouteParams({ taskId: deepLinkTarget.id });
    const deepScreen = await renderMobileScreen(<TasksScreen />, {
      routeParams: { taskId: deepLinkTarget.id },
      seedData: { tasks: [...page1Tasks, deepLinkTarget], taskDetailDelayMs: 60 },
      reduceMotion: false,
      delayedModalExit: true,
    });
    activeScreen = deepScreen;

    await deepScreen.waitFor(() => deepScreen.queryByTestId("task-detail-state-loading"));
    expect(deepScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

    // Wait past server delay for TaskDetailStateSheet to close into exit hold without mounting TaskDetailSheet concurrently.
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(deepScreen.container.querySelectorAll('[data-rn-modal="true"]').length).toBeLessThanOrEqual(1);
    expect(deepScreen.queryByTestId("task-detail-sheet")).toBeNull();

    act(() => {
      flushPendingMockModalExits();
    });
    await deepScreen.waitFor(() => deepScreen.queryByTestId("task-detail-sheet"));
    expect(deepScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
    expect(deepScreen.queryByTestId("task-detail-state-sheet")).toBeNull();
  });

  test("ConfirmActionSheet pins action buttons in footer, scrolls body, and expands maxHeight with fontScale (M-P1-41)", async () => {
    const standardCompact = primitiveHelpers.resolveBottomSheetMaxHeight({
      windowHeight: 680,
      detent: "compact",
      fontScale: 1,
    });
    const scaledCompact = primitiveHelpers.resolveBottomSheetMaxHeight({
      windowHeight: 680,
      detent: "compact",
      fontScale: 2.0,
    });
    expect(scaledCompact).toBeGreaterThan(standardCompact);
    expect(scaledCompact).toBeLessThanOrEqual(Math.round(680 * 0.92));

    const screen = await renderMobileScreen(
      <primitives.ConfirmActionSheet
        visible
        tone="destructive"
        title="Delete workspace item?"
        description="Long irreversible confirmation description body for high fontScale verification."
        errorMessage="Delete rejected by server policy."
        confirmLabel="Confirm Delete"
        testID="w4-confirm-sheet"
        confirmTestID="w4-confirm-btn"
        cancelTestID="w4-cancel-btn"
        onConfirm={() => undefined}
        onClose={() => undefined}
      />,
      {
        windowMetrics: { fontScale: 2.0, width: 320, height: 680 },
      },
    );
    activeScreen = screen;

    const sheet = await screen.waitFor(() => screen.queryByTestId("w4-confirm-sheet"));
    const sheetStyle = JSON.parse(sheet.getAttribute("data-style") ?? "{}") as { maxHeight?: number };
    expect(sheetStyle.maxHeight).toBe(scaledCompact);

    // Body content sits in scrollable body while confirm & cancel buttons stay pinned in footer outside scroll body.
    const errorEl = screen.getByText("Delete rejected by server policy.");
    expect(errorEl.getAttribute("aria-live")).toBe("polite");
    expect(errorEl.getAttribute("data-max-font-size-multiplier")).not.toBeNull();

    const confirmBtn = screen.getByTestId("w4-confirm-btn");
    const cancelBtn = screen.getByTestId("w4-cancel-btn");
    expect(confirmBtn).toBeTruthy();
    expect(cancelBtn).toBeTruthy();
    // Pinned buttons are outside the ScrollView sibling holding the description.
    const descEl = screen.getByText(/Long irreversible confirmation/);
    const bodyScrollView = descEl.parentElement?.parentElement;
    expect(bodyScrollView?.contains(confirmBtn)).toBe(false);

    // Reactive fontScale change updates maxHeight cleanly without remounting.
    act(() => {
      setMockWindowMetrics({ fontScale: 1.0 });
    });
    const updatedStyle = JSON.parse(sheet.getAttribute("data-style") ?? "{}") as { maxHeight?: number };
    expect(updatedStyle.maxHeight).toBe(standardCompact);
  });

  test("ToastHost insideModal stays inside KeyboardAvoidingView and clears footer and keyboard (M-P1-42, MA7-14/19)", async () => {
    const rn = await import("react-native");
    const origOs = rn.Platform.OS;
    (rn.Platform as { OS: string }).OS = "android";
    try {
      setMockReduceMotion(false);
      const screen = await renderMobileScreen(
        <primitives.MobileBottomSheet
          visible
          title="Sheet with footer"
          testID="w4-toast-modal"
          onClose={() => undefined}
          footer={
            <primitives.MobileButton
              testID="w4-footer-save"
              label="Save"
              onPress={() => undefined}
            />
          }
        >
          <primitives.MobileInput
            testID="w4-modal-input"
            value="Draft"
            onChangeText={() => undefined}
          />
        </primitives.MobileBottomSheet>,
      );
      activeScreen = screen;

      await screen.waitFor(() => screen.queryByTestId("w4-toast-modal"));
      act(() => {
        emitMockKeyboardEvent("keyboardDidShow", {
          endCoordinates: { height: 280, screenX: 0, screenY: 564 },
        });
        useAppStore.getState().showToast({ message: "Save failed inside modal", tone: "error" });
      });

      const toastCards = screen.getAllByTestId("global-toast-card");
      expect(toastCards).toHaveLength(1);
      const modalRoot = screen.container.querySelector('[data-rn-modal="true"]');
      expect(modalRoot?.contains(toastCards[0]!)).toBe(true);
      expect(toastCards[0]!.getAttribute("aria-live")).toBe("assertive");

      // KeyboardAvoidingView wrapper receives keyboard inset paddingBottom on Android edge-to-edge.
      const kavNode = Array.from(modalRoot?.querySelectorAll("[data-style]") ?? []).find((el) => {
        const parsed = JSON.parse(el.getAttribute("data-style") ?? "{}") as { paddingBottom?: number };
        return typeof parsed.paddingBottom === "number" && parsed.paddingBottom > 200;
      });
      expect(kavNode).toBeTruthy();

      // Footer + keyboard offsets clear UI cleanly on both modal and root helper calculations.
      const modalWithFooterOffset = primitiveHelpers.resolveToastHostBottomOffset({
        bottomInset: 34,
        pathname: "/(tabs)/daily",
        segments: ["(tabs)", "daily"],
        insideModal: true,
        hasFooter: true,
        footerHeight: 84,
      });
      expect(modalWithFooterOffset).toBeGreaterThanOrEqual(84 + 12);

      const rootWithKeyboardOffset = primitiveHelpers.resolveToastHostBottomOffset({
        bottomInset: 34,
        pathname: "/doc/doc_1",
        segments: ["doc", "[docId]"],
        insideModal: false,
        keyboardHeight: 300,
      });
      expect(rootWithKeyboardOffset).toBeGreaterThanOrEqual(300 + 12);
    } finally {
      (rn.Platform as { OS: string }).OS = origOs;
    }
  });

  test("enforces >=44pt touch targets, maxFontSizeMultiplier, accessibilityLiveRegion, and surface-aware filter fades (M-P1-46, MA7-10/14/15/19)", async () => {
    function PrimitivesShowcase(): React.ReactElement {
      const [switchVal, setSwitchVal] = React.useState(false);
      const [searchVal, setSearchVal] = React.useState("sync");
      return (
        <primitives.MobileScreen surface="groupedCanvas" testID="w4-grouped-screen">
          <primitives.MobileBanner
            testID="w4-banner"
            banners={[
              {
                key: "warn",
                tone: "warning",
                title: "Sync paused",
                message: "Offline queue waiting for network",
                dismissLabel: "Dismiss alert",
                onDismiss: () => undefined,
              },
            ]}
          />
          <primitives.MobileSectionHeader
            testID="w4-sec-hdr"
            title="Collapsed Group"
            collapsible
            collapsed={false}
            toggleAccessibilityLabel="Toggle group"
            onToggleCollapse={() => undefined}
          />
          <primitives.MobileSwitch
            testID="w4-switch"
            accessibilityLabel="Enable offline"
            value={switchVal}
            onValueChange={setSwitchVal}
          />
          <primitives.MobileSearchInput
            testID="w4-search"
            clearTestID="w4-search-clear"
            accessibilityLiveRegion="polite"
            value={searchVal}
            onChangeText={setSearchVal}
            placeholder="Filter"
          />
          <primitives.MobileInput
            testID="w4-input"
            editable={false}
            error="Invalid value"
            value="abc"
            onChangeText={() => undefined}
          />
          <primitives.MobileFilterBar
            testID="w4-filter-bar"
            options={[
              { key: "all", label: "All" },
              { key: "open", label: "Open" },
            ]}
            selectedKey="all"
            allKey="all"
            onSelect={() => undefined}
          />
        </primitives.MobileScreen>
      );
    }

    const screen = await renderMobileScreen(<PrimitivesShowcase />, {
      surfacePreference: "light",
    });
    activeScreen = screen;

    const bannerDismiss = screen.getByAriaLabel("Dismiss alert");
    const dismissSlop = JSON.parse(bannerDismiss.getAttribute("data-hit-slop") ?? "{}") as {
      top?: number;
      bottom?: number;
    };
    expect((dismissSlop.top ?? 0) + (dismissSlop.bottom ?? 0)).toBeGreaterThanOrEqual(18);

    const toggleBtn = screen.getByAriaLabel("Toggle group");
    const toggleSlop = JSON.parse(toggleBtn.getAttribute("data-hit-slop") ?? "{}") as {
      top?: number;
      bottom?: number;
    };
    expect((toggleSlop.top ?? 0) + (toggleSlop.bottom ?? 0)).toBeGreaterThanOrEqual(20);

    const switchEl = screen.getByTestId("w4-switch");
    const switchSlop = JSON.parse(switchEl.getAttribute("data-hit-slop") ?? "{}") as {
      top?: number;
      bottom?: number;
    };
    expect((switchSlop.top ?? 0) + (switchSlop.bottom ?? 0)).toBeGreaterThanOrEqual(12);
    const switchWrapStyle = JSON.parse(
      switchEl.parentElement?.getAttribute("data-style") ?? "{}",
    ) as { minWidth?: number; minHeight?: number };
    expect(switchWrapStyle.minWidth).toBeGreaterThanOrEqual(44);
    expect(switchWrapStyle.minHeight).toBeGreaterThanOrEqual(44);

    const searchInput = screen.getByTestId("w4-search");
    const searchWrapStyle = JSON.parse(
      searchInput.parentElement?.getAttribute("data-style") ?? "{}",
    ) as { minHeight?: number };
    expect(searchWrapStyle.minHeight).toBeGreaterThanOrEqual(44);
    expect(searchInput.getAttribute("data-max-font-size-multiplier")).not.toBeNull();
    expect(searchInput.getAttribute("aria-live")).toBe("polite");

    const clearBtn = screen.getByTestId("w4-search-clear");
    expect(clearBtn.getAttribute("data-hit-slop")).not.toBeNull();

    const textInput = screen.getByTestId("w4-input");
    expect(textInput.getAttribute("data-max-font-size-multiplier")).not.toBeNull();
    expect(textInput.getAttribute("aria-disabled")).toBe("true");
    const inputErr = screen.getByText("Invalid value");
    expect(inputErr.getAttribute("aria-live")).toBe("polite");

    // MobileFilterBar inherits groupedCanvas from MobileScreenSurfaceContext for ScrollEdgeMask stops.
    const theme = buildMobileTheme({ preference: "light", systemScheme: "light" });
    const filterBar = screen.getByTestId("w4-filter-bar");
    const maskStops = Array.from(filterBar.querySelectorAll("stop"));
    expect(maskStops.some((stop) => stop.getAttribute("stop-color") === theme.colors.groupedCanvas)).toBe(
      true,
    );
  });

  test("tab list screens consume shared useTabDockBottomPadding clearance >= FLOATING_DOCK_HEIGHT + inset (MA7-15)", async () => {
    const seed = createMobileSeedState();
    const expectedDockPad = primitives.resolveTabDockBottomPadding(34);
    expect(expectedDockPad).toBeGreaterThanOrEqual(112);

    const docsScreen = await renderMobileScreen(
      <LibraryDocumentsList
        documents={seed.documents}
        isPending={false}
        isError={false}
        refreshing={false}
        hasNextPage={false}
        isFetchingNextPage={false}
        activeSpaces={seed.spaces}
        spaceById={new Map(seed.spaces.map((s) => [s.id, s]))}
        hapticsEnabled={false}
        readingProgressMap={{}}
        linkedThreadDocIds={new Set()}
        highlightedDocIds={new Set()}
        taskDocIds={new Set()}
        onRefresh={() => undefined}
        onRetry={() => undefined}
        onLoadMore={() => undefined}
      />,
    );
    activeScreen = docsScreen;
    const docsListContainer = docsScreen.container.querySelector("[data-content-style]");
    const docsContentStyle = JSON.parse(docsListContainer?.getAttribute("data-content-style") ?? "{}") as {
      paddingBottom?: number;
    };
    expect(docsContentStyle.paddingBottom).toBe(expectedDockPad);
    await docsScreen.unmount();
    activeScreen = null;

    const projectsScreen = await renderMobileScreen(
      <NativeProjectsList spaceId={null} spaceById={new Map(seed.spaces.map((s) => [s.id, s]))} />,
    );
    activeScreen = projectsScreen;
    const projContainer = projectsScreen.container.querySelector("[data-content-style]");
    const projContentStyle = JSON.parse(projContainer?.getAttribute("data-content-style") ?? "{}") as {
      paddingBottom?: number;
    };
    expect(projContentStyle.paddingBottom).toBe(expectedDockPad);
    await projectsScreen.unmount();
    activeScreen = null;

    const inboxScreen = await renderMobileScreen(
      <InboxTriageList
        isPending={false}
        isError={false}
        totalItemsCount={0}
        visibleItems={[]}
        spaceById={new Map(seed.spaces.map((s) => [s.id, s]))}
        readingProgressMap={{}}
        hapticsEnabled={false}
        refreshing={false}
        hasNextPage={false}
        isFetchingNextPage={false}
        onRefresh={() => undefined}
        onRetry={() => undefined}
        onLoadMore={() => undefined}
        onOpenClip={() => undefined}
        onArchive={() => undefined}
        onMove={() => undefined}
        onTrash={() => undefined}
        onSnooze={() => undefined}
        onUnsnooze={() => undefined}
        onApproveBinding={() => undefined}
        onRejectBinding={() => undefined}
        onUndoBindingApproval={() => undefined}
        onRetryBinding={() => undefined}
        onArchiveBinding={() => undefined}
        onOpenThread={() => undefined}
        onOpenConflict={() => undefined}
        onOpenDigest={() => undefined}
        onUndoDigestBatch={() => undefined}
        onOpenCommentReply={() => undefined}
      />,
    );
    activeScreen = inboxScreen;
    const inboxContainer = inboxScreen.container.querySelector("[data-content-style]");
    const inboxContentStyle = JSON.parse(inboxContainer?.getAttribute("data-content-style") ?? "{}") as {
      paddingBottom?: number;
    };
    expect(inboxContentStyle.paddingBottom).toBe(expectedDockPad);
  });

  test("warning text on warningSubtle maintains WCAG AA >= 4.5:1 contrast across all 4 surface themes", () => {
    const surfaces: readonly SurfacePreference[] = ["light", "light-dimmed", "dark", "dark-dimmed"];
    for (const surface of surfaces) {
      const theme = buildMobileTheme({ preference: surface, systemScheme: "light" });
      for (const backingSurface of [
        theme.colors.canvas,
        theme.colors.groupedCanvas,
        theme.colors.subtleSurface,
        theme.colors.elevatedSurface,
      ]) {
        const ratio = contrastRatio(theme.colors.warning, theme.colors.warningSubtle, backingSurface);
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
