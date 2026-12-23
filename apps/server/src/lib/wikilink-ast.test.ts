import { describe, expect, test } from "bun:test";
import { parseObsidianWikiLinks, rewriteObsidianWikiLinks } from "./wikilink-ast.ts";

describe("apps/server Obsidian WikiLink AST parser & rewriter", () => {
  test("parseObsidianWikiLinks and rewriteObsidianWikiLinks skip code blocks and inline code", () => {
    const md = [
      "See [[Old Note#Architecture|Core Design]] and ![[diagram.png]].",
      "",
      "Inline code `[[Should Stay Untouched]]` remains untouched.",
      "",
      "```markdown",
      "[[Also Untouched Inside Fence]]",
      "![[ignored.png]]",
      "```",
    ].join("\n");

    const parsed = parseObsidianWikiLinks(md);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      isEmbed: false,
      target: "Old Note",
      anchor: "Architecture",
      alias: "Core Design",
    });
    expect(parsed[1]).toMatchObject({
      isEmbed: true,
      target: "diagram.png",
    });

    const rewritten = rewriteObsidianWikiLinks(md, (link) => {
      if (link.isEmbed) return "![diagram.png](/api/v1/attachments/att_1/download)";
      if (link.target === "Old Note") {
        return `[[Renamed Note#${link.anchor}|${link.alias}]]`;
      }
      return null;
    });

    expect(rewritten.rewrittenCount).toBe(2);
    expect(rewritten.markdown).toContain("[[Renamed Note#Architecture|Core Design]]");
    expect(rewritten.markdown).toContain("![diagram.png](/api/v1/attachments/att_1/download)");
    expect(rewritten.markdown).toContain("`[[Should Stay Untouched]]`");
    expect(rewritten.markdown).toContain("[[Also Untouched Inside Fence]]");
  });

  test("EXT-28 balanced scanning parses nested bracket aliases and HTML blocks/comments", () => {
    const md = [
      "Nested [[Secret Plan|see [note]]] and [[Secret Plan|[[Public Doc]]]].",
      "",
      "<p>[[Secret Plan]]</p>",
      "",
      "<!-- [[Comment Secret]] -->",
    ].join("\n");

    const parsedDefault = parseObsidianWikiLinks(md);
    expect(parsedDefault.map((item) => ({ target: item.target, alias: item.alias }))).toEqual([
      { target: "Secret Plan", alias: "see [note]" },
      { target: "Secret Plan", alias: "[[Public Doc]]" },
      { target: "Secret Plan", alias: null },
    ]);

    const parsedWithComments = parseObsidianWikiLinks(md, { includeHtmlComments: true });
    expect(parsedWithComments.map((item) => item.target)).toEqual([
      "Secret Plan",
      "Secret Plan",
      "Secret Plan",
      "Comment Secret",
    ]);

    const unclosed = parseObsidianWikiLinks("[[unclosed [[Secret Plan]] and [[ ]][[Second Secret]]");
    expect(unclosed.map((item) => item.target)).toEqual(["Secret Plan", "Second Secret"]);

    const nestedPrefixWithAlias = parseObsidianWikiLinks(
      "[[unclosed [[Secret Plan|safe alias]] and [[Secret Plan|see [unclosed]] and [[Secret Plan|[[Private Two]]",
    );
    expect(nestedPrefixWithAlias.map((item) => ({ target: item.target, alias: item.alias }))).toEqual([
      { target: "Secret Plan", alias: "safe alias" },
      { target: "Secret Plan", alias: "see [unclosed" },
      { target: "Secret Plan", alias: "[[Private Two" },
    ]);
  });
});
