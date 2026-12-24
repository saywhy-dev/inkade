import type { Browser, BrowserContext, Page } from "@playwright/test";
import {
  buildStageSurfaceCss,
  DEFAULT_DARK_STAGE_THEME,
  DEFAULT_LIGHT_STAGE_THEME,
  deriveDarkVariantPath,
  SHOWCASE_STAGE_THEMES,
  type ShowcaseStageThemeId,
} from "../showcase/stage-themes.ts";

export type ShowcaseSurface = "light" | "light-dimmed" | "dark" | "dark-dimmed";
export type ShowcaseCompositeLocale = "en-US" | "zh-CN";

export interface PrefsInitOptions {
  readonly skin?: string | undefined;
  readonly iconPack?: string | undefined;
  readonly surface?: ShowcaseSurface | undefined;
  readonly accent?: "indigo" | "sage" | "terracotta" | "mono" | undefined;
  readonly shell?: "inset" | "flush" | undefined;
  readonly sidebarCollapsed?: boolean | undefined;
  readonly sidebarWidth?: number | undefined;
  readonly inspectorWidth?: number | undefined;
  readonly language?: "en-US" | "zh-CN" | undefined;
}

function buildPrefsInitScript(opts: PrefsInitOptions = {}): string {
  const surface = opts.surface ?? "light";
  const isDark = surface === "dark" || surface === "dark-dimmed";
  const payload = JSON.stringify({
    version: 1,
    state: {
      uiSkinId: opts.skin ?? "inkade",
      iconPackPreference: opts.iconPack ?? "auto",
      surfaceTheme: surface,
      themePreference: isDark ? "dark" : "light",
      preferredLightSurface: isDark ? "light" : surface,
      preferredDarkSurface: isDark ? surface : "dark",
      accentPreset: opts.accent ?? "indigo",
      shellStyle: opts.shell ?? "inset",
      sidebarCollapsed: opts.sidebarCollapsed ?? false,
      sidebarWidth: opts.sidebarWidth ?? 236,
      inspectorWidth: opts.inspectorWidth ?? 320,
    },
  });
  const lang = opts.language ?? "en-US";
  return `
    if (!localStorage.getItem("inkade:preferences:v1")) {
      localStorage.setItem("inkade:preferences:v1", ${JSON.stringify(payload)});
    }
    localStorage.setItem("inkade:language", ${JSON.stringify(lang)});
  `;
}

export async function waitSkinAndIconsReady(
  page: Page,
  expectedSkin: string,
  expectedPack: string,
): Promise<void> {
  await page.waitForSelector(
    `[data-skin="${expectedSkin}"][data-icon-pack="${expectedPack}"]`,
    { state: "attached", timeout: 15000 },
  );
  await page.waitForSelector(`svg.inkade-icon--${expectedPack}`, {
    state: "attached",
    timeout: 15000,
  });
  await settlePageVisuals(page);
}

export async function settlePageVisuals(page: Page, extraDelayMs = 350): Promise<void> {
  await page.mouse.move(10, 10);
  await page.evaluate(async (delayMs: number) => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    await document.fonts.ready;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, extraDelayMs);
}

export async function expandSidebarSpacesAndCollapseEmptySavedViews(page: Page): Promise<void> {
  await page.locator("aside").first().waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(
    () => {
      const aside = document.querySelector("aside");
      if (!aside) return false;
      return [...aside.querySelectorAll("button")].some((btn) => {
        const label = btn.getAttribute("aria-label") ?? "";
        return label === "空间操作" || label === "Space actions";
      });
    },
    undefined,
    { timeout: 10000 },
  ).catch(() => undefined);
  await page.waitForTimeout(200);
  for (let round = 0; round < 6; round += 1) {
    const clicked = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>("aside button")].filter((button) => {
        const label = button.getAttribute("aria-label") ?? "";
        return (
          label.includes("展开子空间") ||
          label.includes("Expand child spaces") ||
          label.includes("Expand space") ||
          label.includes("Expand subspace")
        );
      });
      if (buttons.length === 0) return false;
      for (const button of buttons) button.click();
      return true;
    });
    if (!clicked) break;
    await page.waitForTimeout(120);
  }
  const savedViewsToggle = page
    .locator('aside button[aria-expanded="true"]', { hasText: /Saved Views|保存的视图/i })
    .first();
  if ((await savedViewsToggle.count()) > 0) {
    await savedViewsToggle.click().catch(() => undefined);
  }
}

export async function openShowcaseContext(
  browser: Browser,
  opts: PrefsInitOptions & {
    readonly width: number;
    readonly height: number;
    readonly deviceScaleFactor?: number | undefined;
  },
): Promise<{ readonly ctx: BrowserContext; readonly page: Page; readonly errors: string[] }> {
  const surface = opts.surface ?? "light";
  const isDark = surface === "dark" || surface === "dark-dimmed";
  const ctx = await browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    deviceScaleFactor: opts.deviceScaleFactor ?? 2,
    locale: opts.language ?? "en-US",
    colorScheme: isDark ? "dark" : "light",
  });
  await ctx.addInitScript(buildPrefsInitScript(opts));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });
  return { ctx, page, errors };
}

export async function captureMultiSkinShowcase(params: {
  readonly browser: Browser;
  readonly baseUrl: string;
  readonly heroDocId: string;
  readonly outPath: string;
  readonly darkOutPath?: string | undefined;
  readonly lightTheme?: ShowcaseStageThemeId | undefined;
  readonly darkTheme?: ShowcaseStageThemeId | undefined;
  readonly locale?: ShowcaseCompositeLocale | undefined;
}): Promise<void> {
  const { browser, baseUrl, heroDocId, outPath } = params;
  const locale = params.locale ?? "en-US";
  const isZh = locale === "zh-CN";
  const lightThemeId = params.lightTheme ?? DEFAULT_LIGHT_STAGE_THEME;
  const darkThemeId = params.darkTheme ?? DEFAULT_DARK_STAGE_THEME;
  const darkOutPath = params.darkOutPath ?? deriveDarkVariantPath(outPath);

  const tiles = [
    {
      skin: "inkade",
      pack: "solar-linear",
      surface: "light" as const,
      title: isZh ? "Inkade · 默认浅色" : "Inkade · Light",
      meta: "Solar Linear",
      path: `/docs/${heroDocId}`,
    },
    {
      skin: "linear",
      pack: "lucide",
      surface: "dark" as const,
      title: isZh ? "Linear · 深色紧凑" : "Linear · Dark",
      meta: "Lucide",
      path: "/tasks?view=board",
    },
    {
      skin: "minimal",
      pack: "lucide",
      surface: "light-dimmed" as const,
      title: isZh ? "Minimal · 柔纸编辑" : "Minimal · Warm Paper",
      meta: "Lucide",
      path: "/daily",
    },
    {
      skin: "inkade",
      pack: "solar-linear",
      surface: "dark" as const,
      title: isZh ? "Inkade · 深色工作台" : "Inkade · Dark",
      meta: "Solar Linear",
      path: "/library?view=table",
    },
  ] as const;

  const captured: Array<(typeof tiles)[number] & { readonly b64: string }> = [];
  for (const tile of tiles) {
    const { ctx, page } = await openShowcaseContext(browser, {
      skin: tile.skin,
      iconPack: "auto",
      surface: tile.surface,
      accent: "indigo",
      shell: "inset",
      sidebarCollapsed: false,
      width: 1420,
      height: 910,
      deviceScaleFactor: 2,
      language: locale,
    });
    await page.goto(`${baseUrl}${tile.path}`, { waitUntil: "domcontentloaded" });
    await waitSkinAndIconsReady(page, tile.skin, tile.pack);
    await expandSidebarSpacesAndCollapseEmptySavedViews(page);
    if (tile.path.startsWith("/docs/")) {
      const frame = page.frameLocator('iframe[src*="sandbox"]').first();
      await frame.locator("#cookieBadge").waitFor({ state: "visible", timeout: 15000 }).catch(() => undefined);
    }
    await settlePageVisuals(page, 400);
    const png = await page.screenshot({ type: "png" });
    captured.push({ ...tile, b64: png.toString("base64") });
    await ctx.close();
  }

  const variants: readonly { readonly themeId: ShowcaseStageThemeId; readonly targetPath: string }[] = [
    { themeId: lightThemeId, targetPath: outPath },
    { themeId: darkThemeId, targetPath: darkOutPath },
  ];

  for (const variant of variants) {
    const theme = SHOWCASE_STAGE_THEMES[variant.themeId];
    const comp = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 2,
    });
    await comp.setContent(`
      <!doctype html>
      <html lang="${locale}">
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; }
            ${buildStageSurfaceCss(theme)}
            body {
              width: 1440px;
              height: 960px;
              padding: 36px 40px 32px;
              display: flex;
              flex-direction: column;
            }
            .grid {
              flex: 1;
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              grid-template-rows: repeat(2, minmax(0, 1fr));
              column-gap: 28px;
              row-gap: 24px;
              min-height: 0;
            }
            .item {
              display: flex;
              flex-direction: column;
              gap: 10px;
              min-height: 0;
            }
            .frame {
              flex: 1;
              border-radius: 12px;
              overflow: hidden;
              border: 1px solid ${theme.cardBorder};
              background: ${theme.cardBg};
              box-shadow: ${theme.cardShadow};
              min-height: 0;
            }
            .tile-img {
              width: 100%;
              height: 100%;
              object-fit: cover;
              object-position: top left;
              display: block;
            }
            .caption {
              display: flex;
              align-items: baseline;
              justify-content: space-between;
              padding: 0 4px;
              line-height: 1.3;
            }
            .caption-title {
              font-size: 12.5px;
              font-weight: 500;
              letter-spacing: -0.01em;
              color: ${theme.labelPrimary};
            }
            .caption-meta {
              font-size: 11.5px;
              font-weight: 400;
              color: ${theme.labelSecondary};
            }
          </style>
        </head>
        <body>
          <div class="grid">
            ${captured
              .map(
                (c) => `
              <figure class="item">
                <div class="frame">
                  <img class="tile-img" src="data:image/png;base64,${c.b64}" alt="${c.title}" />
                </div>
                <figcaption class="caption">
                  <span class="caption-title">${c.title}</span>
                  <span class="caption-meta">${c.meta}</span>
                </figcaption>
              </figure>`,
              )
              .join("")}
          </div>
        </body>
      </html>
    `);
    await comp.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        [...document.images].map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((resolve) => {
                img.onload = resolve;
                img.onerror = resolve;
              }),
        ),
      );
    });
    await comp.screenshot({ path: variant.targetPath, type: "png" });
    await comp.close();
  }
}

export async function captureIconPacksShowcase(params: {
  readonly browser: Browser;
  readonly baseUrl: string;
  readonly articleId: string;
  readonly outPath: string;
  readonly darkOutPath?: string | undefined;
  readonly lightTheme?: ShowcaseStageThemeId | undefined;
  readonly darkTheme?: ShowcaseStageThemeId | undefined;
  readonly locale?: ShowcaseCompositeLocale | undefined;
}): Promise<void> {
  const { browser, baseUrl, articleId, outPath } = params;
  const locale = params.locale ?? "en-US";
  const isZh = locale === "zh-CN";
  const lightThemeId = params.lightTheme ?? DEFAULT_LIGHT_STAGE_THEME;
  const darkThemeId = params.darkTheme ?? DEFAULT_DARK_STAGE_THEME;
  const darkOutPath = params.darkOutPath ?? deriveDarkVariantPath(outPath);

  // 1. Left panel: clean Appearance settings crop with Lucide hover preview
  const left = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    accent: "indigo",
    shell: "flush",
    sidebarCollapsed: true,
    width: 900,
    height: 860,
    deviceScaleFactor: 2,
    language: locale,
  });
  await left.page.goto(`${baseUrl}/settings/appearance`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(left.page, "inkade", "solar-linear");
  const customizeToggle = left.page.locator('[data-setting-id="appearance-customize"] > button').first();
  if ((await customizeToggle.count()) > 0 && (await customizeToggle.getAttribute("aria-expanded")) === "false") {
    await customizeToggle.click();
    await left.page.waitForSelector('[data-setting-id="appearance-customize"][data-open="true"]', { timeout: 5000 });
    await settlePageVisuals(left.page, 250);
  }
  await left.page.evaluate(() => {
    const target = document.querySelector<HTMLElement>('[data-setting-id="appearance-customize"]');
    if (!target) return;
    let scroller: HTMLElement | null = target.parentElement;
    while (scroller && scroller !== document.body && scroller !== document.documentElement) {
      const oy = getComputedStyle(scroller).overflowY;
      if ((oy === "auto" || oy === "scroll") && scroller.scrollHeight > scroller.clientHeight + 2) {
        break;
      }
      scroller = scroller.parentElement;
    }
    const scrollEl =
      scroller && scroller !== document.body && scroller !== document.documentElement
        ? scroller
        : (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
    // Add tail room inside the active scroll container so scrolling `appearance-customize` to y=24
    // never bottoms out on maxScrollTop and slices the preceding setting row on shorter locales.
    if (target.parentElement) {
      target.parentElement.style.paddingBottom = "420px";
    }
    void scrollEl.scrollHeight;
    const containerTop =
      scrollEl === document.documentElement || scrollEl === document.body
        ? 0
        : scrollEl.getBoundingClientRect().top;
    const targetTop = target.getBoundingClientRect().top;
    scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + (targetTop - containerTop) - 24);
  });
  await left.page.getByTestId("icon-pack-select-trigger").waitFor({ state: "visible", timeout: 10000 });
  await left.page.getByTestId("icon-pack-select-trigger").click();
  await left.page.waitForSelector('[data-testid="icon-pack-select-popup"]');
  await left.page.locator('[data-icon-pack-option="lucide"]').hover();
  await waitSkinAndIconsReady(left.page, "inkade", "lucide");
  const settingsDropdownPng = (await left.page.screenshot({ type: "png" })).toString("base64");
  await left.ctx.close();

  // 2. Right panel: 4 isolated contexts capturing 3x high-DPI real ArticleFormattingToolbar + DocumentHeader
  const packSpecs = [
    {
      id: "solar-linear",
      skin: "inkade",
      surface: "light" as const,
      label: "Solar Linear",
      meta: isZh ? "默认 · Inkade" : "Default · Inkade",
      bg: "#FFFFFF",
      darkBg: "#FFFFFF",
      border: "rgba(0, 0, 0, 0.08)",
      darkBorder: "rgba(255, 255, 255, 0.14)",
    },
    {
      id: "solar-duotone",
      skin: "inkade",
      surface: "light-dimmed" as const,
      label: "Solar Duotone",
      meta: isZh ? "双色柔和" : "Soft Duotone",
      bg: "#FAF8F4",
      darkBg: "#FAF8F4",
      border: "rgba(45, 40, 30, 0.09)",
      darkBorder: "rgba(255, 255, 255, 0.14)",
    },
    {
      id: "lucide",
      skin: "linear",
      surface: "dark" as const,
      label: "Lucide",
      meta: isZh ? "自动 · Linear / Minimal" : "Auto · Linear / Minimal",
      bg: "#141517",
      darkBg: "#1F2126",
      border: "rgba(255, 255, 255, 0.12)",
      darkBorder: "rgba(255, 255, 255, 0.20)",
    },
    {
      id: "phosphor",
      skin: "minimal",
      surface: "light-dimmed" as const,
      label: "Phosphor",
      meta: isZh ? "几何描边" : "Geometric Stroke",
      bg: "#F6F3EB",
      darkBg: "#F6F3EB",
      border: "rgba(45, 40, 30, 0.09)",
      darkBorder: "rgba(255, 255, 255, 0.14)",
    },
  ] as const;

  const strips: Array<(typeof packSpecs)[number] & { readonly toolbarB64: string; readonly headerB64: string }> = [];
  for (const spec of packSpecs) {
    const { ctx, page } = await openShowcaseContext(browser, {
      skin: spec.skin,
      iconPack: spec.id,
      surface: spec.surface,
      accent: "indigo",
      shell: "flush",
      sidebarCollapsed: true,
      width: 1360,
      height: 840,
      deviceScaleFactor: 3,
      language: locale,
    });
    await page.goto(`${baseUrl}/docs/${articleId}`, { waitUntil: "domcontentloaded" });
    await waitSkinAndIconsReady(page, spec.skin, spec.id);
    await page.waitForSelector('[data-testid="document-header"]', { timeout: 15000 });

    const toolbar = page.getByTestId("editor-static-toolbar");
    if ((await toolbar.count()) === 0) {
      const editBtn = page
        .locator('[data-testid="document-header-actions"] button')
        .filter({ hasText: /编辑|Edit|阅读中|Reading/ })
        .first();
      if ((await editBtn.count()) > 0) {
        await editBtn.click();
      }
      await page.getByTestId("document-header-more-menu").click();
      await page
        .locator('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')
        .filter({ hasText: /格式工具栏|Format toolbar|Toggle formatting toolbar/ })
        .first()
        .click();
    }
    await toolbar.waitFor({ state: "visible", timeout: 15000 });
    await page.evaluate(() => {
      const tb = document.querySelector<HTMLElement>('[data-testid="editor-static-toolbar"]');
      if (tb) {
        tb.style.flexWrap = "nowrap";
        tb.style.width = "max-content";
      }
    });
    await settlePageVisuals(page, 200);
    const toolbarPng = await toolbar.screenshot({ type: "png" });
    const headerPng = await page.getByTestId("document-header").screenshot({ type: "png" });
    strips.push({
      ...spec,
      toolbarB64: toolbarPng.toString("base64"),
      headerB64: headerPng.toString("base64"),
    });
    await ctx.close();
  }

  const variants: readonly { readonly themeId: ShowcaseStageThemeId; readonly targetPath: string }[] = [
    { themeId: lightThemeId, targetPath: outPath },
    { themeId: darkThemeId, targetPath: darkOutPath },
  ];

  for (const variant of variants) {
    const theme = SHOWCASE_STAGE_THEMES[variant.themeId];
    const iconComp = await browser.newPage({
      viewport: { width: 1440, height: 800 },
      deviceScaleFactor: 2,
    });
    await iconComp.setContent(`
      <!doctype html>
      <html lang="${locale}">
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; }
            ${buildStageSurfaceCss(theme)}
            body {
              width: 1440px;
              height: 800px;
              padding: 36px 40px 32px;
              display: flex;
              flex-direction: column;
            }
            .layout {
              flex: 1;
              display: grid;
              grid-template-columns: 700px minmax(0, 1fr);
              gap: 28px;
              min-height: 0;
            }
            .left-wrap {
              display: flex;
              flex-direction: column;
              gap: 10px;
              min-height: 0;
            }
            .left-frame {
              flex: 1;
              border-radius: 12px;
              overflow: hidden;
              border: 1px solid ${theme.cardBorder};
              background: #FFFFFF;
              box-shadow: ${theme.cardShadow};
              min-height: 0;
            }
            .left-img {
              width: 100%;
              height: 100%;
              object-fit: cover;
              object-position: top left;
              display: block;
            }
            .caption {
              display: flex;
              align-items: baseline;
              justify-content: space-between;
              padding: 0 4px;
              line-height: 1.3;
            }
            .caption-title {
              font-size: 12.5px;
              font-weight: 500;
              letter-spacing: -0.01em;
              color: ${theme.labelPrimary};
            }
            .caption-meta {
              font-size: 11.5px;
              font-weight: 400;
              color: ${theme.labelSecondary};
            }
            .right-col {
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              gap: 14px;
              min-height: 0;
            }
            .pack-item {
              flex: 1;
              display: flex;
              flex-direction: column;
              gap: 7px;
              min-height: 0;
            }
            .pack-surface {
              flex: 1;
              border-radius: 12px;
              overflow: hidden;
              border: 1px solid ${theme.cardBorder};
              box-shadow: ${theme.cardShadow};
              display: flex;
              flex-direction: column;
              justify-content: center;
              gap: 8px;
              padding: 12px 16px;
              min-height: 0;
            }
            .strip-img {
              width: 100%;
              height: auto;
              max-height: 54px;
              object-fit: contain;
              object-position: left center;
              display: block;
              border-radius: 6px;
            }
            .header-img {
              width: 100%;
              height: auto;
              max-height: 36px;
              object-fit: contain;
              object-position: left center;
              display: block;
              border-radius: 6px;
              opacity: 0.94;
            }
          </style>
        </head>
        <body>
          <div class="layout">
            <figure class="left-wrap">
              <div class="left-frame">
                <img class="left-img" src="data:image/png;base64,${settingsDropdownPng}" alt="Appearance settings" />
              </div>
              <figcaption class="caption">
                <span class="caption-title">${isZh ? "外观设置 · 实时悬停预览" : "Appearance · Live Hover Preview"}</span>
                <span class="caption-meta">${isZh ? "悬停：Lucide" : "Hover: Lucide"}</span>
              </figcaption>
            </figure>
            <div class="right-col">
              ${strips
                .map((s) => {
                  const surfaceBg = theme.tone === "dark" ? s.darkBg : s.bg;
                  const surfaceBorder = theme.tone === "dark" ? s.darkBorder : s.border;
                  const extraInset =
                    theme.tone === "dark" && s.surface === "dark"
                      ? `box-shadow: ${theme.cardShadow}, inset 0 1px 0 rgba(255, 255, 255, 0.08);`
                      : "";
                  return `
                <figure class="pack-item">
                  <div class="pack-surface" style="background:${surfaceBg}; border-color:${surfaceBorder}; ${extraInset}">
                    <img class="strip-img" src="data:image/png;base64,${s.toolbarB64}" alt="${s.label} toolbar" />
                    <img class="header-img" src="data:image/png;base64,${s.headerB64}" alt="${s.label} header" />
                  </div>
                  <figcaption class="caption">
                    <span class="caption-title">${s.label}</span>
                    <span class="caption-meta">${s.meta}</span>
                  </figcaption>
                </figure>`;
                })
                .join("")}
            </div>
          </div>
        </body>
      </html>
    `);
    await iconComp.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        [...document.images].map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((resolve) => {
                img.onload = resolve;
                img.onerror = resolve;
              }),
        ),
      );
    });
    await iconComp.screenshot({ path: variant.targetPath, type: "png" });
    await iconComp.close();
  }
}
