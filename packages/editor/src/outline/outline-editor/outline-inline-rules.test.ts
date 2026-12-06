import { describe, expect, it } from "bun:test";
import { computeRelativeInlineSpecs, INLINE_PREVIEW_RULES } from "./outline-inline-rules.ts";

describe("INLINE_PREVIEW_RULES declarative engine", () => {
  it("registers all 11 inline preview rules in precedence order", () => {
    expect(INLINE_PREVIEW_RULES.map((r) => r.id)).toEqual([
      "code",
      "image",
      "link",
      "wikilink",
      "blockref",
      "highlight",
      "inlineMath",
      "bold",
      "italic",
      "strike",
      "tag",
    ]);
  });

  it("produces matching inline & widget specs outside cursor and reveals delimiters when cursor is inside", () => {
    const sample =
      "See `code` ![alt](/img/a.png) [web](https://example.com) [pdf](inkade://pdf/1) [blk](inkade://doc/2) [[Note]] ((blk_1)) ==hi== $x+1$ **bold** *it* ~~del~~ #tag_1";
    const outside = computeRelativeInlineSpecs(sample, null, null);

    expect(outside.widgets).toEqual([{ offset: sample.indexOf(")") + 1, imageSrc: "/img/a.png", alt: "alt" }]);
    const attrsList = outside.inline.map((s) => s.attrs);
    expect(attrsList.some((a) => a["data-wikilink"] === "Note")).toBe(true);
    expect(attrsList.some((a) => a["data-block-ref"] === "blk_1")).toBe(true);
    expect(attrsList.some((a) => a["data-external-url"] === "https://example.com")).toBe(true);
    expect(attrsList.some((a) => a["data-inkade-pdf-citation"] === "inkade://pdf/1")).toBe(true);
    expect(attrsList.some((a) => a["data-inkade-doc-block"] === "inkade://doc/2")).toBe(true);
    expect(attrsList.some((a) => a["data-outline-tag"] === "tag_1")).toBe(true);
    expect(attrsList.some((a) => (a["class"] ?? "").includes("text-[0px]"))).toBe(true);

    const boldStart = sample.indexOf("**bold**");
    const insideBold = computeRelativeInlineSpecs(sample, boldStart + 3, boldStart + 3);
    const boldSpecs = insideBold.inline.filter((s) => s.fromOffset >= boldStart && s.toOffset <= boldStart + 8);
    expect(boldSpecs).toEqual([
      { fromOffset: boldStart, toOffset: boldStart + 8, attrs: { class: "font-semibold text-foreground" } },
    ]);
  });

  it("enforces code-first overlap precedence and skips unsafe image URLs", () => {
    const text = "`**not bold** [[not wiki]] #not_tag` ![bad](javascript:alert(1))";
    const res = computeRelativeInlineSpecs(text, null, null);
    expect(res.widgets).toEqual([]);
    expect(res.inline.some((s) => Boolean(s.attrs["data-wikilink"]))).toBe(false);
    expect(res.inline.some((s) => Boolean(s.attrs["data-outline-tag"]))).toBe(false);
  });
});
