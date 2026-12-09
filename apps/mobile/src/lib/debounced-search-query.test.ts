import { describe, expect, test } from "bun:test";
import {
  createSearchQueryDebouncer,
  MOBILE_SEARCH_QUERY_DEBOUNCE_MS,
  type DebounceTimeoutApi,
} from "./debounced-search-query.ts";

interface FakeTimers {
  readonly api: DebounceTimeoutApi;
  readonly scheduledDelays: readonly number[];
  readonly pendingCount: () => number;
  readonly runAll: () => void;
}

function createFakeTimers(): FakeTimers {
  let nextHandle = 1;
  const scheduledDelays: number[] = [];
  const timers = new Map<number, () => void>();

  return {
    api: {
      schedule: (callback, delayMs) => {
        const handle = nextHandle++;
        scheduledDelays.push(delayMs);
        timers.set(handle, callback);
        return handle;
      },
      cancel: (handle) => {
        timers.delete(handle);
      },
    },
    scheduledDelays,
    pendingCount: () => timers.size,
    runAll: () => {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) callback();
    },
  };
}

describe("mobile search query debounce (S12-P2-3)", () => {
  test("coalesces a burst of keystrokes into one trailing query", () => {
    const timers = createFakeTimers();
    const settled: string[] = [];
    const debouncer = createSearchQueryDebouncer(timers.api, (query) => settled.push(query));

    const query = "offline sync";
    for (let index = 1; index <= query.length; index += 1) {
      debouncer.push(query.slice(0, index));
      expect(timers.pendingCount()).toBe(1);
    }

    // Nothing is queried while the user is still typing.
    expect(settled).toEqual([]);
    expect(timers.scheduledDelays.every((delay) => delay === MOBILE_SEARCH_QUERY_DEBOUNCE_MS)).toBe(
      true,
    );

    timers.runAll();
    expect(settled).toEqual(["offline sync"]);
    expect(timers.pendingCount()).toBe(0);
  });

  test("clearing the input settles an empty query immediately and cancels the pending timer", () => {
    const timers = createFakeTimers();
    const settled: string[] = [];
    const debouncer = createSearchQueryDebouncer(timers.api, (query) => settled.push(query));

    debouncer.push("architecture");
    debouncer.push("   ");

    expect(settled).toEqual([""]);
    expect(timers.pendingCount()).toBe(0);

    timers.runAll();
    expect(settled).toEqual([""]);
  });

  test("cancel drops the pending query without settling it", () => {
    const timers = createFakeTimers();
    const settled: string[] = [];
    const debouncer = createSearchQueryDebouncer(timers.api, (query) => settled.push(query));

    debouncer.push("daily notes");
    debouncer.cancel();
    timers.runAll();

    expect(settled).toEqual([]);
  });

  test("trims the settled query and honours a custom delay", () => {
    const timers = createFakeTimers();
    const settled: string[] = [];
    const debouncer = createSearchQueryDebouncer(timers.api, (query) => settled.push(query), 40);

    debouncer.push("  #mobile  ");
    expect(timers.scheduledDelays).toEqual([40]);

    timers.runAll();
    expect(settled).toEqual(["#mobile"]);
  });
});
