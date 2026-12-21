import { describe, expect, test } from "bun:test";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";
import {
  buildMermaidCacheKey,
  fitMountedMermaidSvgViewBox,
  getCachedMermaidSvg,
  getMermaidThemeConfig,
  sanitizeMermaidSvg,
  setCachedMermaidSvg,
} from "./mermaid-theme.ts";

describe("sanitizeMermaidSvg", () => {
  test("preserves Mermaid SVG geometry and foreignObject labels while stripping XSS payloads", () => {
    const env = installEditorDomEnv();
    const dirtySvg = `
      <svg id="inkade-m1" viewBox="0 0 200 100" onload="alert(0)" xmlns="http://www.w3.org/2000/svg">
        <style>.edgeLabel span { color: #18181b; }</style>
        <g>
          <foreignObject width="120" height="40">
            <div xmlns="http://www.w3.org/1999/xhtml">
              <span class="nodeLabel"><p>Architecture Flow</p></span>
              <img src="x" onerror="alert(1)" />
              <iframe src="https://evil.example.com"></iframe>
            </div>
          </foreignObject>
          <script>window.pwned = true;</script>
          <rect width="40" height="20" onclick="alert(2)" />
          <a xlink:href="javascript:alert(3)" href="javascript:alert(4)">
            <text>Click</text>
          </a>
          <animate attributeName="onbegin" to="alert(5)" />
        </g>
      </svg>
    `;

    let clean = "";
    try {
      clean = sanitizeMermaidSvg(dirtySvg, env.window);
    } finally {
      env.cleanup();
    }

    expect(clean).toContain("<svg");
    expect(clean).toContain("<foreignObject");
    expect(clean).toContain("Architecture Flow");
    expect(clean).toContain(".edgeLabel span");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("<animate");

    // Fails closed when no DOM window is present
    expect(sanitizeMermaidSvg(dirtySvg)).toBe("");
  });
});

describe("mermaid SVG LRU cache", () => {
  test("keys by theme + chart, sanitizes on write, and evicts oldest entry when exceeding 200 items", () => {
    const env = installEditorDomEnv();
    try {
      const kLight = buildMermaidCacheKey("graph TD\nA-->B", "light");
      const kDark = buildMermaidCacheKey("graph TD\nA-->B", "dark");
      expect(kLight).not.toBe(kDark);

      const xssKey = buildMermaidCacheKey("graph TD\nXSS_WRITE-->B", "light");
      setCachedMermaidSvg(xssKey, '<svg onload="alert(1)"><script>bad()</script><rect width="10" height="10"/></svg>');
      const storedXss = getCachedMermaidSvg(xssKey);
      expect(storedXss).toBeDefined();
      expect(storedXss).not.toContain("<script");
      expect(storedXss).not.toContain("onload");

      const firstKey = buildMermaidCacheKey("graph TD\nLRU_0-->B", "light");
      setCachedMermaidSvg(firstKey, "<svg>0</svg>");
      expect(getCachedMermaidSvg(firstKey)).toBe("<svg>0</svg>");

      for (let i = 1; i <= 200; i += 1) {
        setCachedMermaidSvg(
          buildMermaidCacheKey(`graph TD\nLRU_${i}-->B`, "light"),
          `<svg>${i}</svg>`,
        );
      }

      expect(getCachedMermaidSvg(firstKey)).toBeUndefined();
      const lastKey = buildMermaidCacheKey("graph TD\nLRU_200-->B", "light");
      expect(getCachedMermaidSvg(lastKey)).toBe("<svg>200</svg>");
    } finally {
      env.cleanup();
    }
  });

  test("evicts oldest entries when total cached SVG characters exceed the byte/char budget", () => {
    const env = installEditorDomEnv();
    try {
      const payload = "A".repeat(450_000);
      const makeSvg = (id: string) => `<svg id="${id}"><desc>${payload}</desc></svg>`;
      const keys = Array.from({ length: 6 }, (_, i) =>
        buildMermaidCacheKey(`graph TD\nBUDGET_${i}-->B`, "light"),
      );

      for (let i = 0; i < keys.length; i += 1) {
        setCachedMermaidSvg(keys[i]!, makeSvg(`b${i}`));
      }

      // 6 * ~450k = ~2.7M chars > 2M budget, so earliest entries must have been evicted even though count is 6 << 200.
      expect(getCachedMermaidSvg(keys[0]!)).toBeUndefined();
      expect(getCachedMermaidSvg(keys[1]!)).toBeUndefined();
      expect(getCachedMermaidSvg(keys[5]!)).toBeDefined();
    } finally {
      env.cleanup();
    }
  });

  test("dark Mermaid theme uses high-contrast #d4d4d8 edges/arrowheads and crisp edge labels", () => {
    const darkConfig = getMermaidThemeConfig("dark");
    const vars = darkConfig.themeVariables as Record<string, unknown> | undefined;
    expect(vars?.lineColor).toBe("#d4d4d8");
    expect(vars?.arrowheadColor).toBe("#d4d4d8");
    expect(vars?.textColor).toBe("#f4f4f5");
    expect(darkConfig.themeCSS).toContain("#d4d4d8");
    expect(darkConfig.themeCSS).toContain("#f4f4f5");
  });
});

describe("fitMountedMermaidSvgViewBox", () => {
  test("recovers shifted/clipped Mermaid viewBox from mounted screen geometry and leaves healthy SVGs untouched", () => {
    const env = installEditorDomEnv();
    const prevDOMPoint = (globalThis as { DOMPoint?: unknown }).DOMPoint;
    class FakeDOMPoint {
      readonly x: number;
      readonly y: number;
      constructor(x = 0, y = 0) {
        this.x = x;
        this.y = y;
      }
      matrixTransform(m: { a: number; d: number; e: number; f: number }): FakeDOMPoint {
        return new FakeDOMPoint(this.x * m.a + m.e, this.y * m.d + m.f);
      }
    }
    (globalThis as { DOMPoint?: unknown }).DOMPoint = FakeDOMPoint;
    try {
      const container = env.document.createElement("div");
      container.innerHTML =
        '<svg viewBox="-83.3 -34 172.375 194" width="173" height="194"><defs><marker><path d="M0 0 L10 5"/></marker></defs><rect width="150" height="52"/><rect width="156" height="52"/></svg>';
      env.document.body.appendChild(container);
      const svg = container.querySelector("svg") as unknown as SVGSVGElement;
      const rects = Array.from(svg.querySelectorAll("rect"));
      svg.getBoundingClientRect = () =>
        ({ left: 100, top: 200, right: 273, bottom: 394, width: 173, height: 194 }) as DOMRect;
      // Screen coordinates correspond to user-space SVG coords shifted by (100 - (-83.3), 200 - (-34))
      svg.getScreenCTM = () =>
        ({
          inverse: () => ({ a: 1, d: 1, e: -183.3, f: -234 }),
        }) as unknown as DOMMatrix;
      rects[0]!.getBoundingClientRect = () =>
        ({ left: 194, top: 242, right: 344, bottom: 294, width: 150, height: 52 }) as DOMRect;
      rects[1]!.getBoundingClientRect = () =>
        ({ left: 191, top: 446, right: 347, bottom: 498, width: 156, height: 52 }) as DOMRect;

      fitMountedMermaidSvgViewBox(container);

      const repairedVb = (svg.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      expect(repairedVb.length).toBe(4);
      expect(repairedVb[0]).toBeCloseTo(-4.3, 1);
      expect(repairedVb[1]).toBeCloseTo(-4, 1);
      expect(repairedVb[2]).toBe(180);
      expect(repairedVb[3]).toBe(280);
      expect(svg.getAttribute("width")).toBe("180");
      expect(svg.getAttribute("height")).toBe("280");

      // Re-running on an already well-fitted SVG should be an exact no-op
      const before = svg.getAttribute("viewBox");
      fitMountedMermaidSvgViewBox(container);
      expect(svg.getAttribute("viewBox")).toBe(before);
    } finally {
      (globalThis as { DOMPoint?: unknown }).DOMPoint = prevDOMPoint;
      env.cleanup();
    }
  });
});
