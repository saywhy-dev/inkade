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

/** Tasks status switching moved into the unified filter popover (the inline segmented control is gone). */
async function setTaskStatusFilter(
  page: Page,
  status: "open" | "completed" | "all",
): Promise<void> {
  // The status dimension is multi-select, so clear any previous status chip first to make this pick
  // exclusive (otherwise "open" would be added to the existing "completed" selection).
  const statusChipRemove = page.locator('[data-filter-chip-remove="status"]');
  if ((await statusChipRemove.count()) > 0) await statusChipRemove.click();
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

interface OutlineNodeDto {
  readonly id: string;
  readonly documentId: string;
  readonly parentNodeId: string | null;
  readonly contentMarkdown: string;
  readonly contentText: string;
  readonly checked: boolean | null;
  readonly scheduledDate?: string | null;
  readonly dueDate?: string | null;
  readonly recurrenceRule?: string | null;
}

interface TaskRecordDto {
  readonly id: string;
  readonly taskKey?: string | null;
  readonly spaceId: string;
  readonly title: string;
  readonly scheduledDate?: string | null;
  readonly dueDate?: string | null;
  readonly recurrenceRule?: string | null;
  readonly completedAt?: string | null;
}

interface TaskListDto {
  readonly tasks: TaskRecordDto[];
}

test.describe("PR-15: Wave 1-4 Core Remediation E2E Regressions", () => {
  test("1. Outline Zoom+Flush, SSE caret preservation, menu nodeId pinning & recursive paste", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p15-outline");
    const docTitle = `大纲回归-${suffix}`;
    const textA = `父节点A-${suffix}`;
    const textA1 = `子项A1-${suffix}`;
    const textB = `兄弟B-${suffix}`;
    const textExtAboveB = `外部插入B前-${suffix}`;
    const textBUpdated = `兄弟B并发更新-${suffix}`;

    // Seed Outline document with Parent A -> Child A-1, and Sibling B
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "outline",
      title: docTitle,
    });
    const docId = doc.id;

    const nodeARes = await apiJson<{ node: OutlineNodeDto }>(
      request,
      "POST",
      "/api/v1/outline-nodes",
      {
        data: {
          documentId: docId,
          parentNodeId: null,
          contentMarkdown: textA,
        },
      },
    );
    expect(nodeARes.status).toBe(201);
    const nodeAId = nodeARes.body.node.id;

    const nodeA1Res = await apiJson<{ node: OutlineNodeDto }>(
      request,
      "POST",
      "/api/v1/outline-nodes",
      {
        data: {
          documentId: docId,
          parentNodeId: nodeAId,
          contentMarkdown: textA1,
        },
      },
    );
    expect(nodeA1Res.status).toBe(201);
    const nodeA1Id = nodeA1Res.body.node.id;

    const nodeBRes = await apiJson<{ node: OutlineNodeDto }>(
      request,
      "POST",
      "/api/v1/outline-nodes",
      {
        data: {
          documentId: docId,
          parentNodeId: null,
          contentMarkdown: textB,
        },
      },
    );
    expect(nodeBRes.status).toBe(201);
    const nodeBId = nodeBRes.body.node.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docId}`);

    const outliner = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(outliner).toBeVisible();

    const itemA = outliner.locator(`[data-outline-item][data-node-id="${nodeAId}"]`);
    const itemB = outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`);
    await expect(itemA).toBeVisible();
    await expect(itemB).toBeVisible();

    // 1a. Zoom into A via bullet dot -> edit A-1 -> immediately click root breadcrumb (Zoom+Flush)
    await itemA.locator("button.inkade-bullet-halo").first().click();
    const breadcrumbNav = page.locator('nav[aria-label="大纲面包屑导航"]');
    await expect(breadcrumbNav).toContainText(textA);
    await expect(outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`)).toHaveCount(0);

    const zoomedA1Para = outliner.locator(
      `[data-outline-item][data-node-id="${nodeA1Id}"] [data-outline-paragraph]`,
    );
    await zoomedA1Para.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await page.keyboard.insertText("-已修订");

    // Immediately click root breadcrumb before 350ms debounce completes
    const batchFlushPromise = page.waitForResponse(
      (res) =>
        ((res.url().includes("/api/v1/outline-nodes/batch") && res.request().method() === "POST") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.status() === 200,
    );
    await breadcrumbNav.getByRole("button").first().click();
    const batchFlushRes = await batchFlushPromise;
    expect(batchFlushRes.status()).toBe(200);

    await expect(outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`)).toHaveCount(1);
    await page.reload();
    await expect(
      outliner.locator(`[data-outline-item][data-node-id="${nodeA1Id}"]`),
    ).toContainText(`${textA1}-已修订`);
    await expect(outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`)).toHaveCount(1);
    await expect(outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`)).toContainText(
      textB,
    );

    // 1b. SSE concurrent update to B must NOT steal caret/focus from A-1
    const rootA1Para = outliner.locator(
      `[data-outline-item][data-node-id="${nodeA1Id}"] [data-outline-paragraph]`,
    );
    await rootA1Para.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await page.keyboard.insertText("-光标前");

    const patchBRes = await apiJson<{ node: OutlineNodeDto }>(
      request,
      "PATCH",
      `/api/v1/outline-nodes/${nodeBId}`,
      { data: { contentMarkdown: textBUpdated } },
    );
    expect(patchBRes.status).toBe(200);
    await expect(outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`)).toContainText(
      textBUpdated,
    );

    // Continue typing without re-clicking: text must stay in A-1
    await page.keyboard.insertText("-续写");
    await expect(
      outliner.locator(`[data-outline-item][data-node-id="${nodeA1Id}"]`),
    ).toContainText("-光标前-续写");

    // Wait for A-1 edit flush to settle on server before menu test
    await expect
      .poll(
        async () => {
          const nodesRes = await apiJson<{ nodes: OutlineNodeDto[] }>(
            request,
            "GET",
            `/api/v1/documents/${docId}/nodes`,
          );
          return (
            nodesRes.body.nodes.find((n) => n.id === nodeA1Id)?.contentMarkdown ?? ""
          );
        },
        { timeout: 10_000 },
      )
      .toContain("-光标前-续写");

    // 1c. Node menu nodeId pinning: open menu on B, externally insert node before B, then toggle todo
    const liveItemB = outliner.locator(`[data-outline-item][data-node-id="${nodeBId}"]`);
    await liveItemB.hover();
    await liveItemB.locator('[data-outline-handle="true"]').click();
    const nodeMenu = page.locator('[data-inkade-node-menu="true"]');
    await expect(nodeMenu).toBeVisible();

    const extInsertRes = await apiJson<{ node: OutlineNodeDto }>(
      request,
      "POST",
      "/api/v1/outline-nodes",
      {
        data: {
          documentId: docId,
          parentNodeId: null,
          beforeNodeId: nodeBId,
          contentMarkdown: textExtAboveB,
        },
      },
    );
    expect(extInsertRes.status).toBe(201);
    const extNodeId = extInsertRes.body.node.id;
    await expect(outliner).toContainText(textExtAboveB);

    const menuBatchPromise = page.waitForResponse(
      (res) =>
        ((res.url().includes("/api/v1/outline-nodes/batch") && res.request().method() === "POST") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.status() === 200,
    );
    await nodeMenu.getByRole("menuitem", { name: /切换待办/ }).click();
    expect((await menuBatchPromise).status()).toBe(200);

    await expect(liveItemB).toHaveAttribute("data-checked", "false");
    const extItem = outliner.locator(`[data-outline-item][data-node-id="${extNodeId}"]`);
    await expect(extItem).not.toHaveAttribute("data-checked", "false");

    const nodesAfterMenu = await apiJson<{ nodes: OutlineNodeDto[] }>(
      request,
      "GET",
      `/api/v1/documents/${docId}/nodes`,
    );
    expect(nodesAfterMenu.status).toBe(200);
    const serverB = nodesAfterMenu.body.nodes.find((n) => n.id === nodeBId);
    const serverExt = nodesAfterMenu.body.nodes.find((n) => n.id === extNodeId);
    expect(serverB?.checked).toBe(false);
    expect(serverExt?.checked).toBeNull();

    // 1d. Multi-line nested outline paste persists hierarchy across reload
    const pasteParent = `粘贴父-${suffix}`;
    const pasteChild1 = `粘贴子1-${suffix}`;
    const pasteGrandChild = `粘贴孙1-${suffix}`;
    const pasteChild2 = `粘贴子2-${suffix}`;
    const nestedMarkdown = [
      `- ${pasteParent}`,
      `  - ${pasteChild1}`,
      `    - ${pasteGrandChild}`,
      `  - ${pasteChild2}`,
    ].join("\n");

    await page.getByRole("button", { name: "新建节点" }).click();
    await expect(outliner).toBeFocused();

    const pasteBatchPromise = page.waitForResponse(
      (res) =>
        ((res.url().includes("/api/v1/outline-nodes/batch") && res.request().method() === "POST") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.status() === 200,
    );
    await outliner.evaluate((el, md) => {
      const dt = new DataTransfer();
      dt.setData("text/plain", md);
      const evt = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(evt);
    }, nestedMarkdown);
    expect((await pasteBatchPromise).status()).toBe(200);

    const pastedParentDom = outliner.locator("[data-outline-item]", { hasText: pasteParent }).first();
    await expect(pastedParentDom).toHaveAttribute("data-node-id", /^nod_/);

    await page.reload();
    const reloadedOutliner = page.locator(".inkade-pm-outliner .ProseMirror");
    const reloadedPasteParent = reloadedOutliner
      .locator("[data-outline-item]", { hasText: pasteParent })
      .first();
    await expect(reloadedPasteParent).toBeVisible();
    const reloadedChild1 = reloadedPasteParent
      .locator(".inkade-pm-content > [data-outline-item]", { hasText: pasteChild1 })
      .first();
    await expect(reloadedChild1).toBeVisible();
    await expect(
      reloadedChild1.locator(".inkade-pm-content > [data-outline-item]", {
        hasText: pasteGrandChild,
      }),
    ).toBeVisible();
    await expect(
      reloadedPasteParent.locator(".inkade-pm-content > [data-outline-item]", {
        hasText: pasteChild2,
      }),
    ).toBeVisible();

    const nodesAfterPaste = await apiJson<{ nodes: OutlineNodeDto[] }>(
      request,
      "GET",
      `/api/v1/documents/${docId}/nodes`,
    );
    const pNode = nodesAfterPaste.body.nodes.find((n) => n.contentText.includes(pasteParent));
    const c1Node = nodesAfterPaste.body.nodes.find((n) => n.contentText.includes(pasteChild1));
    const gcNode = nodesAfterPaste.body.nodes.find((n) => n.contentText.includes(pasteGrandChild));
    const c2Node = nodesAfterPaste.body.nodes.find((n) => n.contentText.includes(pasteChild2));
    expect(pNode).toBeDefined();
    expect(c1Node?.parentNodeId).toBe(pNode?.id);
    expect(c2Node?.parentNodeId).toBe(pNode?.id);
    expect(gcNode?.parentNodeId).toBe(c1Node?.id);
  });

  test("2. Article dirty-draft 409 conflict guard, upload failure toast, toggle </details> code mask, columns & leading --- export", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p15-article");
    const docTitle = `文章回归-${suffix}`;
    const toggleTail = `折叠尾部段落-${suffix}`;
    const leftColText = `左栏内容-${suffix}`;
    const rightColText = `右栏内容-${suffix}`;
    const trailingSentinel = `正文结尾段落-${suffix}`;

    const initialMarkdown = [
      "---",
      "",
      "<details open>",
      "<summary>折叠标题</summary>",
      "",
      "折叠内部说明。",
      "",
      "```html",
      "</details>",
      "```",
      "",
      toggleTail,
      "",
      "</details>",
      "",
      ":::columns",
      ":::col",
      leftColText,
      ":::",
      ":::col",
      rightColText,
      ":::",
      ":::",
      "",
      trailingSentinel,
      "",
    ].join("\n");

    const createdDoc = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: initialMarkdown,
    });
    const docId = createdDoc.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docId}`);

    // Starts in Edit mode: verify editor parsed columns & toggle properly, then save canonical markdown
    const pm = page.locator(".ProseMirror");
    await expect(pm).toBeVisible();
    await expect(pm.locator('[data-type="inkade-columns"]')).toHaveCount(1);
    await expect(pm.locator('[data-type="inkade-column"]')).toHaveCount(2);
    await expect(pm.locator('[data-type="inkade-toggle"]')).toHaveCount(1);

    // Trigger a small dirty edit on trailing paragraph and save so :::columns persists as <!-- inkade:columns -->
    const initialSavePromise = page.waitForResponse(
      (res) => res.url().includes(`/api/v1/documents/${docId}`) && res.request().method() === "PATCH",
    );
    const tailPara = pm.locator("p", { hasText: trailingSentinel });
    await tailPara.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await page.keyboard.type(" 已校验");
    const saveBtn = page.getByRole("button", { name: "保存" });
    if (await saveBtn.isVisible()) {
      await saveBtn.click();
    }
    expect((await initialSavePromise).status()).toBe(200);
    await expect(page.getByTestId("document-autosave-status")).toContainText(/已保存|已自动保存/);

    // 2a. Switch to Reader mode via Cmd+K -> verify .inkade-prose renders interactive <details>, code mask, columns & hr
    await page.keyboard.press(`${MOD_KEY}+k`);
    const cmdInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await cmdInput.fill("阅读批注");
    await page.getByRole("option", { name: /阅读批注/ }).first().click();
    const prose = page.locator(".inkade-prose");
    await expect(prose).toBeVisible();
    await expect(prose.locator("hr").first()).toBeVisible();

    const detailsEl = prose.locator('details[data-type="inkade-toggle"]');
    await expect(detailsEl).toHaveCount(1);
    await expect(detailsEl.locator("summary")).toContainText("折叠标题");
    await expect(detailsEl.locator("pre code")).toContainText("</details>");
    // Trailing paragraph inside Toggle must remain inside <details> (not prematurely closed!)
    await expect(detailsEl).toContainText(toggleTail);
    await expect(prose).not.toContainText("<!-- inkade:columns -->");
    await expect(prose).not.toContainText("<details open>");

    // Interactive toggle collapse/expand
    const initiallyOpen = (await detailsEl.getAttribute("open")) !== null;
    await detailsEl.locator("summary").click();
    if (initiallyOpen) {
      await expect(detailsEl).not.toHaveAttribute("open", "");
      await detailsEl.locator("summary").click();
      await expect(detailsEl).toHaveAttribute("open", "");
    } else {
      await expect(detailsEl).toHaveAttribute("open", "");
      await detailsEl.locator("summary").click();
      await expect(detailsEl).not.toHaveAttribute("open", "");
    }

    // Columns DOM inside Reader
    const readerColumns = prose.locator('[data-type="inkade-columns"]');
    await expect(readerColumns).toHaveCount(1);
    await expect(readerColumns.locator('[data-type="inkade-column"]')).toHaveCount(2);
    await expect(readerColumns).toContainText(leftColText);
    await expect(readerColumns).toContainText(rightColText);

    // 2b. Export Markdown preserves leading `---` thematic break in body
    const exportRes = await request.get(`/api/v1/documents/${docId}/export?format=markdown`);
    expect(exportRes.status()).toBe(200);
    const exportedMd = await exportRes.text();
    const bodyAfterFrontmatter = exportedMd.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, "");
    expect(bodyAfterFrontmatter.trimStart().startsWith("---")).toBe(true);

    // 2c. Return to Edit mode -> make dirty draft -> simulate external Agent update -> assert 409 conflict banner & no overwrite
    await page.getByRole("button", { name: "返回编辑" }).click();
    await expect(pm).toBeVisible();

    // Delay the next PATCH from the browser slightly so the external Agent writes first, forcing a 409 conflict
    let agentUpdated = false;
    const agentContent = `# ${docTitle}\n\nAgent 外部权威修订-${suffix}\n`;
    await page.route(`**/api/v1/documents/${docId}`, async (route) => {
      if (route.request().method() === "PATCH" && !agentUpdated) {
        agentUpdated = true;
        await apiJson(request, "PATCH", `/api/v1/documents/${docId}`, {
          data: {
            contentMarkdown: agentContent,
            authorType: "agent",
          },
        });
      }
      await route.continue();
    });

    await pm.locator("p", { hasText: trailingSentinel }).click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await page.keyboard.type(` 本地未落盘草稿-${suffix}`);

    const conflictAlert = page.getByTestId("document-conflict-banner").locator('[role="alert"]');
    await expect(conflictAlert).toBeVisible({ timeout: 10_000 });

    const serverDocRes = await apiJson<{ document: { contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${docId}`,
    );
    expect(serverDocRes.status).toBe(200);
    expect(serverDocRes.body.document.contentMarkdown).toContain(`Agent 外部权威修订-${suffix}`);
    expect(serverDocRes.body.document.contentMarkdown).not.toContain(`本地未落盘草稿-${suffix}`);

    await page.unroute(`**/api/v1/documents/${docId}`);

    // 2d. Attachment upload failure (HTTP 500) displays honest error Toast
    await page.route("**/api/v1/attachments*", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Simulated attachment server failure" }),
      }),
    );

    await page.getByRole("button", { name: "更多文档操作" }).click();
    await page.getByRole("menuitemcheckbox", { name: "切换格式工具栏" }).click();
    await page.getByRole("button", { name: "图片", exact: true }).click();
    const fileInput = page.locator('input[type="file"][accept="image/*"]');
    await fileInput.setInputFiles({
      name: "broken-diagram.png",
      mimeType: "image/png",
      buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });

    await expect(page.getByText("上传附件「broken-diagram.png」失败")).toBeVisible();
  });

  test("3. Tasks Daily->Anytime badge, Board overdue dueDate column & recurring toggle idempotency", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p15-tasks");
    const today = getTodayLocalDate();
    const tomorrow = shiftDateString(today, 1);
    const overdueDate = shiftDateString(today, -2);

    const movedAnytimeTitle = `移入随时任务-${suffix}`;
    const overdueAnytimeTitle = `逾期随时任务-${suffix}`;
    const recurringTitle = `每日周期任务-${suffix}`;

    // 3a. Create Task scheduled today, then patch scheduledDate: null -> Anytime
    const dailyTaskRes = await apiJson<{ task: TaskRecordDto }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: movedAnytimeTitle,
          scheduledDate: today,
          parseQuickSyntax: false,
        },
      },
    );
    expect(dailyTaskRes.status).toBe(201);
    const movedTaskId = dailyTaskRes.body.task.id;
    seeder.trackTask(movedTaskId);

    const patchAnytimeRes = await apiJson<{ task: TaskRecordDto }>(
      request,
      "PATCH",
      `/api/v1/tasks/${movedTaskId}`,
      { data: { scheduledDate: null } },
    );
    expect(patchAnytimeRes.status).toBe(200);
    expect(patchAnytimeRes.body.task.scheduledDate ?? null).toBeNull();

    // 3b. Seed an Anytime task with an overdue dueDate
    const overdueRes = await apiJson<{ task: TaskRecordDto }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: overdueAnytimeTitle,
          scheduledDate: null,
          dueDate: overdueDate,
          parseQuickSyntax: false,
        },
      },
    );
    expect(overdueRes.status).toBe(201);
    seeder.trackTask(overdueRes.body.task.id);

    // 3c. Seed a daily recurring task scheduled for today
    const recurRes = await apiJson<{ task: TaskRecordDto }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: recurringTitle,
          scheduledDate: today,
          recurrenceRule: "daily",
          parseQuickSyntax: false,
        },
      },
    );
    expect(recurRes.status).toBe(201);
    const recurTaskId = recurRes.body.task.id;
    const recurTaskKey = recurRes.body.task.taskKey ?? null;
    seeder.trackTask(recurTaskId);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();

    // Assert Daily->Anytime task displays `随时` badge and does NOT display today's date
    const movedCard = page.locator('[data-slot="task-item-card"]', { hasText: movedAnytimeTitle }).first();
    await expect(movedCard).toBeVisible();
    await expect(movedCard).toContainText("随时");
    await expect(movedCard).not.toContainText("今日");
    await expect(movedCard).not.toContainText(`${today} ·`);

    // Switch to Board mode and check the schedule:overdue column for the Anytime overdue dueDate task
    await page.getByRole("button", { name: "看板", exact: true }).click();
    const overdueColumn = page.locator('[data-board-column="schedule:overdue"]');
    await expect(overdueColumn).toBeVisible();
    await expect(overdueColumn).toContainText(overdueAnytimeTitle);

    // Return to List mode and verify recurring task complete -> uncheck -> re-check spawns strictly 1 open successor
    await page.getByRole("button", { name: "清单", exact: true }).click();
    const recurCard = page.locator('[data-slot="task-item-card"]', { hasText: recurringTitle }).first();
    await expect(recurCard).toBeVisible();

    const waitTaskSyncOrComplete = () =>
      page.waitForResponse(
        (res) =>
          ((res.url().includes(`/api/v1/tasks/${recurTaskId}`) &&
            (res.request().method() === "POST" || res.request().method() === "PATCH")) ||
            (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST")) &&
          res.status() === 200,
      );

    const firstCompletePromise = waitTaskSyncOrComplete();
    await recurCard.getByRole("checkbox").click();
    expect((await firstCompletePromise).status()).toBe(200);

    let firstSuccessorId: string | undefined;
    await expect
      .poll(async () => {
        const openAfterFirst = await apiJson<TaskListDto>(
          request,
          "GET",
          "/api/v1/tasks?includeCompleted=false",
        );
        if (openAfterFirst.status !== 200) return [];
        const matches = openAfterFirst.body.tasks.filter(
          (item) =>
            item.title.includes(recurringTitle) &&
            item.id !== recurTaskId &&
            (item.completedAt ?? null) === null,
        );
        firstSuccessorId = matches[0]?.id;
        return matches.map((m) => m.scheduledDate ?? null);
      })
      .toEqual([tomorrow]);
    if (firstSuccessorId) {
      seeder.trackTask(firstSuccessorId);
    }

    // Switch to 已完成 to uncheck original task, then switch back to 未完成 / 全部 and re-check
    await setTaskStatusFilter(page, "completed");
    const completedCard = page
      .locator('[data-slot="task-item-card"]', { hasText: recurringTitle })
      .first();
    await expect(completedCard).toBeVisible();

    const uncheckPromise = waitTaskSyncOrComplete();
    await completedCard.getByRole("checkbox").click();
    expect((await uncheckPromise).status()).toBe(200);

    await setTaskStatusFilter(page, "open");
    const origCardFilter = recurTaskKey ?? recurringTitle;
    const reopenedOrigCard = page
      .locator('[data-slot="task-item-card"]', { hasText: recurringTitle })
      .filter({ hasText: origCardFilter })
      .first();
    await expect(reopenedOrigCard).toBeVisible();

    const recheckPromise = waitTaskSyncOrComplete();
    await reopenedOrigCard.getByRole("checkbox").click();
    expect((await recheckPromise).status()).toBe(200);

    await expect
      .poll(async () => {
        const openAfterRecheck = await apiJson<TaskListDto>(
          request,
          "GET",
          "/api/v1/tasks?includeCompleted=false",
        );
        if (openAfterRecheck.status !== 200) return [];
        return openAfterRecheck.body.tasks
          .filter((item) => item.title.includes(recurringTitle) && (item.completedAt ?? null) === null)
          .map((item) => item.scheduledDate ?? null);
      })
      .toEqual([tomorrow]);
  });

  test("4. Inbox approval 500 rollback, Inbox error vs Inbox Zero, deepLink sanitization & Trash lossless pagination", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p15-ctrl");
    const today = getTodayLocalDate();

    // 4a. Unified Inbox approval 500 error unlocks card instead of locking as approved
    const dailyRes = await apiJson<{ document: { id: string } }>(
      request,
      "GET",
      `/api/v1/documents/daily/${today}`,
    );
    expect(dailyRes.status).toBe(200);
    const dailyDocId = dailyRes.body.document.id;

    const approvalBinding = await seeder.createBinding({
      target: { entityType: "document", entityId: dailyDocId },
      adeKind: "bb",
      externalThreadId: `ext-apr500-${suffix}`,
      title: `审批回滚验证-${suffix}`,
      status: "waiting_input",
      pendingApproval: {
        id: `apr500-${suffix}`,
        action: `执行高风险变更-${suffix}`,
        risk: "medium",
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      },
    });
    const approvalBindingId = approvalBinding.id;

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/inbox");
      const approvalRow = page
        .locator('button[data-inbox-kind="blocking_question"]', {
          hasText: `执行高风险变更-${suffix}`,
        })
        .first();
      await expect(approvalRow).toBeVisible();
      await approvalRow.click();

      const approvalCard = page
        .locator('[data-slot="approval-card"]', { hasText: `审批回滚验证-${suffix}` })
        .first();
      await expect(approvalCard).toBeVisible();

      await page.route(`**/api/v1/thread-bindings/*/approve`, (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Approval endpoint unavailable" }),
        }),
      );

      await approvalCard.getByRole("button", { name: /批准/ }).click();

      // Must roll back to pending state (both Approve and Deny buttons remain visible, not locked in "已批准")
      await expect(approvalCard.getByRole("button", { name: /批准/ })).toBeVisible();
      await expect(approvalCard.getByRole("button", { name: /拒绝/ })).toBeVisible();
      await expect(approvalCard).not.toContainText("已批准并继续执行");

      await page.unroute(`**/api/v1/thread-bindings/*/approve`);
    } finally {
      await apiJson(request, "PATCH", `/api/v1/thread-bindings/${approvalBindingId}`, {
        data: { status: "archived" },
      });
    }

    // 4b. Inbox API 500 must render error + Retry and NEVER show Inbox Zero
    let failInboxRequests = true;
    await page.route("**/api/v1/inbox/feed*", (route) => {
      if (failInboxRequests) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated inbox feed failure" }),
        });
      }
      return route.continue();
    });
    await page.route("**/api/v1/documents*", (route) => {
      if (failInboxRequests) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated docs failure" }),
        });
      }
      return route.continue();
    });
    await page.route("**/api/v1/thread-bindings*", (route) => {
      if (failInboxRequests) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated bindings failure" }),
        });
      }
      return route.continue();
    });
    await page.route("**/api/v1/briefings/runs*", (route) => {
      if (failInboxRequests) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated briefings failure" }),
        });
      }
      return route.continue();
    });

    await page.goto("/inbox");
    await expect(page.locator('[role="alert"]', { hasText: "加载收件箱失败" })).toBeVisible();
    await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
    await expect(page.getByText(/收件箱已清空|Inbox Zero/)).toHaveCount(0);

    failInboxRequests = false;
    await page.unroute("**/api/v1/inbox/feed*");
    await page.unroute("**/api/v1/documents*");
    await page.unroute("**/api/v1/thread-bindings*");
    await page.unroute("**/api/v1/briefings/runs*");

    // 4c. Threads deepLink protocol sanitization: block javascript: while allowing https:
    const nowIso = new Date().toISOString();
    await page.route("**/api/v1/thread-bindings*", (route) => {
      if (route.request().method() !== "GET") return route.continue();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          bindings: [
            {
              id: `bnd_xss_${suffix}`,
              workspaceId: "ws_default",
              spaceId: "spc_daily",
              target: { entityType: "document", entityId: dailyDocId },
              targetTitle: null,
              anchor: null,
              adeKind: "bb",
              externalWorkspaceId: null,
              externalThreadId: `thr_xss_${suffix}`,
              deepLink: "javascript:alert(1)",
              title: `恶意链接线程-${suffix}`,
              status: "completed",
              lastSummary: "已拦截危险协议",
              unreadResult: false,
              parentBindingId: null,
              progressSteps: [],
              activities: [],
              pendingApproval: null,
              steeringQueue: [],
              runningSince: null,
              lastAckAt: null,
              cancelRequestedAt: null,
              leaseExpiresAt: null,
              releasedAt: null,
              lastSyncedAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            {
              id: `bnd_safe_${suffix}`,
              workspaceId: "ws_default",
              spaceId: "spc_daily",
              target: { entityType: "document", entityId: dailyDocId },
              targetTitle: null,
              anchor: null,
              adeKind: "bb",
              externalWorkspaceId: null,
              externalThreadId: `thr_safe_${suffix}`,
              deepLink: "https://example.com/t/1",
              title: `安全链接线程-${suffix}`,
              status: "completed",
              lastSummary: "安全外部链接",
              unreadResult: false,
              parentBindingId: null,
              progressSteps: [],
              activities: [],
              pendingApproval: null,
              steeringQueue: [],
              runningSince: null,
              lastAckAt: null,
              cancelRequestedAt: null,
              leaseExpiresAt: null,
              releasedAt: null,
              lastSyncedAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ],
        }),
      });
    });

    await page.goto("/daily");
    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    await page.locator('[data-inspector-tab="activity"]').click();
    await expect(page.getByText(`恶意链接线程-${suffix}`).first()).toBeVisible();
    await expect(page.getByText(`安全链接线程-${suffix}`).first()).toBeVisible();
    await expect(page.locator('a[href="https://example.com/t/1"]')).toHaveCount(1);
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);

    await page.unroute("**/api/v1/thread-bindings*");

    // 4d. Trash lossless pagination across restore using real seeded SQLite documents and real backend pagination
    const seededTrashIds = new Set<string>();
    for (let idx = 1; idx <= 4; idx += 1) {
      const created = await seeder.createDocument({
        spaceId: "spc_research",
        kind: "article",
        title: `废纸篓文档-${idx}-${suffix}`,
        contentMarkdown: `# 废纸篓文档-${idx}-${suffix}\n\n验证真实后端分页与无损恢复。`,
      });
      const trashRes = await apiJson(request, "POST", `/api/v1/documents/${created.id}/trash`);
      expect(trashRes.status).toBe(200);
      seededTrashIds.add(created.id);
    }

    // Read real backend ordering (trashedAt DESC, id ASC) so assertions match SQLite's exact pages
    const orderedTrashRes = await apiJson<{
      documents: ReadonlyArray<{ readonly id: string; readonly title: string }>;
    }>(request, "GET", "/api/v1/documents?trashedOnly=true&limit=20");
    expect(orderedTrashRes.status).toBe(200);
    const orderedSeeded = orderedTrashRes.body.documents.filter((d) => seededTrashIds.has(d.id));
    expect(orderedSeeded).toHaveLength(4);
    const [firstTrash, secondTrash, thirdTrash, fourthTrash] = orderedSeeded as [
      { readonly id: string; readonly title: string },
      { readonly id: string; readonly title: string },
      { readonly id: string; readonly title: string },
      { readonly id: string; readonly title: string },
    ];

    // Clamp only `limit=2` on the live backend query so real SQLite pagination + overlap rewind execute end-to-end
    await page.route(/\/api\/v1\/documents(?:\?|$)/, async (route) => {
      const reqUrl = new URL(route.request().url());
      if (route.request().method() === "GET" && reqUrl.searchParams.get("trashedOnly") === "true") {
        reqUrl.searchParams.set("limit", "2");
        return route.continue({ url: reqUrl.toString() });
      }
      return route.continue();
    });

    try {
      await page.goto("/trash");
      const trashContainer = page.getByTestId("trash-body-container");
      await expect(trashContainer.getByText(firstTrash.title)).toBeVisible();
      await expect(trashContainer.getByText(secondTrash.title)).toBeVisible();
      await expect(trashContainer.getByText(thirdTrash.title)).toHaveCount(0);

      // Restore firstTrash against the real backend
      const t1Row = trashContainer
        .locator("div")
        .filter({ hasText: firstTrash.title })
        .filter({ has: page.getByRole("button", { name: "恢复" }) })
        .last();
      const [restoreRes] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            (r.url().includes(`/api/v1/documents/${firstTrash.id}/restore`) ||
              r.url().includes("/api/v1/sync/push")),
        ),
        t1Row.getByRole("button", { name: "恢复" }).click(),
      ]);
      expect(restoreRes.status()).toBe(200);
      await expect(trashContainer.getByText(firstTrash.title)).toHaveCount(0);

      await expect
        .poll(async () => {
          const restoredCheck = await apiJson<{ document: { trashedAt: string | null } }>(
            request,
            "GET",
            `/api/v1/documents/${firstTrash.id}`,
          );
          return restoredCheck.status === 200 ? restoredCheck.body.document.trashedAt : "pending";
        })
        .toBeNull();

      // Load more -> real backend pagination returns remaining rows without skipping boundary row (thirdTrash)
      await page.getByRole("button", { name: "加载更多" }).click();
      await expect(trashContainer.getByText(secondTrash.title)).toBeVisible();
      await expect(trashContainer.getByText(thirdTrash.title)).toBeVisible();
      await expect(trashContainer.getByText(fourthTrash.title)).toBeVisible();
    } finally {
      await page.unroute(/\/api\/v1\/documents(?:\?|$)/);
    }
  });

  test("5. ViewErrorBoundary resets when URL query parameters change on the same pathname", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p15-eb");
    const okTag = `oktag-${suffix}`;
    const crashTag = `crashtag-${suffix}`;
    const okDocTitle = `正常文档-${suffix}`;

    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: okDocTitle,
      tags: [okTag],
      contentMarkdown: `# ${okDocTitle}\n\n恢复后正常渲染内容。`,
    });

    // Trigger a genuine render error inside LibraryView only when querying crashTag
    await page.route(/\/api\/v1\/documents(?:\?|$)/, (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const reqUrl = new URL(route.request().url());
      if (reqUrl.searchParams.get("tag") === crashTag) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            documents: [
              {
                id: `doc_crash_${suffix}`,
                spaceId: "spc_research",
                kind: "article",
                title: "MalformedDoc",
                slug: "malformed",
                excerpt: "",
                tags: null,
                properties: {},
                pinned: false,
                unreadAgentUpdate: false,
                dailyDate: null,
                version: 1,
                trashedAt: null,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
            total: 1,
            hasMore: false,
          }),
        });
      }
      return route.continue();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/library?tag=${crashTag}`);

    // ErrorBoundary catches the render error while keeping the outer sidebar mounted
    const errorHeading = page.getByRole("heading", { name: "页面渲染出现异常" });
    await expect(errorHeading).toBeVisible();

    // Expand tags in the mounted sidebar if collapsed, then click okTag (client-side query change on /library)
    const toggleTagsBtn = page.getByRole("button", { name: "展开或折叠标签列表" });
    await expect(toggleTagsBtn).toBeVisible();
    if ((await toggleTagsBtn.getAttribute("aria-expanded")) === "false") {
      await toggleTagsBtn.click();
    }
    const okTagBtn = page.locator("aside").getByRole("button", { name: new RegExp(okTag) }).first();
    await expect(okTagBtn).toBeVisible();
    await okTagBtn.click();

    await expect(page).toHaveURL(new RegExp(`/library\\?tag=${okTag}`));
    await expect(errorHeading).toHaveCount(0);
    await expect(page.getByText(okDocTitle).first()).toBeVisible();
  });
});
