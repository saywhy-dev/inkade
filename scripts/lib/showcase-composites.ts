import type { Browser, BrowserContext, Page } from "@playwright/test";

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
  readonly locale?: ShowcaseCompositeLocale | undefined;
}): Promise<void> {
  const { browser, baseUrl, heroDocId, outPath } = params;
  const locale = params.locale ?? "en-US";
  const isZh = locale === "zh-CN";
  const tiles = [
    {
      skin: "modern-apple",
      pack: "solar-duotone",
      surface: "light" as const,
      title: isZh ? "macOS · 半透明玻璃" : "macOS · Translucent Glass",
      badge: isZh ? "自动 · Solar Duotone" : "Auto · Solar Duotone",
      path: `/docs/${heroDocId}`,
    },
    {
      skin: "linear",
      pack: "lucide",
      surface: "dark" as const,
      title: isZh ? "Linear 深色 · 紧凑专业" : "Linear Dark · Compact Pro",
      badge: isZh ? "自动 · Lucide" : "Auto · Lucide",
      path: "/tasks?view=board",
    },
    {
      skin: "sketch",
      pack: "phosphor",
      surface: "light-dimmed" as const,
      title: isZh ? "Sketch · 手绘墨线" : "Sketch · Hand-Drawn Ink",
      badge: isZh ? "自动 · Phosphor" : "Auto · Phosphor",
      path: "/daily",
    },
    {
      skin: "windows-98",
      pack: "pixel",
      surface: "light" as const,
      title: isZh ? "Windows 98 · 浮雕经典" : "Windows 98 · Bevel Classic",
      badge: isZh ? "自动 · Pixelarticons" : "Auto · Pixelarticons",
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

  const comp = await browser.newPage({
    viewport: { width: 1440, height: 984 },
    deviceScaleFactor: 2,
  });
  await comp.setContent(`
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body {
            width: 1440px; height: 984px;
            background: linear-gradient(135deg, #0b1120 0%, #111827 55%, #0f172a 100%);
            font-family: -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif;
            color: #f8fafc;
            padding: 18px;
            display: flex;
            flex-direction: column;
            gap: 12px;
          }
          .hdr { display: flex; align-items: baseline; justify-content: space-between; padding: 0 4px; }
          .hdr h1 { font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
          .hdr .meta { font-size: 12px; color: #94a3b8; }
          .grid {
            flex: 1;
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            grid-template-rows: repeat(2, minmax(0, 1fr));
            gap: 14px;
            min-height: 0;
          }
          .tile {
            border-radius: 12px;
            overflow: hidden;
            border: 1px solid rgba(255,255,255,0.14);
            background: #0f172a;
            display: flex;
            flex-direction: column;
            box-shadow: 0 12px 28px rgba(0,0,0,0.34);
          }
          .tile-bar {
            height: 30px;
            padding: 0 12px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            background: rgba(15,23,42,0.96);
            border-bottom: 1px solid rgba(255,255,255,0.08);
            font-size: 12px;
            font-weight: 600;
          }
          .badge {
            font-size: 10.5px;
            font-weight: 500;
            color: #93c5fd;
            background: rgba(59,130,246,0.16);
            padding: 2px 8px;
            border-radius: 999px;
          }
          .tile-img { flex: 1; width: 100%; height: 100%; object-fit: cover; object-position: top left; display: block; min-height: 0; }
        </style>
      </head>
      <body>
        <div class="hdr">
          <h1>${isZh ? "Inkade 多皮肤与自动图标包引擎 · 10 套纯 CSS 皮肤 × 5 套开源图标包" : "Inkade Multi-Skin &amp; Auto Icon Pack Engine · 10 Pure-CSS Skins × 5 Open-Licensed Icon Packs"}</h1>
          <span class="meta">${isZh ? "零页面刷新 · 严格 L1 布局不变量 · 实时悬停预览" : "Zero Page Reload · Strict L1 Layout Invariants · Live Hover Preview"}</span>
        </div>
        <div class="grid">
          ${captured
            .map(
              (c) => `
            <div class="tile">
              <div class="tile-bar">
                <span>${c.title}</span>
                <span class="badge">${c.badge}</span>
              </div>
              <img class="tile-img" src="data:image/png;base64,${c.b64}" />
            </div>`,
            )
            .join("")}
        </div>
      </body>
    </html>
  `);
  await comp.evaluate(async () => {
    await Promise.all(
      [...document.images].map((img) =>
        img.complete ? Promise.resolve() : new Promise((resolve) => {
          img.onload = resolve;
        }),
      ),
    );
  });
  await comp.screenshot({ path: outPath, type: "png" });
  await comp.close();
}

export async function captureIconPacksShowcase(params: {
  readonly browser: Browser;
  readonly baseUrl: string;
  readonly articleId: string;
  readonly outPath: string;
  readonly locale?: ShowcaseCompositeLocale | undefined;
}): Promise<void> {
  const { browser, baseUrl, articleId, outPath } = params;
  const locale = params.locale ?? "en-US";
  const isZh = locale === "zh-CN";

  // 1. Left panel: exact aspect ratio match to left card (760 x 742 -> 940 x 918) so 0px is cropped
  const left = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    accent: "indigo",
    shell: "flush",
    sidebarCollapsed: true,
    width: 940,
    height: 918,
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
    const target = document.querySelector<HTMLElement>('[data-setting-id="accent-preset"]');
    if (target) {
      target.scrollIntoView({ block: "start", behavior: "instant" });
      const scroller = target.closest(".overflow-y-auto");
      if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 16);
    }
  });
  await left.page.getByTestId("icon-pack-select-trigger").waitFor({ state: "visible", timeout: 10000 });
  await left.page.getByTestId("icon-pack-select-trigger").click();
  await left.page.waitForSelector('[data-testid="icon-pack-select-popup"]');
  await left.page.locator('[data-icon-pack-option="pixel"]').hover();
  await waitSkinAndIconsReady(left.page, "inkade", "pixel");
  const settingsDropdownPng = (await left.page.screenshot({ type: "png" })).toString("base64");
  await left.ctx.close();

  // 2. Right panel: 5 isolated contexts capturing 3x high-DPI real ArticleFormattingToolbar + DocumentHeader
  const packSpecs = [
    {
      id: "solar-linear",
      skin: "inkade",
      surface: "light" as const,
      label: "Solar Linear",
      badge: isZh ? "默认 · Inkade" : "Default · Inkade",
      license: "MIT / CC BY 4.0",
      bg: "#ffffff",
    },
    {
      id: "solar-duotone",
      skin: "modern-apple",
      surface: "light" as const,
      label: "Solar Duotone",
      badge: isZh ? "自动 · macOS / CuiCui" : "Auto · macOS / CuiCui",
      license: "MIT / CC BY 4.0",
      bg: "#f8fafc",
    },
    {
      id: "lucide",
      skin: "linear",
      surface: "dark" as const,
      label: "Lucide",
      badge: isZh ? "自动 · Linear / Minimal / Mastra / Rig" : "Auto · Linear / Minimal / Mastra / Rig",
      license: "ISC",
      bg: "#111217",
    },
    {
      id: "phosphor",
      skin: "sketch",
      surface: "light-dimmed" as const,
      label: "Phosphor",
      badge: isZh ? "自动 · Sketch" : "Auto · Sketch",
      license: "MIT",
      bg: "#f6f3eb",
    },
    {
      id: "pixel",
      skin: "windows-98",
      surface: "light" as const,
      label: "Pixelarticons",
      badge: isZh ? "自动 · Windows 98 / XP" : "Auto · Windows 98 / XP",
      license: "MIT",
      bg: "#d4d0c8",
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
      await page.locator('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]').filter({ hasText: /格式工具栏|Format toolbar|Toggle formatting toolbar/ }).first().click();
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

  const iconComp = await browser.newPage({
    viewport: { width: 1440, height: 840 },
    deviceScaleFactor: 2,
  });
  await iconComp.setContent(`
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body {
            width: 1440px; height: 840px;
            background: linear-gradient(135deg, #0b1120 0%, #111827 55%, #0f172a 100%);
            font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", sans-serif;
            color: #f8fafc;
            padding: 18px;
            display: flex;
            flex-direction: column;
            gap: 12px;
          }
          .hdr { display: flex; align-items: baseline; justify-content: space-between; padding: 0 4px; }
          .hdr h1 { font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
          .hdr .meta { font-size: 12px; color: #94a3b8; }
          .grid { flex: 1; display: grid; grid-template-columns: 760px 1fr; gap: 16px; min-height: 0; }
          .left-card {
            border-radius: 12px; overflow: hidden;
            border: 1px solid rgba(255,255,255,0.14); background: #ffffff;
            display: flex; flex-direction: column; box-shadow: 0 12px 28px rgba(0,0,0,0.35);
          }
          .card-bar {
            height: 32px; padding: 0 12px; display: flex; align-items: center; justify-content: space-between;
            background: rgba(15,23,42,0.96); border-bottom: 1px solid rgba(255,255,255,0.08);
            font-size: 12px; font-weight: 600; color: #f8fafc;
          }
          .pill {
            font-size: 10.5px; font-weight: 500; color: #cbd5e1;
            background: rgba(255,255,255,0.08); padding: 2px 8px; border-radius: 999px;
          }
          .left-img-wrap { flex: 1; overflow: hidden; background: #ffffff; }
          .left-img { width: 100%; height: 100%; object-fit: contain; object-position: top left; display: block; }
          .right-col { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
          .pack-row {
            flex: 1; border-radius: 10px; overflow: hidden;
            border: 1px solid rgba(255,255,255,0.14); background: #1e293b;
            display: flex; flex-direction: column; box-shadow: 0 6px 16px rgba(0,0,0,0.24);
          }
          .pack-head {
            height: 28px; padding: 0 10px; display: flex; align-items: center; gap: 8px;
            background: rgba(15,23,42,0.94); border-bottom: 1px solid rgba(255,255,255,0.08); font-size: 12px;
          }
          .pack-name { font-weight: 700; color: #f8fafc; }
          .pack-badge {
            font-size: 10.5px; color: #93c5fd; background: rgba(59,130,246,0.16);
            padding: 1px 7px; border-radius: 999px;
          }
          .pack-lic { margin-left: auto; font-size: 10px; color: #94a3b8; }
          .pack-body {
            flex: 1; display: flex; flex-direction: column; justify-content: center;
            gap: 6px; padding: 8px 12px; overflow: hidden;
          }
          .strip-img { width: 100%; height: auto; max-height: 58px; object-fit: contain; object-position: left center; display: block; border-radius: 6px; }
          .header-img { width: 100%; height: auto; max-height: 36px; object-fit: contain; object-position: left center; display: block; border-radius: 6px; opacity: 0.94; }
        </style>
      </head>
      <body>
        <div class="hdr">
          <h1>${isZh ? "Inkade 可切换图标包引擎 · 5 套开源图标包 × 242 个语义图标" : "Inkade Switchable Icon Pack Engine · 5 Open-Licensed Packs × 242 Semantic Glyphs"}</h1>
          <span class="meta">${isZh ? "按皮肤自动匹配 · 实时悬停预览 · 零首包膨胀" : "Auto Skin-Linked Defaults · Live Hover Preview · Zero Initial-Bundle Bloat"}</span>
        </div>
        <div class="grid">
          <div class="left-card">
            <div class="card-bar">
              <span>${isZh ? "设置 → 外观 · 实时悬停预览（Pixelart）" : "Settings → Appearance · Live Hover Preview (Pixelart)"}</span>
              <span class="pill">${isZh ? "14 个侧边栏图标 + 控件实时替换" : "14 Sidebar Icons + Controls Live-Swapped"}</span>
            </div>
            <div class="left-img-wrap">
              <img class="left-img" src="data:image/png;base64,${settingsDropdownPng}" />
            </div>
          </div>
          <div class="right-col">
            ${strips
              .map(
                (s) => `
              <div class="pack-row">
                <div class="pack-head">
                  <span class="pack-name">${s.label}</span>
                  <span class="pack-badge">${s.badge}</span>
                  <span class="pack-lic">${s.license}</span>
                </div>
                <div class="pack-body" style="background:${s.bg};">
                  <img class="strip-img" src="data:image/png;base64,${s.toolbarB64}" />
                  <img class="header-img" src="data:image/png;base64,${s.headerB64}" />
                </div>
              </div>`,
              )
              .join("")}
          </div>
        </div>
      </body>
    </html>
  `);
  await iconComp.evaluate(async () => {
    await Promise.all(
      [...document.images].map((img) =>
        img.complete ? Promise.resolve() : new Promise((resolve) => {
          img.onload = resolve;
        }),
      ),
    );
  });
  await iconComp.screenshot({ path: outPath, type: "png" });
  await iconComp.close();
}
