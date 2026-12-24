import type { Page } from "@playwright/test";
import {
  apiJson,
  expect,
  getTodayLocalDate,
  MOD_KEY,
  shiftDateString,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

/**
 * The inline tasks status segmented control was replaced by the unified filter popover:
 * `tasks-filter-trigger` -> `[data-filter-dimension="status"]` -> `[data-filter-value="…"]`.
 */
async function setTaskStatusFilter(
  page: Page,
  status: "open" | "completed" | "all",
): Promise<void> {
  await page.getByTestId("tasks-filter-trigger").click();
  await page.locator('[data-filter-dimension="status"]').click();
  await page.locator(`[data-filter-value="${status}"]`).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("unified-filter-dimensions")).toBeHidden();
  // `open` is the default status filter, so it carries no chip; completed/all surface one
  if (status === "open") {
    await expect(page.locator('[data-filter-chip="status"]')).toHaveCount(0);
  } else {
    await expect(page.locator('[data-filter-chip="status"]')).toBeVisible();
  }
}

test.describe("Outline, Daily & Global Tasks", () => {
  test("CJK IME composition guard, Chinese outline indent/outdent, and checkbox completion", async ({
    page,
    request,
    seeder,
  }) => {
    const today = getTodayLocalDate();
    const parentText = `中文父节点-${uniqueSuffix("ime")}`;
    const childText = `中文子节点-${uniqueSuffix("child")}`;

    await page.goto("/daily");
    const editor = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(editor).toBeVisible();

    // Create a fresh root node via toolbar button
    await page.getByRole("button", { name: "新建节点" }).click();
    await expect(editor).toBeFocused();

    // Simulate CJK IME composition: Enter during composing must NOT split the node
    const countBeforeIme = await editor.locator("[data-outline-item]").count();
    await editor.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      el.dispatchEvent(
        new CompositionEvent("compositionupdate", { bubbles: true, data: "zhongwen" }),
      );
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 229,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      el.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "" }),
      );
    });
    expect(await editor.locator("[data-outline-item]").count()).toBe(countBeforeIme);

    // Type Chinese text after composition ends
    await page.keyboard.insertText(parentText);
    const parentItem = editor.locator("[data-outline-item]", { hasText: parentText }).first();
    await expect(parentItem).toBeVisible();

    // Wait for debounced batch save to flush and confirm persistence across reload
    await expect(parentItem).toHaveAttribute("data-node-id", /^nod_/);

    // Create a child sibling with Enter, type Chinese text, and Tab to indent
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(childText);
    await page.keyboard.press("Tab");

    const nestedChild = parentItem.locator(`.inkade-pm-content > [data-outline-item]`, {
      hasText: childText,
    });
    await expect(nestedChild).toBeVisible();

    // Shift+Tab outdents back to root, then Tab indents again
    await page.keyboard.press("Shift+Tab");
    await expect(nestedChild).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(nestedChild).toBeVisible();

    // Toggle todo checkbox via Mod+Enter and complete it by clicking checkbox
    await page.keyboard.press(`${MOD_KEY}+Enter`);
    await expect(nestedChild).toHaveAttribute("data-checked", "false");
    const todoCheckbox = nestedChild.locator('> div [role="checkbox"]').first();
    await expect(todoCheckbox).toBeVisible();
    await todoCheckbox.dispatchEvent("mousedown");
    await expect(nestedChild).toHaveAttribute("data-checked", "true");

    // Wait for debounced batch save to flush child creation + indent + checked state to server
    await expect(nestedChild).toHaveAttribute("data-node-id", /^nod_/);
    const parentNodeId = (await parentItem.getAttribute("data-node-id")) ?? "";
    const childNodeId = (await nestedChild.getAttribute("data-node-id")) ?? "";
    expect(parentNodeId).toMatch(/^nod_/);
    expect(childNodeId).toMatch(/^nod_/);
    seeder.trackOutlineNode(childNodeId);
    seeder.trackOutlineNode(parentNodeId);

    const dailyRes = await apiJson<{ document: { id: string } }>(
      request,
      "GET",
      `/api/v1/documents/daily/${today}`,
    );
    expect(dailyRes.status).toBe(200);
    const dailyDocId = dailyRes.body.document.id;

    await expect
      .poll(
        async () => {
          const nodesRes = await apiJson<{
            nodes: ReadonlyArray<{
              readonly id: string;
              readonly parentNodeId: string | null;
              readonly contentMarkdown: string;
              readonly checked: boolean | null;
            }>;
          }>(request, "GET", `/api/v1/documents/${dailyDocId}/nodes`);
          const child = nodesRes.body.nodes.find((n) => n.id === childNodeId);
          return child
            ? {
                parentNodeId: child.parentNodeId,
                checked: child.checked,
                hasText: child.contentMarkdown.includes(childText),
              }
            : null;
        },
        { timeout: 10_000 },
      )
      .toEqual({ parentNodeId, checked: true, hasText: true });

    // Reload and verify server-persisted tree + checked state
    await page.reload();
    const reloadedEditor = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(reloadedEditor).toBeVisible();
    const reloadedParent = reloadedEditor
      .locator("[data-outline-item]", { hasText: parentText })
      .first();
    await expect(reloadedParent).toBeVisible();
    const reloadedChild = reloadedParent.locator(".inkade-pm-content > [data-outline-item]", {
      hasText: childText,
    });
    await expect(reloadedChild).toHaveAttribute("data-checked", "true");
  });

  test("Polymorphic views (Outline / Board / Focus Tasks), Mini Calendar Heatmap, Daily Stream, and /tasks", async ({
    page,
    request,
    seeder,
  }) => {
    const today = getTodayLocalDate();
    const taskTitle = `全局待办验证-${uniqueSuffix("task")}`;
    const yesterdayNote = `昨日流式节点-${uniqueSuffix("stream")}`;

    // Seed today's todo and a prior day's outline via API
    const todayDaily = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      `/api/v1/documents/daily/${today}`,
    );
    expect([200, 201]).toContain(todayDaily.status);

    const createdTodo = await apiJson<{ node: { id: string } }>(
      request,
      "POST",
      "/api/v1/outline-nodes",
      {
        data: {
          documentId: todayDaily.body.document.id,
          parentNodeId: null,
          contentMarkdown: `${taskTitle} #e2e`,
          checked: false,
        },
      },
    );
    expect(createdTodo.status).toBe(201);
    seeder.trackOutlineNode(createdTodo.body.node.id);

    const createdFocusTask = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: `${taskTitle} #e2e`,
          scheduledDate: today,
          tags: ["e2e"],
        },
      },
    );
    expect(createdFocusTask.status).toBe(201);
    seeder.trackTask(createdFocusTask.body.task.id);

    const prevDate = shiftDateString(today, -2);
    const prevDaily = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      `/api/v1/documents/daily/${prevDate}`,
    );
    expect([200, 201]).toContain(prevDaily.status);
    const prevNodeRes = await apiJson<{ node: { id: string } }>(
      request,
      "POST",
      "/api/v1/outline-nodes",
      {
        data: {
          documentId: prevDaily.body.document.id,
          parentNodeId: null,
          contentMarkdown: yesterdayNote,
          checked: false,
        },
      },
    );
    expect(prevNodeRes.status).toBe(201);
    seeder.trackOutlineNode(prevNodeRes.body.node.id);

    await page.goto("/daily");
    await expect(page.locator(".inkade-pm-outliner")).toContainText(taskTitle);

    // Switch Outline -> Document (文档): same stable outline storage, document-flow behaviour preset
    await page.getByRole("button", { name: "文档", exact: true }).click();
    await expect(page.locator('[data-outline-view-mode="document"]')).toBeVisible();
    await expect(page.locator(".inkade-pm-outliner")).toContainText(taskTitle);

    // Switch Document -> Focus Tasks (待办)
    await page.getByRole("button", { name: "待办", exact: true }).click();
    await expect(page.getByRole("paragraph").filter({ hasText: taskTitle })).toBeVisible();

    // Switch back to Outline (大纲) — switching never loses the shared outline nodes
    await page.getByRole("button", { name: "大纲" }).click();
    await expect(page.locator(".inkade-pm-outliner")).toBeVisible();
    await expect(page.locator('[data-outline-view-mode="outline"]')).toBeVisible();

    // Open Mini Calendar Heatmap popover
    await page.getByRole("button", { name: "切换日期与热力图" }).click();
    await expect(page.getByText("近 90 天大纲热力日历")).toBeVisible();
    await page.keyboard.press("Escape");

    // Gentle yesterday rollover strip: one click carries yesterday's open todo into today
    await expect(page.getByText(/昨日有 \d+ 条未完成待办/)).toBeVisible();
    await page.getByRole("button", { name: "全部转入今日" }).click();
    await expect(page.getByText(yesterdayNote)).toBeVisible();

    // The ⋯ menu keeps the Wave 1 scheduled-Briefings entry now that the Display popover is retired
    await page.getByRole("button", { name: "更多操作" }).click();
    await expect(page.getByRole("menuitem", { name: "管理定时简报" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Navigate to Global /tasks page, filter, and toggle completion
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();

    // The inline search bar is gone: the unified top-bar filter now drives narrowing (KPI group + status)
    const taskCard = page.locator('[data-slot="task-item-card"]', { hasText: taskTitle }).first();
    await expect(taskCard).toBeVisible();

    // Filter by Today group
    const todayChip = page.getByRole("button", { name: /^今日(?:\s+\d+)?$/ });
    await todayChip.click();
    await expect(todayChip).toHaveAttribute("aria-pressed", "true");
    await expect(taskCard).toBeVisible();

    // Complete task in /tasks. A completed task leaves the Today date bucket by design, so
    // switch back to all groups before narrowing the status to completed.
    await taskCard.getByRole("checkbox").click();
    const allGroupsChip = page.getByRole("button", { name: /^全部分组(?:\s+\d+)?$/ });
    await allGroupsChip.click();
    await expect(allGroupsChip).toHaveAttribute("aria-pressed", "true");
    await setTaskStatusFilter(page, "completed");
    await expect(page.locator('[data-slot="task-item-card"]', { hasText: taskTitle }).first()).toBeVisible();
  });

  test("Opening task detail from a historical Daily page preserves date and outline draft in place", async ({
    page,
    request,
    seeder,
  }) => {
    const today = getTodayLocalDate();
    const pastDate = shiftDateString(today, -5);
    const suffix = uniqueSuffix("hist");
    const taskTitle = `历史日任务-${suffix}`;
    const draftNote = `历史日未提交草稿-${suffix}`;

    const createdTask = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: taskTitle,
          scheduledDate: pastDate,
        },
      },
    );
    expect(createdTask.status).toBe(201);
    seeder.trackTask(createdTask.body.task.id);

    await page.goto(`/daily/${pastDate}`);
    const editor = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(editor).toBeVisible();

    // Type text into the historical day's outline before clicking the focus task
    await page.getByRole("button", { name: "新建节点" }).click();
    await page.keyboard.insertText(draftNote);
    await expect(editor).toContainText(draftNote);

    // Click the task title in the Daily focus strip -> opens in-place TaskDetailDrawer
    const taskBtn = page.getByRole("button", { name: taskTitle }).first();
    await expect(taskBtn).toBeVisible();
    await taskBtn.click();

    const drawer = page.getByRole("dialog", { name: "待办详情" });
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(taskTitle);
    // Must remain on the exact historical Daily route
    await expect(page).toHaveURL(new RegExp(`/daily/${pastDate}$`));

    // Close the drawer and verify draft + historical date remain intact
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/daily/${pastDate}$`));
    await expect(editor).toContainText(draftNote);
  });

  test("Narrow mobile Daily page (390px) keeps persistent All Tasks entry on zero-task day without altering 4-tab bottom nav", async ({
    page,
  }) => {
    const today = getTodayLocalDate();
    const emptyFutureDate = shiftDateString(today, 45);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/daily/${emptyFutureDate}`);

    // Persistent narrow-screen entry is visible even when 0 tasks are scheduled for that day
    const allTasksEntry = page.getByTestId("daily-mobile-all-tasks-entry");
    await expect(allTasksEntry).toBeVisible();

    // Bottom primary mobile nav keeps exactly 4 primary route links (Today / Inbox / Library / Threads)
    const mobileNav = page.getByRole("navigation", { name: "移动端底部导航" });
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.locator("a")).toHaveCount(4);

    // Navigate to /tasks and smoothly return to the exact daily date via browser back
    await allTasksEntry.click();
    await expect(page).toHaveURL(/\/tasks/);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/daily/${emptyFutureDate}$`));
    await expect(allTasksEntry).toBeVisible();
  });
});
