import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Waits for two animation frames so React state commits, CSS custom property cascades,
 * and browser layout/paint settle without arbitrary wall-clock sleeps.
 */
export async function waitForTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
}

/**
 * Waits for web fonts (if supported) and two animation frames after layout/theme updates.
 */
export async function waitForVisualSettle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if ("fonts" in document && document.fonts !== undefined) {
      await document.fonts.ready;
    }
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
}

/**
 * Navigates to a route and waits until a deterministic ready locator becomes visible
 * and web fonts/layout settle.
 */
export async function gotoAndWaitReady(
  page: Page,
  route: string,
  readyLocator?: Locator,
): Promise<void> {
  await page.goto(route, { waitUntil: "domcontentloaded" });
  const target = readyLocator ?? page.locator("[data-skin]").first();
  await expect(target).toBeVisible();
  await waitForVisualSettle(page);
}

/**
 * Toggles `html.dark` and `colorScheme`, then waits for the class change and two frames.
 */
export async function setColorScheme(page: Page, dark: boolean): Promise<void> {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
  await page.evaluate((isDark) => {
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
  }, dark);
  await expect(page.locator("html")).toHaveClass(dark ? /\bdark\b/ : /^(?!.*\bdark\b).*$/);
  await waitForTwoFrames(page);
}

/**
 * Ensures the collapsed-by-default `appearance-customize` disclosure on `/settings/appearance`
 * is expanded before interacting with shell, accent, font, skin, or icon-pack controls.
 */
export async function ensureAppearanceCustomizeOpen(page: Page): Promise<void> {
  const customizeDisclosure = page.locator('[data-setting-id="appearance-customize"]');
  await expect(customizeDisclosure).toBeVisible();
  if ((await customizeDisclosure.getAttribute("data-open")) !== "true") {
    await customizeDisclosure.locator("button[aria-expanded]").first().click();
    await expect(customizeDisclosure).toHaveAttribute("data-open", "true");
  }
}

/**
 * Selects a Control UI skin on `/settings/appearance` and waits for `[data-skin]` to match.
 */
export async function selectSkin(page: Page, skinId: string): Promise<void> {
  const trigger = page.getByTestId("ui-skin-select-trigger");
  await expect(trigger).toBeAttached();
  const customizeDisclosure = page.locator('[data-setting-id="appearance-customize"]');
  if ((await customizeDisclosure.count()) > 0) {
    await ensureAppearanceCustomizeOpen(page);
  }
  await expect(trigger).toBeVisible();
  await trigger.click();
  const popup = page.getByTestId("ui-skin-select-popup");
  await expect(popup).toBeVisible();
  const option = popup.locator(`[data-skin-option="${skinId}"]`);
  await option.scrollIntoViewIfNeeded();
  await option.click();
  await expect(popup).toBeHidden();
  await expect(page.locator("[data-skin]").first()).toHaveAttribute("data-skin", skinId);
  await waitForTwoFrames(page);
}

/**
 * Opens the global command palette (`Mod+K`) and waits for its dialog container.
 */
export async function openCommandPalette(page: Page, modKey: string): Promise<Locator> {
  await page.keyboard.press(`${modKey}+KeyK`);
  const dialog = page
    .locator(
      '[data-control-ui="dialog"][data-slot="content"], [data-slot="command-dialog"], [role="dialog"]',
    )
    .first();
  await expect(dialog).toBeVisible();
  await waitForTwoFrames(page);
  return dialog;
}

/**
 * Programmatically selects an exact text substring inside a container element
 * and dispatches `mouseup` so selection toolbars / marginalia triggers activate deterministically.
 */
export async function selectTextRange(container: Locator, targetText: string): Promise<void> {
  await expect(container).toBeVisible();
  await container.scrollIntoViewIfNeeded();
  const found = await container.evaluate((rootEl, needle) => {
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node) {
      const value = node.textContent ?? "";
      const idx = value.indexOf(needle);
      if (idx !== -1) {
        const editable = rootEl.closest<HTMLElement>('[contenteditable="true"]');
        if (editable && document.activeElement !== editable) {
          editable.focus({ preventScroll: true });
        }
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        const sel = window.getSelection();
        if (!sel) return false;
        sel.removeAllRanges();
        sel.addRange(range);
        rootEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        document.dispatchEvent(new Event("selectionchange"));
        return true;
      }
      node = walker.nextNode();
    }
    return false;
  }, targetText);
  expect(found, `Expected to find text "${targetText}" inside selection container`).toBe(true);
}

/**
 * Asserts the current viewport has zero unintentional horizontal scroll overflow.
 */
export async function expectZeroHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow (${metrics.scrollWidth}px > ${metrics.innerWidth}px)`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}
