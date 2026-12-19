import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge } from "../control-ui/adapters/inkade-badge.tsx";
import { Button, ButtonLabel } from "../control-ui/adapters/inkade-button.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { Autocomplete, AutocompleteInput } from "./autocomplete.tsx";
import { AdePlatformBadge } from "./domain-badges.tsx";
import { FilterChip } from "./filter-chip.tsx";
import { PropertyOptionPill } from "./property-option-pill.tsx";
import { TagList } from "./tag-list.tsx";
import { TagPill } from "./tag-pill.tsx";

describe("micro-pill primitives and adapter cascade runtime contracts", () => {
  it("emits data-inkade-size on Badge/Button/ButtonLabel/Input while keeping height classes off CuInput/InputGroup", () => {
    for (const size of ["sm", "default", "lg"] as const) {
      const badgeHtml = renderToStaticMarkup(React.createElement(Badge, { size }, "Chip"));
      expect(badgeHtml).toContain(`data-inkade-size="${size}"`);
      expect(badgeHtml).not.toMatch(/\bh-5\.5\b|\bh-4\.5\b|\bh-5\b|\bmin-w-4\.5\b|\bmin-w-5\.5\b/);
    }

    for (const size of ["xs", "sm", "default", "lg", "xl", "icon", "icon-xs", "icon-sm", "icon-lg", "icon-xl"] as const) {
      const btnHtml = renderToStaticMarkup(React.createElement(Button, { size }, "X"));
      expect(btnHtml).toContain(`data-inkade-size="${size}"`);
      expect(btnHtml).not.toMatch(/\bh-(?:7|8|9|10|11)\b|\bsm:h-(?:6|7|8|9|10)\b|\bsize-(?:7|8|9|10|11)\b|\bsm:size-(?:6|7|8|9|10)\b/);
    }

    const labelHtml = renderToStaticMarkup(React.createElement(ButtonLabel, { size: "sm" }, "Pick"));
    expect(labelHtml).toContain('data-inkade-size="sm"');
    expect(labelHtml).not.toMatch(/\bh-8\b|\bsm:h-7\b/);

    const inputHtml = renderToStaticMarkup(React.createElement(Input, { size: "sm" }));
    expect(inputHtml).toContain('data-inkade-size="sm"');
    expect(inputHtml).toContain("px-[calc(--spacing(2.5)-1px)]");
    expect(inputHtml).not.toMatch(/\bh-8\b|\bsm:h-7\b|\btext-sm\b/);

    const groupHtml = renderToStaticMarkup(
      React.createElement(Input, { size: "default", startAddon: React.createElement("span", null, "#") }),
    );
    expect(groupHtml).toContain('data-inkade-size="default"');
    expect(groupHtml).toContain("px-[calc(--spacing(3)-1px)]");
    expect(groupHtml).not.toMatch(/\bh-9\b|\bsm:h-8\b|\btext-base\b/);
  });

  it("keeps box and text utilities on nativeInput so Autocomplete preserves heights and typography", () => {
    const autoDefaultHtml = renderToStaticMarkup(
      React.createElement(Autocomplete, null, React.createElement(AutocompleteInput, { size: "default" })),
    );
    expect(autoDefaultHtml).toContain("h-9");
    expect(autoDefaultHtml).toContain("sm:h-8");
    expect(autoDefaultHtml).toContain("text-base sm:text-sm");

    const autoSmHtml = renderToStaticMarkup(
      React.createElement(Autocomplete, null, React.createElement(AutocompleteInput, { size: "sm" })),
    );
    expect(autoSmHtml).toContain("h-8");
    expect(autoSmHtml).toContain("sm:h-7");
    expect(autoSmHtml).toContain("text-sm");
  });

  it("binds custom pill primitives to --pill-radius / --nest-radius, snaps heights, and preserves data-slot contracts", () => {
    const pillHtml = renderToStaticMarkup(React.createElement(TagPill, { tag: "code" }));
    expect(pillHtml).toContain('data-slot="tag-pill"');
    expect(pillHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(pillHtml).toContain("h-5");
    expect(pillHtml).not.toContain("inkade-tinted-tag");
    expect(pillHtml).not.toContain("border-transparent");

    const neutralPillHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "ops", tone: "neutral" }),
    );
    expect(neutralPillHtml).toContain("border-border/55");

    const listHtml = renderToStaticMarkup(
      React.createElement(TagList, { tags: ["alpha", "beta", "gamma"], maxFallbackVisible: 1 }),
    );
    expect(listHtml).toContain('data-testid="tag-list-overflow"');
    expect(listHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(listHtml).toContain("border-border/55");

    const optHtml = renderToStaticMarkup(
      React.createElement(PropertyOptionPill, { color: "indigo", label: "Active" }),
    );
    expect(optHtml).toContain('data-slot="property-option-pill"');
    expect(optHtml).toContain("h-[var(--inkade-pill-h-compact)]");
    expect(optHtml).toContain("text-[length:var(--inkade-pill-text)]");
    expect(optHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");

    const filterPillHtml = renderToStaticMarkup(
      React.createElement(FilterChip, { shape: "pill", variant: "neutral", children: "All" }),
    );
    expect(filterPillHtml).toContain('data-slot="filter-chip"');
    expect(filterPillHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(filterPillHtml).toContain("border-border/55");

    const filterRoundedHtml = renderToStaticMarkup(
      React.createElement(FilterChip, { shape: "rounded", children: "Filter" }),
    );
    expect(filterRoundedHtml).toContain("rounded-[var(--radius-control)]");

    const hostSmHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "cursor", size: "sm" }),
    );
    expect(hostSmHtml).toContain('data-slot="ade-platform-badge"');
    expect(hostSmHtml).toContain("h-[var(--inkade-pill-h-compact)]");
    expect(hostSmHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(hostSmHtml).toContain("border");

    const hostMdHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "cursor", size: "md" }),
    );
    expect(hostMdHtml).toContain("h-[var(--inkade-pill-h)]");
  });
});
