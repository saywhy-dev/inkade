import { expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";
import { expectZeroHorizontalOverflow } from "./helpers/ui.ts";

test.describe("Settings Dual-Column, Chrome Ergonomics & Mobile PWA Viewport", () => {
  test("Settings dual-track modal, compact appearance Selects, locale toggle, tokens & scope-rules live matcher", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("set");
    const rulePattern = `inkade-repo-${suffix}`;

    // 1. Cmd+, opens the lightweight personal-preferences modal (4 personal sections only)
    await page.goto("/daily");
    await expect(page.getByRole("button", { name: /搜索或运行命令/ })).toBeVisible();
    await page.keyboard.press(`${MOD_KEY}+Comma`);

    const settingsModal = page.getByRole("dialog");
    await expect(settingsModal).toBeVisible();
    const modalNav = settingsModal.locator('aside[aria-label="设置导航"]');
    await expect(modalNav).toBeVisible();
    await expect(modalNav.getByRole("button", { name: "通用 个人", exact: true })).toBeVisible();
    await expect(modalNav.getByRole("button", { name: "外观与主题 本设备", exact: true })).toBeVisible();
    await expect(modalNav.getByRole("button", { name: "行为与侧栏 个人", exact: true })).toBeVisible();
    await expect(modalNav.getByRole("button", { name: "账号与当前权限 个人", exact: true })).toBeVisible();
    // Workspace governance never leaks into the personal modal
    await expect(modalNav.getByRole("button", { name: "令牌与作用域" })).toHaveCount(0);

    // Workspace governance lives on its own full-page track, reached only through the explicit link
    await settingsModal.getByTestId("preferences-go-workspace-settings").click();
    await expect(page).toHaveURL(/\/settings\/workspace/);
    await expect(settingsModal).toHaveCount(0);

    // Verify dual-column layout + grouped workspace sections on the full page
    const settingsNav = page.locator('aside[aria-label="设置导航"]');
    await expect(settingsNav).toBeVisible();
    await expect(settingsNav.getByText("知识库结构")).toBeVisible();
    await expect(settingsNav.getByText("内容组织")).toBeVisible();
    await expect(settingsNav.getByText("AI 与接入")).toBeVisible();
    await expect(settingsNav.getByText("数据与安全")).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "令牌与作用域" })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "安全与审计" })).toBeVisible();
    await expect(settingsNav.locator('[data-slot="settings-workspace-status"]')).toBeVisible();

    // Personal appearance section renders its compact Select controls
    await page.goto("/settings/appearance");
    await expect(page.getByRole("heading", { name: "外观与主题" })).toBeVisible();

    // Default V8 attributes: Flush shell, crisp light surface, mono accent
    await expect(page.locator("html")).toHaveAttribute("data-shell", "flush");
    await expect(page.locator("html")).toHaveAttribute("data-surface", "light");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "mono");

    // 4-tier Surface Theme Select: dark-dimmed -> dark -> light-dimmed -> light
    const surfaceSelect = page.getByRole("combobox", { name: "四阶明暗外观" });
    const pickOption = async (triggerName: string, optionName: string): Promise<void> => {
      await page.getByRole("combobox", { name: triggerName }).click();
      await page.getByRole("option", { name: optionName, exact: true }).first().click();
    };

    await expect(surfaceSelect).toBeVisible();
    await pickOption("四阶明暗外观", "柔光深色");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveAttribute("data-surface", "dark-dimmed");

    await pickOption("四阶明暗外观", "深色");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveAttribute("data-surface", "dark");

    await pickOption("四阶明暗外观", "柔光亮色");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveAttribute("data-surface", "light-dimmed");

    await pickOption("四阶明暗外观", "亮色");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveAttribute("data-surface", "light");

    // Accent presets live under the collapsed per-device appearance disclosure (S02)
    const customizeDisclosure = page.locator('[data-setting-id="appearance-customize"]');
    await expect(customizeDisclosure).toBeVisible();
    if ((await customizeDisclosure.getAttribute("data-open")) !== "true") {
      await customizeDisclosure.locator("button[aria-expanded]").first().click();
      await expect(customizeDisclosure).toHaveAttribute("data-open", "true");
    }
    await pickOption("品牌强调色", "森绿 Sage");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "sage");
    await pickOption("品牌强调色", "暖陶 Terracotta");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "terracotta");
    await pickOption("品牌强调色", "墨靛 Indigo");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "indigo");
    await pickOption("品牌强调色", "石墨纯素 Mono");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "mono");

    // Warm Paper / Sepia toggle
    const paperSwitch = page.getByRole("switch", { name: /阅读底色/ });
    await paperSwitch.click();
    await expect(page.locator("html")).toHaveAttribute("data-paper", "sepia");
    await expect(page.locator('[data-paper="sepia"]').first()).toBeVisible();

    // Live locale Select: zh-CN -> en-US -> zh-CN (language lives in the General section)
    await page.goto("/settings/general");
    await pickOption("界面语言", "English");
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
    await page.goto("/settings/appearance");
    await expect(page.getByRole("heading", { name: "Appearance & Theme" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Back to Workspace/i })).toBeVisible();

    await page.goto("/settings/general");
    await pickOption("Interface Language", "简体中文");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.goto("/settings/appearance");
    await expect(page.getByRole("heading", { name: "外观与主题" })).toBeVisible();

    // 2. Tokens & Scope (merged /settings/tokens-scope) creation & one-time reveal
    await page.goto("/settings/tokens-scope");
    await expect(page).toHaveURL(/\/settings\/tokens-scope/);

    const tokenName = `e2e-ui-token-${suffix}`;
    await page.getByRole("button", { name: "创建 Token" }).click();
    const createTokenDialog = page.getByRole("dialog");
    const tokenNameInput = createTokenDialog.getByPlaceholder("例如：Cursor Agent - Research Only");
    await tokenNameInput.fill(tokenName);
    // S5.1: default spaceIds=[] blocks submission until an explicit space is selected
    await expect(createTokenDialog.getByTestId("create-token-empty-space-warning")).toBeVisible();
    await createTokenDialog
      .locator("label", { hasText: "Research" })
      .first()
      .getByRole("checkbox")
      .click();
    const [createTokenRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith("/api/v1/tokens") && res.request().method() === "POST",
      ),
      createTokenDialog.locator('button[type="submit"]').click(),
    ]);
    expect(createTokenRes.status()).toBe(201);
    const createdTokenJson = (await createTokenRes.json()) as {
      readonly token?: { readonly id: string };
    };
    if (createdTokenJson.token?.id) {
      seeder.trackToken(createdTokenJson.token.id);
    }
    await expect(page.getByText(`Token 已创建：${tokenName}`)).toBeVisible();
    // S5.1: one-time secret reveal requires explicit saved confirmation before closing
    const revealCloseBtn = page.getByTestId("token-reveal-close-btn");
    await expect(revealCloseBtn).toBeDisabled();
    await page.getByTestId("token-reveal-saved-confirm").click();
    await expect(revealCloseBtn).toBeEnabled();
    await revealCloseBtn.click();
    await expect(page.getByText(tokenName).first()).toBeVisible();

    // 3. Scope rules live on the same page, with the match tester behind its collapsible section
    await page.getByRole("button", { name: "新建规则" }).click();
    await page.getByPlaceholder("例如：inkade 或 **/projects/inkade/**").fill(rulePattern);
    await page
      .locator("label", { hasText: "Research" })
      .first()
      .getByRole("checkbox")
      .click();
    const [createRuleRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith("/api/v1/scope-rules") && res.request().method() === "POST",
      ),
      page.getByRole("button", { name: "保存规则" }).click(),
    ]);
    expect(createRuleRes.status()).toBe(201);
    const createdRuleJson = (await createRuleRes.json()) as {
      readonly rule?: { readonly id: string };
    };
    if (createdRuleJson.rule?.id) {
      seeder.trackScopeRule(createdRuleJson.rule.id);
    }
    await expect(page.locator("code", { hasText: rulePattern }).first()).toBeVisible();

    await page.getByRole("button", { name: "路径匹配测试器" }).click();
    const liveInput = page.getByLabel("实时匹配测试器");
    await expect(liveInput).toBeVisible();
    await liveInput.fill(rulePattern);
    await expect(page.getByText("命中 1 条规则")).toBeVisible();
    await expect(page.getByText("最高优先级命中：")).toBeVisible();
  });

  test("3-pane ResizeHandle drag/double-click reset & Cmd+\\ collapsed sidebar Hover-Peek", async ({
    page,
  }) => {
    await page.goto("/library");
    // ResizeHandle uses div with aria-label
    const leftHandle = page.locator('[aria-label="拖拽调整左侧栏宽度，双击重置"]');
    await expect(leftHandle).toBeVisible();

    const initialVal = Number(await leftHandle.getAttribute("aria-valuenow"));
    const box = await leftHandle.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 48, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
    }
    const resizedVal = Number(await leftHandle.getAttribute("aria-valuenow"));
    expect(resizedVal).toBeGreaterThan(initialVal);

    // Double-click resets back to default (276)
    await leftHandle.dblclick();
    await expect(leftHandle).toHaveAttribute("aria-valuenow", String(initialVal));

    // Collapse sidebar via Cmd+\ and trigger left-edge Hover-Peek
    await page.keyboard.press(`${MOD_KEY}+Backslash`);
    await expect(page.getByRole("button", { name: "展开侧栏" })).toBeVisible();

    await page.mouse.move(40, 240);
    await page.mouse.move(4, 240, { steps: 3 });
    const peekSidebar = page.locator("aside.fixed");
    await expect(peekSidebar).toBeVisible();
    await expect(peekSidebar).toHaveAttribute("data-open", "true");
    await expect(peekSidebar.getByText("今日", { exact: true })).toBeVisible();

    // Restore pinned sidebar
    await page.getByRole("button", { name: "固定展开侧栏" }).click();
    await expect(leftHandle).toBeVisible();
  });

  test("Mobile PWA viewport (390x844): drawer nav, floating Quick Capture, bottom tab bar, zero horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    for (const [route, readyLocator] of [
      ["/daily", page.locator(".inkade-pm-outliner")],
      ["/inbox", page.locator('nav[aria-label="当前位置面包屑"]', { hasText: "收件箱" })],
      ["/library", page.getByRole("heading", { name: "资料库" })],
      ["/tasks", page.getByRole("heading", { name: "待办", exact: true })],
      ["/settings/appearance", page.getByRole("heading", { name: "外观与主题" })],
    ] as const) {
      await page.goto(route);
      await expect(readyLocator).toBeVisible();
      await expectZeroHorizontalOverflow(page, `Mobile PWA ${route}`);
    }

    await page.goto("/daily");
    const mobileNav = page.locator('nav[aria-label="移动端底部导航"]');
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.getByText("今日")).toBeVisible();
    await expect(mobileNav.getByText("待办")).toBeVisible();
    await expect(mobileNav.getByText("收件箱")).toBeVisible();
    await expect(mobileNav.getByText("资料库")).toBeVisible();

    // Floating Quick Capture button opens Quick Capture drawer/dialog cleanly
    const fab = page.getByRole("button", { name: "快速记录" });
    await expect(fab).toBeVisible();
    await fab.click();
    const mobileCaptureDialog = page.getByRole("dialog").first();
    await expect(mobileCaptureDialog).toBeVisible();
    await expect(mobileCaptureDialog.getByTestId("quick-capture-composer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(mobileCaptureDialog).toBeHidden();

    // Open mobile navigation drawer
    await page.getByRole("button", { name: "打开导航菜单" }).click();
    const dialogDrawer = page.getByRole("dialog", { name: "导航菜单" });
    await expect(dialogDrawer).toBeVisible();
    await expect(dialogDrawer.getByText("待办")).toBeVisible();
    await page.keyboard.press("Escape");
  });
});
