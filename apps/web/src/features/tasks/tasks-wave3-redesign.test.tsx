import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, asTaskId, type TaskRecord } from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestTask, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TaskItemCard } from "./TaskItemCard.tsx";
import {
  AGENDA_CALENDAR_COMPACT_HEIGHT,
  AGENDA_CALENDAR_FALLBACK_HEIGHT,
  resolveAgendaCalendarHeight,
} from "./agenda/agenda-responsive.ts";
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

  it("keeps the Agenda flex-driven on desktop and gives it a real height below lg", () => {
    expect(resolveAgendaCalendarHeight(true, true)).toBeNull();
    expect(resolveAgendaCalendarHeight(false, true)).toBe(AGENDA_CALENDAR_FALLBACK_HEIGHT);
    expect(resolveAgendaCalendarHeight(false, false)).toBe(AGENDA_CALENDAR_COMPACT_HEIGHT);
    expect(AGENDA_CALENDAR_FALLBACK_HEIGHT).toBeGreaterThan(AGENDA_CALENDAR_COMPACT_HEIGHT);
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
    expect(shellClass).toContain("rounded-md");
    expect(shellClass).not.toContain("border-b");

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
      const card = harness.container.querySelector<HTMLElement>('[data-slot="task-item-card"]');
      expect(card?.className).toContain("rounded-md");
      expect(card?.className).not.toContain("border-b");
      expect(card?.closest(".border-b")).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
