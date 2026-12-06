import {
  apiJson,
  expect,
  getTodayLocalDate,
  MOD_KEY,
  shiftDateString,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

test.describe("Unified Creation, Composer, Rendering Parity & Overhaul Flows", () => {
  test("1. Zero-modal /docs/new lazy creation (article + outline) & untouched navigation creates zero empty docs", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("newdoc");
    const articleTitle = `惰性落库文章-${suffix}`;
    const articleBody = `首行输入自动建档正文-${suffix}`;
    const outlineLine = `大纲首节点惰性落库-${suffix}`;
    const createdDocIds: string[] = [];

    try {
      const beforeRes = await apiJson<{
        documents: ReadonlyArray<{ readonly id: string; readonly dailyDate?: string | null }>;
      }>(request, "GET", "/api/v1/documents?limit=200");
      expect(beforeRes.status).toBe(200);
      const beforeIds = new Set(beforeRes.body.documents.map((doc) => doc.id));

      // Visiting /docs/new and leaving untouched must create zero empty documents
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/docs/new");
      await expect(page.getByTestId("new-doc-starter-strip")).toBeVisible();
      await page.goto("/daily");
      await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();

      const afterUntouchedRes = await apiJson<{
        documents: ReadonlyArray<{ readonly id: string; readonly dailyDate?: string | null }>;
      }>(request, "GET", "/api/v1/documents?limit=200");
      expect(afterUntouchedRes.status).toBe(200);
      const leakedUntouchedDocs = afterUntouchedRes.body.documents.filter(
        (doc) => !beforeIds.has(doc.id) && !doc.dailyDate,
      );
      expect(leakedUntouchedDocs).toHaveLength(0);

      // Materialize blank article draft on first title + body edit
      await page.goto("/docs/new");
      await expect(page.getByTestId("new-doc-starter-strip")).toBeVisible();
      const titleHeading = page.getByTestId("document-inline-title");
      await titleHeading.click();
      await page.keyboard.insertText(articleTitle);
      await page.keyboard.press("Enter");
      const articlePm = page.locator(".ProseMirror").first();
      await expect(articlePm).toBeFocused();
      await page.keyboard.insertText(articleBody);

      await expect(page).toHaveURL(/\/docs\/doc_/, { timeout: 10_000 });
      const articleId = new URL(page.url()).pathname.replace("/docs/", "").split("?")[0] ?? "";
      expect(articleId).toMatch(/^doc_/);
      createdDocIds.push(articleId);
      await expect(articlePm).toContainText(articleBody);

      // Reload confirms title & body persisted on server
      await expect
        .poll(
          async () => {
            const docRes = await apiJson<{ document?: { contentMarkdown?: string } }>(
              request,
              "GET",
              `/api/v1/documents/${articleId}`,
            );
            return docRes.body.document?.contentMarkdown ?? "";
          },
          { timeout: 6_000 },
        )
        .toContain(articleBody);
      await page.reload();
      await expect(page.getByTestId("document-inline-title")).toContainText(articleTitle);
      await expect(page.locator(".ProseMirror, .inkade-prose").first()).toContainText(articleBody);

      // Switch starter strip to Outline mode on fresh /docs/new -> first node materializes outline doc
      await page.goto(`/docs/new?draftKey=outline-${suffix}`);
      const outlineStarter = page.getByTestId("starter-outline-doc");
      await expect(outlineStarter).toBeVisible();
      await outlineStarter.click();

      const outlinePm = page.locator(".inkade-pm-outliner .ProseMirror");
      await expect(outlinePm).toBeVisible();
      await outlinePm.click();
      await page.keyboard.insertText(outlineLine);

      await expect(page).toHaveURL(/\/docs\/doc_/, { timeout: 10_000 });
      const outlineId = new URL(page.url()).pathname.replace("/docs/", "").split("?")[0] ?? "";
      expect(outlineId).toMatch(/^doc_/);
      expect(outlineId).not.toBe(articleId);
      createdDocIds.push(outlineId);

      await expect(outlinePm.locator('[data-outline-item][data-node-id^="nod_"]').first()).toBeVisible({
        timeout: 10_000,
      });
      await page.waitForTimeout(700);
      await page.reload();
      await expect(page.locator(".inkade-pm-outliner")).toContainText(outlineLine);
    } finally {
      for (const docId of createdDocIds) {
        await apiJson(request, "DELETE", `/api/v1/documents/${docId}?hard=true`).catch(
          () => undefined,
        );
      }
    }
  });

  test("2. Daily inline 7-day strip sits inside paper container and keeps V8 <=48px topbar clean", async ({
    page,
  }) => {
    const today = getTodayLocalDate();
    const yesterday = shiftDateString(today, -1);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");

    const topbar = page
      .locator("header")
      .filter({ has: page.locator('nav[aria-label="当前位置面包屑"]') });
    await expect(topbar).toHaveCount(1);
    const topbarBox = await topbar.boundingBox();
    expect(topbarBox).not.toBeNull();
    expect(topbarBox!.height).toBeLessThanOrEqual(48);
    await expect(topbar.locator('[data-testid="daily-inline-date-strip"]')).toHaveCount(0);

    const inlineStrip = page.locator('main [data-testid="daily-inline-date-strip"]');
    await expect(inlineStrip).toBeVisible();
    await expect(inlineStrip.locator(`[data-date="${today}"]`)).toHaveAttribute(
      "aria-current",
      "date",
    );

    await inlineStrip.locator(`[data-date="${yesterday}"]`).click();
    await expect(inlineStrip.locator(`[data-date="${yesterday}"]`)).toHaveAttribute(
      "aria-current",
      "date",
    );
    const todayJump = page.getByTestId("daily-inline-today-jump");
    await expect(todayJump).toBeVisible();

    await todayJump.click();
    await expect(inlineStrip.locator(`[data-date="${today}"]`)).toHaveAttribute(
      "aria-current",
      "date",
    );
  });

  test("3. Tasks SavedViews persist across reloads, stay isolated from Library SavedViews, and delete cleanly", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("tsv");
    const viewName = `今日高优待办-${suffix}`;
    const createdViewIds: string[] = [];

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/tasks");
      await expect(page.getByRole("heading", { name: "全局待办中心" })).toBeVisible();

      // Switch to Today group filter so saved view captures non-default state
      await page.getByRole("button", { name: "今日", exact: true }).click();
      await expect(page.getByTestId("tasks-active-filter-chips")).toBeVisible();

      // Save as Task SavedView
      await page.getByTestId("tasks-save-view-trigger").click();
      const nameInput = page.getByPlaceholder("为当前 Tasks 视图命名…");
      await expect(nameInput).toBeVisible();
      await nameInput.fill(viewName);

      const createSvPromise = page.waitForResponse(
        (res) => res.url().endsWith("/api/v1/saved-views") && res.request().method() === "POST",
      );
      await nameInput.press("Enter");
      const createSvRes = await createSvPromise;
      expect(createSvRes.status()).toBe(201);
      const createdSvBody = (await createSvRes.json()) as {
        savedView: { readonly id: string; readonly filter: { readonly target?: string } };
      };
      expect(createdSvBody.savedView.filter.target).toBe("tasks");
      createdViewIds.push(createdSvBody.savedView.id);

      const savedViewsBar = page.getByTestId("tasks-saved-views-bar");
      await expect(savedViewsBar).toContainText(viewName);

      // Reset to All Tasks saved view pill, verify group returns to All, then click saved view pill again
      await savedViewsBar.getByRole("button", { name: "默认视图", exact: true }).click();
      await savedViewsBar.getByRole("button", { name: viewName, exact: true }).click();
      await expect(page.getByTestId("tasks-active-filter-chips")).toBeVisible();

      // Reload confirms Task SavedView persists and remains absent from Library sidebar
      await page.reload();
      await expect(page.getByTestId("tasks-saved-views-bar")).toContainText(viewName);

      await page.goto("/library");
      await expect(
        page.locator("aside").getByRole("button", { name: viewName }),
      ).toHaveCount(0);

      // Return to /tasks and delete via UI button
      await page.goto("/tasks");
      const deleteBtn = page.getByRole("button", { name: `删除保存视图 ${viewName}` });
      await expect(deleteBtn).toBeVisible();
      await deleteBtn.click();
      await expect(page.getByTestId("tasks-saved-views-bar").getByText(viewName)).toHaveCount(0);
    } finally {
      for (const svId of createdViewIds) {
        await apiJson(request, "DELETE", `/api/v1/saved-views/${svId}`).catch(() => undefined);
      }
    }
  });

  test("4. Command Palette / slash mode, quick filters, and Settings item search jump & highlight", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");
    await expect(page.locator(".inkade-pm-outliner .ProseMirror")).toBeVisible();

    await page.keyboard.press(`${MOD_KEY}+k`);
    const paletteInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await expect(paletteInput).toBeVisible();
    await expect(page.getByTestId("command-quick-filter-chips")).toBeVisible();

    await paletteInput.fill("/");
    await expect(page.getByTestId("command-slash-mode-badge")).toHaveText("仅命令");
    await page.keyboard.press("Escape");
    await expect(paletteInput).toHaveCount(0);

    await page.goto("/settings/appearance");
    const settingsSearch = page.locator('aside[aria-label="设置导航"]').getByPlaceholder("搜索设置项…");
    await expect(settingsSearch).toBeVisible();
    await settingsSearch.fill("hover");

    const hitList = page.getByTestId("settings-matched-items");
    await expect(hitList).toBeVisible();
    const hitBtn = page.getByTestId("settings-search-hit-hover-peek");
    await expect(hitBtn).toBeVisible();
    await hitBtn.click();

    await expect(page).toHaveURL(/\/settings\/shortcuts/);
    const highlightedRow = page.locator('[data-setting-id="hover-peek"]');
    await expect(highlightedRow).toBeVisible();
    await expect(highlightedRow).toHaveAttribute("data-highlighted", "true");
  });

  test("5. Rendering parity: embedded backlinks, task inline markdown & snake_case, and Inbox triage note + quick move", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("render");
    const targetTitle = `反向引用目标-${suffix}`;
    const sourceTitle = `双链与任务来源-${suffix}`;
    const clipTitle = `Inbox分拣卡片-${suffix}`;
    const snakeIdent = `snake_case_var_${suffix.replace(/-/g, "_")}`;
    const createdDocIds: string[] = [];

    try {
      const targetRes = await apiJson<{ document: { id: string } }>(
        request,
        "POST",
        "/api/v1/documents",
        {
          data: {
            spaceId: "spc_research",
            kind: "article",
            title: targetTitle,
            contentMarkdown: `# ${targetTitle}\n\n验证底部 EmbeddedDocumentBacklinks 的渲染。\n`,
          },
        },
      );
      expect(targetRes.status).toBe(201);
      createdDocIds.push(targetRes.body.document.id);

      const sourceRes = await apiJson<{ document: { id: string } }>(
        request,
        "POST",
        "/api/v1/documents",
        {
          data: {
            spaceId: "spc_research",
            kind: "article",
            title: sourceTitle,
            contentMarkdown: [
              `# ${sourceTitle}`,
              "",
              `引用目标文档 [[${targetTitle}]] 以触发反向链接索引。`,
            ].join("\n"),
          },
        },
      );
      expect(sourceRes.status).toBe(201);
      createdDocIds.push(sourceRes.body.document.id);

      const outlineTaskDocRes = await apiJson<{ document: { id: string } }>(
        request,
        "POST",
        "/api/v1/documents",
        {
          data: {
            spaceId: "spc_research",
            kind: "outline",
            title: `大纲任务来源-${suffix}`,
          },
        },
      );
      expect(outlineTaskDocRes.status).toBe(201);
      createdDocIds.push(outlineTaskDocRes.body.document.id);

      const outlineTaskRes = await apiJson<{ node: { id: string } }>(
        request,
        "POST",
        "/api/v1/tasks",
        {
          data: {
            documentId: outlineTaskDocRes.body.document.id,
            contentMarkdown: `**重点任务** 验证 ${snakeIdent} 原样保留`,
            parseQuickSyntax: false,
          },
        },
      );
      expect(outlineTaskRes.status).toBe(201);

      const clipRes = await apiJson<{ document: { id: string } }>(
        request,
        "POST",
        "/api/v1/documents",
        {
          data: {
            spaceId: "spc_inbox",
            kind: "clip",
            title: clipTitle,
            sourceUrl: `https://example.com/${suffix}`,
            contentMarkdown: `剪藏正文内容用于验证分拣备注与快速编辑-${suffix}`,
          },
        },
      );
      expect(clipRes.status).toBe(201);
      createdDocIds.push(clipRes.body.document.id);

      // 5a. Embedded backlinks appear directly below document content
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/docs/${targetRes.body.document.id}`);
      const backlinks = page.getByTestId("embedded-document-backlinks");
      await expect(backlinks).toBeVisible();
      await expect(backlinks).toContainText(sourceTitle);

      // 5b. Tasks page renders inline **bold** as <strong> without italicizing snake_case underscores
      await page.goto("/tasks");
      const taskSearch = page.getByPlaceholder("搜索待办内容、文档标题或 #标签…");
      await taskSearch.fill(snakeIdent);
      const taskCard = page
        .locator('[data-slot="task-item-card"]', { hasText: snakeIdent })
        .first();
      await expect(taskCard).toBeVisible();
      await expect(taskCard.locator("strong").filter({ hasText: "重点任务" })).toBeVisible();
      await expect(taskCard).toContainText(snakeIdent);

      // 5c. Inbox triage note card, inline quick-edit toggle, and M + 1 quick Space move
      await page.goto("/inbox?tab=clips");
      const clipRow = page.locator("button", { hasText: clipTitle }).first();
      await expect(clipRow).toBeVisible();
      await clipRow.click();

      const triageCard = page.getByTestId("inbox-triage-note-card");
      await expect(triageCard).toBeVisible();
      const triagePatchPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/documents/${clipRes.body.document.id}`) &&
          res.request().method() === "PATCH",
      );
      const triageInput = triageCard.locator(".ProseMirror");
      await triageInput.click();
      await page.keyboard.insertText(`私人审阅备注-${suffix}`);
      await triageInput.blur();
      const triagePatchRes = await triagePatchPromise;
      expect(triagePatchRes.status()).toBe(200);
      await expect(triageCard.getByText("已自动保存")).toBeVisible();

      const quickEditBtn = page.getByRole("button", { name: "快速编辑", exact: true });
      await expect(quickEditBtn).toBeVisible();
      await quickEditBtn.click();
      await expect(page.getByTestId("inbox-inline-quick-edit")).toBeVisible();
      await quickEditBtn.click();
      await expect(page.getByTestId("inbox-inline-quick-edit")).toHaveCount(0);

      // Click queue row to ensure focus leaves composer, then press m followed by 1
      await clipRow.click();
      const movePatchPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/documents/${clipRes.body.document.id}`) &&
          res.request().method() === "PATCH",
      );
      await page.keyboard.press("m");
      await expect(page.locator('[role="menu"]').first()).toBeVisible();
      await page.keyboard.press("1");
      const moveRes = await movePatchPromise;
      expect(moveRes.status()).toBe(200);
      await expect(page.getByText("已移动至目标 Space").first()).toBeVisible();
    } finally {
      for (const docId of createdDocIds) {
        await apiJson(request, "DELETE", `/api/v1/documents/${docId}?hard=true`).catch(
          () => undefined,
        );
      }
    }
  });
});
