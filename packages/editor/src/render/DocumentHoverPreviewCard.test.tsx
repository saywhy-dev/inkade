import { describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentHoverPreviewCard } from "./DocumentHoverPreviewCard.tsx";

describe("DocumentHoverPreviewCard", () => {
  it("stretches full width and suppresses duplicate excerpt matching displayTitle", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <DocumentHoverPreviewCard
          compact
          doc={{
            id: asDocumentId("doc_daily"),
            kind: "article",
            title: "Daily · Today",
            slug: "daily-today",
            excerpt: "# Daily · Today",
          }}
          onOpenDocument={() => {}}
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("w-full");
    const occurrences = html.match(/Daily · Today/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it("renders distinct excerpts normally", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentHoverPreviewCard
          compact
          doc={{
            id: asDocumentId("doc_guide"),
            kind: "article",
            title: "Welcome to Inkade",
            slug: "welcome",
            excerpt: "Bridging daily outliner thinking with long-form reports.",
          }}
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("Welcome to Inkade");
    expect(html).toContain("Bridging daily outliner thinking");
  });

  it("caps tags at 3 and renders calm borderless excerpt typography without inner boxes", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentHoverPreviewCard
          doc={{
            id: asDocumentId("doc_clean"),
            kind: "article",
            title: "Architecture Spec",
            excerpt: "Clean calm typography summary without bordered grey boxes.",
            tags: ["alpha", "beta", "gamma", "delta", "epsilon"],
          }}
          onOpenDocument={() => {}}
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("line-clamp-3");
    expect(html).not.toContain("bg-muted/30");
    expect(html).toContain("alpha");
    expect(html).toContain("gamma");
    expect(html).not.toContain("delta");
  });

  it("renders compact variant, docStatus badge, icon, and side-peek action cleanly", () => {
    initInkadeI18n("en-US");
    try {
      const html = renderToStaticMarkup(
        <InkadeI18nProvider locale="en-US">
          <DocumentHoverPreviewCard
            compact
            doc={{
              id: asDocumentId("doc_compact"),
              kind: "outline",
              title: "Compact Notes",
              icon: "🧩",
              docStatus: "evergreen",
              excerpt: "Trimmed compact excerpt with two lines max.",
            }}
            onOpenDocument={() => {}}
            onSidePeek={() => {}}
          />
        </InkadeI18nProvider>,
      );

      expect(html).toContain('data-compact="true"');
      expect(html).toContain("line-clamp-2");
      expect(html).toContain("text-[13px]");
      expect(html).toContain("Evergreen");
      expect(html).toContain("🧩");
      expect(html).toContain('data-side-peek="true"');
      expect(html).toContain("text-muted-foreground");
      expect(html).toContain("shrink-0 text-indigo-600 dark:text-indigo-400 size-3");
      expect(html).not.toContain('data-variant="secondary"');
    } finally {
      initInkadeI18n("zh-CN");
    }
  });

  it("renders sm (20px) TagPills with resolveTagColor injection and safe fallback", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentHoverPreviewCard
          doc={{
            id: asDocumentId("doc_colored_tags"),
            kind: "article",
            title: "Tagged Preview",
            excerpt: "Preview with workspace tag colors.",
            tags: ["research", "custom-tag", "fallback-tag"],
          }}
          resolveTagColor={(tag) => {
            if (tag === "research") return "rose";
            if (tag === "custom-tag") return "not-a-valid-hue";
            return null;
          }}
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("h-5 px-2 text-[11px]");
    expect(html).not.toContain("h-6 px-2.5 text-xs");
    expect(html).toContain('data-tag-color="rose"');
  });
});
