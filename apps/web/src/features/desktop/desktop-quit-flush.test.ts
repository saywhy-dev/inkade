import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { TauriRuntimeBridge } from "@inkade/desktop/bridge";
import { act, createElement } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  CONFIRM_QUIT_COMMAND,
  flushBeforeDesktopQuit,
  PREPARE_QUIT_EVENT,
  useDesktopQuitFlushHandler,
} from "./desktop-quit-flush.ts";

describe("desktop quit-flush handshake", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("flushes editors, local drafts, and sync queue in order before invoking confirm_quit", async () => {
    const order: string[] = [];
    const invocations: Array<{ readonly cmd: string; readonly args?: Record<string, unknown> | undefined }> = [];
    const runtime: Pick<TauriRuntimeBridge, "invoke"> = {
      invoke: (cmd, args) => {
        order.push(`invoke:${cmd}`);
        invocations.push({ cmd, args });
        return Promise.resolve(undefined as never);
      },
    };

    const result = await flushBeforeDesktopQuit({
      runtime,
      payload: { generation: 7, timeoutMs: 2500 },
      hasUnsavedChanges: () => {
        order.push("check-unsaved");
        return true;
      },
      flushEditors: () => {
        order.push("flush-editors");
      },
      syncEngine: {
        flushLocalDraftsNow: async () => {
          order.push("flush-drafts");
          await Promise.resolve();
        },
        syncNow: async () => {
          order.push("sync-now");
          await Promise.resolve();
        },
      },
    });

    expect(result).toEqual({
      generation: 7,
      hadUnsavedChanges: true,
      flushedSync: true,
      timedOut: false,
      confirmed: true,
    });
    expect(order).toEqual([
      "check-unsaved",
      "flush-editors",
      "flush-drafts",
      "sync-now",
      `invoke:${CONFIRM_QUIT_COMMAND}`,
    ]);
    expect(invocations).toEqual([{ cmd: CONFIRM_QUIT_COMMAND, args: { generation: 7 } }]);
  });

  it("still acknowledges confirm_quit when flush hangs past timeout or throws", async () => {
    const confirmedGenerations: Array<unknown> = [];
    const runtime: Pick<TauriRuntimeBridge, "invoke"> = {
      invoke: (_cmd, args) => {
        confirmedGenerations.push(args?.["generation"]);
        return Promise.resolve(undefined as never);
      },
    };

    const timedOutResult = await flushBeforeDesktopQuit({
      runtime,
      payload: { generation: 2, timeoutMs: 300 },
      timeoutMs: 25,
      syncEngine: {
        flushLocalDraftsNow: () => new Promise<void>(() => undefined),
      },
    });
    expect(timedOutResult.timedOut).toBe(true);
    expect(timedOutResult.flushedSync).toBe(false);
    expect(timedOutResult.confirmed).toBe(true);

    const erroredResult = await flushBeforeDesktopQuit({
      runtime,
      payload: { generation: 3 },
      flushEditors: () => {
        throw new Error("editor boom");
      },
      syncEngine: {
        flushLocalDraftsNow: () => Promise.reject(new Error("draft boom")),
      },
    });
    expect(erroredResult.timedOut).toBe(false);
    expect(erroredResult.flushedSync).toBe(false);
    expect(erroredResult.confirmed).toBe(true);
    expect(confirmedGenerations).toEqual([2, 3]);
  });

  it("subscribes to inkade://prepare-quit and guards repeated events with single-flight execution", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let listener: ((payload: unknown) => void) | null = null;
    let resolveDraftFlush: (() => void) | null = null;
    let flushCalls = 0;
    const confirmed: Array<Record<string, unknown> | undefined> = [];

    const runtime: TauriRuntimeBridge = {
      invoke: (cmd, args) => {
        if (cmd === CONFIRM_QUIT_COMMAND) confirmed.push(args);
        return Promise.resolve(undefined as never);
      },
      listen: (event, cb) => {
        if (event === PREPARE_QUIT_EVENT) listener = cb;
        return Promise.resolve(() => {
          listener = null;
        });
      },
    };

    const syncEngine = {
      flushLocalDraftsNow: () => {
        flushCalls += 1;
        return new Promise<void>((resolve) => {
          resolveDraftFlush = resolve;
        });
      },
    };

    function Harness(): null {
      useDesktopQuitFlushHandler({ runtime, syncEngine });
      return null;
    }

    const handle = await renderWithApp(createElement(Harness), { container: harness.container });
    try {
      await waitForCondition(() => listener !== null, { label: "prepare-quit listener registered" });
      act(() => {
        listener?.({ generation: 11, timeoutMs: 2500 });
        listener?.({ generation: 11, timeoutMs: 2500 });
      });

      await waitForCondition(() => resolveDraftFlush !== null, { label: "draft flush started" });
      expect(flushCalls).toBe(1);

      act(() => {
        resolveDraftFlush?.();
      });
      await waitForCondition(() => confirmed.length === 1, { label: "confirm_quit invoked once" });
      expect(confirmed).toEqual([{ generation: 11 }]);
    } finally {
      await handle.unmount();
    }
  });
});
