import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, asTaskId, type TaskRecord } from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace, makeTestTask, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { TasksAgendaView, useAgendaCalendarHeight } from "./TasksAgendaView.tsx";
import { resolveTaskCardShellClass } from "./task-card-derivations.ts";
import {
  buildTasksBoardColumns,
  computeBoardDropSchedulePatch,
} from "./tasks-board-helpers.ts";

function makeTask(params: {
  readonly id: string;
  readonly title: string;
  readonly priority?: "p1" | "p2" | "p3" | "p4" | "none";
  readonly completed?: boolean;
  readonly scheduledDate?: string | null;
  readonly dueDate?: string | null;
  readonly durationMin?: number | null;
}): TaskRecord {
  return makeTestTask({
    id: asTaskId(params.id),
    spaceId: asSpaceId("spc_work"),
    title: params.title,
    priority: params.priority ?? "none",
    completedAt: params.completed ? WEB_TEST_ISO : null,
    scheduledDate: params.scheduledDate === undefined ? "2026-12-11" : params.scheduledDate,
    dueDate: params.dueDate ?? null,
    durationMin: params.durationMin ?? null,
    tags: ["ops"],
  });
}

describe("Tasks V2 Wave 3.2 redesign", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("measures desktop Agenda height deterministically via ResizeObserver", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let measuredContainerHeight = 824;
    let resizeObserverCallback: (() => void) | null = null;
    const origGlobalResizeObserver = globalThis.ResizeObserver;
    const origWindowResizeObserver: unknown = Reflect.get(harness.window, "ResizeObserver");
    class TrackingResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeObserverCallback = () => cb([], this);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Reflect.set(harness.window, "ResizeObserver", TrackingResizeObserver);
    globalThis.ResizeObserver = TrackingResizeObserver;

    const prevHeightDesc = Object.getOwnPropertyDescriptor(
      harness.window.HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(harness.window.HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("inkade-fc-container") ? measuredContainerHeight : 0;
      },
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), []);
    queryClient.setQueryData(
      inkadeQueryKeys.calendarEvents({ start: "2026-12-10T00:00:00Z", end: "2026-12-18T23:59:59Z" }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.calendarEvents({ start: "2026-12-11T00:00:00Z", end: "2026-12-12T00:00:00Z" }),
      [],
    );

    const DesktopMeasureProbe = () => {
      const ref = { current: null as HTMLDivElement | null };
      const elRef = (node: HTMLDivElement | null) => {
        ref.current = node;
      };
      const height = useAgendaCalendarHeight(ref, true, true);
      return (
        <div
          className="inkade-fc-container"
          data-measured-height={height === null ? "null" : String(height)}
          data-testid="agenda-height-probe"
          ref={elRef}
        />
      );
    };

    try {
      const spacesById = new Map([
        [asSpaceId("spc_work"), makeTestSpace({ id: asSpaceId("spc_work"), name: "Work" })],
      ]);
      const handle = await renderWithApp(
        <>
          <DesktopMeasureProbe />
          <TasksAgendaView
            onOpenDetail={() => {}}
            onToggleComplete={() => {}}
            onUpdateSchedule={() => {}}
            spacesById={spacesById}
            tasks={[]}
            todayDate="2026-12-11"
          />
        </>,
        { container: harness.container, queryClient },
      );

      try {
        const probe = harness.container.querySelector('[data-testid="agenda-height-probe"]');
        expect(probe?.getAttribute("data-measured-height")).toBe("824");

        measuredContainerHeight = 910;
        await act(async () => {
          resizeObserverCallback?.();
          await Promise.resolve();
        });
        expect(probe?.getAttribute("data-measured-height")).toBe("910");
      } finally {
        await handle.unmount();
      }
    } finally {
      if (prevHeightDesc) {
        Object.defineProperty(harness.window.HTMLElement.prototype, "clientHeight", prevHeightDesc);
      }
      globalThis.ResizeObserver = origGlobalResizeObserver;
      Reflect.set(harness.window, "ResizeObserver", origWindowResizeObserver);
    }
  });

  it("computes single-row shell geometry and preserves future schedule dates on Board drop", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const futureTask = makeTask({
      id: "tsk_future",
      title: "Next week task",
      scheduledDate: "2026-12-18",
    });

    const cols = buildTasksBoardColumns({
      tasks: [futureTask],
      groupBy: "schedule",
      todayDate: "2026-12-11",
      t: translate,
    });
    const upcomingCol = cols.find((c) => c.id === "schedule:upcoming");
    expect(upcomingCol).toBeDefined();
    expect(computeBoardDropSchedulePatch(futureTask, upcomingCol!, "schedule", "2026-12-11")).toBeNull();

    const shellClass = resolveTaskCardShellClass({
      compact: false,
      showDetails: false,
      recentlyCompleted: false,
      checkedForBatch: false,
      selected: false,
      draggable: false,
      readonly: false,
      isDragging: false,
    });
    expect(shellClass).toContain("gap-0");

    const handle = await renderWithApp(
      <TaskItemCard
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        showDetails={false}
        task={futureTask}
        todayDate="2026-12-11"
      />,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Next week task");
    } finally {
      await handle.unmount();
    }
  });
});
