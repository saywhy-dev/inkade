import { apiJson, expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";

const SKINS = [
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
] as const;

const ACCENT_INHERITING_SKINS = [
  "inkade",
  "refined",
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

async function openCommandPalette(page: import("@playwright/test").Page): Promise<void> {
  await page.keyboard.press(`${MOD_KEY}+K`);
  await expect(
    page.locator('[data-control-ui="dialog"][data-slot="content"]').first(),
  ).toBeVisible();
}

async function closeCommandPalette(page: import("@playwright/test").Page): Promise<void> {
  await page.keyboard.press("Escape");
}

async function chooseSkin(page: import("@playwright/test").Page, skin: string): Promise<void> {
  const trigger = page.getByTestId("ui-skin-select-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const popup = page.getByTestId("ui-skin-select-popup");
  await expect(popup).toBeVisible();
  const option = popup.locator(`[data-skin-option="${skin}"]`);
  await option.scrollIntoViewIfNeeded();
  await option.click();
  await expect(popup).toBeHidden();
  await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", skin);
}

test.describe("Control UI real-browser acceptance", () => {
  test("routes render with zero console/asset errors and zero horizontal overflow", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("cu-accept");
    const doc = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `CU Acceptance ${suffix}`,
          contentMarkdown: "# Acceptance\n\nBody for Control UI probes.\n",
        },
      },
    );
    expect(doc.status).toBe(201);
    const docId = doc.body.document.id;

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
      "/threads",
      "/graph",
      "/settings/appearance",
      "/settings/tokens",
      "/settings/backup",
      "/connect-ai",
    ] as const;

    for (const route of routes) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(500);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(1);
    }

    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      for (const route of ["/daily", `/docs/${docId}`, "/library", "/inbox"] as const) {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(450);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, `overflow at ${viewport.width}x${viewport.height} on ${route}`).toBeLessThanOrEqual(1);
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
    await page.goto("/daily", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);

    const assertOverlays = async (label: string, expectedSkin: string): Promise<void> => {
      const overlays = await visibleOverlays(page);
      expect(overlays.length, `${label} produced no visible overlay`).toBeGreaterThan(0);
      for (const overlay of overlays) {
        expect(overlay.inViewport, `${label} overlay escaped the viewport`).toBe(true);
        expect(overlay.zIndex, `${label} overlay z-index`).toBeGreaterThanOrEqual(70);
        expect(overlay.skin, `${label} overlay skin scope`).toBe(expectedSkin);
      }
    };

    await openCommandPalette(page);
    await assertOverlays("command-palette", "inkade");
    await closeCommandPalette(page);

    const workspaceMenu = page.getByRole("button", { name: /工作区菜单/ }).first();
    if (await workspaceMenu.isVisible().catch(() => false)) {
      await workspaceMenu.click();
      await page.waitForTimeout(350);
      await assertOverlays("workspace-menu", "inkade");
      await page.keyboard.press("Escape");
    }

    await page.goto("/graph", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const combobox = page.getByRole("combobox").first();
    await combobox.click();
    await page.waitForTimeout(400);
    await assertOverlays("graph-select", "inkade");
    await page.keyboard.press("Escape");

    await page.goto("/settings/tokens", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    const createButton = page.getByRole("button", { name: /创建|新建/ }).first();
    if (await createButton.isVisible().catch(() => false)) {
      await createButton.click();
      await page.waitForTimeout(450);
      await assertOverlays("tokens-dialog", "inkade");
      await page.keyboard.press("Escape");
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/daily", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    const navTrigger = page.getByRole("button", { name: /打开导航菜单/ }).first();
    if (await navTrigger.isVisible().catch(() => false)) {
      await navTrigger.click();
      await page.waitForTimeout(450);
      const drawer = page.getByRole("dialog", { name: /导航菜单/ });
      await expect(drawer).toBeVisible();
      const box = await drawer.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(391);
    }
  });

  test("all ten skins keep radius seeds, CJK fonts, dark stability, portal scope and contrast", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/appearance", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const checkedSwitch = page.getByRole("switch").first();
    if ((await checkedSwitch.getAttribute("aria-checked")) !== "true") {
      await checkedSwitch.click();
    }

    for (const skin of SKINS) {
      await chooseSkin(page, skin);
      const skinId = await page.locator("[data-skin]").first().getAttribute("data-skin");
      expect(skinId).toBe(skin);
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-skin"))).toBe(false);

      for (const theme of ["light", "dark"] as const) {
        await page.evaluate(
          (next) => document.documentElement.classList.toggle("dark", next === "dark"),
          theme,
        );
        await page.waitForTimeout(250);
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
          const read = (bg: string, fg: string): { bg: string; fg: string } => {
            probe.style.backgroundColor = `var(${bg})`;
            probe.style.color = `var(${fg})`;
            const computed = getComputedStyle(probe);
            return { bg: normalize(computed.backgroundColor), fg: normalize(computed.color) };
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

        if (theme === "dark" && metrics.switchPair) {
          const thumb = parseRgb(metrics.switchPair.fg);
          const track = parseRgb(metrics.switchPair.bg);
          expect(thumb).not.toBeNull();
          expect(track).not.toBeNull();
          expect(
            contrastRatio(thumb!, track!),
            `${skin}/dark checked switch thumb vs track`,
          ).toBeGreaterThanOrEqual(3);
        }

        for (const pair of metrics.pairs) {
          const fg = parseRgb(pair.fg);
          const bg = parseRgb(pair.bg);
          if (!fg || !bg) continue;
          expect(
            contrastRatio(fg, bg),
            `${skin}/${theme} contrast ${pair.fg} on ${pair.bg}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }

      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      await openCommandPalette(page);
      await page.waitForTimeout(500);
      const portalSkin = await visibleOverlays(page);
      expect(portalSkin.length).toBeGreaterThan(0);
      expect(portalSkin[0]!.skin, `${skin} portal skin`).toBe(skin);
      await closeCommandPalette(page);
    }

    await chooseSkin(page, "inkade");
  });

  test("zh-CN has no Control UI English leaks and tab middle-click close/reopen works", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("cu-i18n");
    const docA = await apiJson<{ document: { id: string } }>(request, "POST", "/api/v1/documents", {
      data: {
        spaceId: "spc_research",
        kind: "article",
        title: `TabAlpha-${suffix}`,
        contentMarkdown: `Alpha ${suffix}`,
      },
    });
    const docB = await apiJson<{ document: { id: string } }>(request, "POST", "/api/v1/documents", {
      data: {
        spaceId: "spc_research",
        kind: "article",
        title: `TabBeta-${suffix}`,
        contentMarkdown: `Beta ${suffix}`,
      },
    });
    const docC = await apiJson<{ document: { id: string } }>(request, "POST", "/api/v1/documents", {
      data: {
        spaceId: "spc_research",
        kind: "article",
        title: `TabGamma-${suffix}`,
        contentMarkdown: `Gamma ${suffix}`,
      },
    });
    expect(docA.status).toBe(201);
    expect(docB.status).toBe(201);
    expect(docC.status).toBe(201);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);

    await openCommandPalette(page);
    await page.keyboard.type("zzzz-no-match");
    await page.waitForTimeout(500);
    const emptyText = await page
      .locator('[data-control-ui="dialog"][data-slot="content"]')
      .first()
      .innerText();
    for (const word of FORBIDDEN_ENGLISH) {
      expect(emptyText, `English leak "${word}" in command palette`).not.toContain(word);
    }
    await closeCommandPalette(page);

    const quickCapture = page.getByRole("button", { name: /快速记录/ }).first();
    if (await quickCapture.isVisible().catch(() => false)) {
      await quickCapture.click();
      await page.waitForTimeout(500);
      const dialog = page.getByRole("dialog").first();
      const text = await dialog.innerText();
      for (const word of FORBIDDEN_ENGLISH) {
        expect(text, `English leak "${word}" in quick capture`).not.toContain(word);
      }
      await page.keyboard.press("Escape");
    }

    // Enable multi-tabs via settings, then close with middle click and reopen.
    await page.goto("/settings/appearance", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    const tabsSwitch = page.getByRole("switch", { name: "工作区多标签页" });
    await expect(tabsSwitch).toBeVisible();
    if (!(await tabsSwitch.isChecked())) await tabsSwitch.click();

    await page.goto(`/docs/${docA.body.document.id}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    await page.goto(`/docs/${docB.body.document.id}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    await page.goto(`/docs/${docC.body.document.id}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);

    const tabStrip = page.getByTestId("workspace-tab-strip");
    await expect(tabStrip).toBeVisible();
    const tabA = tabStrip.getByRole("tab", { name: new RegExp(`TabAlpha-${suffix}`) });
    await expect(tabA).toBeVisible();
    const box = await tabA.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, { button: "middle" });
    await page.waitForTimeout(500);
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
    await page.waitForTimeout(500);
    await expect(tabStrip.getByRole("tab", { name: new RegExp(`TabAlpha-${suffix}`) })).toHaveCount(1);
  });

  test("brand accent stays orthogonal to skins and command palette headers span full width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/appearance", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);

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

    await page.getByRole("radio", { name: /墨靛|Indigo/ }).click();
    await page.waitForTimeout(250);
    for (const skin of ACCENT_INHERITING_SKINS) {
      await chooseSkin(page, skin);
      const [indigoPrimary, indigoInkade] = (await readPrimary()).split("|");
      expect(indigoPrimary, `${skin} accent did not follow indigo`).toBe(indigoInkade);
      expect(indigoPrimary, `${skin} primary is not indigo`).toBe("rgb(79, 70, 229)");
    }

    await chooseSkin(page, "windows-98");
    const [winPrimary, winInkade] = (await readPrimary()).split("|");
    expect(winPrimary).not.toBe(winInkade);

    await chooseSkin(page, "inkade");
    await page.getByRole("radio", { name: /石墨纯素|Mono/ }).click();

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
    await page.goto("/daily", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(600);
    await openCommandPalette(page);
    await page.waitForTimeout(400);
    const paletteMetrics = await page.evaluate(() => {
      const content = document.querySelector('[data-control-ui="dialog"][data-slot="content"]');
      const inputWrapper = content?.querySelector('[data-slot="input-wrapper"]');
      const header = inputWrapper?.parentElement?.parentElement ?? null;
      const blur = content?.querySelector('[data-control-family="progressive-blur"]');
      const scrollRoot = content?.querySelector('[data-control-family="scroll-area"][data-slot="root"]');
      return {
        headerBorder: header ? getComputedStyle(header).borderBottomWidth : null,
        headerWidth: header?.getBoundingClientRect().width ?? 0,
        contentWidth: content?.getBoundingClientRect().width ?? 0,
        inputBorder: inputWrapper ? getComputedStyle(inputWrapper).borderBottomWidth : null,
        hasProgressiveBlur: Boolean(blur),
        scrollFadeSize: scrollRoot
          ? getComputedStyle(scrollRoot).getPropertyValue("--scroll-fade-size").trim()
          : null,
      };
    });
    // One continuous header divider across the whole palette row, no inner break.
    expect(paletteMetrics.headerBorder).toBe("1px");
    expect(paletteMetrics.headerWidth).toBe(paletteMetrics.contentWidth);
    expect(paletteMetrics.inputBorder).toBe("0px");
    expect(paletteMetrics.hasProgressiveBlur).toBe(false);
    expect(paletteMetrics.scrollFadeSize).toBe("1.75rem");
    await closeCommandPalette(page);
  });

  test("visual and geometric parity across settings, right rails, inspector, and toolbars", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("cu-parity");
    const doc = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `CU Parity ${suffix}`,
          contentMarkdown: "# Section One\n\nInitial body.\n\n## Section Two\n\nMore details.\n",
        },
      },
    );
    expect(doc.status).toBe(201);
    const docId = doc.body.document.id;

    // 1. Settings vertical & mobile alignment + uniform skin preview cards
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/appearance", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    await chooseSkin(page, "inkade");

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
    await page.waitForTimeout(300);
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
    await page.goto(`/docs/${docId}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(200);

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

    // 3. MasterListPane single 1px divider on /library?view=list and /threads
    for (const route of ["/library?view=list", "/threads"] as const) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(500);
      const borderRight = await page
        .locator('[data-slot="master-list-pane"]')
        .first()
        .evaluate((el) => getComputedStyle(el).borderRightWidth);
      expect(borderRight, `duplicate border-r on ${route}`).toBe("0px");
    }

    // 4. Library toolbar control height & radius harmony + SelectPopup concentric radius
    await page.goto("/library?view=grid", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(600);
    const toolbarMetrics = await page.evaluate(() => {
      const input = document.querySelector<HTMLElement>('main [data-control-family="field"][data-slot="root"], main [data-control-ui="input"][data-slot="root"]');
      const seg = document.querySelector<HTMLElement>('main [data-slot="segmented-control"]');
      const segIndicator = seg?.querySelector<HTMLElement>('[data-slot="segmented-control-indicator"]');
      const selectTrigger = document.querySelector<HTMLElement>('main [data-control-ui="select"][data-slot="trigger"]');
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

    const sortTrigger = page.locator('main [data-control-ui="select"][data-slot="trigger"]').first();
    await sortTrigger.click();
    const selectPopup = page.locator('[data-control-ui="select"][data-slot="content"]').first();
    await expect(selectPopup).toBeVisible();
    const popupRadius = await selectPopup.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).borderTopLeftRadius),
    );
    expect(popupRadius).toBeLessThanOrEqual(9);
    await page.keyboard.press("Escape");

    // 5. QuickCapture preserves CU Dialog data-slot="content"
    await page.getByRole("button", { name: /^快记/ }).first().click();
    await expect(
      page.locator('[data-testid="quick-capture-dialog"][data-control-ui="dialog"][data-slot="content"]'),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  });

  test("hover-preview skin dropdown, centered PresentationModal, form drawer spacing, and border/60 dividers", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("cu-wave2");
    const doc = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `CU Presentation ${suffix}`,
          contentMarkdown: "# Slide One\n\nBody paragraph.\n\n# Slide Two\n\nSecond section.\n",
        },
      },
    );
    expect(doc.status).toBe(201);
    const docId = doc.body.document.id;

    // 1. Skin dropdown hover preview + Escape revert + click commit persistence
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/appearance", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    await chooseSkin(page, "inkade");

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
    await chooseSkin(page, "sketch");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);
    await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", "sketch");
    await chooseSkin(page, "inkade");

    // 2. PresentationModal vertical centering & fullscreen coverage + divider parity
    await page.goto(`/docs/${docId}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(700);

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
    await page.waitForTimeout(260);
    const fullscreenRect = await presentationModal.boundingBox();
    expect(fullscreenRect).not.toBeNull();
    expect(fullscreenRect!.y).toBeLessThanOrEqual(1);
    expect(fullscreenRect!.width).toBeGreaterThanOrEqual(1438);
    expect(fullscreenRect!.height).toBeGreaterThanOrEqual(898);
    await page.getByTestId("presentation-close").click();

    // 3. QuickCapture form drawer body/footer separation >= 12px
    await page.goto("/library", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: /^快记/ }).first().click();
    const captureDialog = page.locator('[data-testid="quick-capture-dialog"][data-slot="content"]');
    await expect(captureDialog).toBeVisible();
    await captureDialog.getByRole("button", { name: /保存到 Inbox/ }).click().catch(() => {});
    await page.waitForTimeout(200);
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
});
