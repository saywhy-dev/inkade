import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { DateSelectInfo, EventDisplayInfo, EventInput } from "@fullcalendar/react";
import { asTaskId, type TaskId, type TaskRecord } from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { makeTestTask } from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { ShellShortcutsBridge } from "../../../components/shell/ShellShortcutsBridge.tsx";
import { shiftDailyDate } from "../../shell/dates.ts";
import { resolveAgendaToolbarTitle } from "../components/AgendaToolbar.tsx";
import { AgendaCalendarKernel } from "./AgendaCalendarKernel.tsx";
import {
  AgendaEventCard,
  resolveAgendaEventCardModel,
  type AgendaEventCardModel,
} from "./AgendaEventCard.tsx";
import {
  AGENDA_SELECT_MIN_DISTANCE_PX,
  formatAgendaSelectionLabel,
  isClientPointInsideRect,
  resolveAgendaBlankClickAction,
  resolveAgendaDateClickSelection,
  resolveAgendaSelection,
} from "./agenda-kernel-support.tsx";
import { AgendaCreatePopover } from "./AgendaCreatePopover.tsx";
import {
  AGENDA_CALENDAR_VIEWS,
  AGENDA_CALENDAR_VIEW_TYPES,
  AGENDA_SCROLL_LEAD_IN_MIN,
  AGENDA_SLOT_DENSITY_CONFIG,
  AGENDA_VIEW_LABEL_KEYS,
  buildAgendaBusinessHours,
  computeAgendaScrollTime,
  formatAgendaHourInTimeZone,
  formatAgendaTimeZoneOffsetLabel,
  getAgendaSlotDensitySpec,
  resolveAgendaEventCardLayout,
  resolveAgendaEventClassNames,
  resolveAgendaSlotDensity,
} from "./agenda-view-config.ts";
import {
  AGENDA_UNDO_STACK_LIMIT,
  createAgendaUndoNotifier,
  useAgendaUndo,
  type AgendaScheduleChange,
  type AgendaUndoController,
  type AgendaUndoNotice,
} from "./useAgendaUndo.ts";
import {
  AGENDA_KEYBOARD_EXEMPT_SELECTOR,
  AGENDA_VIEW_SHORTCUTS,
  isAgendaKeyboardExemptTarget,
  resolveAgendaKeyboardCommand,
  useAgendaKeyboard,
} from "./useAgendaKeyboard.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

const TASK_ID = asTaskId("tsk_agenda_kernel");

function makeKernelTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return makeTestTask({
    id: TASK_ID,
    title: "Deep work block",
    scheduledDate: "2026-12-11",
    scheduledStartMin: 9 * 60,
    durationMin: 60,
    ...overrides,
  });
}

function makeCardModel(overrides: Partial<AgendaEventCardModel> = {}): AgendaEventCardModel {
  return {
    kind: "task",
    title: "Deep work block",
    startMin: 9 * 60,
    durationMin: 60,
    allDay: false,
    completed: false,
    priority: "p2",
    calendarName: null,
    ...overrides,
  };
}

function clickElement(element: Element | null | undefined): void {
  if (!element) throw new Error("Expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function pressKey(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("Agenda 6-view configuration", () => {
  it("registers all six views with stock plugin types", () => {
    expect(AGENDA_CALENDAR_VIEW_TYPES).toEqual([
      "timeGridDay",
      "timeGridThreeDay",
      "timeGridWorkWeek",
      "timeGridWeek",
      "dayGridMonth",
      "listWeek",
    ]);
    const views = AGENDA_CALENDAR_VIEWS;
    expect(views.timeGridThreeDay).toMatchObject({ type: "timeGrid", duration: { days: 3 } });
    expect(views.timeGridWorkWeek).toMatchObject({ type: "timeGrid", weekends: false });
    expect(views.timeGridWeek).toEqual({ type: "timeGrid", duration: { weeks: 1 } });
    expect("weekends" in views.timeGridWeek).toBe(false);
    expect(views.dayGridMonth).toMatchObject({ type: "dayGrid" });
    expect(views.listWeek).toMatchObject({ type: "list" });
  });

  it("gives every view a distinct translated label", () => {
    const keys = AGENDA_CALENDAR_VIEW_TYPES.map((view) => AGENDA_VIEW_LABEL_KEYS[view]);
    expect(new Set(keys).size).toBe(6);
  });
});

describe("Agenda slot density and 08:00 clipping guard", () => {
  it("scrolls 30 minutes above the first working hour so the first label has clearance", () => {
    expect(AGENDA_SCROLL_LEAD_IN_MIN).toBe(30);
    expect(computeAgendaScrollTime("09:00")).toBe("08:30:00");
    expect(computeAgendaScrollTime("08:00")).toBe("07:30:00");
    expect(computeAgendaScrollTime("07:00")).toBe("06:30:00");
    expect(computeAgendaScrollTime("00:10")).toBe("00:00:00");
    expect(computeAgendaScrollTime("not-a-clock")).toBe("08:30:00");
  });

  it("maps the three densities onto increasing slot heights", () => {
    expect(AGENDA_SLOT_DENSITY_CONFIG.compact.slotMinHeight).toBeLessThan(
      AGENDA_SLOT_DENSITY_CONFIG.standard.slotMinHeight,
    );
    expect(AGENDA_SLOT_DENSITY_CONFIG.standard.slotMinHeight).toBeLessThan(
      AGENDA_SLOT_DENSITY_CONFIG.comfortable.slotMinHeight,
    );
    expect(getAgendaSlotDensitySpec("compact").slotDuration).toBe("00:30:00");
    expect(getAgendaSlotDensitySpec("comfortable").snapDuration).toBe("00:15:00");
    expect(resolveAgendaSlotDensity("nonsense")).toBe("standard");
    expect(resolveAgendaSlotDensity(null)).toBe("standard");
  });

  it("maps working hours onto weekday business hours", () => {
    const weekday = buildAgendaBusinessHours({ workHoursStart: "09:00", workHoursEnd: "18:00" });
    expect(weekday).toEqual([
      { daysOfWeek: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "18:00" },
    ]);
    const weekend = buildAgendaBusinessHours({
      workHoursStart: "8:00",
      workHoursEnd: "13:30",
      includeWeekends: true,
    });
    expect(weekend).toEqual([
      { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: "08:00", endTime: "13:30" },
    ]);
  });

  it("renders a secondary time zone hour and offset label", () => {
    const at = new Date("2026-12-11T00:00:00Z");
    expect(formatAgendaHourInTimeZone(at, "Asia/Tokyo")).toBe("09:00");
    expect(formatAgendaHourInTimeZone(at, "Not/AZone")).toBeNull();
    expect(formatAgendaTimeZoneOffsetLabel("Asia/Tokyo", at)).toBe("UTC+9");
    expect(formatAgendaTimeZoneOffsetLabel("Not/AZone", at)).toBeNull();
  });
});

describe("Agenda event card", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  async function mountCard(
    model: AgendaEventCardModel,
    options: { readonly readonly?: boolean; readonly onToggleComplete?: (next: boolean) => void; readonly containerClicks?: string[] } = {},
  ): Promise<HTMLElement> {
    rendered = await renderWithApp(
      <div
        data-testid="event-shell"
        onClick={() => {
          options.containerClicks?.push("opened");
        }}
      >
        <AgendaEventCard
          model={model}
          readonly={options.readonly ?? false}
          {...(options.onToggleComplete ? { onToggleComplete: options.onToggleComplete } : {})}
        />
      </div>,
    );
    const card = rendered.container.querySelector<HTMLElement>("[data-agenda-event-kind]");
    if (!card) throw new Error("Agenda event card did not render");
    return card;
  }

  it("toggles completion inline without bubbling into the event popover", async () => {
    const completions: boolean[] = [];
    const containerClicks: string[] = [];
    const card = await mountCard(makeCardModel(), {
      onToggleComplete: (next) => completions.push(next),
      containerClicks,
    });

    clickElement(card.querySelector("[role='checkbox']"));
    expect(completions).toEqual([true]);
    expect(containerClicks).toEqual([]);

    clickElement(card.querySelector("span[title='Deep work block']"));
    expect(containerClicks).toEqual(["opened"]);
  });

  it("renders a completed task with a struck-through title and disabled toggle in readonly", async () => {
    const card = await mountCard(makeCardModel({ completed: true }), { readonly: true });
    const checkbox = card.querySelector("[role='checkbox']");
    expect(checkbox?.hasAttribute("data-disabled")).toBe(true);
    expect(card.textContent).toContain("Deep work block");
    expect(card.querySelector(".line-through")).not.toBeNull();
  });

  it("hides the completion checkbox on drag and selection mirrors", async () => {
    const mirrorModel = resolveAgendaEventCardModel({
      event: {
        title: "Mirror preview",
        start: new Date(2026, 11, 11, 9, 0),
        end: new Date(2026, 11, 11, 9, 30),
        allDay: false,
        extendedProps: { kind: "task", task: makeKernelTask() },
      },
      isMirror: true,
    } as unknown as EventDisplayInfo);
    expect(mirrorModel.isMirror).toBe(true);
    const mirrorCard = await mountCard(mirrorModel, { onToggleComplete: () => undefined });
    expect(mirrorCard.querySelector("[role='checkbox']")).toBeNull();
    expect(mirrorCard.querySelector("[data-agenda-event-checkbox]")).toBeNull();

    await rendered?.unmount();
    const selectMirrorModel = resolveAgendaEventCardModel({
      event: {
        title: "",
        start: new Date(2026, 11, 11, 10, 0),
        end: new Date(2026, 11, 11, 11, 0),
        allDay: false,
        extendedProps: {},
      },
      isMirror: false,
      isSelectMirror: true,
    } as unknown as EventDisplayInfo);
    expect(selectMirrorModel.isMirror).toBe(true);
    const selectCard = await mountCard(selectMirrorModel);
    expect(selectCard.querySelector("[role='checkbox']")).toBeNull();
  });

  it("keeps 30m blocks on one line and expands 45m+ blocks", async () => {
    const short = await mountCard(makeCardModel({ durationMin: 30 }));
    expect(short.getAttribute("data-agenda-event-layout")).toBe("compact");
    const shortLabels = short.querySelectorAll("span.font-mono");
    expect(shortLabels.length).toBe(1);
    expect(shortLabels[0]?.textContent).toBe("09:00 · 30m");

    await rendered?.unmount();
    const long = await mountCard(makeCardModel({ durationMin: 90 }));
    expect(long.getAttribute("data-agenda-event-layout")).toBe("roomy");
    expect(long.textContent).toContain("09:00 · 1.5h");
  });

  it("visually separates external meetings and recurrence previews from owned blocks", async () => {
    expect(resolveAgendaEventClassNames({ kind: "task", allDay: false })).toBe("inkade-fc-task-event");
    expect(resolveAgendaEventClassNames({ kind: "task", allDay: true })).toBe(
      "inkade-fc-task-event inkade-fc-untimed-event",
    );
    expect(resolveAgendaEventClassNames({ kind: "task", allDay: false, completed: true })).toBe(
      "inkade-fc-task-event inkade-fc-task-completed",
    );
    expect(resolveAgendaEventClassNames({ kind: "external" })).toBe("inkade-fc-external-event");
    expect(resolveAgendaEventClassNames({ kind: "task_recurrence_preview" })).toBe(
      "inkade-fc-recurrence-preview",
    );

    const external = await mountCard(
      makeCardModel({ kind: "external", calendarName: "Team ICS", durationMin: 90, priority: null }),
    );
    expect(external.querySelector("[role='checkbox']")).toBeNull();
    expect(external.querySelector("svg")).not.toBeNull();
    expect(external.textContent).toContain("Team ICS");

    await rendered?.unmount();
    const preview = await mountCard(
      makeCardModel({ kind: "task_recurrence_preview", title: "Weekly review", priority: null }),
    );
    expect(preview.querySelector("[role='checkbox']")).toBeNull();
    expect(preview.querySelector("svg")).not.toBeNull();
    expect(preview.textContent).toContain("Weekly review");
  });

  it("never renders a left border stripe on any event kind", () => {
    for (const model of [
      makeCardModel(),
      makeCardModel({ kind: "external" }),
      makeCardModel({ kind: "task_recurrence_preview" }),
    ]) {
      const classNames = resolveAgendaEventClassNames(model);
      expect(classNames).not.toContain("border-l");
      expect(classNames).not.toContain("border-left");
    }
  });
});

describe("Agenda layout derivation", () => {
  it("derives the card layout from the block duration, all-day rows always compact", () => {
    expect(resolveAgendaEventCardLayout(15)).toBe("compact");
    expect(resolveAgendaEventCardLayout(30)).toBe("compact");
    expect(resolveAgendaEventCardLayout(44)).toBe("compact");
    expect(resolveAgendaEventCardLayout(45)).toBe("roomy");
    expect(resolveAgendaEventCardLayout(120)).toBe("roomy");
    expect(resolveAgendaEventCardLayout(120, true)).toBe("compact");
    // FullCalendar timed events always carry a span; all-day rows never do.
    expect(resolveAgendaEventCardLayout(null)).toBe("roomy");
    expect(resolveAgendaEventCardLayout(null, true)).toBe("compact");
  });
});

interface UndoProbeHandle {
  current: AgendaUndoController | null;
}

function makeChange(index: number): AgendaScheduleChange {
  return {
    taskId: TASK_ID,
    taskTitle: `Task ${index}`,
    previousPatch: { scheduledStartMin: index } satisfies TaskSchedulePatch,
    nextPatch: { scheduledStartMin: index + 1 } satisfies TaskSchedulePatch,
  };
}

describe("useAgendaUndo 20-step ledger", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  async function mountUndo(options: {
    readonly restored?: Array<{ taskId: TaskId; patch: TaskSchedulePatch }>;
    readonly notices?: AgendaUndoNotice[];
  }): Promise<UndoProbeHandle> {
    const handle: UndoProbeHandle = { current: null };
    function Probe(): null {
      handle.current = useAgendaUndo({
        onRestore: (taskId, patch) => {
          options.restored?.push({ taskId, patch });
        },
        notify: (notice) => {
          options.notices?.push(notice);
        },
      });
      return null;
    }
    rendered = await renderWithApp(<Probe />);
    return handle;
  }

  it("bounds the ledger at 20 entries and replays the newest first", async () => {
    expect(AGENDA_UNDO_STACK_LIMIT).toBe(20);
    const restored: Array<{ taskId: TaskId; patch: TaskSchedulePatch }> = [];
    const handle = await mountUndo({ restored });
    if (!handle.current) throw new Error("undo controller missing");

    act(() => {
      for (let index = 0; index < 25; index += 1) handle.current?.recordScheduleChange(makeChange(index));
    });
    expect(handle.current?.undoCount).toBe(20);
    expect(handle.current?.canUndo).toBe(true);

    await act(async () => {
      for (let index = 0; index < 20; index += 1) await handle.current?.undoLast();
    });

    expect(restored.map((entry) => entry.patch.scheduledStartMin)).toEqual([
      24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5,
    ]);
    expect(restored.every((entry) => entry.taskId === TASK_ID)).toBe(true);
    expect(handle.current?.canUndo).toBe(false);
    expect(await handle.current?.undoLast()).toBeNull();
  });

  it("offers an Undo toast whose action restores the previous patch", async () => {
    const restored: Array<{ taskId: TaskId; patch: TaskSchedulePatch }> = [];
    const notices: AgendaUndoNotice[] = [];
    const handle = await mountUndo({ restored, notices });
    if (!handle.current) throw new Error("undo controller missing");

    act(() => {
      handle.current?.recordScheduleChange(makeChange(3));
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toContain("Task 3");
    expect(notices[0]?.title).not.toBe("tasks.agendaUndoToast");

    act(() => {
      notices[0]?.onUndo();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(restored).toEqual([{ taskId: TASK_ID, patch: { scheduledStartMin: 3 } }]);
    expect(handle.current?.canUndo).toBe(false);
  });

  it("can record quietly, and clear() drops the whole ledger", async () => {
    const notices: AgendaUndoNotice[] = [];
    const handle = await mountUndo({ notices });
    if (!handle.current) throw new Error("undo controller missing");

    act(() => {
      handle.current?.recordScheduleChange(makeChange(1), { notify: false });
    });
    expect(notices).toHaveLength(0);
    expect(handle.current?.undoCount).toBe(1);

    act(() => {
      handle.current?.clear();
    });
    expect(handle.current?.undoCount).toBe(0);
    expect(handle.current?.canUndo).toBe(false);
  });

  it("bridges onto the app notifier shape", () => {
    const calls: Array<{ title: string; onUndo: () => void }> = [];
    const notifier = createAgendaUndoNotifier({
      withUndo: (options) => {
        calls.push(options);
      },
    });
    let undone = 0;
    notifier({ title: "Schedule updated", onUndo: () => { undone += 1; } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.title).toBe("Schedule updated");
    calls[0]?.onUndo();
    expect(undone).toBe(1);
  });
});

describe("Agenda keyboard shortcuts", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  async function mountKeyboard(calls: string[]): Promise<HTMLElement> {
    function Probe(): null {
      useAgendaKeyboard({
        onSelectView: (view) => calls.push(`view:${view}`),
        onToday: () => calls.push("today"),
        onStep: (direction) => calls.push(`step:${direction}`),
        onCreate: () => calls.push("create"),
        onUndo: () => calls.push("undo"),
      });
      return null;
    }
    rendered = await renderWithApp(<Probe />, {
      hotkeyScopes: ["shell", "workspace", "view:agenda"],
    });
    return rendered.container;
  }

  it("maps every shortcut key onto its command", () => {
    expect(AGENDA_VIEW_SHORTCUTS).toEqual({
      d: "timeGridDay",
      "3": "timeGridThreeDay",
      "5": "timeGridWorkWeek",
      w: "timeGridWeek",
      m: "dayGridMonth",
      a: "listWeek",
    });
    expect(AGENDA_KEYBOARD_EXEMPT_SELECTOR).toContain("input");
    expect(AGENDA_KEYBOARD_EXEMPT_SELECTOR).toContain("[contenteditable='true']");
    expect(AGENDA_KEYBOARD_EXEMPT_SELECTOR).toContain("[role='dialog']");
    expect(resolveAgendaKeyboardCommand({ key: "d" })).toEqual({ kind: "view", view: "timeGridDay" });
    expect(resolveAgendaKeyboardCommand({ key: "3" })).toEqual({ kind: "view", view: "timeGridThreeDay" });
    expect(resolveAgendaKeyboardCommand({ key: "5" })).toEqual({ kind: "view", view: "timeGridWorkWeek" });
    expect(resolveAgendaKeyboardCommand({ key: "w" })).toEqual({ kind: "view", view: "timeGridWeek" });
    expect(resolveAgendaKeyboardCommand({ key: "M" })).toEqual({ kind: "view", view: "dayGridMonth" });
    expect(resolveAgendaKeyboardCommand({ key: "a" })).toEqual({ kind: "view", view: "listWeek" });
    expect(resolveAgendaKeyboardCommand({ key: "t" })).toEqual({ kind: "today" });
    expect(resolveAgendaKeyboardCommand({ key: "c" })).toEqual({ kind: "create" });
    expect(resolveAgendaKeyboardCommand({ key: "ArrowLeft" })).toEqual({ kind: "step", direction: -1 });
    expect(resolveAgendaKeyboardCommand({ key: "ArrowRight" })).toEqual({ kind: "step", direction: 1 });
    expect(resolveAgendaKeyboardCommand({ key: "z", metaKey: true })).toEqual({ kind: "undo" });
    expect(resolveAgendaKeyboardCommand({ key: "z", ctrlKey: true })).toEqual({ kind: "undo" });
    expect(resolveAgendaKeyboardCommand({ key: "z", metaKey: true, shiftKey: true })).toBeNull();
    expect(resolveAgendaKeyboardCommand({ key: "z" })).toBeNull();
    expect(resolveAgendaKeyboardCommand({ key: "d", altKey: true })).toBeNull();
    expect(resolveAgendaKeyboardCommand({ key: "q" })).toBeNull();
    expect(resolveAgendaKeyboardCommand({ key: "d", defaultPrevented: true })).toBeNull();
  });

  it("fires view, range, create and undo actions from the window", async () => {
    const calls: string[] = [];
    await mountKeyboard(calls);

    expect(pressKey(harness.document.body, { key: "3" }).defaultPrevented).toBe(true);
    pressKey(harness.document.body, { key: "5" });
    pressKey(harness.document.body, { key: "d" });
    pressKey(harness.document.body, { key: "w" });
    pressKey(harness.document.body, { key: "m" });
    pressKey(harness.document.body, { key: "a" });
    pressKey(harness.document.body, { key: "t" });
    pressKey(harness.document.body, { key: "ArrowLeft" });
    pressKey(harness.document.body, { key: "ArrowRight" });
    pressKey(harness.document.body, { key: "c" });
    pressKey(harness.document.body, { key: "z", metaKey: true });

    expect(calls).toEqual([
      "view:timeGridThreeDay",
      "view:timeGridWorkWeek",
      "view:timeGridDay",
      "view:timeGridWeek",
      "view:dayGridMonth",
      "view:listWeek",
      "today",
      "step:-1",
      "step:1",
      "create",
      "undo",
    ]);
  });

  it("stays silent while typing or when a popover owns focus", async () => {
    const calls: string[] = [];
    const container = await mountKeyboard(calls);

    const input = harness.document.createElement("input");
    container.appendChild(input);
    pressKey(input, { key: "d" });

    const editable = harness.document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    container.appendChild(editable);
    pressKey(editable, { key: "t" });

    const dialog = harness.document.createElement("div");
    dialog.setAttribute("role", "dialog");
    container.appendChild(dialog);
    pressKey(dialog, { key: "c" });

    const optOut = harness.document.createElement("div");
    optOut.setAttribute("data-agenda-keyboard", "off");
    container.appendChild(optOut);
    pressKey(optOut, { key: "ArrowLeft" });
    pressKey(optOut, { key: "c" });

    const combobox = harness.document.createElement("div");
    combobox.setAttribute("role", "combobox");
    container.appendChild(combobox);
    pressKey(combobox, { key: "c" });

    expect(calls).toEqual([]);
    expect(isAgendaKeyboardExemptTarget(input)).toBe(true);
    expect(isAgendaKeyboardExemptTarget(editable)).toBe(true);
    expect(isAgendaKeyboardExemptTarget(dialog)).toBe(true);
    expect(isAgendaKeyboardExemptTarget(container)).toBe(false);
  });

  it("does not trigger Agenda single-key view or today shortcuts during ShellShortcutsBridge g * navigation chords", async () => {
    const calls: string[] = [];

    function AgendaProbe(): null {
      useAgendaKeyboard({
        onSelectView: (view) => calls.push(`view:${view}`),
        onToday: () => calls.push("today"),
        onStep: (direction) => calls.push(`step:${direction}`),
        onCreate: () => calls.push("create"),
        onUndo: () => calls.push("undo"),
      });
      return null;
    }

    // Mount AgendaProbe inside view:agenda scope (matches TasksWorkspaceContent inside workspace)
    rendered = await renderWithApp(
      <>
        <HotkeysProvider scope="view:agenda">
          <AgendaProbe />
        </HotkeysProvider>
        <ShellShortcutsBridge
          enableWorkspaceTabs={false}
          hideQuickCapture={false}
          isDesktop={false}
          isSettingsRoute={false}
          onNavigate={(to) => calls.push(`nav:${to}`)}
          onNavigateRawPath={(raw) => calls.push(`raw:${raw}`)}
          onOpenQuickCapture={() => calls.push("quick-capture")}
          onOpenShortcuts={() => calls.push("shortcuts")}
          onSetSidebarCollapsed={() => {}}
          onToggleCommandPalette={() => {}}
          onToggleRightRail={() => {}}
          onToggleSettingsModal={() => {}}
          pathname="/tasks"
          searchStr=""
          sidebarCollapsed={false}
        />
      </>,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );

    pressKey(harness.document.body, { key: "g" });
    pressKey(harness.document.body, { key: "d" });
    pressKey(harness.document.body, { key: "g" });
    pressKey(harness.document.body, { key: "i" });
    pressKey(harness.document.body, { key: "g" });
    pressKey(harness.document.body, { key: "t" });
    pressKey(harness.document.body, { key: "g" });
    pressKey(harness.document.body, { key: "w" });
    pressKey(harness.document.body, { key: "g" });
    pressKey(harness.document.body, { key: "m" });
    pressKey(harness.document.body, { key: "g" });
    pressKey(harness.document.body, { key: "a" });
    expect(calls).toEqual(["nav:/daily", "nav:/inbox"]);

    // Standalone keys after a chord completes or aborts still drive Agenda normally
    pressKey(harness.document.body, { key: "d" });
    pressKey(harness.document.body, { key: "t" });
    pressKey(harness.document.body, { key: "c" });
    expect(calls).toEqual(["nav:/daily", "nav:/inbox", "view:timeGridDay", "today", "create"]);
  });
});

function makeKernelEvents(task: TaskRecord): EventInput[] {
  return [
    {
      id: `task:${task.id}`,
      title: task.title,
      start: "2026-12-11T09:00:00",
      end: "2026-12-11T10:00:00",
      editable: true,
      className: "inkade-fc-task-event",
      extendedProps: { kind: "task", task, priority: task.priority },
    },
  ];
}

describe("AgendaCalendarKernel engine boundary", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  it("mounts FullCalendar behind Inkade hooks and renders a task block", async () => {
    const task = makeKernelTask();
    const selected: string[] = [];
    rendered = await renderWithApp(
      <AgendaCalendarKernel
        events={makeKernelEvents(task)}
        height={560}
        initialDate="2026-12-11"
        locale="en-US"
        onDragStateChange={(state) => selected.push(state ? `drag:${state.taskId}` : "idle")}
        slotDensity="compact"
        viewType="timeGridThreeDay"
        workHoursStart="09:00"
        workHoursEnd="18:00"
      />,
    );

    const kernel = rendered.container.querySelector<HTMLElement>("[data-agenda-kernel]");
    expect(kernel).not.toBeNull();
    expect(kernel?.getAttribute("data-agenda-density")).toBe("compact");
    expect(kernel?.querySelector(".inkade-fc-task-event")).not.toBeNull();
    expect(kernel?.querySelector(".inkade-fc-resizer-start")).not.toBeNull();
    expect(kernel?.querySelector(".inkade-fc-resizer-end")).not.toBeNull();
    expect(kernel?.querySelectorAll(".inkade-fc-slot-lane").length).toBeGreaterThan(0);
    expect(kernel?.querySelectorAll(".inkade-fc-slot-header").length).toBeGreaterThan(0);
    expect(selected).toEqual([]);
  });

  it("opens cross-page task_summary events when extended.task is null", async () => {
    const summaryId = asTaskId("tsk_cross_page_summary");
    const clicked: string[] = [];
    const openedSummary: TaskId[] = [];
    rendered = await renderWithApp(
      <AgendaCalendarKernel
        events={[
          {
            id: `task:${summaryId}`,
            title: "Cross-page scheduled task",
            start: "2026-12-11T10:00:00",
            end: "2026-12-11T11:00:00",
            editable: false,
            className: "inkade-fc-task-event",
            extendedProps: {
              kind: "task_summary",
              task: null,
              projection: {
                taskId: summaryId,
                task: null,
                taskKey: "TSK-42",
                title: "Cross-page scheduled task",
                spaceId: "spc_default",
                projectId: null,
                priority: "p2",
                scheduledDate: "2026-12-11",
                scheduledEndDate: null,
                scheduledStartMin: 600,
                scheduledSlot: "morning",
                durationMin: 60,
                timezone: "UTC",
                completed: false,
                recurrenceRule: null,
              },
            },
          },
        ]}
        height={560}
        initialDate="2026-12-11"
        locale="en-US"
        onEventClick={(info) => {
          if (info.kind === "task_summary") clicked.push(`${info.kind}:${info.taskId}`);
        }}
        onOpenTaskSummary={(taskId) => openedSummary.push(taskId)}
        viewType="timeGridDay"
        workHoursStart="09:00"
        workHoursEnd="18:00"
      />,
    );

    const pill = rendered.container.querySelector<HTMLElement>(".inkade-fc-task-event");
    expect(pill).not.toBeNull();
    clickElement(pill);
    expect(clicked).toEqual([`task_summary:${summaryId}`]);
    expect(openedSummary).toEqual([summaryId]);
  });

  it("renders horizontal left/right resize handles on editable all-day bars in month view", async () => {
    const task = makeKernelTask({
      scheduledDate: "2026-12-11",
      scheduledEndDate: "2026-12-13",
      scheduledStartMin: null,
      scheduledSlot: null,
    });
    rendered = await renderWithApp(
      <AgendaCalendarKernel
        events={[
          {
            id: `task:${task.id}`,
            title: task.title,
            start: "2026-12-11",
            end: "2026-12-14",
            allDay: true,
            editable: true,
            startEditable: true,
            durationEditable: true,
            className: "inkade-fc-task-event inkade-fc-untimed-event",
            extendedProps: { kind: "task", task, priority: task.priority },
          },
        ]}
        height={560}
        initialDate="2026-12-11"
        locale="en-US"
        viewType="dayGridMonth"
        workHoursStart="09:00"
        workHoursEnd="18:00"
      />,
    );
    const kernel = rendered.container.querySelector<HTMLElement>("[data-agenda-kernel]");
    expect(kernel?.querySelector(".inkade-fc-allday-resizer-start")).not.toBeNull();
    expect(kernel?.querySelector(".inkade-fc-allday-resizer-end")).not.toBeNull();
  });

  it("guards blank clicks with selectMinDistance >= 10, dismisses on single click, and creates on double-click", async () => {
    const blankClicks: number[] = [];
    const selections: string[] = [];
    let apiRef: { current: import("@fullcalendar/react").CalendarApi | null } = { current: null };
    rendered = await renderWithApp(
      <AgendaCalendarKernel
        events={[]}
        height={560}
        initialDate="2026-12-11"
        locale="en-US"
        onApiReady={(api) => {
          apiRef = { current: api };
        }}
        onBlankClick={() => blankClicks.push(1)}
        onSelectTimeRange={(sel) => selections.push(`${sel.scheduledDate}:${sel.allDay}`)}
        viewType="dayGridMonth"
        workHoursStart="09:00"
        workHoursEnd="18:00"
      />,
    );
    expect(AGENDA_SELECT_MIN_DISTANCE_PX).toBeGreaterThanOrEqual(10);
    expect(apiRef.current?.getOption("selectMinDistance")).toBe(10);

    const cell = rendered.container.querySelector<HTMLElement>('[data-date="2026-12-11"]');
    expect(cell).not.toBeNull();
    if (!cell || !apiRef.current) throw new Error("Expected calendar cell and API");

    const triggerDrag = (startX: number, startY: number, endX: number, endY: number) => {
      act(() => {
        cell.dispatchEvent(
          new MouseEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            clientX: startX,
            clientY: startY,
          }),
        );
        cell.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            clientX: startX,
            clientY: startY,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("pointermove", {
            bubbles: true,
            cancelable: true,
            buttons: 1,
            clientX: endX,
            clientY: endY,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            cancelable: true,
            buttons: 1,
            clientX: endX,
            clientY: endY,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: endX,
            clientY: endY,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("mouseup", {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: endX,
            clientY: endY,
          }),
        );
      });
    };

    // Single click (<10px movement) must NOT open create selection.
    triggerDrag(50, 50, 55, 52);
    expect(selections).toHaveLength(0);

    // D5 blank-click state machine: single click dismisses; fast second click on same cell creates.
    const first = resolveAgendaBlankClickAction({
      previous: null,
      key: "timed:2026-12-11T14:00:00",
      now: 1000,
      readonly: false,
    });
    expect(first.action).toBe("dismiss");
    expect(
      resolveAgendaBlankClickAction({
        previous: first.nextState,
        key: "timed:2026-12-11T14:00:00",
        now: 1250,
        readonly: false,
      }),
    ).toEqual({ action: "create", nextState: null });
    expect(
      resolveAgendaBlankClickAction({
        previous: first.nextState,
        key: "timed:2026-12-11T15:00:00",
        now: 1250,
        readonly: false,
      }).action,
    ).toBe("dismiss");
    expect(
      resolveAgendaBlankClickAction({
        previous: first.nextState,
        key: "timed:2026-12-11T14:00:00",
        now: 1500,
        readonly: false,
      }).action,
    ).toBe("dismiss");
    expect(
      resolveAgendaBlankClickAction({
        previous: first.nextState,
        key: "timed:2026-12-11T14:00:00",
        now: 1200,
        readonly: true,
      }).action,
    ).toBe("dismiss");

    const dateClickSelection = resolveAgendaDateClickSelection({
      allDay: false,
      date: new Date(2026, 11, 11, 14, 0, 0),
      dateStr: "2026-12-11T14:00:00",
      dayEl: cell,
      jsEvent: new MouseEvent("mouseup", { clientX: 120, clientY: 220 }),
      view: apiRef.current.view,
    });
    expect(dateClickSelection.scheduledDate).toBe("2026-12-11");
    expect(dateClickSelection.scheduledStartMin).toBe(14 * 60);
    expect(dateClickSelection.durationMin).toBe(30);
    expect(dateClickSelection.allDay).toBe(false);
  });

  it("renders AgendaCreatePopover without duplicating the time range label", async () => {
    rendered = await renderWithApp(
      <AgendaCreatePopover
        locale="en-US"
        onClose={() => undefined}
        onSubmit={() => undefined}
        selection={{
          scheduledDate: "2026-12-11",
          scheduledEndDate: null,
          scheduledStartMin: 14 * 60,
          durationMin: 90,
          allDay: false,
          start: new Date(2026, 11, 11, 14, 0),
          end: new Date(2026, 11, 11, 15, 30),
          anchorRect: { top: 100, left: 100, right: 100, bottom: 100, width: 0, height: 0 },
        }}
        todayDate="2026-12-11"
      />,
      { container: harness.container },
    );
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-create-popover"]',
    );
    expect(popover).not.toBeNull();
    expect(popover?.className).toContain("border-0");
    const matches = popover?.textContent?.match(/14:00 – 15:30/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(popover?.querySelector("p")).toBeNull();
    const scrollBody = popover?.querySelector('[data-testid="agenda-create-composer"]')?.parentElement;
    expect(scrollBody?.className).toContain("min-h-0");
    expect(scrollBody?.className).toContain("overflow-y-auto");
  });

});

describe("Agenda grid selection → composer patch", () => {
  function makeSelectInfo(options: {
    readonly start: Date;
    readonly end: Date;
    readonly allDay?: boolean;
    readonly clientX?: number;
    readonly clientY?: number;
  }): DateSelectInfo {
    return {
      start: options.start,
      end: options.end,
      startStr: "",
      endStr: "",
      allDay: options.allDay ?? false,
      jsEvent: { clientX: options.clientX ?? 0, clientY: options.clientY ?? 0 },
      view: { type: "timeGridWeek" },
    } as unknown as DateSelectInfo;
  }

  it("maps a dragged time range onto a 15-minute snapped schedule patch", () => {
    const selection = resolveAgendaSelection(
      makeSelectInfo({
        start: new Date(2026, 11, 11, 14, 0),
        end: new Date(2026, 11, 11, 15, 30),
        clientX: 320,
        clientY: 180,
      }),
    );
    expect(selection.scheduledDate).toBe("2026-12-11");
    expect(selection.scheduledStartMin).toBe(14 * 60);
    expect(selection.durationMin).toBe(90);
    expect(selection.allDay).toBe(false);
    expect(selection.anchorRect).toEqual({
      top: 180,
      left: 320,
      right: 320,
      bottom: 180,
      width: 0,
      height: 0,
    });
    expect(formatAgendaSelectionLabel(selection)).toBe("14:00 – 15:30");
  });

  it("falls back to the grid rect and the default block for all-day selections", () => {
    const selection = resolveAgendaSelection(
      makeSelectInfo({ start: new Date(2026, 11, 11), end: new Date(2026, 11, 12), allDay: true }),
      { top: 10, left: 20, right: 420, bottom: 310 },
    );
    expect(selection.scheduledStartMin).toBe(0);
    expect(selection.scheduledEndDate).toBeNull();
    expect(selection.durationMin).toBe(30);
    expect(selection.allDay).toBe(true);
    expect(selection.anchorRect).toMatchObject({ left: 20, width: 400, height: 300 });
    expect(formatAgendaSelectionLabel(selection)).toBe("");
  });

  it("forwards inclusive scheduledEndDate for multi-day month drag selections", () => {
    const selection = resolveAgendaSelection(
      makeSelectInfo({
        start: new Date(2026, 11, 11, 0, 0, 0),
        end: new Date(2026, 11, 14, 0, 0, 0),
        allDay: true,
      }),
    );
    expect(selection.scheduledDate).toBe("2026-12-11");
    expect(selection.scheduledEndDate).toBe("2026-12-13");
    expect(selection.allDay).toBe(true);
  });

  it("detects when a dragged block is released over the backlog rail", () => {
    const rail = { top: 40, left: 0, right: 280, bottom: 640 };
    expect(isClientPointInsideRect(120, 220, rail)).toBe(true);
    expect(isClientPointInsideRect(0, 40, rail)).toBe(true);
    expect(isClientPointInsideRect(120, 700, rail)).toBe(false);
    expect(isClientPointInsideRect(400, 200, rail)).toBe(false);
    expect(isClientPointInsideRect(120, 200, null)).toBe(false);
  });
});

describe("Agenda i18n coverage", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("serves every new Agenda string from the catalog instead of echoing keys", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    expect(translate("tasks.agendaThreeDayView")).toBe("3-Day");
    expect(translate("tasks.agendaWorkWeekView")).toBe("Work Week");
    expect(translate("tasks.agendaMonthView")).toBe("Month");
    expect(translate("tasks.agendaListView")).toBe("Schedule");
    expect(translate("tasks.agendaUnscheduleDropHint")).toContain("backlog rail");
    expect(translate("tasks.agendaEventTimeMeta", { time: "09:00", duration: "1h" })).toBe("09:00 · 1h");
    expect(translate("tasks.agendaSecondaryTimezoneTitle", { zone: "UTC+9" })).toBe(
      "Secondary time zone UTC+9",
    );
  });
});

describe("Agenda week header vs visible columns parity (M0)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("aligns resolveAgendaToolbarTitle with inclusive [start, end] across week start days, cross-year weeks, and work weeks", () => {
    // Monday-start cross-year week: 2026-12-28 (Mon) .. 2027-01-03 (Sun)
    expect(
      resolveAgendaToolbarTitle({
        calendarView: "timeGridWeek",
        activeDate: "2026-12-30",
        visibleRange: { start: "2026-12-28", end: "2027-01-03" },
        locale: "en-US",
      }),
    ).toBe("Dec 28, 2026 – Jan 3, 2027");
    expect(
      resolveAgendaToolbarTitle({
        calendarView: "timeGridWeek",
        activeDate: "2026-12-30",
        visibleRange: { start: "2026-12-28", end: "2027-01-03" },
        locale: "zh-CN",
      }),
    ).toBe("2026 年 12 月 28 日 – 2027 年 1 月 3 日");

    // Sunday-start cross-year week: 2026-12-27 (Sun) .. 2027-01-02 (Sat)
    expect(
      resolveAgendaToolbarTitle({
        calendarView: "timeGridWeek",
        activeDate: "2026-12-30",
        visibleRange: { start: "2026-12-27", end: "2027-01-02" },
        locale: "en-US",
      }),
    ).toBe("Dec 27, 2026 – Jan 2, 2027");

    // 5-day Work Week: 2026-04-06 (Mon) .. 2026-04-10 (Fri)
    expect(
      resolveAgendaToolbarTitle({
        calendarView: "timeGridWorkWeek",
        activeDate: "2026-04-08",
        visibleRange: { start: "2026-04-06", end: "2026-04-10" },
        locale: "en-US",
      }),
    ).toBe("Apr 6 – 10, 2026");
  });

  it("matches FullCalendar visible column bounds for both Monday and Sunday weekStartsOn on a cross-year week", async () => {
    for (const { weekStartsOn, expectedStart, expectedEnd, expectedTitle } of [
      {
        weekStartsOn: 1 as const,
        expectedStart: "2026-12-28",
        expectedEnd: "2027-01-03",
        expectedTitle: "Dec 28, 2026 – Jan 3, 2027",
      },
      {
        weekStartsOn: 0 as const,
        expectedStart: "2026-12-27",
        expectedEnd: "2027-01-02",
        expectedTitle: "Dec 27, 2026 – Jan 2, 2027",
      },
    ]) {
      harness = installWebDomHarness({ locale: "en-US" });
      const capturedRanges: Array<{ start: string; end: string }> = [];
      rendered = await renderWithApp(
        <AgendaCalendarKernel
          events={[]}
          initialDate="2026-12-30"
          locale="en-US"
          onDatesSet={(info) => {
            capturedRanges.push({
              start: info.startStr.slice(0, 10),
              end: shiftDailyDate(info.endStr.slice(0, 10), -1),
            });
          }}
          viewType="timeGridWeek"
          weekStartsOn={weekStartsOn}
        />,
        { container: harness.container },
      );

      const headerCols = [
        ...harness.container.querySelectorAll<HTMLElement>("[data-date]"),
      ]
        .map((el) => el.getAttribute("data-date")?.slice(0, 10) ?? "")
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
      const uniqueDates = [...new Set(headerCols)].sort();
      const latestRange = capturedRanges[capturedRanges.length - 1];
      expect(uniqueDates[0]).toBe(expectedStart);
      expect(uniqueDates[uniqueDates.length - 1]).toBe(expectedEnd);
      expect(latestRange).toEqual({ start: expectedStart, end: expectedEnd });
      expect(
        resolveAgendaToolbarTitle({
          calendarView: "timeGridWeek",
          activeDate: "2026-12-30",
          visibleRange: latestRange!,
          locale: "en-US",
        }),
      ).toBe(expectedTitle);

      await rendered.unmount();
      rendered = null;
      harness.cleanup();
      harness = null;
    }
  });
});

describe("AgendaCalendarKernel double-click pairing and trailing suppression", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  async function mountKernel(options: { readonly readonly?: boolean } = {}) {
    harness = installWebDomHarness({ locale: "en-US" });
    let api: import("@fullcalendar/react").CalendarApi | null = null;
    const blankClicks: number[] = [];
    const selections: string[] = [];
    rendered = await renderWithApp(
      <AgendaCalendarKernel
        events={[]}
        initialDate="2026-12-26"
        locale="en-US"
        onApiReady={(nextApi) => {
          api = nextApi;
        }}
        onBlankClick={() => blankClicks.push(1)}
        onSelectTimeRange={(sel) => selections.push(`${sel.scheduledDate}T${sel.scheduledStartMin}`)}
        readonly={options.readonly}
        viewType="timeGridDay"
      />,
      { container: harness.container },
    );
    const container = harness.container.querySelector<HTMLElement>("[data-agenda-kernel]");
    const cell = harness.container.querySelector<HTMLElement>(".inkade-fc-slot-lane");
    if (!api || !container || !cell) throw new Error("Expected calendar api, container, and slot lane");
    const dateClick = (api as import("@fullcalendar/react").CalendarApi).getOption("dateClick") as (
      info: import("@fullcalendar/react").DateClickInfo,
    ) => void;
    const fireDateClick = (dateStr: string, clientX: number, clientY: number) => {
      act(() => {
        dateClick({
          allDay: false,
          date: new Date(dateStr),
          dateStr,
          dayEl: cell,
          jsEvent: new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX, clientY }),
          view: (api as import("@fullcalendar/react").CalendarApi).view,
        });
      });
    };
    const fireDblClick = (target: Element, clientX: number, clientY: number) => {
      act(() => {
        target.dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX, clientY }),
        );
      });
    };
    return {
      api: api as import("@fullcalendar/react").CalendarApi,
      container,
      cell,
      blankClicks,
      selections,
      fireDateClick,
      fireDblClick,
    };
  }

  it("pairs fast dblclick -> dateClick #1 and suppresses trailing dateClick #2 on slow human dblclick", async () => {
    const k = await mountKernel();

    // 1. Fast (<16ms): native dblclick arrives before FullCalendar deferred dateClick #1
    k.fireDblClick(k.cell, 200, 300);
    expect(k.selections).toHaveLength(0);
    k.fireDateClick("2026-12-26T10:00:00", 200, 300);
    expect(k.selections).toHaveLength(1);
    expect(k.blankClicks).toHaveLength(0);

    // 2. Slow human (16ms < dt <= 400ms): dateClick #1 -> dblclick -> trailing dateClick #2
    k.fireDateClick("2026-12-26T11:00:00", 200, 420);
    expect(k.blankClicks).toHaveLength(1);
    k.fireDblClick(k.cell, 200, 420);
    expect(k.selections).toHaveLength(2);
    // Trailing dateClick #2 must be swallowed (must NOT call onBlankClick to dismiss popover or double-create)
    k.fireDateClick("2026-12-26T11:00:00", 200, 420);
    expect(k.selections).toHaveLength(2);
    expect(k.blankClicks).toHaveLength(1);
  });

  it("suppresses trailing native dblclick after dateClick #2 create so immediate single-click stays dismiss-only", async () => {
    const k = await mountKernel();

    k.fireDateClick("2026-12-26T11:00:00", 220, 400);
    k.fireDateClick("2026-12-26T11:00:00", 220, 400);
    expect(k.selections).toHaveLength(1);
    expect(k.blankClicks).toHaveLength(1);

    // Trailing native dblclick must NOT re-arm pendingNativeDblClickRef
    k.fireDblClick(k.cell, 220, 400);
    expect(k.selections).toHaveLength(1);

    // Immediate single click on the same cell after Esc must only dismiss, never open create
    k.fireDateClick("2026-12-26T11:00:00", 220, 400);
    expect(k.selections).toHaveLength(1);
    expect(k.blankClicks).toHaveLength(2);
  });

  it("ignores dblclick on SVG descendants of interactive controls and clears blank state on datesSet/eventClick/readonly", async () => {
    const k = await mountKernel();
    const svgNS = "http://www.w3.org/2000/svg";
    for (const [className, time] of [
      ["inkade-fc-task-event", "12:00:00"],
      ["inkade-fc-slot-header", "12:15:00"],
      ["fc-col-header-cell", "12:30:00"],
    ] as const) {
      const host = document.createElement("div");
      host.className = className;
      const svg = document.createElementNS(svgNS, "svg");
      const path = document.createElementNS(svgNS, "path");
      svg.appendChild(path);
      host.appendChild(svg);
      k.container.appendChild(host);
      k.fireDblClick(path, 300, 300);
      k.fireDateClick(`2026-12-26T${time}`, 300, 300);
    }
    const checkbox = document.createElement("div");
    checkbox.setAttribute("role", "checkbox");
    const cbSvg = document.createElementNS(svgNS, "svg");
    const cbPath = document.createElementNS(svgNS, "path");
    cbSvg.appendChild(cbPath);
    checkbox.appendChild(cbSvg);
    k.container.appendChild(checkbox);
    k.fireDblClick(cbPath, 320, 320);
    k.fireDateClick("2026-12-26T12:45:00", 320, 320);
    expect(k.selections).toHaveLength(0);

    // Non-finite pointer coords must not pair with native dblclick
    const dateClick = k.api.getOption("dateClick") as (
      info: import("@fullcalendar/react").DateClickInfo,
    ) => void;
    act(() => {
      dateClick({
        allDay: false,
        date: new Date("2026-12-26T13:00:00"),
        dateStr: "2026-12-26T13:00:00",
        dayEl: k.cell,
        jsEvent: {
          clientX: Number.NaN,
          clientY: Number.NaN,
          preventDefault: () => undefined,
          stopPropagation: () => undefined,
        } as unknown as MouseEvent,
        view: k.api.view,
      });
    });
    k.fireDblClick(k.cell, 0, 0);
    expect(k.selections).toHaveLength(0);

    // datesSet clears pending blank-click state
    k.fireDateClick("2026-12-26T14:00:00", 240, 500);
    const datesSet = k.api.getOption("datesSet") as (info: import("@fullcalendar/react").DatesSetInfo) => void;
    act(() => {
      datesSet({
        start: new Date("2026-12-26T00:00:00"),
        end: new Date("2026-12-27T00:00:00"),
        startStr: "2026-12-26T00:00:00",
        endStr: "2026-12-27T00:00:00",
        timeZone: "local",
        view: k.api.view,
      });
    });
    k.fireDblClick(k.cell, 240, 500);
    expect(k.selections).toHaveLength(0);

    // eventClick clears pending blank-click state
    k.fireDateClick("2026-12-26T14:30:00", 260, 520);
    const eventClick = k.api.getOption("eventClick") as (info: import("@fullcalendar/react").EventClickInfo) => void;
    type EventArg = Parameters<typeof eventClick>[0]["event"];
    const noopEvent = { id: "evt_noop", extendedProps: {} } as unknown as EventArg;
    act(() => {
      eventClick({
        el: k.cell,
        event: noopEvent,
        jsEvent: new MouseEvent("click"),
        view: k.api.view,
      });
    });
    k.fireDblClick(k.cell, 260, 520);
    expect(k.selections).toHaveLength(0);

    // readonly never arms or fires double-click creation
    await rendered!.unmount();
    rendered = null;
    harness!.cleanup();
    harness = null;
    const ro = await mountKernel({ readonly: true });
    ro.fireDateClick("2026-12-26T15:00:00", 200, 300);
    ro.fireDblClick(ro.cell, 200, 300);
    ro.fireDateClick("2026-12-26T15:00:00", 200, 300);
    expect(ro.selections).toHaveLength(0);
  });
});
