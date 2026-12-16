import { describe, expect, it } from "bun:test";
import { extractInlineTags } from "./links.ts";
import { parseDocumentOnce } from "./parse-once.ts";
import { isCssHexColorLiteral } from "./syntax-wikilink.ts";

describe("inline tag extraction hex color filtering", () => {
  it("recognizes 3, 6, and 8 digit CSS hex color literals without rejecting non-hex tags", () => {
    expect(isCssHexColorLiteral("0B0C0E")).toBe(true);
    expect(isCssHexColorLiteral("FFFFFF")).toBe(true);
    expect(isCssHexColorLiteral("14161B")).toBe(true);
    expect(isCssHexColorLiteral("fff")).toBe(true);
    expect(isCssHexColorLiteral("0B0C0EFF")).toBe(true);

    expect(isCssHexColorLiteral("design-system")).toBe(false);
    expect(isCssHexColorLiteral("v2")).toBe(false);
    expect(isCssHexColorLiteral("2026")).toBe(false);
    expect(isCssHexColorLiteral("color/0B0C0E")).toBe(false);
    expect(isCssHexColorLiteral("0B0C0E-dark")).toBe(false);
    expect(isCssHexColorLiteral("技术调研")).toBe(false);
  });

  it("excludes CSS hex colors from extractInlineTags and parseDocumentOnce while preserving legitimate tags", () => {
    const markdown = [
      "# OLED Theme Spec",
      "",
      "Canvas uses #0B0C0E, card uses (#14161B), light paper is **#FFFFFF**, shorthand #fff, and translucent #0B0C0ECC.",
      "Inline code `#0B0C0E` and `#ignored-code-tag` plus https://example.com#section stay excluded.",
      "",
      "| Token | Hex |",
      "| --- | --- |",
      "| Canvas | #0B0C0E |",
      "| Code | #14161B |",
      "",
      "Real tags: #design-system #project/inkade #v2 #2026 #color/0B0C0E #0B0C0E-dark #技术调研.",
    ].join("\n");

    const expected = [
      "design-system",
      "project/inkade",
      "v2",
      "2026",
      "color/0B0C0E",
      "0B0C0E-dark",
      "技术调研",
    ];

    expect(extractInlineTags(markdown)).toEqual(expected);
    expect(parseDocumentOnce(markdown).inlineTags).toEqual(expected);
  });

  it("memoizes by input string without leaking cached arrays into caller mutations", () => {
    const markdown = "Ship #release notes with `#ignored` and #docs";
    const first = extractInlineTags(markdown);
    expect(first).toEqual(["release", "docs"]);

    first.push("mutated-by-caller");
    expect(extractInlineTags(markdown)).toEqual(["release", "docs"]);
    expect(extractInlineTags(markdown)).not.toBe(extractInlineTags(markdown));

    // Large documents deliberately bypass the inline cache and stay correct.
    const huge = `${markdown}\n${"filler text\n".repeat(600)}`;
    expect(huge.length).toBeGreaterThan(4_096);
    expect(extractInlineTags(huge)).toEqual(["release", "docs"]);
  });

  it("fast single-line path matches full remark AST across tricky CommonMark edge cases", () => {
    const cases = [
      "#tag",
      "# heading #tag",
      "## #tag",
      ">#bq #tag",
      "   #indented3",
      "    #indented4-code",
      "-     #123 #中文标签 #a/b",
      "- [ ] Ship #v1 #backend_api",
      "Fix #ff00aa (#00ff00) #real",
      "foo_bar #tag_1",
      "=_#under_",
      ")_#under_",
      "]_#under_",
      "/_#under_",
      "(_#under_)",
      "*#em*",
      "`#code` #real",
      "https://a.b/#frag #real",
      "www.a.b/#frag #real",
      "[text](#frag) #real",
      "![alt](#frag) #real",
      "\\#escaped",
      "&#35;entity",
      "foo(#tag)",
      "[#tag]",
      "1. #item",
      "foo—_#em_",
    ];
    for (const sample of cases) {
      expect({ sample, tags: extractInlineTags(sample) }).toEqual({
        sample,
        tags: [...parseDocumentOnce(sample).inlineTags],
      });
    }
  });
});
