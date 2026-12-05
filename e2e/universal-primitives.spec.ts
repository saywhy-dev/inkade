import {
  apiJson,
  expect,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

test.describe("Universal Knowledge Primitives (G1-G6) E2E", () => {
  test("G1 batch marginalia, G2A/G2B global highlights & strict-grounded Ask, and G4 quiet contextual resurfacing", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("uniprim1");
    const sharedTerm = `HeliosVectorSync${suffix}`;
    const doc1Title = `分布式增量索引笔记-${suffix}`;
    const doc2Title = `本地优先同步架构参考-${suffix}`;

    const doc1Res = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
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
        },
      },
    );
    expect(doc1Res.status).toBe(201);
    const doc1Id = doc1Res.body.document.id;

    const doc2Res = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: doc2Title,
          contentMarkdown: [
            `# ${doc2Title}`,
            "",
            `关于 ${sharedTerm} 的对照分析：与 CRDT 及本地优先检索索引的协同设计。`,
          ].join("\n"),
          tags: ["primitives", `topic-${suffix}`],
        },
      },
    );
    expect(doc2Res.status).toBe(201);

    const hl1Res = await apiJson<{ highlight: { id: string } }>(
      request,
      "POST",
      `/api/v1/documents/${doc1Id}/highlights`,
      {
        data: {
          quote: `${sharedTerm} 采用 SQLite WAL 与本地增量同步队列`,
          noteMarkdown: "补充断网恢复测试边界",
          color: "amber",
        },
      },
    );
    expect(hl1Res.status).toBe(201);
    const hl1Id = hl1Res.body.highlight.id;

    const hl2Res = await apiJson<{ highlight: { id: string } }>(
      request,
      "POST",
      `/api/v1/documents/${doc1Id}/highlights`,
      {
        data: {
          quote: `${sharedTerm} 在跨文档引用和划线聚合中的作用域隔离原则`,
          noteMarkdown: "确认只读 token fail-closed",
          color: "blue",
        },
      },
    );
    expect(hl2Res.status).toBe(201);
    const hl2Id = hl2Res.body.highlight.id;

    // 1. G1 Batch Marginalia + G4 Quiet Contextual Resurfacing on Document Detail
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${doc1Id}`);

    const selectHl1 = page.locator(`[data-testid="marginalia-select-${hl1Id}"]`).first();
    const selectHl2 = page.locator(`[data-testid="marginalia-select-${hl2Id}"]`).first();
    await expect(selectHl1).toBeVisible();
    await expect(selectHl2).toBeVisible();
    await selectHl1.click();
    await selectHl2.click();

    await expect(page.locator('[data-testid="marginalia-batch-bar"]').first()).toBeVisible();
    await expect(page.locator('[data-testid="marginalia-batch-copy-btn"]').first()).toBeVisible();
    await expect(page.locator('[data-testid="marginalia-batch-send-trigger"]').first()).toBeVisible();

    // G4 quiet badge in status bar (zero extra bottom bar)
    const contextualBadge = page.locator('[data-testid="doc-contextual-related-badge"]');
    await expect(contextualBadge).toBeVisible({ timeout: 10_000 });
    await contextualBadge.click();
    const contextualPopover = page.locator('[data-testid="doc-contextual-related-popover"]');
    await expect(contextualPopover).toBeVisible();
    await expect(contextualPopover).toContainText(doc2Title);
    await page.keyboard.press("Escape");

    // 2. G2B Global Highlights Feed + G2A Strict-Grounded Ask Prefill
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

    const bulkAskBtn = page.locator('[data-testid="highlights-bulk-ask-btn"]');
    await expect(bulkAskBtn).toBeVisible();
    await bulkAskBtn.click();

    await expect(page.locator('[data-testid="ask-strict-grounded-switch"]')).toBeVisible();
    await expect(page.locator('[data-testid="ask-depth-control"]')).toBeVisible();
    await expect(page.locator('[data-testid="ask-highlight-scope-badge"]')).toBeVisible();
    await expect(page.locator('[data-testid="ask-synthesis-templates"]')).toBeVisible();
  });

  test("G5A transparent context packs, G5B rollbackable library health audit, G3 voice starter, and G6B quick capture", async ({
    page,
    request,
  }) => {
    const suffix = uniqueSuffix("uniprim2");
    const dupUrl = `https://example.org/inkade-health-${suffix}`;
    const originalPrimaryMd = `# 重复剪藏主本-${suffix}\n\n原始内容保持完整。`;
    const originalSecondaryMd = `重复剪藏副本补充段落-${suffix}。`;

    const dup1Res = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "clip",
          title: `重复剪藏主本-${suffix}`,
          sourceUrl: `${dupUrl}?utm_source=feed`,
          contentMarkdown: originalPrimaryMd,
          tags: [`health-${suffix}`],
        },
      },
    );
    expect(dup1Res.status).toBe(201);
    const dup1Id = dup1Res.body.document.id;

    const dup2Res = await apiJson<{ document: { id: string } }>(
      request,
      "POST",
      "/api/v1/documents",
      {
        data: {
          spaceId: "spc_research",
          kind: "clip",
          title: `重复剪藏副本-${suffix}`,
          sourceUrl: dupUrl,
          contentMarkdown: originalSecondaryMd,
          tags: [`health-${suffix}`],
        },
      },
    );
    expect(dup2Res.status).toBe(201);

    const packRes = await apiJson<{ pack: { id: string; name: string; slug: string } }>(
      request,
      "POST",
      "/api/v1/context-packs",
      {
        data: {
          name: `透明预算包-${suffix}`,
          description: "验证预算进度条与逐文档拆解",
          rules: {
            pinnedDocIds: [dup1Id],
            excludeSystem: true,
          },
        },
      },
    );
    expect(packRes.status).toBe(201);

    // 1. G5A Transparent Context Pack budget meter & per-doc breakdown
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/connect");
    const packBtn = page.getByRole("button", { name: new RegExp(`透明预算包-${suffix}`) });
    await expect(packBtn).toBeVisible();
    await packBtn.click();

    await expect(page.locator('[data-testid="context-pack-preview"]')).toBeVisible();
    await expect(page.locator('[data-testid="context-pack-budget-meter"]')).toBeVisible();
    await expect(page.locator('[data-testid="context-pack-breakdown-list"]')).toBeVisible();

    // 2. G5B On-Demand Rollbackable Library Health Audit
    await page.goto("/library");
    await page.locator('[data-testid="library-header"]').getByRole("button", { name: "更多操作" }).click();
    const healthMenu = page.locator('[data-testid="library-menu-health-audit"]');
    await expect(healthMenu).toBeVisible();
    await healthMenu.click();

    const auditDrawer = page.locator('[data-testid="library-health-audit-drawer"]');
    await expect(auditDrawer).toBeVisible();

    const dupCard = auditDrawer
      .locator('[data-testid="health-finding-duplicate_docs"]')
      .filter({ hasText: `重复剪藏主本-${suffix}` })
      .first();
    await expect(dupCard).toBeVisible({ timeout: 10_000 });
    await dupCard.locator('[data-testid="health-apply-duplicate_docs"]').click();

    const undoBtn = auditDrawer.locator('[data-testid="health-audit-undo-btn"]');
    await expect(undoBtn).toBeVisible({ timeout: 10_000 });
    await undoBtn.click();
    await expect(undoBtn).toHaveCount(0, { timeout: 10_000 });

    const docAfterUndo = await apiJson<{ document: { contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${dup1Id}`,
    );
    expect(docAfterUndo.status).toBe(200);
    expect(docAfterUndo.body.document.contentMarkdown).toBe(originalPrimaryMd);

    // 3. G3 New Doc Voice Starter Strip
    await page.goto("/docs/new");
    const voiceStarter = page.locator('[data-testid="starter-voice-capture"]');
    await expect(voiceStarter).toBeVisible();
    await voiceStarter.click();
    await expect(page.locator('[data-testid="voice-capture-bar"]')).toBeVisible();
    await expect(page.locator('[data-testid="voice-start-recording-btn"]')).toBeVisible();
    await expect(page.locator('[data-testid="voice-language-toggle"]')).toBeVisible();
    await expect(page.locator('[data-testid="voice-merge-mode-toggle"]')).toBeVisible();

    // 4. G6B Standalone Chromeless Quick Capture Shell
    await page.goto("/quick-capture?chromeless=1");
    await expect(page.locator('[data-testid="quick-capture-page-composer"]')).toBeVisible();
    const qcVoiceToggle = page.locator('[data-testid="quick-capture-page-voice-toggle"]');
    await expect(qcVoiceToggle).toBeVisible();
    await qcVoiceToggle.click();
    await expect(page.locator('[data-testid="voice-capture-bar"]')).toBeVisible();
  });
});
