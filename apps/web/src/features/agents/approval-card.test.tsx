import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asApprovalId } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ApprovalCard } from "./ApprovalCard.tsx";

describe("ApprovalCard interaction & timer stability", () => {
  let cleanup: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (cleanup) {
      await cleanup();
      cleanup = null;
    }
  });

  it("maintains a single countdown setInterval instead of recreating on every tick", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;

    let setIntervalCalls = 0;
    let activeCallback: (() => void) | null = null;

    globalThis.setInterval = ((cb: TimerHandler) => {
      setIntervalCalls += 1;
      activeCallback =
        typeof cb === "function"
          ? () => {
              (cb as () => void)();
            }
          : null;
      return 999 as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = () => {
      activeCallback = null;
    };

    try {
      const expiresAt = new Date(Date.now() + 10_000).toISOString();
      const handle = await renderWithApp(
        <ApprovalCard
          approval={{
            id: asApprovalId("apr_1"),
            action: "write_file",
            risk: "medium",
            expiresAt,
            question: "Edit notes",
          }}
          onDecision={() => {}}
        />,
        { container: harness.container },
      );
      cleanup = async () => {
        await handle.unmount();
      };

      expect(setIntervalCalls).toBe(1);
      expect(activeCallback).not.toBeNull();

      // Simulate 3 timer ticks; effect must NOT clear & recreate interval on remainingMs ticks
      await act(async () => {
        activeCallback?.();
        await Promise.resolve();
        activeCallback?.();
        await Promise.resolve();
        activeCallback?.();
        await Promise.resolve();
      });

      expect(setIntervalCalls).toBe(1);
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
      if (cleanup) {
        await cleanup();
        cleanup = null;
      }
      harness.cleanup();
    }
  });
});
