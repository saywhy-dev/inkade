import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { createInkadeNotifier, type ToastManagerLike } from "./notifier.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function createFakeToastManager() {
  const added: Array<Parameters<ToastManagerLike["add"]>[0]> = [];
  const closed: string[] = [];
  let seq = 0;

  const manager: ToastManagerLike = {
    add: (opts) => {
      seq += 1;
      added.push(opts);
      return `toast_${seq}`;
    },
    close: (id) => {
      if (id) closed.push(id);
    },
  };

  return { manager, added, closed };
}

describe("createInkadeNotifier", () => {
  it("emits success, info, warning, and error toasts with unified timeouts and error title+description", () => {
    const { manager, added } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);

    notifier.success("Saved");
    notifier.info("Offline mode", "Queued locally");
    notifier.warning("Permission changed", "Read-only token");
    notifier.error("Upload failed", new Error("503 Service Unavailable"));
    notifier.error("Generic failure");

    expect(added[0]).toEqual({ title: "Saved", type: "success", timeout: 3000 });
    expect(added[1]).toEqual({
      title: "Offline mode",
      description: "Queued locally",
      type: "info",
      timeout: 4000,
    });
    expect(added[2]).toEqual({
      title: "Permission changed",
      description: "Read-only token",
      type: "warning",
      timeout: 6000,
    });
    expect(added[3]).toEqual({
      title: "Upload failed",
      description: "503 Service Unavailable",
      type: "error",
      timeout: 5000,
    });
    expect(added[4]).toEqual({
      title: "Generic failure",
      type: "error",
      timeout: 5000,
    });
  });

  it("closes withAction toast before invoking onAction", () => {
    const { manager, added, closed } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);
    const events: string[] = [];

    const origClose = manager.close;
    manager.close = (id) => {
      origClose(id);
      events.push(`close:${id}`);
    };

    notifier.withAction({
      title: "Saved to Inbox",
      actionLabel: "Open",
      onAction: () => events.push("action"),
    });

    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("success");
    expect(added[0]?.timeout).toBe(6000);
    expect(added[0]?.actionProps?.children).toBe("Open");

    added[0]?.actionProps?.onClick?.({} as never);
    expect(closed).toEqual(["toast_1"]);
    expect(events).toEqual(["close:toast_1", "action"]);
  });

  it("closes withUndo toast before executing onUndo and surfaces failure via error toast", async () => {
    const { manager, added, closed } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);
    const capturedClose: Array<() => void> = [];
    let undoRuns = 0;

    notifier.withUndo({
      title: "Moved document",
      undoLabel: "Revert",
      undoErrorTitle: "Could not revert",
      description: ({ close }) => {
        capturedClose.push(close);
        return "Open link";
      },
      onUndo: () => {
        undoRuns += 1;
        return Promise.reject(new Error("Network offline"));
      },
    });

    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("info");
    expect(added[0]?.timeout).toBe(5000);
    expect(added[0]?.description).toBe("Open link");
    expect(added[0]?.actionProps?.children).toBe("Revert");

    expect(capturedClose).toHaveLength(1);
    capturedClose[0]?.();
    expect(closed).toEqual(["toast_1"]);

    added[0]?.actionProps?.onClick?.({} as never);
    await Promise.resolve();
    await Promise.resolve();
    expect(undoRuns).toBe(1);
    expect(closed).toEqual(["toast_1", "toast_1"]);
    expect(added[1]).toEqual({
      title: "Could not revert",
      description: "Network offline",
      type: "error",
      timeout: 5000,
    });
  });

  it("falls back to localized pleaseRetry when withUndo rejection has no readable error message", async () => {
    const { manager, added } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);

    notifier.withUndo({
      title: "Archived item",
      undoErrorTitle: "Undo archive failed",
      onUndo: () => Promise.reject(new Error("   ")),
    });

    added[0]?.actionProps?.onClick?.({} as never);
    await Promise.resolve();
    await Promise.resolve();

    expect(added[1]).toEqual({
      title: "Undo archive failed",
      description: "Please try again",
      type: "error",
      timeout: 5000,
    });
  });
});
