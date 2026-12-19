import { expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";
import {
  expectZeroHorizontalOverflow,
  gotoAndWaitReady,
  openCommandPalette,
  selectSkin,
  setColorScheme,
  waitForTwoFrames,
  waitForVisualSettle,
} from "./helpers/ui.ts";

test.use({ disableAnimations: true });

const SKINS = [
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
] as const;

const ACCENT_INHERITING_SKINS = [
  "inkade",
  "minimal",
  "modern-apple",
  "linear",
  "sketch",
  "cuicui",
  "mastra",
  "rig",
  "xp",
] as const;

const ZERO_RADIUS_SKINS = new Set<string>(["rig", "windows-98"]);

const FORBIDDEN_ENGLISH = [
  "No results found",
  "Try a different search term",
  "Dismiss notification",
  "Copy failed",
  "Decrease",
  "Increase",
] as const;

const OVERLAY_SELECTOR =
  '[data-control-ui="dialog"][data-slot="content"], [data-control-ui="dropdown-menu"][data-slot="content"], [data-control-ui="select"][data-slot="content"], [data-control-ui="popover"][data-slot="content"]';

interface OverlayInfo {
  readonly inViewport: boolean;
  readonly zIndex: number;
  readonly skin: string | null;
  readonly rect: { x: number; y: number; w: number; h: number };
}

async function visibleOverlays(page: import("@playwright/test").Page): Promise<OverlayInfo[]> {
  return page.evaluate((selector) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return [...document.querySelectorAll(selector)]
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 8 && rect.height > 8 && getComputedStyle(el).visibility !== "hidden";
      })
      .map((el) => {
        const rect = el.getBoundingClientRect();
        let zIndex = 0;
        let node: Element | null = el;
        while (node) {
          const value = Number(getComputedStyle(node).zIndex);
          if (Number.isFinite(value) && value > zIndex) zIndex = value;
          node = node.parentElement;
        }
        return {
          inViewport:
            rect.left >= -1 &&
            rect.top >= -1 &&
            rect.right <= vw + 1 &&
            rect.bottom <= vh + 1,
          zIndex,
          skin: el.closest("[data-skin]")?.getAttribute("data-skin") ?? null,
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            w: Math.round(rect.width),
            h: Math.round(rect.height),
          },
        };
      });
  }, OVERLAY_SELECTOR);
}

function parseRgb(value: string): { r: number; g: number; b: number } | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const int = Number.parseInt(hex[1]!, 16);
    return { r: (int >> 16) & 0xff, g: (int >> 8) & 0xff, b: int & 0xff };
  }
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (!match) return null;
  const parts = match[1]!.split(/[,/]/).map((part) => Number.parseFloat(part.trim()));
  return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0 };
}

function relativeLuminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const channel = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fg: { r: number; g: number; b: number }, bg: { r: number; g: number; b: number }): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function closeCommandPalette(page: import("@playwright/test").Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(
    page.locator('[data-control-ui="dialog"][data-slot="content"]').first(),
  ).toBeHidden();
}

/**
 * Opens Quick Capture from the sidebar unified create button (the top bar duplicate was removed).
 */
function quickCaptureTrigger(page: import("@playwright/test").Page) {
  return page.getByTestId("sidebar-unified-create-btn");
}

/**
 * Picks a value from a compact Control UI `Select` (the accent presets are no longer radio cards).
 */
async function selectAccentPreset(
  page: import("@playwright/test").Page,
  optionName: string,
): Promise<void> {
  await page.getByRole("combobox", { name: "品牌强调色" }).click();
  await page.getByRole("option", { name: optionName, exact: true }).first().click();
}

test.describe("Control UI real-browser acceptance", () => {
  test("routes render with zero console/asset errors and zero horizontal overflow", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("cu-accept");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `CU Acceptance ${suffix}`,
      contentMarkdown: "# Acceptance\n\nBody for Control UI probes.\n",
    });
    const docId = doc.id;

    const errors: string[] = [];
    const pageErrors: string[] = [];
    const badResponses: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    page.on("response", (res) => {
      if (res.status() >= 400 && /\/assets\/|\.js$|\.css$/.test(res.url())) {
        badResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    const routes = [
      "/daily",
      `/docs/${docId}`,
      "/library",
      "/inbox",
      "/tasks",
      "/projects",
      "/graph",
      "/settings/appearance",
      "/settings/tokens",
      "/settings/backup",
      "/settings/integrations",
    ] as const;

    for (const route of routes) {
      await gotoAndWaitReady(page, route, page.locator("[data-skin] main").first());
      await expectZeroHorizontalOverflow(page, route);
    }

    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      for (const route of ["/daily", `/docs/${docId}`, "/library", "/inbox"] as const) {
        const ready =
          viewport.width <= 480
            ? page.locator('nav[aria-label="移动端底部导航"]').first()
            : page.locator("[data-skin] main").first();
        await gotoAndWaitReady(page, route, ready);
        await expectZeroHorizontalOverflow(page, `${viewport.width}x${viewport.height} on ${route}`);
      }
    }

    expect(errors, `console errors: ${errors.join(" | ")}`).toEqual([]);
    expect(pageErrors, `page errors: ${pageErrors.join(" | ")}`).toEqual([]);
    expect(badResponses, `failed assets: ${badResponses.join(" | ")}`).toEqual([]);
  });

  test("overlays stay in viewport, layer above masks and inherit the subtree skin", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/daily", page.locator(".inkade-pm-outliner .ProseMirror"));

    const assertOverlays = async (label: string, expectedSkin: string): Promise<void> => {
      await expect
        .poll(async () => (await visibleOverlays(page)).length, {
          message: `${label} produced no visible overlay`,
        })
        .toBeGreaterThan(0);
      const overlays = await visibleOverlays(page);
      for (const overlay of overlays) {
        expect(overlay.inViewport, `${label} overlay escaped the viewport`).toBe(true);
        expect(overlay.zIndex, `${label} overlay z-index`).toBeGreaterThanOrEqual(70);
        expect(overlay.skin, `${label} overlay skin scope`).toBe(expectedSkin);
      }
    };

    await openCommandPalette(page, MOD_KEY);
    await assertOverlays("command-palette", "inkade");
    await closeCommandPalette(page);

    const workspaceMenu = page.getByRole("button", { name: /工作区菜单/ }).first();
    await expect(workspaceMenu).toBeVisible();
    await workspaceMenu.click();
    await expect(
      page.locator('[data-control-ui="dropdown-menu"][data-slot="content"]').first(),
    ).toBeVisible();
    await waitForTwoFrames(page);
    await assertOverlays("workspace-menu", "inkade");
    await page.keyboard.press("Escape");
    await expect(
      page.locator('[data-control-ui="dropdown-menu"][data-slot="content"]').first(),
    ).toBeHidden();

    const combobox = page.getByRole("combobox").first();
    await gotoAndWaitReady(page, "/graph", combobox);
    await combobox.click();
    await expect(
      page.locator('[data-control-ui="select"][data-slot="content"]').first(),
    ).toBeVisible();
    await waitForTwoFrames(page);
    await assertOverlays("graph-select", "inkade");
    await page.keyboard.press("Escape");

    const createButton = page.getByRole("button", { name: /创建|新建/ }).first();
    await gotoAndWaitReady(page, "/settings/tokens", createButton);
    await createButton.click();
    await expect(
      page.locator('[data-control-ui="dialog"][data-slot="content"]').first(),
    ).toBeVisible();
    await waitForTwoFrames(page);
    await assertOverlays("tokens-dialog", "inkade");
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 390, height: 844 });
    const navTrigger = page.getByRole("button", { name: /打开导航菜单/ }).first();
    await gotoAndWaitReady(page, "/daily", navTrigger);
    await navTrigger.click();
    const drawer = page.getByRole("dialog", { name: /导航菜单/ });
    await expect(drawer).toBeVisible();
    await expect
      .poll(async () => {
        const box = await drawer.boundingBox();
        return box ? { x: box.x, right: box.x + box.width } : null;
      })
      .toEqual(expect.objectContaining({ x: expect.any(Number), right: expect.any(Number) }));
    const box = await drawer.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(391);
  });

  test("all ten skins keep radius seeds, CJK fonts, dark stability, portal scope and contrast", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(
      page,
      "/settings/appearance",
      page.getByTestId("ui-skin-select-trigger"),
    );
    const checkedSwitch = page.getByRole("switch").first();
    await expect(checkedSwitch).toBeVisible();
    if ((await checkedSwitch.getAttribute("aria-checked")) !== "true") {
      await checkedSwitch.click();
    }
    await expect(checkedSwitch).toHaveAttribute("aria-checked", "true");

    for (const skin of SKINS) {
      await selectSkin(page, skin);
      const skinId = await page.locator("[data-skin]").first().getAttribute("data-skin");
      expect(skinId).toBe(skin);
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-skin"))).toBe(false);

      for (const theme of ["light", "dark"] as const) {
        await setColorScheme(page, theme === "dark");
        expect(
          await page.evaluate(() => document.documentElement.classList.contains("dark")),
          `${skin}/${theme} dark class was stolen back`,
        ).toBe(theme === "dark");

        const metrics = await page.evaluate(() => {
          const subtree = document.querySelector("[data-skin]");
          const button = subtree?.querySelector('[data-control-ui="button"][data-slot="root"]');
          const style = button ? getComputedStyle(button) : null;
          const probe = document.createElement("div");
          probe.style.position = "fixed";
          probe.style.opacity = "0";
          subtree?.appendChild(probe);
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          // Rasterise any CSS color (oklch/color-mix inclusive) to true sRGB pixels.
          const normalize = (value: string): string => {
            if (!ctx) return value;
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = value;
            ctx.fillRect(0, 0, 1, 1);
            const pixel = ctx.getImageData(0, 0, 1, 1).data;
            return `rgba(${pixel[0]}, ${pixel[1]}, ${pixel[2]}, ${(pixel[3] ?? 255) / 255})`;
          };
          const read = (
            bg: string,
            fg: string,
          ): { name: string; bg: string; fg: string; rawBg: string; rawFg: string } => {
            probe.style.backgroundColor = `var(${bg})`;
            probe.style.color = `var(${fg})`;
            const computed = getComputedStyle(probe);
            return {
              name: `${fg} on ${bg}`,
              bg: normalize(computed.backgroundColor),
              fg: normalize(computed.color),
              rawBg: computed.backgroundColor,
              rawFg: computed.color,
            };
          };
          const switchRoot = subtree?.querySelector(
            '[data-control-ui="switch"][data-slot="root"][data-checked]',
          );
          const switchThumb = switchRoot?.querySelector('[data-slot="thumb"]');
          const switchPair =
            switchRoot && switchThumb
              ? {
                  bg: normalize(getComputedStyle(switchRoot).backgroundColor),
                  fg: normalize(getComputedStyle(switchThumb).backgroundColor),
                }
              : null;
          const pairs = [
            read("--background", "--foreground"),
            read("--card", "--card-foreground"),
            read("--popover", "--popover-foreground"),
            read("--muted", "--muted-foreground"),
            read("--background", "--muted-foreground"),
            read("--primary", "--primary-foreground"),
            // text-primary (e.g. selected check) drawn directly on surfaces.
            read("--background", "--primary"),
            read("--card", "--primary"),
            // Semantic destructive solid fill vs text-on-surface contrast.
            read("--destructive", "--destructive-foreground"),
            read("--background", "--destructive-text"),
            read("--card", "--destructive-text"),
          ];
          probe.remove();
          return {
            radius: style?.borderTopLeftRadius ?? null,
            fontFamily: style?.fontFamily ?? null,
            pairs,
            switchPair,
          };
        });

        expect(metrics.fontFamily, `${skin}/${theme} font stack`).toContain("PingFang SC");
        expect(metrics.fontFamily, `${skin}/${theme} font stack`).toContain("Noto Sans SC");
        expect(metrics.radius, `${skin}/${theme} button radius`).not.toBeNull();
        const radiusPx = Number.parseFloat(metrics.radius ?? "0");
        if (ZERO_RADIUS_SKINS.has(skin)) {
          expect(radiusPx, `${skin}/${theme} radius ${metrics.radius}`).toBeLessThanOrEqual(4);
        } else {
          expect(
            (radiusPx >= 2 && radiusPx <= 16) || radiusPx >= 9999,
            `${skin}/${theme} radius ${metrics.radius} looks inflated`,
          ).toBe(true);
        }

        if (theme === "dark") {
          expect(
            metrics.switchPair,
            `${skin}/dark checked switch pair missing`,
          ).not.toBeNull();
          const thumb = parseRgb(metrics.switchPair!.fg);
          const track = parseRgb(metrics.switchPair!.bg);
          expect(thumb, `${skin}/dark unparseable switch thumb color`).not.toBeNull();
          expect(track, `${skin}/dark unparseable switch track color`).not.toBeNull();
          expect(
            contrastRatio(thumb!, track!),
            `${skin}/dark checked switch thumb vs track`,
          ).toBeGreaterThanOrEqual(3);
        }

        for (const pair of metrics.pairs) {
          const fg = parseRgb(pair.fg);
          const bg = parseRgb(pair.bg);
          expect(fg, `${skin}/${theme} [${pair.name}] unparseable fg ${pair.fg} (raw=${pair.rawFg})`).not.toBeNull();
          expect(bg, `${skin}/${theme} [${pair.name}] unparseable bg ${pair.bg} (raw=${pair.rawBg})`).not.toBeNull();
          expect(
            contrastRatio(fg!, bg!),
            `${skin}/${theme} [${pair.name}] contrast ${pair.fg} on ${pair.bg} (rawFg=${pair.rawFg}, rawBg=${pair.rawBg})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }

      await setColorScheme(page, false);
      await openCommandPalette(page, MOD_KEY);
      await expect.poll(async () => (await visibleOverlays(page)).length).toBeGreaterThan(0);
      const portalSkin = await visibleOverlays(page);
      expect(portalSkin[0]!.skin, `${skin} portal skin`).toBe(skin);
      await closeCommandPalette(page);
    }

    await selectSkin(page, "inkade");
  });

  test("zh-CN has no Control UI English leaks and tab middle-click close/reopen works", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("cu-i18n");
    const docA = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `TabAlpha-${suffix}`,
      contentMarkdown: `Alpha ${suffix}`,
    });
    const docB = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `TabBeta-${suffix}`,
      contentMarkdown: `Beta ${suffix}`,
    });
    const docC = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `TabGamma-${suffix}`,
      contentMarkdown: `Gamma ${suffix}`,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/daily", page.locator(".inkade-pm-outliner .ProseMirror"));

    const cmdDialog = await openCommandPalette(page, MOD_KEY);
    await page.keyboard.type("/zzzz-no-match");
    await expect(cmdDialog.getByTestId("command-slash-mode-badge")).toBeVisible();
    await expect(cmdDialog.getByRole("status")).toContainText(/\d+ 条结果/);
    const emptyText = await cmdDialog.innerText();
    for (const word of FORBIDDEN_ENGLISH) {
      expect(emptyText, `English leak "${word}" in command palette`).not.toContain(word);
    }
    await closeCommandPalette(page);

    const quickCapture = quickCaptureTrigger(page);
    await expect(quickCapture).toBeVisible();
    await quickCapture.click();
    const qcDialog = page.getByTestId("quick-capture-dialog");
    await expect(qcDialog).toBeVisible();
    const qcText = await qcDialog.innerText();
    for (const word of FORBIDDEN_ENGLISH) {
      expect(qcText, `English leak "${word}" in quick capture`).not.toContain(word);
    }
    await page.keyboard.press("Escape");
    await expect(qcDialog).toBeHidden();

    // Enable multi-tabs via the personal General section, then close with middle click and reopen.
    const tabsSwitch = page.getByRole("switch", { name: "工作区多标签页" });
    await gotoAndWaitReady(page, "/settings/general", tabsSwitch);
    if (!(await tabsSwitch.isChecked())) {
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/v1/preferences") &&
            res.request().method() === "PATCH" &&
            res.status() === 200,
        ),
        tabsSwitch.click(),
      ]);
    }
    await expect(tabsSwitch).toBeChecked();

    const tabStrip = page.getByTestId("workspace-tab-strip");
    const items = [
      { id: docA.id, title: `TabAlpha-${suffix}` },
      { id: docB.id, title: `TabBeta-${suffix}` },
      { id: docC.id, title: `TabGamma-${suffix}` },
    ];
    for (const [index, item] of items.entries()) {
      await gotoAndWaitReady(
        page,
        `/docs/${item.id}`,
        page.getByRole("heading", { level: 1, name: item.title }),
      );
      // WorkspaceTabStrip intentionally renders only when enableWorkspaceTabs && tabCount > 1.
      if (index > 0) {
        await expect(tabStrip.getByRole("tab", { name: new RegExp(item.title) })).toBeVisible();
      }
    }

    await expect(tabStrip).toBeVisible();
    const tabA = tabStrip.getByRole("tab", { name: new RegExp(`TabAlpha-${suffix}`) });
    await expect(tabA).toBeVisible();
    const box = await tabA.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, { button: "middle" });
    await expect(tabStrip.getByRole("tab", { name: new RegExp(`TabAlpha-${suffix}`) })).toHaveCount(0);

    const reopen = page.getByRole("button", { name: /恢复已关闭标签/ });
    await expect(reopen).toBeVisible();
    const stripBox = await tabStrip.boundingBox();
    const reopenBox = await reopen.boundingBox();
    expect(stripBox).not.toBeNull();
    expect(reopenBox).not.toBeNull();
    // Guard: strip controls must stay inside the 32px strip, not stack under the topbar.
    expect(reopenBox!.y).toBeGreaterThanOrEqual(stripBox!.y - 1);
    expect(reopenBox!.y + reopenBox!.height).toBeLessThanOrEqual(stripBox!.y + stripBox!.height + 1);
    await reopen.click();
    await expect(tabStrip.getByRole("tab", { name: new RegExp(`TabAlpha-${suffix}`) })).toHaveCount(1);
  });

  test("brand accent stays orthogonal to skins and command palette headers span full width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const accentTrigger = page.getByRole("combobox", { name: "品牌强调色" });
    await gotoAndWaitReady(page, "/settings/appearance", accentTrigger);

    const readPrimary = async (): Promise<string> =>
      page.evaluate(() => {
        const subtree = document.querySelector("[data-skin]");
        const probe = document.createElement("div");
        probe.style.position = "fixed";
        probe.style.opacity = "0";
        subtree?.appendChild(probe);
        const read = (token: string): string => {
          probe.style.color = `var(${token})`;
          return getComputedStyle(probe).color;
        };
        const primary = read("--primary");
        const inkade = read("--inkade-accent-primary");
        probe.remove();
        return `${primary}|${inkade}`;
      });

    await selectAccentPreset(page, "墨靛 Indigo");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "indigo");
    await waitForTwoFrames(page);
    for (const skin of ACCENT_INHERITING_SKINS) {
      await selectSkin(page, skin);
      const [indigoPrimary, indigoInkade] = (await readPrimary()).split("|");
      expect(indigoPrimary, `${skin} accent did not follow indigo`).toBe(indigoInkade);
      expect(indigoPrimary, `${skin} primary is not indigo`).toBe("rgb(79, 70, 229)");
    }

    await selectSkin(page, "windows-98");
    const [winPrimary, winInkade] = (await readPrimary()).split("|");
    expect(winPrimary).not.toBe(winInkade);

    await selectSkin(page, "inkade");
    await selectAccentPreset(page, "石墨纯素 Mono");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "mono");

    // SettingsGroup is a single rounded card; rows carry no extra item chrome.
    const groupMetrics = await page.evaluate(() => {
      const group = document.querySelector("section > div.divide-y");
      const item = group?.querySelector('[data-control-ui="item"][data-slot="root"]');
      const gs = group ? getComputedStyle(group) : null;
      const is = item ? getComputedStyle(item) : null;
      return {
        groupBorder: gs?.borderTopWidth ?? null,
        groupRadius: gs?.borderTopLeftRadius ?? null,
        itemBorder: is?.borderTopWidth ?? null,
        itemRadius: is?.borderTopLeftRadius ?? null,
      };
    });
    expect(groupMetrics.groupBorder).toBe("1px");
    expect(Number.parseFloat(groupMetrics.groupRadius ?? "0")).toBeGreaterThan(0);
    expect(groupMetrics.itemBorder).toBe("0px");
    expect(groupMetrics.itemRadius).toBe("0px");

    // Command palette: one header divider across the full content width, no inner
    // input underline, and a bottom fade on the scroll viewport.
    await gotoAndWaitReady(page, "/daily", page.locator(".inkade-pm-outliner .ProseMirror"));
    await openCommandPalette(page, MOD_KEY);
    const paletteMetrics = await page.evaluate(() => {
      const content = document.querySelector('[data-control-ui="dialog"][data-slot="content"]');
      const inputWrapper = content?.querySelector('[data-slot="input-wrapper"]');
      const header = inputWrapper?.parentElement?.parentElement ?? null;
      const blur = content?.querySelector('[data-control-family="progressive-blur"]');
      const scrollRoot = content?.querySelector('[data-control-family="scroll-area"][data-slot="root"]');
      const contentRect = content?.getBoundingClientRect() ?? null;
      const headerRect = header?.getBoundingClientRect() ?? null;
      return {
        headerBorder: header ? getComputedStyle(header).borderBottomWidth : null,
        headerWidth: headerRect?.width ?? 0,
        contentWidth: contentRect?.width ?? 0,
        headerCoversContent: Boolean(
          headerRect &&
            contentRect &&
            headerRect.left <= contentRect.left + 1 &&
            headerRect.right >= contentRect.right - 1,
        ),
        headerInsideContent: header?.closest('[data-slot="content"]') === content,
        inputBorder: inputWrapper ? getComputedStyle(inputWrapper).borderBottomWidth : null,
        hasProgressiveBlur: Boolean(blur),
        scrollFadeSize: scrollRoot
          ? getComputedStyle(scrollRoot).getPropertyValue("--scroll-fade-size").trim()
          : null,
      };
    });
    // One continuous header divider across the whole palette row, no inner break.
    expect(paletteMetrics.headerBorder).toBe("1px");
    // The header row owns the dialog's full width (single unbroken rule, never an inset one):
    // the input row lives inside the palette content and never spawns its own underline.
    expect(paletteMetrics.headerInsideContent).toBe(true);
    expect(paletteMetrics.headerCoversContent).toBe(true);
    expect(paletteMetrics.headerWidth).toBe(paletteMetrics.contentWidth);
    expect(paletteMetrics.inputBorder).toBe("0px");
    expect(paletteMetrics.hasProgressiveBlur).toBe(false);
    expect(paletteMetrics.scrollFadeSize).toBe("1.75rem");
    await closeCommandPalette(page);
  });

  test("visual and geometric parity across settings, right rails, inspector, and toolbars", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("cu-parity");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `CU Parity ${suffix}`,
      contentMarkdown: "# Section One\n\nInitial body.\n\n## Section Two\n\nMore details.\n",
    });
    const docId = doc.id;
    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: `CU Parity Clip ${suffix}`,
      contentMarkdown: "Inbox clip body for MasterListPane parity verification.",
    });

    // 1. Settings vertical & mobile alignment + uniform skin preview cards
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(
      page,
      "/settings/appearance",
      page.getByTestId("ui-skin-select-trigger"),
    );
    await selectSkin(page, "inkade");

    const desktopSettings = await page.evaluate(() => {
      const items = [...document.querySelectorAll<HTMLElement>('[data-control-ui="item"][data-slot="root"]')];
      const verticalViolations: Array<{ title: string; childWidth: number; innerWidth: number; leftDelta: number }> = [];
      for (const item of items) {
        const cs = getComputedStyle(item);
        if (cs.flexDirection !== "column") continue;
        const itemRect = item.getBoundingClientRect();
        const padLeft = Number.parseFloat(cs.paddingLeft) || 0;
        const padRight = Number.parseFloat(cs.paddingRight) || 0;
        const innerWidth = itemRect.width - padLeft - padRight;
        const title = item.querySelector('[data-slot="title"]')?.textContent?.trim() ?? "unknown";
        for (const child of [...item.children] as HTMLElement[]) {
          const rect = child.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const leftDelta = Math.abs(rect.left - itemRect.left - padLeft);
          if (Math.abs(rect.width - innerWidth) > 2 || leftDelta > 2) {
            verticalViolations.push({
              title,
              childWidth: Math.round(rect.width),
              innerWidth: Math.round(innerWidth),
              leftDelta: Math.round(leftDelta),
            });
          }
        }
      }
      const skinTriggerEl = document.querySelector<HTMLElement>('[data-testid="ui-skin-select-trigger"]');
      const skinTriggerHeight = skinTriggerEl
        ? Math.round(skinTriggerEl.getBoundingClientRect().height)
        : 0;
      return { verticalViolations, skinTriggerHeight };
    });
    expect(desktopSettings.verticalViolations).toEqual([]);
    expect(desktopSettings.skinTriggerHeight).toBeGreaterThanOrEqual(24);
    expect(desktopSettings.skinTriggerHeight).toBeLessThanOrEqual(36);

    await page.setViewportSize({ width: 390, height: 844 });
    // Settings hides the bottom MobileNavChrome (mirroring hidden desktop sidebar/topbar)
    await expect(page.locator('nav[aria-label="移动端底部导航"]')).toBeHidden();
    await expect(page.getByRole("button", { name: "打开导航菜单" })).toBeVisible();
    await waitForTwoFrames(page);
    const mobileSettings = await page.evaluate(() => {
      const items = [...document.querySelectorAll<HTMLElement>('[data-control-ui="item"][data-slot="root"]')];
      return items.map((item) => {
        const cs = getComputedStyle(item);
        const itemRect = item.getBoundingClientRect();
        const padLeft = Number.parseFloat(cs.paddingLeft) || 0;
        const content = item.querySelector<HTMLElement>('[data-slot="content"]');
        const actions = item.querySelector<HTMLElement>('[data-slot="actions"]');
        return {
          alignItems: cs.alignItems,
          contentOffsetDiff: content
            ? Math.abs(content.getBoundingClientRect().left - itemRect.left - padLeft)
            : 0,
          actionsOffsetDiff: actions
            ? Math.abs(actions.getBoundingClientRect().left - itemRect.left - padLeft)
            : 0,
        };
      });
    });
    expect(mobileSettings.length).toBeGreaterThan(0);
    for (const row of mobileSettings) {
      expect(row.alignItems).toBe("stretch");
      expect(row.contentOffsetDiff).toBeLessThanOrEqual(2);
      expect(row.actionsOffsetDiff).toBeLessThanOrEqual(2);
    }

    // 2. Single 1px dividers, dark surface hierarchy, Inspector underline tabs & Timeline
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, `/docs/${docId}`, page.getByTestId("document-header"));
    await setColorScheme(page, true);

    const surfaceCheck = await page.evaluate(() => {
      const subtree = document.querySelector<HTMLElement>("[data-skin]");
      const probe = document.createElement("div");
      probe.style.position = "fixed";
      probe.style.opacity = "0";
      subtree?.appendChild(probe);
      const readColor = (token: string): string => {
        probe.style.backgroundColor = `var(${token})`;
        return getComputedStyle(probe).backgroundColor;
      };
      const bg = readColor("--background");
      const sidebar = readColor("--sidebar");
      probe.remove();
      return { bg, sidebar };
    });
    expect(surfaceCheck.bg).not.toBe(surfaceCheck.sidebar);

    await page.getByRole("button", { name: "文档大纲" }).click();
    const rightRail = page.locator('aside[data-slot="app-right-rail"]');
    await expect(rightRail).toBeVisible();
    const tocMetrics = await rightRail.evaluate((aside) => {
      const handle = aside.previousElementSibling as HTMLElement | null;
      return {
        asideBorderLeft: getComputedStyle(aside).borderLeftWidth,
        handleSlot: handle?.getAttribute("data-slot") ?? null,
        handleWidth: handle ? Math.round(handle.getBoundingClientRect().width) : 0,
      };
    });
    expect(tocMetrics.asideBorderLeft).toBe("0px");
    expect(tocMetrics.handleSlot).toBe("resize-handle");
    expect(tocMetrics.handleWidth).toBe(1);

    await page.keyboard.press(`${MOD_KEY}+.`);
    const inspector = page.locator('[data-slot="app-inspector"]');
    await expect(inspector).toBeVisible();
    const tabsMetrics = await inspector.evaluate((el) => {
      const list = el.querySelector<HTMLElement>('[data-control-family="tabs"][data-slot="list"]');
      const indicator = list?.querySelector<HTMLElement>('[data-slot="indicator"]');
      const ls = list ? getComputedStyle(list) : null;
      const is = indicator ? getComputedStyle(indicator) : null;
      return {
        variant: list?.getAttribute("data-inkade-tabs-variant") ?? null,
        listShadow: ls?.boxShadow ?? null,
        listRadius: ls?.borderTopLeftRadius ?? null,
        indicatorHeight: is ? Math.round(indicator!.getBoundingClientRect().height) : 0,
      };
    });
    expect(tabsMetrics.variant).toBe("underline");
    expect(tabsMetrics.listShadow).toBe("none");
    expect(tabsMetrics.listRadius).toBe("0px");
    expect(tabsMetrics.indicatorHeight).toBe(2);

    await inspector.locator('[data-inspector-tab="activity"]').click();
    const timeline = inspector.locator('[data-control-family="timeline"][data-slot="root"]');
    await expect(timeline).toBeVisible();
    const timelineMetrics = await timeline.evaluate((el) => {
      const indicator = el.querySelector<HTMLElement>('[data-slot="indicator"]');
      const svg = indicator?.querySelector("svg");
      return {
        indicatorWidth: indicator ? Math.round(indicator.getBoundingClientRect().width) : 0,
        hasSvg: Boolean(svg),
      };
    });
    expect(timelineMetrics.indicatorWidth).toBeGreaterThanOrEqual(12);
    expect(timelineMetrics.hasSvg).toBe(true);

    // 3. MasterListPane single 1px divider on the library split preview and /inbox
    // Full-width list mode owns no master pane; `?doc=` opens the split master-detail shell.
    for (const route of [`/library?view=list&doc=${docId}`, "/inbox?tab=clips"] as const) {
      const pane = page.locator('[data-slot="master-list-pane"]').first();
      await gotoAndWaitReady(page, route, pane);
      const borderRight = await pane.evaluate((el) => getComputedStyle(el).borderRightWidth);
      expect(borderRight, `duplicate border-r on ${route}`).toBe("0px");
    }

    // 4. Library toolbar control height & radius harmony + SelectPopup concentric radius
    await gotoAndWaitReady(
      page,
      "/library?view=grid",
      page.locator('main [data-slot="segmented-control"]').first(),
    );
    await page.getByTestId("view-display-trigger").click();
    const sortTrigger = page
      .locator('[data-testid="view-display-sort"] [data-control-ui="select"][data-slot="trigger"]')
      .first();
    await expect(sortTrigger).toBeVisible();
    const toolbarMetrics = await page.evaluate(() => {
      const input = document.querySelector<HTMLElement>('main [data-control-family="field"][data-slot="root"], main [data-control-ui="input"][data-slot="root"]');
      const seg = document.querySelector<HTMLElement>('main [data-slot="segmented-control"]');
      const segIndicator = seg?.querySelector<HTMLElement>('[data-slot="segmented-control-indicator"]');
      const selectTrigger = document.querySelector<HTMLElement>(
        '[data-testid="view-display-sort"] [data-control-ui="select"][data-slot="trigger"]',
      );
      const heights = [input, seg, selectTrigger]
        .filter((el): el is HTMLElement => Boolean(el))
        .map((el) => Math.round(el.getBoundingClientRect().height));
      return {
        heights,
        segRadius: seg ? Number.parseFloat(getComputedStyle(seg).borderTopLeftRadius) : 0,
        segInnerRadius: segIndicator
          ? Number.parseFloat(getComputedStyle(segIndicator).borderTopLeftRadius)
          : 0,
      };
    });
    expect(toolbarMetrics.heights.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...toolbarMetrics.heights) - Math.min(...toolbarMetrics.heights)).toBeLessThanOrEqual(1);
    expect(toolbarMetrics.segRadius).toBeGreaterThanOrEqual(5);
    expect(toolbarMetrics.segInnerRadius).toBeGreaterThanOrEqual(3);

    await sortTrigger.click();
    const selectPopup = page.locator('[data-control-ui="select"][data-slot="content"]').first();
    await expect(selectPopup).toBeVisible();
    const popupRadius = await selectPopup.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).borderTopLeftRadius),
    );
    expect(popupRadius).toBeGreaterThanOrEqual(8);
    expect(popupRadius).toBeLessThanOrEqual(14);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // 5. QuickCapture preserves CU Dialog data-slot="content"
    await quickCaptureTrigger(page).click();
    await expect(
      page.locator('[data-testid="quick-capture-dialog"][data-control-ui="dialog"][data-slot="content"]'),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await setColorScheme(page, false);
  });

  test("hover-preview skin dropdown, centered PresentationModal, form drawer spacing, and border/60 dividers", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("cu-wave2");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `CU Presentation ${suffix}`,
      contentMarkdown: "# Slide One\n\nBody paragraph.\n\n# Slide Two\n\nSecond section.\n",
    });
    const docId = doc.id;

    // 1. Skin dropdown hover preview + Escape revert + click commit persistence
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(
      page,
      "/settings/appearance",
      page.getByTestId("ui-skin-select-trigger"),
    );
    await selectSkin(page, "inkade");

    const trigger = page.getByTestId("ui-skin-select-trigger");
    await trigger.click();
    const popup = page.getByTestId("ui-skin-select-popup");
    await expect(popup).toBeVisible();

    const sketchOpt = popup.locator('[data-skin-option="sketch"]');
    await sketchOpt.scrollIntoViewIfNeeded();
    await sketchOpt.hover();
    await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", "sketch");
    await expect(page.getByTestId("ui-skin-preview-badge")).toBeVisible();

    const storedBeforeCommit = await page.evaluate(() => {
      const raw = window.localStorage.getItem("inkade:preferences:v1");
      return raw ? (JSON.parse(raw) as { state?: { uiSkinId?: string } }).state?.uiSkinId : null;
    });
    expect(storedBeforeCommit).toBe("inkade");

    const xpOpt = popup.locator('[data-skin-option="xp"]');
    await xpOpt.scrollIntoViewIfNeeded();
    await xpOpt.hover();
    await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", "xp");

    // Closing with Escape reverts live preview back to persisted inkade without committing
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();
    await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", "inkade");
    await expect(page.getByTestId("ui-skin-preview-badge")).toHaveCount(0);

    // Explicit click commits and survives reload
    await selectSkin(page, "sketch");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", "sketch");
    await waitForVisualSettle(page);
    await selectSkin(page, "inkade");

    // 2. PresentationModal vertical centering & fullscreen coverage + divider parity
    await gotoAndWaitReady(page, `/docs/${docId}`, page.getByTestId("document-header"));

    const dividerParity = await page.evaluate(() => {
      const header = document.querySelector("header");
      const handle = document.querySelector<HTMLElement>('[data-slot="resize-handle"]');
      const boundary = document.querySelector<HTMLElement>('[data-skin="inkade"]');
      const kbd = document.querySelector<HTMLElement>('[data-control-ui="kbd"]');
      const boundaryCs = boundary ? getComputedStyle(boundary) : null;
      return {
        headerBorderBottom: header ? getComputedStyle(header).borderBottomColor : null,
        handleBg: handle ? getComputedStyle(handle).backgroundColor : null,
        mutedFg: boundaryCs?.getPropertyValue("--muted-foreground").trim() ?? "",
        fg: boundaryCs?.getPropertyValue("--foreground").trim() ?? "",
        kbdColor: kbd ? getComputedStyle(kbd).color : null,
      };
    });
    expect(dividerParity.headerBorderBottom).not.toBeNull();
    expect(dividerParity.handleBg).toBe(dividerParity.headerBorderBottom);
    // Regression guard against CSS variable cycle (--scale-neutral-seed <-> --muted-foreground)
    expect(dividerParity.mutedFg.length).toBeGreaterThan(0);
    expect(dividerParity.mutedFg).not.toBe(dividerParity.fg);
    expect(dividerParity.kbdColor).not.toBeNull();
    expect(dividerParity.kbdColor).not.toBe("rgba(0, 0, 0, 0)");

    await page.getByRole("button", { name: "更多文档操作" }).click();
    await page.getByTestId("document-presentation-btn").click();
    const presentationModal = page.getByTestId("presentation-modal");
    await expect(presentationModal).toBeVisible();

    const centeredMetrics = await presentationModal.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const progress = el.querySelector<HTMLElement>('[data-testid="presentation-progress"]');
      const progressRect = progress?.getBoundingClientRect();
      return {
        top: rect.top,
        bottomGap: window.innerHeight - rect.bottom,
        progressBottom: progressRect?.bottom ?? 0,
        vh: window.innerHeight,
      };
    });
    expect(Math.abs(centeredMetrics.top - centeredMetrics.bottomGap)).toBeLessThanOrEqual(4);
    expect(centeredMetrics.progressBottom).toBeLessThanOrEqual(centeredMetrics.vh);

    await page.getByTestId("presentation-toggle-fullscreen").click();
    await expect(presentationModal).toHaveAttribute("data-fullscreen", "true");
    await expect
      .poll(async () => (await presentationModal.boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(1438);
    const fullscreenRect = await presentationModal.boundingBox();
    expect(fullscreenRect).not.toBeNull();
    expect(fullscreenRect!.y).toBeLessThanOrEqual(1);
    expect(fullscreenRect!.width).toBeGreaterThanOrEqual(1438);
    expect(fullscreenRect!.height).toBeGreaterThanOrEqual(898);
    await page.getByTestId("presentation-close").click();

    // 3. QuickCapture form drawer body/footer separation >= 12px
    const quickCaptureTriggerButton = quickCaptureTrigger(page);
    await gotoAndWaitReady(page, "/library", quickCaptureTriggerButton);
    await quickCaptureTriggerButton.click();
    const captureDialog = page.locator('[data-testid="quick-capture-dialog"][data-slot="content"]');
    await expect(captureDialog).toBeVisible();
    const submitBtn = captureDialog.locator('button[type="submit"]');
    await expect(submitBtn).toBeVisible();
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();
    await expect(
      captureDialog.locator('[data-slot="form-message"], [role="alert"], [data-slot="error"]').first(),
    ).toBeVisible();
    await waitForTwoFrames(page);
    const formGap = await captureDialog.evaluate((el) => {
      const body = el.querySelector<HTMLElement>('[data-slot="body"]');
      const footer = el.querySelector<HTMLElement>('[data-slot="footer"]');
      const lastBodyChild = body?.lastElementChild as HTMLElement | null;
      if (!lastBodyChild || !footer) return -1;
      return Math.round(footer.getBoundingClientRect().top - lastBodyChild.getBoundingClientRect().bottom);
    });
    expect(formGap).toBeGreaterThanOrEqual(12);
    await page.keyboard.press("Escape");
  });

  test("icon pack engine links auto mode to skins, supports live hover preview, manual override, and persists across reload", async ({
    page,
  }) => {
    await gotoAndWaitReady(page, "/settings/appearance", page.getByTestId("icon-pack-select-trigger"));

    const boundary = page.locator("[data-skin]").first();
    const iconTrigger = page.getByTestId("icon-pack-select-trigger");
    await expect(boundary).toHaveAttribute("data-skin", "inkade");
    await expect(boundary).toHaveAttribute("data-icon-pack", "solar-linear");
    await expect(iconTrigger.locator("svg.inkade-icon--solar-linear").first()).toBeVisible();

    // 1. Auto mode tracks skin switches: linear -> lucide, windows-98 -> pixel
    await selectSkin(page, "linear");
    await expect(boundary).toHaveAttribute("data-skin", "linear");
    await expect(boundary).toHaveAttribute("data-icon-pack", "lucide");
    await expect(iconTrigger.locator("svg.inkade-icon--lucide").first()).toBeVisible();

    await selectSkin(page, "windows-98");
    await expect(boundary).toHaveAttribute("data-skin", "windows-98");
    await expect(boundary).toHaveAttribute("data-icon-pack", "pixel");
    await expect(
      iconTrigger.locator('svg.inkade-icon--pixel[shape-rendering="crispEdges"]').first(),
    ).toBeVisible();

    // 2. Open icon pack dropdown, hover to preview Phosphor live, then lock Solar Duotone explicitly
    await iconTrigger.click();
    const iconPopup = page.getByTestId("icon-pack-select-popup");
    await expect(iconPopup).toBeVisible();

    await iconPopup.locator('[data-icon-pack-option="phosphor"]').hover();
    await expect(page.getByTestId("icon-pack-preview-badge")).toBeVisible();
    await expect(boundary).toHaveAttribute("data-icon-pack", "phosphor");
    await expect(page.locator("main svg.inkade-icon--phosphor").first()).toBeVisible();

    await iconPopup.locator('[data-icon-pack-option="solar-duotone"]').click();
    await expect(iconPopup).toBeHidden();
    await expect(boundary).toHaveAttribute("data-icon-pack", "solar-duotone");
    await expect(page.locator("main svg.inkade-icon--solar-duotone").first()).toBeVisible();

    // 3. Reload persists manual override even while windows-98 skin is active
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(iconTrigger).toBeVisible();
    await expect(boundary).toHaveAttribute("data-skin", "windows-98");
    await expect(boundary).toHaveAttribute("data-icon-pack", "solar-duotone");
    await expect(page.locator("main svg.inkade-icon--solar-duotone").first()).toBeVisible();

    // 4. Restore auto + inkade default
    await iconTrigger.click();
    await page.getByTestId("icon-pack-select-popup").locator('[data-icon-pack-option="auto"]').click();
    await expect(boundary).toHaveAttribute("data-icon-pack", "pixel");
    await selectSkin(page, "inkade");
    await expect(boundary).toHaveAttribute("data-icon-pack", "solar-linear");
  });

  test("multi-skin computed --pill-radius and Badge heights stay aligned (inkade 18/20/24, xp/windows-98 sm 16)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(
      page,
      "/settings/appearance",
      page.getByTestId("ui-skin-select-trigger"),
    );

    const expectations: ReadonlyArray<
      readonly [typeof SKINS[number], number, readonly [number, number, number]]
    > = [
      ["inkade", 10, [18, 20, 24]],
      ["cuicui", 9999, [18, 20, 24]],
      ["linear", 9999, [18, 20, 24]],
      ["mastra", 7, [18, 20, 24]],
      ["sketch", 4, [18, 20, 24]],
      ["xp", 2, [16, 20, 24]],
      ["windows-98", 0, [16, 20, 24]],
      ["rig", 0, [18, 20, 24]],
    ];

    for (const [skin, expectedPillRadius, [smH, defaultH, lgH]] of expectations) {
      await selectSkin(page, skin);
      const measured = await page.evaluate(() => {
        const boundary = document.querySelector<HTMLElement>("[data-skin]");
        if (!boundary) return null;
        const probe = document.createElement("div");
        probe.style.position = "fixed";
        probe.style.opacity = "0";
        probe.style.pointerEvents = "none";
        const mkBadge = (size: string, cuSize: string) => {
          const el = document.createElement("span");
          el.style.display = "inline-flex";
          el.style.boxSizing = "border-box";
          el.setAttribute("data-control-family", "badge");
          el.setAttribute("data-slot", "root");
          el.setAttribute("data-variant", "default");
          el.setAttribute("data-color", "blue");
          el.setAttribute("data-size", cuSize);
          el.setAttribute("data-inkade-size", size);
          el.textContent = "Tag";
          return el;
        };
        const sm = mkBadge("sm", "sm");
        const def = mkBadge("default", "md");
        const lg = mkBadge("lg", "md");
        const pillProbe = document.createElement("span");
        pillProbe.style.borderRadius = "var(--pill-radius)";
        probe.append(sm, def, lg, pillProbe);
        boundary.appendChild(probe);
        const result = {
          pillRadius: Number.parseFloat(getComputedStyle(pillProbe).borderTopLeftRadius),
          smH: Math.round(sm.getBoundingClientRect().height),
          defaultH: Math.round(def.getBoundingClientRect().height),
          lgH: Math.round(lg.getBoundingClientRect().height),
          smBorderColor: getComputedStyle(sm).borderTopColor,
        };
        probe.remove();
        return result;
      });
      expect(measured, `${skin} probe failed`).not.toBeNull();
      expect(measured!.pillRadius, `${skin} --pill-radius`).toBeCloseTo(expectedPillRadius, 1);
      expect([measured!.smH, measured!.defaultH, measured!.lgH], `${skin} badge heights`).toEqual([
        smH,
        defaultH,
        lgH,
      ]);
      expect(measured!.smBorderColor, `${skin} badge rim must not be transparent`).not.toBe(
        "rgba(0, 0, 0, 0)",
      );
    }
    await selectSkin(page, "inkade");
  });
});
