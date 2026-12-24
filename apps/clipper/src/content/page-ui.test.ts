import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { applyClipperHostIsolation, HOST_ISOLATION_STYLES } from "./page-ui-entry.tsx";
import { PAGE_UI_TOKENS_CSS } from "./styles/tokens.ts";
import {
  buildDocumentTextIndex,
  locateHighlightRange,
  mapOffsetSpanToRange,
  resolveHighlightNodeOffsets,
} from "./highlight-renderer.ts";
import { sanitizeReaderHtml } from "./reader-sanitizer.ts";
import {
  expandRegionToParent,
  findInitialSelectableElement,
  moveRegionToSibling,
  shrinkRegionToChild,
} from "./region-selector-core.ts";

function withJsdom(html: string, run: (doc: Document) => void): void {
  const dom = new JSDOM(html);
  try {
    run(dom.window.document);
  } finally {
    dom.window.close();
  }
}

describe("@inkade/clipper page UI engines", () => {
  test("buildDocumentTextIndex skips clipper Shadow root & scripts and resolves cross-node W3C anchors", () => {
    withJsdom(
      `<!doctype html>
      <html>
        <body>
          <article>
            <p>First <strong>bold anchor</strong> paragraph ends here.</p>
            <script>var ignored = "bold anchor";</script>
          </article>
          <div id="inkade-clipper-root">Clipper shadow UI text</div>
        </body>
      </html>`,
      (document) => {
        const index = buildDocumentTextIndex(document.body);
        expect(index.fullText).toContain("First bold anchor paragraph ends here.");
        expect(index.fullText).not.toContain("var ignored");
        expect(index.fullText).not.toContain("Clipper shadow UI text");

        // Test cross-TextNode span resolution ("bold anchor paragraph")
        const spanStart = index.fullText.indexOf("bold anchor paragraph");
        const spanEnd = spanStart + "bold anchor paragraph".length;
        const endpoints = resolveHighlightNodeOffsets(index, spanStart, spanEnd);
        expect(endpoints).not.toBeNull();
        expect(endpoints?.startNode.textContent).toBe("bold anchor");
        expect(endpoints?.startOffset).toBe(0);
        expect(endpoints?.endNode.textContent).toBe(" paragraph ends here.");
        expect(endpoints?.endOffset).toBe(" paragraph".length);

        const range = mapOffsetSpanToRange(document, index, spanStart, spanEnd);
        expect(range).not.toBeNull();
        expect(range?.toString()).toBe("bold anchor paragraph");
        expect(range?.startContainer.textContent).toBe("bold anchor");
        expect(range?.startOffset).toBe(0);
        expect(range?.endContainer.textContent).toBe(" paragraph ends here.");
        expect(range?.endOffset).toBe(" paragraph".length);

        const located = locateHighlightRange(
          document,
          {
            quote: "bold anchor paragraph",
            prefixContext: "First ",
            suffixContext: " ends here.",
          },
          index,
        );
        expect(located?.exact).toBe(true);
        expect(located?.range.toString()).toBe("bold anchor paragraph");
        expect(located?.range.startContainer.textContent).toBe("bold anchor");
        expect(located?.range.startOffset).toBe(0);
        expect(located?.range.endContainer.textContent).toBe(" paragraph ends here.");
        expect(located?.range.endOffset).toBe(" paragraph".length);
      },
    );
  });

  test("RegionPicker keyboard state machine navigates parent, child stack, and siblings cleanly", () => {
    withJsdom(
      `<!doctype html>
      <html>
        <body>
          <main id="main">
            <section id="sec1">
              <p id="p1">Paragraph with <span id="span1">inline</span> text.</p>
            </section>
            <section id="sec2"><p id="p2">Second section content</p></section>
          </main>
          <div id="inkade-clipper-root">HUD</div>
        </body>
      </html>`,
      (document) => {
        const span1 = document.getElementById("span1")!;
        const p1 = document.getElementById("p1")!;
        const sec1 = document.getElementById("sec1")!;
        const sec2 = document.getElementById("sec2")!;
        const main = document.getElementById("main")!;
        const rootHud = document.getElementById("inkade-clipper-root")!;

        expect(findInitialSelectableElement(rootHud)).toBeNull();
        expect(findInitialSelectableElement(span1)?.id).toBe("p1");

        // ArrowLeft expands p1 -> sec1 -> main (stops before body)
        const exp1 = expandRegionToParent(p1, []);
        expect(exp1.next.id).toBe("sec1");
        expect(exp1.stack.map((e) => e.id)).toEqual(["p1"]);

        const exp2 = expandRegionToParent(exp1.next, exp1.stack);
        expect(exp2.next.id).toBe("main");
        expect(exp2.stack.map((e) => e.id)).toEqual(["p1", "sec1"]);

        const expAtBody = expandRegionToParent(main, exp2.stack);
        expect(expAtBody.next.id).toBe("main");

        // ArrowRight shrinks back along stack
        const shr1 = shrinkRegionToChild(exp2.next, exp2.stack);
        expect(shr1.next.id).toBe("sec1");
        const shr2 = shrinkRegionToChild(shr1.next, shr1.stack);
        expect(shr2.next.id).toBe("p1");

        // ArrowUp / ArrowDown moves between sec1 and sec2
        expect(moveRegionToSibling(sec1, 1)?.id).toBe("sec2");
        expect(moveRegionToSibling(sec2, -1)?.id).toBe("sec1");
        expect(moveRegionToSibling(sec2, 1)).toBeNull();
      },
    );
  });

  test("sanitizeReaderHtml strips XSS vectors while keeping clean article markup", () => {
    withJsdom("<!doctype html><html><body></body></html>", (document) => {
      const dirty = `
        <article>
          <h1 onclick="alert(1)">Clean Title</h1>
          <p style="color:red">Safe text with <a href="javascript:alert(2)">bad link</a> and <a href="https://inkade.app">good link</a>.</p>
          <img src="https://cdn.example.com/ok.png" onerror="steal()" />
          <img src="data:image/svg+xml;base64,PHN2Zz4=" />
          <img src="data:image/png;base64,iVBORw0KGgo=" />
          <svg onload="alert(3)"><circle r="10" /></svg>
          <math><mi onclick="alert(4)">x</mi></math>
          <script>window.pwned = true;</script>
          <iframe src="https://evil.example.com"></iframe>
        </article>
      `;
      const clean = sanitizeReaderHtml(dirty, document);
      expect(clean).toContain("Clean Title");
      expect(clean).toContain("https://inkade.app");
      expect(clean).toContain('rel="noopener noreferrer"');
      expect(clean).toContain('target="_blank"');
      expect(clean).toContain("https://cdn.example.com/ok.png");
      expect(clean).toContain("data:image/png;base64,iVBORw0KGgo=");
      expect(clean).not.toContain("onclick");
      expect(clean).not.toContain("onerror");
      expect(clean).not.toContain("onload");
      expect(clean).not.toContain("javascript:");
      expect(clean).not.toContain("data:image/svg+xml");
      expect(clean).not.toContain("<script");
      expect(clean).not.toContain("<iframe");
      expect(clean).not.toContain("<svg");
      expect(clean).not.toContain("<math");
      expect(clean).not.toContain("style=");

      // Fails closed when no supported DOM window is available
      expect(sanitizeReaderHtml(dirty)).toBe("");
    });
  });

  test("buildDocumentTextIndex and locateHighlightRange support Shadow DOM Reader article rootNode with real Range offsets", () => {
    withJsdom(
      `<!doctype html>
      <html>
        <body>
          <div id="inkade-clipper-root">
            <article id="reader-body">
              <p>Reader mode enables focused W3C highlighting.</p>
            </article>
            <div data-inkade-ui-chrome="true">focused W3C highlighting</div>
          </div>
        </body>
      </html>`,
      (document) => {
        const readerEl = document.getElementById("reader-body")!;
        const index = buildDocumentTextIndex(readerEl);
        const expectedSentence = "Reader mode enables focused W3C highlighting.";
        const targetQuote = "focused W3C highlighting";
        expect(index.fullText.trim()).toBe(expectedSentence);

        const hostIndex = buildDocumentTextIndex(document.body);
        expect(hostIndex.fullText.trim()).toBe("");

        const located = locateHighlightRange(
          document,
          { quote: targetQuote, prefixContext: "enables ", suffixContext: "." },
          index,
          readerEl,
        );
        expect(located?.exact).toBe(true);
        expect(located?.range.toString()).toBe(targetQuote);
        expect(located?.range.startContainer.textContent).toBe(expectedSentence);
        expect(located?.range.endContainer.textContent).toBe(expectedSentence);
        const expectedStartOffset = expectedSentence.indexOf(targetQuote);
        expect(located?.range.startOffset).toBe(expectedStartOffset);
        expect(located?.range.endOffset).toBe(expectedStartOffset + targetQuote.length);
      },
    );
  });

  test("F-P2-31: enforces !important host isolation styles against aggressive host CSS", () => {
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*all:\s*initial\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*position:\s*fixed\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*inset:\s*0\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*width:\s*0\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*height:\s*0\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*pointer-events:\s*none\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*z-index:\s*2147483647\s*!important/);
    expect(PAGE_UI_TOKENS_CSS).toMatch(/:host\s*\{[^}]*font-size:\s*16px\s*!important/);
    withJsdom("<!doctype html><html><body></body></html>", (document) => {
      const host = document.createElement("div");
      const calls: Array<readonly [string, string, string | undefined]> = [];
      const origSetProperty = host.style.setProperty.bind(host.style);
      host.style.setProperty = (prop: string, value: string | null, priority?: string) => {
        calls.push([prop, value ?? "", priority]);
        origSetProperty(prop, value, priority);
      };
      applyClipperHostIsolation(host);
      expect(HOST_ISOLATION_STYLES.length).toBeGreaterThanOrEqual(8);
      // Assert every property (including `all`, which jsdom's cssstyle drops) is applied with !important.
      expect(calls).toEqual(HOST_ISOLATION_STYLES.map(([prop, value]) => [prop, value, "important"]));
      expect(host.style.getPropertyValue("position")).toBe("fixed");
      expect(host.style.getPropertyPriority("position")).toBe("important");
      expect(host.style.getPropertyValue("width")).toBe("0px");
      expect(host.style.getPropertyPriority("width")).toBe("important");
      expect(host.style.getPropertyValue("height")).toBe("0px");
      expect(host.style.getPropertyPriority("height")).toBe("important");
      expect(host.style.getPropertyValue("pointer-events")).toBe("none");
      expect(host.style.getPropertyPriority("pointer-events")).toBe("important");
      expect(host.style.getPropertyValue("font-size")).toBe("16px");
      expect(host.style.getPropertyPriority("font-size")).toBe("important");
      expect(host.style.getPropertyValue("z-index")).toBe("2147483647");
      expect(host.style.getPropertyPriority("z-index")).toBe("important");
    });
  });
});
