import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  cancelScheduledRuntimeDispose,
  scheduleRuntimeDispose,
  type DisposableRuntime,
} from "./WebSyncProvider.tsx";

describe("deferred sync runtime disposal", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("StrictMode's cleanup + immediate remount never disposes the runtime", async () => {
    const dispose = mock(() => Promise.resolve());
    const runtime: DisposableRuntime = { dispose };

    // mount -> cleanup -> mount in the same commit
    scheduleRuntimeDispose(runtime);
    cancelScheduledRuntimeDispose(runtime);
    scheduleRuntimeDispose(runtime);
    cancelScheduledRuntimeDispose(runtime);

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(dispose).not.toHaveBeenCalled();
  });

  test("a real unmount still disposes, exactly once", async () => {
    const dispose = mock(() => Promise.resolve());
    const runtime: DisposableRuntime = { dispose };

    scheduleRuntimeDispose(runtime);
    await waitForCondition(() => dispose.mock.calls.length === 1);

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
