import AxeBuilder from "@axe-core/playwright";
import { expect, test, uniqueSuffix } from "./fixtures.ts";
import { gotoAndWaitReady, selectSkin, setColorScheme, waitForVisualSettle } from "./helpers/ui.ts";

test.use({ disableAnimations: true });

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

/**
 * Ratchet-only ceiling for remaining non-sidebar `label-content-name-mismatch`
 * buttons combining visible text + badge/shortcut where E2E locators match aria-label.
 * `nested-interactive` and every other WCAG 2.0/2.1 A/AA critical/serious rule
 * (color-contrast, aria-prohibited-attr, aria-input-field-name, button-name,
 * aria-required-parent, aria-toggle-field-name, scrollable-region-focusable,
 * label, aria-valid-attr*) are STRICT ZERO (0).
 */
const RATCHET_RULE_CAPS: Readonly<Record<string, { readonly routes?: readonly string[]; readonly maxNodes: number }>> = {
  "label-content-name-mismatch": { maxNodes: 2 },
};

test.describe("Accessibility & WCAG AA contrast anti-rot gates (@axe-core/playwright)", () => {
  test("core workspace routes have zero critical/serious WCAG 2.1 AA regressions in light and dark modes", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("a11y");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `A11y Audit ${suffix}`,
      contentMarkdown:
        "# Contrast Gate\n\nBody paragraph verifying readable WCAG AA contrast.\n\n- [ ] Action item\n",
    });
    const docId = doc.id;

    await page.setViewportSize({ width: 1440, height: 900 });

    const routes = [
      "/daily",
      `/docs/${docId}`,
      "/library",
      "/library?view=table",
      "/tasks",
      "/tasks?view=agenda",
      "/inbox",
      "/threads",
      "/graph",
      "/connect",
      "/settings/appearance",
      "/settings/tokens",
    ] as const;

    const failures: Array<{ route: string; theme: string; violations: FormattedViolation[] }> = [];

    for (const route of routes) {
      await gotoAndWaitReady(page, route, page.locator("[data-skin] main").first());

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
    const trigger = page.getByTestId("ui-skin-select-trigger");
    await gotoAndWaitReady(page, "/settings/appearance", trigger);
    await expect(trigger).toBeEnabled();
    await waitForVisualSettle(page);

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
