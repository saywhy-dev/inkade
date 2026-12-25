import {
  apiJson,
  expect,
  getTodayLocalDate,
  hardDeleteDocumentViaTrash,
  MOD_KEY,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { expectZeroHorizontalOverflow, selectSkin, waitForTwoFrames } from "./helpers/ui.ts";

test.describe("V8 UX Craft Architecture & Layout Gates", () => {
  test("single <=48px topbar, 228px sidebar, mutual-exclusive right rail, quiet tasks, zero overflow & embed fallback", async ({
    page,
    request,
    seeder,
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
    seeder.trackDocument(docId);

    const taskRes = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          title: taskTitle,
          priority: "p1",
        },
      },
    );
    expect(taskRes.status).toBe(201);
    seeder.trackTask(taskRes.body.task.id);

    const mainRoutes = [
      "/daily",
      "/tasks",
      "/library",
      `/docs/${docId}`,
      "/inbox",
      "/projects",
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
        page.locator('[data-testid="daily-open-composer-btn"], main h1, main h2, main table, main [data-slot="task-item-card"], [data-slot="view-header-bar"]').first(),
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
      await expect(page.locator('[data-slot="view-header-bar-inline"]')).toHaveCount(0);

      // Zero removed V7 clutter elements
      await expect(page.locator('[data-testid="daily-week-ribbon"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="workspace-width-toggle"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="topbar-quiet-activity-pill"]')).toHaveCount(0);
      await expect(sidebarAside.locator('[data-testid="onboarding-guide-card"]')).toHaveCount(0);

      await assertZeroHorizontalOverflow(route);
    }

    // 2. Strict right-rail mutual exclusivity across Focus Rail, TOC, and Inspector
    await page.goto("/daily");
    await page.getByTestId("daily-header").getByRole("button", { name: "更多操作" }).click();
    const focusMenuItem = page.getByRole("menuitem", { name: "展开 / 收起今日焦点面板" });
    await expect(focusMenuItem).toBeVisible();
    await focusMenuItem.click();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="daily-focus-rail"]')).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);

    await page.keyboard.press(`${MOD_KEY}+.`);
    await expect(page.getByRole("button", { name: "关闭检查器" })).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="daily-focus-rail"]')).toHaveCount(0);
    await page.getByRole("button", { name: "关闭检查器" }).click();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(0);

    await page.goto(`/docs/${docId}`);
    const tocToggle = page.getByRole("button", { name: "文档大纲" });
    await expect(tocToggle).toBeVisible();
    await tocToggle.click();
    await expect
      .poll(() => page.locator('[data-slot="app-right-rail"]').count())
      .toBeLessThanOrEqual(1);
    await page.keyboard.press(`${MOD_KEY}+.`);
    await expect(page.getByRole("button", { name: "关闭检查器" })).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);
    await page.getByRole("button", { name: "关闭检查器" }).click();

    // 3. Tasks List quiet defaults (QuickAdd collapsed, `n` reveals) & unboxed task rows
    await page.goto("/tasks");
    const taskCard = page.locator('[data-slot="task-item-card"]', { hasText: taskTitle });
    await expect(taskCard).toBeVisible();
    const borderLeftWidth = await taskCard.evaluate(
      (el) => window.getComputedStyle(el).borderLeftWidth,
    );
    expect(borderLeftWidth).toBe("0px");

    await waitForTwoFrames(page);
    const taskCenteringDelta = await taskCard.evaluate((card) => {
      const toggle = card.querySelector('[data-testid="task-complete-toggle"]');
      const title = card.querySelector('[data-testid="task-card-title-text"]');
      if (!(toggle instanceof HTMLElement) || !(title instanceof HTMLElement)) return null;
      const toggleBox = toggle.getBoundingClientRect();
      const titleBox = title.getBoundingClientRect();
      return Math.abs(
        (toggleBox.top + toggleBox.bottom) / 2 - (titleBox.top + titleBox.bottom) / 2,
      );
    });
    expect(taskCenteringDelta, "task complete toggle and title must share a vertical centerline").not.toBeNull();
    expect(taskCenteringDelta ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(2.5);

    const quickCaptureDialog = page.getByTestId("quick-capture-dialog");
    await expect(quickCaptureDialog).toHaveCount(0);
    await page.keyboard.press("n");
    await expect(quickCaptureDialog).toBeVisible();
    const quickTitleInput = quickCaptureDialog.getByTestId("quick-capture-title-input");
    await expect(quickTitleInput).toBeVisible();
    await expect(quickTitleInput).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(quickCaptureDialog).toHaveCount(0);

    await page.goto("/daily");
    const focusRows = page.locator('[data-testid="daily-today-focus"] li');
    if ((await focusRows.count()) > 0) {
      const focusRow = focusRows.first();
      await expect(focusRow.locator('[role="checkbox"]')).toBeVisible();
      await waitForTwoFrames(page);
      const dailyCenteringDelta = await focusRow.evaluate((row) => {
        const toggle = row.querySelector('[role="checkbox"]');
        const title = row.querySelector("button span:last-child");
        if (!(toggle instanceof HTMLElement) || !(title instanceof HTMLElement)) return null;
        const toggleBox = toggle.getBoundingClientRect();
        const titleBox = title.getBoundingClientRect();
        return Math.abs(
          (toggleBox.top + toggleBox.bottom) / 2 - (titleBox.top + titleBox.bottom) / 2,
        );
      });
      expect(dailyCenteringDelta, "daily focus checkbox and title must share a vertical centerline").not.toBeNull();
      expect(dailyCenteringDelta ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(2.5);
    }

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

    // 5. Mode B Embed with hide=topbar renders inline ViewHeaderBar cleanly
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const embedRoute of [
      "/daily?embed=1&hide=sidebar,topbar,mobileNav",
      "/library?embed=1&hide=sidebar,topbar,mobileNav",
    ]) {
      await page.goto(embedRoute);
      await expect(page.locator('nav[aria-label="当前位置面包屑"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="view-header-bar-inline"]')).toBeVisible();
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
            data: { library: { viewMode: "list" } },
          });
          await page.goto(route);
          const switcher = page.locator('[aria-label="视图模式"]').first();
          await expect(switcher).toBeVisible();
          const base = await switcher.boundingBox();
          expect(base).not.toBeNull();

          for (const modeLabel of ["卡片墙", "属性表", "看板", "列表"]) {
            const modeBtn = switcher.getByRole("button", { name: modeLabel, exact: true });
            await modeBtn.click();
            await expect(modeBtn).toHaveAttribute("aria-pressed", "true");
            await waitForTwoFrames(page);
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

            await expectZeroHorizontalOverflow(
              page,
              `${vp.width}x${vp.height} ${route} -> ${modeLabel}`,
            );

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
        data: { tasks: { viewMode: "list", boardGroupBy: "schedule" } },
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

      // Clicking on-demand add button opens prefilled QuickCapture modal, Escape dismisses cleanly
      const todayCol = boardView.locator('[data-board-column="schedule:today"]');
      await expect(todayCol).toBeVisible();
      await todayCol.getByRole("button", { name: "添加待办" }).click();
      const boardQuickCapture = page.getByTestId("quick-capture-dialog");
      await expect(boardQuickCapture).toBeVisible();
      const boardTitleInput = boardQuickCapture.getByTestId("quick-capture-title-input");
      await expect(boardTitleInput).toBeVisible();
      await expect(boardTitleInput).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(boardQuickCapture).toHaveCount(0);

      // Default schedule mode fits cleanly at 1440px without horizontal overflow on the track
      const trackOverflow = await boardView.evaluate((el) => {
        const track = el.querySelector(".overflow-x-auto");
        return track ? track.scrollWidth - track.clientWidth : 0;
      });
      expect(trackOverflow).toBeLessThanOrEqual(2);

      // Switch back to list so preferences stay tidy
      await tasksHeader.getByRole("button", { name: "清单", exact: true }).click();

      // 3. WorkspaceTabStrip sits cleanly ABOVE TopHeaderBar when >=2 tabs are visible (opt-in via Preferences -> General)
      await page.keyboard.press(`${MOD_KEY}+,`);
      const prefsModal = page.locator('[role="dialog"]').first();
      await expect(prefsModal).toBeVisible();
      await prefsModal.getByRole("button", { name: "通用" }).click();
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
        data: {
          layout: { enableWorkspaceTabs: origEnableTabs },
          library: { viewMode: "list" },
          tasks: { viewMode: "list", boardGroupBy: "schedule" },
        },
      });
      await hardDeleteDocumentViaTrash(request, docAId);
      await hardDeleteDocumentViaTrash(request, docBId);
    }
  });

  test("V8.2 Pure Hero, 3-Tab Editable Inspector Persistence & Adaptive 3/4-Column Layout Gate", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("v82gate");
    const docTitle = `V8.2 纯净正文与三栏属性验证-${suffix}`;
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const docRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: docTitle,
          contentMarkdown: `# ${docTitle}\n\n正文保持极简纯白画布，属性与标签统一收口至右侧 Inspector。`,
          tags: ["v82", "hero"],
        },
      },
    );
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id;

    const assertZeroHorizontalOverflow = async (label: string): Promise<void> => {
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        overflow.scrollWidth,
        `horizontal overflow on ${label} (${overflow.innerWidth}px)`,
      ).toBeLessThanOrEqual(overflow.innerWidth + 1);
    };

    try {
      // 1. V9 Document Hero Meta Gate (inline Space/Tag/Schema strip <= 36px at rest)
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/docs/${docId}`);
      const hero = page.getByTestId("document-hero");
      await expect(hero).toBeVisible();
      await expect(hero).toContainText(docTitle);
      const metaStrip = hero.getByTestId("inline-document-meta-strip");
      await expect(metaStrip).toBeVisible();
      await expect(metaStrip.getByTestId("doc-meta-space-select")).toBeVisible();
      await expect(metaStrip.getByTestId("doc-meta-tags")).toBeVisible();
      await expect(metaStrip.getByTestId("doc-meta-add-tag-btn")).toBeVisible();
      const metaBox = await metaStrip.boundingBox();
      expect(metaBox).not.toBeNull();
      expect(metaBox!.height).toBeLessThanOrEqual(36);
      await expect(metaStrip.getByTestId("doc-meta-tags").getByText("v82", { exact: true })).toBeVisible();

      // 2. Hero Metadata Persistence + Orthogonal 4-Tab Inspector Gate
      const tagPatch = page.waitForResponse(
        (res) =>
          (res.url().includes(`/api/v1/documents/${docId}`) && res.request().method() === "PATCH") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST"),
      );
      await metaStrip.getByTestId("doc-meta-add-tag-btn").click();
      const tagInput = page.getByTestId("doc-meta-tag-input");
      await expect(tagInput).toBeVisible();
      await tagInput.fill("v82persisted");
      await tagInput.press("Enter");
      await tagPatch;
      await expect(metaStrip.getByTestId("doc-meta-tags").getByText("v82persisted")).toBeVisible();

      const propPatch = page.waitForResponse(
        (res) =>
          (res.url().includes(`/api/v1/documents/${docId}`) && res.request().method() === "PATCH") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST"),
      );
      await metaStrip.getByTestId("doc-meta-props-toggle").click();
      const propsAddForm = hero.getByTestId("doc-props-add-form");
      await expect(propsAddForm).toBeVisible();
      await propsAddForm.getByPlaceholder("属性名，如 status").fill("reviewer");
      await propsAddForm.getByPlaceholder("属性值，如 reviewed").fill("v82-ok");
      await propsAddForm.getByRole("button", { name: "添加", exact: true }).click();
      await propPatch;
      await expect(hero.getByTestId("doc-hero-properties-grid").getByText("v82-ok")).toBeVisible();

      await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
      const inspectorAside = page
        .locator("aside")
        .filter({ has: page.getByRole("button", { name: "关闭检查器" }) });
      await expect(inspectorAside).toBeVisible();

      const outlineTab = inspectorAside.locator('[data-inspector-tab="outline"]');
      const annotationsTab = inspectorAside.locator('[data-inspector-tab="annotations"]');
      const relTab = inspectorAside.locator('[data-inspector-tab="relations"]');
      const activityTab = inspectorAside.locator('[data-inspector-tab="activity"]');
      await expect(outlineTab).toHaveAttribute("aria-selected", "true");
      await expect(annotationsTab).toBeVisible();
      await expect(relTab).toBeVisible();
      await expect(activityTab).toBeVisible();
      await expect(inspectorAside.locator('[data-inspector-tab="properties"]')).toHaveCount(0);

      await annotationsTab.click();
      await expect(annotationsTab).toHaveAttribute("aria-selected", "true");
      await relTab.click();
      await expect(relTab).toHaveAttribute("aria-selected", "true");
      await activityTab.click();
      await expect(activityTab).toHaveAttribute("aria-selected", "true");

      await page.reload();
      const reloadedHero = page.getByTestId("document-hero");
      await expect(reloadedHero.getByTestId("doc-meta-tags").getByText("v82persisted")).toBeVisible();
      await expect(reloadedHero.getByTestId("doc-hero-properties-grid")).toHaveCount(0);
      await reloadedHero.getByTestId("doc-meta-props-toggle").click();
      await expect(reloadedHero.getByTestId("doc-hero-properties-grid").getByText("v82-ok")).toBeVisible();
      await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
      await expect(inspectorAside).toBeVisible();

      // 3. Adaptive 3/4-Column Layout Gate
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.goto(`/library?view=list&doc=${docId}`);
      await expect(page.getByTestId("document-header")).toBeVisible();
      if ((await page.locator('[data-slot="app-right-rail"]').count()) === 0) {
        await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
      }
      const sidebarAside = page
        .locator("aside")
        .filter({ has: page.getByRole("button", { name: "工作区菜单" }) });
      await expect(sidebarAside).toBeVisible();
      await expect(page.getByTestId("library-list-pane")).toBeVisible();
      await expect(page.getByTestId("document-header")).toBeVisible();
      await expect(page.locator('[data-slot="app-right-rail"]')).toBeVisible();
      await assertZeroHorizontalOverflow("1600x900 4-column list+doc+inspector");

      // Shrink below 2xl (1536px) -> middle list pane auto-collapses to keep 3-column reading comfort
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByTestId("library-list-pane")).toHaveCount(0);
      const toggleListBtn = page.getByTestId("toggle-list-pane-btn");
      await expect(toggleListBtn).toBeVisible();
      await assertZeroHorizontalOverflow("1280x800 auto-collapsed 3-column");

      // Expanding middle list closes right rail cleanly
      await toggleListBtn.click();
      await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(0);
      await expect(page.getByTestId("library-list-pane")).toBeVisible();
      await assertZeroHorizontalOverflow("1280x800 restored 3-column");

      expect(pageErrors).toEqual([]);
    } finally {
      await hardDeleteDocumentViaTrash(request, docId);
    }
  });

  test("Wave 4D geometric gates: Inbox tabs & Open Full Doc fit without clipping, Library list uses blocky SegmentedControl, and Inbox system row selection causes zero horizontal shift", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("w4dgeom");
    const clipRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_inbox",
          kind: "clip",
          title: `W4D Clip-${suffix}`,
          sourceUrl: `https://example.com/${suffix}`,
          contentMarkdown: `Clip body for Wave 4D geometric verification (${suffix}).`,
        },
      },
    );
    expect(clipRes.status).toBe(201);
    const clipId = clipRes.body.document.id;

    const articleRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `W4D Article-${suffix}`,
          contentMarkdown: `# W4D Article-${suffix}\n\nSeeded article for Library filter gate.`,
        },
      },
    );
    expect(articleRes.status).toBe(201);
    const articleId = articleRes.body.document.id;

    const hostDocRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "outline",
          title: `W4D Threads Doc-${suffix}`,
          contentMarkdown: `# W4D Threads Doc-${suffix}`,
        },
      },
    );
    expect(hostDocRes.status).toBe(201);
    const hostDocId = hostDocRes.body.document.id;

    const b1 = await apiJson<{ binding: { id: string } }>(request, "POST", "/api/v1/thread-bindings", {
      data: {
        target: { entityType: "document", entityId: hostDocId },
        adeKind: "bb",
        externalThreadId: `w4d-t1-${suffix}`,
        title: `W4D Alpha-${suffix}`,
        status: "failed",
      },
    });
    const b2 = await apiJson<{ binding: { id: string } }>(request, "POST", "/api/v1/thread-bindings", {
      data: {
        target: { entityType: "document", entityId: hostDocId },
        adeKind: "paseo",
        externalThreadId: `w4d-t2-${suffix}`,
        title: `W4D Beta-${suffix}`,
        status: "failed",
      },
    });
    expect(b1.status).toBe(201);
    expect(b2.status).toBe(201);

    try {
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1280, height: 800 },
        { width: 1024, height: 768 },
      ]) {
        await page.setViewportSize(vp);

        // 1. Inbox 3 primary queues (clips / exceptions / digest) + 2 fixed secondary entries (snoozed / system) zero clipping + "打开全文" button fully visible inside viewport & detail pane
        await page.goto("/inbox?tab=clips");
        const inboxPane = page.getByTestId("inbox-list-pane");
        await expect(inboxPane).toBeVisible();
        const tablist = inboxPane.getByTestId("inbox-filter-tabs");
        await expect(tablist).toBeVisible();
        const tabMetrics = await tablist.evaluate((el) => {
          const listRect = el.getBoundingClientRect();
          const primaryTabs = Array.from(el.querySelectorAll('[data-slot="segmented-control-item"]'));
          const secondaryBtns = [
            el.querySelector('[data-testid="inbox-pill-tab-snoozed"]'),
            el.querySelector('[data-testid="inbox-pill-tab-system"]'),
          ].filter((node): node is Element => Boolean(node));
          return {
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            listLeft: listRect.left,
            listRight: listRect.right,
            primaryCount: primaryTabs.length,
            secondaryCount: secondaryBtns.length,
            tabRects: [...primaryTabs, ...secondaryBtns].map((tab) => {
              const r = tab.getBoundingClientRect();
              return { left: r.left, right: r.right, width: r.width };
            }),
          };
        });
        expect(tabMetrics.primaryCount).toBe(3);
        expect(tabMetrics.secondaryCount).toBe(2);
        expect(tabMetrics.scrollWidth).toBeLessThanOrEqual(tabMetrics.clientWidth + 1);
        for (const rect of tabMetrics.tabRects) {
          expect(rect.width).toBeGreaterThan(24);
          expect(rect.left).toBeGreaterThanOrEqual(tabMetrics.listLeft - 1);
          expect(rect.right).toBeLessThanOrEqual(tabMetrics.listRight + 1);
        }

        await inboxPane.getByText(`W4D Clip-${suffix}`).first().click();
        const openFullBtn = page.getByTestId("inbox-open-full-doc-btn");
        await expect(openFullBtn).toBeVisible();
        const btnBox = await openFullBtn.boundingBox();
        expect(btnBox).not.toBeNull();
        expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(vp.width - 1);
        const moreActionsBtn = page.getByTestId("inbox-clip-more-actions");
        await expect(moreActionsBtn).toBeVisible();
        const moreBox = await moreActionsBtn.boundingBox();
        expect(moreBox).not.toBeNull();
        expect(moreBox!.x + moreBox!.width).toBeLessThanOrEqual(vp.width - 1);

        // 2. Library list defaults to split preview (LibrarySplitMasterDetail); toggling Display -> showSplitPreview reveals full-width single column
        await page.goto("/library?view=list");
        await expect(page.getByTestId("library-list-pane")).toBeVisible();
        await expect(page.getByTestId("library-full-width-list")).toHaveCount(0);
        await page.getByTestId("view-display-trigger").click();
        await page.getByRole("switch", { name: "开启分栏预览" }).click();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("library-full-width-list")).toBeVisible();
        await page.getByTestId("library-filter-trigger").click();
        await page.locator('[data-filter-dimension="kind"]').click();
        await page.locator('[data-filter-value="article"]').click();
        await page.keyboard.press("Escape");
        await expect(page).toHaveURL(/kind=article/);
        await expect(page.getByTestId("library-active-filter-chips")).toBeVisible();
        await page.locator('[data-filter-chip-remove="kind"]').click();
        await expect(page.getByTestId("library-active-filter-chips")).toHaveCount(0);
        // Restore default split preview before the next viewport iteration
        await page.getByTestId("view-display-trigger").click();
        await page.getByRole("switch", { name: "开启分栏预览" }).click();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("library-list-pane")).toBeVisible();

        // 3. Inbox System tab symmetric p-2 margins & zero horizontal shift on row selection
        await page.goto("/inbox");
        await page.getByTestId("inbox-pill-tab-system").click();
        const systemPane = page.getByTestId("inbox-list-pane");
        await expect(systemPane).toBeVisible();

        const alphaRow = systemPane.locator('[data-slot="master-list-row"]', {
          hasText: `W4D Alpha-${suffix}`,
        });
        const betaRow = systemPane.locator('[data-slot="master-list-row"]', {
          hasText: `W4D Beta-${suffix}`,
        });
        await expect(alphaRow).toBeVisible();
        await expect(betaRow).toBeVisible();

        // Pick whichever row is currently unselected so we measure real unselected -> selected transition
        const alphaSelected = await alphaRow.getAttribute("data-selected");
        const targetRow = alphaSelected === "true" ? betaRow : alphaRow;
        const targetTitleSpan = targetRow.locator("span.truncate").first();

        const beforeTitleBox = await targetTitleSpan.boundingBox();
        expect(beforeTitleBox).not.toBeNull();

        await targetRow.click();
        await expect(targetRow).toHaveAttribute("data-selected", "true");

        const afterTitleBox = await targetTitleSpan.boundingBox();
        const selectedRowBox = await targetRow.boundingBox();
        const paneBox = await systemPane.boundingBox();
        expect(afterTitleBox).not.toBeNull();
        expect(selectedRowBox).not.toBeNull();
        expect(paneBox).not.toBeNull();

        expect(Math.abs(afterTitleBox!.x - beforeTitleBox!.x)).toBeLessThanOrEqual(1);
        const leftGap = selectedRowBox!.x - paneBox!.x;
        const rightGap = paneBox!.x + paneBox!.width - (selectedRowBox!.x + selectedRowBox!.width);
        expect(leftGap).toBeGreaterThanOrEqual(6);
        expect(rightGap).toBeGreaterThanOrEqual(6);
        expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(3);
      }
    } finally {
      await apiJson(request, "DELETE", `/api/v1/thread-bindings/${b1.body.binding.id}`).catch(
        () => undefined,
      );
      await apiJson(request, "DELETE", `/api/v1/thread-bindings/${b2.body.binding.id}`).catch(
        () => undefined,
      );
      await hardDeleteDocumentViaTrash(request, clipId);
      await hardDeleteDocumentViaTrash(request, articleId);
      await hardDeleteDocumentViaTrash(request, hostDocId);
    }
  });

  test("V9 architecture convergence geometry gates: split-pane flush, single breakpoint, rail exclusivity, popover anchor, zero fake width options", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("v9-geom");
    const docRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `V9-Geom-${suffix}`,
          contentMarkdown: `# V9 Geometry Gate\n\nParagraph verifying typography popover anchor and split-pane rail exclusivity.`,
        },
      },
    );
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id;

    const clipRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_inbox",
          kind: "clip",
          title: `V9-Geom-Clip-${suffix}`,
          contentMarkdown: "Inbox clip verifying MasterListPane rounded-card rows.",
        },
      },
    );
    expect(clipRes.status).toBe(201);
    const clipId = clipRes.body.document.id;

    const bindingRes = await apiJson<{ binding: { id: string } }>(
      request,
      "POST",
      "/api/v1/thread-bindings",
      {
        data: {
          target: { entityType: "document", entityId: docId },
          adeKind: "codex",
          externalThreadId: `v9-geom-${suffix}`,
          title: `V9-Geom-Thread-${suffix}`,
          status: "running",
        },
      },
    );
    expect(bindingRes.status).toBe(201);
    const bindingId = bindingRes.body.binding.id;

    try {
      // Force workspaceCanvasWidth="centered" & opt-in split preview so split-pane flush-left & WidthScope are actively proven
      const prefRes = await apiJson(request, "PATCH", "/api/v1/preferences", {
        data: {
          layout: { workspaceCanvasWidth: "centered" },
          library: { displayOptions: { showSplitPreview: true } },
        },
      });
      expect(prefRes.status).toBe(200);

      // 1. Split-pane flush-left wall alignment under centered preference (/inbox & /library?view=list)
      await page.setViewportSize({ width: 1440, height: 900 });
      for (const [route, paneTestId] of [
        ["/inbox?tab=clips", "inbox-list-pane"],
        ["/library?view=list", "library-list-pane"],
      ] as const) {
        await page.goto(route);
        const mainEl = page.locator("main").first();
        const paneEl = page.getByTestId(paneTestId);
        await expect(mainEl).toBeVisible();
        await expect(paneEl).toBeVisible();
        const [mainBox, paneBox] = await Promise.all([mainEl.boundingBox(), paneEl.boundingBox()]);
        expect(mainBox).not.toBeNull();
        expect(paneBox).not.toBeNull();
        expect(Math.abs(paneBox!.x - mainBox!.x)).toBeLessThanOrEqual(1);
      }

      // 2. Single breakpoint (768, 799, 1440): zero double header (inline fallback hidden AND desktop embedded view-header-bar visible inside topbar)
      for (const vp of [
        { width: 768, height: 1024 },
        { width: 799, height: 1024 },
        { width: 1440, height: 900 },
      ]) {
        await page.setViewportSize(vp);
        await page.goto("/library?view=list");
        const topbar = page.locator('[data-slot="app-topbar"]').first();
        await expect(topbar).toBeVisible();
        await expect(topbar.locator('[data-slot="view-header-bar"]')).toBeVisible();
        const topbarBox = await topbar.boundingBox();
        expect(topbarBox).not.toBeNull();
        expect(topbarBox!.height).toBeLessThanOrEqual(48);
        await expect(page.locator('[data-slot="view-header-bar-inline"]')).toHaveCount(0);
      }

      // 3. <1440px (1280x800) split pane & desktop right rail never coexist
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/docs/${docId}`);
      await page.getByRole("button", { name: "更多文档操作" }).click();
      await page.getByRole("menuitem", { name: "分屏对照" }).click();
      const splitAside = page.locator('aside[aria-label="分屏对照面板"]');
      await expect(splitAside).toBeVisible();
      await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(0);

      // Opening Inspector at 1280px must close split pane cleanly
      await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
      await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);
      await expect(splitAside).toHaveCount(0);

      // Re-opening split pane at 1280px must close right rail cleanly
      await page.getByRole("button", { name: "更多文档操作" }).click();
      await page.getByRole("menuitem", { name: "分屏对照" }).click();
      await expect(splitAside).toBeVisible();
      await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(0);
      // Close split pane cleanly before next check
      await splitAside.getByRole("button", { name: "关闭分栏" }).click();
      await expect(splitAside).toHaveCount(0);

      // 4. Typography popover opens below topbar without overlapping header
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/docs/${docId}`);
      const topbarBox = await page.locator('[data-slot="app-topbar"]').first().boundingBox();
      expect(topbarBox).not.toBeNull();
      await page.getByRole("button", { name: "更多文档操作" }).click();
      await page.getByRole("menuitem", { name: "排版与阅读偏好" }).click();
      const typoPanel = page.getByTestId("typography-popover-panel");
      await expect(typoPanel).toBeVisible();
      const typoBox = await typoPanel.boundingBox();
      expect(typoBox).not.toBeNull();
      expect(typoBox!.y).toBeGreaterThanOrEqual(topbarBox!.y + topbarBox!.height - 1);
      await page.keyboard.press("Escape");

      // 5. MasterListPane unified rounded-card rows & zero floating group border-b (non-vacuous: assert real rows exist)
      await page.goto("/library?view=list");
      const libraryPane = page.getByTestId("library-list-pane");
      await expect(libraryPane).toBeVisible();
      await expect(libraryPane.locator('[data-slot="master-list-row"]').first()).toBeVisible();
      await expect(libraryPane.locator('[data-slot="master-list-group-header"]')).toHaveCount(0);

      await page.goto("/inbox?tab=clips");
      const inboxPane = page.getByTestId("inbox-list-pane");
      await expect(inboxPane).toBeVisible();
      await expect(inboxPane.locator('[data-slot="master-list-row"]').first()).toBeVisible();
      await expect(inboxPane.locator('[data-slot="master-list-group-header"]')).toHaveCount(0);

      // 6. Width option honesty: zero fake options on split-pane/board; active on grid/trash/daily
      await page.goto("/library?view=list");
      await page.getByTestId("view-display-trigger").click();
      await expect(page.getByTestId("view-display-canvas-width")).toHaveCount(0);
      await page.keyboard.press("Escape");

      await page.goto("/library?view=board");
      await page.getByTestId("view-display-trigger").click();
      await expect(page.getByTestId("view-display-canvas-width")).toHaveCount(0);
      await page.keyboard.press("Escape");

      await page.goto("/library?view=grid");
      await page.getByTestId("view-display-trigger").click();
      await expect(page.getByTestId("view-display-canvas-width")).toBeVisible();
      await page.keyboard.press("Escape");

      await page.goto("/trash");
      await page.getByTestId("view-display-trigger").click();
      await expect(page.getByTestId("view-display-canvas-width")).toBeVisible();
      await page.keyboard.press("Escape");

      // Daily no longer owns a Display popover (Wave 3 document mode); the canonical reader
      // measure control lives in Settings → Appearance and exposes exactly the four real widths.
      await page.goto("/settings/appearance");
      const measureSelect = page.getByRole("combobox", { name: "默认阅读栏宽" });
      await expect(measureSelect).toBeVisible();
      await measureSelect.click();
      const measureOptions = page.getByRole("listbox").first().getByRole("option");
      await expect(measureOptions).toHaveCount(4);
      for (const optionName of ["专注窄栏 (672px)", "标准阅读 (768px)", "宽幅文档 (960px)", "全宽画布"]) {
        await expect(page.getByRole("option", { name: optionName, exact: true })).toBeVisible();
      }
      await page.keyboard.press("Escape");
    } finally {
      await apiJson(request, "PATCH", "/api/v1/preferences", {
        data: { layout: { workspaceCanvasWidth: "fluid" } },
      }).catch(() => undefined);
      await apiJson(request, "DELETE", `/api/v1/thread-bindings/${bindingId}`).catch(
        () => undefined,
      );
      await hardDeleteDocumentViaTrash(request, clipId);
      await hardDeleteDocumentViaTrash(request, docId);
    }
  });

  test("Wave 0 Chrome Restraint, Sidebar Customization Persistence & Inbox Filter Gate", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("wave0");
    const docRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `Wave 0 Chrome 验收-${suffix}`,
          contentMarkdown: "# Wave 0\n\n保持阅读列宽与顶栏克制。",
        },
      },
    );
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id;

    const clipRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_inbox",
          kind: "clip",
          title: `Wave 0 Filter Clip-${suffix}`,
          contentMarkdown: "Inbox clip verifying filter popover trigger.",
        },
      },
    );
    expect(clipRes.status).toBe(201);
    const clipId = clipRes.body.document.id;

    try {
      // Seed Projects as hidden in the primary rail so it appears inside the More menu and can be promoted back.
      await apiJson(request, "PATCH", "/api/v1/preferences", {
        data: { sidebar: { hiddenPrimaryNav: ["projects"], badgedPrimaryNav: [] } },
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/daily");
      const projectsNavLink = page.locator("aside").getByRole("link", { name: "项目" });

      // 1. Sidebar customization lives inside Preferences -> Behavior & Sidebar and really persists
      // through PATCH /api/v1/preferences: switching Projects to "always" shows it and survives reload.
      await expect(page.getByTestId("sidebar-more-nav-trigger")).toBeVisible();
      await expect(projectsNavLink).toHaveCount(0);
      await page.keyboard.press(`${MOD_KEY}+,`);
      const prefsDialog = page.locator('[role="dialog"]').first();
      await expect(prefsDialog).toBeVisible();
      await prefsDialog.getByRole("button", { name: "行为与侧栏" }).click();
      const customizePanel = page.getByTestId("sidebar-customize-popover");
      await expect(customizePanel).toBeVisible();
      const projectsItem = customizePanel.getByTestId("sidebar-customize-item-projects");
      await expect(projectsItem).toBeVisible();

      const showProjectsPatch = page.waitForResponse(
        (res) => res.url().includes("/api/v1/preferences") && res.request().method() === "PATCH",
      );
      await projectsItem.getByRole("combobox", { name: "项目" }).click();
      await page.getByRole("option", { name: "始终显示", exact: true }).click();
      expect((await showProjectsPatch).status()).toBe(200);
      await page.keyboard.press("Escape");
      await expect(projectsNavLink).toBeVisible();

      await page.reload();
      await expect(projectsNavLink).toBeVisible();

      // Switch back to hidden to verify two-way persistence before cleanup restores shipped defaults.
      await page.keyboard.press(`${MOD_KEY}+,`);
      const resetDialog = page.locator('[role="dialog"]').first();
      await expect(resetDialog).toBeVisible();
      await resetDialog.getByRole("button", { name: "行为与侧栏" }).click();
      const resetPanel = page.getByTestId("sidebar-customize-popover");
      const resetProjectsItem = resetPanel.getByTestId("sidebar-customize-item-projects");
      const hideProjectsPatch = page.waitForResponse(
        (res) => res.url().includes("/api/v1/preferences") && res.request().method() === "PATCH",
      );
      await resetProjectsItem.getByRole("combobox", { name: "项目" }).click();
      await page.getByRole("option", { name: "隐藏", exact: true }).click();
      expect((await hideProjectsPatch).status()).toBe(200);
      await page.keyboard.press("Escape");
      await expect(projectsNavLink).toHaveCount(0);

      // 2. Daily topbar restraint: reviewed toggle folded into date popover, zero header clutter
      const dailyHeader = page.getByTestId("daily-header");
      await expect(dailyHeader.getByTestId("daily-reviewed-toggle")).toHaveCount(0);
      await dailyHeader.locator("button").first().click();
      await expect(page.getByTestId("daily-reviewed-toggle")).toBeVisible();
      await page.keyboard.press("Escape");

      // 3. Inbox compact filter popover replaces cluttered filter controls
      await page.goto("/inbox?tab=clips");
      const filterTrigger = page.getByTestId("inbox-filter-trigger");
      await expect(filterTrigger).toBeVisible();
      await filterTrigger.click();
      await expect(page.getByTestId("unified-filter-dimensions")).toBeVisible();
      await page.keyboard.press("Escape");

      // 4. Document topbar restraint & reading column width protection (>= 620px with right rail open)
      await page.goto(`/docs/${docId}`);
      const docHeader = page.getByTestId("document-header");
      await expect(docHeader).toBeVisible();
      await expect(docHeader.getByRole("button", { name: "切换格式工具栏" })).toHaveCount(0);
      await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
      const mainBox = await page.locator("main").first().boundingBox();
      expect(mainBox).not.toBeNull();
      expect(mainBox!.width).toBeGreaterThanOrEqual(620);
    } finally {
      await apiJson(request, "PATCH", "/api/v1/preferences", {
        data: {
          sidebar: {
            primaryNavOrder: ["inbox", "daily", "tasks", "projects", "library"],
            hiddenPrimaryNav: [],
            badgedPrimaryNav: [],
            collapsedSections: ["tags"],
            badgeStyle: "count",
          },
        },
      }).catch(() => undefined);
      await hardDeleteDocumentViaTrash(request, clipId);
      await hardDeleteDocumentViaTrash(request, docId);
    }
  });

  test("Pane seam geometry: sibling pane headers stay 40px and align at 1280/1440 while Daily avoids a double hairline crush", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("paneseam");
    const clipTitle = `Pane Seam Clip-${suffix}`;
    const focusTaskTitle = `Pane Seam Focus-${suffix}`;
    const today = getTodayLocalDate();

    const clipRes = await apiJson<{ document: { id: string } }>(request, "POST", "/api/v1/documents", {
      data: {
        spaceId: "spc_inbox",
        kind: "clip",
        title: clipTitle,
        sourceUrl: `https://example.com/${suffix}`,
        contentMarkdown: `Pane seam clip body (${suffix}).`,
      },
    });
    expect(clipRes.status).toBe(201);
    seeder.trackDocument(clipRes.body.document.id);

    const focusRes = await apiJson<{ task: { id: string } }>(request, "POST", "/api/v1/tasks", {
      data: { spaceId: "spc_daily", title: focusTaskTitle, scheduledDate: today, durationMin: 30 },
    });
    expect(focusRes.status).toBe(201);
    seeder.trackTask(focusRes.body.task.id);

    const readSeamGroup = async (group: string): Promise<{
      readonly count: number;
      readonly bottomSpread: number;
      readonly heightDrift: number;
      readonly wrapped: number;
      readonly clipped: number;
    }> =>
      page.locator(`[data-pane-header][data-pane-seam-group="${group}"]`).evaluateAll((nodes) => {
        const visible = nodes
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((node) => node.getBoundingClientRect());
        const bottoms = visible.map((rect) => rect.bottom);
        return {
          count: visible.length,
          bottomSpread: bottoms.length > 0 ? Math.max(...bottoms) - Math.min(...bottoms) : Number.POSITIVE_INFINITY,
          heightDrift:
            visible.length > 0
              ? Math.max(...visible.map((rect) => Math.abs(rect.height - 40)))
              : Number.POSITIVE_INFINITY,
          wrapped: visible.filter((rect) => Math.abs(rect.height - 40) > 0.5).length,
          clipped: nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).length,
        };
      });

    try {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(viewport);

        await page.goto("/inbox?tab=clips");
        await page.getByText(clipTitle).first().click();
        await expect(page.getByTestId("inbox-open-full-doc-btn")).toBeVisible();
        await waitForTwoFrames(page);
        const inboxSeams = await readSeamGroup("inbox");
        expect(inboxSeams.count, `${viewport.width}px inbox sibling pane headers`).toBeGreaterThanOrEqual(2);
        expect(inboxSeams.bottomSpread, `${viewport.width}px inbox bottom seam drift`).toBeLessThanOrEqual(0.5);
        expect(inboxSeams.heightDrift, `${viewport.width}px inbox header height drift`).toBeLessThanOrEqual(0.5);
        expect(inboxSeams.wrapped, `${viewport.width}px inbox wrapped header`).toBe(0);
        expect(inboxSeams.clipped, `${viewport.width}px inbox clipped header content`).toBe(0);

        await page.goto("/tasks?view=agenda");
        await expect(page.getByTestId("tasks-agenda-view")).toBeVisible();
        await waitForTwoFrames(page);
        const agendaSeams = await readSeamGroup("tasks-agenda");
        expect(agendaSeams.count, `${viewport.width}px agenda sibling pane headers`).toBeGreaterThanOrEqual(2);
        expect(agendaSeams.bottomSpread, `${viewport.width}px agenda bottom seam drift`).toBeLessThanOrEqual(0.5);
        expect(agendaSeams.heightDrift, `${viewport.width}px agenda header height drift`).toBeLessThanOrEqual(0.5);
        expect(agendaSeams.wrapped, `${viewport.width}px agenda wrapped header`).toBe(0);
        expect(agendaSeams.clipped, `${viewport.width}px agenda clipped header content`).toBe(0);

        await page.goto("/daily");
        await expect(page.getByTestId("daily-today-focus")).toBeVisible();
        const dailySectionHeader = page.locator('[data-outline-section-header="true"]');
        await expect(dailySectionHeader).toBeVisible();
        await expect(dailySectionHeader).toContainText("今日笔记");
        const dailyStack = await page.evaluate(() => {
          const focus = document.querySelector('[data-testid="daily-today-focus"]');
          const section = document.querySelector('[data-outline-section-header="true"]');
          if (!(focus instanceof HTMLElement) || !(section instanceof HTMLElement)) return null;
          const focusRect = focus.getBoundingClientRect();
          const sectionRect = section.getBoundingClientRect();
          const sectionStyle = window.getComputedStyle(section);
          return {
            gap: sectionRect.top - focusRect.bottom,
            focusDivider: Number.parseFloat(window.getComputedStyle(focus).borderBottomWidth) || 0,
            sectionBorders:
              (Number.parseFloat(sectionStyle.borderTopWidth) || 0) +
              (Number.parseFloat(sectionStyle.borderBottomWidth) || 0),
          };
        });
        expect(dailyStack, `${viewport.width}px daily focus/section stack`).not.toBeNull();
        expect(dailyStack!.gap, `${viewport.width}px daily breathing gap`).toBeGreaterThanOrEqual(23.5);
        expect(dailyStack!.focusDivider, `${viewport.width}px daily focus divider`).toBeGreaterThan(0);
        expect(dailyStack!.sectionBorders, `${viewport.width}px daily duplicate section hairline`).toBe(0);
      }
    } finally {
      await hardDeleteDocumentViaTrash(request, clipRes.body.document.id);
      await apiJson(request, "DELETE", `/api/v1/tasks/${focusRes.body.task.id}?hard=true`).catch(
        () => undefined,
      );
    }
  });

  test("Secondary-surface geometry, native-control ban, read-mode, floating toolbar sync & viewport fill craft gates", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("craft6");
    const targetTitle = `Craft Hover Target ${suffix}`;
    const articleTitle = `Craft Probe Article ${suffix}`;
    const taskTitle = `Craft Probe Task ${suffix}`;

    const targetRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: targetTitle,
          contentMarkdown: `# ${targetTitle}\n`,
        },
      },
    );
    expect(targetRes.status).toBe(201);
    const targetDocId = targetRes.body.document.id;

    const fillerParagraphs = Array.from(
      { length: 14 },
      (_, idx) =>
        `第 ${idx + 1} 段用于撑开文档高度，确保表格浮条与阅读态滚屏几何测量具备真实滚动余量。`,
    ).join("\n\n");

    const articleRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: articleTitle,
          contentMarkdown: [
            `# ${articleTitle}`,
            "",
            `引用对象：[[${targetTitle}]]`,
            "",
            "| 指标 | 基线 | 目标 |",
            "| --- | --- | --- |",
            "| 帧率 | 60 | 120 |",
            "| 偏差 | 0 | 2 |",
            "",
            "---",
            "",
            "## 第二页演示",
            "",
            fillerParagraphs,
          ].join("\n"),
          tags: ["craft", "probe"],
        },
      },
    );
    expect(articleRes.status).toBe(201);
    const articleDocId = articleRes.body.document.id;

    const hlRes = await apiJson<{ comment: { id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: articleDocId,
          anchorKind: "text_quote",
          anchor: {
            quote: `引用对象：${targetTitle}`,
            prefixContext: "",
            suffixContext: "",
          },
          bodyMarkdown: "验证无左彩条与二次表面几何门禁",
          color: "amber",
        },
      },
    );
    expect(hlRes.status).toBe(201);
    const hlId = hlRes.body.comment.id;

    const taskRes = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          title: taskTitle,
          priority: "p2",
        },
      },
    );
    expect(taskRes.status).toBe(201);
    const craftTaskId = taskRes.body.task.id;

    const assertZeroNativeFormControls = async (surfaceLabel: string): Promise<void> => {
      const nativeControls = await page.evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll(
            'select, input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"]',
          ),
        );
        return nodes.map((el) => ({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute("type"),
          aria: el.getAttribute("aria-label"),
        }));
      });
      expect(
        nativeControls,
        `browser-native form controls forbidden on ${surfaceLabel}`,
      ).toEqual([]);
    };

    try {
      // 1. Composer computed geometry (non-zero radius on bordered, zero double border on borderless, TipTap placeholder CSS active)
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/quick-capture");
      const borderedSurface = page.locator('[data-composer-variant="bordered"]').first();
      await expect(borderedSurface).toBeVisible();
      const composerGeom = await borderedSurface.evaluate((el) => {
        const cs = getComputedStyle(el);
        const emptyP = el.querySelector("p.is-editor-empty, p.is-empty");
        const beforeContent = emptyP ? getComputedStyle(emptyP, "::before").content : "";
        return {
          radius: Number.parseFloat(cs.borderTopLeftRadius),
          borderWidth: Number.parseFloat(cs.borderTopWidth),
          beforeContent,
        };
      });
      expect(composerGeom.radius).toBeGreaterThanOrEqual(4);
      expect(composerGeom.borderWidth).toBeGreaterThanOrEqual(1);
      expect(composerGeom.beforeContent).not.toBe("");
      expect(composerGeom.beforeContent).not.toBe("none");
      await assertZeroNativeFormControls("/quick-capture");

      // The built-in Ask shell is retired: `/ask` must never render an AI composer again, and the
      // legacy `inkade://ask` deep link now lands on the Library search surface.
      await page.goto("/ask");
      await expect(page.locator('[data-testid="ask-inkade-composer"]')).toHaveCount(0);
      await expect(page.locator('[data-composer-variant="borderless"]')).toHaveCount(0);
      await page.goto("/search");
      await expect(page).toHaveURL(/\/library(\?|$)/);

      // 2. Nested secondary popovers (TaskDetailDrawer -> DatePicker & TimePicker padding symmetry + zero manual Save button)
      await page.goto("/tasks");
      const listSwitch = page.getByRole("button", { name: "清单" });
      if (await listSwitch.isVisible()) {
        await listSwitch.click();
      }
      const taskCard = page
        .locator('[data-slot="task-item-card"]')
        .filter({ hasText: taskTitle })
        .first();
      await expect(taskCard).toBeVisible();
      await taskCard.hover();
      await taskCard.getByRole("button", { name: "查看与编辑待办详情" }).click();

      const propStrip = page.getByTestId("task-detail-property-strip");
      await expect(propStrip).toBeVisible();
      await expect(page.getByTestId("task-detail-title-composer")).toBeVisible();
      await expect(page.getByRole("button", { name: "保存更改" })).toHaveCount(0);

      // Borderless composer contract now lives in the task detail drawer (the Ask drawer is gone).
      const borderlessSurface = page
        .locator('[data-testid="task-detail-title-composer"] [data-composer-variant="borderless"]')
        .first();
      await expect(borderlessSurface).toBeVisible();
      const borderlessWidth = await borderlessSurface.evaluate((el) =>
        Number.parseFloat(getComputedStyle(el).borderTopWidth),
      );
      expect(borderlessWidth).toBe(0);

      // Open DatePicker inside TaskDetailDrawer and measure 4-side padding & Today button inset symmetry
      await propStrip.getByRole("button", { name: "截止日期" }).click();
      const datePopupInner = page.locator('[data-slot="inkade-date-picker-popup"]');
      await expect(datePopupInner).toBeVisible();
      const dateGeom = await datePopupInner.evaluate((inner) => {
        const popup = inner.parentElement!;
        const cal = inner.querySelector('[data-control-family="calendar"][data-slot="root"]')!;
        const todayBtn = Array.from(inner.querySelectorAll("button")).find(
          (b) => b.textContent?.trim() === "今天" || b.textContent?.trim() === "Today",
        )!;
        const pr = popup.getBoundingClientRect();
        const cr = cal.getBoundingClientRect();
        const tr = todayBtn.getBoundingClientRect();
        const pcs = getComputedStyle(popup);
        const ccs = getComputedStyle(cal);
        return {
          padTop: Number.parseFloat(pcs.paddingTop),
          padRight: Number.parseFloat(pcs.paddingRight),
          padBottom: Number.parseFloat(pcs.paddingBottom),
          padLeft: Number.parseFloat(pcs.paddingLeft),
          calPadTop: Number.parseFloat(ccs.paddingTop),
          calLeftInset: Math.round(cr.left - pr.left),
          todayLeftInset: Math.round(tr.left - pr.left),
          todayBottomInset: Math.round(pr.bottom - tr.bottom),
        };
      });
      expect(dateGeom.padTop).toBeGreaterThanOrEqual(10);
      expect(dateGeom.padRight).toBeGreaterThanOrEqual(10);
      expect(dateGeom.padBottom).toBeGreaterThanOrEqual(10);
      expect(dateGeom.padLeft).toBeGreaterThanOrEqual(10);
      expect(dateGeom.calPadTop).toBe(0);
      expect(dateGeom.todayLeftInset).toBeGreaterThanOrEqual(10);
      expect(dateGeom.todayBottomInset).toBeGreaterThanOrEqual(10);
      expect(Math.abs(dateGeom.todayLeftInset - dateGeom.calLeftInset)).toBeLessThanOrEqual(2);
      await assertZeroNativeFormControls("TaskDetailDrawer DatePicker");
      await page.keyboard.press("Escape");

      // Open Schedule popover by its accessible name (Wave 3 property strip prepends status/project controls)
      await propStrip.getByRole("button", { name: "计划安排" }).click();
      const startTimeTrigger = page.getByRole("button", { name: "开始时间" });
      await expect(startTimeTrigger).toBeVisible();
      await startTimeTrigger.click();
      const timePopupInner = page.locator('[data-slot="inkade-time-picker-popup"]');
      await expect(timePopupInner).toBeVisible();
      const timeGeom = await timePopupInner.evaluate((inner) => {
        const popup = inner.parentElement!;
        const pr = popup.getBoundingClientRect();
        const ir = inner.getBoundingClientRect();
        const pcs = getComputedStyle(popup);
        return {
          padTop: Number.parseFloat(pcs.paddingTop),
          padRight: Number.parseFloat(pcs.paddingRight),
          padBottom: Number.parseFloat(pcs.paddingBottom),
          padLeft: Number.parseFloat(pcs.paddingLeft),
          leftInset: Math.round(ir.left - pr.left),
          bottomInset: Math.round(pr.bottom - ir.bottom),
        };
      });
      expect(timeGeom.padTop).toBeGreaterThanOrEqual(8);
      expect(timeGeom.padRight).toBeGreaterThanOrEqual(8);
      expect(timeGeom.padBottom).toBeGreaterThanOrEqual(8);
      expect(timeGeom.padLeft).toBeGreaterThanOrEqual(8);
      expect(timeGeom.leftInset).toBeGreaterThanOrEqual(8);
      expect(timeGeom.bottomInset).toBeGreaterThanOrEqual(8);
      await assertZeroNativeFormControls("TaskDetailDrawer Schedule/TimePicker");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");

      // 3. Desktop Agenda viewport fill at 1440x1050 (no empty dead band below calendar)
      await page.setViewportSize({ width: 1440, height: 1050 });
      await page.getByTestId("tasks-header").getByRole("button", { name: "日程", exact: true }).click();
      const agendaView = page.getByTestId("tasks-agenda-view");
      await expect(agendaView).toBeVisible();
      const agendaFc = agendaView.locator(".inkade-fc-container").first();
      await expect(agendaFc).toBeVisible();
      const agendaBottomGap = await agendaFc.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return Math.round(window.innerHeight - rect.bottom);
      });
      expect(agendaBottomGap).toBeLessThanOrEqual(48);

      // 4. Document hover preview card alignment/dedup, menu leading icons, presentation Select, read-mode single hairline & table toolbar rAF scroll sync
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/docs/${articleDocId}`);
      const docHeader = page.getByTestId("document-header");
      await expect(docHeader).toBeVisible();

      // 4a. Hover wikilink PreviewCard flex-col alignment & excerpt deduplication
      const wikilinkEl = page
        .locator('[data-wikilink], [data-node-view-wrapper]')
        .filter({ hasText: targetTitle })
        .first();
      await expect(wikilinkEl).toBeVisible();
      await wikilinkEl.hover();
      const hoverCard = page.locator('[data-slot="doc-hover-preview"]').first();
      await expect(hoverCard).toBeVisible({ timeout: 5000 });
      const hoverGeom = await hoverCard.evaluate((card, expectedTitle) => {
        const popup = card.parentElement!;
        const popupCs = getComputedStyle(popup);
        const openBtn = Array.from(card.querySelectorAll("button")).find(
          (b) => b.textContent?.includes("打开文档") || b.textContent?.includes("Open document"),
        )!;
        const pr = popup.getBoundingClientRect();
        const br = openBtn.getBoundingClientRect();
        const titleMatches = (card.textContent ?? "").split(expectedTitle).length - 1;
        return {
          flexDirection: popupCs.flexDirection,
          rightGap: Math.round(pr.right - br.right),
          titleOccurrences: titleMatches,
        };
      }, targetTitle);
      expect(hoverGeom.flexDirection).toBe("column");
      expect(hoverGeom.rightGap).toBeLessThanOrEqual(24);
      expect(hoverGeom.titleOccurrences).toBe(1);
      await page.mouse.move(10, 10);

      // 4b. Overflow menu leading icons (zero empty icon slot on toggle items)
      await page.getByRole("button", { name: "更多文档操作" }).click();
      for (const label of ["切换格式工具栏"]) {
        const item = page.getByRole("menuitemcheckbox", { name: label });
        await expect(item).toBeVisible();
        const leadingIconOk = await item.evaluate((el) => {
          const svg = el.querySelector("svg");
          if (!svg) return false;
          const cs = getComputedStyle(svg);
          const rect = svg.getBoundingClientRect();
          return Number.parseFloat(cs.opacity) >= 0.9 && rect.width >= 10 && rect.height >= 10;
        });
        expect(leadingIconOk, `leading icon missing or invisible on menu item "${label}"`).toBe(true);
      }

      // 4c. Presentation Modal uses Control UI Select (zero native <select>)
      await page.getByTestId("document-presentation-btn").click();
      await expect(page.getByTestId("presentation-slide-select")).toBeVisible();
      await assertZeroNativeFormControls("PresentationModal");
      await page.keyboard.press("Escape");

      // 4d. Table cell right-click context menu replaces giant floating table toolbar
      const firstTableCell = page.locator("main table td, main table th").first();
      await expect(firstTableCell).toBeVisible();
      await firstTableCell.click();
      await expect(page.getByTestId("editor-table-toolbar")).toHaveCount(0);
      await firstTableCell.click({ button: "right" });
      await expect(page.locator('[data-slot="editor-context-menu"]')).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-slot="editor-context-menu"]')).toHaveCount(0);

      // 4e. Read mode Option A (triggered via Cmd+K command relocated from `⋯` menu): clear exit pill, no duplicate ReaderHeader
      await page.evaluate(() => {
        for (const el of Array.from(document.querySelectorAll("main, main *"))) {
          if (el instanceof HTMLElement && el.scrollTop > 0) {
            el.scrollTop = 0;
          }
        }
      });
      await page.keyboard.press(`${MOD_KEY}+k`);
      const cmdInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
      await cmdInput.fill("阅读批注");
      await page.getByRole("option", { name: /阅读批注/ }).first().click();
      await expect(docHeader.getByRole("button", { name: "返回编辑" })).toBeVisible();
      await expect(page.locator('[data-slot="reader-header"]')).toHaveCount(0);
      const readerChromeLines = await page.evaluate(() => {
        const main = document.querySelector("main");
        const hero = document.querySelector('[data-testid="document-hero"]');
        if (!main || !hero) return { heroFound: false, closePairs: [] as Array<[number, number]>, progressVisibleAtTop: false };
        const mainRect = main.getBoundingClientRect();
        const heroRect = hero.getBoundingClientRect();
        const chromeBottom = heroRect.bottom + 36;
        const ys: number[] = [];
        for (const el of Array.from(main.querySelectorAll("*"))) {
          if (el.closest(".inkade-prose, .ProseMirror, table")) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 200 || rect.top < mainRect.top - 2 || rect.top > chromeBottom) {
            continue;
          }
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden" || Number.parseFloat(cs.opacity) < 0.05) {
            continue;
          }
          if (Number.parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none") {
            ys.push(Math.round(rect.top));
          }
          if (Number.parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== "none") {
            ys.push(Math.round(rect.bottom));
          }
          if (rect.height > 0 && rect.height <= 4 && cs.backgroundColor !== "rgba(0, 0, 0, 0)") {
            ys.push(Math.round(rect.top));
          }
        }
        const uniqueYs = [...new Set(ys)].sort((a, b) => a - b);
        const closePairs: Array<[number, number]> = [];
        for (let i = 1; i < uniqueYs.length; i += 1) {
          const prev = uniqueYs[i - 1]!;
          const curr = uniqueYs[i]!;
          if (curr - prev > 1 && curr - prev <= 28) {
            closePairs.push([prev, curr]);
          }
        }
        const progressEl = main.querySelector('[role="progressbar"]');
        const progressVisibleAtTop = progressEl
          ? Number.parseFloat(getComputedStyle(progressEl).opacity) > 0.05
          : false;
        return { heroFound: true, closePairs, progressVisibleAtTop };
      });
      expect(readerChromeLines.heroFound).toBe(true);
      expect(readerChromeLines.progressVisibleAtTop).toBe(false);
      expect(readerChromeLines.closePairs, "double horizontal hairlines detected in reader chrome").toEqual([]);

      // 5. Highlights feed: zero thick colored border-l-* card stripes
      await page.goto("/library");
      await page.getByTestId("library-surface-highlights").click();
      const hlCard = page.getByTestId(`highlight-feed-card-${hlId}`);
      await expect(hlCard).toBeVisible();
      const thickLeftBorders = await page.locator("main").evaluate((main) => {
        const offenders: string[] = [];
        for (const el of Array.from(main.querySelectorAll("*"))) {
          if (el.tagName.toLowerCase() === "blockquote") continue;
          const cs = getComputedStyle(el);
          const blw = Number.parseFloat(cs.borderLeftWidth);
          if (blw >= 3 && cs.borderLeftStyle !== "none" && cs.borderLeftColor !== "rgba(0, 0, 0, 0)") {
            offenders.push(`${el.tagName.toLowerCase()}[data-testid=${el.getAttribute("data-testid") ?? ""}] (${blw}px)`);
          }
        }
        return offenders;
      });
      expect(thickLeftBorders).toEqual([]);
    } finally {
      await apiJson(request, "DELETE", `/api/v1/comments/${hlId}`).catch(() => undefined);
      await apiJson(request, "DELETE", `/api/v1/tasks/${craftTaskId}?hard=true`).catch(
        () => undefined,
      );
      await hardDeleteDocumentViaTrash(request, articleDocId);
      await hardDeleteDocumentViaTrash(request, targetDocId);
    }
  });

  test("Wave 2 scroll container gates: cross-skin --inkade-scroll-gutter/scrollbar widths, 600px Agenda rail alignment, and populated BoardLane right edges", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("w2scroll");
    const today = getTodayLocalDate();
    const createdTaskIds: string[] = [];

    try {
      const backlogCreated = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          apiJson<{ task: { id: string } }>(request, "POST", "/api/v1/tasks", {
            data: {
              spaceId: "spc_daily",
              title: `W2Backlog-${i}-${suffix}`,
              parseQuickSyntax: false,
            },
          }),
        ),
      );
      for (const res of backlogCreated) {
        expect(res.status).toBe(201);
        createdTaskIds.push(res.body.task.id);
        seeder.trackTask(res.body.task.id);
      }

      const todayCreated = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          apiJson<{ task: { id: string } }>(request, "POST", "/api/v1/tasks", {
            data: {
              spaceId: "spc_daily",
              title: `W2Today-${i}-${suffix}`,
              scheduledDate: today,
              parseQuickSyntax: false,
            },
          }),
        ),
      );
      for (const res of todayCreated) {
        expect(res.status).toBe(201);
        createdTaskIds.push(res.body.task.id);
        seeder.trackTask(res.body.task.id);
      }

      const skinExpectations = [
        { skin: "inkade", expectedGutterPx: 8, expectedScrollbarPx: 6, isRetro: false },
        { skin: "linear", expectedGutterPx: 8, expectedScrollbarPx: 6, isRetro: false },
      ] as const;

      for (const { skin, expectedGutterPx, expectedScrollbarPx, isRetro } of skinExpectations) {
        await page.setViewportSize({ width: 1280, height: 600 });
        await page.goto("/settings/appearance");
        await selectSkin(page, skin);

        await page.goto("/tasks?view=agenda");
        const rail = page.getByTestId("agenda-anytime-rail");
        await expect(rail).toBeVisible();
        await waitForTwoFrames(page);

        const metrics = await page.evaluate(() => {
          const skinEl = document.querySelector<HTMLElement>("[data-skin]");
          const railEl = document.querySelector<HTMLElement>('[data-testid="agenda-anytime-rail"]');
          const backlogRoot = document.querySelector<HTMLElement>('[data-testid="agenda-backlog-list"]');
          const backlogVp = backlogRoot?.querySelector<HTMLElement>("[data-scroll-area-viewport]");
          const scrollbar = backlogRoot?.querySelector<HTMLElement>(
            '[data-slot="scrollbar"][data-orientation="vertical"]',
          );
          const miniMonth = railEl?.querySelector<HTMLElement>('[data-testid="agenda-mini-month"]');
          const meterTrack = railEl
            ?.querySelector<HTMLElement>('[data-testid="agenda-capacity-meter"] [data-agenda-capacity-bar]')
            ?.parentElement;
          const seg = railEl?.querySelector<HTMLElement>('[data-slot="segmented-control"]');
          const firstRow = backlogVp?.querySelector<HTMLElement>("[data-fc-task-id]");
          const scrollerCount = railEl
            ? Array.from(railEl.querySelectorAll<HTMLElement>("*")).filter((node) => {
                const cs = getComputedStyle(node);
                return (
                  (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
                  node.scrollHeight > node.clientHeight + 1
                );
              }).length
            : 0;
          const probe = document.createElement("div");
          probe.style.width = "var(--inkade-scroll-gutter)";
          probe.style.position = "absolute";
          probe.style.visibility = "hidden";
          (skinEl ?? document.body).appendChild(probe);
          const gutterPx = probe.getBoundingClientRect().width;
          probe.remove();

          return {
            gutterPx,
            scrollbarWidth: scrollbar ? scrollbar.getBoundingClientRect().width : null,
            scrollbarLeft: scrollbar ? scrollbar.getBoundingClientRect().left : null,
            miniMonthHeight: miniMonth ? miniMonth.getBoundingClientRect().height : 0,
            scrollerCount,
            viewportOverflows: backlogVp ? backlogVp.scrollHeight > backlogVp.clientHeight : false,
            meterRight: meterTrack ? meterTrack.getBoundingClientRect().right : 0,
            segRight: seg ? seg.getBoundingClientRect().right : 0,
            rowRight: firstRow ? firstRow.getBoundingClientRect().right : 0,
            gutterAttr: backlogRoot?.getAttribute("data-scrollbar-gutter") ?? null,
          };
        });

        expect(metrics.gutterAttr, `${skin} backlog scrollbarGutter`).toBe("auto");
        expect(Math.abs(metrics.gutterPx - expectedGutterPx), `${skin} --inkade-scroll-gutter`).toBeLessThanOrEqual(0.5);
        expect(metrics.viewportOverflows, `${skin} 600px backlog must overflow`).toBe(true);
        expect(metrics.scrollbarWidth, `${skin} vertical scrollbar width`).not.toBeNull();
        expect(Math.abs((metrics.scrollbarWidth ?? 0) - expectedScrollbarPx), `${skin} scrollbar width`).toBeLessThanOrEqual(0.5);
        expect(metrics.miniMonthHeight, `${skin} AgendaMiniMonth uncollapsed on 600px`).toBeGreaterThanOrEqual(160);
        expect(metrics.scrollerCount, `${skin} single vertical scroller in Agenda rail`).toBe(1);

        if (isRetro && metrics.scrollbarLeft !== null) {
          expect(metrics.rowRight, `${skin} retro spacer prevents row/scrollbar overlap`).toBeLessThanOrEqual(
            metrics.scrollbarLeft + 1,
          );
        } else {
          // Under overlay modern skin, Agenda content aligns tightly to the shared 10px rail inset.
          expect(Math.abs(metrics.meterRight - metrics.segRight), `${skin} meter vs seg right edge`).toBeLessThanOrEqual(1);
          expect(Math.abs(metrics.rowRight - metrics.segRight), `${skin} row vs seg right edge`).toBeLessThanOrEqual(1);
        }
      }

      // Restore inkade and verify populated BoardLane header/card/footer right-edge alignment (<= 1px)
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/settings/appearance");
      await selectSkin(page, "inkade");

      await page.goto("/tasks");
      await page.getByTestId("tasks-header").getByRole("button", { name: "看板", exact: true }).click();
      const todayLane = page
        .getByTestId("tasks-board-view")
        .locator('[data-board-column="schedule:today"]')
        .first();
      await expect(todayLane).toBeVisible();
      await expect
        .poll(() => todayLane.locator('[data-slot="task-item-card"]').count(), { timeout: 15_000 })
        .toBeGreaterThanOrEqual(20);
      await waitForTwoFrames(page);

      const laneAlign = await todayLane.evaluate((lane) => {
        const headerCount = lane.querySelector<HTMLElement>('[data-slot="board-lane-count"]');
        const firstCard = lane.querySelector<HTMLElement>('[data-slot="task-item-card"]');
        const footerBtn = lane.querySelector<HTMLElement>('[data-slot="board-lane-footer"] button');
        return {
          headerRight: headerCount ? headerCount.getBoundingClientRect().right : null,
          cardRight: firstCard ? firstCard.getBoundingClientRect().right : null,
          footerRight: footerBtn ? footerBtn.getBoundingClientRect().right : null,
        };
      });
      expect(laneAlign.headerRight).not.toBeNull();
      expect(laneAlign.cardRight).not.toBeNull();
      expect(laneAlign.footerRight).not.toBeNull();
      expect(Math.abs((laneAlign.headerRight ?? 0) - (laneAlign.cardRight ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs((laneAlign.footerRight ?? 0) - (laneAlign.cardRight ?? 0))).toBeLessThanOrEqual(1);
    } finally {
      await page.goto("/settings/appearance").catch(() => undefined);
      await selectSkin(page, "inkade").catch(() => undefined);
      await Promise.all(
        createdTaskIds.map((id) => apiJson(request, "DELETE", `/api/v1/tasks/${id}?hard=true`).catch(() => undefined)),
      );
    }
  });

  test("A3.3 7-group rendered geometry gates & 390px narrow viewport spot-check", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("a33geom");
    const today = getTodayLocalDate();
    const docRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: `A33 Doc-${suffix}`,
          contentMarkdown: `# A33 Doc-${suffix}\n\nBody copy for A3.3 geometry verification.`,
          tags: ["a33"],
        },
      },
    );
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id;
    seeder.trackDocument(docId);

    const clipRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_inbox",
          kind: "clip",
          title: `A33 Clip-${suffix}`,
          sourceUrl: `https://example.com/${suffix}`,
          contentMarkdown: `Clip content for A3.3 Inbox detail card gate (${suffix}).`,
        },
      },
    );
    expect(clipRes.status).toBe(201);
    const clipId = clipRes.body.document.id;
    seeder.trackDocument(clipId);

    const taskRes = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: `A33 Daily Task-${suffix}`,
          scheduledDate: today,
          parseQuickSyntax: false,
        },
      },
    );
    expect(taskRes.status).toBe(201);
    seeder.trackTask(taskRes.body.task.id);

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/daily");
      await expect(page.getByTestId("sidebar-footer-bar")).toBeVisible();
      await waitForTwoFrames(page);

      // (3) Sidebar Footer vertical-to-horizontal padding ratio in [0.7, 1.3]
      const footerMetrics = await page.evaluate(() => {
        const footer = document.querySelector<HTMLElement>('[data-testid="sidebar-footer-bar"]');
        const firstBtn = footer?.querySelector<HTMLElement>("button, a");
        if (!footer || !firstBtn) return null;
        const fr = footer.getBoundingClientRect();
        const br = firstBtn.getBoundingClientRect();
        const vPad = (fr.height - br.height) / 2;
        const hPad = br.left - fr.left;
        return { vPad, hPad, ratio: hPad > 0 ? vPad / hPad : 0 };
      });
      expect(footerMetrics, "sidebar footer metrics").not.toBeNull();
      expect(footerMetrics!.ratio, `footer pad ratio ${JSON.stringify(footerMetrics)}`).toBeGreaterThanOrEqual(0.7);
      expect(footerMetrics!.ratio, `footer pad ratio ${JSON.stringify(footerMetrics)}`).toBeLessThanOrEqual(1.3);

      // (5) Daily todo single-row vertical centerline delta <= 2px
      const focusStrip = page.getByTestId("daily-today-focus");
      const dailyTaskRow = focusStrip.locator("li", { hasText: `A33 Daily Task-${suffix}` }).first();
      await expect(dailyTaskRow).toBeVisible();
      await waitForTwoFrames(page);
      const dailyDelta = await dailyTaskRow.evaluate((row) => {
        const toggle = row.querySelector<HTMLElement>('[role="checkbox"]');
        const text = row.querySelector<HTMLElement>("button span:last-child");
        if (!toggle || !text) return null;
        const tr = toggle.getBoundingClientRect();
        const lr = text.getBoundingClientRect();
        return Math.abs((tr.top + tr.bottom) / 2 - (lr.top + lr.bottom) / 2);
      });
      expect(dailyDelta, "daily todo row centerline delta").not.toBeNull();
      expect(dailyDelta!).toBeLessThanOrEqual(2);

      // (1) Quick Capture same-row height delta <= 1px & header gap <= 18px
      await page.goto("/tasks");
      await expect(page.getByTestId("tasks-header")).toBeVisible();
      await page.keyboard.press("n");
      const qcDialog = page.getByTestId("quick-capture-dialog");
      await expect(qcDialog).toBeVisible();
      const noteIntentTab = qcDialog.locator('[data-testid="quick-capture-intent-tabs"] [data-intent="note"]');
      if ((await noteIntentTab.count()) > 0) {
        await noteIntentTab.click();
      }
      await waitForTwoFrames(page);
      const qcMetrics = await qcDialog.evaluate((dialog) => {
        const pickerCandidates = [
          dialog.querySelector<HTMLElement>('[data-testid="quick-capture-destination-picker"]'),
          dialog.querySelector<HTMLElement>('[data-testid="quick-capture-space-picker"]'),
          dialog.querySelector<HTMLElement>('[data-testid="quick-capture-more-props-toggle"]'),
        ].filter((el): el is HTMLElement => Boolean(el && el.getBoundingClientRect().height > 0));
        const fallbackRowControls =
          pickerCandidates.length >= 2
            ? pickerCandidates
            : Array.from(dialog.querySelectorAll<HTMLElement>("button")).filter((el) => {
                const r = el.getBoundingClientRect();
                return r.height > 0 && r.height <= 40;
              });
        const baselineTop = fallbackRowControls[0]?.getBoundingClientRect().top ?? 0;
        const sameRow = fallbackRowControls.filter(
          (el) => Math.abs(el.getBoundingClientRect().top - baselineTop) <= 8,
        );
        const targetControls = pickerCandidates.length >= 2 ? pickerCandidates : sameRow;
        const heights = targetControls.map((el) => el.getBoundingClientRect().height);
        const heightDelta = heights.length >= 2 ? Math.max(...heights) - Math.min(...heights) : 0;
        const tabs = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-intent-tabs"]');
        const titleInput = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-title-input"]');
        const headerBottom = tabs?.closest<HTMLElement>("div.border-b")?.getBoundingClientRect().bottom
          ?? tabs?.getBoundingClientRect().bottom;
        const bodyTop =
          dialog.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]')?.getBoundingClientRect().top
          ?? dialog.querySelector<HTMLElement>('[data-slot="body"]')?.getBoundingClientRect().top
          ?? titleInput?.getBoundingClientRect().top;
        const headerGap =
          headerBottom !== undefined && bodyTop !== undefined
            ? Math.max(0, bodyTop - headerBottom)
            : null;
        return { controlCount: targetControls.length, heightDelta, headerGap };
      });
      expect.soft(qcMetrics.controlCount, "quick capture row controls >= 2").toBeGreaterThanOrEqual(2);
      expect.soft(qcMetrics.heightDelta, `quick capture row height delta (${qcMetrics.heightDelta})`).toBeLessThanOrEqual(1);
      if (qcMetrics.headerGap !== null) {
        expect.soft(qcMetrics.headerGap, `quick capture header gap (${qcMetrics.headerGap})`).toBeLessThanOrEqual(18);
      }
      await page.keyboard.press("Escape");
      await expect(qcDialog).toHaveCount(0);

      // (2) Hero text & icon vertical centerline delta <= 2px & light empty-task entry
      await page.goto(`/docs/${docId}`);
      const hero = page.getByTestId("document-hero");
      await expect(hero).toBeVisible();
      await waitForTwoFrames(page);
      const heroDelta = await hero.evaluate((el) => {
        const btn = el.querySelector<HTMLElement>('[data-testid="doc-meta-add-tag-btn"]');
        const icon = btn?.querySelector<SVGElement>("svg");
        const label = btn?.querySelector<HTMLElement>("span");
        if (!icon || !label) return null;
        const ir = icon.getBoundingClientRect();
        const lr = label.getBoundingClientRect();
        return Math.abs((ir.top + ir.bottom) / 2 - (lr.top + lr.bottom) / 2);
      });
      expect(heroDelta, "hero tag button icon/text centerline delta").not.toBeNull();
      expect(heroDelta!).toBeLessThanOrEqual(2);

      // (4) 1440px Settings sidebar items unclipped (current locale)
      await page.goto("/settings/appearance");
      const settingsAside = page.locator("aside[aria-label]").first();
      await expect(settingsAside).toBeVisible();
      await waitForTwoFrames(page);
      const clippedSettingsLabels = await settingsAside.evaluate((aside) => {
        const offenders: string[] = [];
        for (const btn of Array.from(aside.querySelectorAll<HTMLElement>("button, a"))) {
          const rect = btn.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const span = btn.querySelector<HTMLElement>("span.truncate");
          if (span && span.scrollWidth > span.clientWidth + 1) {
            offenders.push(`${span.textContent?.trim() ?? ""} (${span.scrollWidth}>${span.clientWidth})`);
          }
        }
        return offenders;
      });
      expect(clippedSettingsLabels, "settings sidebar labels must not truncate at 1440px").toEqual([]);

      // (6) Inbox tab bar fits at 360px pane & remains reachable at 272px + (7) Inbox detail <= 1 emphasis card
      await page.goto("/inbox?tab=clips");
      const inboxPane = page.getByTestId("inbox-list-pane");
      await expect(inboxPane).toBeVisible();
      await inboxPane.getByText(`A33 Clip-${suffix}`).first().click();
      await expect(page.getByTestId("inbox-open-full-doc-btn")).toBeVisible();
      await waitForTwoFrames(page);

      const inboxTabCheck = await inboxPane.evaluate((pane) => {
        const tabs = pane.querySelector<HTMLElement>('[data-testid="inbox-filter-tabs"]');
        if (!tabs) return null;
        const origWidth = pane.style.width;
        pane.style.width = "360px";
        const items360 = Array.from(tabs.querySelectorAll<HTMLElement>('[data-slot="segmented-control-item"]'));
        const clipped360 = items360
          .filter((item) => item.scrollWidth > item.clientWidth + 1)
          .map((item) => item.textContent?.trim() ?? "");

        pane.style.width = "272px";
        const maxScrollLeft = Math.max(0, tabs.scrollWidth - tabs.clientWidth);
        tabs.scrollLeft = maxScrollLeft;
        const tabRect = tabs.getBoundingClientRect();
        const lastItem = items360[items360.length - 1];
        const lastReachable = lastItem ? lastItem.getBoundingClientRect().right <= tabRect.right + 2 : false;
        pane.style.width = origWidth;
        tabs.scrollLeft = 0;
        return { clipped360, lastReachable };
      });
      expect(inboxTabCheck, "inbox tab check").not.toBeNull();
      expect(inboxTabCheck!.clipped360, "inbox tabs must not clip at 360px").toEqual([]);
      expect(inboxTabCheck!.lastReachable, "inbox tabs must all be reachable at 272px").toBe(true);

      const detailEmphasisCards = await page.evaluate(() => {
        const main = document.querySelector("main");
        if (!main) return 0;
        const cards = Array.from(main.querySelectorAll<HTMLElement>('[data-slot="card"], [data-slot="inline-callout"]'));
        return cards.filter((card) => {
          const parentCard = card.parentElement?.closest('[data-slot="card"], [data-slot="inline-callout"]');
          if (parentCard) return false;
          const rect = card.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          const cs = getComputedStyle(card);
          return cs.borderStyle !== "none" && Number.parseFloat(cs.borderTopWidth) >= 1 && cs.backgroundColor !== "rgba(0, 0, 0, 0)";
        }).length;
      });
      expect(detailEmphasisCards, "inbox detail top-level emphasis cards <= 1").toBeLessThanOrEqual(1);

      // Web 390px narrow-viewport zero horizontal overflow spot-check
      await page.setViewportSize({ width: 390, height: 844 });
      for (const route of ["/daily", "/tasks", "/library", "/inbox", "/graph", "/settings/appearance"] as const) {
        await page.goto(route);
        await expect(page.locator("main").first()).toBeVisible();
        await expectZeroHorizontalOverflow(page, `390x844 ${route}`);
      }
    } finally {
      await hardDeleteDocumentViaTrash(request, docId).catch(() => undefined);
      await hardDeleteDocumentViaTrash(request, clipId).catch(() => undefined);
    }
  });
});
