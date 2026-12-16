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
      expect(match?.[0]).toContain("size-8 sm:size-7");
      expect(match?.[0]).not.toContain("size-7 sm:size-6");
    }
    const hunk = html.match(/<button[^>]*>hunk-1<\/button>/);
    expect(hunk?.[0]).toContain("min-h-6");
  });
});
