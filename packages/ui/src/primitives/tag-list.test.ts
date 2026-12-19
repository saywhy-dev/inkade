import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { computeVisibleTagCount, TagList } from "./tag-list.tsx";

describe("tag-list", () => {
  it("fits tags within available width and collapses overflow while reserving +N width", () => {
    expect(computeVisibleTagCount([], 200, 28)).toBe(0);
    expect(computeVisibleTagCount([60, 60, 60], 0, 28)).toBe(3);
    // 60 + 4 + 60 = 124 (all 2 fit without +N), 3rd item would need 124 + 4 + 60 = 188;
    // with only 170px, item #2 + gap + overflow(28) = 124 + 4 + 28 = 156 <= 170 -> 2 visible
    expect(computeVisibleTagCount([60, 60, 60], 170, 28, 4, 1)).toBe(2);
    // Subtracting safetyPadding protects the last visible pill when +N overflow badge takes width
    expect(computeVisibleTagCount([60, 60, 60], 158, 28, 4, 1, 4)).toBe(1);
    // Tight width without extra safetyPadding still fits 2 pills + gap + 28px +N badge (156 <= 158)
    expect(computeVisibleTagCount([60, 60, 60], 158, 28, 4, 1, 0)).toBe(2);
    // Always shows at least minVisible
    expect(computeVisibleTagCount([120, 80], 100, 28, 4, 1)).toBe(1);
  });

  it("renders fallback when empty and respects custom overflow formatter", () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(TagList, {
        tags: [],
        emptyFallback: React.createElement("span", null, "No tags"),
      }),
    );
    expect(emptyHtml).toContain("No tags");

    const overflowHtml = renderToStaticMarkup(
      React.createElement(TagList, {
        tags: ["alpha", "beta", "gamma", "delta"],
        maxFallbackVisible: 2,
        formatOverflow: (count) => `${count} more`,
      }),
    );

    expect(overflowHtml).toContain('data-slot="tag-list"');
    expect(overflowHtml).toContain('data-testid="tag-list-overflow"');
    expect(overflowHtml).toContain(">alpha<");
    expect(overflowHtml).toContain(">beta<");
    expect(overflowHtml).toContain("2 more");
  });

  it("renders secondary overflow badge parity and makes single remaining tag shrinkable so +N is never clipped", () => {
    const singleOverflowHtml = renderToStaticMarkup(
      React.createElement(TagList, {
        tags: ["very-long-design-system-tag", "second-tag"],
        maxFallbackVisible: 1,
      }),
    );

    expect(singleOverflowHtml).toContain('data-testid="tag-list-overflow"');
    expect(singleOverflowHtml).toContain('data-tone="tinted"');
    expect(singleOverflowHtml).not.toContain("border-input");

    const neutralOverflowHtml = renderToStaticMarkup(
      React.createElement(TagList, {
        tags: ["very-long-design-system-tag", "second-tag"],
        maxFallbackVisible: 1,
        tone: "neutral",
      }),
    );
    expect(neutralOverflowHtml).toContain('data-tone="neutral"');
    expect(neutralOverflowHtml).toContain("bg-muted/65");

    const tagPillMatches = [
      ...singleOverflowHtml.matchAll(/class="([^"]+)"[^>]*data-slot="tag-pill"/g),
    ];
    expect(tagPillMatches.length).toBeGreaterThanOrEqual(2);
    const earlierPillClass = tagPillMatches[0]?.[1] ?? "";
    expect(earlierPillClass.split(/\s+/)).toContain("shrink-0");
    expect(earlierPillClass).not.toContain("min-w-0");
    const livePillClass = tagPillMatches.at(-1)?.[1] ?? "";
    expect(livePillClass).toContain("min-w-0");
    expect(livePillClass.split(/\s+/)).toContain("shrink");
    expect(livePillClass.split(/\s+/)).not.toContain("shrink-0");

    const overflowMatch = singleOverflowHtml.match(
      /<[^>]*data-testid="tag-list-overflow"[^>]*class="([^"]+)"/,
    );
    expect(overflowMatch).toBeTruthy();
    const overflowClasses = overflowMatch?.[1]?.split(/\s+/) ?? [];
    expect(overflowClasses).toContain("shrink-0");
    expect(overflowClasses).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(overflowClasses).toContain("border-border/55");
    expect(overflowClasses).toContain("h-5");
    expect(overflowClasses).toContain("px-1.5");
    expect(overflowClasses).toContain("text-[11px]");
    expect(overflowClasses).toContain("tracking-[0.01em]");
    expect(overflowClasses).toContain("bg-muted/75");
    expect(overflowClasses).toContain("tabular-nums");

    const mediumOverflowHtml = renderToStaticMarkup(
      React.createElement(TagList, {
        tags: ["very-long-design-system-tag", "second-tag"],
        maxFallbackVisible: 1,
        size: "md",
      }),
    );
    const mediumOverflowMatch = mediumOverflowHtml.match(
      /<[^>]*data-testid="tag-list-overflow"[^>]*class="([^"]+)"/,
    );
    const mediumOverflowClasses = mediumOverflowMatch?.[1]?.split(/\s+/) ?? [];
    expect(mediumOverflowClasses).toContain("h-6");
    expect(mediumOverflowClasses).toContain("px-2");
    expect(mediumOverflowClasses).toContain("text-xs");
    expect(mediumOverflowClasses).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
  });
});
