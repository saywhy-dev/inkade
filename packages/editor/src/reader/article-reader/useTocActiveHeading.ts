import type { TocEntry } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { scrollElementWithinScrollParent } from "./reader-dom-helpers.ts";

export interface UseTocActiveHeadingOptions {
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly showToc: boolean;
  readonly toc: readonly TocEntry[];
  readonly renderedMarkdown: string;
}

export function useTocActiveHeading({
  proseRef,
  showToc,
  toc,
  renderedMarkdown,
}: UseTocActiveHeadingOptions) {
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  useEffect(() => {
    const container = proseRef.current;
    if (!showToc || !container || toc.length === 0 || typeof IntersectionObserver === "undefined") {
      return;
    }

    const headings = [...container.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id]")];
    if (headings.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        const firstVisible = visible[0];
        if (firstVisible?.target instanceof HTMLElement && firstVisible.target.id) {
          setActiveSlug(firstVisible.target.id);
        }
      },
      { rootMargin: "-72px 0px -65% 0px", threshold: [0, 1] },
    );

    for (const h of headings) {
      observer.observe(h);
    }
    return () => observer.disconnect();
  }, [proseRef, showToc, toc, renderedMarkdown]);

  const handleSelectTocSlug = useCallback(
    (slug: string): void => {
      setActiveSlug(slug);
      const el = proseRef.current?.querySelector<HTMLElement>(`#${CSS.escape(slug)}`);
      scrollElementWithinScrollParent(el, "start", 20);
    },
    [proseRef],
  );

  return {
    activeSlug,
    setActiveSlug,
    handleSelectTocSlug,
  };
}
