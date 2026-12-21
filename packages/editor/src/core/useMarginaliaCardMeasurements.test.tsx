import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  installEditorDomEnv,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";
import { useMarginaliaCardMeasurements } from "./useMarginaliaCardMeasurements.ts";

interface ObserverInstanceRecord {
  readonly callback: ResizeObserverCallback;
  readonly targets: Set<Element>;
  disconnected: boolean;
}

describe("useMarginaliaCardMeasurements lifecycle cleanup", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;
  let prevResizeObserver: typeof ResizeObserver | undefined;
  let unobservedCount = 0;
  let disconnectedCount = 0;
  let observerInstances: ObserverInstanceRecord[] = [];

  beforeEach(() => {
    unobservedCount = 0;
    disconnectedCount = 0;
    observerInstances = [];
    prevResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver implements ResizeObserver {
      private readonly record: ObserverInstanceRecord;
      constructor(callback: ResizeObserverCallback) {
        this.record = {
          callback,
          targets: new Set(),
          disconnected: false,
        };
        observerInstances.push(this.record);
      }
      observe(target: Element) {
        this.record.targets.add(target);
      }
      unobserve(target: Element) {
        this.record.targets.delete(target);
        unobservedCount += 1;
      }
      disconnect() {
        this.record.targets.clear();
        this.record.disconnected = true;
        disconnectedCount += 1;
      }
    }
    domEnv = installEditorDomEnv({ locale: "en-US" });
    globalThis.ResizeObserver = MockResizeObserver;
  });

  afterEach(() => {
    if (root) {
      const current = root;
      root = null;
      act(() => {
        current.unmount();
      });
    }
    domEnv?.cleanup();
    domEnv = null;
    if (prevResizeObserver) {
      globalThis.ResizeObserver = prevResizeObserver;
    } else {
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });

  it("drops measuredHeights and cached ref callbacks when 500 cards unmount, and re-measures on remount", () => {
    let latestHeights: Readonly<Record<string, number>> = {};
    let getRef: ((cardKey: string) => (node: HTMLDivElement | null) => void) | null = null;

    function Harness() {
      const { measuredHeights, getCardRefCallback } = useMarginaliaCardMeasurements();
      latestHeights = measuredHeights;
      getRef = getCardRefCallback;
      return null;
    }

    root = createRoot(domEnv!.container);
    act(() => {
      root!.render(<Harness />);
    });

    const firstCallbacks = new Map<string, (node: HTMLDivElement | null) => void>();

    act(() => {
      for (let i = 0; i < 500; i += 1) {
        const key = `card_${i}`;
        const cb = getRef!(key);
        // Same key returns stable cached callback while mounted.
        expect(getRef!(key)).toBe(cb);
        firstCallbacks.set(key, cb);

        const el = domEnv!.document.createElement("div");
        el.dataset.marginaliaCardKey = key;
        el.getBoundingClientRect = () =>
          ({ height: 60 + (i % 5) * 10 }) as DOMRect;
        cb(el);
      }
    });

    expect(Object.keys(latestHeights).length).toBe(500);
    expect(latestHeights["card_0"]).toBe(60);

    // Unmount all 500 cards by passing null.
    act(() => {
      for (let i = 0; i < 500; i += 1) {
        const key = `card_${i}`;
        firstCallbacks.get(key)!(null);
      }
    });

    expect(Object.keys(latestHeights).length).toBe(0);
    expect(unobservedCount).toBe(500);

    // Callback cache must have released old closures so requesting the same key allocates a fresh callback.
    const remountedCb = getRef!("card_0");
    expect(remountedCb).not.toBe(firstCallbacks.get("card_0"));

    // Remounting the same key re-measures accurately.
    act(() => {
      const remountEl = domEnv!.document.createElement("div");
      remountEl.dataset.marginaliaCardKey = "card_0";
      remountEl.getBoundingClientRect = () => ({ height: 144 }) as DOMRect;
      remountedCb(remountEl);
    });
    expect(latestHeights["card_0"]).toBe(144);

    act(() => {
      root!.unmount();
    });
    root = null;
    expect(disconnectedCount).toBeGreaterThanOrEqual(1);
  });

  it("keeps mounted cards observed across React StrictMode double-effect invocation and cleans up on true unmount", () => {
    let latestHeights: Readonly<Record<string, number>> = {};
    let setShowCards: ((next: boolean) => void) | null = null;
    let latestGetRef: ((cardKey: string) => (node: HTMLDivElement | null) => void) | null = null;

    function StrictHarness() {
      const { measuredHeights, getCardRefCallback } = useMarginaliaCardMeasurements();
      const [showCards, updateShowCards] = [
        // Controlled via module-local ref trigger below
        cardsVisible,
        (next: boolean) => {
          cardsVisible = next;
          rerender();
        },
      ];
      latestHeights = measuredHeights;
      latestGetRef = getCardRefCallback;
      setShowCards = updateShowCards;
      if (!showCards) return <div />;
      return (
        <div>
          <div data-marginalia-card-key="strict_a" ref={getCardRefCallback("strict_a")} />
          <div data-marginalia-card-key="strict_b" ref={getCardRefCallback("strict_b")} />
        </div>
      );
    }

    let cardsVisible = true;
    const rerender = () => {
      root?.render(
        <StrictMode>
          <StrictHarness />
        </StrictMode>,
      );
    };

    const htmlProto = domEnv!.window.HTMLElement.prototype;
    const origGetRectDesc = Object.getOwnPropertyDescriptor(htmlProto, "getBoundingClientRect");
    let heightA = 72;
    const heightB = 96;
    Object.defineProperty(htmlProto, "getBoundingClientRect", {
      configurable: true,
      writable: true,
      value(this: HTMLElement) {
        if (this.dataset.marginaliaCardKey === "strict_a") return { height: heightA } as DOMRect;
        if (this.dataset.marginaliaCardKey === "strict_b") return { height: heightB } as DOMRect;
        return typeof origGetRectDesc?.value === "function"
          ? (origGetRectDesc.value as () => DOMRect).call(this)
          : ({ height: 0 } as DOMRect);
      },
    });

    try {
      root = createRoot(domEnv!.container);
      act(() => {
        root!.render(
          <StrictMode>
            <StrictHarness />
          </StrictMode>,
        );
      });

      // StrictMode creates, disconnects, and re-creates the ResizeObserver.
      expect(observerInstances.length).toBeGreaterThanOrEqual(2);
      const activeObserver = observerInstances.find((obs) => !obs.disconnected);
      expect(activeObserver).toBeDefined();

      const nodeA = domEnv!.container.querySelector<HTMLDivElement>('[data-marginalia-card-key="strict_a"]')!;
      const nodeB = domEnv!.container.querySelector<HTMLDivElement>('[data-marginalia-card-key="strict_b"]')!;
      expect(activeObserver!.targets.has(nodeA)).toBe(true);
      expect(activeObserver!.targets.has(nodeB)).toBe(true);
      expect(latestHeights["strict_a"]).toBe(72);
      expect(latestHeights["strict_b"]).toBe(96);
      const cbABeforeUnmount = latestGetRef!("strict_a");

      // Resize callback on the active observer updates heights live.
      heightA = 148;
      act(() => {
        activeObserver!.callback(
          [{ target: nodeA } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(latestHeights["strict_a"]).toBe(148);

      // True card unmount while host stays mounted clears measuredHeights and callback cache via ref(null).
      act(() => {
        setShowCards!(false);
      });
      expect(Object.keys(latestHeights).length).toBe(0);
      expect(latestGetRef!("strict_a")).not.toBe(cbABeforeUnmount);
      expect(activeObserver!.targets.size).toBe(0);

      // Full root unmount disconnects the active observer cleanly.
      act(() => {
        root!.unmount();
      });
      root = null;
      expect(activeObserver!.disconnected).toBe(true);
      expect(unobservedCount).toBeGreaterThanOrEqual(2);
    } finally {
      if (origGetRectDesc) {
        Object.defineProperty(htmlProto, "getBoundingClientRect", origGetRectDesc);
      }
    }
  });
});
