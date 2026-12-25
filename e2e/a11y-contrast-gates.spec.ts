import AxeBuilder from "@axe-core/playwright";
import { expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";
import {
  gotoAndWaitReady,
  openCommandPalette,
  selectSkin,
  setColorScheme,
  waitForVisualSettle,
} from "./helpers/ui.ts";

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

test.describe("Accessibility & WCAG AA contrast anti-rot gates (@axe-core/playwright)", () => {
  test("core workspace routes have zero critical/serious WCAG 2.1 AA regressions in light and dark modes", async ({
    page,
    seeder,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix("a11y");
    await seeder.createToken({
      name: `A11y Scope Token ${suffix}`,
      scope: {
        permission: "read",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `A11y Audit ${suffix}`,
      tags: ["research", "bug", "idea", "meeting", "code", "ai", "book", "paper"],
      contentMarkdown: [
        "# Contrast Gate",
        "",
        "Body paragraph with [[RFC-014]], inline `code`, and inline math $E = mc^2$.",
        "",
        "$$",
        "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
        "$$",
        "",
        "```ts",
        'const status = "ok";',
        "export function check(n: number): boolean { return n > 0; }",
        "```",
        "",
        "- [ ] Action item",
      ].join("\n"),
    });
    const docId = doc.id;
    await seeder.createBinding({
      target: { entityType: "document", entityId: docId },
      adeKind: "codex",
      externalThreadId: `a11y-wait-${suffix}`,
      title: `A11y Waiting Binding ${suffix}`,
      status: "waiting_input",
    });
    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: `A11y Inbox Clip ${suffix}`,
      sourceUrl: "https://example.test/a11y-clip",
      contentMarkdown: "# A11y Clip\n\nInbox clip body for WCAG 2.5.3 verification.",
    });

    await page.setViewportSize({ width: 1440, height: 900 });

    // Verify IntegrationsSettings active connection Tab focus y-order never jumps upward (C-P1-10)
    await gotoAndWaitReady(page, "/settings/integrations", page.locator("[data-skin] main").first());
    await expect(
      page.getByText(/优先显示已连接工具|Prioritizes connected tools/i).first(),
    ).toBeVisible({ timeout: 15_000 });
    const tabYs: number[] = [];
    const mainHandle = page.locator("[data-skin] main").first();
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      const metrics = await mainHandle.evaluate((main) => {
        const active = document.activeElement;
        if (!active || !main.contains(active)) return null;
        return Math.round(active.getBoundingClientRect().top);
      });
      if (metrics !== null) {
        tabYs.push(metrics);
      }
    }
    expect(
      tabYs.length,
      `IntegrationsSettings Tab loop should focus >= 2 controls inside main, got ${JSON.stringify(tabYs)}`,
    ).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < tabYs.length; i += 1) {
      expect(tabYs[i]!, `IntegrationsSettings Tab focus jumped upward: ${JSON.stringify(tabYs)}`).toBeGreaterThanOrEqual(
        tabYs[i - 1]! - 8,
      );
    }

    // /docs parent route must redirect cleanly to /library rather than rendering an empty shell
    await page.goto("/docs", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/library/);
    await expect(page.locator("[data-skin] main").first()).toBeVisible({ timeout: 15_000 });

    const routes = [
      "/daily",
      `/docs/${docId}`,
      "/library",
      "/library?view=table",
      "/library?view=board",
      "/tasks",
      "/tasks?view=agenda",
      "/inbox",
      "/inbox?tab=digest",
      "/projects",
      "/graph",
      "/settings/integrations",
      "/settings/appearance",
      "/settings/tokens",
      "/settings/tokens-scope",
    ] as const;

    const failures: Array<{ route: string; theme: string; violations: FormattedViolation[] }> = [];

    for (const route of routes) {
      await gotoAndWaitReady(page, route, page.locator("[data-skin] main").first());

      for (const dark of [false, true]) {
        await setColorScheme(page, dark);
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();

        const severe = results.violations.filter(
          (v) => v.impact === "critical" || v.impact === "serious",
        );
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

  test("all Control UI skins pass color-contrast, command palette active item & interactive ARIA gates across light, light-dimmed, dark, dark-dimmed, and sepia modes", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("skin-a11y");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `Skin Contrast Audit ${suffix}`,
      tags: ["research", "bug", "idea", "meeting", "code", "ai", "book", "paper"],
      contentMarkdown: [
        "# Contrast",
        "",
        "A wikilink [[RFC-014]], inline `code`, and inline math $E = mc^2$ must stay readable in every skin.",
        "",
        "```ts",
        'const keyword = "aa-contrast";',
        "```",
      ].join("\n"),
    });
    await seeder.createBinding({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: `skin-a11y-wait-${suffix}`,
      title: `Skin A11y Waiting Binding ${suffix}`,
      status: "waiting_input",
    });
    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: `Skin A11y Clip ${suffix}`,
      sourceUrl: "https://example.test/skin-a11y-clip",
      contentMarkdown: "# Skin A11y Clip\n\nClip body for reader & inbox axe scan.",
    });
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const trigger = page.getByTestId("ui-skin-select-trigger");
    await gotoAndWaitReady(page, "/settings/appearance", trigger);
    await expect(trigger).toBeEnabled();
    await waitForVisualSettle(page);

    const auditedSkins = [
      "inkade",
      "minimal",
      "linear",
    ] as const;
    const surfaceModes = [
      { id: "light", dark: false, surface: "light", paper: "none" },
      { id: "light-dimmed", dark: false, surface: "light-dimmed", paper: "none" },
      { id: "dark", dark: true, surface: "dark", paper: "none" },
      { id: "dark-dimmed", dark: true, surface: "dark-dimmed", paper: "none" },
      { id: "sepia", dark: false, surface: "light", paper: "sepia" },
    ] as const;
    const routes = [
      "/settings/appearance",
      "/library",
      "/inbox",
      `/docs/${doc.id}`,
      `/docs/${doc.id}?mode=read`,
    ] as const;
    const failures: Array<{ skin: string; route: string; surfaceMode: string; violations: FormattedViolation[] }> = [];

    const applySurfaceMode = async (
      mode: (typeof surfaceModes)[number],
    ): Promise<void> => {
      await setColorScheme(page, mode.dark);
      await page.evaluate(
        ({ surface, paper }) => {
          document.documentElement.dataset.surface = surface;
          if (paper === "sepia") {
            document.documentElement.dataset.paper = "sepia";
          } else {
            document.documentElement.dataset.paper = "none";
          }
        },
        { surface: mode.surface, paper: mode.paper },
      );
      await waitForVisualSettle(page);
    };

    for (const skin of auditedSkins) {
      // Skin selection lives on /settings/appearance; the preference then persists
      // across routes, so select once per skin and audit every route afterwards.
      await gotoAndWaitReady(page, "/settings/appearance", trigger);
      await selectSkin(page, skin);
      for (const route of routes) {
        if (route !== "/settings/appearance") {
          await gotoAndWaitReady(page, route, page.locator("[data-skin] main").first());
        } else {
          await waitForVisualSettle(page);
        }
        for (const mode of surfaceModes) {
          await applySurfaceMode(mode);
          const results = await new AxeBuilder({ page })
            .withRules([
              "color-contrast",
              "aria-command-name",
              "aria-prohibited-attr",
              "button-name",
              "label-content-name-mismatch",
              "aria-valid-attr-value",
              "aria-required-attr",
            ])
            .analyze();

          const severe = results.violations.filter(
            (v) => v.impact === "critical" || v.impact === "serious",
          );
          if (severe.length > 0) {
            failures.push({
              skin,
              route,
              surfaceMode: mode.id,
              violations: summarizeViolations(severe),
            });
          }

          // Audit opened Command Palette selected item highlight contrast on /library for every skin x surface mode
          if (route === "/library") {
            const dialog = await openCommandPalette(page, MOD_KEY);
            const firstOption = dialog.locator("[role='option']").first();
            await expect(firstOption).toBeVisible({ timeout: 5_000 });
            await firstOption.hover();
            const paletteResults = await new AxeBuilder({ page })
              .withRules(["color-contrast", "label-content-name-mismatch"])
              .analyze();
            const paletteSevere = paletteResults.violations.filter(
              (v) => v.impact === "critical" || v.impact === "serious",
            );
            if (paletteSevere.length > 0) {
              failures.push({
                skin,
                route: `${route} (command-palette)`,
                surfaceMode: mode.id,
                violations: summarizeViolations(paletteSevere),
              });
            }
            await page.keyboard.press("Escape");
            await expect(dialog).toBeHidden({ timeout: 5_000 });
          }
        }
      }
    }

    await applySurfaceMode(surfaceModes[0]);
    expect(
      failures,
      `Skin contrast/ARIA violations:\n${JSON.stringify(failures, null, 2)}`,
    ).toEqual([]);
  });
});
