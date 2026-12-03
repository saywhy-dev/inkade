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

  test("V8.1 gates: zero-shift view switcher, full-height swimlanes with on-demand add, and workspace tab strip layering", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("v81gate");
    const docARes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `V81 Doc A-${suffix}`,
          contentMarkdown: `# Doc A ${suffix}\n\n- [ ] V81 Task Today ${suffix} !p2`,
          tags: ["v81"],
        },
      },
    );
    expect(docARes.status).toBe(201);
    const docAId = docARes.body.document.id;

    const docBRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `V81 Doc B-${suffix}`,
          contentMarkdown: `# Doc B ${suffix}`,
          tags: ["v81"],
        },
      },
    );
    expect(docBRes.status).toBe(201);
    const docBId = docBRes.body.document.id;

    const origPrefsRes = await apiJson<{ preferences: Record<string, unknown> }>(
      request,
      "GET",
      "/api/v1/preferences",
    );
    const origEnableTabs =
      (origPrefsRes.body?.preferences?.layout as { enableWorkspaceTabs?: boolean } | undefined)
        ?.enableWorkspaceTabs ?? false;

    try {
      // 1. Zero-Shift Switcher Gate across Desktop (1440x900) and Mobile (390x844)
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(vp);
        for (const route of ["/library", "/spaces/spc_research"]) {
          await apiJson(request, "PATCH", "/api/v1/preferences", {
            library: { viewMode: "list" },
          });
          await page.goto(route);
          const switcher = page.locator('[aria-label="视图模式"]').first();
          await expect(switcher).toBeVisible();
          const base = await switcher.boundingBox();
          expect(base).not.toBeNull();

          for (const modeLabel of ["卡片墙", "属性表", "看板", "列表"]) {
            await switcher.getByRole("button", { name: modeLabel, exact: true }).click();
            await page.waitForTimeout(120);
            const next = await switcher.boundingBox();
            expect(next).not.toBeNull();
            expect(
              Math.abs(next!.x - base!.x),
              `${vp.width}x${vp.height} ${route} -> ${modeLabel} dx`,
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(next!.y - base!.y),
              `${vp.width}x${vp.height} ${route} -> ${modeLabel} dy`,
            ).toBeLessThanOrEqual(1);

            const overflow = await page.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
            }));
            expect(
              overflow.scrollWidth,
              `${vp.width}x${vp.height} ${route} -> ${modeLabel} horizontal overflow`,
            ).toBeLessThanOrEqual(overflow.innerWidth + 1);

            if (vp.width < 640 && modeLabel === "看板") {
              const firstBoardCol = page.locator('[data-testid^="board-column-"]').first();
              await expect(firstBoardCol).toBeVisible();
              const colBox = await firstBoardCol.boundingBox();
              expect(colBox).not.toBeNull();
              expect(
                colBox!.width,
                `${vp.width}x${vp.height} ${route} mobile board column width`,
              ).toBeGreaterThanOrEqual(260);
            }
          }
        }
      }

      // 2. Full-Height Swimlane Gate + On-Demand Add on /tasks Board (1440x900)
      await apiJson(request, "PATCH", "/api/v1/preferences", {
        tasks: { viewMode: "list", boardGroupBy: "schedule" },
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/tasks");
      const tasksHeader = page.getByTestId("tasks-header");
      await expect(tasksHeader).toBeVisible();
      await tasksHeader.getByRole("button", { name: "看板", exact: true }).click();

      const boardView = page.getByTestId("tasks-board-view");
      await expect(boardView).toBeVisible();

      const firstCol = boardView.locator("[data-board-column]").first();
      await expect(firstCol).toBeVisible();
      const firstColBox = await firstCol.boundingBox();
      expect(firstColBox).not.toBeNull();
      expect(firstColBox!.y + firstColBox!.height).toBeGreaterThanOrEqual(900 - 44);

      // No permanent empty text input boxes across idle columns
      await expect(
        boardView.locator('[data-board-column] input:not([type="checkbox"])'),
      ).toHaveCount(0);

      // Clicking on-demand add button expands focused input, Escape collapses cleanly
      const todayCol = boardView.locator('[data-board-column="schedule:today"]');
      await expect(todayCol).toBeVisible();
      await todayCol.getByRole("button", { name: "添加待办" }).click();
      const todayInput = todayCol.locator('input:not([type="checkbox"])');
      await expect(todayInput).toBeVisible();
      await expect(todayInput).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(todayInput).toHaveCount(0);

      // Default schedule mode fits cleanly at 1440px without horizontal overflow on the track
      const trackOverflow = await boardView.evaluate((el) => {
        const track = el.querySelector(".overflow-x-auto");
        return track ? track.scrollWidth - track.clientWidth : 0;
      });
      expect(trackOverflow).toBeLessThanOrEqual(2);

      // Switch back to list so preferences stay tidy
      await tasksHeader.getByRole("button", { name: "清单", exact: true }).click();

      // 3. WorkspaceTabStrip sits cleanly ABOVE TopHeaderBar when >=2 tabs are visible
      await page.getByRole("button", { name: "打开设置弹窗" }).click();
      const tabsSwitch = page.getByRole("switch", { name: "工作区多标签页" });
      await expect(tabsSwitch).toBeVisible();
      if ((await tabsSwitch.getAttribute("aria-checked")) !== "true") {
        const prefPatchResp = page.waitForResponse(
          (res) => res.url().includes("/api/v1/preferences") && res.request().method() === "PATCH",
        );
        await tabsSwitch.click();
        await prefPatchResp;
      }
      await page.keyboard.press("Escape");
      await page.goto(`/docs/${docAId}`);
      await expect(page.getByTestId("document-header")).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const raw = window.localStorage.getItem("inkade:workspace-tabs") ?? "";
            return raw.includes(id);
          }, docAId),
        )
        .toBe(true);
      await page.goto(`/docs/${docBId}`);
      await expect(page.getByTestId("document-header")).toBeVisible();

      const tabStrip = page.getByTestId("workspace-tab-strip");
      await expect(tabStrip).toBeVisible();
      const topbar = page.locator('[data-slot="app-topbar"]').first();
      await expect(topbar).toBeVisible();
      const tabBox = await tabStrip.boundingBox();
      const topbarBox = await topbar.boundingBox();
      expect(tabBox).not.toBeNull();
      expect(topbarBox).not.toBeNull();
      expect(tabBox!.y + tabBox!.height).toBeLessThanOrEqual(topbarBox!.y + 1);
    } finally {
      try {
        await page.evaluate(() => {
          window.localStorage.removeItem("inkade:workspace-tabs");
          window.localStorage.removeItem("inkade:preferences:v1");
        });
      } catch {
        // Ignore if page already closed
      }
      await apiJson(request, "PATCH", "/api/v1/preferences", {
        layout: { enableWorkspaceTabs: origEnableTabs },
        library: { viewMode: "list" },
        tasks: { viewMode: "list", boardGroupBy: "schedule" },
      });
      await apiJson(request, "DELETE", `/api/v1/documents/${docAId}?hard=true`);
      await apiJson(request, "DELETE", `/api/v1/documents/${docBId}?hard=true`);
    }
  });
});
