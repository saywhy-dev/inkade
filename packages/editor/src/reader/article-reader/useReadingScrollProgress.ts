import type React from "react";
import { useEffect } from "react";
import { findScrollParent } from "./reader-dom-helpers.ts";

export interface UseReadingScrollProgressOptions {
  readonly docId: string;
  readonly renderedMarkdown: string;
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly progressBarRef: React.RefObject<HTMLDivElement | null>;
}

export function useReadingScrollProgress({
  docId,
  renderedMarkdown,
  rootRef,
  progressBarRef,
}: UseReadingScrollProgressOptions): void {
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof window === "undefined") return;

    const scrollParent = findScrollParent(el);
    let rafId = 0;

    const computeProgress = () => {
      rafId = 0;
      const bar = progressBarRef.current;
      if (!bar) return;
      let ratio = 0;
      if (scrollParent) {
        const max = scrollParent.scrollHeight - scrollParent.clientHeight;
        ratio = max > 0 ? Math.min(1, Math.max(0, scrollParent.scrollTop / max)) : 0;
      } else {
        const max = document.documentElement.scrollHeight - window.innerHeight;
        ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      }
      bar.style.transform = `scaleX(${ratio})`;
      bar.style.opacity = ratio > 0.005 ? "1" : "0";
    };

    const scheduleProgress = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(computeProgress);
    };

    computeProgress();
    const target: EventTarget = scrollParent ?? window;
    target.addEventListener("scroll", scheduleProgress, { passive: true });
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      target.removeEventListener("scroll", scheduleProgress);
    };
  }, [docId, progressBarRef, renderedMarkdown, rootRef]);
}
