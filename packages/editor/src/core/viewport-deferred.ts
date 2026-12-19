"use client";

import type React from "react";
import { useEffect, useState } from "react";
import { VIEWPORT_DEFERRED_DEFAULT_ROOT_MARGIN } from "./block-geometry.ts";

export interface ViewportDeferredOptions {
  /** How far outside the viewport a block counts as "near". Default: 600px on vertical axes. */
  readonly rootMargin?: string | undefined;
  /** When true (or when IntersectionObserver is unavailable) the block activates immediately. */
  readonly eager?: boolean | undefined;
}

/**
 * Activates expensive block rendering only when the block is near the viewport.
 *
 * Heavy documents (dozens of Shiki code blocks, GFM tables, Mermaid diagrams) must not tokenize and
 * render every off-screen block during the first paint. The observer disconnects after the first
 * intersection so scrolling back and forth never re-runs the activation, and environments without
 * `IntersectionObserver` (SSR, jsdom-style unit tests) activate eagerly for deterministic tests.
 */
export function useViewportDeferred<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  options: ViewportDeferredOptions = {},
): boolean {
  const { rootMargin = VIEWPORT_DEFERRED_DEFAULT_ROOT_MARGIN, eager = false } = options;
  const [active, setActive] = useState(() => eager || typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (active) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setActive(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setActive(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, eager, ref, rootMargin]);

  return active;
}

type IdleCallbackHost = {
  readonly requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
};

/**
 * Yields to the browser before starting CPU-bound syntax/diagram work so the current frame (and the
 * first paint) is never extended by a long task.
 */
export function yieldToBrowserFrame(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const idle = (globalThis as IdleCallbackHost).requestIdleCallback;
  if (typeof idle === "function") {
    return new Promise<void>((resolve) => {
      idle(() => resolve(), { timeout: 120 });
    });
  }
  if (typeof requestAnimationFrame === "function") {
    return new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }
  return Promise.resolve();
}

/**
 * Serializes CPU-bound highlight/diagram renders with a bounded concurrency window. Tasks queue in
 * FIFO order and each one yields to a browser frame before it starts, so a burst of 48 deferred
 * blocks cannot monopolize the main thread after a fast scroll.
 */
export function createFrameSlicedQueue(maxConcurrent = 2): (task: () => Promise<void>) => Promise<void> {
  let inFlight = 0;
  const waiting: Array<() => void> = [];

  const drain = (): void => {
    while (inFlight < maxConcurrent && waiting.length > 0) {
      const next = waiting.shift();
      if (!next) return;
      inFlight += 1;
      void next();
    }
  };

  return (task) =>
    new Promise<void>((resolve, reject) => {
      waiting.push(() => {
        void (async () => {
          try {
            await yieldToBrowserFrame();
            await task();
            resolve();
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          } finally {
            inFlight -= 1;
            drain();
          }
        })();
      });
      drain();
    });
}
