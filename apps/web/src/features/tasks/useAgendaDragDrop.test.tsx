import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type {
  EventDropInfo,
  EventReceiveInfo,
  EventResizeDoneInfo,
} from "@fullcalendar/react";
import { asTaskId, type TaskRecord } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestTask } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { resolveAgendaAccent } from "./agenda/agenda-event-colors.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { resolveAgendaDragEventData, useAgendaDragDrop } from "./useAgendaDragDrop.ts";

const TASK_ID = asTaskId("tsk_agenda_task");

function makeAgendaTask(): TaskRecord {
  return makeTestTask({
    id: TASK_ID,
    title: "Agenda task",
    durationMin: 30,
  });
}

function makeEvent(task: TaskRecord) {
  return {
    id: task.id,
    start: new Date(2026, 0, 2, 9, 0, 0),
    end: new Date(2026, 0, 2, 9, 30, 0),
    allDay: false,
    extendedProps: { kind: "task", task },
    remove: mock(),
  };
}

function makeDropInfo(task: TaskRecord): {
  readonly info: EventDropInfo;
  readonly revert: ReturnType<typeof mock>;
  readonly event: ReturnType<typeof makeEvent>;
} {
  const event = makeEvent(task);
  const revert = mock();
  return {
    info: {
      event,
      revert,
      delta: { days: 1 },
      draggedEl: document.createElement("div"),
      jsEvent: new MouseEvent("drop"),
      oldEvent: event,
      view: { calendar: null },
    } as unknown as EventDropInfo,
    revert,
    event,
  };
}

function makeReceiveInfo(task: TaskRecord): {
  readonly info: EventReceiveInfo;
  readonly event: ReturnType<typeof makeEvent>;
} {
  const event = makeEvent(task);
  const draggedEl = document.createElement("div");
  draggedEl.setAttribute("data-fc-task-id", task.id);
  return {
    info: {
      event,
      draggedEl,
      revert: mock(),
      view: { calendar: null },
      jsEvent: new Event("drop"),
    } as unknown as EventReceiveInfo,
    event,
  };
}

function makeResizeInfo(
  task: TaskRecord,
  eventOverrides: Partial<ReturnType<typeof makeEvent>> = {},
): {
  readonly info: EventResizeDoneInfo;
  readonly revert: ReturnType<typeof mock>;
} {
  const event = { ...makeEvent(task), ...eventOverrides };
  const revert = mock();
  return {
    info: {
      event,
      revert,
      endDelta: null,
      startDelta: null,
      jsEvent: new Event("mouseup"),
      view: { calendar: null },
    } as unknown as EventResizeDoneInfo,
    revert,
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type AgendaHandles = ReturnType<typeof useAgendaDragDrop>;

describe("useAgendaDragDrop V2 rollback wiring", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function renderAgenda(
    onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>,
  ): Promise<{ readonly handles: AgendaHandles; readonly unmount: () => Promise<void> }> {
    const task = makeAgendaTask();
    const handle: { current: AgendaHandles | null } = { current: null };
    function Probe(): null {
      handle.current = useAgendaDragDrop({
        anytimeRef: { current: null },
        readonly: false,
        tasksById: new Map([[TASK_ID, task]]),
        onApplySchedule: ({ task: changed, patch }) => onUpdateSchedule(changed, patch),
      });
      return null;
    }
    const rendered = await renderWithApp(<Probe />);
    expect(handle.current).not.toBeNull();
    return { handles: handle.current!, unmount: () => rendered.unmount() };
  }

  test("a rejected reschedule reverts the dropped event", async () => {
    const deferred = createDeferred<void>();
    const { handles, unmount } = await renderAgenda(() => deferred.promise);
    const { info, revert } = makeDropInfo(makeAgendaTask());

    await act(async () => {
      handles.handleEventDrop(info);
      await Promise.resolve();
    });
    expect(revert).not.toHaveBeenCalled();

    await act(async () => {
      deferred.reject(new Error("reschedule failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(revert).toHaveBeenCalledTimes(1);

    await unmount();
  });

  test("a successful reschedule keeps the dropped event in place", async () => {
    const deferred = createDeferred<void>();
    const patches: TaskSchedulePatch[] = [];
    const { handles, unmount } = await renderAgenda((_task, patch) => {
      patches.push(patch);
      return deferred.promise;
    });
    const { info, revert } = makeDropInfo(makeAgendaTask());

    await act(async () => {
      handles.handleEventDrop(info);
      await Promise.resolve();
      deferred.resolve(undefined);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(patches).toHaveLength(1);
    expect(patches[0]?.scheduledDate).toBe("2026-01-02");
    expect(revert).not.toHaveBeenCalled();

    await unmount();
  });

  test("a rejected resize reverts the resized event", async () => {
    const { handles, unmount } = await renderAgenda(() => Promise.reject(new Error("nope")));
    const { info, revert } = makeResizeInfo(makeAgendaTask());

    await act(async () => {
      handles.handleEventResize(info);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(revert).toHaveBeenCalledTimes(1);
    await unmount();
  });

  test("handleEventReceive retires the FullCalendar mirror immediately and keeps the real block", async () => {
    const deferred = createDeferred<void>();
    const patches: TaskSchedulePatch[] = [];
    const { handles, unmount } = await renderAgenda((_task, patch) => {
      patches.push(patch);
      return deferred.promise;
    });
    const { info, event } = makeReceiveInfo(makeAgendaTask());

    await act(async () => {
      handles.handleEventReceive(info);
      await Promise.resolve();
    });
    // The optimistic mirror is only a preview; the projected pill takes over on the next render.
    expect(event.remove).toHaveBeenCalledTimes(1);
    expect(patches).toHaveLength(1);
    expect(patches[0]?.scheduledDate).toBe("2026-01-02");

    await act(async () => {
      deferred.resolve(undefined);
      await Promise.resolve();
    });
    expect(event.remove).toHaveBeenCalledTimes(1);
    await unmount();
  });

  test("resolveAgendaDragEventData preserves inkade pill className and semantic color", () => {
    const task = makeAgendaTask();
    const draggedEl = document.createElement("div");
    draggedEl.setAttribute("data-fc-task-id", task.id);
    draggedEl.setAttribute("data-fc-title", task.title);
    draggedEl.setAttribute("data-fc-duration-min", "45");

    const data = resolveAgendaDragEventData(draggedEl, {
      tasksById: new Map([[task.id, task]]),
      colorMode: "space",
    });

    expect(data.className).toContain("inkade-fc-task-event");
    expect(data.color).toBe(
      resolveAgendaAccent({
        mode: "space",
        taskId: task.id,
        spaceId: task.spaceId,
        projectId: task.projectId,
        priority: task.priority,
      }),
    );
    expect(data.duration).toEqual({ minutes: 45 });
  });

  test("handleEventResize supports extending and shrinking all-day multi-day spans", async () => {
    const patches: TaskSchedulePatch[] = [];
    const { handles, unmount } = await renderAgenda((_task, patch) => {
      patches.push(patch);
    });
    const allDayTask = makeTestTask({
      id: TASK_ID,
      title: "Multi-day task",
      scheduledDate: "2026-01-02",
      scheduledEndDate: null,
      scheduledStartMin: null,
      scheduledSlot: null,
      durationMin: null,
    });

    const { info: extendInfo } = makeResizeInfo(allDayTask, {
      start: new Date(2026, 0, 2, 0, 0, 0),
      end: new Date(2026, 0, 5, 0, 0, 0),
      allDay: true,
    });
    const { info: shrinkInfo } = makeResizeInfo(
      { ...allDayTask, scheduledEndDate: "2026-01-04" },
      {
        start: new Date(2026, 0, 2, 0, 0, 0),
        end: new Date(2026, 0, 3, 0, 0, 0),
        allDay: true,
      },
    );

    await act(async () => {
      handles.handleEventResize(extendInfo);
      await Promise.resolve();
      handles.handleEventResize(shrinkInfo);
      await Promise.resolve();
    });

    expect(patches).toEqual([
      {
        scheduledDate: "2026-01-02",
        scheduledEndDate: "2026-01-04",
        scheduledStartMin: null,
        scheduledSlot: null,
      },
      {
        scheduledDate: "2026-01-02",
        scheduledEndDate: null,
        scheduledStartMin: null,
        scheduledSlot: null,
      },
    ]);
    await unmount();
  });

  test("handleEventDrop clears scheduledEndDate when dragging a multi-day task onto a timed slot", async () => {
    const patches: TaskSchedulePatch[] = [];
    const { handles, unmount } = await renderAgenda((_task, patch) => {
      patches.push(patch);
    });
    const multiDayTask = makeTestTask({
      id: TASK_ID,
      title: "Spanning task",
      scheduledDate: "2026-01-02",
      scheduledEndDate: "2026-01-04",
      scheduledStartMin: null,
      scheduledSlot: null,
      durationMin: 30,
    });
    const { info } = makeDropInfo(multiDayTask);

    await act(async () => {
      handles.handleEventDrop(info);
      await Promise.resolve();
    });

    expect(patches[0]).toMatchObject({
      scheduledDate: "2026-01-02",
      scheduledEndDate: null,
      durationMin: 30,
    });
    await unmount();
  });
});
