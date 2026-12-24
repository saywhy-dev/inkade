import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asSpaceId, asTaskId, type TaskRecord } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { makeTestTask } from "../../../test-utils/factories.ts";
import { createTestInkadeClient } from "../../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { usePreferencesStore } from "../../shell/preferences-store.ts";
import { TasksAgendaView, type TasksAgendaQuickAddDraft } from "../TasksAgendaView.tsx";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { useAgendaTaskCompletion } from "./useAgendaTaskCompletion.ts";

const TODAY = "2026-12-11";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function pressKey(key: string, options: KeyboardEventInit = {}): void {
  act(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
    );
  });
}

function makeTask(): TaskRecord {
  return makeTestTask({
    id: asTaskId("tsk_view"),
    title: "Scheduled focus block",
    spaceId: asSpaceId("spc_work"),
    scheduledDate: TODAY,
    scheduledStartMin: 9 * 60,
    scheduledSlot: "morning",
    durationMin: 45,
    timezone: "UTC",
  });
}

describe("TasksAgendaView assembly", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  beforeEach(() => {
    usePreferencesStore.getState().updatePreferences({
      agenda: { defaultView: "timeGridDay", sidebarCollapsed: false },
    });
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  async function mount(task: TaskRecord = makeTask()) {
    harness = installWebDomHarness({ locale: "en-US" });
    const dashboard = {
      scheduled: [] as {
        readonly taskId: string;
        readonly patch: TaskSchedulePatch;
        readonly options?: { readonly suppressToast?: boolean } | undefined;
      }[],
      quickAdds: [] as TasksAgendaQuickAddDraft[],
      toggles: [] as boolean[],
      opened: [] as string[],
    };
    const client = createTestInkadeClient();
    client.calendar.listSubscriptions = () => Promise.resolve([]);
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.calendarEvents({ start: "2026-12-10", end: "2026-12-18" }), {
      events: [],
      tasks: [],
    });
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), []);
    rendered = await renderWithApp(
      <TasksAgendaView
        onOpenDetail={(next) => dashboard.opened.push(next.id)}
        onQuickAddToSlot={(draft) => dashboard.quickAdds.push(draft)}
        onToggleComplete={(_next, value) => dashboard.toggles.push(value)}
        onUpdateSchedule={(next, patch, options) => {
          dashboard.scheduled.push({ taskId: next.id, patch, options });
        }}
        tasks={[task]}
        todayDate={TODAY}
      />,
      { client, queryClient, container: harness.container, hotkeyScopes: ["shell", "workspace", "view:agenda"] },
    );
    return dashboard;
  }

  it("mounts both 40px panes, the six-view toolbar, and the task pill", async () => {
    await mount();
    const view = harness.container.querySelector<HTMLElement>('[data-testid="tasks-agenda-view"]');
    expect(view).not.toBeNull();
    const headers = harness.container.querySelectorAll('[data-pane-header="true"][data-pane-seam-group="tasks-agenda"]');
    expect(headers.length).toBeGreaterThanOrEqual(2);
    for (const header of headers) {
      expect(header.className).toContain("h-[var(--inkade-pane-header-h)]");
      expect(header.className).not.toContain("flex-wrap");
    }
    expect(harness.container.querySelector('[data-testid="agenda-toolbar"]')).not.toBeNull();
    expect(
      harness.container.querySelectorAll("[data-agenda-view-option]").length,
    ).toBe(3);
    const moreViewsBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="agenda-more-views-trigger"]',
    );
    expect(moreViewsBtn).not.toBeNull();
    click(moreViewsBtn);
    await waitForCondition(
      () => harness.document.body.querySelectorAll("[data-agenda-view-option]").length === 6,
      { label: "all 6 agenda views reachable" },
    );
    click(moreViewsBtn);
    expect(harness.container.querySelector(".inkade-fc-task-event")).not.toBeNull();
  });

  it("opens the anchored quick-edit popover on click, unschedules, and restores via Toast Undo", async () => {
    const dashboard = await mount();
    const pill = harness.container.querySelector<HTMLElement>(".inkade-fc-task-event");
    await act(async () => {
      pill?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const popover = harness.document.body.querySelector<HTMLElement>('[data-testid="agenda-event-popover"]');
    expect(popover).not.toBeNull();
    expect(
      popover?.querySelector<HTMLInputElement>('[data-testid="agenda-popover-title"]')?.value,
    ).toBe("Scheduled focus block");

    const unschedule = [...popover!.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Unschedule",
    );
    await act(async () => {
      unschedule?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(dashboard.scheduled[0]?.patch).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
    expect(dashboard.scheduled[0]?.options).toEqual({ suppressToast: true });

    const undoButton = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Undo",
    );
    expect(undoButton).toBeDefined();
    await act(async () => {
      undoButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(dashboard.scheduled[1]?.patch).toEqual({
      scheduledDate: TODAY,
      scheduledEndDate: null,
      scheduledSlot: "morning",
      scheduledStartMin: 9 * 60,
      durationMin: 45,
      priority: "none",
    });
    expect(dashboard.scheduled[1]?.options).toEqual({ suppressToast: true });
  });

  it("restores scheduledEndDate via Toast Undo after updating a multi-day all-day task", async () => {
    const spanning = makeTestTask({
      id: asTaskId("tsk_span_undo"),
      title: "Multi-day sprint",
      spaceId: asSpaceId("spc_work"),
      scheduledDate: TODAY,
      scheduledEndDate: "2026-12-13",
      scheduledStartMin: null,
      scheduledSlot: null,
      durationMin: null,
      timezone: "UTC",
    });
    const dashboard = await mount(spanning);
    const pill = harness.container.querySelector<HTMLElement>(".inkade-fc-task-event");
    await act(async () => {
      pill?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    );
    expect(popover).not.toBeNull();
    if (!popover) throw new Error("Expected agenda-event-popover");
    await act(async () => {
      popover
        .querySelector<HTMLButtonElement>('[data-testid="agenda-popover-all-day-toggle"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(dashboard.scheduled[0]?.patch).toEqual({
      scheduledDate: TODAY,
      scheduledEndDate: null,
      scheduledStartMin: 9 * 60,
      scheduledSlot: "morning",
      durationMin: 30,
    });
    const undoButton = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Undo",
    );
    expect(undoButton).toBeDefined();
    await act(async () => {
      undoButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(dashboard.scheduled[1]?.patch).toEqual({
      scheduledDate: TODAY,
      scheduledEndDate: "2026-12-13",
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      priority: "none",
    });
  });

  it("switches views from the keyboard and persists the preference", async () => {
    await mount();
    pressKey("3");
    expect(usePreferencesStore.getState().preferences.agenda.defaultView).toBe("timeGridThreeDay");
    pressKey("w");
    expect(usePreferencesStore.getState().preferences.agenda.defaultView).toBe("timeGridWeek");
    pressKey("m");
    expect(usePreferencesStore.getState().preferences.agenda.defaultView).toBe("dayGridMonth");
    pressKey("a");
    expect(usePreferencesStore.getState().preferences.agenda.defaultView).toBe("listWeek");
    pressKey("d");
    expect(usePreferencesStore.getState().preferences.agenda.defaultView).toBe("timeGridDay");
    pressKey("5");
    expect(usePreferencesStore.getState().preferences.agenda.defaultView).toBe("timeGridWorkWeek");
  });

  it("opens the slot composer with C and submits into the exact selected slot", async () => {
    const dashboard = await mount();
    pressKey("c");
    const composer = harness.document.body.querySelector<HTMLFormElement>(
      '[data-testid="agenda-create-composer"]',
    );
    expect(composer).not.toBeNull();
    const input = composer!.querySelector<HTMLInputElement>("input")!;
    const descriptor = Object.getOwnPropertyDescriptor(
      harness.window.HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      descriptor?.set?.call(input, "Plan the sprint");
      input.dispatchEvent(new harness.window.Event("input", { bubbles: true }));
    });
    await act(async () => {
      composer!.dispatchEvent(new harness.window.Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.quickAdds).toHaveLength(1);
    const draft = dashboard.quickAdds[0]!;
    expect(draft.rawText).toBe("Plan the sprint");
    expect(draft.contextDefaults?.scheduledDate).toBe(TODAY);
    expect((draft.contextDefaults?.scheduledStartMin ?? 0) % 15).toBe(0);
    expect(draft.contextDefaults?.durationMin).toBe(30);
  });

  it("collapses the planning sidebar from the toolbar and keeps the seam count", async () => {
    await mount();
    const collapse = harness.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse sidebar"]',
    );
    click(collapse);
    expect(usePreferencesStore.getState().preferences.agenda.sidebarCollapsed).toBe(true);
    const headers = harness.container.querySelectorAll('[data-pane-header="true"][data-pane-seam-group="tasks-agenda"]');
    expect(headers.length).toBeGreaterThanOrEqual(2);
  });

  it("opens Calendar Layers from the top-right toolbar popover", async () => {
    await mount();
    const layersTrigger = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="agenda-layers-trigger"]',
    );
    expect(layersTrigger).not.toBeNull();
    click(layersTrigger);
    const layers = await waitForCondition(
      () => harness.document.body.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]'),
      { label: "toolbar calendar layers popover" },
    );
    click(layers.querySelector('[data-agenda-color-mode="priority"]'));
    expect(usePreferencesStore.getState().preferences.agenda.colorMode).toBe("priority");
  });

  it("opens detail drawer on cross-page summary click and matches week toolbar count/duration scope", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    usePreferencesStore.getState().updatePreferences({
      agenda: { defaultView: "timeGridWeek", sidebarCollapsed: false },
    });
    const openedIds: string[] = [];
    const client = createTestInkadeClient();
    client.calendar.listSubscriptions = () => Promise.resolve([]);
    const queryClient = createTestQueryClient();
    const summaryId = asTaskId("tsk_week_summary");
    const mondayTask = makeTestTask({
      id: asTaskId("tsk_monday"),
      title: "Monday task",
      spaceId: asSpaceId("spc_work"),
      scheduledDate: "2026-12-07",
      scheduledStartMin: 9 * 60,
      scheduledSlot: "morning",
      durationMin: 45,
      timezone: "UTC",
    });
    queryClient.setQueryData(inkadeQueryKeys.calendarEvents({ start: "2026-12-07", end: "2026-12-13" }), {
      events: [],
      tasks: [
        {
          taskId: summaryId,
          taskKey: "TSK-88",
          spaceId: asSpaceId("spc_work"),
          projectId: null,
          statusId: "wfs_todo",
          priority: "p2",
          title: "Summary week block",
          scheduledDate: "2026-12-09",
          scheduledStartMin: 11 * 60,
          scheduledSlot: "morning",
          durationMin: 60,
          dueDate: null,
          dueTimeMin: null,
          recurrenceRule: null,
          completedAt: null,
          canceledAt: null,
        },
      ],
    });
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), []);
    rendered = await renderWithApp(
      <TasksAgendaView
        onOpenDetail={(next) => openedIds.push(next.id)}
        onSelectTaskId={(taskId) => openedIds.push(taskId)}
        onToggleComplete={() => undefined}
        onUpdateSchedule={() => undefined}
        showCompletedOverride={false}
        statusFilterOverridesCompleted
        tasks={[mondayTask]}
        todayDate={TODAY}
      />,
      { client, queryClient, container: harness.container, hotkeyScopes: ["shell", "workspace", "view:agenda"] },
    );

    const toolbar = harness.container.querySelector<HTMLElement>('[data-testid="agenda-toolbar"]')!;
    expect(toolbar.textContent).toContain("2 planned · 105m total");

    const summaryPill = [...harness.container.querySelectorAll<HTMLElement>(".inkade-fc-task-event")].find(
      (el) => el.textContent?.includes("Summary week block"),
    );
    expect(summaryPill).toBeDefined();
    click(summaryPill);
    expect(openedIds).toEqual([summaryId]);

    // When onSelectTaskId is omitted, clicking a cross-page task_summary pill is a safe no-op
    // and never invokes onOpenDetail with a partial TaskRecord cast.
    await rendered.rerender(
      <TasksAgendaView
        onOpenDetail={(next) => openedIds.push(next.id)}
        onToggleComplete={() => undefined}
        onUpdateSchedule={() => undefined}
        showCompletedOverride={false}
        statusFilterOverridesCompleted
        tasks={[mondayTask]}
        todayDate={TODAY}
      />,
    );
    click(summaryPill);
    expect(openedIds).toEqual([summaryId]);

    const optionsTrigger = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="agenda-view-options-trigger"]',
    );
    click(optionsTrigger);
    const optionsPanel = await waitForCondition(
      () => harness.document.body.querySelector<HTMLElement>('[data-testid="agenda-view-options"]'),
      { label: "agenda options popover with override" },
    );
    const completedSwitch = optionsPanel.querySelector<HTMLElement>(
      '[data-testid="agenda-show-completed-switch"]',
    );
    expect(completedSwitch?.hasAttribute("data-disabled") || completedSwitch?.getAttribute("aria-disabled") === "true").toBe(true);
    expect(completedSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(optionsPanel.querySelector("[data-agenda-completed-override-hint]")).not.toBeNull();
  });

  it("useAgendaTaskCompletion delegates directly to SDK without local optimistic overrides while keeping latestByIdRef", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const first = makeTask();
    const calls: boolean[] = [];
    let latestState: ReturnType<typeof useAgendaTaskCompletion> | null = null;
    function Probe({ items }: { readonly items: readonly TaskRecord[] }): null {
      latestState = useAgendaTaskCompletion(items, (_t, next) => calls.push(next));
      return null;
    }
    rendered = await renderWithApp(<Probe items={[first]} />, { container: harness.container });
    expect(latestState!.tasks).toEqual([first]);
    expect(latestState!.findLatestTask(first.id)).toBe(first);

    act(() => {
      latestState!.toggleComplete(first, true);
    });
    expect(calls).toEqual([true]);
    // No duplicate local optimistic mutation: `tasks` stays identical to the input prop.
    expect(latestState!.tasks[0]?.completedAt).toBeNull();

    await rendered.rerender(<Probe items={[]} />);
    expect(latestState!.findLatestTask(first.id)).toBe(first);
  });
});
