import { afterEach, describe, expect, test } from "bun:test";
import type { MarkdownMirrorRunResult } from "@inkade/desktop/bridge";
import { inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, StrictMode, useEffect } from "react";
import { createRoot } from "../../test-utils/bootstrap-dom.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../../test-utils/factories.ts";
import {
  createMirrorSchedulerRuntime,
  disposeAppMirrorSchedulerRuntime,
  ensureAppMirrorSchedulerRuntime,
  useAppMirrorSchedulerRuntime,
  type MirrorSchedulerRuntime,
  type MirrorSchedulerRuntimeOptions,
} from "./mirror-scheduler-runtime.ts";
import { writePersistedMirrorState, type PersistedMarkdownMirrorState } from "./mirror-config.ts";

const FIVE_MINUTES_MS = 5 * 60_000;
const FIFTEEN_MINUTES_MS = 15 * 60_000;

interface FakeClock {
  advance(ms: number): Promise<void>;
  pendingTimers(): number;
  setCalls(): number;
  clearCalls(): number;
  restore(): void;
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 16; index += 1) {
    await Promise.resolve();
  }
}

/**
 * Replaces only `setInterval`/`clearInterval` so the scheduler can be driven deterministically
 * without any test-only production seam.
 */
function installFakeIntervals(): FakeClock {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let now = 0;
  let nextId = 1;
  let setCount = 0;
  let clearCount = 0;
  const timers = new Map<number, { readonly fn: () => void; readonly interval: number; due: number }>();

  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    setCount += 1;
    const id = nextId;
    nextId += 1;
    const interval = Math.max(1, Number(ms) || 1);
    timers.set(id, { fn, interval, due: now + interval });
    return id as unknown as ReturnType<typeof setInterval>;
  }) as typeof globalThis.setInterval;

  globalThis.clearInterval = ((id: number) => {
    clearCount += 1;
    timers.delete(id);
  }) as typeof globalThis.clearInterval;

  return {
    async advance(ms: number): Promise<void> {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.due <= target)
          .sort((left, right) => left[1].due - right[1].due)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.due;
        timer.due = now + timer.interval;
        if (!timers.has(id)) continue;
        timer.fn();
        await flushMicrotasks();
      }
      now = target;
      await flushMicrotasks();
    },
    pendingTimers(): number {
      return timers.size;
    },
    setCalls(): number {
      return setCount;
    },
    clearCalls(): number {
      return clearCount;
    },
    restore(): void {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    },
  };
}

function makeRunResult(mirroredAt: string): MarkdownMirrorRunResult {
  return {
    mirroredAt,
    targetDir: "/mirror",
    documentCount: 2,
    writtenFiles: ["notes/a.md"],
    skippedFiles: ["notes/b.md"],
    removedFiles: [],
    conflicts: [],
    manifest: {
      version: 2,
      mirroredAt,
      documentCount: 2,
      sha256ByDocId: { doc_a: "a", doc_b: "b" },
      relativePathByDocId: { doc_a: "notes/a.md", doc_b: "notes/b.md" },
      conflicts: [],
    },
  };
}

interface Harness {
  readonly options: MirrorSchedulerRuntimeOptions;
  readonly runs: string[];
  readonly persisted: { current: PersistedMarkdownMirrorState };
  failNext(reason: string): void;
  setConfig(next: PersistedMarkdownMirrorState): void;
}

function createHarness(overrides: Partial<MirrorSchedulerRuntimeOptions> = {}): Harness {
  const runs: string[] = [];
  const persisted: { current: PersistedMarkdownMirrorState } = {
    current: {
      enabled: true,
      intervalMinutes: "15",
      targetDir: "/mirror",
      lastMirroredAt: null,
    },
  };
  let failure: string | null = null;
  const options: MirrorSchedulerRuntimeOptions = {
    support: "desktop",
    readConfig: () => persisted.current,
    writeConfig: (next) => {
      persisted.current = next;
    },
    runMirror: ({ targetDir }) => {
      runs.push(targetDir);
      if (failure !== null) {
        const reason = failure;
        failure = null;
        return Promise.reject(new Error(reason));
      }
      return Promise.resolve(makeRunResult(`2026-12-07T0${runs.length}:00:00.000Z`));
    },
    ...overrides,
  };
  return {
    options,
    runs,
    persisted,
    failNext: (reason) => {
      failure = reason;
    },
    setConfig: (next: PersistedMarkdownMirrorState) => {
      persisted.current = next;
    },
  };
}

let clock: FakeClock | null = null;
let harness: WebDomHarness | null = null;

afterEach(() => {
  clock?.restore();
  clock = null;
  disposeAppMirrorSchedulerRuntime();
  harness?.cleanup();
  harness = null;
  delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("app-level Markdown mirror scheduler", () => {
  test("web mode never schedules background directory work", async () => {
    clock = installFakeIntervals();
    const harness = createHarness({ support: "web" });
    const runtime = createMirrorSchedulerRuntime(harness.options);

    runtime.start();
    expect(runtime.getState().status).toBe("unsupported");
    await clock.advance(FIFTEEN_MINUTES_MS * 4);
    expect(harness.runs).toEqual([]);
    expect(clock.pendingTimers()).toBe(0);
    runtime.stop();
  });

  test("keeps firing after the settings panel is gone and stops only when the app stops it", async () => {
    clock = installFakeIntervals();
    const harness = createHarness();
    const runtime = createMirrorSchedulerRuntime(harness.options);

    runtime.start();
    expect(runtime.getState().status).toBe("scheduled");
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(harness.runs).toHaveLength(1);

    // The settings panel unmounting must not touch the runtime: no stop() is called here.
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(harness.runs).toHaveLength(2);
    expect(runtime.getState()).toMatchObject({
      status: "scheduled",
      runCount: 2,
      lastMirroredAt: "2026-12-07T02:00:00.000Z",
    });
    expect(runtime.getState().lastSummary).toEqual({
      documentCount: 2,
      written: 1,
      skipped: 1,
      removed: 0,
      conflicts: 0,
    });

    runtime.stop();
    expect(runtime.getState().status).toBe("idle");
    await clock.advance(FIFTEEN_MINUTES_MS * 3);
    expect(harness.runs).toHaveLength(2);
  });

  test("restores scheduling from persisted config after an application restart", async () => {
    clock = installFakeIntervals();
    const harness = createHarness();
    const first = createMirrorSchedulerRuntime(harness.options);
    first.start();
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(harness.runs).toHaveLength(1);
    first.stop();

    // Simulate a fresh app boot reading the same persisted configuration.
    const restarted = createMirrorSchedulerRuntime(createHarnessHarnessOptions(harness));
    restarted.start();
    expect(restarted.getState().config).toMatchObject({
      enabled: harness.persisted.current.enabled,
      intervalMinutes: harness.persisted.current.intervalMinutes,
      targetDir: harness.persisted.current.targetDir,
    });
    expect(restarted.getState().status).toBe("scheduled");
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(harness.runs).toHaveLength(2);
    restarted.stop();
  });

  test("reschedules on interval changes and stays idle while disabled", async () => {
    clock = installFakeIntervals();
    const harness = createHarness();
    const runtime = createMirrorSchedulerRuntime(harness.options);
    runtime.start();

    runtime.updateConfig({ intervalMinutes: "5" });
    expect(runtime.getState().config.intervalMinutes).toBe("5");
    expect(harness.persisted.current.intervalMinutes).toBe("5");
    await clock.advance(FIVE_MINUTES_MS);
    expect(harness.runs).toHaveLength(1);

    runtime.updateConfig({ enabled: false });
    expect(runtime.getState().status).toBe("idle");
    await clock.advance(FIVE_MINUTES_MS * 4);
    expect(harness.runs).toHaveLength(1);

    runtime.updateConfig({ enabled: true });
    expect(runtime.getState().status).toBe("scheduled");
    await clock.advance(FIVE_MINUTES_MS);
    expect(harness.runs).toHaveLength(2);
    runtime.stop();
  });

  test("never overlaps mirror runs and retries after a failure without losing the schedule", async () => {
    clock = installFakeIntervals();
    const harness = createHarness();
    let release: (() => void) | null = null;
    const runtime = createMirrorSchedulerRuntime({
      ...harness.options,
      runMirror: () => {
        harness.runs.push("slow");
        return new Promise<MarkdownMirrorRunResult>((resolve) => {
          release = () => resolve(makeRunResult("2026-12-07T10:00:00.000Z"));
        });
      },
    });
    runtime.start();

    await clock.advance(FIFTEEN_MINUTES_MS * 2);
    expect(harness.runs).toHaveLength(1);
    expect(runtime.getState().status).toBe("running");
    release!();
    await flushMicrotasks();
    expect(runtime.getState().status).toBe("scheduled");

    runtime.stop();

    const failing = createMirrorSchedulerRuntime(harness.options);
    failing.start();
    harness.failNext("EACCES: permission denied");
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(failing.getState().lastError).toContain("EACCES");
    expect(failing.getState().status).toBe("scheduled");
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(failing.getState().lastError).toBeNull();
    expect(harness.runs).toHaveLength(3);
    failing.stop();
  });

  test("skips ticks while the workspace connection is not ready", async () => {
    clock = installFakeIntervals();
    const harness = createHarness();
    let ready = false;
    const runtime = createMirrorSchedulerRuntime({
      ...harness.options,
      canRun: () => ready,
    });
    runtime.start();
    await clock.advance(FIFTEEN_MINUTES_MS * 2);
    expect(harness.runs).toEqual([]);

    ready = true;
    await clock.advance(FIFTEEN_MINUTES_MS);
    expect(harness.runs).toHaveLength(1);
    runtime.stop();
  });

  test("does not schedule without an explicit target directory", async () => {
    clock = installFakeIntervals();
    const harness = createHarness();
    harness.setConfig({ enabled: true, intervalMinutes: "15", targetDir: "   ", lastMirroredAt: null });
    const runtime = createMirrorSchedulerRuntime(harness.options);
    runtime.start();
    expect(runtime.getState().status).toBe("idle");
    await clock.advance(FIFTEEN_MINUTES_MS * 3);
    expect(harness.runs).toEqual([]);
    expect(clock.pendingTimers()).toBe(0);
  });
});

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function installDesktopHost(): void {
  Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
    configurable: true,
    writable: true,
    value: { invoke: () => Promise.resolve(null) },
  });
}

async function mountSchedulerHook(args: {
  readonly strict: boolean;
  readonly appCleanup: boolean;
  readonly spaces: readonly ReturnType<typeof makeTestSpace>[];
}): Promise<{
  readonly getRuntime: () => MirrorSchedulerRuntime | null;
  readonly setSpaces: (spaces: readonly ReturnType<typeof makeTestSpace>[]) => Promise<void>;
  readonly unmount: () => Promise<void>;
}> {
  let currentSpaces: readonly ReturnType<typeof makeTestSpace>[] = args.spaces;
  const client = createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: currentSpaces }));
    return Promise.resolve(jsonResponse({}));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let captured: MirrorSchedulerRuntime | null = null;

  function Probe() {
    captured = useAppMirrorSchedulerRuntime();
    useEffect(() => () => { if (args.appCleanup) disposeAppMirrorSchedulerRuntime(); }, []);
    return null;
  }

  const probe = createElement(Probe);
  const tree = createElement(QueryClientProvider, {
    client: queryClient,
    children: createElement(InkadeSdkProvider, {
      client,
      children: args.strict ? createElement(StrictMode, { children: probe }) : probe,
    }),
  });
  await act(async () => {
    root.render(tree);
    await Promise.resolve();
  });

  return {
    getRuntime: () => captured,
    setSpaces: async (spaces) => {
      currentSpaces = spaces;
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.spaces() });
        await Promise.resolve();
      });
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      container.remove();
    },
  };
}

describe("React lifecycle of the app-level mirror scheduler", () => {
  test("StrictMode cleanup + remount keeps exactly one live interval", () => {
    clock = installFakeIntervals();
    const options = (): MirrorSchedulerRuntimeOptions => ({
      support: "desktop",
      readConfig: () => ({
        enabled: true,
        intervalMinutes: "15",
        targetDir: "/mirror",
        lastMirroredAt: null,
      }),
      runMirror: () => Promise.reject(new Error("not invoked in this test")),
    });

    // 1st mount effect: the single runtime starts its one interval.
    const first = ensureAppMirrorSchedulerRuntime(options());
    first.start();
    expect(clock.pendingTimers()).toBe(1);

    // AppShell's StrictMode cleanup disposes the app-level runtime.
    disposeAppMirrorSchedulerRuntime();
    expect(clock.pendingTimers()).toBe(0);

    // A stale effect closure from the first mount still calls start() on the old instance. A
    // disposed runtime must never resurrect itself as a ghost interval.
    first.start();
    expect(clock.pendingTimers()).toBe(0);

    // The second mount effect resolves the one live singleton via ensure() and starts it.
    const second = ensureAppMirrorSchedulerRuntime(options());
    second.start();

    // A settings panel resolving/starting the same singleton must stay idempotent.
    const external = ensureAppMirrorSchedulerRuntime(options());
    external.start();
    expect(external).toBe(second);
    expect(clock.pendingTimers()).toBe(1);
  });

  test("mounting the hook under StrictMode resolves the live singleton", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    clock = installFakeIntervals();
    installDesktopHost();
    writePersistedMirrorState({
      enabled: true,
      intervalMinutes: "15",
      targetDir: "/mirror",
      lastMirroredAt: null,
    });

    const mounted = await mountSchedulerHook({
      strict: true,
      appCleanup: true,
      spaces: [makeTestSpace({ id: "spc_strict" as never, name: "Strict" })],
    });
    const hookRuntime = mounted.getRuntime();
    expect(hookRuntime).not.toBeNull();
    expect(clock.pendingTimers()).toBe(1);

    const external = ensureAppMirrorSchedulerRuntime({
      support: "desktop",
      readConfig: () => ({
        enabled: true,
        intervalMinutes: "15",
        targetDir: "/mirror",
        lastMirroredAt: null,
      }),
      runMirror: () => Promise.reject(new Error("not invoked in this test")),
    });
    external.start();
    expect(external).toBe(hookRuntime!);
    expect(clock.pendingTimers()).toBe(1);

    await mounted.unmount();
  });

  test("spaces refetch never resets the timer, and a tick still waits the original interval", async () => {
    clock = installFakeIntervals();
    const spaces = [makeTestSpace({ id: "spc_first" as never, name: "First" })];
    const observedSpaces: string[] = [];
    const makeOptions = (): MirrorSchedulerRuntimeOptions => ({
      support: "desktop",
      readConfig: () => ({
        enabled: true,
        intervalMinutes: "15",
        targetDir: "/mirror",
        lastMirroredAt: null,
      }),
      runMirror: () => {
        observedSpaces.push(spaces[0]?.name ?? "none");
        return Promise.resolve(makeRunResult("2026-12-07T01:00:00.000Z"));
      },
    });

    const runtime = ensureAppMirrorSchedulerRuntime(makeOptions());
    runtime.start();
    expect(clock.pendingTimers()).toBe(1);
    const setsBefore = clock.setCalls();
    const clearsBefore = clock.clearCalls();

    // A spaces refetch produces a fresh options object with a new array reference and re-runs the
    // mount effect: updateOptions + start must be a no-op for the already scheduled timer.
    spaces.splice(
      0,
      spaces.length,
      makeTestSpace({ id: "spc_second" as never, name: "Second" }),
    );
    runtime.updateOptions(makeOptions());
    runtime.start();
    expect(clock.clearCalls()).toBe(clearsBefore);
    expect(clock.setCalls()).toBe(setsBefore);
    expect(clock.pendingTimers()).toBe(1);

    await clock.advance(FIVE_MINUTES_MS);
    expect(clock.pendingTimers()).toBe(1);
    await clock.advance(FIFTEEN_MINUTES_MS - FIVE_MINUTES_MS);
    expect(observedSpaces).toEqual(["Second"]);
  });
});

function createHarnessHarnessOptions(harness: Harness): MirrorSchedulerRuntimeOptions {
  return {
    support: "desktop",
    readConfig: () => harness.persisted.current,
    writeConfig: (next) => {
      harness.persisted.current = next;
    },
    runMirror: ({ targetDir }) => {
      harness.runs.push(targetDir);
      return Promise.resolve(makeRunResult(`2026-12-07T0${harness.runs.length}:00:00.000Z`));
    },
  };
}
