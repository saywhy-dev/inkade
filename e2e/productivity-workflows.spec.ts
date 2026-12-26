import {
  apiJson,
  expect,
  getTodayLocalDate,
  MOD_KEY,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

interface TaskCardRecordDto {
  readonly id: string;
  readonly title: string;
  readonly taskKey: string | null;
  readonly projectId: string | null;
  readonly scheduledDate?: string | null;
  readonly scheduledSlot?: string | null;
}

interface TaskCardListDto {
  readonly tasks: readonly TaskCardRecordDto[];
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test.describe("V4.1 Productivity & Craft Workflows", () => {
  test("1. QuickCapture desktop modal + progressive disclosure, ? shortcuts search, and Cmd+K todo <text>", async ({
    page,
  }) => {
    const suffix = uniqueSuffix("v41-qc");
    const cmdTodoTitle = `CmdK快速待办-${suffix}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();

    // Open QuickCapture via C -> renders centered DialogPopup on desktop with RichMarkdownComposer
    await page.keyboard.press("c");
    const quickCaptureDialog = page.getByRole("dialog");
    await expect(quickCaptureDialog).toBeVisible();

    const composer = quickCaptureDialog.getByTestId("quick-capture-composer");
    await expect(composer).toBeVisible();
    const box = await composer.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(360);

    // Regression: empty taskItem in RichMarkdownComposer must stretch > div to full row width so clicking right of the checkbox focuses and types inside the task item (not jumping into the trailing paragraph).
    const composerEditor = composer.locator(".ProseMirror");
    await composerEditor.click();
    await page.keyboard.type("[] ");
    const taskItem = composerEditor.locator('li[data-type="taskItem"]').first();
    await expect(taskItem).toBeVisible();
    const taskContent = taskItem.locator(":scope > div");
    const taskRowBox = await taskItem.boundingBox();
    const taskContentBox = await taskContent.boundingBox();
    expect(taskRowBox).not.toBeNull();
    expect(taskContentBox).not.toBeNull();
    expect(taskContentBox!.width).toBeGreaterThan(taskRowBox!.width * 0.6);

    // Progressive disclosure: URL & Tags hidden by default on daily target until toggled (also moves focus out of composer)
    const tagsInput = quickCaptureDialog.getByPlaceholder("例如：idea, research");
    await expect(tagsInput).toHaveCount(0);
    await quickCaptureDialog.getByRole("button", { name: "添加标签" }).click();
    await expect(tagsInput).toBeVisible();

    // Click real coordinates to the right of the checkbox on the empty task row and type -> text must land inside the taskItem
    const taskNote = `右侧点击输入待办-${suffix}`;
    const clickTargetBox = await taskItem.boundingBox();
    expect(clickTargetBox).not.toBeNull();
    await page.mouse.click(
      clickTargetBox!.x + Math.round(clickTargetBox!.width * 0.45),
      clickTargetBox!.y + Math.round(clickTargetBox!.height / 2),
    );
    await page.keyboard.type(taskNote);
    await expect(taskContent).toContainText(taskNote);
    await expect(composerEditor.locator(":scope > p")).not.toContainText(taskNote);

    // Checking the task item marks it completed with strikethrough styling
    const taskCheckbox = taskItem.locator('input[type="checkbox"]').first();
    await taskCheckbox.click();
    await expect(taskItem).toHaveAttribute("data-checked", "true");
    const checkedDecoration = await taskContent.evaluate((el) =>
      getComputedStyle(el).textDecorationLine,
    );
    expect(checkedDecoration).toContain("line-through");

    await page.keyboard.press("Escape");
    await expect(quickCaptureDialog).toHaveCount(0);

    // `?` opens the right-docked searchable shortcuts drawer (auto-focused search filters all groups)
    await page.keyboard.press("?");
    const shortcutsDrawer = page.getByTestId("global-shortcuts-drawer");
    await expect(shortcutsDrawer).toBeVisible();
    const shortcutsSearch = shortcutsDrawer.getByPlaceholder("搜索快捷键或功能…");
    await expect(shortcutsSearch).toBeFocused();
    await expect(shortcutsDrawer.getByText("打开全局命令与检索面板")).toBeVisible();
    await page.keyboard.type("暂缓");
    await expect(shortcutsSearch).toHaveValue("暂缓");
    await expect(shortcutsDrawer.getByText("暂缓当前条目")).toBeVisible();
    await expect(shortcutsDrawer.getByText("打开全局命令与检索面板")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(shortcutsDrawer).toHaveCount(0);

    // Inline `todo <text>` inside Command Palette -> creates first-class Task via V2 SyncEngine / REST
    await page.keyboard.press(`${MOD_KEY}+k`);
    const paletteInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill(`todo ${cmdTodoTitle}`);
    const addTodoOption = page.getByText(`新增待办至今日：「${cmdTodoTitle}」`).first();
    await expect(addTodoOption).toBeVisible();
    await addTodoOption.click();

    await expect
      .poll(async () => {
        const res = await page.request.get("/api/v1/tasks?includeCompleted=false");
        if (!res.ok()) return false;
        const json = (await res.json()) as {
          readonly tasks?: ReadonlyArray<{ readonly title: string }>;
        };
        return Boolean(json.tasks?.some((t) => t.title.includes(cmdTodoTitle)));
      })
      .toBe(true);

    await page.goto("/tasks");
    await expect(page.locator('[data-slot="task-item-card"]', { hasText: cmdTodoTitle }).first()).toBeVisible();
  });

  test("2. Tasks Quick-Add (N), When Evening Reschedule, Tonight Section Split, and Space Soft-Fade + Undo", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v41-tasks");
    const taskTitle = `晚间代码评审-${suffix}`;
    const distractorTitle = `${taskTitle}-旧`;
    const unprojectedTitle = `晨间站会-${suffix}`;
    const today = getTodayLocalDate();
    const projectKeyPrefix = "QAK";
    const projectName = `QuickAdd项目-${suffix}`;

    // Pin the task's project membership up front: a project task must get a project-scoped task key.
    const projectRes = await apiJson<{ readonly project: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/projects",
      { data: { spaceId: "spc_daily", name: projectName, keyPrefix: projectKeyPrefix, color: "indigo" } },
    );
    expect(projectRes.status, JSON.stringify(projectRes.body)).toBe(201);
    const projectId = projectRes.body.project.id;
    seeder.trackProject(projectId);

    // Distractor guard: an older same-space task whose title shares the new task's prefix must
    // never be able to satisfy the exact new-title locator or its key/title assertions.
    const distractorRes = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: distractorTitle,
          scheduledDate: today,
          scheduledSlot: "evening",
          parseQuickSyntax: false,
        },
      },
    );
    expect(distractorRes.status, JSON.stringify(distractorRes.body)).toBe(201);
    seeder.trackTask(distractorRes.body.task.id);

    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();

    const exactTitleText = (title: string) =>
      page
        .getByTestId("task-card-title-text")
        .filter({ hasText: new RegExp(`^${escapeRegexLiteral(title)}$`) });
    const cardByExactTitle = (title: string) =>
      page.locator('[data-slot="task-item-card"]').filter({ has: exactTitleText(title) });

    const distractorCard = cardByExactTitle(distractorTitle);
    await expect(distractorCard).toBeVisible();
    await expect(distractorCard.getByTestId("task-card-key")).toHaveText(/^TSK-\d+$/);
    await expect(distractorCard.getByTestId("task-card-title-text")).toHaveText(distractorTitle);
    await expect(cardByExactTitle(taskTitle)).toHaveCount(0);

    // Hold the first task object.upsert push so the optimistic (pre-server-ack) card is observable:
    // it has no task key yet, yet its complete title must already match exactly.
    let releaseCreatePush: () => void = () => {};
    const createPushGate = new Promise<void>((resolve) => {
      releaseCreatePush = resolve;
    });
    let gatedCreatePushCount = 0;
    await page.route("**/api/v1/sync/push", async (route) => {
      const body = route.request().postData() ?? "";
      if (body.includes('"object.upsert"') && body.includes('"task"') && body.includes(taskTitle)) {
        gatedCreatePushCount += 1;
        await createPushGate;
      }
      await route.continue();
    });

    // Press N to open Quick Capture in task mode, pin the target space, attach the project, choose Tonight, submit.
    await page.keyboard.press("n");
    const captureDialog = page.getByTestId("quick-capture-dialog");
    await expect(captureDialog).toBeVisible();
    const quickInput = captureDialog.getByTestId("quick-capture-title-input");
    await expect(quickInput).toBeFocused();
    await quickInput.fill(`${taskTitle} #craft`);
    await captureDialog.getByTestId("quick-capture-space-picker").click();
    await page.getByRole("option", { name: /^Daily$/ }).click();
    await captureDialog.getByTestId("quick-capture-project-picker").click();
    await page
      .getByRole("option", {
        name: new RegExp(`${escapeRegexLiteral(projectName)}`),
      })
      .click();
    await captureDialog.getByRole("button", { name: "排期" }).click();
    await page.getByRole("option", { name: /今晚/ }).click();
    await captureDialog.getByRole("button", { name: "创建待办", exact: true }).click();

    const taskCard = cardByExactTitle(taskTitle);
    await expect(taskCard).toBeVisible();
    await expect(taskCard.getByTestId("task-card-title-text")).toHaveText(taskTitle);
    await expect(taskCard.getByTestId("task-card-key")).toHaveCount(0);
    await expect.poll(() => gatedCreatePushCount).toBeGreaterThan(0);

    // Releasing the push acknowledges the create: the project-scoped key lands without altering title semantics.
    releaseCreatePush();
    const taskKeyLocator = taskCard.getByTestId("task-card-key");
    await expect(taskKeyLocator).toHaveText(new RegExp(`^${projectKeyPrefix}-\\d+$`));
    await expect(taskCard.getByTestId("task-card-title-text")).toHaveText(taskTitle);

    await expect
      .poll(async () => {
        const res = await apiJson<TaskCardListDto>(
          request,
          "GET",
          "/api/v1/tasks?includeCompleted=true",
        );
        if (res.status !== 200) return null;
        return res.body.tasks.find((task) => task.title === taskTitle)?.taskKey ?? null;
      })
      .toMatch(new RegExp(`^${projectKeyPrefix}-\\d+$`));
    const persistedTaskList = await apiJson<TaskCardListDto>(
      request,
      "GET",
      "/api/v1/tasks?includeCompleted=true",
    );
    const persistedTask =
      persistedTaskList.body.tasks.find((task) => task.title === taskTitle) ?? null;
    const taskKey = persistedTask?.taskKey ?? "";
    expect(persistedTask?.projectId).toBe(projectId);
    expect(persistedTask?.scheduledDate).toBe(today);
    expect(persistedTask?.scheduledSlot).toBe("evening");
    if (persistedTask) seeder.trackTask(persistedTask.id);
    await expect(taskKeyLocator).toHaveText(taskKey);

    // Second scenario: the same Quick-Add without a project yields the workspace-scoped key.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("n");
    const secondDialog = page.getByTestId("quick-capture-dialog");
    await expect(secondDialog).toBeVisible();
    const secondInput = secondDialog.getByTestId("quick-capture-title-input");
    await expect(secondInput).toBeFocused();
    await secondInput.fill(unprojectedTitle);
    await secondDialog.getByRole("button", { name: "排期" }).click();
    await page.getByRole("option", { name: /今晚/ }).click();
    await secondDialog.getByRole("button", { name: "创建待办", exact: true }).click();

    const unprojectedCard = cardByExactTitle(unprojectedTitle);
    await expect(unprojectedCard).toBeVisible();
    await expect(unprojectedCard.getByTestId("task-card-title-text")).toHaveText(unprojectedTitle);
    await expect(unprojectedCard.getByTestId("task-card-key")).toHaveText(/^TSK-\d+$/);

    await expect
      .poll(async () => {
        const res = await apiJson<TaskCardListDto>(
          request,
          "GET",
          "/api/v1/tasks?includeCompleted=true",
        );
        if (res.status !== 200) return null;
        return res.body.tasks.find((task) => task.title === unprojectedTitle)?.taskKey ?? null;
      })
      .toMatch(/^TSK-\d+$/);
    const unprojectedTaskList = await apiJson<TaskCardListDto>(
      request,
      "GET",
      "/api/v1/tasks?includeCompleted=true",
    );
    const unprojectedTask =
      unprojectedTaskList.body.tasks.find((task) => task.title === unprojectedTitle) ?? null;
    expect(unprojectedTask?.projectId).toBeNull();
    if (unprojectedTask) seeder.trackTask(unprojectedTask.id);

    await page.unroute("**/api/v1/sync/push");

    // Reload: key, complete title, tonight schedule, project grouping, and the distractor all persist.
    await page.reload();
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();
    const persistedCard = cardByExactTitle(taskTitle);
    await expect(persistedCard).toBeVisible();
    await expect(persistedCard.getByTestId("task-card-key")).toHaveText(taskKey);
    await expect(persistedCard.getByTestId("task-card-title-text")).toHaveText(taskTitle);
    await expect(persistedCard.getByText("今晚")).toBeVisible();
    const persistedUnprojectedCard = cardByExactTitle(unprojectedTitle);
    await expect(persistedUnprojectedCard.getByTestId("task-card-key")).toHaveText(/^TSK-\d+$/);
    await expect(persistedUnprojectedCard.getByTestId("task-card-title-text")).toHaveText(
      unprojectedTitle,
    );
    await expect(distractorCard.getByTestId("task-card-key")).toHaveText(/^TSK-\d+$/);
    await expect(distractorCard.getByTestId("task-card-title-text")).toHaveText(distractorTitle);

    const reloadedTaskList = await apiJson<TaskCardListDto>(
      request,
      "GET",
      "/api/v1/tasks?includeCompleted=true",
    );
    const reloadedTask =
      reloadedTaskList.body.tasks.find((task) => task.title === taskTitle) ?? null;
    expect(reloadedTask?.id).toBe(persistedTask?.id);
    expect(reloadedTask?.taskKey).toBe(taskKey);
    expect(reloadedTask?.projectId).toBe(projectId);
    expect(reloadedTask?.scheduledDate).toBe(today);
    expect(reloadedTask?.scheduledSlot).toBe("evening");

    // Switch to Today tab -> shows Tonight group heading with the project task still in that group.
    const todayChip = page.getByRole("button", { name: /^今日(?:\s+\d+)?$/ });
    await todayChip.click();
    await expect(todayChip).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: /今晚/ })).toBeVisible();
    await expect(persistedCard).toBeVisible();

    // Focus row via keyboard `j` (desktop single-click opens detail drawer) and complete with Space -> triggers Undo toast & allows undo
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const rowCount = await page.locator('[data-slot="task-item-card"]').count();
    for (let i = 0; i < Math.max(1, rowCount) + 2; i += 1) {
      if ((await persistedCard.getAttribute("data-selected")) === "true") break;
      await page.keyboard.press("j");
    }
    await expect(persistedCard).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("Space");
    await expect(page.getByText(`已完成「${taskTitle}」`)).toBeVisible();
    await page.getByRole("button", { name: "撤销" }).click();
    await expect(persistedCard).toBeVisible();
  });

  test("3. Inbox Snooze (H / Snoozed Tab / Wake), Mark Unread (U), and Clear Read (Shift+Backspace)", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v41-inb");
    const clipOneTitle = `暂缓测试一-${suffix}`;
    const clipTwoTitle = `已读清理二-${suffix}`;

    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: clipOneTitle,
      contentMarkdown: `# ${clipOneTitle}\n\n测试暂缓与未读状态。`,
      sourceUrl: "https://example.org/snooze-one",
    });

    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: clipTwoTitle,
      contentMarkdown: `# ${clipTwoTitle}\n\n测试已读批量清空。`,
      sourceUrl: "https://example.org/clear-two",
    });

    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto("/inbox?tab=clips");

    const rowOne = page.locator("button", { hasText: clipOneTitle }).first();
    await expect(rowOne).toBeVisible();
    await rowOne.click();

    // Toggle unread with U -> blue unread indicator dot appears
    await page.keyboard.press("u");
    await expect(rowOne.locator("span.bg-blue-500")).toBeVisible();

    // Open Snooze popover with H -> snooze until Tomorrow morning -> exits active queue
    await page.keyboard.press("h");
    await page.getByRole("button", { name: /明早 09:00/ }).click();
    await expect(page.locator("button", { hasText: clipOneTitle })).toHaveCount(0);

    // Switch to Snoozed tab -> wake item back to Inbox
    await page.getByRole("button", { name: /已暂缓/ }).click();
    const snoozedRowOne = page.locator("button", { hasText: clipOneTitle }).first();
    await expect(snoozedRowOne).toBeVisible();
    await snoozedRowOne.click();
    await page.getByRole("button", { name: "立即唤醒" }).click();

    // Switch back to Captures tab -> clipOneTitle is back, clipTwoTitle is read
    await page.getByRole("button", { name: /待归档捕获/ }).click();
    await expect(page.locator("button", { hasText: clipOneTitle }).first()).toBeVisible();
    await expect(page.locator("button", { hasText: clipTwoTitle }).first()).toBeVisible();

    // Clear Read via Shift+Backspace -> opens preview confirmation -> clipTwoTitle archived while unread clipOneTitle remains!
    await page.keyboard.press("Shift+Backspace");
    const clearReadDialog = page.getByTestId("inbox-batch-preview-dialog");
    await expect(clearReadDialog).toBeVisible();
    await clearReadDialog.getByTestId("inbox-batch-preview-confirm").click();
    await expect(clearReadDialog).toHaveCount(0);
    await expect(page.locator("button", { hasText: clipTwoTitle })).toHaveCount(0);
    await expect(page.locator("button", { hasText: clipOneTitle }).first()).toBeVisible();
  });

  test("4. Library Multi-Select Bulk Bar & Display Options (Shift+V), plus Daily Focus Schedule & Serendipity Review", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v41-lib");
    const noteTitle = `知识沉淀卡片-${suffix}`;
    const todoText = `时段调度验证-${suffix}`;

    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: noteTitle,
      contentMarkdown: `# ${noteTitle}\n\n这是一段用于验证 Library 视图配置、多选批量栏以及 Daily 每日漫游卡片引用功能的充足正文文本内容。`,
      tags: ["v41"],
      pinned: true,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");
    await expect(page.getByText(noteTitle).first()).toBeVisible();

    // Multi-select item via checkbox -> floating bottom bulk bar renders
    const selectCheckbox = page.getByRole("checkbox", { name: `选中「${noteTitle}」` }).first();
    await selectCheckbox.click({ force: true });
    const bulkBar = page.getByTestId("library-bulk-bar");
    await expect(bulkBar).toBeVisible();
    await bulkBar.getByRole("button", { name: "取消选择" }).click();
    await expect(bulkBar).toHaveCount(0);

    // Toggle Display Options via Shift+V and hide excerpts -> wait for debounced server PATCH before reload
    await page.keyboard.press("Shift+V");
    const excerptLabel = page.locator("label", { hasText: "显示正文摘要" });
    await expect(excerptLabel).toBeVisible();
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/preferences") &&
          res.request().method() === "PATCH" &&
          (res.request().postData()?.includes('"showExcerpt":false') ?? false) &&
          res.status() === 200,
      ),
      excerptLabel.locator('[role="switch"]').click(),
    ]);
    await page.keyboard.press("Escape");

    await page.reload();
    // Scope excerpt assertion to the list pane: split-preview editor on the right renders the full document body.
    const listPane = page.getByTestId("library-list-virtual");
    await expect(listPane).toBeVisible();
    await expect(listPane.getByText(noteTitle).first()).toBeVisible();
    await expect(listPane.getByText("这是一段用于验证 Library 视图配置")).toHaveCount(0);
    await page.keyboard.press("Shift+V");
    await expect(
      page.locator("label", { hasText: "显示正文摘要" }).locator('[role="switch"]'),
    ).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");

    // Daily Focus Rail: add a todo, assign time block + 30m, verify Serendipity Review Card & Quote to Today
    await page.goto("/daily");
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();
    await page.keyboard.press(`${MOD_KEY}+k`);
    const palInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await expect(palInput).toBeVisible();
    await palInput.fill(`todo ${todoText}`);
    await page.getByText(`新增待办至今日：「${todoText}」`).first().click();
    await expect(palInput).toHaveCount(0);

    await page.keyboard.press(`${MOD_KEY}+Shift+B`);
    const focusRail = page.getByTestId("daily-focus-rail");
    await expect(focusRail).toBeVisible();

    const sumBadgeBefore = focusRail.getByText(/^Σ \d+m$/);
    const beforeMinutesText =
      (await sumBadgeBefore.count()) > 0 ? await sumBadgeBefore.first().textContent() : null;
    const beforeMinutes = beforeMinutesText
      ? Number.parseInt(beforeMinutesText.replace(/\D/g, ""), 10) || 0
      : 0;

    const taskRow = focusRail.locator("div.group", { hasText: todoText }).first();
    await taskRow.getByRole("button", { name: "安排日程时段与时长" }).click({ force: true });
    await page.getByRole("button", { name: "上午", exact: true }).click();
    const morningGroup = focusRail.locator("div.flex.flex-col.gap-1", { hasText: "上午" });
    await expect(morningGroup.getByText(todoText)).toBeVisible();
    const morningTaskRow = morningGroup.locator("div.group", { hasText: todoText }).first();
    const scheduleTrigger = morningTaskRow.getByRole("button", { name: "安排日程时段与时长" });
    if ((await scheduleTrigger.getAttribute("aria-expanded")) !== "true") {
      await scheduleTrigger.click({ force: true });
    }
    const durationPushPromise = page.waitForResponse(
      (res) =>
        res.status() === 200 &&
        res.request().method() !== "GET" &&
        (res.url().includes("/api/v1/sync/push") || res.url().includes("/api/v1/tasks/")) &&
        (res.request().postData() ?? "").includes('"durationMin":30'),
    );
    await page.getByRole("button", { name: "30m", exact: true }).click();
    await page.keyboard.press("Escape");

    await expect(morningTaskRow.getByText("30m", { exact: true })).toBeVisible();
    await expect(focusRail.getByText(`Σ ${beforeMinutes + 30}m`)).toBeVisible();
    await durationPushPromise;

    await page.reload();
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();
    // V5.6: daily.focusRailOpen is persisted across reload (avoid pressing Cmd+Shift+B which would close it)
    const reloadedRail = page.getByTestId("daily-focus-rail");
    await expect(reloadedRail).toBeVisible();
    await expect(
      reloadedRail.locator("div.group", { hasText: todoText }).first().getByText("30m", { exact: true }),
    ).toBeVisible();
    await expect(reloadedRail.getByText(`Σ ${beforeMinutes + 30}m`)).toBeVisible();

    // Daily Serendipity card visible & Quote to Today works unconditionally (pinned doc guaranteed present)
    const serendipityCard = reloadedRail.getByTestId("daily-serendipity-card");
    await expect(serendipityCard).toBeVisible();
    const quoteBtn = serendipityCard.getByRole("button", { name: "引用至今日" }).first();
    await expect(quoteBtn).toBeVisible();
    await quoteBtn.click();
    await expect(page.getByText(/已引用 \[\[.*\]\] 至今日大纲/)).toBeVisible();
  });
});
