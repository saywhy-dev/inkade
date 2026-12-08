import { describe, expect, it } from "bun:test";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  collectTextSegments,
  unwrapInkadeMarks,
  wrapTextRangeWithMark,
} from "./reader-dom-helpers.ts";

describe("reader-dom-helpers wrapTextRangeWithMark", () => {
  it("skips whitespace-only text nodes between inline code elements while wrapping all non-whitespace fragments", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const prose = env.document.createElement("div");
      prose.className = "inkade-prose";
      prose.innerHTML =
        "<p>Surface <code>#0B0C0E</code> <code>#14161B</code>  <code>#FFFFFF</code> tokens stay crisp.</p>";

      const { fullText, segments } = collectTextSegments(prose);
      const quote = "Surface #0B0C0E #14161B  #FFFFFF tokens";
      const matchStart = fullText.indexOf(quote);
      expect(matchStart).toBe(0);

      const firstMark = wrapTextRangeWithMark(segments, matchStart, matchStart + quote.length, {
        "data-highlight-id": "hl_code_span",
        "data-color": "blue",
      });
      expect(firstMark).not.toBeNull();

      const marks = [...prose.querySelectorAll<HTMLElement>("mark[data-highlight-id='hl_code_span']")];
      // Expected trimmed fragments: "Surface", "#0B0C0E", "#14161B", "#FFFFFF", "tokens" — ZERO whitespace slivers.
      expect(marks.map((m) => m.textContent)).toEqual([
        "Surface",
        "#0B0C0E",
        "#14161B",
        "#FFFFFF",
        "tokens",
      ]);
      expect(marks.every((m) => (m.textContent ?? "") === (m.textContent ?? "").trim() && (m.textContent ?? "").length > 0)).toBe(true);
      expect(firstMark).toBe(marks[0]!);

      unwrapInkadeMarks(prose);
      expect(prose.querySelectorAll("mark[data-highlight-id]").length).toBe(0);
      expect(prose.textContent).toBe("Surface #0B0C0E #14161B  #FFFFFF tokens stay crisp.");
    } finally {
      env.cleanup();
    }
  });

  it("returns null and emits no mark when the matched slice contains only whitespace", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const prose = env.document.createElement("div");
      prose.innerHTML = "<p><code>#0B0C0E</code>   <code>#14161B</code></p>";

      const { fullText, segments } = collectTextSegments(prose);
      const wsStart = fullText.indexOf("   ");
      expect(wsStart).toBeGreaterThan(0);

      const mark = wrapTextRangeWithMark(segments, wsStart, wsStart + 3, {
        "data-highlight-id": "hl_ws_only",
        "data-color": "amber",
      });

      expect(mark).toBeNull();
      expect(prose.querySelectorAll("mark[data-highlight-id]").length).toBe(0);
    } finally {
      env.cleanup();
    }
  });
});
