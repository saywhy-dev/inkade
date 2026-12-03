import {
  apiJson,
  expect,
  MOD_KEY,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

test.describe("V8 UX Craft Architecture & Layout Gates", () => {
  test("single <=48px topbar, 228px sidebar, mutual-exclusive right rail, quiet tasks, zero overflow & embed fallback", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("v8craft");
    const docTitle = `V8 Craft 验证文档-${suffix}`;
    const taskTitle = `V8 无左彩条任务-${suffix}`;

    const docRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: docTitle,
          contentMarkdown: [
            `# ${docTitle}`,
            "",
            `- [ ] ${taskTitle} !p1`,
            "",
            "## 第一节 版式与外壳收口",
            "正文段落用于验证右侧大纲与单右栏互斥切换。",
            "",
            "## 第二节 门禁验证",
            "正文段落二用于验证零横向溢出。",
          ].join("\n"),
          tags: ["v8", "craft"],
        },
      },
    );
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id;

    const mainRoutes = [
      "/daily",
      "/tasks",
      "/library",
      `/docs/${docId}`,
      "/inbox",
      "/threads",
    ] as const;

    const assertZeroHorizontalOverflow = async (route: string): Promise<void> => {
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        overflow.scrollWidth,
        `horizontal overflow on ${route} (${overflow.innerWidth}px)`,
      ).toBeLessThanOrEqual(overflow.innerWidth + 1);
    };

    // 1. Desktop (1440x900): single <=48px topbar, zero legacy clutter, 210-248px sidebar
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");

    const sidebarAside = page
      .locator("aside")
      .filter({ has: page.getByRole("button", { name: "工作区菜单" }) });
    await expect(sidebarAside).toBeVisible();
    const sidebarBox = await sidebarAside.boundingBox();
    expect(sidebarBox).not.toBeNull();
    expect(sidebarBox!.width).toBeGreaterThanOrEqual(210);
    expect(sidebarBox!.width).toBeLessThanOrEqual(248);

    for (const route of mainRoutes) {
      await page.goto(route);
      await expect(
        page.locator('[data-testid="daily-open-composer-btn"], main h1, main h2, main table, main [data-slot="task-item-card"], [data-slot="page-header-slot-content"]').first(),
      ).toBeVisible();

      const topbar = page
        .locator("header")
        .filter({ has: page.locator('nav[aria-label="当前位置面包屑"]') });
      await expect(topbar).toHaveCount(1);
      await expect(topbar).toBeVisible();
      const topbarBox = await topbar.boundingBox();
      expect(topbarBox).not.toBeNull();
      expect(topbarBox!.height, `topbar height on ${route}`).toBeLessThanOrEqual(48);

      // No stacked desktop fallback header inside main
      await expect(page.locator('[data-slot="page-header-slot-fallback"]')).toHaveCount(0);

      // Zero removed V7 clutter elements
      await expect(page.locator('[data-testid="daily-week-ribbon"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="workspace-width-toggle"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="topbar-quiet-activity-pill"]')).toHaveCount(0);
      await expect(sidebarAside.locator('[data-testid="onboarding-guide-card"]')).toHaveCount(0);

      await assertZeroHorizontalOverflow(route);
    }

    // 2. Strict right-rail mutual exclusivity across Focus Rail, TOC, and Inspector
    await page.goto("/daily");
    const focusToggle = page.getByRole("button", { name: "展开 / 收起今日焦点面板" });
    await expect(focusToggle).toBeVisible();
    await focusToggle.click();
    await expect(page.locator('[data-testid="daily-focus-rail"]')).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);

    await page.keyboard.press(`${MOD_KEY}+.`);
    await expect(page.getByRole("button", { name: "关闭 Inspector" })).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="daily-focus-rail"]')).toHaveCount(0);
    await page.getByRole("button", { name: "关闭 Inspector" }).click();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(0);

    await page.goto(`/docs/${docId}`);
    const tocToggle = page.getByRole("button", { name: "文档大纲" });
    await expect(tocToggle).toBeVisible();
    await tocToggle.click();
    await expect
      .poll(() => page.locator('[data-slot="app-right-rail"]').count())
      .toBeLessThanOrEqual(1);
    await page.keyboard.press(`${MOD_KEY}+.`);
    await expect(page.getByRole("button", { name: "关闭 Inspector" })).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);
    await page.getByRole("button", { name: "关闭 Inspector" }).click();

    // 3. Tasks List quiet defaults (QuickAdd collapsed, `n` reveals) & unboxed task rows
    await page.goto("/tasks");
    const taskCard = page.locator('[data-slot="task-item-card"]', { hasText: taskTitle });
    await expect(taskCard).toBeVisible();
    const borderLeftWidth = await taskCard.evaluate(
      (el) => window.getComputedStyle(el).borderLeftWidth,
    );
    expect(borderLeftWidth).toBe("0px");

    const quickAddInput = page.locator('input[placeholder*="快速新增"]');
    await expect(quickAddInput).toHaveCount(0);
    await page.keyboard.press("n");
    await expect(quickAddInput).toBeVisible();
    await expect(quickAddInput).toBeFocused();

    // 4. Laptop (1280x800) & Mobile (390x844) zero horizontal overflow
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(vp);
      for (const route of mainRoutes) {
        await page.goto(route);
        await expect(page.locator("main").first()).toBeVisible();
        await assertZeroHorizontalOverflow(`${vp.width}x${vp.height} ${route}`);
      }
    }

    // 5. Mode B/C Embed with hide=topbar renders inline PageHeaderSlot fallback cleanly
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const embedRoute of [
      "/daily?embed=1&hide=sidebar,topbar,mobileNav",
      "/library?embed=1&hide=sidebar,topbar,mobileNav",
    ]) {
      await page.goto(embedRoute);
      await expect(page.locator('nav[aria-label="当前位置面包屑"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="page-header-slot-fallback"]')).toBeVisible();
      await assertZeroHorizontalOverflow(embedRoute);
    }
  });
});
