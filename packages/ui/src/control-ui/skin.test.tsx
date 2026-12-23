import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import type { ControlUiSkin } from "@ctrl-ui/react/skin";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
  resetControlUiSkinLoaderForTests,
} from "./skin-loader.ts";
import { INKADE_FIXED_LIGHT_SKIN_IDS, isFixedLightInkadeSkin } from "./skin-ids.ts";
import { Tabs, TabsList, TabsTab } from "./adapters/inkade-tabs.tsx";
import { CopyButton } from "../primitives/copy-button.tsx";
import { SegmentedControl, SegmentedControlItem } from "../primitives/segmented-control.tsx";
import { SEMANTIC_HUES, SEMANTIC_PALETTE, type SemanticPaletteEntry } from "../theme/semantic-palette.ts";

const controlUiDir = resolve(import.meta.dir);
const distUiDir = join(controlUiDir, "../../node_modules/@ctrl-ui/react/dist/ui");

beforeEach(() => {
  resetControlUiSkinLoaderForTests();
});

afterEach(() => {
  resetControlUiSkinLoaderForTests();
});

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
      "--z-popup: 70",
      "--z-overlay: 75",
      "--z-modal: 80",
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

describe("InkadeSkinBoundary first-paint skin gating", () => {
  let gatingDom: JSDOM;
  let gatingCreateRoot: typeof CreateRootFn;
  const gatingPreviousGlobals = new Map<string, PropertyDescriptor | undefined>();

  function boundaryAttributes(container: HTMLElement): { skin: string | null; fixedLight: string | null } {
    const boundary = container.querySelector("[data-skin]");
    return {
      skin: boundary?.getAttribute("data-skin") ?? null,
      fixedLight: boundary?.getAttribute("data-fixed-light") ?? null,
    };
  }

  beforeAll(() => {
    gatingDom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    const globals: Record<string, unknown> = {
      window: gatingDom.window,
      document: gatingDom.window.document,
      navigator: gatingDom.window.navigator,
      Node: gatingDom.window.Node,
      Element: gatingDom.window.Element,
      HTMLElement: gatingDom.window.HTMLElement,
      MutationObserver: gatingDom.window.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      gatingPreviousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const req = createRequire(import.meta.url);
    gatingCreateRoot = (req("react-dom/client") as { readonly createRoot: typeof CreateRootFn }).createRoot;
  });

  afterAll(() => {
    gatingDom.window.close();
    for (const [key, descriptor] of gatingPreviousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });

  it("keeps the bundled skin until the lazy stylesheet lands, then applies the target skin and its fixed-light marker", async () => {
    const container = gatingDom.window.document.getElementById("root") as HTMLElement;
    const root = gatingCreateRoot(container);
    expect(isControlUiSkinLoaded("windows-98")).toBe(false);

    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "windows-98" })}>
          <span data-testid="child">content</span>
        </InkadeSkinBoundary>,
      );
    });

    // `data-skin` is only applied once the target stylesheet exists: applying it on the first render
    // painted the unbranded @ctrl-ui palette and then visibly flipped to the skin (cold-load FOUC).
    expect(boundaryAttributes(container)).toEqual({ skin: "inkade", fixedLight: null });
    expect(gatingDom.window.document.documentElement.hasAttribute("data-skin")).toBe(false);

    await act(async () => {
      await loadControlUiSkinCss("windows-98");
    });

    expect(isControlUiSkinLoaded("windows-98")).toBe(true);
    expect(boundaryAttributes(container)).toEqual({ skin: "windows-98", fixedLight: "true" });

    // Switching to another unloaded, non-fixed-light skin keeps the previous skin active…
    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "minimal" })}>
          <span data-testid="child">content</span>
        </InkadeSkinBoundary>,
      );
    });
    expect(boundaryAttributes(container)).toEqual({ skin: "windows-98", fixedLight: "true" });

    await act(async () => {
      await loadControlUiSkinCss("minimal");
    });
    expect(boundaryAttributes(container)).toEqual({ skin: "minimal", fixedLight: null });
    expect(container.querySelector('[data-testid="child"]')?.textContent).toBe("content");

    act(() => {
      root.unmount();
    });
  });

  it("applies the bundled default skin synchronously without any fixed-light marker", () => {
    const container = gatingDom.window.document.getElementById("root") as HTMLElement;
    const root = gatingCreateRoot(container);
    act(() => {
      root.render(
        <InkadeSkinBoundary>
          <span data-testid="child">content</span>
        </InkadeSkinBoundary>,
      );
    });
    expect(boundaryAttributes(container)).toEqual({ skin: "inkade", fixedLight: null });
    act(() => {
      root.unmount();
    });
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
    await act(async () => {
      await flushSkinLoad("mastra");
    });
    expect(isControlUiSkinLoaded("mastra")).toBe(true);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("mastra");

    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "rig" })}>
          <span data-testid="rig-child">rig-ready</span>
        </InkadeSkinBoundary>,
      );
    });
    await act(async () => {
      await flushSkinLoad("rig");
    });
    expect(isControlUiSkinLoaded("rig")).toBe(true);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("rig");

    act(() => {
      root.render(
        <InkadeSkinBoundary skin={createInkadeSkin({ id: "sketch" })}>
          <span data-testid="sketch-child">sketch-ready</span>
        </InkadeSkinBoundary>,
      );
    });
    await act(async () => {
      await flushSkinLoad("sketch");
    });

    expect(isControlUiSkinLoaded("sketch")).toBe(true);
    expect(dom.window.document.documentElement.hasAttribute("data-skin")).toBe(false);
    expect(container.querySelector("[data-skin]")?.getAttribute("data-skin")).toBe("sketch");
    expect(container.querySelector('[data-testid="sketch-child"]')?.textContent).toBe("sketch-ready");

    act(() => {
      root.unmount();
    });
  });
});


/* -------------------------------------------------------------------------------------------------
 * Control UI touch targets
 *
 * The 44px `::after` overlay used to be applied to every Control UI control, so the later sibling in
 * a `gap-1` row won every overlapping hit test (outline gutter: grip -> collapse, chevron -> zoom-in,
 * bullet -> zoom-in plus 16px into the line's text).
 * ---------------------------------------------------------------------------------------------- */
function readTouchDensityBlock(): string {
  const css = readFileSync(join(controlUiDir, "control-ui.css"), "utf8");
  const start = css.indexOf("@media (max-width: 767px), (pointer: coarse) {");
  expect(start).toBeGreaterThan(-1);
  // Drop comments so selector assertions only see real rules.
  return css.slice(start).replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("Control UI touch targets", () => {
  it("never blanket-expands generic buttons, tabs, segmented items, or the outline drag handle", () => {
    const block = readTouchDensityBlock();
    for (const forbiddenSelector of [
      "[data-outline-handle]",
      "button[data-control-family]",
      "button[data-slot]",
      '[data-slot="segmented-control-item"]',
      '[role="tab"]',
    ]) {
      expect({ forbiddenSelector, present: block.includes(forbiddenSelector) }).toEqual({
        forbiddenSelector,
        present: false,
      });
    }
    expect(block).toContain("[data-touch-expand] {");
    expect(block).toContain("[data-touch-expand]::after {");
  });

  it("caps the opt-in hit box to the control's own slot so adjacent targets can only touch", () => {
    const block = readTouchDensityBlock();
    // A fixed `inline-size: 44px` is what made neighbours overlap: the box must stay inside
    // `100%` of the control plus whatever pad its container declares (default 0px).
    expect(block).toContain(
      "inline-size: min(44px, calc(100% + 2 * var(--inkade-touch-expand-inline-pad, 0px)));",
    );
    expect(block).toContain(
      "block-size: min(44px, calc(100% + 2 * var(--inkade-touch-expand-block-pad, 0px)));",
    );
    expect(block).not.toMatch(/(?<!min-)inline-size:\s*44px;/);
    expect(block).not.toMatch(/(?<!min-)block-size:\s*44px;/);
    expect(block).toContain("pointer-events: auto;");
  });

  it("lets the outline gutter declare gap-bounded pads instead of stealing neighbour taps", () => {
    const outlineCss = readFileSync(
      join(repoRoot, "packages/editor/src/outline/outline-editor/outline-editor.css"),
      "utf8",
    );
    const start = outlineCss.indexOf('[data-outline-gutter="true"] {');
    expect(start).toBeGreaterThan(-1);
    const gutterBlock = outlineCss.slice(start, start + 220);
    // Gutter controls are 16px wide with a 2px gap, so each may only grow by 1px horizontally.
    expect(gutterBlock).toContain("--inkade-touch-expand-inline-pad: 1px;");
    expect(gutterBlock).toContain("--inkade-touch-expand-block-pad: 4px;");
  });

  it("expands isolated popup corner close buttons without overriding absolute positioning", () => {
    const block = readTouchDensityBlock();
    expect(block).toContain(
      '[data-skin] [data-control-family="popup"] > [data-popup-part="close"]::after',
    );
    expect(block).toContain("inline-size: min(44px, calc(100% + 20px));");
    expect(block).toContain("block-size: min(44px, calc(100% + 20px));");
    expect(block).not.toMatch(/\[data-popup-part="close"\]\s*\{[^}]*position:\s*relative/);
  });

  it("wires gap-bounded opt-in touch expansion on SegmentedControl, Tabs and CopyButton", () => {
    const segHtml = renderToStaticMarkup(
      <SegmentedControl>
        <SegmentedControlItem pressed>One</SegmentedControlItem>
        <SegmentedControlItem>Two</SegmentedControlItem>
      </SegmentedControl>,
    );
    expect(segHtml).toContain("[--inkade-touch-expand-inline-pad:1px]");
    expect(segHtml).toContain("[--inkade-touch-expand-block-pad:8px]");
    expect(segHtml).toContain('data-touch-expand="true"');

    const tabsHtml = renderToStaticMarkup(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTab value="a">Tab A</TabsTab>
        </TabsList>
      </Tabs>,
    );
    expect(tabsHtml).toContain("[--inkade-touch-expand-inline-pad:0px]");
    expect(tabsHtml).toContain("[--inkade-touch-expand-block-pad:6px]");
    expect(tabsHtml).toContain('data-touch-expand="true"');

    const copyHtml = renderToStaticMarkup(<CopyButton value="hello" />);
    expect(copyHtml).toContain('data-touch-expand="true"');
  });
});

/* -------------------------------------------------------------------------------------------------
 * Fixed-light skin palette contrast
 *
 * `windows-98` always paints a classic light window on a #c0c0c0 face. `dark:text-*-300` variants
 * used to still apply under `html.dark` (1.00-1.26:1), and the light `text-*-700/800` shades measured
 * 2.8-4.3:1 on the tinted face.
 * ---------------------------------------------------------------------------------------------- */
const repoRoot = resolve(controlUiDir, "../../../..");
const windows98ThemeCss = readFileSync(
  join(repoRoot, "packages/ui/src/vendor/skins/windows-98/theme.css"),
  "utf8",
);
const tokensCss = readFileSync(join(repoRoot, "packages/ui/src/theme/tokens.css"), "utf8");
const WINDOWS_98_FACE = "#c0c0c0";
const tailwindThemeCss = readFileSync(
  createRequire(import.meta.url).resolve("tailwindcss/theme.css", {
    paths: [join(repoRoot, "apps/web/package.json")],
  }),
  "utf8",
);

function resolveTailwindColor(name: string): string {
  const match = new RegExp(`--color-${name}: ([^;]+);`).exec(tailwindThemeCss);
  if (!match?.[1]) throw new Error(`Unknown Tailwind colour "${name}"`);
  return match[1];
}

interface LinearRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function oklchToLinearRgb(value: string): LinearRgb {
  const match = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(value);
  if (!match) throw new Error(`Unsupported colour syntax: ${value}`);
  const rawLightness = Number(match[1]);
  const l = match[2] === "%" ? rawLightness / 100 : rawLightness;
  const c = Number(match[3]);
  const radians = (Number(match[4]) * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);
  const lPrime = l + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = l - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = l - 0.0894841775 * a - 1.291485548 * b;
  const lms = [lPrime ** 3, mPrime ** 3, sPrime ** 3] as const;
  const clamp = (channel: number): number => Math.min(1, Math.max(0, channel));
  return {
    r: clamp(4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2]),
    g: clamp(-1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2]),
    b: clamp(-0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2]),
  };
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function hexToLinearRgb(hex: string): LinearRgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return {
    r: srgbToLinear(((value >> 16) & 0xff) / 255),
    g: srgbToLinear(((value >> 8) & 0xff) / 255),
    b: srgbToLinear((value & 0xff) / 255),
  };
}

function relativeLuminance({ r, g, b }: LinearRgb): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function tintOnFace(over: LinearRgb, alpha: number): LinearRgb {
  const base = hexToLinearRgb(WINDOWS_98_FACE);
  return {
    r: base.r * (1 - alpha) + over.r * alpha,
    g: base.g * (1 - alpha) + over.g * alpha,
    b: base.b * (1 - alpha) + over.b * alpha,
  };
}

function contrastRatio(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function readWindows98ShadeOverrides(): ReadonlyMap<string, string> {
  const overrides = new Map<string, string>();
  const pattern = /--color-([a-z]+)-(\d{3}):\s*var\(--color-\1-(\d{3})\);/g;
  for (const match of windows98ThemeCss.matchAll(pattern)) {
    overrides.set(`${match[1]}-${match[2]}`, `${match[1]}-${match[3]}`);
  }
  return overrides;
}

interface PaletteTextShade {
  readonly field: keyof SemanticPaletteEntry;
  readonly hue: string;
  readonly shade: string;
}

const PALETTE_TEXT_FIELDS = [
  "chipText",
  "optionBadgeClass",
  "hostBadgeClass",
  "hostPillClass",
] as const satisfies readonly (keyof SemanticPaletteEntry)[];

function readPaletteTextShades(dark: boolean): PaletteTextShade[] {
  const shades: PaletteTextShade[] = [];
  for (const hue of SEMANTIC_HUES) {
    for (const field of PALETTE_TEXT_FIELDS) {
      const classString = SEMANTIC_PALETTE[hue][field];
      const pattern = dark
        ? /dark:text-([a-z]+)-(\d{3})/g
        : /(?<!dark:)text-([a-z]+)-(\d{3})/g;
      for (const match of classString.matchAll(pattern)) {
        const [, hue, shade] = match;
        if (hue && shade) shades.push({ field, hue, shade });
      }
    }
  }
  return shades;
}

describe("fixed-light skin palette contrast", () => {
  it("keeps every semantic badge/pill text shade at WCAG AA on the Win98 silver face", () => {
    const overrides = readWindows98ShadeOverrides();
    const shades = readPaletteTextShades(false);
    expect(shades.length).toBeGreaterThanOrEqual(SEMANTIC_HUES.length);

    for (const { field, hue, shade } of shades) {
      const effective = overrides.get(`${hue}-${shade}`) ?? `${hue}-${shade}`;
      const [effectiveHue, effectiveShade] = effective.split("-");
      const foreground = relativeLuminance(
        oklchToLinearRgb(resolveTailwindColor(`${effectiveHue}-${effectiveShade}`)),
      );
      // Worst case: the pill's own hue tint (hostPillClass uses 12%) darkens the face behind dark text.
      const tintedFace = tintOnFace(
        oklchToLinearRgb(resolveTailwindColor(`${effectiveHue}-500`)),
        0.12,
      );
      const ratio = contrastRatio(foreground, relativeLuminance(tintedFace));
      expect({ hue, field, effective, pass: ratio >= 4.5 }).toEqual({
        hue,
        field,
        effective,
        pass: true,
      });
    }
  });

  it("documents the dark-only shades that must stay excluded from fixed-light subtrees", () => {
    const darkShades = readPaletteTextShades(true);
    expect(darkShades.length).toBeGreaterThan(0);
    const ratioByKey = new Map<string, number>();
    for (const { hue, shade } of darkShades) {
      const foreground = relativeLuminance(oklchToLinearRgb(resolveTailwindColor(`${hue}-${shade}`)));
      ratioByKey.set(`${hue}-${shade}`, contrastRatio(foreground, relativeLuminance(hexToLinearRgb(WINDOWS_98_FACE))));
    }
    // These dark-surface text shades measure 1.00-1.26:1 on the silver face (the reported P2).
    for (const [key, ratio] of ratioByKey) {
      expect({ key, belowAaFloor: ratio < 3 }).toEqual({ key, belowAaFloor: true });
    }
    expect(Number(ratioByKey.get("indigo-300")?.toFixed(2))).toBeCloseTo(1.1, 1);
  });

  it("gates the `dark` utility variant on the fixed-light marker and marks those skins", () => {
    // Without this guard in BOTH tokens.css and control-ui.css (after @ctrl-ui/react/styles/theme.css),
    // `html.dark` activates `dark:text-*-200` inside the fixed-light windows-98 skin (1.11:1 on light tints).
    const darkVariantGuard =
      "@custom-variant dark (&:is(.dark *):not([data-fixed-light], [data-fixed-light] *, [data-skin=\"windows-98\"], [data-skin=\"windows-98\"] *));";
    const controlUiCss = readFileSync(
      join(repoRoot, "packages/ui/src/control-ui/control-ui.css"),
      "utf8",
    );
    expect(tokensCss).toContain(darkVariantGuard);
    expect(controlUiCss).toContain(darkVariantGuard);
    expect(controlUiCss.indexOf(darkVariantGuard)).toBeGreaterThan(
      controlUiCss.indexOf('@import "@ctrl-ui/react/styles/theme.css";'),
    );
    expect([...INKADE_FIXED_LIGHT_SKIN_IDS]).toEqual(["windows-98"]);
    expect(isFixedLightInkadeSkin("windows-98")).toBe(true);
    expect(isFixedLightInkadeSkin("xp")).toBe(false);
    expect(isFixedLightInkadeSkin("inkade")).toBe(false);
    expect(windows98ThemeCss).toContain("color-scheme: light;");
    // Every palette hue must be re-pointed, otherwise one hue keeps its 2.8-4.3:1 shade.
    for (const hue of SEMANTIC_HUES) {
      expect(windows98ThemeCss).toContain(`--color-${hue}-700: var(--color-${hue}-900);`);
      expect(windows98ThemeCss).toContain(`--color-${hue}-800: var(--color-${hue}-900);`);
    }
  });
});

function replaceOklchLightness(oklchValue: string, nextLightness: number): string {
  const match = /oklch\(\s*[\d.]+%?\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(oklchValue);
  if (!match) throw new Error(`Expected oklch(L C H) colour, got "${oklchValue}"`);
  return `oklch(${nextLightness} ${match[1]} ${match[2]})`;
}

describe("Wave 0.1 skin, contrast, and motion token contracts", () => {
  const readUiFile = (relPath: string): string =>
    readFileSync(join(repoRoot, "packages/ui/src", relPath), "utf8");

  it("enforces non-zero card borders across all repaired skins and inkade dark depth ladder", () => {
    const inkadeSkinCss = readUiFile("control-ui/inkade-skin.css");
    const cardSkinFiles = [
      "control-ui/inkade-skin.css",
      "vendor/skins/linear/linear-surfaces.css",
      "vendor/skins/mastra/skin.css",
      "vendor/skins/sketch/skin.css",
      "vendor/skins/modern-apple/modern-apple-surfaces.css",
    ];
    for (const file of cardSkinFiles) {
      const css = readUiFile(file);
      expect(css).not.toMatch(/--cui-card-border-width\s*:\s*0(?:px|rem|em)?\s*;/i);
    }
    // Zero Double-Rim Invariant: Inkade default cards render a crisp single 1px border (flat = no shadow;
    // raised = pure diffusion elevation shadow without stacking --skin-edge on top of a solid CSS border).
    expect(inkadeSkinCss).toContain("--cui-card-border-width: 1px;");
    expect(inkadeSkinCss).toContain("--cui-card-shadow: none;");
    expect(inkadeSkinCss).toContain('[data-control-family="card"][data-slot="root"][data-elevation="raised"]');
    expect(inkadeSkinCss).toContain("--cui-card-shadow: var(--skin-elevation-shadow);");
    expect(inkadeSkinCss).not.toMatch(/\[data-control-family="card"\]\[data-slot="root"\]\s*\{[^}]*--skin-surface-shadow/);
    for (const file of cardSkinFiles.slice(1, 4)) {
      expect(readUiFile(file)).toMatch(/--cui-card-border-width\s*:\s*var\(--control-rim-width/);
    }

    const darkBlockMatch = /\.dark\[data-skin="inkade"\][^{]*\{([\s\S]*?)\n\}/.exec(inkadeSkinCss);
    expect(darkBlockMatch?.[1]).toBeTruthy();
    const darkBlock = darkBlockMatch?.[1] ?? "";
    expect(darkBlock).toContain("--muted: oklch(0.225 0 0);");
    expect(darkBlock).toContain("--popover: oklch(0.24 0 0);");
    const lightnessOf = (token: string): number => {
      const m = new RegExp(`--${token}:\\s*oklch\\(\\s*([\\d.]+)`).exec(darkBlock);
      expect(m?.[1]).toBeTruthy();
      return Number(m?.[1]);
    };
    expect(lightnessOf("background")).toBeLessThan(lightnessOf("card"));
    expect(lightnessOf("card")).toBeLessThan(lightnessOf("muted"));
    expect(lightnessOf("muted")).toBeLessThan(lightnessOf("popover"));
  });

  it("prevents linear badge white-on-white override and secures sketch active nav + win98/xp semantic badge contrast", () => {
    const linearSurfacesCss = readUiFile("vendor/skins/linear/linear-surfaces.css");
    expect(linearSurfacesCss).not.toMatch(
      /\[data-control-family="badge"\]\[data-slot="root"\]\[data-variant="default"\]\)/,
    );
    expect(linearSurfacesCss).toContain('[data-color="neutral"][data-variant="default"]');
    expect(linearSurfacesCss).toContain('[data-color="primary"][data-variant="default"]');
    expect(linearSurfacesCss).toContain("--cui-badge-foreground: var(--primary-foreground);");

    const sketchSkinCss = readUiFile("vendor/skins/sketch/skin.css");
    expect(sketchSkinCss).toContain('[aria-current="page"]');
    expect(sketchSkinCss).toContain(".bg-surface-active");

    const win98SkinCss = readUiFile("vendor/skins/windows-98/skin.css");
    const xpSkinCss = readUiFile("vendor/skins/xp/skin.css");
    const xpCornersCss = readUiFile("vendor/skins/xp/xp-corners.css");
    const xpThemeCss = readUiFile("vendor/skins/xp/theme.css");

    expect(xpCornersCss).toContain(
      '[data-skin="xp"] [data-control-family="app-shell-corner"][data-slot="corner"] :where([data-control-family="badge"][data-slot="root"])',
    );
    for (const color of ["neutral", "primary", "red", "orange", "yellow", "green", "blue", "purple", "pink"]) {
      expect(win98SkinCss).toContain(
        `[data-skin="windows-98"] :where([data-control-family="badge"][data-slot="root"][data-color="${color}"][data-variant="default"])`,
      );
      expect(xpSkinCss).toContain(
        `[data-skin="xp"] :where([data-control-family="badge"][data-slot="root"][data-color="${color}"][data-variant="default"])`,
      );
    }

    const win98FaceLum = relativeLuminance(hexToLinearRgb(WINDOWS_98_FACE));
    const xpLightSecondaryLum = relativeLuminance(oklchToLinearRgb("oklch(0.9318 0.0228 98.65)"));
    const xpDarkCardLum = relativeLuminance(oklchToLinearRgb("oklch(0.2795 0.0085 255.574)"));
    for (const hue of ["red", "orange", "yellow", "green", "blue", "purple", "pink"] as const) {
      expect(windows98ThemeCss).toContain(
        `--badge-${hue}-foreground: oklch(from var(--color-${hue}-800) 0.34 c h);`,
      );
      expect(xpThemeCss).toContain(
        `--badge-${hue}-foreground: oklch(from var(--color-${hue}-800) 0.34 c h);`,
      );
      expect(xpThemeCss).toContain(
        `--badge-${hue}-foreground: oklch(from var(--color-${hue}-300) 0.92 c h);`,
      );
      const lightFgLum = relativeLuminance(
        oklchToLinearRgb(replaceOklchLightness(resolveTailwindColor(`${hue}-800`), 0.34)),
      );
      const darkFgLum = relativeLuminance(
        oklchToLinearRgb(replaceOklchLightness(resolveTailwindColor(`${hue}-300`), 0.92)),
      );
      expect(contrastRatio(lightFgLum, win98FaceLum)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(lightFgLum, xpLightSecondaryLum)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(darkFgLum, xpDarkCardLum)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps motion duration tokens, bounce overshoot, touch hover guard, and scroll-fade utility intact", () => {
    const tokensBaseCss = readUiFile("theme/tokens-base.css");
    expect(tokensBaseCss).toContain("--duration-fast: 150ms;");
    expect(tokensBaseCss).toContain("--duration-glide: 220ms;");
    expect(tokensBaseCss).toContain("--duration-slow: 300ms;");
    expect(tokensBaseCss).toContain("--ease-bounce-return: cubic-bezier(0.34, 1.36, 0.64, 1);");
    expect(tokensBaseCss).toContain(".inkade-scroll-fade-x");
    expect(tokensBaseCss).toMatch(
      /@media \(hover:\s*hover\) and \(pointer:\s*fine\)\s*\{[\s\S]*?\.inkade-bullet-halo:hover/,
    );
    expect(tokensBaseCss).toMatch(
      /@media \(hover:\s*hover\) and \(pointer:\s*fine\)\s*\{[\s\S]*?\.group\\\/nav:hover \.inkade-nav-icon/,
    );
  });
});

function parseCssVars(block: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const [, name, value] = match;
    if (name && value) vars.set(name, value.trim());
  }
  return vars;
}

function resolveCssColor(
  tokenName: string,
  scopes: readonly ReadonlyMap<string, string>[],
  depth = 0,
): LinearRgb {
  expect(depth).toBeLessThan(10);
  let raw: string | undefined;
  for (const scope of scopes) {
    raw = scope.get(tokenName);
    if (raw !== undefined) break;
  }
  if (!raw) throw new Error(`Missing CSS var "${tokenName}"`);
  const varMatch = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(raw);
  if (varMatch?.[1]) return resolveCssColor(varMatch[1], scopes, depth + 1);
  return raw.startsWith("#") ? hexToLinearRgb(raw) : oklchToLinearRgb(raw);
}

function blendOver(base: LinearRgb, over: LinearRgb, alpha: number): LinearRgb {
  return {
    r: base.r * (1 - alpha) + over.r * alpha,
    g: base.g * (1 - alpha) + over.g * alpha,
    b: base.b * (1 - alpha) + over.b * alpha,
  };
}

function parseChipBgToken(cls: string, dark: boolean): { readonly color: string; readonly alpha: number } {
  const re = dark ? /dark:bg-([a-z]+-\d{3})\/(\d+)/ : /(?<!dark:)bg-([a-z]+-\d{3})\/(\d+)/;
  const m = re.exec(cls);
  if (!m?.[1] || !m[2]) throw new Error(`Cannot parse chipBg "${cls}" (dark=${dark})`);
  return { color: m[1], alpha: Number(m[2]) / 100 };
}

function parseChipTextToken(cls: string, dark: boolean): string {
  const re = dark ? /dark:text-([a-z]+-\d{3})/ : /(?<!dark:)text-([a-z]+-\d{3})/;
  const m = re.exec(cls);
  if (!m?.[1]) throw new Error(`Cannot parse chipText "${cls}" (dark=${dark})`);
  return m[1];
}

describe("SEMANTIC_PALETTE chip contrast across 10 skins and surfaces", () => {
  it("meets >= 4.5:1 WCAG AA for all 10 hues across 10 skins, light, dark, light-dimmed, sepia, and modern-apple dark popover", () => {
    const surfacesCss = readFileSync(join(repoRoot, "packages/ui/src/theme/tokens-surfaces.css"), "utf8");
    const rootBlock = /^:root\s*\{([\s\S]*?)\n\}/m.exec(surfacesCss)?.[1] ?? "";
    const darkBlock = /^\.dark\s*\{([\s\S]*?)\n\}/m.exec(surfacesCss)?.[1] ?? "";
    const lightDimmedBlock = /:root\[data-surface="light-dimmed"\]:not\(\.dark\)\s*\{([\s\S]*?)\n\}/.exec(surfacesCss)?.[1] ?? "";
    const darkDimmedBlock = /\.dark\[data-surface="dark-dimmed"\]\s*\{([\s\S]*?)\n\}/.exec(surfacesCss)?.[1] ?? "";
    const sepiaLightBlock = /:root\[data-paper="sepia"\]:not\(\.dark\)\s*\{([\s\S]*?)\n\}/.exec(surfacesCss)?.[1] ?? "";
    const sepiaDarkBlock = /\.dark\[data-paper="sepia"\]\s*\{([\s\S]*?)\n\}/.exec(surfacesCss)?.[1] ?? "";

    const baseLight = parseCssVars(rootBlock);
    const baseDark = parseCssVars(darkBlock);
    const win98Overrides = readWindows98ShadeOverrides();

    interface SurfaceCase {
      readonly label: string;
      readonly dark: boolean;
      readonly skinId: string;
      readonly rgb: LinearRgb;
    }
    const cases: SurfaceCase[] = [];

    for (const skinId of INKADE_SKIN_IDS) {
      const cssPath =
        skinId === "inkade"
          ? join(repoRoot, "packages/ui/src/control-ui/inkade-skin.css")
          : join(repoRoot, `packages/ui/src/vendor/skins/${skinId}/theme.css`);
      const css = readFileSync(cssPath, "utf8");
      const darkMatch = /\}\s*\n+\.dark\s*\[data-skin=/.exec(css);
      const darkIdx = darkMatch ? darkMatch.index + 1 : -1;
      const lightVars = parseCssVars(darkIdx >= 0 ? css.slice(0, darkIdx) : css);
      for (const token of ["--background", "--card", "--popover"] as const) {
        cases.push({
          label: `${skinId}:light:${token}`,
          dark: false,
          skinId,
          rgb: resolveCssColor(token, [lightVars, baseLight]),
        });
      }
      if (!isFixedLightInkadeSkin(skinId)) {
        const darkVars = darkIdx >= 0 ? parseCssVars(css.slice(darkIdx)) : new Map<string, string>();
        for (const token of ["--background", "--card", "--popover"] as const) {
          cases.push({
            label: `${skinId}:dark:${token}`,
            dark: true,
            skinId,
            rgb: resolveCssColor(token, [darkVars, lightVars, baseDark]),
          });
        }
      }
    }

    for (const [preset, block, dark, base] of [
      ["light-dimmed", lightDimmedBlock, false, baseLight],
      ["dark-dimmed", darkDimmedBlock, true, baseDark],
      ["sepia-light", sepiaLightBlock, false, baseLight],
      ["sepia-dark", sepiaDarkBlock, true, baseDark],
    ] as const) {
      const vars = parseCssVars(block);
      for (const token of ["--inkade-surface-background", "--inkade-surface-card", "--inkade-surface-popover"] as const) {
        cases.push({ label: `${preset}:${token}`, dark, skinId: "inkade", rgb: resolveCssColor(token, [vars, base]) });
      }
    }

    expect(cases.some((c) => c.label === "modern-apple:dark:--popover")).toBe(true);
    expect(cases.some((c) => c.label.startsWith("light-dimmed:"))).toBe(true);
    expect(cases.some((c) => c.label.startsWith("sepia-light:"))).toBe(true);

    for (const hue of SEMANTIC_HUES) {
      const entry = SEMANTIC_PALETTE[hue];
      for (const { label, dark, skinId, rgb } of cases) {
        const bgSpec = parseChipBgToken(entry.chipBg, dark);
        const rawFg = parseChipTextToken(entry.chipText, dark);
        const fgToken = skinId === "windows-98" ? (win98Overrides.get(rawFg) ?? rawFg) : rawFg;
        const compositeBg = blendOver(rgb, oklchToLinearRgb(resolveTailwindColor(bgSpec.color)), bgSpec.alpha);
        const fgLum = relativeLuminance(oklchToLinearRgb(resolveTailwindColor(fgToken)));
        const ratio = contrastRatio(fgLum, relativeLuminance(compositeBg));
        expect({ hue, label, ratio: Number(ratio.toFixed(2)), pass: ratio >= 4.5 }).toEqual({
          hue,
          label,
          ratio: Number(ratio.toFixed(2)),
          pass: true,
        });
      }
    }
  });

  it("keeps tapered DropIndicator, Dialog single-scroll, and Button outline vs secondary CSS contracts intact", () => {
    const tokensBaseCss = readFileSync(resolve(controlUiDir, "..", "theme/tokens-base.css"), "utf8");
    const proseCss = readFileSync(resolve(controlUiDir, "..", "theme/prose.css"), "utf8");
    const baseCss = readFileSync(resolve(controlUiDir, "control-ui-base.css"), "utf8");

    expect(tokensBaseCss).toContain(".inkade-drop-indicator");
    expect(tokensBaseCss).toContain("border-radius: 9999px;");
    expect(tokensBaseCss).toContain(".inkade-resize-rail");
    expect(tokensBaseCss).toContain(".inkade-resize-sheen");
    expect(tokensBaseCss).toContain("translate3d(0, var(--inkade-resize-offset, 0px), 0)");
    expect(tokensBaseCss).not.toContain(".inkade-resize-beam");
    expect(proseCss).not.toContain(".inkade-block-drop-indicator");
    expect(proseCss).toContain(".prosemirror-dropcursor-block");
    expect(baseCss).toContain('[data-inkade-variant="outline"]');
    expect(baseCss).toContain("--cui-button-border-color: var(--input);");
    expect(baseCss).toContain('[data-inkade-field="surface"][data-inkade-size="sm"]');
    expect(baseCss).toContain('[data-inkade-variant="secondary"]');
    expect(baseCss).toContain('[data-field-kind="input-group"][data-slot="input"]');
    // Negative boundary: never emit an unguarded :where(...) fallback that leaks into excluded retro/chamfer skins or inverse toolbars.
    expect(baseCss).not.toContain(
      ':where([data-control-family="button"][data-control="true"][data-variant="surface"]:not([data-tone="danger"])[data-inkade-variant="outline"])',
    );
    expect(baseCss).not.toContain(
      ':where([data-control-family="button"][data-control="true"][data-variant="surface"]:not([data-tone="danger"])[data-inkade-variant="secondary"])',
    );
    expect(baseCss).toContain('[data-skin="windows-98"] *');
    expect(baseCss).toContain('[data-skin="xp"] *');
    expect(baseCss).toContain('[data-skin="sketch"] *');
    expect(baseCss).toContain('[data-skin="rig"] *');
    expect(baseCss).toContain('[data-variant="inverse"][data-control-family="toolbar"] *');
    expect(baseCss).toContain("--cui-button-border-width: 0px;");
  });

  it("enforces L1 pill scale, semantic boundary tokens, same-layer --pill-radius across all 7 skins, and scoped Button/Input heights", () => {
    const readUi = (rel: string): string => readFileSync(resolve(controlUiDir, "..", rel), "utf8");
    const extractComponentsLayer = (css: string): string => {
      const blocks: string[] = [];
      let cursor = 0;
      while (cursor < css.length) {
        const start = css.indexOf("@layer components", cursor);
        if (start === -1) break;
        const braceStart = css.indexOf("{", start);
        if (braceStart === -1) break;
        let depth = 1;
        let pos = braceStart + 1;
        while (pos < css.length && depth > 0) {
          if (css[pos] === "{") depth += 1;
          else if (css[pos] === "}") depth -= 1;
          pos += 1;
        }
        blocks.push(css.slice(braceStart + 1, pos - 1));
        cursor = pos;
      }
      return blocks.join("\n");
    };

    const tokensCss = readFileSync(resolve(controlUiDir, "..", "theme/tokens.css"), "utf8");
    for (const decl of [
      "--inkade-pill-h-compact: 1.125rem;",
      "--inkade-pill-h: 1.25rem;",
      "--inkade-pill-h-chip: 1.5rem;",
      "--inkade-pill-text: 0.6875rem;",
      "--inkade-pill-text-chip: 0.75rem;",
      "--inkade-scroll-gutter: calc(var(--cui-scroll-area-scrollbar-size) + 2px);",
    ]) {
      expect(tokensCss).toContain(decl);
    }

    const semanticTokens = [
      "--info-border",
      "--info-subtle",
      "--success-border",
      "--success-subtle",
      "--warning-border",
      "--warning-subtle",
      "--destructive-border",
      "--destructive-subtle",
    ];
    for (const [rel, darkMarker] of [
      ["theme/tokens-base.css", "\n.dark {"],
      ["control-ui/control-ui.css", '\n.dark [data-skin="inkade"]'],
    ] as const) {
      const css = readUi(rel);
      const darkIdx = css.indexOf(darkMarker);
      expect(darkIdx).toBeGreaterThan(0);
      const lightPart = css.slice(0, darkIdx);
      const darkPart = css.slice(darkIdx);
      for (const token of semanticTokens) {
        expect(lightPart, `${rel} light missing ${token}`).toContain(`${token}:`);
        expect(darkPart, `${rel} dark missing ${token}`).toContain(`${token}:`);
      }
    }

    const controlUiCss = readUi("control-ui/control-ui.css");
    expect(controlUiCss).not.toContain("--pill-radius:");

    const baseCss = readUi("control-ui/control-ui-base.css");
    const baseLayer = extractComponentsLayer(baseCss);
    expect(baseLayer).toContain(":where(:root, [data-skin])");
    expect(baseLayer).toContain("--pill-radius: var(--radius-control);");
    expect(baseLayer).toContain(
      ':where([data-control-family="badge"][data-slot="root"][data-variant="default"])',
    );
    expect(baseLayer).toContain("--cui-badge-border-color: var(--_badge-color-border);");
    expect(baseLayer).not.toContain("--cui-badge-background:");
    for (const size of ["sm", "default", "lg"]) {
      expect(baseLayer).toContain(
        `:where([data-control-family="badge"][data-slot="root"][data-inkade-size="${size}"])`,
      );
    }
    expect(baseLayer).not.toMatch(
      /\[data-skin="inkade"\][^{]*\[data-control-family="badge"\]/,
    );
    expect(baseLayer).toContain('[data-skin="inkade"] :where([data-control-family="button"]');
    expect(baseLayer).toContain('[data-skin="inkade"] :where([data-control-family="field"]');

    const expectedSkins: ReadonlyArray<readonly [string, string]> = [
      ["vendor/skins/cuicui/skin.css", "9999px"],
      ["vendor/skins/linear/linear-surfaces.css", "9999px"],
      ["vendor/skins/mastra/skin.css", "calc(var(--radius) * 1.75)"],
      ["vendor/skins/sketch/skin.css", "4px"],
      ["vendor/skins/xp/skin.css", "2px"],
      ["vendor/skins/windows-98/skin.css", "0px"],
      ["vendor/skins/rig/skin.css", "0px"],
    ];
    for (const [rel, expectedVal] of expectedSkins) {
      const layer = extractComponentsLayer(readUi(rel));
      const decls = [...layer.matchAll(/--pill-radius:\s*([^;]+);/g)].map((m) => m[1]?.trim());
      expect(decls, `${rel} should declare one layered --pill-radius`).toEqual([expectedVal]);
    }

    for (const [skin, rel] of [
      ["xp", "vendor/skins/xp/skin.css"],
      ["windows-98", "vendor/skins/windows-98/skin.css"],
    ] as const) {
      const layer = extractComponentsLayer(readUi(rel));
      expect(layer).toContain(
        `[data-skin="${skin}"] :where([data-control-family="badge"][data-slot="root"][data-inkade-size="sm"])`,
      );
      expect(layer).toContain("--cui-badge-height: 1rem;");
    }

    const adeChipSrc = readFileSync(
      resolve(repoRoot, "packages/editor/src/core/AdeThreadChip.tsx"),
      "utf8",
    );
    expect(adeChipSrc).toContain('data-slot="ade-thread-chip"');
    expect(adeChipSrc).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(adeChipSrc).not.toContain("py-0.5 text-xs");
  });
});
