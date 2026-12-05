import AxeBuilder from "@axe-core/playwright";
import { apiJson, expect, test, uniqueSuffix } from "./fixtures.ts";

interface FormattedViolation {
  readonly id: string;
  readonly impact: string;
  readonly help: string;
  readonly nodes: readonly string[];
}

function summarizeViolations(
  violations: ReadonlyArray<{
    readonly id: string;
    readonly impact?: string | null;
    readonly help: string;
    readonly nodes: ReadonlyArray<{ readonly target: readonly unknown[]; readonly failureSummary?: string }>;
  }>,
): FormattedViolation[] {
  return violations.map((v) => ({
    id: v.id,
    impact: v.impact ?? "unknown",
    help: v.help,
    nodes: v.nodes.slice(0, 4).map((n) => {
      const target = n.target.map((part) => String(part)).join(" ");
      const summary = n.failureSummary ? ` :: ${n.failureSummary.replace(/\s+/g, " ").trim()}` : "";
      return `${target}${summary}`;
    }),
  }));
}

async function setColorScheme(page: import("@playwright/test").Page, dark: boolean): Promise<void> {
  await page.evaluate((isDark) => {
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
  }, dark);
  await page.waitForTimeout(150);
}

async function selectSkin(page: import("@playwright/test").Page, skin: string): Promise<void> {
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
  await page.waitForTimeout(150);
}

/**
 * Ratchet-only ceiling for 2 known pre-existing structural ARIA patterns while
 * feat/unified-ux-overhaul converges MasterListPane & Kbd shortcut buttons:
 * - `label-content-name-mismatch`: buttons combining visible text + Kbd/count badge with longer aria-label
 * - `nested-interactive`: MasterListRow role="button" wrapping row-level quick-action icon buttons on /library
 * Every other WCAG 2.0/2.1 A/AA critical/serious rule (including color-contrast,
 * aria-prohibited-attr, aria-input-field-name, button-name, aria-valid-attr*) is STRICT ZERO (0).
 */
const RATCHET_RULE_CAPS: Readonly<Record<string, { readonly routes?: readonly string[]; readonly maxNodes: number }>> = {
  "label-content-name-mismatch": { maxNodes: 4 },
  "nested-interactive": { routes: ["/library"], maxNodes: 2 },
};

test.describe("Accessibility & WCAG AA contrast anti-rot gates (@axe-core/playwright)", () => {
  test("core workspace routes have zero critical/serious WCAG 2.1 AA regressions in light and dark modes", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("a11y");
    const doc = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `A11y Audit ${suffix}`,
          contentMarkdown:
            "# Contrast Gate\n\nBody paragraph verifying readable WCAG AA contrast.\n\n- [ ] Action item\n",
        },
      },
    );
    expect(doc.status).toBe(201);
    const docId = doc.body.document.id;

    await page.setViewportSize({ width: 1440, height: 900 });

    const routes = [
      "/daily",
      `/docs/${docId}`,
      "/library",
      "/tasks",
      "/inbox",
      "/threads",
      "/settings/appearance",
    ] as const;

    const failures: Array<{ route: string; theme: string; violations: FormattedViolation[] }> = [];

    for (const route of routes) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("[data-skin]", { timeout: 10_000 });
      await page.waitForTimeout(450);

      for (const dark of [false, true]) {
        await setColorScheme(page, dark);
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();

        const severe = results.violations.filter((v) => {
          if (v.impact !== "critical" && v.impact !== "serious") return false;
          const cap = RATCHET_RULE_CAPS[v.id];
          if (!cap) return true;
          if (cap.routes && !cap.routes.includes(route)) return true;
          return v.nodes.length > cap.maxNodes;
        });
        if (severe.length > 0) {
          failures.push({
            route,
            theme: dark ? "dark" : "light",
            violations: summarizeViolations(severe),
          });
        }
      }
    }

    await setColorScheme(page, false);
    expect(
      failures,
      `WCAG 2.1 AA critical/serious violations:\n${JSON.stringify(failures, null, 2)}`,
    ).toEqual([]);
  });

  test("representative Control UI skins pass color-contrast & interactive ARIA gates in light and dark modes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/appearance", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="ui-skin-select-trigger"]', { timeout: 10_000 });
    await page.waitForTimeout(450);

    const auditedSkins = ["inkade", "refined", "modern-apple", "linear", "cuicui", "sketch"] as const;
    const failures: Array<{ skin: string; theme: string; violations: FormattedViolation[] }> = [];

    for (const skin of auditedSkins) {
      await selectSkin(page, skin);
      for (const dark of [false, true]) {
        await setColorScheme(page, dark);
        const results = await new AxeBuilder({ page })
          .withRules(["color-contrast", "button-name", "aria-valid-attr-value", "aria-required-attr"])
          .analyze();

        const severe = results.violations.filter(
          (v) => v.impact === "critical" || v.impact === "serious",
        );
        if (severe.length > 0) {
          failures.push({
            skin,
            theme: dark ? "dark" : "light",
            violations: summarizeViolations(severe),
          });
        }
      }
    }

    await setColorScheme(page, false);
    await selectSkin(page, "inkade");
    expect(
      failures,
      `Skin contrast/ARIA violations:\n${JSON.stringify(failures, null, 2)}`,
    ).toEqual([]);
  });
});
