import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asCalendarEventId,
  asCalendarSubId,
  asTaskId,
  type CalendarEventInstance,
  type CreateFocusSessionInput,
  type FocusSessionRecord,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { makeTestTask, WEB_TEST_ISO } from "../../../test-utils/factories.ts";
import { createTestInkadeClient } from "../../../test-utils/factories.ts";
import { createInkadeSkin, InkadePaperScopeProvider, InkadeSkinBoundary } from "@inkade/ui";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { AgendaEventCard } from "./AgendaEventCard.tsx";
import { AgendaEventPopover, type AgendaEventPopoverTarget } from "./AgendaEventPopover.tsx";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function findButton(container: ParentNode, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Expected a button labelled ${label}`);
  return button;
}

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return makeTestTask({
    id: asTaskId("tsk_popover"),
    title: "Deep work",
    scheduledDate: "2026-12-11",
    scheduledStartMin: 9 * 60,
    scheduledSlot: "morning",
    durationMin: 45,
    priority: "p2",
    timezone: "UTC",
    ...overrides,
  });
}

function makeExternal(): CalendarEventInstance {
  return {
    id: "evt_pop",
    eventId: asCalendarEventId("cev_pop"),
    subscriptionId: asCalendarSubId("cal_pop"),
    subscriptionName: "Team ICS",
    color: "#2563eb",
    uid: "uid-pop",
    title: "Design review",
    description: "Bring the updated prototype.",
    location: "javascript:alert(1)",
    startAt: new Date(2026, 11, 11, 15, 0, 0).toISOString(),
    endAt: new Date(2026, 11, 11, 16, 0, 0).toISOString(),
    allDay: false,
    timezone: null,
    recurring: false,
    readOnly: true,
  };
}

describe("AgendaEventPopover anchored quick edit", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;
  let anchor: HTMLButtonElement;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  interface MountOptions {
    readonly readonly?: boolean;
    readonly task?: TaskRecord;
    readonly target?: AgendaEventPopoverTarget;
  }

  async function mount(options: MountOptions = {}) {
    harness = installWebDomHarness({ locale: "en-US" });
    anchor = harness.document.createElement("button");
    harness.document.body.appendChild(anchor);
    const task = options.task ?? makeTask();
    const dashboard = {
      updates: [] as { readonly task: TaskRecord; readonly patch: TaskSchedulePatch }[],
      titles: [] as { readonly task: TaskRecord; readonly patch: UpdateTaskInput }[],
      toggles: [] as boolean[],
      unscheduled: [] as string[],
      duplicated: [] as string[],
      opened: [] as string[],
      jumps: [] as string[],
      closed: 0,
      focus: [] as { readonly mode: string; readonly plannedMinutes: number | null }[],
    };
    const client = createTestInkadeClient();
    client.tasks.startFocusSession = (input: CreateFocusSessionInput) => {
      dashboard.focus.push({
        mode: input.mode ?? "pomodoro",
        plannedMinutes: input.plannedMinutes ?? null,
      });
      return Promise.resolve({ id: "fcs_1" } as unknown as FocusSessionRecord);
    };
    const target: AgendaEventPopoverTarget =
      options.target ?? { kind: "task", task, anchorEl: anchor };
    rendered = await renderWithApp(
      <AgendaEventPopover
        onClose={() => {
          dashboard.closed += 1;
        }}
        onDuplicate={(next) => dashboard.duplicated.push(next.id)}
        onJumpToDate={(date) => dashboard.jumps.push(date)}
        onOpenDetail={(next) => dashboard.opened.push(next.id)}
        onOpenSourceTask={(next) => dashboard.opened.push(next.id)}
        onToggleComplete={(_next, value) => dashboard.toggles.push(value)}
        onUnschedule={(next) => dashboard.unscheduled.push(next.id)}
        onUpdateSchedule={(next, patch) => {
          dashboard.updates.push({ task: next, patch });
        }}
        onUpdateTitle={(next, title) => {
          dashboard.titles.push({ task: next, patch: { title } });
        }}
        readonly={options.readonly ?? false}
        target={target}
      />,
      { client, container: harness.container },
    );
    return { dashboard, task, client };
  }

  it("anchors next to the clicked block and edits duration, priority, and completion in place", async () => {
    const { dashboard } = await mount();
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    );
    expect(popover).not.toBeNull();
    expect(popover?.hasAttribute("data-agenda-anchored-popover")).toBe(true);
    const input = popover!.querySelector<HTMLInputElement>('[data-testid="agenda-popover-title"]');
    expect(input?.value).toBe("Deep work");
    expect(popover!.textContent).toContain("09:00 – 09:45");
    expect(popover!.querySelectorAll('[data-slot="segmented-control"]')).toHaveLength(2);
    expect(popover!.querySelector('[data-priority-option="p1"] svg, [data-priority-option="p1"] span.rounded-full')).not.toBeNull();

    click(findButton(popover!, "1h"));
    expect(dashboard.updates[0]?.patch).toEqual({ durationMin: 60 });

    click(findButton(popover!, "P1"));
    expect(dashboard.updates[1]?.patch).toEqual({ priority: "p1" });

    click(popover!.querySelector("[role='checkbox']"));
    expect(dashboard.toggles).toEqual([true]);
  });

  it("renames inline on Enter and launches a Pomodoro without leaving the Agenda", async () => {
    const { dashboard } = await mount();
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    )!;
    const input = popover.querySelector<HTMLInputElement>('[data-testid="agenda-popover-title"]')!;
    const descriptor = Object.getOwnPropertyDescriptor(
      harness.window.HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      descriptor?.set?.call(input, "Deeper work");
      input.dispatchEvent(new harness.window.Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(
        new harness.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(dashboard.titles[0]?.patch.title).toBe("Deeper work");

    await act(async () => {
      findButton(popover, "Pomodoro 25m").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.focus[0]).toEqual({ mode: "pomodoro", plannedMinutes: 25 });
    await act(async () => {
      findButton(popover, "Deep work 50m").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.focus[1]).toEqual({ mode: "deep_work", plannedMinutes: 50 });
  });

  it("ignores Enter during CJK IME composition (isComposing or keyCode 229) without committing or blurring", async () => {
    const { dashboard } = await mount();
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    )!;
    const input = popover.querySelector<HTMLInputElement>('[data-testid="agenda-popover-title"]')!;
    input.focus();
    const descriptor = Object.getOwnPropertyDescriptor(
      harness.window.HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      descriptor?.set?.call(input, "中文标题");
      input.dispatchEvent(new harness.window.Event("input", { bubbles: true }));
    });

    const composingEnter = new harness.window.KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    const keyCode229Enter = new harness.window.KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: false,
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(composingEnter);
      input.dispatchEvent(keyCode229Enter);
    });
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(keyCode229Enter.defaultPrevented).toBe(false);
    expect(dashboard.titles).toHaveLength(0);
    expect(harness.document.activeElement).toBe(input);

    act(() => {
      input.dispatchEvent(
        new harness.window.KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: false,
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(dashboard.titles[0]?.patch.title).toBe("中文标题");
    expect(harness.document.activeElement).not.toBe(input);
  });

  it("unschedules, duplicates, and escalates to the full detail drawer", async () => {
    const { dashboard, task } = await mount();
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    )!;
    click(findButton(popover, "Unschedule"));
    expect(dashboard.unscheduled).toEqual([task.id]);
    click(findButton(popover, "Duplicate"));
    expect(dashboard.duplicated).toEqual([task.id]);
    click(findButton(popover, "Full details"));
    expect(dashboard.opened).toEqual([task.id]);
  });

  it("renders external meetings read-only with a safe location link only", async () => {
    await mount({
      target: {
        kind: "external",
        instance: makeExternal(),
        subscriptionName: "Team ICS",
        anchorEl: anchor,
      },
    });
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    )!;
    expect(popover.textContent).toContain("Design review");
    expect(popover.textContent).toContain("Team ICS");
    expect(popover.textContent).toContain("Bring the updated prototype.");
    expect(popover.querySelector("[role='checkbox']")).toBeNull();
    expect(popover.querySelector("a")).toBeNull();
    expect(popover.textContent).toContain("javascript:alert(1)");
  });

  it("explains a virtual recurrence preview and routes back to the source task", async () => {
    const task = makeTask({ recurrenceRule: "weekly" });
    const { dashboard } = await mount({
      target: {
        kind: "recurrence_preview",
        task,
        occurrenceDate: "2026-12-18",
        anchorEl: anchor,
      },
    });
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    )!;
    expect(popover.textContent).toContain("Upcoming recurring preview");
    expect(popover.textContent).toContain("2026-12-18");
    click(findButton(popover, "Jump to task"));
    expect(dashboard.jumps).toEqual(["2026-12-11"]);
    click(findButton(popover, "Full details"));
    expect(dashboard.opened).toEqual([task.id]);
  });

  it("hides mutation actions in read-only mode", async () => {
    await mount({ readonly: true });
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    )!;
    expect(popover.textContent).not.toContain("Unschedule");
    expect(popover.textContent).not.toContain("Duplicate");
    expect(popover.textContent).not.toContain("Pomodoro 25m");
    expect(popover.querySelector("[role='checkbox']")?.hasAttribute("data-disabled")).toBe(true);
  });

  it("hides minute duration chips for all-day tasks, supports switching to timed, and renders date range pickers", async () => {
    const { dashboard } = await mount({
      task: makeTask({
        scheduledDate: "2026-12-11",
        scheduledEndDate: null,
        scheduledStartMin: null,
        scheduledSlot: null,
        durationMin: null,
      }),
    });
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    );
    expect(popover).not.toBeNull();
    if (!popover) throw new Error("Expected agenda-event-popover");
    expect(popover.querySelectorAll("[data-agenda-duration-step]")).toHaveLength(0);
    // Only priority segmented control remains for all-day tasks.
    expect(popover.querySelectorAll('[data-slot="segmented-control"]')).toHaveLength(1);
    expect(popover.querySelector('[data-testid="agenda-popover-allday-dates"]')).not.toBeNull();
    expect(popover.querySelector('[data-testid="agenda-popover-start-date"]')).not.toBeNull();
    expect(popover.querySelector('[data-testid="agenda-popover-end-date"]')).not.toBeNull();
    expect(
      popover.querySelector('[data-testid="agenda-popover-schedule-pill"]')?.textContent,
    ).toBe("All day");
    expect(popover.textContent).not.toContain("45m");

    click(popover.querySelector('[data-testid="agenda-popover-all-day-toggle"]'));
    expect(dashboard.updates[0]?.patch).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: null,
      scheduledStartMin: 9 * 60,
      scheduledSlot: "morning",
      durationMin: 30,
    });
  });

  it("treats multi-day spanning tasks as all-day and lets timed tasks switch to all-day", async () => {
    const { dashboard } = await mount({
      task: makeTask({
        scheduledDate: "2026-12-11",
        scheduledEndDate: "2026-12-13",
        scheduledStartMin: 9 * 60,
        durationMin: 45,
      }),
    });
    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    );
    expect(popover).not.toBeNull();
    if (!popover) throw new Error("Expected agenda-event-popover");
    expect(popover.querySelectorAll("[data-agenda-duration-step]")).toHaveLength(0);
    expect(
      popover.querySelector('[data-testid="agenda-popover-schedule-pill"]')?.textContent,
    ).toBe("2026-12-11 – 2026-12-13 · All day");

    await rendered?.unmount();
    rendered = null;
    harness.cleanup();

    const timedMount = await mount();
    const timedPopover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-event-popover"]',
    );
    expect(timedPopover).not.toBeNull();
    if (!timedPopover) throw new Error("Expected agenda-event-popover");
    click(timedPopover.querySelector('[data-testid="agenda-popover-all-day-toggle"]'));
    expect(timedMount.dashboard.updates[0]?.patch).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: null,
      scheduledStartMin: null,
      scheduledSlot: null,
    });
    expect(dashboard.updates).toHaveLength(0);
  });
});

describe("AgendaEventPopover title editing guard", () => {
  it("keeps the previous title when the draft is empty", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    const anchor = harness.document.createElement("button");
    harness.document.body.appendChild(anchor);
    const titles: string[] = [];
    const handle = await renderWithApp(
      <AgendaEventPopover
        onClose={() => undefined}
        onDuplicate={() => undefined}
        onJumpToDate={() => undefined}
        onOpenDetail={() => undefined}
        onOpenSourceTask={() => undefined}
        onToggleComplete={() => undefined}
        onUnschedule={() => undefined}
        onUpdateSchedule={() => undefined}
        onUpdateTitle={(_task, title) => {
          titles.push(title);
        }}
        readonly={false}
        target={{ kind: "task", task: makeTask({ updatedAt: WEB_TEST_ISO }), anchorEl: anchor }}
      />,
      { container: harness.container },
    );
    try {
      const popover = harness.document.body.querySelector<HTMLElement>(
        '[data-testid="agenda-event-popover"]',
      )!;
      const input = popover.querySelector<HTMLInputElement>('[data-testid="agenda-popover-title"]')!;
      const descriptor = Object.getOwnPropertyDescriptor(
        harness.window.HTMLInputElement.prototype,
        "value",
      );
      act(() => {
        descriptor?.set?.call(input, "   ");
        input.dispatchEvent(new harness.window.Event("input", { bubbles: true }));
      });
      act(() => {
        input.dispatchEvent(new harness.window.Event("focusout", { bubbles: true }));
      });
      expect(titles).toEqual([]);
      expect(input.value).toBe("Deep work");
    } finally {
      await handle.unmount();
      harness.cleanup();
    }
  });

  it("propagates InkadePortal skin scope onto AgendaAnchoredPopover and includes pl-1.5 on AgendaEventCard", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    const linearSkin = createInkadeSkin({ id: "linear" });
    const handle = await renderWithApp(
      <InkadeSkinBoundary skin={linearSkin}>
        <InkadePaperScopeProvider sepia>
          <div data-icon-pack="lucide" data-skin="linear">
            <button data-testid="skin-anchor-btn" type="button">
              Anchor
            </button>
            <AgendaEventCard
              model={{
                kind: "task",
                title: "Event Padding Check",
                startMin: 540,
                durationMin: 30,
                allDay: false,
                completed: false,
                priority: "p2",
                calendarName: null,
              }}
            />
          </div>
        </InkadePaperScopeProvider>
      </InkadeSkinBoundary>,
      { container: harness.container },
    );
    try {
      const eventCard = harness.container.querySelector<HTMLElement>(".inkade-fc-event-card");
      expect(eventCard?.className).toContain("pl-1.5");
      const anchorBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="skin-anchor-btn"]',
      )!;

      await handle.rerender(
        <InkadeSkinBoundary skin={linearSkin}>
          <InkadePaperScopeProvider sepia>
            <div data-icon-pack="lucide" data-skin="linear">
              <button data-testid="skin-anchor-btn" type="button">
                Anchor
              </button>
              <AgendaEventPopover
                onClose={() => undefined}
                onDuplicate={() => undefined}
                onJumpToDate={() => undefined}
                onOpenDetail={() => undefined}
                onOpenSourceTask={() => undefined}
                onToggleComplete={() => undefined}
                onUnschedule={() => undefined}
                onUpdateSchedule={() => undefined}
                onUpdateTitle={() => undefined}
                readonly={false}
                target={{ kind: "task", task: makeTask(), anchorEl: anchorBtn }}
              />
            </div>
          </InkadePaperScopeProvider>
        </InkadeSkinBoundary>,
      );

      const popover = harness.document.body.querySelector<HTMLElement>(
        '[data-testid="agenda-event-popover"]',
      );
      expect(popover).not.toBeNull();
      const portalHost = popover!.closest<HTMLElement>('[data-inkade-portal="true"]');
      expect(portalHost).not.toBeNull();
      expect(portalHost?.getAttribute("data-skin")).toBe("linear");
      expect(portalHost?.getAttribute("data-fixed-light")).toBeNull();
      expect(portalHost?.getAttribute("data-icon-pack")).toBe("lucide");
      expect(portalHost?.classList.contains("inkade-paper-sepia")).toBe(true);
      expect(portalHost?.getAttribute("data-inkade-ui-overlay")).toBe("true");
    } finally {
      await handle.unmount();
      harness.cleanup();
    }
  });
});
