import { describe, expect, test } from "bun:test";
import {
  applyMarkdownInlineWrap,
  applyTriggerSuggestion,
  detectCaptureTrigger,
  insertBlockquoteLine,
  insertChecklistLine,
  insertTriggerPrefix,
  resolveCaptureScrollPaddingBottom,
} from "./capture-helpers.ts";

describe("capture-helpers single-layer toolbar editing operations", () => {
  test("resolves scroll padding for the slimmer single-layer dock across targets and keyboard states", () => {
    expect(resolveCaptureScrollPaddingBottom("daily", 34, 0)).toBe(158);
    expect(resolveCaptureScrollPaddingBottom("inbox", 12, 0)).toBe(140);
    expect(resolveCaptureScrollPaddingBottom("inbox", 34, 300)).toBe(472);
    expect(resolveCaptureScrollPaddingBottom("clip", 34, 300)).toBe(146);
    expect(resolveCaptureScrollPaddingBottom("clip", 4, 0)).toBe(128);
  });

  test("inserts blockquote lines cleanly at empty input or after existing prose", () => {
    expect(insertBlockquoteLine("", { start: 0, end: 0 })).toEqual({
      text: "> ",
      selection: { start: 2, end: 2 },
    });
    expect(insertBlockquoteLine("Thought", { start: 7, end: 7 })).toEqual({
      text: "Thought\n> ",
      selection: { start: 10, end: 10 },
    });
    expect(insertBlockquoteLine("Line 1\n", { start: 7, end: 7 })).toEqual({
      text: "Line 1\n> ",
      selection: { start: 9, end: 9 },
    });
  });

  test("inserts checklist lines and wraps inline bold spans cleanly", () => {
    expect(insertChecklistLine("Header", { start: 6, end: 6 })).toEqual({
      text: "Header\n- [ ] ",
      selection: { start: 13, end: 13 },
    });
    expect(applyMarkdownInlineWrap("hello world", { start: 6, end: 11 }, "**")).toEqual({
      text: "hello **world**",
      selection: { start: 8, end: 13 },
    });
  });

  test("triggers and completes #tag insertion cleanly", () => {
    const inserted = insertTriggerPrefix("Quick idea", { start: 10, end: 10 }, "#");
    expect(inserted).toEqual({
      text: "Quick idea #",
      selection: { start: 12, end: 12 },
    });

    const detected = detectCaptureTrigger("Quick idea #mob", 15);
    expect(detected).toEqual({
      kind: "tag",
      query: "mob",
      rangeFrom: 11,
      rangeTo: 15,
    });
    if (detected) {
      expect(applyTriggerSuggestion("Quick idea #mob", detected, "mobile")).toEqual({
        text: "Quick idea #mobile ",
        selection: { start: 19, end: 19 },
      });
    }
  });

  test("triggers and completes [[ wikilink insertion cleanly", () => {
    const inserted = insertTriggerPrefix("See", { start: 3, end: 3 }, "[[");
    expect(inserted).toEqual({
      text: "See [[",
      selection: { start: 6, end: 6 },
    });

    const detected = detectCaptureTrigger("See [[Arc", 9);
    expect(detected).toEqual({
      kind: "wikilink",
      query: "Arc",
      rangeFrom: 4,
      rangeTo: 9,
    });
    if (detected) {
      expect(applyTriggerSuggestion("See [[Arc", detected, "Architecture")).toEqual({
        text: "See [[Architecture]] ",
        selection: { start: 21, end: 21 },
      });
    }
  });
});
