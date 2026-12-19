import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { SectionChangeMinibar } from "./SectionChangeMinibar.tsx";

describe("SectionChangeMinibar hit targets", () => {
  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("uses comfortable icon-sm navigation buttons and roomier hunk jump chips", () => {
    const html = renderToStaticMarkup(
      <SectionChangeMinibar
        activeHunkId={null}
        onJumpToHunk={() => undefined}
        onNextChange={() => undefined}
        onPrevChange={() => undefined}
        stats={[
          {
            key: "section-1",
            heading: "Search",
            level: 2,
            line: 1,
            additions: 2,
            deletions: 1,
            hunkIds: ["hunk-1"],
          },
        ]}
      />,
    );
    for (const label of ["Previous change", "Next change"]) {
      const match = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
      expect(match, `button ${label}`).not.toBeNull();
      expect(match?.[0]).toContain('data-inkade-size="icon-sm"');
      expect(match?.[0]).toContain('data-icon-only="true"');
      expect(match?.[0]).not.toContain('data-inkade-size="icon-xs"');
    }
    const hunk = html.match(/<button[^>]*>hunk-1<\/button>/);
    expect(hunk?.[0]).toContain("min-h-6");
  });

  it("renders human-readable Document preamble label instead of v0 for preamble changes", () => {
    const html = renderToStaticMarkup(
      <SectionChangeMinibar
        activeHunkId={null}
        onJumpToHunk={() => undefined}
        onNextChange={() => undefined}
        onPrevChange={() => undefined}
        stats={[
          {
            key: "preamble",
            heading: "",
            level: 0,
            line: 0,
            additions: 1,
            deletions: 0,
            hunkIds: ["hunk-0"],
          },
        ]}
      />,
    );
    expect(html).toContain("Document preamble");
    expect(html).not.toContain("v0");
  });
});
