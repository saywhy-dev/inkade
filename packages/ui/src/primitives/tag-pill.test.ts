import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AdePlatformBadge,
  DocumentKindIcon,
} from "./domain-badges.tsx";
import {
  getTagColor,
  normalizeTagName,
  TagPill,
} from "./tag-pill.tsx";

describe("tag-pill", () => {
  it("normalizes tags and deterministically hashes unknown tags", () => {
    expect(normalizeTagName("  #Architecture ")).toBe("architecture");

    const colorA1 = getTagColor("distributed-systems");
    const colorA2 = getTagColor("#Distributed-Systems");
    expect(colorA1).toBe(colorA2);

    const colorB = getTagColor("sqlite-fts5");
    expect(typeof colorB).toBe("string");
  });

  it("preserves keyword-priority semantic tag hues case-insensitively and across nested paths", () => {
    expect(getTagColor("research")).toBe("emerald");
    expect(getTagColor("research/sqlite")).toBe("emerald");
    expect(getTagColor("paper-notes")).toBe("teal");
    expect(getTagColor("bug")).toBe("rose");
    expect(getTagColor("fix/race-condition")).toBe("rose");
    expect(getTagColor("idea")).toBe("amber");
    expect(getTagColor("meeting")).toBe("blue");
    expect(getTagColor("code")).toBe("indigo");
    expect(getTagColor("dev/frontend")).toBe("indigo");
    expect(getTagColor("arch")).toBe("indigo");
    expect(getTagColor("book")).toBe("orange");
    expect(getTagColor("reading")).toBe("orange");
    expect(getTagColor("todo")).toBe("teal");
    expect(getTagColor("task")).toBe("teal");
    expect(getTagColor("ai")).toBe("violet");
    expect(getTagColor("agent")).toBe("violet");
    expect(getTagColor("mcp")).toBe("violet");
    expect(getTagColor("completely-custom-tag")).toBe(getTagColor("#completely-custom-tag"));
  });

  it("renders TagPill as span or interactive button with count, active state, and uniform hashtag icon", () => {
    const staticHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "#research", count: 7 }),
    );
    expect(staticHtml.startsWith("<span")).toBe(true);
    expect(staticHtml).toContain('data-tone="tinted"');
    expect(staticHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(staticHtml).not.toContain("rounded-full");
    expect(staticHtml).toContain("h-5 px-2 text-[11px]");
    expect(staticHtml).toContain("tracking-[0.01em]");
    expect(staticHtml).toContain("bg-emerald-500/8");
    expect(staticHtml).toContain("dark:bg-emerald-500/14");
    expect(staticHtml).toContain("border-emerald-500/20");
    expect(staticHtml).not.toContain("border-transparent");
    expect(staticHtml).toContain("text-emerald-800");
    expect(staticHtml).toContain("dark:text-emerald-200");
    expect(staticHtml).not.toContain("inkade-tinted-tag");
    expect(staticHtml).toContain('data-slot="tag-pill-icon"');
    expect(staticHtml).toContain("size-2.5 shrink-0");
    expect(staticHtml).not.toContain("data-tag-icon");
    expect(staticHtml).toContain("research");
    expect(staticHtml).toContain("7");

    const xsHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "#research", size: "xs" }),
    );
    expect(xsHtml).toContain("h-[var(--inkade-pill-h-compact)] px-1.5 text-[length:var(--inkade-pill-text)]");

    const mediumHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "#research", size: "md" }),
    );
    expect(mediumHtml).toContain("h-6 px-2.5 text-xs");

    const neutralHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "#research", tone: "neutral", count: 3 }),
    );
    expect(neutralHtml).toContain('data-tone="neutral"');
    expect(neutralHtml).toContain("border-border/55");
    expect(neutralHtml).toContain("bg-muted/65");
    expect(neutralHtml).not.toContain("inkade-tinted-tag");

    const customColorHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "#research", color: "rose" }),
    );
    expect(customColorHtml).toContain('data-tag-color="rose"');
    expect(customColorHtml).toContain("bg-rose-500/8");
    expect(customColorHtml).toContain("text-rose-800");

    const invalidColorHtml = renderToStaticMarkup(
      React.createElement(TagPill, {
        tag: "#research",
        color: "constructor" as unknown as undefined,
      }),
    );
    expect(invalidColorHtml).toContain('data-tag-color="emerald"');

    const hierarchicalHtml = renderToStaticMarkup(
      React.createElement(TagPill, { tag: "research/ux/notes" }),
    );
    expect(hierarchicalHtml).toContain('<span class="opacity-65">research</span>');
    expect(hierarchicalHtml).toContain('<span class="opacity-65">ux</span>');
    expect(hierarchicalHtml).toContain('<span class="font-medium">notes</span>');
    expect(hierarchicalHtml).toContain(">/<");

    const btnHtml = renderToStaticMarkup(
      React.createElement(TagPill, {
        tag: "bug",
        active: true,
        onClick: () => {},
      }),
    );
    expect(btnHtml.startsWith("<button")).toBe(true);
    expect(btnHtml).toContain('data-tone="tinted"');
    expect(btnHtml).toContain('data-active="true"');
    expect(btnHtml).toContain("border-current/35!");
    expect(btnHtml).toContain("bg-[color-mix(in_srgb,var(--tag-base)_20%,var(--background))]");
    expect(btnHtml).toContain("hover:bg-[color-mix(in_srgb,var(--tag-base)_26%,var(--background))]");
    expect(btnHtml).not.toContain("brightness-95");
    expect(btnHtml).not.toContain("brightness-90");
    expect(btnHtml).toContain("aria-pressed=\"true\"");
    expect(btnHtml).toContain("size-2.5 shrink-0");

    const activeNeutralBtnHtml = renderToStaticMarkup(
      React.createElement(TagPill, {
        tag: "ops",
        tone: "neutral",
        active: true,
        onClick: () => {},
      }),
    );
    expect(activeNeutralBtnHtml).toContain("bg-foreground/8");
    expect(activeNeutralBtnHtml).toContain("hover:bg-foreground/12");
    expect(activeNeutralBtnHtml).not.toContain("hover:bg-muted");

    const removableHtml = renderToStaticMarkup(
      React.createElement(TagPill, {
        tag: "#ux",
        onRemove: () => {},
        removeLabel: "Remove tag ux",
      }),
    );
    expect(removableHtml.startsWith("<span")).toBe(true);
    expect(removableHtml).toContain('data-removable="true"');
    expect(removableHtml).toContain('data-slot="tag-pill-remove"');
    expect(removableHtml).toContain('aria-label="Remove tag ux"');
    expect(removableHtml).toContain("hover:bg-foreground/12");
    expect(removableHtml).not.toContain("hover:bg-black/10");

    // Interactive + removable TagPill never nests <button> inside <button>
    const bothHtml = renderToStaticMarkup(
      React.createElement(TagPill, {
        tag: "#design",
        onClick: () => {},
        onRemove: () => {},
        removeLabel: "Remove design",
      }),
    );
    expect(bothHtml.startsWith("<span")).toBe(true);
    const buttonCount = (bothHtml.match(/<button\b/g) ?? []).length;
    expect(buttonCount).toBe(2);
    expect(bothHtml.split("</button>").length).toBe(3);
    expect(bothHtml).not.toMatch(/<button\b(?:(?!<\/button>)[^])*<button\b/);
  });

  it("renders DocumentKindIcon and AdePlatformBadge with semantic tints", () => {
    const outlineHtml = renderToStaticMarkup(
      React.createElement(DocumentKindIcon, { kind: "outline" }),
    );
    expect(outlineHtml).toContain("data-kind=\"outline\"");
    expect(outlineHtml).toContain("text-indigo-600");

    const clipHtml = renderToStaticMarkup(
      React.createElement(DocumentKindIcon, { kind: "clip" }),
    );
    expect(clipHtml).toContain("data-kind=\"clip\"");
    expect(clipHtml).toContain("text-teal-600");

    const bbHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "bb", label: "BB" }),
    );
    expect(bbHtml).toContain("data-ade-kind=\"bb\"");
    expect(bbHtml).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(bbHtml).toContain("border-blue-500/20");
    expect(bbHtml).toContain("text-blue-700");
    expect(bbHtml).toContain("BB");

    const paseoHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "paseo" }),
    );
    expect(paseoHtml).toContain("data-ade-kind=\"paseo\"");
    expect(paseoHtml).toContain("Paseo");

    const cursorHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "cursor" }),
    );
    expect(cursorHtml).toContain("data-ade-kind=\"cursor\"");
    expect(cursorHtml).toContain("Cursor");

    const anyHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "any" }),
    );
    expect(anyHtml).toContain("data-ade-kind=\"any\"");
    expect(anyHtml).toContain("text-slate-700");
  });
});
