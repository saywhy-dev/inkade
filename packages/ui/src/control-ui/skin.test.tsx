import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import type { ControlUiSkin } from "@ctrl-ui/react/skin";
import { act } from "react";
import type { createRoot as CreateRootFn } from "react-dom/client";
import {
  createInkadeSkin,
  DEFAULT_INKADE_SKIN_ID,
  INKADE_SKIN_ICONS,
  INKADE_SKIN_IDS,
  InkadeSkinBoundary,
  inkadeSkin,
} from "./skin.tsx";

const controlUiDir = resolve(import.meta.dir);
const distUiDir = join(controlUiDir, "../../node_modules/@ctrl-ui/react/dist/ui");

function collectConsumedIconKeys(): string[] {
  const keys = new Set<string>();
  for (const file of readdirSync(distUiDir)) {
    if (!file.endsWith(".js")) continue;
    const source = readFileSync(join(distUiDir, file), "utf8");
    for (const match of source.matchAll(/useSkinIcon\(\s*"([A-Za-z0-9]+)"/g)) {
      keys.add(match[1] as string);
    }
    for (const match of source.matchAll(/icons\?\.\[?\s*"([A-Za-z0-9]+)"/g)) {
      keys.add(match[1] as string);
    }
    for (const match of source.matchAll(/name:\s*"([A-Za-z0-9]+)"\s*,\s*fallback/g)) {
      keys.add(match[1] as string);
    }
  }
  return [...keys].sort();
}

describe("Control UI skin contract", () => {
  it("never sets colorScheme or motion on the Inkade skin", () => {
    const skin = inkadeSkin as ControlUiSkin;
    expect(skin.colorScheme).toBeUndefined();
    expect(skin.motion).toBeUndefined();
    expect(inkadeSkin.id).toBe(DEFAULT_INKADE_SKIN_ID);
    expect(INKADE_SKIN_IDS).toEqual([
      "inkade",
      "refined",
      "modern-apple",
      "linear",
      "sketch",
      "cuicui",
      "mastra",
      "rig",
      "xp",
      "windows-98",
    ]);
  });

  it("supports every InkadeSkinId without colorScheme or motion", () => {
    for (const id of INKADE_SKIN_IDS) {
      const skin = createInkadeSkin({ id }) as ControlUiSkin;
      expect(skin.id).toBe(id);
      expect(skin.colorScheme).toBeUndefined();
      expect(skin.motion).toBeUndefined();
    }
  });

  it("maps every icon Control UI reads from dist/ui", () => {
    const consumed = collectConsumedIconKeys();
    expect(consumed.length).toBeGreaterThan(30);
    for (const key of consumed) {
      const icon = INKADE_SKIN_ICONS[key as keyof typeof INKADE_SKIN_ICONS];
      expect(icon).toBeDefined();
      expect(["function", "object"]).toContain(typeof icon);
    }
  });
});

function readResolvedStylesheet(file: string): string {
  const css = readFileSync(join(controlUiDir, file), "utf8");
  return css.replace(/@import\s+["'](\.\/[^"']+)["']\s*;/g, (_, rel: string) =>
    readFileSync(join(controlUiDir, rel), "utf8"),
  );
}

describe("Control UI closed stylesheets", () => {
  for (const file of ["control-ui.css", "control-ui-clipper.css"]) {
    it(`${file} imports no full bundle and carries the Inkade token bridge`, () => {
      const rawCss = readFileSync(join(controlUiDir, file), "utf8");
      const css = readResolvedStylesheet(file);
      // Split so the Wave 1 static gate (which forbids the literal) stays at 0 hits.
      expect(css).not.toContain(["styles", "index.css"].join("/"));
      expect(rawCss).toContain('@import "./control-ui-base.css"');
      expect(rawCss.indexOf('"@ctrl-ui/react/styles/theme.css"')).toBe(
        rawCss.indexOf('"@ctrl-ui/react/styles/'),
      );
      const skinBlock = css.slice(css.indexOf('[data-skin="inkade"] {'));
      expect(skinBlock).toContain("--radius: 3px");
      expect(skinBlock).toContain("--radius-sm: 4px");
      expect(skinBlock).toContain("--radius-md: 6px");
      expect(skinBlock).toContain("--radius-lg: 10px");
      expect(skinBlock).toContain("--radius-xl: 14px");
      expect(skinBlock).toContain("--radius-control: 6px");
      expect(skinBlock).toContain("--radius-popup-item-fit: 4px");
      expect(skinBlock).toContain("--control-h-sm: 1.75rem");
      expect(skinBlock).toContain("--shadow-size: 1");
      expect(skinBlock).toContain("--background: var(--inkade-surface-background)");
      expect(skinBlock).toContain("--muted-foreground: var(--inkade-surface-muted-foreground)");
      expect(skinBlock).toContain("--sidebar: var(--inkade-surface-sidebar)");
      expect(skinBlock).toContain("--border: var(--inkade-surface-border)");
      const zTokens = [
        "--z-raised: 10",
        "--z-sticky: 20",
        "--z-nav: 30",
        "--z-overlay: 70",
        "--z-modal: calc(var(--z-overlay) + 1)",
        "--z-popup: 80",
        "--z-toast: 90",
        "--z-tooltip: 95",
      ];
      if (file === "control-ui-clipper.css") {
        // Clipper intentionally omits tokens.css, so its standalone stylesheet owns its --z-* stack.
        for (const z of zTokens) {
          expect(css).toContain(z);
        }
      } else {
        // Web delegates all L1 --z-* tokens exclusively to theme/tokens.css so control-ui.css never shadows them.
        const tokensCss = readFileSync(join(controlUiDir, "..", "theme", "tokens.css"), "utf8");
        for (const z of [...zTokens, "--z-rail: 25", "--z-float-bar: 35", "--z-graph-legend: 38"]) {
          expect(tokensCss).toContain(z);
        }
        for (const z of zTokens) {
          expect(css).not.toContain(z);
        }
      }
    });
  }

  it("keeps the 6 expressive/retro skins out of control-ui-clipper.css", () => {
    const webCss = readResolvedStylesheet("control-ui.css");
    const clipperCss = readResolvedStylesheet("control-ui-clipper.css");
    for (const skin of ["sketch", "cuicui", "mastra", "rig", "xp", "windows-98"]) {
      expect(webCss).toContain(`../vendor/skins/${skin}/theme.css`);
      expect(clipperCss).not.toContain(`vendor/skins/${skin}`);
    }
    for (const css of [webCss, clipperCss]) {
      expect(css).toContain('pointer-events: none');
      expect(css).toContain('[data-ending-style]');
    }
    expect(webCss).toContain('[data-skin="cuicui"][data-skin]');
    expect(webCss).toContain('[data-skin="modern-apple"][data-skin]');
    expect(clipperCss).not.toContain('[data-skin="cuicui"][data-skin]');
  });
});

describe("InkadeSkinBoundary DOM scope", () => {
  let dom: JSDOM;
  let createRoot: typeof CreateRootFn;
  const previousGlobals: Record<string, unknown> = {};

  beforeAll(() => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      MutationObserver: dom.window.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = value;
    }
    const req = createRequire(import.meta.url);
    createRoot = (req("react-dom/client") as { readonly createRoot: typeof CreateRootFn }).createRoot;
  });

  afterAll(() => {
    dom.window.close();
    for (const [key, value] of Object.entries(previousGlobals)) {
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  it("scopes data-skin to the content subtree, never <html>", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root = createRoot(container);
    act(() => {
      root.render(
        <InkadeSkinBoundary>
          <span data-testid="child">content</span>
        </InkadeSkinBoundary>,
      );
    });

    expect(dom.window.document.documentElement.hasAttribute("data-skin")).toBe(false);
    const scoped = container.querySelector("[data-skin]");
    expect(scoped?.getAttribute("data-skin")).toBe(inkadeSkin.id);
    expect(container.querySelector('[data-testid="child"]')?.textContent).toBe("content");

    act(() => {
      root.unmount();
    });
  });

  it("renders expressive sketch skin cleanly in jsdom without leaking onto <html>", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root = createRoot(container);
    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "sketch" })}>
          <span data-testid="sketch-child">sketch-ready</span>
        </InkadeSkinBoundary>,
      );
    });

    expect(dom.window.document.documentElement.hasAttribute("data-skin")).toBe(false);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("sketch");
    expect(container.querySelector('[data-testid="sketch-child"]')?.textContent).toBe("sketch-ready");

    act(() => {
      root.unmount();
    });
  });
});
