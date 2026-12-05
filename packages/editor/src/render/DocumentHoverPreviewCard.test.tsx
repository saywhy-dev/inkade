import { describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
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
});
