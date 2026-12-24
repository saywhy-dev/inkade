import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { splitStreamTail, StreamText } from "./stream-text.tsx";

describe("stream-text", () => {
  it("splits settled prefix and blur tail safely across edge cases", () => {
    expect(splitStreamTail("", 6)).toEqual({ solid: "", tail: "" });
    expect(splitStreamTail("abcdef", 0)).toEqual({ solid: "abcdef", tail: "" });
    expect(splitStreamTail("hi", 6)).toEqual({ solid: "", tail: "hi" });
    expect(splitStreamTail("hello world", 5)).toEqual({
      solid: "hello ",
      tail: "world",
    });
  });

  it("renders blur tail and blinking caret during active streaming", () => {
    const html = renderToStaticMarkup(
      React.createElement(StreamText, {
        text: "Streaming answer",
        streaming: true,
        blurTail: 6,
      }),
    );

    expect(html).toContain('data-slot="stream-text"');
    expect(html).toContain('data-streaming="true"');
    expect(html).toContain("inkade-stream-tail");
    expect(html).toContain("inkade-caret-blink");
    expect(html).toContain("Streaming ");
    expect(html).toContain("answer");
  });

  it("renders settled plain text without tail or caret once streaming finishes", () => {
    const html = renderToStaticMarkup(
      React.createElement(StreamText, {
        text: "Final settled answer",
        streaming: false,
      }),
    );

    expect(html).toContain('data-streaming="false"');
    expect(html).not.toContain("inkade-stream-tail");
    expect(html).not.toContain("inkade-caret-blink");
    expect(html).toContain("Final settled answer");
  });

  it("does not restart local reveal timer when parent passes new inline callbacks", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const root = createRoot(dom.window.document.getElementById("root") as HTMLElement);
    let latestDoneCalls = 0;
    try {
      act(() => {
        root.render(
          React.createElement(StreamText, {
            text: "Hello world!",
            charsPerTick: 4,
            intervalMs: 12,
            onProgress: () => {},
            onDone: () => {
              latestDoneCalls += 1;
            },
          }),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      const midText = dom.window.document.body.textContent ?? "";
      expect(midText.length).toBeGreaterThan(0);

      // Re-render with fresh inline callback references; progress must NOT reset to 0.
      act(() => {
        root.render(
          React.createElement(StreamText, {
            text: "Hello world!",
            charsPerTick: 4,
            intervalMs: 12,
            onProgress: () => {},
            onDone: () => {
              latestDoneCalls += 10;
            },
          }),
        );
      });
      expect((dom.window.document.body.textContent ?? "").length).toBeGreaterThanOrEqual(midText.length);

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(dom.window.document.body.textContent).toBe("Hello world!");
      expect(latestDoneCalls).toBe(10);
    } finally {
      act(() => {
        root.unmount();
      });
      dom.window.close();
      Object.assign(globalThis, prevGlobals);
    }
  });
});
