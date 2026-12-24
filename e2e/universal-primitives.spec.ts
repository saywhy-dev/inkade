import {
  apiJson,
  expect,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

test.describe("Universal Knowledge Primitives (G1-G6) E2E", () => {
  test("G1 batch marginalia, G2A/G2B global highlights & ContextPack export, and G4 quiet contextual resurfacing", async ({
    context,
    page,
    request,
    seeder,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const suffix = uniqueSuffix("uniprim1");
    const sharedTerm = `HeliosVectorSync${suffix}`;
    const doc1Title = `分布式增量索引笔记-${suffix}`;
    const doc2Title = `本地优先同步架构参考-${suffix}`;

    const doc1 = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: doc1Title,
      contentMarkdown: [
        `# ${doc1Title}`,
        "",
        `${sharedTerm} 采用 SQLite WAL 与本地增量同步队列，确保断网速记零丢稿。`,
        "",
        `第二段进一步说明 ${sharedTerm} 在跨文档引用和划线聚合中的作用域隔离原则。`,
      ].join("\n"),
      tags: ["primitives", `topic-${suffix}`],
    });
    const doc1Id = doc1.id;

    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: doc2Title,
      contentMarkdown: [
        `# ${doc2Title}`,
        "",
        `关于 ${sharedTerm} 的对照分析：与 CRDT 及本地优先检索索引的协同设计。`,
      ].join("\n"),
      tags: ["primitives", `topic-${suffix}`],
    });

    const hl1Res = await apiJson<{ comment: { id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: doc1Id,
          anchorKind: "text_quote",
          anchor: {
            quote: `${sharedTerm} 采用 SQLite WAL 与本地增量同步队列`,
            prefixContext: "",
            suffixContext: "",
          },
          bodyMarkdown: "补充断网恢复测试边界",
          color: "amber",
        },
      },
    );
    expect(hl1Res.status).toBe(201);
    const hl1Id = hl1Res.body.comment.id;

    const hl2Res = await apiJson<{ comment: { id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: doc1Id,
          anchorKind: "text_quote",
          anchor: {
            quote: `${sharedTerm} 在跨文档引用和划线聚合中的作用域隔离原则`,
            prefixContext: "",
            suffixContext: "",
          },
          bodyMarkdown: "确认只读 token fail-closed",
          color: "sky",
        },
      },
    );
    expect(hl2Res.status).toBe(201);
    const hl2Id = hl2Res.body.comment.id;

    // 1. G1 Batch Marginalia (real copy feedback + send menu) + G4 Quiet Contextual Resurfacing
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${doc1Id}`);

    const selectHl1 = page.locator(`[data-testid="marginalia-select-${hl1Id}"]`).first();
    const selectHl2 = page.locator(`[data-testid="marginalia-select-${hl2Id}"]`).first();
    await expect(selectHl1).toBeVisible();
    await expect(selectHl2).toBeVisible();
    await selectHl1.click();
    await selectHl2.click();

    await expect(page.locator('[data-testid="marginalia-batch-bar"]').first()).toBeVisible();
    const batchCopyBtn = page.locator('[data-testid="marginalia-batch-copy-btn"]').first();
    await expect(batchCopyBtn).toBeVisible();
    await batchCopyBtn.click();
    await expect(batchCopyBtn).toContainText(/已复制/);
    const copiedMarkdown = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedMarkdown).toContain(`${sharedTerm} 采用 SQLite WAL`);
    expect(copiedMarkdown).toContain(`${sharedTerm} 在跨文档引用和划线聚合中的作用域隔离原则`);

    const batchSendTrigger = page.locator('[data-testid="marginalia-batch-send-trigger"]').first();
    await expect(batchSendTrigger).toBeVisible();
    await batchSendTrigger.click();
    const batchSendMenu = page.locator('[role="menu"]').first();
    await expect(batchSendMenu).toBeVisible();
    expect(await batchSendMenu.getByRole("menuitem").count()).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(batchSendMenu).toBeHidden();

    // G4 quiet contextual resurfacing: the noisy bottom status bar, contextual badge and floating AI
    // ball are retired; semantic related documents now live in the Inspector Relations tab only.
    await expect(page.getByTestId("document-status-bar")).toHaveCount(0);
    await expect(page.locator('[data-testid="doc-contextual-related-badge"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="document-contextual-ai-btn"]')).toHaveCount(0);

    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    const inspectorAside = page
      .locator("aside")
      .filter({ has: page.getByRole("button", { name: "关闭检查器" }) });
    await expect(inspectorAside).toBeVisible();
    await inspectorAside.getByRole("tab", { name: /^关系/ }).click();
    await expect(inspectorAside.getByText("相关笔记（关键词与双链关联）")).toBeVisible();
    await expect(inspectorAside.getByText(doc2Title).first()).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "关闭检查器" }).click();

    // 2. G2B Global Highlights Feed + G2A one-click ContextPack export from the selection
    await page.goto("/library");
    await expect(page.locator('[data-testid="library-surface-highlights"]')).toBeVisible();
    await page.locator('[data-testid="library-surface-highlights"]').click();
    await expect(page.locator('[data-testid="library-highlights-feed"]')).toBeVisible();

    const feedSearch = page.locator('[data-testid="highlights-feed-search"]');
    await feedSearch.fill(sharedTerm);

    const card1 = page.locator(`[data-testid="highlight-feed-card-${hl1Id}"]`);
    const card2 = page.locator(`[data-testid="highlight-feed-card-${hl2Id}"]`);
    await expect(card1).toBeVisible();
    await expect(card2).toBeVisible();

    await card1.getByRole("checkbox").click();
    await card2.getByRole("checkbox").click();

    // Selected highlights pack straight into an external-AI ContextPack export (no API key, no
    // built-in chat shell): the server still enforces TokenScope on every referenced highlight.
    const bulkExportBtn = page.locator('[data-testid="highlights-bulk-export-context-pack-btn"]');
    await expect(bulkExportBtn).toBeVisible();
    const [exportRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/context-packs/render-adhoc") &&
          res.request().method() === "POST",
      ),
      bulkExportBtn.click(),
    ]);
    expect(exportRes.status(), await exportRes.text()).toBe(200);
    const exportPayload = exportRes.request().postDataJSON() as {
      readonly entityRefs?: ReadonlyArray<{ readonly entityType: string; readonly entityId: string }>;
    };
    const exportedCommentIds = (exportPayload.entityRefs ?? [])
      .filter((ref) => ref.entityType === "entity_comment")
      .map((ref) => ref.entityId);
    expect(exportedCommentIds).toEqual(expect.arrayContaining([hl1Id, hl2Id]));

    const exportScope = page.locator('[data-testid="context-pack-export-scope"]');
    await expect(exportScope).toBeVisible();
    await expect(exportScope).toContainText(/高亮|highlight/i);
    const exportMarkdownPane = page.locator('[data-testid="context-pack-export-markdown"]');
    await expect(exportMarkdownPane).toContainText(sharedTerm);
    await expect(exportMarkdownPane).toContainText(doc1Title);
    await expect(page.locator('[data-testid="context-pack-export-token-readout"]')).toContainText("/");
    await expect(page.locator('[data-testid="context-pack-export-counting-mode"]')).toContainText(
      /BPE|估算/,
    );

    // Download stays available and exports the identical markdown payload.
    await expect(page.locator('[data-testid="context-pack-export-download-btn"]')).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="context-pack-export-preview"]')).toBeHidden();

    await expect(page.getByText(doc1Title).first()).toBeVisible();
    await expect(page.getByText(sharedTerm).first()).toBeVisible();
  });

  test("G5A transparent context packs, G5B rollbackable library health audit, G3 voice starter, and G6B quick capture", async ({
    page,
    request,
    seeder,
    baseURL,
  }) => {
    const suffix = uniqueSuffix("uniprim2");
    const dupUrl = `https://example.org/inkade-health-${suffix}`;
    const originalPrimaryMd = `# 重复剪藏主本-${suffix}\n\n原始内容保持完整。`;
    const originalSecondaryMd = `重复剪藏副本补充段落-${suffix}。`;

    const dup1 = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "clip",
      title: `重复剪藏主本-${suffix}`,
      sourceUrl: `${dupUrl}?utm_source=feed`,
      contentMarkdown: originalPrimaryMd,
      tags: [`health-${suffix}`],
    });
    const dup1Id = dup1.id;

    const dup2 = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "clip",
      title: `重复剪藏副本-${suffix}`,
      sourceUrl: dupUrl,
      contentMarkdown: originalSecondaryMd,
      tags: [`health-${suffix}`],
    });
    const dup2Id = dup2.id;

    const packRes = await apiJson<{ pack: { id: string; name: string; slug: string } }>(
      request,
      "POST",
      "/api/v1/context-packs",
      {
        data: {
          name: `透明预算包-${suffix}`,
          description: "验证预算进度条与逐文档拆解",
          rules: {
            pinnedEntities: [{ entityType: "document", entityId: dup1Id }],
            excludeSystem: true,
          },
        },
      },
    );
    expect(packRes.status).toBe(201);
    const packId = packRes.body.pack.id;
    seeder.onCleanup(async () => {
      await apiJson(request, "DELETE", `/api/v1/context-packs/${packId}`);
    });

    // 1. G5A Transparent Context Pack budget meter & per-doc breakdown updates with pinned docs
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/integrations");
    const expandContextPacks = async () => {
      const disclosure = page.locator('[data-setting-id="integrations-context-packs"]');
      const toggle = disclosure.locator("button[aria-expanded]").first();
      await expect(toggle).toBeVisible();
      if ((await toggle.getAttribute("aria-expanded")) !== "true") {
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
      }
    };
    await expandContextPacks();
    const packBtn = page.getByRole("button", { name: new RegExp(`透明预算包-${suffix}`) });
    await expect(packBtn).toBeVisible();
    await packBtn.click();

    await expect(page.locator('[data-testid="context-pack-preview"]')).toBeVisible();
    const budgetMeter = page.locator('[data-testid="context-pack-budget-meter"]');
    const breakdownList = page.locator('[data-testid="context-pack-breakdown-list"]');
    await expect(budgetMeter).toBeVisible();
    await expect(breakdownList).toBeVisible();
    await expect(breakdownList).toContainText(`重复剪藏主本-${suffix}`);
    await expect(budgetMeter).toContainText(/\d+%/);

    // Pin a second document and verify rendered breakdown reflects the added doc
    const patchPackRes = await apiJson(request, "PATCH", `/api/v1/context-packs/${packId}`, {
      data: {
        rules: {
          pinnedEntities: [
            { entityType: "document", entityId: dup1Id },
            { entityType: "document", entityId: dup2Id },
          ],
          excludeSystem: true,
        },
      },
    });
    expect(patchPackRes.status).toBe(200);
    await page.reload();
    await expandContextPacks();
    await page.getByRole("button", { name: new RegExp(`透明预算包-${suffix}`) }).click();
    await expect(breakdownList).toContainText(`重复剪藏主本-${suffix}`);
    await expect(breakdownList).toContainText(`重复剪藏副本-${suffix}`);

    // 2. G5B On-Demand Rollbackable Library Health Audit: prove Apply mutates, then Undo restores
    await page.goto("/library");
    const healthButton = page.locator('[data-testid="library-header-health-audit"]');
    await expect(healthButton).toBeVisible();
    await healthButton.click();

    const auditDrawer = page.locator('[data-testid="library-health-audit-drawer"]');
    await expect(auditDrawer).toBeVisible();

    const dupCard = auditDrawer
      .locator('[data-testid="health-finding-duplicate_docs"]')
      .filter({ hasText: `重复剪藏主本-${suffix}` })
      .first();
    await expect(dupCard).toBeVisible({ timeout: 10_000 });
    await dupCard.locator('[data-testid="health-apply-duplicate_docs"]').click();
    const healthConfirmDialog = page.getByRole("alertdialog");
    await expect(healthConfirmDialog).toBeVisible();
    await healthConfirmDialog.getByRole("button", { name: "合并去重" }).click();
    await expect(healthConfirmDialog).toHaveCount(0);

    const undoBtn = auditDrawer.locator('[data-testid="health-audit-undo-btn"]');
    await expect(undoBtn).toBeVisible({ timeout: 10_000 });

    // Assert Apply genuinely mutated primary/duplicate docs before clicking Undo
    const dup1AfterApply = await apiJson<{ document: { contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${dup1Id}`,
    );
    const dup2AfterApply = await apiJson<{
      document: { contentMarkdown: string; triage?: { archived?: boolean } | null };
    }>(request, "GET", `/api/v1/documents/${dup2Id}`);
    expect(dup1AfterApply.status).toBe(200);
    expect(dup2AfterApply.status).toBe(200);
    expect(dup1AfterApply.body.document.contentMarkdown).toContain(originalSecondaryMd);
    expect(dup2AfterApply.body.document.triage?.archived).toBe(true);
    expect(dup2AfterApply.body.document.contentMarkdown).toContain(`[[重复剪藏主本-${suffix}]]`);

    await undoBtn.click();
    await expect(undoBtn).toHaveCount(0, { timeout: 10_000 });

    const docAfterUndo = await apiJson<{ document: { contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${dup1Id}`,
    );
    const dup2AfterUndo = await apiJson<{
      document: { contentMarkdown: string; triage?: { archived?: boolean } | null };
    }>(request, "GET", `/api/v1/documents/${dup2Id}`);
    expect(docAfterUndo.status).toBe(200);
    expect(docAfterUndo.body.document.contentMarkdown).toBe(originalPrimaryMd);
    expect(dup2AfterUndo.status).toBe(200);
    expect(dup2AfterUndo.body.document.contentMarkdown).toBe(originalSecondaryMd);

    // 3. G3 New Doc Voice Starter Strip
    await page.goto("/docs/new");
    const voiceStarter = page.locator('[data-testid="starter-voice-capture"]');
    await expect(voiceStarter).toBeVisible();
    await voiceStarter.click();
    await expect(page.locator('[data-testid="voice-capture-bar"]')).toBeVisible();
    await expect(page.locator('[data-testid="voice-start-recording-btn"]')).toBeVisible();
    await expect(page.locator('[data-testid="voice-language-toggle"]')).toBeVisible();
    await expect(page.locator('[data-testid="voice-merge-mode-toggle"]')).toBeVisible();

    // 4. G6B Standalone Chromeless Quick Capture Shell: voice toggle + real capture submit & persistence
    const qcToken = await seeder.createToken({
      name: `qc-shell-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const targetServerUrl = baseURL ?? "http://127.0.0.1:3457";
    await page.evaluate(
      ({ url, tok }) => {
        window.localStorage.setItem("inkade:desktop:serverUrl", url);
        window.localStorage.setItem("inkade:desktop:token", tok);
        window.localStorage.setItem("inkade:desktop:spaceId", "spc_inbox");
      },
      { url: targetServerUrl, tok: qcToken.rawToken },
    );

    await page.goto("/quick-capture?chromeless=1");
    const qcComposer = page.locator('[data-testid="quick-capture-page-composer"]');
    await expect(qcComposer).toBeVisible();
    const qcVoiceToggle = page.locator('[data-testid="quick-capture-page-voice-toggle"]');
    await expect(qcVoiceToggle).toBeVisible();
    await qcVoiceToggle.click();
    await expect(page.locator('[data-testid="voice-capture-bar"]')).toBeVisible();
    await qcVoiceToggle.click();
    await expect(page.locator('[data-testid="voice-capture-bar"]')).toHaveCount(0);

    const captureText = `无边框快记落库验证-${suffix}`;
    const qcEditor = qcComposer.locator(".ProseMirror");
    await expect(qcEditor).toBeVisible();
    await qcEditor.click();
    await page.keyboard.insertText(captureText);

    const qcSubmitBtn = page.locator('button[type="submit"]').first();
    await expect(qcSubmitBtn).toBeEnabled();
    const [qcCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          (res.url().endsWith("/api/v1/documents") || res.url().endsWith("/api/v1/sync/push")) &&
          res.request().method() === "POST",
      ),
      qcSubmitBtn.click(),
    ]);
    expect([200, 201], await qcCreateRes.text()).toContain(qcCreateRes.status());

    let persistedId: string | null = null;
    await expect
      .poll(async () => {
        const listRes = await apiJson<{
          readonly documents: ReadonlyArray<{ readonly id: string; readonly title: string }>;
        }>(request, "GET", "/api/v1/documents?limit=100");
        if (listRes.status !== 200) return false;
        const match = listRes.body.documents.find((d) => d.title.includes(captureText));
        if (match) persistedId = match.id;
        return Boolean(match);
      })
      .toBe(true);

    expect(persistedId).toBeTruthy();
    seeder.trackDocument(persistedId!);
    const qcDocRes = await apiJson<{
      readonly document: { readonly id: string; readonly contentMarkdown: string };
    }>(request, "GET", `/api/v1/documents/${encodeURIComponent(persistedId!)}`);
    expect(qcDocRes.status).toBe(200);
    expect(qcDocRes.body.document.contentMarkdown).toContain(captureText);
  });
});
