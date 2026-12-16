import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asSpaceId, asTaskId, type TaskRecord } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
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

const TODAY = "2026-12-11";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function pressKey(key: string, options: KeyboardEventInit = {}): void {
  act(() => {
    window.dispatchEvent(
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
      scheduled: [] as { readonly taskId: string; readonly patch: TaskSchedulePatch }[],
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
        onUpdateSchedule={(next, patch) => {
          dashboard.scheduled.push({ taskId: next.id, patch });
        }}
        tasks={[task]}
        todayDate={TODAY}
      />,
      { client, queryClient, container: harness.container },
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
    ).toBe(6);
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
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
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
      scheduledSlot: "morning",
      scheduledStartMin: 9 * 60,
      durationMin: 45,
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
});
