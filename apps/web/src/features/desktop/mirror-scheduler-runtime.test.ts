import { afterEach, describe, expect, test } from "bun:test";
import type { MarkdownMirrorRunResult } from "@inkade/desktop/bridge";
import { createMirrorSchedulerRuntime, type MirrorSchedulerRuntimeOptions } from "./mirror-scheduler-runtime.ts";
import type { PersistedMarkdownMirrorState } from "./mirror-config.ts";

const FIVE_MINUTES_MS = 5 * 60_000;
const FIFTEEN_MINUTES_MS = 15 * 60_000;

interface FakeClock {
  advance(ms: number): Promise<void>;
  pendingTimers(): number;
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
  const timers = new Map<number, { readonly fn: () => void; readonly interval: number; due: number }>();

  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    const id = nextId;
    nextId += 1;
    const interval = Math.max(1, Number(ms) || 1);
    timers.set(id, { fn, interval, due: now + interval });
    return id as unknown as ReturnType<typeof setInterval>;
  }) as typeof globalThis.setInterval;

  globalThis.clearInterval = ((id: number) => {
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

afterEach(() => {
  clock?.restore();
  clock = null;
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
