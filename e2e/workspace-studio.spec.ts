import {
  apiJson,
  expect,
  getTodayLocalDate,
  MOD_KEY,
  shiftDateString,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { ensureAppearanceCustomizeOpen, expectZeroHorizontalOverflow, waitForTwoFrames } from "./helpers/ui.ts";

test.describe("Phase 16E: V3 Studio Upgrade Verification", () => {
  test("1. Shell Architecture (Inset vs Flush), 4-Tier Surface Themes, Reader Typography & Geometric Topbar Alignment", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("shell");
    const docRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `壳层几何对齐验证-${suffix}`,
          contentMarkdown: `# 壳层几何对齐验证-${suffix}\n\n用于验证桌面端、平板端与移动端零水平溢出及 3 栏顶部几何对齐。`,
          tags: ["v3", "shell"],
        },
      },
    );
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docId}`);
    await expect(page.getByRole("heading", { name: `壳层几何对齐验证-${suffix}` })).toBeVisible();

    // Open Inspector so all 3 panes (Sidebar, TopHeaderBar, Inspector) are mounted
    await page.keyboard.press(`${MOD_KEY}+.`);
    const inspectorCloseBtn = page.getByRole("button", { name: "关闭检查器" });
    await expect(inspectorCloseBtn).toBeVisible();

    const assertTopbarAlignment = async (): Promise<void> => {
      const sidebarHeader = page
        .locator("aside")
        .filter({ has: page.getByRole("button", { name: "工作区菜单" }) })
        .locator("> div > div")
        .first();
      const mainTopbar = page
        .locator("header")
        .filter({ has: page.locator('nav[aria-label="当前位置面包屑"]') });
      const inspectorHeader = page
        .locator("aside")
        .filter({ has: page.getByRole("button", { name: "关闭检查器" }) })
        .locator("> div > div")
        .first();

      await expect(sidebarHeader).toBeVisible();
      await expect(mainTopbar).toBeVisible();
      await expect(inspectorHeader).toBeVisible();

      const [sbBox, topBox, insBox] = await Promise.all([
        sidebarHeader.boundingBox(),
        mainTopbar.boundingBox(),
        inspectorHeader.boundingBox(),
      ]);
      expect(sbBox).not.toBeNull();
      expect(topBox).not.toBeNull();
      expect(insBox).not.toBeNull();

      if (sbBox && topBox && insBox) {
        expect(Math.abs(sbBox.y - topBox.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(topBox.y - insBox.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(sbBox.y - insBox.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(sbBox.height - topBox.height)).toBeLessThanOrEqual(1);
        expect(Math.abs(topBox.height - insBox.height)).toBeLessThanOrEqual(1);
      }

      const borders = await Promise.all([
        sidebarHeader.evaluate((el) => getComputedStyle(el).borderBottomWidth),
        mainTopbar.evaluate((el) => getComputedStyle(el).borderBottomWidth),
        inspectorHeader.evaluate((el) => getComputedStyle(el).borderBottomWidth),
      ]);
      expect(borders).toEqual(["0px", "1px", "0px"]);
    };

    // Default shell is Classic Flush
    await expect(page.locator("html")).toHaveAttribute("data-shell", "flush");
    await assertTopbarAlignment();

    // `⌘,` opens the personal Preferences modal; Appearance now uses compact Select comboboxes
    await page.keyboard.press(`${MOD_KEY}+Comma`);
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    const modalNav = modal.locator('aside[aria-label="设置导航"]');
    await modalNav.getByRole("button", { name: /^外观与主题/ }).click();
    await ensureAppearanceCustomizeOpen(page);

    const pickOption = async (triggerName: string, optionName: string): Promise<void> => {
      await modal.getByRole("combobox", { name: triggerName }).click();
      await page.getByRole("option", { name: optionName, exact: true }).first().click();
    };

    // Shell layout: Classic Flush -> Inset Studio
    await pickOption("工作区外壳布局", "悬浮纸卡");
    await expect(page.locator("html")).toHaveAttribute("data-shell", "inset");

    // 4-tier surface: light -> dark -> dark-dimmed -> light-dimmed
    await pickOption("四阶明暗外观", "亮色");
    await expect(page.locator("html")).toHaveAttribute("data-surface", "light");
    await expect(page.locator("html")).not.toHaveClass(/dark/);

    await pickOption("四阶明暗外观", "深色");
    await expect(page.locator("html")).toHaveAttribute("data-surface", "dark");
    await expect(page.locator("html")).toHaveClass(/dark/);

    await pickOption("四阶明暗外观", "柔光深色");
    await expect(page.locator("html")).toHaveAttribute("data-surface", "dark-dimmed");
    await expect(page.locator("html")).toHaveClass(/dark/);

    await pickOption("四阶明暗外观", "柔光亮色");
    await expect(page.locator("html")).toHaveAttribute("data-surface", "light-dimmed");
    await expect(page.locator("html")).not.toHaveClass(/dark/);

    // ReaderFont & ReaderMeasure compact Selects
    await pickOption("默认阅读字体", "衬线 Serif");
    await expect(page.locator("html")).toHaveAttribute("data-reader-font", "serif");
    await pickOption("默认阅读字体", "无衬线 Sans");
    await expect(page.locator("html")).toHaveAttribute("data-reader-font", "sans");

    await pickOption("默认阅读栏宽", "专注窄栏 (672px)");
    await expect(page.locator("html")).toHaveAttribute("data-reader-measure", "65ch");
    await pickOption("默认阅读栏宽", "宽幅文档 (960px)");
    await expect(page.locator("html")).toHaveAttribute("data-reader-measure", "88ch");
    await pickOption("默认阅读栏宽", "标准阅读 (768px)");
    await expect(page.locator("html")).toHaveAttribute("data-reader-measure", "72ch");

    // Close modal and check alignment under Classic Flush
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await assertTopbarAlignment();

    // Switch back to Classic Flush through the same compact Select
    await page.keyboard.press(`${MOD_KEY}+Comma`);
    await expect(modal).toBeVisible();
    await modal.locator('aside[aria-label="设置导航"]').getByRole("button", { name: /^外观与主题/ }).click();
    await ensureAppearanceCustomizeOpen(page);
    await pickOption("工作区外壳布局", "经典平铺");
    await expect(page.locator("html")).toHaveAttribute("data-shell", "flush");
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);

    // Zero horizontal overflow across Desktop (1440x900), Tablet (768x1024), Mobile (390x844)
    const viewports = [
      { name: "desktop", width: 1440, height: 900 },
      { name: "tablet", width: 768, height: 1024 },
      { name: "mobile", width: 390, height: 844 },
    ] as const;

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of ["/daily", "/library", `/docs/${docId}`]) {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await expect(page.locator("h1").first()).toBeVisible();
        await waitForTwoFrames(page);
        await expectZeroHorizontalOverflow(page, `${route} at ${vp.name}`);
      }
    }
  });

  test("2. Settings Dual-Track: personal modal search, workspace /settings/ai RAG reindex & /settings/sync offline sync", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");
    await expect(page.getByRole("button", { name: /搜索或运行命令/ })).toBeVisible();
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();

    // `⌘,` opens the lightweight personal-preferences modal, which only owns personal sections
    await page.keyboard.press(`${MOD_KEY}+Comma`);
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    const prefsNav = modal.locator('aside[aria-label="设置导航"]');
    const filterInput = prefsNav.getByPlaceholder("搜索设置项…");
    await filterInput.fill("hover");
    await expect(modal.getByTestId("settings-search-hit-hover-peek")).toBeVisible();

    await filterInput.fill("rag");
    await expect(prefsNav.getByRole("button", { name: "外观与主题" })).toHaveCount(0);

    // Workspace governance never leaks into the personal modal; it is one explicit jump away
    await expect(modal.getByTestId("preferences-go-workspace-settings")).toBeVisible();
    await modal.getByTestId("preferences-go-workspace-settings").click();
    await expect(page).toHaveURL(/\/settings\/workspace/);
    await expect(modal).toHaveCount(0);

    // Workspace Intelligence / Hybrid RAG is a full-page track; index diagnostics fold into a disclosure
    await page.goto("/settings/ai");
    await expect(page.getByRole("heading", { name: "内置智能" })).toBeVisible();
    await page.locator('[data-setting-id="rag-tech-diagnostics"] button[aria-expanded]').click();
    await expect(page.getByText("Orama 混合检索引擎")).toBeVisible();
    await expect(page.getByText(/\d+ 篇文档 · \d+ 个空间 · \d+ 个标签/)).toBeVisible();

    // Trigger POST /api/v1/search/reindex (button is surfaced directly when unindexed docs exist,
    // or tucked behind the manual-maintenance disclosure when the index is already up to date).
    const reindexButton = page.getByRole("button", { name: "立即重建索引" });
    const manualToggle = page.getByRole("button", { name: "手动维护与重建索引" });
    await expect(reindexButton.or(manualToggle)).toBeVisible();
    if (!(await reindexButton.isVisible())) {
      await manualToggle.click();
    }
    const reindexPromise = page.waitForResponse(
      (res) => res.url().includes("/api/v1/search/reindex") && res.request().method() === "POST",
    );
    await reindexButton.click();
    const reindexResponse = await reindexPromise;
    expect(reindexResponse.status()).toBe(200);
    await expect(page.locator('[role="status"]', { hasText: "已完成索引：写入" })).toBeVisible();

    // Offline sync + Markdown mirror live on their own /settings/sync full-page track
    await page.goto("/settings/sync");
    await expect(page.getByRole("heading", { name: "离线缓存与同步" })).toBeVisible();

    // Misleading Yjs offline sync switch & status indicator were removed in Phase 0
    await expect(page.getByRole("switch", { name: "Yjs + IndexedDB 离线持久化" })).toHaveCount(0);
    await page.locator('[data-setting-id="sync-diagnostics"] button[aria-expanded]').click();
    await expect(page.getByRole("button", { name: "复制诊断信息" }).first()).toBeVisible();
    await page.getByRole("button", { name: "更多操作" }).first().click();
    await expect(page.getByRole("menuitem", { name: "校验并修复副本" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="sync-advanced-maintenance"] button[aria-expanded]').click();
    await expect(page.getByRole("button", { name: "立即重建副本" })).toBeVisible();
  });

  test("3. Super Cmd+K Hybrid Semantic Hub: Mode Toggle, URL Clip Ingest & Shift+Enter Split-Pane", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("cmdk");
    const docATitle = `混合语义主文档-${suffix}`;
    const docBTitle = `分屏对照目标文档-${suffix}`;

    const docARes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: docATitle,
          contentMarkdown: [
            `# ${docATitle}`,
            "",
            "采用混合语义向量索引与本地图谱关联架构，实现低延迟知识召回。",
          ].join("\n"),
          tags: ["rag", "hybrid"],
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
          title: docBTitle,
          contentMarkdown: `# ${docBTitle}\n\n这是通过 Cmd+K Shift+Enter 直接打开的分屏对照内容。`,
          tags: ["split"],
        },
      },
    );
    expect(docBRes.status).toBe(201);

    const reindexRes = await apiJson(request, "POST", "/api/v1/search/reindex");
    expect(reindexRes.status).toBe(200);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docAId}`);
    await expect(page.getByRole("heading", { name: docATitle })).toBeVisible();

    // Open Cmd+K and test Hybrid <-> Keyword toggle + semantic search result badge
    await page.keyboard.press(`${MOD_KEY}+k`);
    const cmdInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await expect(cmdInput).toBeVisible();

    const modeBtn = page.getByRole("button", { name: "切换检索模式" });
    await expect(modeBtn).toContainText("Hybrid 语义");

    await modeBtn.click();
    await expect(modeBtn).toContainText("关键词");

    await page.keyboard.press(`${MOD_KEY}+Shift+k`);
    await expect(modeBtn).toContainText("Hybrid 语义");

    await cmdInput.fill("混合语义向量");
    const hybridHitOption = page.getByRole("option", { name: new RegExp(docATitle) }).first();
    await expect(hybridHitOption).toBeVisible();
    await expect(hybridHitOption).toContainText(/混合匹配|语义相似/);

    // Paste URL into Cmd+K -> trigger URL clip ingest banner
    await cmdInput.fill("http://e2e-fixture.inkade.test/article");
    const clipActionOption = page
      .getByRole("option", { name: /剪藏此链接至收件箱/ })
      .first();
    await expect(clipActionOption).toBeVisible();
    await expect(clipActionOption).toContainText("http://e2e-fixture.inkade.test/article");

    await clipActionOption.click();
    await expect(page).toHaveURL(/\/docs\/doc_/);
    await expect(page.getByRole("heading", { name: "Playwright Mock Fixture Article" })).toBeVisible();
    await expect(page.locator(".inkade-prose")).toContainText("deterministic local fixture article");

    // Return to docA, open Inspector, then press Cmd+K -> search docB -> Shift+Enter opens Split-Pane and collapses Inspector
    await page.goto(`/docs/${docAId}`);
    await expect(page.getByRole("heading", { name: docATitle })).toBeVisible();
    const workspaceInspectorBtn = page.getByRole("button", { name: "切换右侧上下文检查器" });
    await workspaceInspectorBtn.click();
    await expect(page.getByRole("button", { name: "关闭检查器" })).toBeVisible();
    await expect(workspaceInspectorBtn).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press(`${MOD_KEY}+k`);
    const cmdInputSplit = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await cmdInputSplit.fill(docBTitle);
    const docBOption = page.getByRole("option", { name: new RegExp(docBTitle) }).first();
    await expect(docBOption).toBeVisible();

    await page.keyboard.press("Shift+Enter");

    // Inspector automatically collapsed and Split-Pane opened with docB
    await expect(page.getByRole("button", { name: "关闭检查器" })).toHaveCount(0);
    await expect(workspaceInspectorBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("button", { name: "关闭分栏" }).first()).toBeVisible();
    await expect(
      page.locator("aside", { hasText: "这是通过 Cmd+K Shift+Enter 直接打开的分屏对照内容" }),
    ).toBeVisible();
  });

  test("4. Daily-as-Inbox Studio: Week Ribbon, Reviewed Persistence, Focus Rail, Node Defer & Onboarding", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("daily");
    const today = getTodayLocalDate();
    const tomorrow = shiftDateString(today, 1);
    const createdTodayTitle = `今日新建聚焦文档-${suffix}`;
    const deferMenuTask = `菜单推迟任务-${suffix}`;
    const deferShortcutTask = `快捷键推迟节点-${suffix}`;

    const createdDoc = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: createdTodayTitle,
          contentMarkdown: `# ${createdTodayTitle}\n\n当日新建文档应自动出现在 Daily Focus Rail。`,
          tags: ["focus"],
        },
      },
    );
    expect(createdDoc.status).toBe(201);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");
    const outlineEditor = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(outlineEditor).toBeVisible();
    const outlineBox = await outlineEditor.boundingBox();
    expect(outlineBox).not.toBeNull();
    expect(outlineBox!.y).toBeLessThan(420);

    // OnboardingGuideCard is no longer pinned to permanent sidebar; opens cleanly from the help menu
    await expect(page.locator('[data-slot="onboarding-guide-card"]')).toHaveCount(0);
    await page.getByTestId("sidebar-help-menu-trigger").click();
    await page.getByRole("menuitem", { name: "快速上手引导" }).click();

    const onboardingCard = page.locator('[data-slot="onboarding-guide-card"]');
    await expect(onboardingCard).toBeVisible();
    await expect(onboardingCard).toContainText("0/4 已完成");
    await onboardingCard
      .getByRole("checkbox", { name: /标记步骤.*打开今日页/ })
      .click();
    await expect(onboardingCard).toContainText("1/4 已完成");

    await onboardingCard.getByRole("button", { name: "关闭新手引导卡片" }).click();
    await expect(onboardingCard).toHaveCount(0);
    expect(await page.evaluate(() => window.localStorage.getItem("inkade:onboarding:dismissed"))).toBe(
      "true",
    );

    await page.reload();
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();
    await expect(page.locator('[data-slot="onboarding-guide-card"]')).toHaveCount(0);

    // V8: daily-week-ribbon retired; date switching works via header Prev Day button & Calendar Heatmap Popover
    await expect(page.getByTestId("daily-week-ribbon")).toHaveCount(0);
    await page.getByRole("button", { name: "前一天" }).click();
    await expect(page).toHaveURL(/\/daily\/\d{4}-\d{2}-\d{2}$/);
    expect(page.url()).not.toContain(`/daily/${today}`);

    const calendarTrigger = page.getByRole("button", { name: "切换日期与热力图" });
    await calendarTrigger.click();
    await expect(page.getByText("近 90 天大纲热力日历")).toBeVisible();
    await calendarTrigger.click();
    await expect(page.getByText("近 90 天大纲热力日历")).toHaveCount(0);

    await page.locator("header").getByRole("button", { name: "今天", exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/daily/${today}`));

    // Reviewed toggle now folds into the header date popover; verify persistence across reload
    const dateNavTrigger = page.getByTestId("daily-header").getByRole("button", { name: "切换日期与热力图" });
    await dateNavTrigger.click();
    const reviewedToggle = page.getByTestId("daily-reviewed-toggle");
    await expect(reviewedToggle).toBeVisible();
    if ((await reviewedToggle.getAttribute("aria-pressed")) !== "true") {
      await Promise.all([
        page.waitForResponse(
          (res) =>
            ((res.url().includes("/api/v1/documents/") && res.request().method() === "PATCH") ||
              (res.url().endsWith("/api/v1/sync/push") && res.request().method() === "POST")) &&
            res.status() === 200,
        ),
        reviewedToggle.click(),
      ]);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("daily-inline-date-strip")).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();
    await dateNavTrigger.click();
    await expect(page.getByTestId("daily-reviewed-toggle")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");

    const dailyApiRes = await apiJson<{ document: { properties: Record<string, unknown> | null } }>(
      request,
      "GET",
      `/api/v1/documents/daily/${today}`,
    );
    expect(dailyApiRes.status).toBe(200);
    expect(typeof dailyApiRes.body.document.properties?.["reviewedAt"]).toBe("string");

    // Focus Rail starts collapsed by default; the ⋯ menu is the single switch track that opens it
    await expect(page.getByTestId("daily-focus-rail")).toHaveCount(0);
    await page.getByTestId("daily-header").getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "展开 / 收起今日焦点面板" }).click();
    await page.keyboard.press("Escape");
    const focusRail = page.getByTestId("daily-focus-rail");
    await expect(focusRail).toBeVisible();
    await expect(focusRail).toContainText(createdTodayTitle);

    const editor = page.locator(".inkade-pm-outliner .ProseMirror");
    await page.getByRole("button", { name: "新建节点" }).click();
    await page.keyboard.insertText(deferMenuTask);
    await page.keyboard.press(`${MOD_KEY}+Enter`);

    const menuNode = editor.locator("[data-outline-item]", { hasText: deferMenuTask }).first();
    await expect(menuNode).toHaveAttribute("data-node-id", /^nod_/);
    const sourceNodeId = await menuNode.getAttribute("data-node-id");
    expect(sourceNodeId).toMatch(/^nod_/);

    // Defer via left-gutter handle action menu -> "推迟至明日"
    await menuNode.hover();
    await menuNode.locator('[data-outline-handle="true"]').click();
    const deferMenu = page.locator('[data-inkade-node-menu="true"]');
    await expect(deferMenu).toBeVisible();
    await deferMenu.getByRole("menuitem", { name: /推迟至明日/ }).click();

    await expect(menuNode).toHaveAttribute("data-node-id", sourceNodeId!);
    await expect(menuNode).toContainText(`已推迟 → ${tomorrow}`);

    // Also test Alt+Enter quick defer on a second node
    await page.getByRole("button", { name: "新建节点" }).click();
    await page.keyboard.insertText(deferShortcutTask);
    const shortcutNode = editor.locator("[data-outline-item]", { hasText: deferShortcutTask }).first();
    await expect(shortcutNode).toHaveAttribute("data-node-id", /^nod_/);
    const shortcutNodeId = await shortcutNode.getAttribute("data-node-id");
    await page.keyboard.press("Alt+Enter");

    await expect(shortcutNode).toHaveAttribute("data-node-id", shortcutNodeId!);
    await expect(shortcutNode).toContainText(`已推迟 → ${tomorrow}`);

    // Navigate to tomorrow's daily view -> verify both deferred clones appear
    await page.goto(`/daily/${tomorrow}`);
    const tomorrowEditor = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(tomorrowEditor).toContainText(deferMenuTask);
    await expect(tomorrowEditor).toContainText(deferShortcutTask);
  });

  test("5. Object Studio Multi-View Library: List/Grid/Table, Column Sort, Typed Properties & SavedView", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("lib");
    const alphaTitle = `Alpha对象文档-${suffix}`;
    const zetaTitle = `Zeta对象文档-${suffix}`;
    const viewName = `对象表格视图-${suffix}`;

    const alphaRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: alphaTitle,
          contentMarkdown: `# ${alphaTitle}\n\n带结构化属性的 Alpha 文档。`,
          tags: [`studio-${suffix}`, "props"],
          properties: {
            status: "in_review",
            wordGoal: 3200,
            audience: "engineers",
          },
        },
      },
    );
    expect(alphaRes.status).toBe(201);

    const zetaRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: zetaTitle,
          contentMarkdown: `# ${zetaTitle}\n\n用于验证列头排序与 SavedView 持久化。`,
          tags: [`studio-${suffix}`],
          properties: {
            status: "published",
            wordGoal: 1500,
          },
        },
      },
    );
    expect(zetaRes.status).toBe(201);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");
    await expect(page.getByRole("heading", { name: "资料库" })).toBeVisible();

    // Library list defaults to split preview (LibrarySplitMasterDetail); toggle Display -> showSplitPreview to test full-width list
    await expect(page.getByTestId("library-list-pane")).toBeVisible();
    await expect(page.getByTestId("library-full-width-list")).toHaveCount(0);
    await page.getByTestId("view-display-trigger").click();
    await page.getByRole("switch", { name: "开启分栏预览" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("library-full-width-list")).toBeVisible();
    await page.getByTestId("library-filter-trigger").click();
    await page.locator('[data-filter-dimension="tag"]').click();
    await page.locator(`[data-filter-value="studio-${suffix}"]`).click();
    await expect(page.getByTestId("library-active-filter-chips")).toBeVisible();
    await expect(page.getByText(alphaTitle).first()).toBeVisible();
    await expect(page.getByText(zetaTitle).first()).toBeVisible();

    // Switch List -> Grid, opt into showing typed properties (V8 defaults showProperties to false)
    const viewSwitcher = page.locator('[aria-label="视图模式"]');
    await viewSwitcher.getByRole("button", { name: "卡片墙" }).click();
    await page.getByRole("button", { name: "显示选项 (⇧V)" }).click();
    const displayPopover = page.locator(
      '[data-control-ui="popover"][data-slot="content"][data-open]',
    );
    await expect(displayPopover).toBeVisible();
    await displayPopover.getByRole("switch", { name: "显示结构化属性" }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator("main").getByText("in_review").first()).toBeVisible();
    await expect(page.locator("main").getByText("3200").first()).toBeVisible();

    // Switch Grid -> Table
    await viewSwitcher.getByRole("button", { name: "属性表" }).click();
    const table = page.locator("table");
    await expect(table).toBeVisible();
    await expect(table.getByText("in_review").first()).toBeVisible();
    await expect(table.getByText("3200").first()).toBeVisible();

    // Click sortable Title column header -> ascending (Alpha before Zeta), then descending (Zeta before Alpha)
    const titleHeaderBtn = table.locator("thead").getByRole("button", { name: "标题" });
    await titleHeaderBtn.click();
    await expect(table.locator("tbody tr").nth(0)).toContainText(alphaTitle);
    await expect(table.locator("tbody tr").nth(1)).toContainText(zetaTitle);

    await titleHeaderBtn.click();
    await expect(table.locator("tbody tr").nth(0)).toContainText(zetaTitle);
    await expect(table.locator("tbody tr").nth(1)).toContainText(alphaTitle);

    // Click sortable Updated column header
    await table.locator("thead").getByRole("button", { name: "更新于" }).click();
    await expect(table.locator("tbody tr")).toHaveCount(2);

    // Create a SavedView from the active-filter chips bar ("保存为视图") and persist viewMode + sort into it
    await page
      .getByTestId("library-active-filter-chips")
      .getByRole("button", { name: "保存为视图" })
      .click();
    const svDialog = page.getByRole("dialog");
    await expect(svDialog).toBeVisible();
    await svDialog.getByPlaceholder("例如：未读调研文章").fill(viewName);
    await svDialog.getByTestId("saved-view-advanced-toggle").click();
    await expect(svDialog.getByText(`studio-${suffix}`, { exact: true })).toBeVisible();
    await svDialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(svDialog).toHaveCount(0);

    // Open the SavedView from the left sidebar
    const sidebarViewBtn = page.locator("aside").getByRole("button", { name: viewName }).first();
    await expect(sidebarViewBtn).toBeVisible();
    await sidebarViewBtn.click();
    await expect(page).toHaveURL(/\/library\?viewId=/);

    // Ensure Table + Title asc is configured, then save layout to SavedView
    await page.locator('[aria-label="视图模式"]').getByRole("button", { name: "属性表" }).click();
    const savedTable = page.locator("table");
    await expect(savedTable).toBeVisible();
    await savedTable.locator("thead").getByRole("button", { name: "标题" }).click();
    await expect(savedTable.locator("tbody tr").nth(0)).toContainText(alphaTitle);

    await page.getByTestId("library-header-more-menu").click();
    const saveLayoutItem = page.getByRole("menuitem", { name: "保存视图布局" });
    await expect(saveLayoutItem).toBeVisible();
    await saveLayoutItem.click();
    await expect(page.getByText("视图布局已更新").first()).toBeVisible();

    // Reset local viewMode to list, leave to /daily, then reopen SavedView -> table + title asc persists
    await page.evaluate(() => {
      const raw = window.localStorage.getItem("inkade:preferences:v1");
      const parsed = raw ? (JSON.parse(raw) as { state?: { preferences?: { library?: { viewMode?: string } } } }) : null;
      if (parsed?.state?.preferences?.library) {
        parsed.state.preferences.library.viewMode = "list";
        window.localStorage.setItem("inkade:preferences:v1", JSON.stringify(parsed));
      }
    });
    await page.goto("/daily");
    await page.locator("aside").getByRole("button", { name: viewName }).first().click();

    await expect(page.locator("table")).toBeVisible();
    await expect(page.locator("table tbody tr").nth(0)).toContainText(alphaTitle);
    await expect(page.locator("table tbody tr").nth(1)).toContainText(zetaTitle);
  });

  test("6. Long-Form Reading: Sidebar Outline, Tick Scrubber, Status Bar, Inspector Related/Attachments & @ Inline Creation", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("read");
    const mainTitle = `长文研读工作室-${suffix}`;
    const siblingTitle = `语义关联架构指南-${suffix}`;
    const quickLinkTitle = `QuickLinkedDoc_${suffix}`;
    const attachmentName = `spec-notes-${suffix}.txt`;

    const siblingRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: siblingTitle,
          contentMarkdown: [
            `# ${siblingTitle}`,
            "",
            "深入剖析 Inkade 双引擎架构、SQLite FTS5 词法评分与 128 维语义向量倒排融合索引机制。",
          ].join("\n"),
          tags: ["architecture", "rag"],
        },
      },
    );
    expect(siblingRes.status).toBe(201);

    const fillerParagraph =
      "Inkade 采用双引擎存储模型，同时保障大纲节点的稳定引用与长文 Markdown 修订快照的可追溯性。".repeat(
        4,
      );

    const mainRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: mainTitle,
          contentMarkdown: [
            `# ${mainTitle}`,
            "",
            "## 第一章 双引擎架构总览",
            "",
            "深入剖析 Inkade 双引擎架构、SQLite FTS5 词法评分与 128 维语义向量倒排融合索引机制。",
            "",
            fillerParagraph,
            "",
            "### 1.1 节点与修订隔离",
            "",
            fillerParagraph,
            "",
            "## 第二章 混合检索与图谱验证",
            "",
            fillerParagraph,
            "",
            "末尾编辑占位段落。",
          ].join("\n"),
          tags: ["architecture", "rag"],
        },
      },
    );
    expect(mainRes.status).toBe(201);
    const mainDocId = mainRes.body.document.id;

    // Upload an attachment linked to mainDocId
    const attachRes = await apiJson<{ attachment: { id: string } }>(
      request,
      "POST",
      "/api/v1/attachments",
      {
        data: {
          documentId: mainDocId,
          filename: attachmentName,
          mimeType: "text/plain",
          contentBase64: Buffer.from(`Attachment content for ${suffix}`, "utf8").toString("base64"),
        },
      },
    );
    expect(attachRes.status).toBe(201);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${mainDocId}`);
    await expect(page.getByRole("heading", { name: mainTitle })).toBeVisible();

    // Document Outline TOC in shared right rail via top header trigger
    await page.getByRole("button", { name: "文档大纲" }).click();

    const sidebarAside = page.locator('[data-slot="app-right-rail"]');
    await expect(sidebarAside).toBeVisible();
    await expect(sidebarAside.getByText("本页目录")).toBeVisible();
    const outlineHeadingBtn = sidebarAside.getByRole("button", { name: "第二章 混合检索与图谱验证" });
    await expect(outlineHeadingBtn).toBeVisible();
    await outlineHeadingBtn.click();

    const targetHeading = page.getByRole("heading", { name: "第二章 混合检索与图谱验证" });
    await expect(targetHeading).toBeInViewport();

    // Right-edge outline-tick-scrubber (>= 2 ticks + hover TOC card)
    const scrubber = page.getByTestId("outline-tick-scrubber");
    await expect(scrubber).toBeVisible();
    const ticks = scrubber.locator("> div").first().locator("button");
    expect(await ticks.count()).toBeGreaterThanOrEqual(2);

    await scrubber.hover();
    const floatingToc = scrubber.locator("> div").nth(1);
    await expect(floatingToc).toBeVisible();
    await expect(floatingToc).toContainText("第一章 双引擎架构总览");
    await expect(floatingToc).toContainText("第二章 混合检索与图谱验证");

    // The bottom document-status-bar is retired; reading stats + revision history now live in the Inspector
    await expect(page.getByTestId("document-status-bar")).toHaveCount(0);

    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    const inspectorAside = page
      .locator("aside")
      .filter({ has: page.getByRole("button", { name: "关闭检查器" }) });
    await expect(inspectorAside).toBeVisible();

    // Activity tab carries the exact word/char count + reading time + real revision history + attachments
    const activityTab = inspectorAside.getByRole("tab", { name: /^动态与信息/ });
    await activityTab.click();
    await expect(activityTab).toHaveAttribute("aria-selected", "true");
    await expect(inspectorAside.getByText(/\d+ 词 · \d+ 字符/)).toBeVisible();
    await expect(inspectorAside.getByText(/约 \d+ 分钟阅读/)).toBeVisible();
    await expect(inspectorAside.locator('[data-inspector-section="revisions"]')).toBeVisible();
    await expect(inspectorAside.locator("[data-revision-version]").first()).toBeVisible();
    await expect(inspectorAside).not.toContainText("Yjs/IndexedDB 本地同步");

    // Switch Inspector to Relations tab -> honest keyword/backlink related notes with a stated reason
    await inspectorAside.getByRole("tab", { name: /^关系/ }).click();
    await expect(inspectorAside.getByText("相关笔记（关键词与双链关联）")).toBeVisible();
    await expect(inspectorAside.getByText(siblingTitle).first()).toBeVisible({ timeout: 10_000 });
    await expect(inspectorAside.getByText(/关键词相似|同标签|反向链接/).first()).toBeVisible();

    // Switch Inspector to Activity tab -> verify Attachments collapsible
    await inspectorAside.getByRole("tab", { name: /^动态与信息/ }).click();
    const attachmentsTrigger = inspectorAside.getByRole("button", { name: /文档附件/ });
    await expect(attachmentsTrigger).toBeVisible();
    await attachmentsTrigger.click();
    await expect(inspectorAside.getByText(attachmentName)).toBeVisible();

    // Close Inspector before editing
    await page.getByRole("button", { name: "关闭检查器" }).click();

    // Modeless editing: ProseMirror is directly active -> type @QuickLinkedDoc -> click "+ 新建文章并嵌入引用"
    const pm = page.locator(".ProseMirror");
    await expect(pm).toBeVisible();

    await pm.locator("p", { hasText: "末尾编辑占位段落" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(` @${quickLinkTitle}`);

    await expect(page.getByText("引用或新建对象")).toBeVisible();
    const createArticleOption = page.getByRole("button", { name: /新建文章并嵌入引用/ }).first();
    await expect(createArticleOption).toBeVisible();

    const createDocPromise = page.waitForResponse(
      (res) => res.url().endsWith("/api/v1/documents") && res.request().method() === "POST",
    );
    await createArticleOption.click();
    const createDocResp = await createDocPromise;
    expect(createDocResp.status()).toBe(201);

    await expect(
      pm.locator(`span[data-type="inkade-wikilink"][data-target="${quickLinkTitle}"]`),
    ).toBeVisible();

    // Persist the inline wikilink edit unconditionally via Mod+S and verify server persistence before navigating
    const savePatchPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/v1/documents/${mainDocId}`) &&
        res.request().method() === "PATCH",
    );
    await page.keyboard.press(`${MOD_KEY}+s`);
    const savePatchRes = await savePatchPromise;
    expect(savePatchRes.status()).toBe(200);
    await expect(page.getByText(/已(?:自动)?保存/).first()).toBeVisible();

    const savedMainDoc = await apiJson<{ document: { contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${mainDocId}`,
    );
    expect(savedMainDoc.status).toBe(200);
    expect(savedMainDoc.body.document.contentMarkdown).toContain(`[[${quickLinkTitle}]]`);

    const renderedLink = page.locator(".inkade-prose button", { hasText: quickLinkTitle }).first();
    await expect(renderedLink).toBeVisible();
    await renderedLink.click();
    await expect(page).toHaveURL(/\/docs\/doc_/);
    await expect(page.getByRole("heading", { name: quickLinkTitle, exact: true })).toBeVisible();
  });
});
