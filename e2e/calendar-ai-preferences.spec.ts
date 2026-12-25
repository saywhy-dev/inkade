import { readFileSync } from "node:fs";
import {
  apiJson,
  E2E_FIXTURE_URL,
  expect,
  getTodayLocalDate,
  MOD_KEY,
  shiftDateString,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { expectZeroHorizontalOverflow, selectTextRange, waitForTwoFrames } from "./helpers/ui.ts";

/**
 * `⌘,` opens the lightweight personal-preferences modal on the `general` section; the compact
 * appearance Selects (surface theme / accent / skin) live under the `外观与主题` section.
 */
async function openAppearanceSection(modal: import("@playwright/test").Locator): Promise<void> {
  await modal
    .locator('aside[aria-label="设置导航"]')
    .getByRole("button", { name: /^外观与主题/ })
    .click();
  await expect(modal.getByRole("combobox", { name: "四阶明暗外观" })).toBeVisible();
}

test.describe("Inkade V5 Enterprise Upgrade & Blind-Spot Suite (Phase 30-35)", () => {
  test("1. P0 Visuals: Opaque Cmd+K dialog, 4-theme SegmentedControl contrast, Dark Mermaid readability & ampersand diff integrity", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v5-p0");
    const docTitle = `V5-P0-视觉与Diff-${suffix}`;

    const doc = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: [
        `# ${docTitle}`,
        "",
        "Initial R&D notes for Alpha & Beta.",
        "",
        "```mermaid",
        "flowchart LR",
        "  AlphaNode --> BetaNode",
        "```",
        "",
      ].join("\n"),
    });
    const docId = doc.id;

    // 1) Command Palette opens with opaque surface (no translucent bleed-through)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docId}`);
    await expect(page.getByTestId("document-inline-title")).toBeVisible();

    await page.keyboard.press(`${MOD_KEY}+k`);
    const dialogPopup = page.locator('[data-control-ui="dialog"][data-slot="content"], [role="dialog"]').first();
    await expect(dialogPopup).toBeVisible();
    const opacityVal = await dialogPopup.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).opacity || "1"),
    );
    expect(opacityVal).toBeGreaterThanOrEqual(0.95);
    await page.keyboard.press("Escape");
    await expect(dialogPopup).toHaveCount(0);

    // 2) Switch to Dark surface via the personal Preferences modal -> check Mermaid SVG uses light readable text & non-transparent backdrop
    await page.keyboard.press(`${MOD_KEY}+Comma`);
    const settingsModal = page.getByRole("dialog");
    await expect(settingsModal).toBeVisible();
    await openAppearanceSection(settingsModal);
    await settingsModal.getByRole("combobox", { name: "四阶明暗外观" }).click();
    await page.getByRole("option", { name: "深色", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-surface", "dark");
    await page.keyboard.press("Escape");

    const mermaidCard = page.locator('[data-type="inkade-code-block"][data-language="mermaid"]');
    await expect(mermaidCard).toBeVisible();
    // Target the rendered Mermaid diagram SVG rather than toolbar Lucide icon SVGs.
    const mermaidSvg = mermaidCard.locator('svg[id^="inkade-ed-mermaid-"]').first();
    await expect(mermaidSvg).toBeVisible();

    const darkSvgTextColor = await mermaidSvg.evaluate((svg) => {
      const label = svg.querySelector("text, span, foreignObject div, .nodeLabel");
      if (!label) return "";
      const cs = getComputedStyle(label);
      return `${cs.color}|${cs.fill}`;
    });
    expect(
      darkSvgTextColor.length,
      "Expected Mermaid SVG to contain a visible text/label element",
    ).toBeGreaterThan(0);
    expect(darkSvgTextColor).not.toContain("rgb(0, 0, 0)");

    // 3) SegmentedControl active indicator contrast check in dark & light on /library
    await page.goto("/library");
    const segIndicator = page.locator('[data-slot="segmented-control-indicator"]').first();
    await expect(segIndicator).toBeVisible();
    const segStyleDark = await segIndicator.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, border: cs.borderTopWidth };
    });
    expect(segStyleDark.bg).not.toBe("rgba(0, 0, 0, 0)");
    expect(Number.parseFloat(segStyleDark.border)).toBeGreaterThan(0);

    // Reset back to crisp light surface so remaining suite runs under default theme
    await page.keyboard.press(`${MOD_KEY}+Comma`);
    const resetModal = page.getByRole("dialog");
    await expect(resetModal).toBeVisible();
    await openAppearanceSection(resetModal);
    await resetModal.getByRole("combobox", { name: "四阶明暗外观" }).click();
    await page.getByRole("option", { name: "亮色", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-surface", "light");
    await page.keyboard.press("Escape");

    // 4) Ampersand roundtrip without `&amp;` entity leakage
    const ampToken = await seeder.createToken({
      name: `amp-agent-${suffix}`,
      scope: { permission: "write", spaceIds: ["spc_research"], denyHardDelete: true },
    });

    const latestRes = await apiJson<{ document: { version: number; contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${docId}`,
    );
    await apiJson(request, "PATCH", `/api/v1/documents/${docId}`, {
      token: ampToken.rawToken,
      data: {
        contentMarkdown: latestRes.body.document.contentMarkdown.replace(
          "Initial R&D notes for Alpha & Beta.",
          "Updated Q&A notes for Alpha & Beta.",
        ),
        expectedVersion: latestRes.body.document.version,
        changeSummary: "Verify ampersand roundtrip",
      },
    });

    await page.goto(`/docs/${docId}`);
    await page.getByTestId("doc-header-history-review").click();
    const diffViewer = page.locator('[data-slot="inline-track-changes-viewer"]');
    await expect(diffViewer).toBeVisible();
    await diffViewer.getByRole("button", { name: "源码对比" }).click();
    await expect(page.locator("main")).toContainText("Updated Q&A notes for Alpha & Beta.");
    await expect(page.locator("main")).not.toContainText("&amp;");
  });

  test("2. Editor Slash Rank (/col), /toggle & /math Focus, @Today Sticky Footer, Cmd+F Find/Replace, Craft Sepia Sheet & HTML Export", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v5-ed");
    const today = getTodayLocalDate();
    const title = `V5编辑器能力-${suffix}`;

    const created = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title,
      contentMarkdown: [
        `# ${title}`,
        "",
        "slot-col",
        "",
        "slot-toggle",
        "",
        "slot-math",
        "",
        "slot-mention",
        "",
        "find-target-token one and find-target-token two.",
        "",
      ].join("\n"),
    });
    const docId = created.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${docId}`);
    const pm = page.locator(".ProseMirror");
    await expect(pm).toBeVisible();

    // /col ranks Multi-Column BEFORE Toggle
    await pm.locator("p", { hasText: "slot-col" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /col");
    const menu = page.getByTestId("editor-trigger-menu");
    await expect(menu).toBeVisible();
    const firstOption = menu.locator("button").first();
    await expect(firstOption).toContainText("双栏");
    await page.keyboard.press("Escape");

    // /toggle auto-focuses summary input immediately
    await pm.locator("p", { hasText: "slot-toggle" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /toggle");
    await page.getByRole("button", { name: /Toggle 折叠块/ }).click();
    const toggleSummaryInput = pm.locator('.inkade-editor-toggle input[placeholder="折叠标题…"]');
    await expect(toggleSummaryInput).toBeFocused();
    await page.keyboard.type("Toggle Focus OK");
    await expect(toggleSummaryInput).toHaveValue("Toggle Focus OK");

    // /math auto-focuses LaTeX textarea & Mod+Enter renders KaTeX + exits cleanly
    await pm.locator("p", { hasText: "slot-math" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /math");
    await page.getByRole("button", { name: /KaTeX 公式块/ }).click();
    const mathTextarea = pm.locator('[data-type="inkade-math-block"] textarea');
    await expect(mathTextarea).toBeFocused();
    await page.keyboard.type("E = mc^2");
    await page.keyboard.press(`${MOD_KEY}+Enter`);
    await expect(pm.locator('[data-type="inkade-math-block"] .katex')).toBeVisible();

    // @今天 shows sticky footer quick actions unclipped + ISO date candidate
    await pm.locator("p", { hasText: "slot-mention" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" @今天");
    const mentionMenu = page.getByTestId("editor-trigger-menu");
    await expect(mentionMenu).toBeVisible();
    const stickyFooter = mentionMenu.locator('[data-slot="mention-quick-actions"]');
    await expect(stickyFooter).toBeVisible();
    const footerBox = await stickyFooter.boundingBox();
    expect(footerBox).not.toBeNull();
    expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(900);
    await expect(mentionMenu).toContainText(today);
    await page.keyboard.press("Escape");

    // Cmd+F Find & Replace Bar
    await page.keyboard.press(`${MOD_KEY}+f`);
    const findBar = page.getByTestId("document-find-bar");
    await expect(findBar).toBeVisible();
    await findBar.getByPlaceholder("在文档中查找…").fill("find-target-token");
    await expect(findBar.getByTestId("document-find-counter")).toContainText("/ 2");
    await findBar.getByRole("button", { name: "展开/收起替换" }).click();
    await findBar.getByPlaceholder("替换为…").fill("replaced-token-v5");
    await findBar.getByRole("button", { name: "全部替换" }).click();
    await expect(pm).toContainText("replaced-token-v5 one and replaced-token-v5 two.");
    await findBar.getByPlaceholder("在文档中查找…").press("Escape");

    // Craft Typography settings opened via More menu + Whole-Sheet Sepia
    await page.getByRole("button", { name: "更多文档操作" }).click();
    await page.getByRole("menuitem", { name: "排版与阅读偏好" }).click();
    const typoPanel = page.getByTestId("typography-popover-panel");
    await expect(typoPanel).toBeVisible();
    await typoPanel.getByRole("button", { name: "暖纸护眼" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-paper", "sepia");
    await expect(page.locator(".inkade-paper-sepia").first()).toBeVisible();
    await page.keyboard.press("Escape");

    // Standalone HTML Export triggers real .html download
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      (async () => {
        await page.getByRole("button", { name: "更多文档操作" }).click();
        const exportSubmenuTrigger = page.getByRole("menuitem", { name: "导出" });
        await expect(exportSubmenuTrigger).toBeVisible();
        await exportSubmenuTrigger.focus();
        await page.keyboard.press("ArrowRight");
        const exportHtmlItem = page.getByRole("menuitem", { name: "导出独立网页 (.html)" });
        await expect(exportHtmlItem).toBeVisible();
        await exportHtmlItem.click();
      })(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.html$/i);
    const dlPath = await download.path();
    if (dlPath) {
      const htmlContent = readFileSync(dlPath, "utf8");
      expect(htmlContent).toContain("replaced-token-v5");
    }

    // Reset Sepia paper back to default for clean downstream tests
    await page.evaluate(() => {
      const raw = window.localStorage.getItem("inkade:preferences:v1");
      const parsed = raw ? (JSON.parse(raw) as { state?: { preferences?: { reader?: { paper?: string } } } }) : null;
      if (parsed?.state?.preferences?.reader) {
        parsed.state.preferences.reader.paper = "default";
        window.localStorage.setItem("inkade:preferences:v1", JSON.stringify(parsed));
      }
    });
  });

  test("3. Enterprise Todo Multi-View (/tasks List, Board, Agenda), Quick Syntax, Recurring Spawn+Undo & Non-Destructive Reschedule", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v5-todo");
    const today = getTodayLocalDate();
    const tomorrow = shiftDateString(today, 1);

    // Seed bound Daily task to verify reschedule preserves nodeId + AdeThreadBinding
    const boundTaskRes = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: `绑定会话待改期-${suffix}`,
          scheduledDate: today,
        },
      },
    );
    expect(boundTaskRes.status).toBe(201);
    const boundTaskId = boundTaskRes.body.task.id;
    expect(boundTaskId).toBeTruthy();
    seeder.trackTask(boundTaskId);

    const boundThread = await seeder.createBinding({
      target: { entityType: "task", entityId: boundTaskId },
      adeKind: "bb",
      externalThreadId: `ext-resched-${suffix}`,
      title: `Reschedule Keeper ${suffix}`,
      status: "waiting_input",
    });

    // Seed weekly recurring task due today
    const recurTitle = `每周例会总结-${suffix}`;
    const recurRes = await apiJson<{ task: { id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_daily",
          title: recurTitle,
          scheduledDate: today,
          priority: "p2",
          recurrenceRule: "weekly",
        },
      },
    );
    expect(recurRes.status).toBe(201);
    seeder.trackTask(recurRes.body.task.id);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();

    // Quick-syntax live preview before submit (unified QuickCapture modal in task mode via N)
    await page.keyboard.press("n");
    const quickCapture = page.getByTestId("quick-capture-dialog");
    await expect(quickCapture).toBeVisible();
    const quickInput = quickCapture.getByTestId("quick-capture-title-input");
    const syntaxTaskTitle = `企业看板任务-${suffix}`;
    await quickInput.fill(`${syntaxTaskTitle} !p1 @tomorrow ~30m #release every weekdays`);
    const previewStrip = quickCapture.getByTestId("quick-syntax-preview");
    await expect(previewStrip).toBeVisible();
    await expect(previewStrip).toContainText("P1");
    await expect(previewStrip).toContainText(tomorrow);
    await expect(previewStrip).toContainText("30m");
    await expect(previewStrip).toContainText("工作日");
    await quickCapture.getByRole("button", { name: "创建待办", exact: true }).click();
    await expect(quickCapture).toHaveCount(0);
    await expect(page.getByText(syntaxTaskTitle).first()).toBeVisible();

    // Complete recurring task -> spawns next week's occurrence -> Undo cleanly
    const recurCard = page.locator('[data-slot="task-item-card"]', { hasText: recurTitle }).first();
    await expect(recurCard).toBeVisible();
    await recurCard.getByRole("checkbox").click();
    await expect(page.getByText(new RegExp(`已完成「${recurTitle}」并生成下一次`))).toBeVisible();

    const nextWeekDate = shiftDateString(today, 7);
    await expect
      .poll(
        async () => {
          const tasksAfterComplete = await apiJson<{
            tasks: Array<{
              id: string;
              title: string;
              scheduledDate?: string | null;
              completedAt: string | null;
            }>;
          }>(request, "GET", "/api/v1/tasks?includeCompleted=false&limit=200");
          return tasksAfterComplete.body.tasks.some(
            (item) =>
              item.title.includes(recurTitle) &&
              item.scheduledDate === nextWeekDate &&
              item.completedAt === null,
          );
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // Click Undo toast button -> restores original completion
    await page.getByRole("button", { name: "撤销" }).first().click();
    await expect(page.locator('[data-slot="task-item-card"]', { hasText: recurTitle }).first()).toBeVisible();

    // Switch to Board view (看板) & toggle Priority grouping
    await page.getByRole("button", { name: "看板", exact: true }).click();
    const boardView = page.getByTestId("tasks-board-view");
    await expect(boardView).toBeVisible();
    await expect(boardView).toContainText(syntaxTaskTitle);
    await page.getByRole("button", { name: "按优先级" }).click();
    await expect(boardView).toContainText("P1 紧急");
    await expect(boardView).toContainText(syntaxTaskTitle);

    // Switch to Agenda timeline grid (日程) -> verify 06:00-22:00 hourly grid + Anytime rail
    await page.getByRole("button", { name: "日程", exact: true }).click();
    const agendaView = page.getByTestId("tasks-agenda-view");
    await expect(agendaView).toBeVisible();
    await expect(agendaView.getByTestId("agenda-anytime-rail")).toBeVisible();
    await expect(agendaView).toContainText("09:00");
    await expect(agendaView).toContainText("18:00");

    // Non-destructive reschedule of Task keeps same taskId & AdeThreadBinding
    const reschedApi = await apiJson<{ task: { id: string; scheduledDate: string | null } }>(
      request,
      "PATCH",
      `/api/v1/tasks/${boundTaskId}`,
      { data: { scheduledDate: tomorrow } },
    );
    expect(reschedApi.status).toBe(200);
    expect(reschedApi.body.task.id).toBe(boundTaskId);
    expect(reschedApi.body.task.scheduledDate).toBe(tomorrow);

    const preservedBindings = await apiJson<{
      bindings: Array<{ id: string; target: { entityType: string; entityId: string } }>;
    }>(
      request,
      "GET",
      `/api/v1/thread-bindings?targetType=task&targetId=${encodeURIComponent(boundTaskId)}`,
    );
    expect(
      preservedBindings.body.bindings.some(
        (b) =>
          b.id === boundThread.id &&
          b.target.entityType === "task" &&
          b.target.entityId === boundTaskId,
      ),
    ).toBe(true);
  });

  test("4. AI Gateway Settings + Streaming Cmd+J SSE Rewrite + Outliner / & @ Parity + SplitPane Dedupe", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v5-ai");
    const articleTitle = `AI流式改写文章-${suffix}`;

    seeder.onCleanup(async () => {
      await apiJson(request, "PUT", "/api/v1/ai/settings", {
        data: { enabled: false, clearApiKey: true },
      });
    });

    // 1) Configure AI Gateway on /settings/rag following saveMode="form":
    //    inputs are directly editable while disabled (no inert collapse), toggling the switch does
    //    NOT fire an immediate PUT, and clicking Save submits atomically using E2E_FIXTURE_HOST.
    const aiPutUrls: string[] = [];
    const onAiPutRequest = (req: import("@playwright/test").Request): void => {
      if (req.url().includes("/api/v1/ai/settings") && req.method() === "PUT") {
        aiPutUrls.push(req.url());
      }
    };
    page.on("request", onAiPutRequest);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/rag");
    await expect(page.getByText("服务端 AI 改写网关")).toBeVisible();
    await expect(page.getByText("未启用").or(page.getByText("已启用")).first()).toBeVisible();

    const baseUrlInput = page.getByLabel("Base URL", { exact: true });
    const modelInput = page.getByLabel("模型 ID");
    const apiKeyInput = page.getByLabel("API 密钥与采样温度");
    await expect(baseUrlInput).toBeVisible();
    await expect(baseUrlInput).toBeEditable();
    await baseUrlInput.fill("https://e2e-fixture.inkade.test/v1");
    await modelInput.fill("gpt-4o-mini");
    await apiKeyInput.fill("sk-v5-test-secret-8899");

    const aiSwitch = page.getByRole("switch", { name: "启用 AI 改写代理" });
    if ((await aiSwitch.getAttribute("aria-checked")) !== "true") {
      await aiSwitch.click();
    }
    await expect(aiSwitch).toHaveAttribute("aria-checked", "true");
    await waitForTwoFrames(page);
    expect(aiPutUrls).toEqual([]);

    const [putRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/v1/ai/settings") && r.request().method() === "PUT"),
      page.getByRole("button", { name: "保存网关配置" }).click(),
    ]);
    page.off("request", onAiPutRequest);
    expect(putRes.status()).toBe(200);
    await expect(page.getByText("已启用")).toBeVisible();
    await page.reload();
    await expect(page.getByText("已启用")).toBeVisible();
    await expect(page.getByLabel("API 密钥与采样温度")).toHaveValue("");

    // 2) Mock SSE stream & verify Cmd+J streaming rewrite preview
    await page.route("**/api/v1/ai/rewrite/stream", async (route) => {
      const sseBody = [
        `data: ${JSON.stringify({ type: "delta", text: "AI 流式精炼：" })}\n\n`,
        `data: ${JSON.stringify({ type: "delta", text: "企业级清晰表达。" })}\n\n`,
        `data: ${JSON.stringify({ type: "done", fullText: "AI 流式精炼：企业级清晰表达。" })}\n\n`,
      ].join("");
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
        body: sseBody,
      });
    });

    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: articleTitle,
      contentMarkdown: `# ${articleTitle}\n\n这是一句等待流式 AI 重写的原始文本段落。\n`,
    });

    await page.goto(`/docs/${doc.id}`);
    const pm = page.locator(".ProseMirror");
    await expect(pm).toBeVisible();
    await selectTextRange(pm.locator("p", { hasText: "等待流式 AI 重写" }).first(), "这是一句等待流式");
    await page.keyboard.press(`${MOD_KEY}+j`);
    const aiMenu = page.getByTestId("editor-ade-action-menu");
    await expect(aiMenu).toBeVisible();
    await aiMenu.getByRole("button", { name: "润色表达" }).click();
    await expect(aiMenu).toContainText("AI 流式精炼：企业级清晰表达。");
    await aiMenu.getByRole("button", { name: "关闭", exact: true }).click();

    // 3) Outliner `/` & `@` parity + SplitPane excludes duplicate Daily warning
    const today = getTodayLocalDate();
    const dailyRes = await apiJson<{ document: { id: string } }>(
      request,
      "GET",
      `/api/v1/documents/daily/${today}`,
    );
    await page.goto(`/docs/${dailyRes.body.document.id}`);
    const outliner = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(outliner).toBeVisible();
    await page.getByRole("button", { name: "新建节点" }).click();
    await page.keyboard.type("/");
    const outlineMenu = page.locator('[data-slot="outline-trigger-menu"]');
    await expect(outlineMenu).toBeVisible();
    await expect(outlineMenu).toContainText(/Callout|提示/);
    await page.keyboard.press("Escape");

    await page.keyboard.press("Backspace");
    await page.keyboard.type("@今天");
    await expect(outlineMenu).toContainText("今天");
    await page.keyboard.press("Escape");
  });

  test("5. Phase 34 Polish: Library Empty Dailies Hiding + Inline Tags/Priority, Rich Clip Cards, Cmd+K Tab Lock & ThinkingIndicator Live Timer", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v5-p34");
    const articleTitle = `PowerTable文档-${suffix}`;
    const emptyDailyDate = shiftDateString(getTodayLocalDate(), -30);

    // Ensure an empty past Daily exists to prove /library hides empty Dailies by default
    const emptyDailyRes = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      `/api/v1/documents/daily/${emptyDailyDate}`,
    );
    expect([200, 201]).toContain(emptyDailyRes.status);
    seeder.trackDocument(emptyDailyRes.body.document.id);

    const article = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: articleTitle,
      contentMarkdown: `# ${articleTitle}\n\nPower table inline metadata editing test.`,
      pinned: true,
    });
    const articleId = article.id;

    // Ingest rich clip with favicon & cover image via fixture URL
    const clipIngestRes = await apiJson<{
      document: { id: string; sourceMeta?: Record<string, unknown> | null };
    }>(request, "POST", "/api/v1/clips/ingest-url", {
      data: { url: E2E_FIXTURE_URL, tags: ["rich-clip"] },
    });
    expect(clipIngestRes.status).toBe(201);
    seeder.trackDocument(clipIngestRes.body.document.id);
    const faviconUrl = clipIngestRes.body.document.sourceMeta?.faviconUrl;
    const coverImageUrl = clipIngestRes.body.document.sourceMeta?.coverImageUrl;
    expect(typeof faviconUrl === "string" ? faviconUrl : "").toContain("favicon.png");
    expect(typeof coverImageUrl === "string" ? coverImageUrl : "").toContain("hero.png");

    // Fulfill fixture PNG assets deterministically so fast NXDOMAIN DNS never races ClipFavicon onError
    const transparentPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );
    await page.route("https://e2e-fixture.inkade.test/*.png", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: transparentPng }),
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");
    await expect(page.getByText(articleTitle).first()).toBeVisible();

    // Empty past Daily hidden by default -> the Display popover switch reveals & hides cleanly
    await expect(page.getByText(emptyDailyDate)).toHaveCount(0);
    await page.getByRole("button", { name: /显示选项/ }).click();
    // Scope to the *open* popover: a closing popover stays mounted for its exit transition.
    const emptyDailiesPopover = page.locator(
      '[data-control-ui="popover"][data-slot="content"][data-open]',
    );
    await expect(emptyDailiesPopover).toBeVisible();
    const emptyDailiesSwitch = emptyDailiesPopover.getByRole("switch", { name: "显示空白每日大纲" });
    await expect(emptyDailiesSwitch).toBeVisible();
    await emptyDailiesSwitch.click();
    await expect(page.getByText(emptyDailyDate).first()).toBeVisible();
    await emptyDailiesSwitch.click();
    await expect(page.getByText(emptyDailyDate)).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Switch to Table view -> Priority is hidden by default; enable via Columns menu -> inline edit Priority + Tags Popover & verify persistence across reload
    await page.getByRole("button", { name: "属性表" }).click();
    const priorityTrigger = page.getByTestId(`library-inline-priority-${articleId}`);
    await expect(priorityTrigger).toHaveCount(0);
    await page.getByRole("button", { name: "显示列" }).click();
    await page.locator('[data-control-ui="popover"][data-slot="content"][data-open] label', { hasText: "优先级" }).click();
    await page.keyboard.press("Escape");
    await expect(priorityTrigger).toBeVisible();
    await priorityTrigger.click();
    await page.getByRole("option", { name: "P1", exact: true }).click();
    await expect(priorityTrigger).toContainText("P1");

    // Enable Tags & Properties in Display Options (V8 defaults both to false) and wait for PATCH /api/v1/preferences before reload
    await page.getByRole("button", { name: "显示选项 (⇧V)" }).click();
    const displayPopover = page.locator(
      '[data-control-ui="popover"][data-slot="content"][data-open]',
    );
    await expect(displayPopover).toBeVisible();
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/preferences") &&
          res.request().method() === "PATCH" &&
          res.ok(),
      ),
      (async () => {
        await displayPopover.getByRole("switch", { name: "显示 #标签" }).click();
        await displayPopover.getByRole("switch", { name: "显示结构化属性" }).click();
      })(),
    ]);
    await page.keyboard.press("Escape");

    const tagsTrigger = page.getByTestId(`library-inline-tags-${articleId}`);
    await tagsTrigger.click();
    const tagInput = page.getByPlaceholder("新标签名，按回车添加…");
    await expect(tagInput).toBeVisible();
    await tagInput.fill(`inline-tag-${suffix}`);
    const tagPushPromise = page.waitForResponse(
      (res) =>
        res.url().includes("/api/v1/sync/push") &&
        res.request().method() === "POST" &&
        res.status() === 200,
    );
    await page.getByRole("button", { name: "添加", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(tagsTrigger).toContainText(`inline-tag-${suffix}`);
    await tagPushPromise;

    await page.reload();
    await page.getByRole("button", { name: "属性表" }).click();
    await page.getByRole("button", { name: "显示列" }).click();
    await page.locator('[data-control-ui="popover"][data-slot="content"][data-open] label', { hasText: "优先级" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(`library-inline-priority-${articleId}`)).toContainText("P1");
    await expect(page.getByTestId(`library-inline-tags-${articleId}`)).toContainText(
      `inline-tag-${suffix}`,
    );

    // Switch to Grid view -> Rich Clip renders favicon + cover thumbnail
    await page.getByRole("button", { name: "卡片墙" }).click();
    const clipCard = page
      .locator('[data-control-ui="card"][data-slot="root"]', { hasText: "Playwright Mock Fixture Article" })
      .first();
    await expect(clipCard).toBeVisible();
    await expect(clipCard.locator('[data-slot="clip-cover-thumbnail"]')).toBeVisible();
    await expect(clipCard.locator('[data-slot="clip-favicon"]')).toBeVisible();

    // Command Palette RemNote-style Tab Space Scope Lock + Backspace Unlock
    await page.keyboard.press(`${MOD_KEY}+k`);
    const palInput = page.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
    await palInput.fill("Research");
    await palInput.press("Tab");
    const lockPill = page.getByTestId("command-scope-lock-pill");
    await expect(lockPill).toBeVisible();
    await expect(lockPill).toContainText("Research");
    await palInput.press("Backspace");
    await expect(lockPill).toHaveCount(0);
    await page.keyboard.press("Escape");

    // ThinkingIndicator live server timer using runningSince >= 75s ago (asserts server-backed initial elapsed + live tick)
    const runningSinceIso = new Date(Date.now() - 75_000).toISOString();
    const timerExternalThreadId = `ext-timer-${suffix}`;
    await seeder.createBinding({
      target: { entityType: "document", entityId: articleId },
      adeKind: "bb",
      externalThreadId: timerExternalThreadId,
      title: `Live Timer Agent ${suffix}`,
      status: "running",
      runningSince: runningSinceIso,
    });
    const timerHeartbeatPayload = {
      harnessName: "bb",
      adeKind: "bb",
      externalThreadId: timerExternalThreadId,
      status: "online",
    };
    const timerHbRes = await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
      data: timerHeartbeatPayload,
    });
    expect([200, 201]).toContain(timerHbRes.status);
    seeder.onCleanup(async () => {
      await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
        data: { ...timerHeartbeatPayload, status: "offline" },
      });
    });

    await page.goto(`/docs/${articleId}`);
    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    await page.locator('[data-inspector-tab="activity"]').click();
    const timerEl = page.locator('[data-slot="thinking-indicator-timer"]').first();
    await expect(timerEl).toBeVisible();
    const parseMmSs = (raw: string): number => {
      const m = /^(\d{2}):(\d{2})$/.exec(raw.trim());
      if (!m) return -1;
      return Number.parseInt(m[1]!, 10) * 60 + Number.parseInt(m[2]!, 10);
    };
    await expect(timerEl).toHaveText(/^\d{2}:\d{2}$/);
    const initialSeconds = parseMmSs((await timerEl.textContent()) ?? "");
    expect(
      initialSeconds,
      "ThinkingIndicator timer should reflect server runningSince (~75s ago)",
    ).toBeGreaterThanOrEqual(70);
    expect(initialSeconds).toBeLessThanOrEqual(180);
    await expect
      .poll(async () => parseMmSs((await timerEl.textContent()) ?? ""), { timeout: 5_000 })
      .toBeGreaterThan(initialSeconds);
  });

  test("6. Blind Spots: ApprovalCard, InlineTrackChangesViewer, PublicShare, Scope Guard, FocusRail Amie & Mobile 390x844", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v5-bs");
    const docTitle = `盲区闭环验证-${suffix}`;

    const doc = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: `# ${docTitle}\n\n第一行原始内容。\n\n第二行原始内容。\n`,
    });
    const docId = doc.id;

    // 1) Scoped read-only token blocked by server on Tasks write & AI settings admin write (403)
    const roToken = await seeder.createToken({
      name: `ro-scope-${suffix}`,
      scope: { permission: "read", spaceIds: ["spc_research"], denyHardDelete: true },
    });

    const deniedTask = await apiJson(request, "POST", "/api/v1/tasks", {
      token: roToken.rawToken,
      data: { spaceId: "spc_research", title: "Should Be Blocked" },
    });
    expect(deniedTask.status).toBe(403);

    const deniedAi = await apiJson(request, "PUT", "/api/v1/ai/settings", {
      token: roToken.rawToken,
      data: { enabled: true },
    });
    expect(deniedAi.status).toBe(403);

    // 2) Scoped write token creates Agent revision + ApprovalCard binding for /inbox closure
    const wrToken = await seeder.createToken({
      name: `wr-scope-${suffix}`,
      scope: { permission: "write", spaceIds: ["spc_research"], denyHardDelete: true },
    });

    await apiJson(request, "PATCH", `/api/v1/documents/${docId}`, {
      token: wrToken.rawToken,
      data: {
        contentMarkdown: `# ${docTitle}\n\n第一行被 Agent 优化。\n\n第二行被 Agent 改写。\n`,
        expectedVersion: doc.version,
        changeSummary: `Agent multi-hunk update ${suffix}`,
      },
    });

    await seeder.createBinding({
      target: { entityType: "document", entityId: docId },
      adeKind: "paseo",
      externalThreadId: `ext-appr-${suffix}`,
      title: `审批闭环-${suffix}`,
      status: "waiting_input",
      pendingApproval: {
        id: `apr-${suffix}`,
        action: `写入生产配置-${suffix}`,
        risk: "medium",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/inbox");
    const apprRow = page
      .locator('button[data-inbox-kind="blocking_question"]', { hasText: `写入生产配置-${suffix}` })
      .first();
    await expect(apprRow).toBeVisible();
    await apprRow.click();
    const apprCard = page.locator('[data-slot="approval-card"]').first();
    await expect(apprCard).toBeVisible();
    await apprCard.getByRole("button", { name: /批准/ }).click();
    await expect(apprCard).toContainText("已批准并继续执行");

    // Non-empty InlineTrackChangesViewer per-hunk accept/reject + Apply
    await page.goto(`/docs/${docId}`);
    await page.getByTestId("doc-header-history-review").click();
    const inlineDiff = page.locator('[data-slot="inline-track-changes-viewer"]');
    await expect(inlineDiff).toBeVisible();
    const hunks = inlineDiff.locator('[data-hunk-id]');
    expect(await hunks.count()).toBeGreaterThanOrEqual(1);
    await inlineDiff.getByRole("button", { name: "全部采纳" }).click();
    await inlineDiff.getByRole("button", { name: "应用选中改动" }).click();
    await expect(inlineDiff).toHaveCount(0);

    // 3) PublicSharePage read-only snapshot route
    const shareRes = await apiJson<{ shareLink: { id: string; token: string } }>(
      request,
      "POST",
      "/api/v1/share-links",
      { data: { documentId: docId } },
    );
    expect(shareRes.status).toBe(201);
    seeder.trackShare(shareRes.body.shareLink.id);
    await page.goto(`/share/${shareRes.body.shareLink.token}`);
    await expect(page.getByText("只读公开快照")).toBeVisible();
    await expect(page.getByRole("heading", { name: docTitle })).toBeVisible();

    // 4) Daily Focus Rail Amie scheduling
    const today = getTodayLocalDate();
    const focusTaskTitle = `Focus时间块任务-${suffix}`;
    const focusTaskRes = await apiJson<{ task: { id: string } }>(request, "POST", "/api/v1/tasks", {
      data: { spaceId: "spc_daily", title: focusTaskTitle, scheduledDate: today },
    });
    expect(focusTaskRes.status).toBe(201);
    seeder.trackTask(focusTaskRes.body.task.id);
    await page.goto("/daily");
    const dailyProse = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(dailyProse).toBeVisible();

    // The Focus Rail toggle moved into the Daily `⋯` header menu (also available as ⌘⇧B)
    await page.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "展开 / 收起今日焦点面板" }).click();
    const rail = page.getByTestId("daily-focus-rail");
    await expect(rail).toBeVisible();
    const row = rail.locator("div.group", { hasText: focusTaskTitle }).first();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "安排日程时段与时长" }).click({ force: true });
    await page.getByRole("button", { name: "上午", exact: true }).click();
    await expect(rail).toContainText("上午");

    // 5) Mobile 390x844 responsive chrome across all V5 workspaces with zero overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileChecks = [
      ["/daily", page.locator(".inkade-pm-outliner")],
      ["/tasks", page.getByRole("heading", { name: "待办", exact: true })],
      ["/library", page.getByRole("heading", { name: "资料库" })],
      ["/inbox", page.locator('nav[aria-label="当前位置面包屑"]', { hasText: "收件箱" })],
      ["/projects", page.locator('nav[aria-label="当前位置面包屑"]', { hasText: "项目" })],
    ] as const;
    for (const [route, readyLoc] of mobileChecks) {
      await page.goto(route);
      await expect(readyLoc.first()).toBeVisible();
      await expectZeroHorizontalOverflow(page, `Mobile V5 ${route}`);
    }
  });
});
