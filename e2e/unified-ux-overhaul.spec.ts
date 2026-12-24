import {
  apiJson,
  expect,
  getTodayLocalDate,
  MOD_KEY,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

test.describe("Unified Creation, Composer, Rendering Parity & Overhaul Flows", () => {
  test("1. Zero-modal /docs/new lazy creation (article + outline) & untouched navigation creates zero empty docs", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("newdoc");
    const articleTitle = `惰性落库文章-${suffix}`;
    const articleBody = `首行输入自动建档正文-${suffix}`;
    const outlineLine = `大纲首节点惰性落库-${suffix}`;

    const beforeRes = await apiJson<{
      documents: ReadonlyArray<{ readonly id: string; readonly dailyDate?: string | null }>;
    }>(request, "GET", "/api/v1/documents?limit=200");
    expect(beforeRes.status).toBe(200);
    const beforeIds = new Set(beforeRes.body.documents.map((doc) => doc.id));

    // Visiting /docs/new and leaving untouched must create zero empty documents
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/docs/new");
    const starterStrip = page.getByTestId("new-doc-starter-strip");
    await expect(starterStrip).toBeVisible();
    await expect(page.getByTestId("starter-blank-article")).toHaveCount(0);
    await expect(starterStrip.locator("button[data-testid]")).toHaveCount(4);
    await expect(starterStrip.locator("button[data-testid]").first()).toHaveAttribute(
      "data-testid",
      "starter-outline-doc",
    );
    await expect(page.getByTestId("starter-import-clip")).toBeVisible();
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
    await articlePm.evaluate((el) => {
      (el as HTMLElement & { __inkadeDraftPmToken?: string }).__inkadeDraftPmToken = "stable-pm-node";
    });
    await page.keyboard.insertText(articleBody);
    await expect(page.getByTestId("new-doc-starter-strip")).toHaveCount(0);

    await expect(page).toHaveURL(/\/docs\/doc_/, { timeout: 10_000 });
    const articleId = new URL(page.url()).pathname.replace("/docs/", "").split("?")[0] ?? "";
    expect(articleId).toMatch(/^doc_/);
    seeder.trackDocument(articleId);
    await expect(articlePm).toContainText(articleBody);
    const samePmNode = await page
      .locator(".ProseMirror")
      .first()
      .evaluate((el) => (el as HTMLElement & { __inkadeDraftPmToken?: string }).__inkadeDraftPmToken === "stable-pm-node");
    expect(samePmNode).toBe(true);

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
    seeder.trackDocument(outlineId);

    await expect(outlinePm.locator('[data-outline-item][data-node-id^="nod_"]').first()).toBeVisible({
      timeout: 10_000,
    });
    await expect
      .poll(
        async () => {
          const nodesRes = await apiJson<{
            nodes?: ReadonlyArray<{ readonly contentMarkdown?: string }>;
          }>(request, "GET", `/api/v1/documents/${outlineId}/nodes`);
          return (nodesRes.body.nodes ?? []).map((n) => n.contentMarkdown ?? "").join("\n");
        },
        { timeout: 10_000 },
      )
      .toContain(outlineLine);
    await page.reload();
    await expect(page.locator(".inkade-pm-outliner")).toContainText(outlineLine);
  });

  test("2. Daily 7-day date strip folds into the header date popover and keeps V8 <=48px topbar clean", async ({
    page,
  }) => {
    const today = getTodayLocalDate();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/daily");

    const topbar = page
      .locator("header")
      .filter({ has: page.locator('nav[aria-label="当前位置面包屑"]') });
    await expect(topbar).toHaveCount(1);
    const topbarBox = await topbar.boundingBox();
    expect(topbarBox).not.toBeNull();
    expect(topbarBox!.height).toBeLessThanOrEqual(48);

    // Zero permanent strip noise: the 7-day strip is no longer mounted in header or paper body
    await expect(topbar.locator('[data-testid="daily-inline-date-strip"]')).toHaveCount(0);
    await expect(page.locator('main [data-testid="daily-inline-date-strip"]')).toHaveCount(0);

    // The header date trigger opens the compact popover that now hosts the strip + reviewed toggle
    const dateNavTrigger = topbar.getByRole("button", { name: "切换日期与热力图" });
    await dateNavTrigger.click();
    const inlineStrip = page.getByTestId("daily-inline-date-strip");
    await expect(inlineStrip).toBeVisible();
    await expect(inlineStrip.locator(`[data-date="${today}"]`)).toHaveAttribute(
      "aria-current",
      "date",
    );
    await expect(page.getByTestId("daily-reviewed-toggle")).toBeVisible();

    // The strip only renders the active week, so navigate to any sibling day instead of assuming
    // "yesterday" shares the active week (it does not when today is the first day of the week).
    const siblingDay = inlineStrip.locator('[data-date]:not([aria-current="date"])').first();
    const siblingDate = await siblingDay.getAttribute("data-date");
    expect(siblingDate).not.toBeNull();
    await siblingDay.click();
    await expect(page).toHaveURL(new RegExp(`/daily/${siblingDate}`));
    await expect(page.getByTestId("daily-inline-date-strip")).toHaveCount(0);
    await expect(dateNavTrigger).toBeEnabled();
    await expect(topbar.getByRole("heading", { level: 1 })).toContainText(
      String(Number(siblingDate!.slice(8, 10))),
    );

    await dateNavTrigger.click();
    const todayJump = page.getByTestId("daily-inline-today-jump");
    await expect(todayJump).toBeVisible();

    await todayJump.click();
    await expect(page).toHaveURL(new RegExp(`/daily/${today}`));
    await expect(dateNavTrigger).toBeEnabled();
    await expect(topbar.getByRole("heading", { level: 1 })).toContainText(
      String(Number(today.slice(8, 10))),
    );

    await dateNavTrigger.click();
    await expect(page.getByTestId("daily-inline-date-strip").locator(`[data-date="${today}"]`)).toHaveAttribute(
      "aria-current",
      "date",
    );
  });

  test("3. Tasks unified filters persist across reloads, Task SavedViews stay isolated from Library, and delete cleanly", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("tsv");
    const viewName = `今日高优待办-${suffix}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();

    // No permanent filter bar: the header trigger is the only entry point and chips only exist when rules are active
    await expect(page.getByTestId("tasks-filter-trigger")).toBeVisible();
    await expect(page.getByTestId("tasks-active-filter-chips")).toHaveCount(0);

    // Switch to the Today KPI group and apply a real status filter through the unified builder
    await page.getByRole("button", { name: /^今日(?:\s+\d+)?$/ }).click();
    await page.getByTestId("tasks-filter-trigger").click();
    await page.locator('[data-filter-dimension="status"]').click();
    await page.locator('[data-filter-value="all"]').click();

    const activeChips = page.getByTestId("tasks-active-filter-chips");
    await expect(activeChips).toBeVisible();
    await expect(activeChips.locator('[data-filter-chip="status"]')).toBeVisible();
    await expect(page).toHaveURL(/group=today/);
    await expect(page).toHaveURL(/status=all/);

    // Reload confirms the Task view state is URL-persisted and chips rehydrate from it
    await page.reload();
    await expect(page.getByTestId("tasks-active-filter-chips").locator('[data-filter-chip="status"]')).toBeVisible();
    await expect(page.getByRole("button", { name: /^今日(?:\s+\d+)?$/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Save the current Today view through the real chips-bar dialog (no API shortcuts), then prove
    // header switching, cross-reload persistence, Library isolation, and inline UI deletion.
    const createViewResponse = page.waitForResponse(
      (res) =>
        ((res.url().includes("/api/v1/saved-views") && res.request().method() === "POST") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.ok(),
    );
    await activeChips.getByRole("button", { name: "保存为视图" }).click();
    const saveDialog = page.getByRole("dialog");
    await expect(saveDialog.getByLabel("视图名称")).toBeVisible();
    await saveDialog.getByLabel("视图名称").fill(viewName);
    await saveDialog.getByRole("button", { name: "保存", exact: true }).click();
    await createViewResponse;
    let createdViewId = "";
    await expect
      .poll(async () => {
        const res = await apiJson<{
          readonly savedViews: ReadonlyArray<{
            readonly id: string;
            readonly name: string;
            readonly filter: { readonly target?: string };
          }>;
        }>(request, "GET", "/api/v1/saved-views");
        if (res.status !== 200) return false;
        const found = res.body.savedViews.find((view) => view.name === viewName);
        if (!found || found.filter.target !== "tasks") return false;
        createdViewId = found.id;
        return true;
      })
      .toBe(true);
    seeder.trackSavedView(createdViewId);

    const savedViewsTrigger = page.getByTestId("tasks-saved-views-trigger");
    await expect(savedViewsTrigger).toBeVisible();

    // Removing the last rule restores the zero-noise header (and clears the status URL scalar)
    await page.getByTestId("tasks-active-filter-chips").locator('[data-filter-chip-remove="status"]').click();
    await expect(page.getByTestId("tasks-active-filter-chips")).toHaveCount(0);

    // Switch the workspace away, then re-apply the saved view from the header switcher
    await page.getByRole("button", { name: /^全部分组(?:\s+\d+)?$/ }).click();
    await expect(page.getByRole("button", { name: /^全部分组(?:\s+\d+)?$/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await savedViewsTrigger.click();
    const savedViewItem = page.getByTestId("tasks-saved-view-item").filter({ hasText: viewName });
    await expect(savedViewItem).toBeVisible();
    await savedViewItem.click();
    await expect(page).toHaveURL(/group=today/);
    await expect(page).toHaveURL(/status=all/);
    await expect(activeChips.locator('[data-filter-chip="status"]')).toBeVisible();
    await expect(page.getByRole("button", { name: /^今日(?:\s+\d+)?$/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Reload: the server-backed view survives, and the URL-restored filter still shows the chip
    await page.reload();
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();
    await expect(page.getByTestId("tasks-active-filter-chips").locator('[data-filter-chip="status"]')).toBeVisible();
    await expect(page.getByTestId("tasks-saved-views-trigger")).toBeVisible();
    await page.getByTestId("tasks-saved-views-trigger").click();
    await expect(page.getByTestId("tasks-saved-view-item").filter({ hasText: viewName })).toBeVisible();
    await page.keyboard.press("Escape");

    // Task views never leak into the Library sidebar (which only lists document views)
    await page.goto("/library");
    await expect(page.locator("aside").getByRole("button", { name: viewName })).toHaveCount(0);

    // Inline UI deletion from the Tasks saved-view switcher closes the loop
    await page.goto("/tasks");
    await page.getByTestId("tasks-saved-views-trigger").click();
    const deleteViewResponse = page.waitForResponse(
      (res) =>
        ((res.url().includes("/api/v1/saved-views/") && res.request().method() === "DELETE") ||
          (res.url().includes("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.ok(),
    );
    await page.getByRole("button", { name: `删除视图 ${viewName}` }).click();
    const deleteConfirm = page.getByTestId("tasks-saved-view-delete-confirm");
    await expect(deleteConfirm).toBeVisible();
    await deleteConfirm.getByRole("button", { name: "删除", exact: true }).click();
    await deleteViewResponse;
    await expect(page.getByTestId("tasks-saved-view-item").filter({ hasText: viewName })).toHaveCount(0);

    await expect
      .poll(async () => {
        const afterDeleteRes = await apiJson<{
          readonly savedViews: ReadonlyArray<{ readonly id: string }>;
        }>(request, "GET", "/api/v1/saved-views");
        return (
          afterDeleteRes.status === 200 &&
          !afterDeleteRes.body.savedViews.some((view) => view.id === createdViewId)
        );
      })
      .toBe(true);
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

    // Zero-nonsense default: quick-filter chips stay hidden until a scope filter is actually locked
    await expect(page.getByTestId("command-quick-filter-chips")).toHaveCount(0);

    // Tab on a matching entry locks that Space -> scope pill + quick-filter chips surface
    await paletteInput.fill("Research");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("command-scope-lock-pill")).toBeVisible();
    const quickFilterChips = page.getByTestId("command-quick-filter-chips");
    await expect(quickFilterChips).toBeVisible();
    await expect(
      quickFilterChips.getByRole("button", { name: "Research", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    // Backspace on the now-empty query releases the scope -> chips disappear back to zero noise
    await page.keyboard.press("Backspace");
    await expect(page.getByTestId("command-scope-lock-pill")).toHaveCount(0);
    await expect(page.getByTestId("command-quick-filter-chips")).toHaveCount(0);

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

    await expect(page).toHaveURL(/\/settings\/behavior/);
    const highlightedRow = page.locator('[data-setting-id="hover-peek"]');
    await expect(highlightedRow).toBeVisible();
    await expect(highlightedRow).toHaveAttribute("data-highlighted", "true");
  });

  test("5. Rendering parity: embedded backlinks, task inline markdown & snake_case, and Inbox triage note + quick move", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("render");
    const targetTitle = `反向引用目标-${suffix}`;
    const sourceTitle = `双链与任务来源-${suffix}`;
    const clipTitle = `Inbox分拣卡片-${suffix}`;
    const snakeIdent = `snake_case_var_${suffix.replace(/-/g, "_")}`;

    const targetDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: targetTitle,
      contentMarkdown: `# ${targetTitle}\n\n验证底部 EmbeddedDocumentBacklinks 的渲染。\n`,
    });

    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: sourceTitle,
      contentMarkdown: [
        `# ${sourceTitle}`,
        "",
        `引用目标文档 [[${targetTitle}]] 以触发反向链接索引。`,
      ].join("\n"),
    });

    const outlineTaskRes = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          title: `**重点任务** 验证 ${snakeIdent} 原样保留`,
          parseQuickSyntax: false,
        },
      },
    );
    expect(outlineTaskRes.status).toBe(201);
    seeder.trackTask(outlineTaskRes.body.task.id);

    const clipDoc = await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: clipTitle,
      sourceUrl: `https://example.com/${suffix}`,
      contentMarkdown: `剪藏正文内容用于验证分拣备注与快速编辑-${suffix}`,
    });

    // 5a. Related notes / backlinks are visible by default with an explicit match reason
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${targetDoc.id}`);
    const backlinks = page.getByTestId("embedded-document-backlinks");
    await expect(backlinks).toBeVisible();
    await expect(backlinks.getByText(sourceTitle).first()).toBeVisible({ timeout: 10_000 });
    await expect(backlinks.getByText("反向链接").first()).toBeVisible();

    // 5b. Tasks page renders inline **bold** as <strong> without italicizing snake_case underscores
    // (the retired Tasks search bar is replaced by the unified filter builder + `q` deep-link state)
    await page.goto(`/tasks?q=${encodeURIComponent(snakeIdent)}`);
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
    const triageExpandBtn = page.getByTestId("inbox-triage-note-expand");
    await expect(triageExpandBtn).toBeVisible();
    await triageExpandBtn.click();
    const triageSyncPromise = page.waitForResponse(
      (res) =>
        ((res.url().includes(`/api/v1/documents/${clipDoc.id}`) &&
          res.request().method() === "PATCH") ||
          (res.url().endsWith("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.status() === 200,
    );
    const triageInput = triageCard.locator(".ProseMirror");
    await triageInput.click();
    await page.keyboard.insertText(`私人审阅备注-${suffix}`);
    await triageInput.blur();
    const triagePatchRes = await triageSyncPromise;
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
    const moveSyncPromise = page.waitForResponse(
      (res) =>
        ((res.url().includes(`/api/v1/documents/${clipDoc.id}`) &&
          res.request().method() === "PATCH") ||
          (res.url().endsWith("/api/v1/sync/push") && res.request().method() === "POST")) &&
        res.status() === 200,
    );
    await page.keyboard.press("m");
    await expect(page.locator('[role="menu"]').first()).toBeVisible();
    await page.keyboard.press("1");
    const moveRes = await moveSyncPromise;
    expect(moveRes.status()).toBe(200);
    await expect(page.getByText("已移至目标空间并归档").first()).toBeVisible();
  });
});
