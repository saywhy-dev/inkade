import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type {
  EventDropInfo,
  EventReceiveInfo,
  EventResizeDoneInfo,
} from "@fullcalendar/react";
import type { WorkspaceTaskItem } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { useAgendaDragDrop } from "./useAgendaDragDrop.ts";

const TASK_ID = "nod_agenda_task";

function makeTaskItem(): WorkspaceTaskItem {
  return {
    node: {
      id: TASK_ID,
      durationMin: 30,
    },
    document: { id: "doc_task", title: "Agenda task" },
  } as unknown as WorkspaceTaskItem;
}

function makeEvent(item: WorkspaceTaskItem) {
  return {
    id: TASK_ID,
    start: new Date(2026, 0, 2, 9, 0, 0),
    end: new Date(2026, 0, 2, 9, 30, 0),
    allDay: false,
    extendedProps: { kind: "task", item },
    remove: mock(),
  };
}

function makeDropInfo(item: WorkspaceTaskItem): {
  readonly info: EventDropInfo;
  readonly revert: ReturnType<typeof mock>;
  readonly event: ReturnType<typeof makeEvent>;
} {
  const event = makeEvent(item);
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

function makeReceiveInfo(item: WorkspaceTaskItem): {
  readonly info: EventReceiveInfo;
  readonly event: ReturnType<typeof makeEvent>;
} {
  const event = makeEvent(item);
  const draggedEl = document.createElement("div");
  draggedEl.setAttribute("data-fc-task-id", TASK_ID);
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

function makeResizeInfo(item: WorkspaceTaskItem): {
  readonly info: EventResizeDoneInfo;
  readonly revert: ReturnType<typeof mock>;
} {
  const event = makeEvent(item);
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

describe("useAgendaDragDrop rollback wiring", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function renderAgenda(
    onUpdateSchedule: (item: WorkspaceTaskItem, patch: TaskSchedulePatch) => void | Promise<void>,
  ): Promise<{ readonly handles: AgendaHandles; readonly unmount: () => Promise<void> }> {
    const item = makeTaskItem();
    const handle: { current: AgendaHandles | null } = { current: null };
    function Probe(): null {
      handle.current = useAgendaDragDrop({
        anytimeRef: { current: null },
        readonly: false,
        tasksByTargetId: new Map([[TASK_ID, item]]),
        onUpdateSchedule,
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
    const { info, revert } = makeDropInfo(makeTaskItem());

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
    const { handles, unmount } = await renderAgenda((_item, patch) => {
      patches.push(patch);
      return deferred.promise;
    });
    const { info, revert } = makeDropInfo(makeTaskItem());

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
    const { info, revert } = makeResizeInfo(makeTaskItem());

    await act(async () => {
      handles.handleEventResize(info);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(revert).toHaveBeenCalledTimes(1);

    await unmount();
  });

  test("drop-from-anytime keeps the projected event until the write settles", async () => {
    const deferred = createDeferred<void>();
    const { handles, unmount } = await renderAgenda(() => deferred.promise);
    const { info, event } = makeReceiveInfo(makeTaskItem());

    await act(async () => {
      handles.handleEventReceive(info);
      await Promise.resolve();
    });
    expect(event.remove).not.toHaveBeenCalled();

    await act(async () => {
      deferred.resolve(undefined);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(event.remove).toHaveBeenCalledTimes(1);

    await unmount();
  });

  test("drop-from-anytime removes the ghost event when the write fails", async () => {
    const deferred = createDeferred<void>();
    const { handles, unmount } = await renderAgenda(() => deferred.promise);
    const { info, event } = makeReceiveInfo(makeTaskItem());

    await act(async () => {
      handles.handleEventReceive(info);
      await Promise.resolve();
    });
    expect(event.remove).not.toHaveBeenCalled();

    await act(async () => {
      deferred.reject(new Error("offline"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(event.remove).toHaveBeenCalledTimes(1);

    await unmount();
  });
});
