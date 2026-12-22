import { describe, expect, test } from "bun:test";
import { createConcurrencyGate } from "./concurrency-gate.ts";

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("createConcurrencyGate", () => {
  test("bounds concurrency to the configured limit and admits waiters one slot at a time", async () => {
    const gate = createConcurrencyGate(2);
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const work = (label: string) => async (): Promise<string> => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      active -= 1;
      return label;
    };

    const first = gate.run(work("first"));
    const second = gate.run(work("second"));
    const third = gate.run(work("third"));
    expect(gate.limit).toBe(2);
    expect(gate.pendingWaiters).toBe(1);

    releases.shift()?.();
    await tick();
    expect(peak).toBe(2);
    expect(gate.pendingWaiters).toBe(0);

    while (releases.length > 0) releases.shift()?.();
    expect(await Promise.all([first, second, third])).toEqual(["first", "second", "third"]);
    expect(active).toBe(0);
  });

  test("normalizes unusable limits to the documented default instead of hanging or flooding", () => {
    expect(createConcurrencyGate(0).limit).toBe(2);
    expect(createConcurrencyGate(-4).limit).toBe(2);
    expect(createConcurrencyGate(Number.NaN).limit).toBe(2);
    expect(createConcurrencyGate(Number.POSITIVE_INFINITY).limit).toBe(2);
    expect(createConcurrencyGate(1).limit).toBe(1);
    expect(createConcurrencyGate(3.9).limit).toBe(3);
  });

  test("dispose wakes every parked waiter so shutdown never hangs", async () => {
    const gate = createConcurrencyGate(1);
    let releaseFirst!: () => void;
    const first = gate.run(
      () =>
        new Promise<string>((resolve) => {
          releaseFirst = () => resolve("first");
        }),
    );
    const started: string[] = [];
    const second = gate.run(() => {
      started.push("second");
      return Promise.resolve("second");
    });
    const third = gate.run(() => {
      started.push("third");
      return Promise.resolve("third");
    });
    await tick();
    expect(gate.pendingWaiters).toBe(2);
    expect(started).toEqual([]);

    gate.dispose();
    expect(gate.pendingWaiters).toBe(0);
    expect(await Promise.all([second, third])).toEqual(["second", "third"]);
    expect(started.sort()).toEqual(["second", "third"]);

    releaseFirst();
    expect(await first).toBe("first");
  });
});
