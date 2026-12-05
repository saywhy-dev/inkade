import { describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_TYPOGRAPHY_PREFS } from "../../core/index.ts";
import { ArticleReader } from "../ArticleReader.tsx";
import { ReaderHeader } from "./ReaderHeader.tsx";

const SAMPLE_ARTICLE: DocumentRecord = {
  id: asDocumentId("doc_welcome"),
  workspaceId: asWorkspaceId("ws_default"),
  spaceId: asSpaceId("spc_research"),
  kind: "article",
  title: "Welcome to Inkade",
  slug: "welcome-to-inkade",
  dailyDate: null,
  contentMarkdown: "Inkade is your ADE-native knowledge hub.",
  contentText: "Inkade is your ADE-native knowledge hub.",
  excerpt: "Inkade is your ADE-native knowledge hub.",
  tags: ["guide"],
  properties: {},
  pinned: false,
  trashedAt: null,
  unreadAgentUpdate: false,
  lastEditedByType: "human",
  version: 1,
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:00:00.000Z",
};

describe("ArticleReader & ReaderHeader chrome restraint", () => {
  it("renders zero-height transparent progress bar at scroll top (no double divider track)", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <ArticleReader
          document={SAMPLE_ARTICLE}
          hideTitleHeader
          hideTypographyControl
          showToc={false}
        />
      </InkadeI18nProvider>,
    );

    expect(html).not.toContain("bg-border/30");
    expect(html).toContain("bg-transparent");
    expect(html).toContain("opacity:0");
    expect(html).not.toContain("阅读偏好");
  });

  it("returns null from ReaderHeader when hideTitleHeader and hideTypographyControl are set on standard articles", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <ReaderHeader
          activeFontFamily="sans"
          activeMeasure="72ch"
          document={SAMPLE_ARTICLE}
          hideTitleHeader
          hideTypographyControl
          onUpdatePrefs={() => {}}
          paperMode="default"
          prefs={DEFAULT_TYPOGRAPHY_PREFS}
          readingStats={{ wordCount: 10, minutes: 1 }}
        />
      </InkadeI18nProvider>,
    );

    expect(html).toBe("");
  });
});
