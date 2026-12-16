import { describe, expect, test } from "bun:test";
import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
} from "../types/artifact.ts";
import {
  extractArtifactBlocks,
  formatInkadeArtifactFence,
  parseInkadeArtifactPayload,
  replaceInkadeArtifactFencesWithFallback,
  serializeInkadeArtifactPayload,
} from "./artifact.ts";

describe("markdown/artifact: payload parsing, height clamping, fence formatting, and AST fallback replacement", () => {
  test("parseInkadeArtifactPayload clamps heightPx/height bounds and falls back on malformed YAML", () => {
    expect(
      parseInkadeArtifactPayload("id: art_low\ntitle: Compact Widget\nheight: 50"),
    ).toEqual({
      id: "art_low",
      title: "Compact Widget",
      height: ARTIFACT_MIN_HEIGHT_PX,
    });

    expect(
      parseInkadeArtifactPayload("id: art_high\nheightPx: 9999"),
    ).toEqual({
      id: "art_high",
      height: ARTIFACT_MAX_HEIGHT_PX,
    });

    expect(
      parseInkadeArtifactPayload("id: art_bad_h\nheight: -10"),
    ).toEqual({
      id: "art_bad_h",
    });

    // Unquoted colon-space breaks strict YAML and exercises parseKeyValueLinesFallback
    expect(
      parseInkadeArtifactPayload("id: art_fallback\ntitle: Phase 2: Architecture: Overview\nheight: 480"),
    ).toEqual({
      id: "art_fallback",
      title: "Phase 2: Architecture: Overview",
      height: 480,
    });
  });

  test("serializeInkadeArtifactPayload and formatInkadeArtifactFence round-trip and upgrade fence length for embedded backticks", () => {
    const serialized = serializeInkadeArtifactPayload({
      id: "  art_1  ",
      title: "  Revenue Chart  ",
      height: 10,
    });
    expect(parseInkadeArtifactPayload(serialized)).toEqual({
      id: "art_1",
      title: "Revenue Chart",
      height: ARTIFACT_MIN_HEIGHT_PX,
    });

    const defaultFence = formatInkadeArtifactFence({ id: "art_def", title: "Default Height" });
    const extractedDefault = extractArtifactBlocks(defaultFence);
    expect(extractedDefault).toHaveLength(1);
    expect(extractedDefault[0]).toMatchObject({
      id: "art_def",
      title: "Default Height",
      height: ARTIFACT_DEFAULT_HEIGHT_PX,
    });

    const fenceWithTicks = formatInkadeArtifactFence({
      id: "art_ticks",
      title: "Uses ``` triple backticks",
      height: 500,
    });
    expect(fenceWithTicks.startsWith("````inkade-artifact\n")).toBe(true);
    const reparsed = extractArtifactBlocks(fenceWithTicks);
    expect(reparsed).toHaveLength(1);
    expect(reparsed[0]).toMatchObject({
      id: "art_ticks",
      title: "Uses ``` triple backticks",
      height: 500,
    });
  });

  test("extractArtifactBlocks ignores missing-id fences and fake fences nested inside outer code blocks", () => {
    const markdown = [
      "# Interactive Report",
      "",
      "```inkade-artifact",
      "id: art_real_1",
      "title: Live Metrics",
      "height: 420",
      "```",
      "",
      "```inkade-artifact",
      "title: Missing ID Must Be Ignored",
      "```",
      "",
      "````markdown",
      "```inkade-artifact",
      "id: art_fake_nested",
      "title: Example Inside Code Block",
      "```",
      "````",
    ].join("\n");

    const blocks = extractArtifactBlocks(markdown);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      id: "art_real_1",
      title: "Live Metrics",
      height: 420,
    });
    expect(markdown.slice(blocks[0]!.startOffset, blocks[0]!.endOffset)).toBe(blocks[0]!.rawFence);
  });

  test("replaceInkadeArtifactFencesWithFallback replaces real blocks with fallbackMarkdown or title while keeping nested examples intact", () => {
    const markdown = [
      "# Export Preview",
      "",
      "```inkade-artifact",
      "id: art_with_fallback",
      "title: Interactive Map",
      "```",
      "",
      "```inkade-artifact",
      "id: art_title_only",
      "title: Fallback Title Block",
      "```",
      "",
      "```inkade-artifact",
      "id: art_no_title",
      "```",
      "",
      "````markdown",
      "```inkade-artifact",
      "id: art_with_fallback",
      "title: Nested Sample Must Survive",
      "```",
      "````",
    ].join("\n");

    const replaced = replaceInkadeArtifactFencesWithFallback(
      markdown,
      new Map([
        [
          "art_with_fallback",
          {
            title: "Interactive Map",
            fallbackMarkdown: "| Region | Score |\n| --- | --- |\n| APAC | 98 |",
          },
        ],
        [
          "art_title_only",
          {
            title: "Resolved Title",
            fallbackMarkdown: "   ",
          },
        ],
      ]),
    );

    expect(replaced).toContain("| Region | Score |\n| --- | --- |\n| APAC | 98 |");
    expect(replaced).toContain("> **Resolved Title**");
    expect(replaced).not.toContain("id: art_no_title");
    // Nested documentation sample remains untouched
    expect(replaced).toContain("title: Nested Sample Must Survive");
  });
});
