import { describe, expect, test } from "bun:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";
import { createFrameSlicedQueue, useViewportDeferred, yieldToBrowserFrame } from "./viewport-deferred.ts";

describe("viewport-deferred heavy block rendering", () => {
  test("stays inactive off-screen and activates on intersection without re-observing", () => {
    const env = installEditorDomEnv();
    type Observer = { observe: (el: Element) => void; disconnect: () => void; disconnected: boolean };
    const observers: Array<Observer & { callback: IntersectionObserverCallback; targets: Element[] }> = [];
    const originalIO = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: class {
        callback: IntersectionObserverCallback;
        targets: Element[] = [];
        disconnected = false;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
          observers.push(this);
        }
        observe(el: Element) {
          this.targets.push(el);
        }
        unobserve() {}
        disconnect() {
          this.disconnected = true;
        }
        takeRecords() {
          return [];
        }
      },
    });

    try {
      const root = createRoot(env.container);
      const seen: boolean[] = [];
      function Probe() {
        const ref = React.useRef<HTMLDivElement>(null);
        const active = useViewportDeferred(ref);
        seen.push(active);
        return React.createElement("div", { ref, "data-active": active ? "true" : "false" });
      }
      try {
        act(() => root.render(React.createElement(Probe)));
        expect(seen[0]).toBe(false);
        expect(observers).toHaveLength(1);
        expect(observers[0]!.targets).toHaveLength(1);

        const observer = observers[0]!;
        act(() => {
          observer.callback(
            [{ isIntersecting: true, target: observer.targets[0]! } as IntersectionObserverEntry],
            observer as unknown as IntersectionObserver,
          );
        });
        expect(env.container.querySelector("[data-active='true']")).not.toBeNull();
        expect(observer.disconnected).toBe(true);
      } finally {
        act(() => root.unmount());
      }
    } finally {
      Object.defineProperty(globalThis, "IntersectionObserver", {
        configurable: true,
        writable: true,
        value: originalIO,
      });
      env.cleanup();
    }
  });

  test("frame-sliced queue bounds concurrency and preserves FIFO order", async () => {
    const schedule = createFrameSlicedQueue(2);
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4, 5].map((idx) =>
        schedule(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          order.push(idx);
          await Promise.resolve();
          active -= 1;
        }),
      ),
    );
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await yieldToBrowserFrame()).toBeUndefined();
  });
});
