import { describe, expect, test } from "bun:test";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";
import { sanitizeMermaidChart } from "./html-sanitize.ts";
import {
  buildMermaidCacheKey,
  fitMountedMermaidSvgViewBox,
  getCachedMermaidSvg,
  getMermaidThemeConfig,
  resolveMermaidExportBackground,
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

  test("sanitizes untrusted Mermaid chart DSL before invoking mermaid.render (F-P2-04)", () => {
    const dirtyChart =
      'flowchart LR\n  X["<img src=x onerror=window.__xss=8>"] --> Y\n  click X "javascript:alert(1)"\n  Z["<b>Safe</b><br/>Line 2"]';
    const cleaned = sanitizeMermaidChart(dirtyChart);
    expect(cleaned).not.toContain("onerror");
    expect(cleaned).not.toContain("javascript:");
    expect(cleaned).not.toContain("<img");
    expect(cleaned).toContain("<b>Safe</b><br />Line 2");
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

  test("keys by theme, surface, paper, and chart and uses semantic CSS variables without !important", () => {
    const env = installEditorDomEnv();
    try {
      const kLight = buildMermaidCacheKey("graph TD\nA-->B", "light");
      const kDark = buildMermaidCacheKey("graph TD\nA-->B", "dark");
      const kLightDimmed = buildMermaidCacheKey("graph TD\nA-->B", "light", {
        surface: "light-dimmed",
        paper: "default",
      });
      const kDarkDimmed = buildMermaidCacheKey("graph TD\nA-->B", "dark", {
        surface: "dark-dimmed",
        paper: "default",
      });
      const kSepia = buildMermaidCacheKey("graph TD\nA-->B", "light", {
        surface: "light",
        paper: "sepia",
      });
      expect(new Set([kLight, kDark, kLightDimmed, kDarkDimmed, kSepia]).size).toBe(5);

      env.document.documentElement.dataset.surface = "dark-dimmed";
      env.document.documentElement.dataset.paper = "sepia";
      const kFromDom = buildMermaidCacheKey("graph TD\nA-->B", "dark");
      expect(kFromDom).not.toBe(kDark);
      expect(kFromDom).toContain("dark-dimmed:sepia");

      // Fallback palettes differentiate surface & paper modes
      const lightCfg = getMermaidThemeConfig("light", { surface: "light", paper: "default" });
      const sepiaCfg = getMermaidThemeConfig("light", { surface: "light", paper: "sepia" });
      const darkDimCfg = getMermaidThemeConfig("dark", { surface: "dark-dimmed", paper: "default" });
      const sepiaVars = sepiaCfg.themeVariables as Record<string, unknown>;
      const lightVars = lightCfg.themeVariables as Record<string, unknown>;
      const darkDimVars = darkDimCfg.themeVariables as Record<string, unknown>;
      expect(sepiaVars.edgeLabelBackground).toBe("#fbf8f1");
      expect(sepiaVars.edgeLabelBackground).not.toBe(lightVars.edgeLabelBackground);
      expect(darkDimVars.edgeLabelBackground).toBe("#191b1f");
      expect(darkDimCfg.themeCSS).not.toContain("!important");
      expect(darkDimCfg.themeCSS).not.toContain("#ffffff");
      expect(darkDimCfg.themeCSS).toContain("var(--foreground,");
      expect(darkDimCfg.themeCSS).toContain("var(--background,");
      expect(darkDimCfg.themeCSS).toContain("var(--muted-foreground,");
      expect(darkDimCfg.themeCSS).toContain("var(--border,");

      // Reads live host computed CSS variables
      const probe = env.document.createElement("div");
      probe.style.setProperty("--background", "#f2ece1");
      probe.style.setProperty("--card", "#ede5d6");
      probe.style.setProperty("--muted", "#e5dbc7");
      probe.style.setProperty("--foreground", "#2c241b");
      probe.style.setProperty("--muted-foreground", "#6c5f4e");
      probe.style.setProperty("--border", "#cbbca4");
      probe.style.setProperty("--primary", "#8b5e34");
      env.document.body.appendChild(probe);

      const hostCfg = getMermaidThemeConfig("light", { probe, surface: "light", paper: "sepia" });
      const hostVars = hostCfg.themeVariables as Record<string, unknown>;
      expect(hostVars.edgeLabelBackground).toBe("#f2ece1");
      expect(hostVars.clusterBkg).toBe("#ede5d6");
      expect(hostVars.nodeBkg).toBe("#e5dbc7");
      expect(hostVars.textColor).toBe("#2c241b");
      expect(resolveMermaidExportBackground("light", probe)).toBe("#f2ece1");

      // Subtree [data-skin] and [data-accent] override root tokens and produce distinct cache keys.
      const skinHost = env.document.createElement("div");
      skinHost.setAttribute("data-inkade-skin-boundary", "true");
      skinHost.setAttribute("data-skin", "linear");
      skinHost.setAttribute("data-accent", "indigo");
      skinHost.style.setProperty("--card", "#eceef2");
      skinHost.style.setProperty("--primary", "#4f46e5");
      const childProbe = env.document.createElement("div");
      skinHost.appendChild(childProbe);
      env.document.body.appendChild(skinHost);

      const linearKey = buildMermaidCacheKey("graph TD\nSKIN_CACHE-->B", "light", {
        probe: childProbe,
        surface: "light",
        paper: "default",
      });
      expect(linearKey).toContain(":linear@indigo");
      expect(linearKey).toContain("##4f46e5");

      skinHost.setAttribute("data-skin", "minimal");
      skinHost.setAttribute("data-accent", "amber");
      skinHost.style.setProperty("--primary", "#d97706");
      const minimalKey = buildMermaidCacheKey("graph TD\nSKIN_CACHE-->B", "light", {
        probe: childProbe,
        surface: "light",
        paper: "default",
      });
      expect(minimalKey).toContain(":minimal@amber");
      expect(minimalKey).not.toBe(linearKey);

      // Even without explicit probe, skin boundary subtree is discovered automatically.
      const autoBoundaryCfg = getMermaidThemeConfig("light", {
        surface: "light",
        paper: "default",
      });
      const autoVars = autoBoundaryCfg.themeVariables as Record<string, unknown>;
      expect(autoVars.clusterBkg).toBe("#eceef2");
    } finally {
      env.cleanup();
    }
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
