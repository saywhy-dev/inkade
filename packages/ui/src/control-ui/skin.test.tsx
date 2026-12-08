import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
import {
  isControlUiSkinLoaded,
  loadControlUiSkinCss,
  preloadControlUiSkinCss,
} from "./skin-loader.ts";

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
      "minimal",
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

describe("Control UI closed stylesheet", () => {
  it("control-ui.css imports only core recipes + default inkade skin while all-skins.css aggregates the 9 lazy skins", () => {
    const rawCss = readFileSync(join(controlUiDir, "control-ui.css"), "utf8");
    const allSkinsCss = readFileSync(join(controlUiDir, "all-skins.css"), "utf8");
    const css = readResolvedStylesheet("control-ui.css");
    // Split so the Wave 1 static gate (which forbids the literal) stays at 0 hits.
    expect(css).not.toContain(["styles", "index.css"].join("/"));
    expect(rawCss).toContain('@import "./inkade-skin.css"');
    expect(rawCss).toContain('@import "./control-ui-base.css"');
    expect(rawCss).not.toMatch(/@import\s+["']\.\.\/vendor\/skins\//);
    expect(rawCss.indexOf('"@ctrl-ui/react/styles/theme.css"')).toBe(
      rawCss.indexOf('"@ctrl-ui/react/styles/'),
    );
    const skinBlock = css.slice(css.indexOf('[data-skin="inkade"][data-skin] {'));
    expect(skinBlock).toContain("--radius: 0.625rem");
    expect(skinBlock).toContain("--radius-control: var(--radius)");
    expect(skinBlock).toContain("--primary: var(--inkade-accent-primary)");
    expect(skinBlock).toContain("--control-rim-width: 0.5px");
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
    // All L1 --z-* tokens belong exclusively to theme/tokens.css so control-ui.css never shadows them.
    const tokensCss = readFileSync(join(controlUiDir, "..", "theme", "tokens.css"), "utf8");
    for (const z of [...zTokens, "--z-rail: 25", "--z-float-bar: 35", "--z-graph-legend: 38"]) {
      expect(tokensCss).toContain(z);
    }
    for (const z of zTokens) {
      expect(css).not.toContain(z);
    }

    const lazySkins = INKADE_SKIN_IDS.filter((id) => id !== DEFAULT_INKADE_SKIN_ID);
    for (const skin of lazySkins) {
      expect(allSkinsCss).toContain(`@import "../vendor/skins/${skin}/skin.css";`);
      const skinCssPath = join(controlUiDir, "..", "vendor", "skins", skin, "skin.css");
      const themeCssPath = join(controlUiDir, "..", "vendor", "skins", skin, "theme.css");
      expect(existsSync(skinCssPath)).toBe(true);
      expect(existsSync(themeCssPath)).toBe(true);
      const skinEntryCss = readFileSync(skinCssPath, "utf8");
      expect(skinEntryCss).toContain('@import "./theme.css";');
      expect(skinEntryCss).not.toContain("@apply");
    }
    expect(css).toContain("pointer-events: none");
    expect(css).toContain("[data-ending-style]");
    expect(css).toContain('[data-skin="cuicui"][data-skin]');
    expect(css).toContain('[data-skin="modern-apple"][data-skin]');
    expect(skinBlock).toContain("--cui-field-shadow: none;");
    expect(skinBlock).not.toContain("--cui-field-shadow: 0 0 0 1px");
    expect(skinBlock).toContain('[data-inkade-field="surface"]');
    expect(skinBlock).toContain("--_field-ring: 0 0 transparent;");
    expect(skinBlock).toContain('[data-field-kind="select"]');
    expect(skinBlock).toContain("outline-style: none;");
  });
});

describe("Control UI lazy skin loader", () => {
  it("treats the default inkade skin as synchronously loaded with zero async import", async () => {
    expect(isControlUiSkinLoaded(DEFAULT_INKADE_SKIN_ID)).toBe(true);
    const result = await loadControlUiSkinCss(DEFAULT_INKADE_SKIN_ID);
    expect(result).toBeUndefined();
    expect(isControlUiSkinLoaded(DEFAULT_INKADE_SKIN_ID)).toBe(true);
  });

  it("deduplicates concurrent loads and caches resolved non-default skins", async () => {
    expect(isControlUiSkinLoaded("linear")).toBe(false);
    const p1 = loadControlUiSkinCss("linear");
    const p2 = loadControlUiSkinCss("linear");
    expect(p1).toBe(p2);
    await p1;
    expect(isControlUiSkinLoaded("linear")).toBe(true);
    const cachedResult = await loadControlUiSkinCss("linear");
    expect(cachedResult).toBeUndefined();
  });

  it("preloads skins on demand without throwing and loads every registered skin cleanly", async () => {
    preloadControlUiSkinCss("cuicui");
    await loadControlUiSkinCss("cuicui");
    expect(isControlUiSkinLoaded("cuicui")).toBe(true);

    for (const skinId of ["minimal", "modern-apple", "xp", "windows-98"] as const) {
      await loadControlUiSkinCss(skinId);
      expect(isControlUiSkinLoaded(skinId)).toBe(true);
    }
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

  it("renders expressive sketch skin cleanly in jsdom and auto-loads non-default skins on mount and switch", async () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root = createRoot(container);
    expect(isControlUiSkinLoaded("mastra")).toBe(false);
    expect(isControlUiSkinLoaded("rig")).toBe(false);
    expect(isControlUiSkinLoaded("sketch")).toBe(false);

    const flushSkinLoad = async (skinId: "mastra" | "rig" | "sketch"): Promise<void> => {
      for (let i = 0; i < 20 && !isControlUiSkinLoaded(skinId); i += 1) {
        await new Promise((resolveTick) => setTimeout(resolveTick, 5));
      }
    };

    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "mastra" })}>
          <span data-testid="mastra-child">mastra-ready</span>
        </InkadeSkinBoundary>,
      );
    });
    await flushSkinLoad("mastra");
    expect(isControlUiSkinLoaded("mastra")).toBe(true);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("mastra");

    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "rig" })}>
          <span data-testid="rig-child">rig-ready</span>
        </InkadeSkinBoundary>,
      );
    });
    await flushSkinLoad("rig");
    expect(isControlUiSkinLoaded("rig")).toBe(true);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("rig");

    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "sketch" })}>
          <span data-testid="sketch-child">sketch-ready</span>
        </InkadeSkinBoundary>,
      );
    });
    await flushSkinLoad("sketch");

    expect(isControlUiSkinLoaded("sketch")).toBe(true);
    expect(dom.window.document.documentElement.hasAttribute("data-skin")).toBe(false);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("sketch");
    expect(container.querySelector('[data-testid="sketch-child"]')?.textContent).toBe("sketch-ready");

    act(() => {
      root.unmount();
    });
  });
});
