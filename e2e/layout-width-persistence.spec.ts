import type { Page } from "@playwright/test";
import type { UserPreferencesRecord } from "../packages/core/src/preferences.ts";
import { apiJson, expect, test, uniqueSuffix } from "./fixtures.ts";

/**
 * Daily keeps a single switch track: the outline/document/tasks segmented control plus a `⋯`
 * menu that owns the focus-rail toggle (the redundant Display popover is retired).
 */
async function toggleDailyFocusRail(page: Page): Promise<void> {
  await page.getByTestId("daily-header").getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "展开 / 收起今日焦点面板" }).click();
  await page.keyboard.press("Escape");
}

test.describe("V5.6 Layout Width Unification & 3-Tier View Persistence", () => {
  test("1. Page headers stay horizontally pinned across view switches and Focus Rail toggles", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    // --- /tasks header & body width stability across List -> Board -> Agenda ---
    await page.goto("/tasks");
    const tasksHeader = page.getByTestId("tasks-header");
    const tasksTitle = tasksHeader.getByRole("heading", { name: "待办" });
    const tasksBody = page.getByTestId("tasks-body-container");
    await expect(tasksHeader).toBeVisible();
    await expect(tasksBody).toBeVisible();

    const listHeaderBox = await tasksHeader.boundingBox();
    const listTitleBox = await tasksTitle.boundingBox();
    const listBodyBox = await tasksBody.boundingBox();
    expect(listHeaderBox).not.toBeNull();
    expect(listTitleBox).not.toBeNull();
    expect(listBodyBox).not.toBeNull();

    // Switch to Board
    await tasksHeader.getByRole("button", { name: "看板", exact: true }).click();
    await expect(page.getByTestId("tasks-board-view")).toBeVisible();
    const boardHeaderBox = await tasksHeader.boundingBox();
    const boardTitleBox = await tasksTitle.boundingBox();
    const boardBodyBox = await tasksBody.boundingBox();
    expect(Math.abs(boardHeaderBox!.x - listHeaderBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(boardHeaderBox!.width - listHeaderBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(boardTitleBox!.x - listTitleBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(boardBodyBox!.width - listBodyBox!.width)).toBeLessThanOrEqual(2);

    // Switch to Agenda
    await tasksHeader.getByRole("button", { name: "日程", exact: true }).click();
    await expect(page.getByTestId("tasks-agenda-view")).toBeVisible();
    const agendaHeaderBox = await tasksHeader.boundingBox();
    const agendaTitleBox = await tasksTitle.boundingBox();
    const agendaBodyBox = await tasksBody.boundingBox();
    expect(Math.abs(agendaHeaderBox!.x - listHeaderBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(agendaHeaderBox!.width - listHeaderBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(agendaTitleBox!.x - listTitleBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(agendaBodyBox!.width - listBodyBox!.width)).toBeLessThanOrEqual(2);

    // --- /daily header & 7-day ribbon stability across Focus Rail & Outline/Kanban/Tasks ---
    await page.goto("/daily");
    const dailyHeader = page.getByTestId("daily-header");
    const dailyHeading = dailyHeader.locator("h1");
    await expect(dailyHeader).toBeVisible();
    const d1HeaderBox = await dailyHeader.boundingBox();
    const d1HeadingBox = await dailyHeading.boundingBox();
    expect(d1HeaderBox).not.toBeNull();
    expect(d1HeadingBox).not.toBeNull();

    // Open Focus Rail -> mounts inside shared right rail, keeping left edge pinned and Inspector mutually exclusive
    await toggleDailyFocusRail(page);
    await expect(page.getByTestId("daily-focus-rail")).toBeVisible();
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="app-inspector"]')).toHaveCount(0);
    const d2HeaderBox = await dailyHeader.boundingBox();
    const d2HeadingBox = await dailyHeading.boundingBox();
    expect(Math.abs(d2HeaderBox!.x - d1HeaderBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(d2HeadingBox!.x - d1HeadingBox!.x)).toBeLessThanOrEqual(1);

    // Opening Inspector closes Focus Rail (strict single-right-rail invariant)
    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    await expect(page.locator('[data-slot="app-inspector"]')).toBeVisible();
    await expect(page.getByTestId("daily-focus-rail")).toHaveCount(0);
    await expect(page.locator('[data-slot="app-right-rail"]')).toHaveCount(1);

    // Toggling Focus Rail again switches back cleanly
    await toggleDailyFocusRail(page);
    await expect(page.getByTestId("daily-focus-rail")).toBeVisible();
    await expect(page.locator('[data-slot="app-inspector"]')).toHaveCount(0);

    // Switch to Document -> header still pinned edge-to-edge & view switcher doesn't shift
    const dailyDocumentBtn = dailyHeader.getByRole("button", { name: "文档", exact: true });
    const d2DocumentBtnBox = await dailyDocumentBtn.boundingBox();
    expect(d2DocumentBtnBox).not.toBeNull();
    await dailyDocumentBtn.click();
    await expect(page.locator('[data-outline-view-mode="document"]')).toBeVisible();
    const d3HeaderBox = await dailyHeader.boundingBox();
    const d3DocumentBtnBox = await dailyDocumentBtn.boundingBox();
    expect(Math.abs(d3HeaderBox!.x - d1HeaderBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(d3HeaderBox!.width - d2HeaderBox!.width)).toBeLessThanOrEqual(1);
    expect(d2HeaderBox!.width).toBeLessThan(d1HeaderBox!.width - 280);
    expect(Math.abs(d3DocumentBtnBox!.x - d2DocumentBtnBox!.x)).toBeLessThanOrEqual(1);
  });

  test("2. 3-tier persistence survives page.reload(), clean route navigation, and syncs to GET /api/v1/preferences", async ({
    page,
    request,
    seeder,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    // --- /tasks: List centered width toggle + Board fluid WidthScope + Priority grouping ---
    await page.goto("/tasks");
    await expect(page.getByTestId("workspace-width-toggle")).toHaveCount(0);

    // Single-column List mode exposes canvas width and shrinks when set to centered
    const fluidListBox = await page.getByTestId("tasks-body-container").boundingBox();
    expect(fluidListBox).not.toBeNull();
    await page.getByTestId("view-display-trigger").click();
    await page.getByTestId("view-display-canvas-width").getByRole("button", { name: "居中" }).click();
    await expect(
      page.getByTestId("view-display-canvas-width").locator('[data-value="centered"]'),
    ).toHaveAttribute("data-pressed", "");
    await expect(
      page.getByTestId("view-display-canvas-width").locator('[data-value="centered"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("view-display-canvas-width")).toBeHidden();
    const centeredListBox = await page.getByTestId("tasks-body-container").boundingBox();
    expect(centeredListBox).not.toBeNull();
    expect(centeredListBox!.width).toBeLessThan(fluidListBox!.width - 100);

    // Switch to Board + Priority grouping: board-or-agenda stays fluid and hides fake canvas-width toggle
    await page.getByTestId("tasks-header").getByRole("button", { name: "看板", exact: true }).click();
    await expect(page.getByTestId("tasks-board-view")).toBeVisible();
    await page.getByTestId("tasks-board-view").getByRole("button", { name: "按优先级" }).click();
    await expect(
      page.getByTestId("tasks-board-view").locator('[data-board-column="priority:p1"]'),
    ).toBeVisible();
    const boardBodyBox = await page.getByTestId("tasks-body-container").boundingBox();
    expect(boardBodyBox).not.toBeNull();
    expect(boardBodyBox!.width).toBeGreaterThanOrEqual(fluidListBox!.width - 4);
    await page.getByTestId("view-display-trigger").click();
    await expect(page.getByTestId("view-display-canvas-width")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Confirm debounced Layer 3 server sync completes
    await expect
      .poll(async () => {
        const res = await apiJson<UserPreferencesRecord>(request, "GET", "/api/v1/preferences");
        return `${res.body.preferences.tasks.viewMode}:${res.body.preferences.tasks.boardGroupBy}:${res.body.preferences.layout.workspaceCanvasWidth}`;
      })
      .toBe("board:priority:centered");

    // Reload keeps Board + Priority (fluid) and preserves Centered for List mode
    await page.reload();
    await expect(
      page.getByTestId("tasks-board-view").locator('[data-board-column="priority:p1"]'),
    ).toBeVisible();
    await expect
      .poll(async () => (await page.getByTestId("tasks-body-container").boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(fluidListBox!.width - 4);

    // Verify centered preference still takes effect when switching back to List, then restore Board
    await page.getByTestId("tasks-header").getByRole("button", { name: "清单", exact: true }).click();
    await expect
      .poll(async () => (await page.getByTestId("tasks-body-container").boundingBox())?.width ?? 0)
      .toBeLessThan(fluidListBox!.width - 100);
    await page.getByTestId("tasks-header").getByRole("button", { name: "看板", exact: true }).click();
    await expect(
      page.getByTestId("tasks-board-view").locator('[data-board-column="priority:p1"]'),
    ).toBeVisible();

    // Navigate away to clean /library and back via sidebar link -> still remembers Tasks preferences!
    await page.locator("aside").getByRole("link", { name: /知识库/ }).first().click();
    await expect(page).toHaveURL(/\/library/);
    await page.locator("aside").getByRole("link", { name: /待办/i }).first().click();
    await expect(
      page.getByTestId("tasks-board-view").locator('[data-board-column="priority:p1"]'),
    ).toBeVisible();

    // --- /daily: Focus Rail open + Document flow view ---
    await page.goto("/daily");
    const dailyHeader = page.getByTestId("daily-header");
    await toggleDailyFocusRail(page);
    await dailyHeader.getByRole("button", { name: "文档", exact: true }).click();
    await expect(page.getByTestId("daily-focus-rail")).toBeVisible();
    await expect
      .poll(async () => {
        const res = await apiJson<UserPreferencesRecord>(request, "GET", "/api/v1/preferences");
        return `${res.body.preferences.daily.focusRailOpen}:${res.body.preferences.daily.viewMode}`;
      })
      .toBe("true:document");

    await page.reload();
    await expect(page.getByTestId("daily-focus-rail")).toBeVisible();
    await expect(page.locator('[data-outline-view-mode="document"]')).toBeVisible();

    // --- /library: Table view + Title sort ---
    await page.goto("/library");
    await page.locator('[aria-label="视图模式"]').getByRole("button", { name: "属性表" }).click();
    const table = page.locator("table");
    await expect(table).toBeVisible();
    await table.locator("thead").getByRole("button", { name: "标题" }).click();
    await expect
      .poll(async () => {
        const res = await apiJson<UserPreferencesRecord>(request, "GET", "/api/v1/preferences");
        return `${res.body.preferences.library.viewMode}:${res.body.preferences.library.sortBy}`;
      })
      .toBe("table:title");

    await page.reload();
    await expect(page.locator("table")).toBeVisible();

    // --- /inbox: Seed a clip & failed binding so Inbox queue renders tabs, verify tab written to URL & persisted across reload ---
    const clipDoc = await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: "V56 Inbox Tab Persist Clip",
      contentMarkdown: "Inbox clip body for persistence test",
    });
    await seeder.createBinding({
      target: { entityType: "document", entityId: clipDoc.id },
      adeKind: "cindy",
      externalThreadId: `v56-sys-${Date.now()}`,
      title: "V56 System Tab Persist Failure",
      status: "failed",
      lastSummary: "Persistence verification failure item",
    });
    await page.goto("/inbox");
    const clipsTab = page.getByRole("button", { name: /待归档捕获/ });
    await expect(clipsTab).toBeVisible();
    await clipsTab.click();
    await expect(page).toHaveURL(/tab=clips/);
    await page.reload();
    await expect(page.getByRole("button", { name: /待归档捕获/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.getByTestId("inbox-pill-tab-system").click();
    await expect(page).toHaveURL(/tab=system/);
    await page.reload();
    await expect(page.getByTestId("inbox-pill-tab-system")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("3. Document 'full' reader measure & Settings Appearance width controls work cleanly", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v56-full");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `V56-FullWidth-${suffix}`,
      contentMarkdown: `# V56 Full Width Measure\n\nThis long paragraph checks whether enabling the full-width reading and editing measure expands the canvas beyond 88ch cleanly without artificial horizontal constraints.`,
    });
    const docId = doc.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docId}`);

    await page.getByRole("button", { name: "更多文档操作" }).click();
    await page.getByRole("menuitem", { name: "排版与阅读偏好" }).click();

    const panel = page.getByTestId("typography-popover-panel");
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "全宽画布", exact: true }).click();

    const fullHost = page.locator('[data-measure="full"]').first();
    await expect(fullHost).toBeVisible();
    const box = await fullHost.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(850);

    await expect
      .poll(async () => {
        const res = await apiJson<UserPreferencesRecord>(request, "GET", "/api/v1/preferences");
        return res.body.preferences.reader.measure;
      })
      .toBe("full");

    await page.reload();
    await expect(page.locator('[data-measure="full"]').first()).toBeVisible();

    // Check Settings Appearance exposes Full width reader measure + Workspace Canvas Width (compact Select)
    await page.goto("/settings/appearance");
    await expect(page.getByText("工作台画布宽度")).toBeVisible();
    const canvasWidthSelect = page.getByRole("combobox", { name: "工作台画布宽度" });
    await expect(canvasWidthSelect).toBeVisible();
    await expect(canvasWidthSelect).toContainText("全宽铺满");
    await canvasWidthSelect.click();
    await expect(page.getByRole("option", { name: "全宽铺满", exact: true })).toBeVisible();
    await page.getByRole("option", { name: "居中宽栏", exact: true }).click();
    await expect(canvasWidthSelect).toContainText("居中宽栏");
    await expect
      .poll(async () => {
        const res = await apiJson<UserPreferencesRecord>(request, "GET", "/api/v1/preferences");
        return res.body.preferences.layout.workspaceCanvasWidth;
      })
      .toBe("centered");
  });
});
