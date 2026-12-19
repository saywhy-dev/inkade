import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, asTaskId, type TaskRecord } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { makeTestTask } from "../../../test-utils/factories.ts";
import { createTestInkadeClient } from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { AgendaPlanningSidebar } from "./AgendaPlanningSidebar.tsx";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function makeTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return makeTestTask({
    id: asTaskId(id),
    title: `Task ${id}`,
    spaceId: asSpaceId("spc_work"),
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: 60,
    timezone: "UTC",
    ...overrides,
  });
}

describe("AgendaPlanningSidebar", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  interface MountOptions {
    readonly collapsed?: boolean;
    readonly plannedMin?: number;
    readonly tasks?: readonly TaskRecord[];
    readonly busyDates?: ReadonlySet<string>;
  }

  async function mount(options: MountOptions = {}) {
    harness = installWebDomHarness({ locale: "en-US" });
    const dashboard = {
      selected: [] as string[],
      collapsedToggles: 0,
      colorModes: [] as string[],
      schedules: [] as TaskSchedulePatch[],
      toggled: [] as boolean[],
    };
    const client = createTestInkadeClient();
    client.calendar.listSubscriptions = () => Promise.resolve([]);
    rendered = await renderWithApp(
      <AgendaPlanningSidebar
        activeDate="2026-12-11"
        backlogTasks={
          options.tasks ?? [
            makeTask("tsk_unscheduled"),
            makeTask("tsk_overdue", {
              scheduledDate: "2026-12-01",
              dueDate: "2026-12-02",
              priority: "p1",
            }),
          ]
        }
        busyDates={options.busyDates ?? new Set(["2026-12-15"])}
        collapsed={options.collapsed ?? false}
        colorMode="space"
        dragActive={false}
        locale="en-US"
        onColorModeChange={(mode) => dashboard.colorModes.push(mode)}
        onSelectDate={(date) => dashboard.selected.push(date)}
        onToggleCollapsed={() => {
          dashboard.collapsedToggles += 1;
        }}
        onToggleComplete={(_task, next) => {
          dashboard.toggled.push(next);
        }}
        onUpdateSchedule={(_task, patch) => {
          dashboard.schedules.push(patch);
        }}
        plannedMin={options.plannedMin ?? 600}
        readonly={false}
        rangeEnd="2026-12-13"
        rangeStart="2026-12-07"
        schedulePendingTaskId={null}
        todayDate="2026-12-11"
        unscheduleDropZoneRef={{ current: null }}
        weekStartsOn={1}
        workHoursEnd="18:00"
        workHoursStart="09:00"
      />,
      { client, container: harness.container },
    );
    return dashboard;
  }

  it("shares the 40px tasks-agenda pane seam with the calendar toolbar", async () => {
    await mount();
    const rail = harness.container.querySelector<HTMLElement>('[data-testid="agenda-anytime-rail"]');
    expect(rail).not.toBeNull();
    expect(rail?.getAttribute("data-agenda-sidebar-state")).toBe("expanded");
    const header = rail!.querySelector<HTMLElement>('[data-pane-header="true"]');
    expect(header?.getAttribute("data-pane-seam-group")).toBe("tasks-agenda");
    expect(header?.className).toContain("h-[var(--inkade-pane-header-h)]");
    expect(header?.className).not.toContain("flex-wrap");
  });

  it("paints the Mini Month busy dots and jumps the calendar on click", async () => {
    const dashboard = await mount();
    const miniMonth = harness.container.querySelector<HTMLElement>('[data-testid="agenda-mini-month"]');
    expect(miniMonth).not.toBeNull();
    const busyDay = miniMonth!.querySelector<HTMLElement>('[data-agenda-mini-day="2026-12-15"]');
    expect(busyDay?.getAttribute("data-busy")).toBe("true");
    expect(busyDay?.querySelector("[data-agenda-mini-busy-dot]")).not.toBeNull();
    expect(
      miniMonth!.querySelector('[data-agenda-mini-day="2026-12-11"]')?.getAttribute("data-agenda-mini-in-range"),
    ).toBe("true");

    click(miniMonth!.querySelector('[data-agenda-mini-day="2026-12-20"]'));
    expect(dashboard.selected).toEqual(["2026-12-20"]);
  });

  it("shows the daily capacity meter and flags overload against working hours", async () => {
    await mount({ plannedMin: 600 });
    const meter = harness.container.querySelector<HTMLElement>('[data-testid="agenda-capacity-meter"]');
    expect(meter).not.toBeNull();
    expect(meter?.textContent).toContain("Planned 10h / 9h");
    expect(meter?.querySelector("[data-agenda-capacity-overload]")).not.toBeNull();
    expect(meter?.querySelector("[data-overloaded='true']")).not.toBeNull();
    expect(
      meter?.querySelector<HTMLElement>("[data-agenda-capacity-bar]")?.style.width,
    ).toBe("100%");
  });

  it("gives the backlog section a real flex column host and tuned capacity/list spacing for independent scrolling", async () => {
    await mount({ plannedMin: 0 });
    const host = harness.container.querySelector<HTMLElement>('[data-testid="agenda-backlog-section-host"]');
    expect(host?.className).toContain("flex");
    expect(host?.className).toContain("flex-col");
    expect(host?.className).toContain("min-h-0");
    expect(host?.className).toContain("flex-1");

    const meter = harness.container.querySelector<HTMLElement>('[data-testid="agenda-capacity-meter"]');
    expect(meter?.className).toContain("pt-2");
    const track = meter?.querySelector<HTMLElement>("[data-agenda-capacity-bar]")?.parentElement;
    expect(track?.className).toContain("h-1.5");
    expect(track?.className).toContain("bg-muted-foreground/20");
    expect(track?.className).toContain("ring-1");

    const miniMonth = harness.container.querySelector<HTMLElement>('[data-testid="agenda-mini-month"]');
    expect(miniMonth?.className).toContain("shrink-0");
    expect(miniMonth?.parentElement?.className).toContain("overflow-hidden");
    expect(miniMonth?.parentElement?.className).not.toContain("overflow-y-auto");

    const list = harness.container.querySelector<HTMLElement>('[data-testid="agenda-backlog-list"]');
    expect(list?.getAttribute("data-control-ui")).toBe("scroll-area");
    expect(list?.getAttribute("data-lock-axis")).toBe("x");
    expect(list?.getAttribute("data-scrollbar-gutter")).toBe("auto");
    expect(list?.className).toContain("min-h-[120px]");
    expect(list?.className).toContain("flex-1");
    const listContent = list?.querySelector<HTMLElement>('[data-slot="content"]');
    expect(listContent?.className).toContain("pt-2");
    expect(listContent?.className).toContain("px-2.5");
  });

  it("filters the pool by bucket and keeps drag payload attributes on rows", async () => {
    await mount({ plannedMin: 0 });
    const pool = harness.container.querySelector<HTMLElement>('[data-testid="agenda-anytime-rail"]')!;
    expect(pool.textContent).toContain("Task tsk_unscheduled");
    expect(pool.textContent).toContain("Task tsk_overdue");
    const row = pool.querySelector<HTMLElement>('[data-fc-task-id="tsk_unscheduled"]');
    expect(row?.getAttribute("data-fc-duration-min")).toBe("60");
    expect(row?.getAttribute("data-fc-title")).toBe("Task tsk_unscheduled");

    click(pool.querySelector('[data-agenda-backlog-bucket="overdue"]'));
    expect(pool.textContent).not.toContain("Task tsk_unscheduled");
    expect(pool.textContent).toContain("Task tsk_overdue");

    click(pool.querySelector('[data-agenda-backlog-bucket="unscheduled"]'));
    expect(pool.textContent).toContain("Task tsk_unscheduled");
    expect(pool.textContent).not.toContain("Task tsk_overdue");

    // Priority dimension narrows to P1 work.
    click(pool.querySelector('[data-agenda-backlog-bucket="all"]'));
    expect(pool.querySelectorAll('[data-slot="segmented-control"]')).toHaveLength(1);
    expect(pool.querySelectorAll('[data-slot="segmented-control-item"]')).toHaveLength(3);
    expect(pool.querySelectorAll('button[aria-label="All Spaces"], [role="combobox"]')).toHaveLength(0);
  });

  it("keeps Calendar Layers out of the planning sidebar and highlights Mini Month today + week hover", async () => {
    await mount();
    const rail = harness.container.querySelector<HTMLElement>('[data-testid="agenda-anytime-rail"]')!;
    const layersToggle = [...rail.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Calendar layers",
    );
    expect(layersToggle).toBeUndefined();
    expect(rail.querySelector('[data-testid="agenda-calendar-layers"]')).toBeNull();

    const miniMonth = rail.querySelector<HTMLElement>('[data-testid="agenda-mini-month"]')!;
    const todayCell = miniMonth.querySelector<HTMLElement>('[data-agenda-mini-day="2026-12-11"]')!;
    expect(todayCell.className).toContain("ring-1");
    expect(todayCell.className).toContain("ring-primary/60");
    const activeWeekCell = miniMonth.querySelector<HTMLElement>('[data-agenda-mini-day="2026-12-08"]')!;
    expect(activeWeekCell.className).toContain("bg-primary/10");
    expect(activeWeekCell.className).toContain("hover:bg-primary/18");
  });

  it("collapses to a 48px rail that keeps the seam header and re-expands", async () => {
    const dashboard = await mount({ collapsed: true });
    const rail = harness.container.querySelector<HTMLElement>('[data-testid="agenda-anytime-rail"]');
    expect(rail?.getAttribute("data-agenda-sidebar-state")).toBe("collapsed");
    expect(rail?.querySelector('[data-pane-header="true"]')?.getAttribute("data-pane-seam-group")).toBe(
      "tasks-agenda",
    );
    expect(harness.container.querySelector('[data-testid="agenda-mini-month"]')).toBeNull();
    const expand = rail!.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]');
    click(expand);
    expect(dashboard.collapsedToggles).toBe(1);
  });

  it("keeps shrink-0 on AgendaBacklogSection cards and fixed chrome when 25+ backlog items are rendered", async () => {
    const manyTasks = Array.from({ length: 26 }, (_, idx) => makeTask(`tsk_bulk_${idx + 1}`));
    await mount({ tasks: manyTasks });
    const list = harness.container.querySelector<HTMLElement>('[data-testid="agenda-backlog-list"]')!;
    const cards = [...list.querySelectorAll<HTMLElement>('[data-fc-task-id]')];
    expect(cards).toHaveLength(26);
    for (const card of cards) {
      expect(card.className).toContain("shrink-0");
    }
    const meter = harness.container.querySelector<HTMLElement>('[data-testid="agenda-capacity-meter"]');
    expect(meter?.className).toContain("shrink-0");
  });
});
