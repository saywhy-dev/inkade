"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Measures each rendered marginalia card so the rail can stack cards without collisions.
 * Heights are observed live: an expanding reply composer or a resolved thread re-flows the rail.
 */
export function useMarginaliaCardMeasurements() {
  const [measuredHeights, setMeasuredHeights] = useState<Readonly<Record<string, number>>>({});
  const cardNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const refCallbacksRef = useRef<Map<string, (node: HTMLDivElement | null) => void>>(new Map());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const updateCardMeasurement = useCallback((cardKey: string, el: HTMLElement) => {
    const rectHeight = el.getBoundingClientRect().height;
    const measured = Math.ceil(rectHeight > 0 ? rectHeight : el.offsetHeight);
    if (measured <= 0) return;
    setMeasuredHeights((prev) => (Math.abs((prev[cardKey] ?? 0) - measured) < 1 ? prev : { ...prev, [cardKey]: measured }));
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (el.dataset.marginaliaCardKey) updateCardMeasurement(el.dataset.marginaliaCardKey, el);
      }
    });
    resizeObserverRef.current = observer;
    for (const [cardKey, node] of cardNodesRef.current.entries()) {
      observer.observe(node);
      updateCardMeasurement(cardKey, node);
    }
    return () => {
      observer.disconnect();
      resizeObserverRef.current = null;
    };
  }, [updateCardMeasurement]);

  const getCardRefCallback = useCallback(
    (cardKey: string) => {
      let cached = refCallbacksRef.current.get(cardKey);
      if (!cached) {
        const refCallback = (node: HTMLDivElement | null) => {
          const prevNode = cardNodesRef.current.get(cardKey);
          if (prevNode && prevNode !== node) {
            resizeObserverRef.current?.unobserve(prevNode);
            cardNodesRef.current.delete(cardKey);
          }
          if (node) {
            // Re-register under React StrictMode's simulated ref(null) -> ref(node) cycle
            // so the next render keeps the same stable callback identity.
            refCallbacksRef.current.set(cardKey, refCallback);
            cardNodesRef.current.set(cardKey, node);
            resizeObserverRef.current?.observe(node);
            updateCardMeasurement(cardKey, node);
          } else {
            refCallbacksRef.current.delete(cardKey);
            setMeasuredHeights((prev) => {
              if (!Object.prototype.hasOwnProperty.call(prev, cardKey)) return prev;
              const next = { ...prev };
              delete next[cardKey];
              return next;
            });
          }
        };
        cached = refCallback;
        refCallbacksRef.current.set(cardKey, refCallback);
      }
      return cached;
    },
    [updateCardMeasurement],
  );

  return { measuredHeights, getCardRefCallback };
}
