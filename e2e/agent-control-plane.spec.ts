import {
  apiJson,
  createPlaceholderTrashGeneration,
  expect,
  getTodayLocalDate,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { ensureAppearanceCustomizeOpen } from "./helpers/ui.ts";

test.describe("Phase 17-20: V3.5 Agent Control Plane, Motion & Governance", () => {
  test("1. Calm Daily Studio and authoritative Inbox/Inspector approval, undo, steering & conflict review", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("daily-v35");
    const today = getTodayLocalDate();

    // Ensure today's daily outline exists
    const dailyRes = await apiJson<{ document: { id: string } }>(
      request,
      "GET",
      `/api/v1/documents/daily/${today}`,
    );
    expect(dailyRes.status).toBe(200);
    const dailyDocId = dailyRes.body.document.id;

    // Seed an article to test @ mention pills inside AgentComposerPanel
    const refDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `架构上下文-${suffix}`,
      contentMarkdown: `# 架构上下文-${suffix}\n\n用于验证 @ 引用胶囊与派发预览。`,
    });

    // Seed waiting_input (with pendingApproval), running (same doc -> triggers ConflictRadarBanner),
    // failed, and completed bindings so AwaySummaryCard renders all categories cleanly.
    const approvalExpires = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const waitBinding = await seeder.createBinding({
      target: { entityType: "document", entityId: dailyDocId },
      adeKind: "paseo",
      externalThreadId: `ext-wait-${suffix}`,
      title: `同步主题令牌至移动端-${suffix}`,
      status: "waiting_input",
      pendingApproval: {
        id: `apr-${suffix}`,
        action: `写入主色板与间距令牌-${suffix}`,
        risk: "medium",
        diffPreview: {
          oldSnippet: "--surface-dim: #F2EFEA",
          newSnippet: "--surface-dim: #ECEAE4",
        },
        expiresAt: approvalExpires,
      },
    });
    const waitBindingId = waitBinding.id;

    const runExternalThreadId = `ext-run-${suffix}`;
    const runBinding = await seeder.createBinding({
      target: { entityType: "document", entityId: dailyDocId },
      adeKind: "bb",
      externalThreadId: runExternalThreadId,
      title: `校对流式排版动效-${suffix}`,
      status: "running",
      progressSteps: [
        {
          id: `stp1-${suffix}`,
          label: "扫描动效 Token 定义",
          status: "completed",
          durationMs: 180,
          sources: [{ label: "CSS", kind: "style" }],
        },
        {
          id: `stp2-${suffix}`,
          label: "核查滚动渐隐层次",
          status: "running",
          sources: [{ label: "TSX", kind: "code" }],
        },
      ],
    });
    const runBindingId = runBinding.id;
    const heartbeatPayload = {
      harnessName: "bb",
      adeKind: "bb",
      externalThreadId: runExternalThreadId,
      status: "online",
    };
    const hbRes = await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
      data: heartbeatPayload,
    });
    expect([200, 201]).toContain(hbRes.status);
    seeder.onCleanup(async () => {
      await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
        data: { ...heartbeatPayload, status: "offline" },
      });
    });

    await seeder.createBinding({
      target: { entityType: "document", entityId: refDoc.id },
      adeKind: "cindy",
      externalThreadId: `ext-fail-${suffix}`,
      title: `剪藏解析超时-${suffix}`,
      status: "failed",
      lastSummary: "网页抓取超时",
    });

    await seeder.createBinding({
      target: { entityType: "document", entityId: refDoc.id },
      adeKind: "bb",
      externalThreadId: `ext-done-${suffix}`,
      title: `摘要梳理完成-${suffix}`,
      status: "completed",
      lastSummary: "已完成结构化输出",
    });

    // Pre-seed last-visit timestamp to 2 hours ago before opening /daily
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await page.addInitScript((ts) => {
      try {
        window.localStorage.setItem("inkade:daily:last-visit-at", ts);
      } catch {
        // ignore
      }
    }, twoHoursAgo);

    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/daily");

    // 1) Calm V4 Today canvas: outline starts cleanly above fold; no ConflictRadar banner
    const dailyEditor = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(dailyEditor).toBeVisible();
    const dailyBox = await dailyEditor.boundingBox();
    expect(dailyBox).not.toBeNull();
    expect(dailyBox!.y).toBeLessThan(420);
    await expect(page.locator('[data-slot="conflict-radar-banner"]')).toHaveCount(0);

    // 2) Daily is a calm outline: the retired triage strip, approval card and composer must stay away.
    await expect(page.getByTestId("daily-quiet-triage-strip")).toHaveCount(0);
    await expect(page.locator('[data-slot="approval-card"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="agent-composer-panel"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="agent-steps-log"]')).toHaveCount(0);
    await page.getByTestId("daily-header").getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "展开 / 收起今日焦点面板" }).click();
    const focusRail = page.getByTestId("daily-focus-rail");
    await expect(focusRail).toBeVisible();
    await expect(focusRail.locator('[data-slot="approval-card"]')).toHaveCount(0);
    await expect(focusRail.locator('[data-slot="agent-steps-log"]')).toHaveCount(0);

    // 3) Approval + undo now live in the authoritative Unified Inbox.
    await page.goto("/inbox");
    const approvalQueueRow = page
      .locator('button[data-inbox-kind="blocking_question"]', { hasText: `写入主色板与间距令牌-${suffix}` })
      .first();
    await expect(approvalQueueRow).toBeVisible();
    await approvalQueueRow.click();

    const approvalCard = page.locator('[data-slot="approval-card"]').first();
    await expect(approvalCard).toBeVisible();
    await expect(approvalCard).toContainText(`写入主色板与间距令牌-${suffix}`);
    const [approveRes] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes(`/api/v1/thread-bindings/${waitBindingId}/approve`) &&
          r.request().method() === "POST",
      ),
      approvalCard.getByRole("button", { name: /批准/ }).click(),
    ]);
    expect(approveRes.status(), await approveRes.text()).toBe(200);
    await expect(approvalCard).toContainText("已批准并继续执行");
    const [undoRes] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes(`/api/v1/thread-bindings/${waitBindingId}/undo-approval`) &&
          r.request().method() === "POST",
      ),
      approvalCard.getByRole("button", { name: "撤销" }).click(),
    ]);
    expect(undoRes.status(), await undoRes.text()).toBe(200);
    await expect(approvalCard.getByRole("button", { name: /批准/ })).toBeVisible();
    const restoredApproval = await apiJson<{
      binding: { status: string; pendingApproval: { decision: string | null } | null };
    }>(request, "GET", `/api/v1/thread-bindings/${waitBindingId}`);
    expect(restoredApproval.status).toBe(200);
    expect(restoredApproval.body.binding.status).toBe("waiting_input");
    expect(restoredApproval.body.binding.pendingApproval?.decision ?? null).toBeNull();

    // Failed runs live in the dedicated System bucket, not the human triage river.
    await page.goto("/inbox");
    await page.getByTestId("inbox-pill-tab-system").click();
    const failedQueueRow = page
      .locator('button[data-inbox-kind="failed"]', { hasText: `剪藏解析超时-${suffix}` })
      .first();
    await expect(failedQueueRow).toBeVisible();

    // 4) Conflict Radar lives in Inbox System tab; live progress steps & Agent Steering belong in Document Inspector.
    const conflictRow = page
      .locator(`button[data-inbox-kind="conflict"][data-inbox-row-id^="cfl:document:${dailyDocId}"]`)
      .first();
    await expect(conflictRow).toBeVisible();
    await conflictRow.click();
    await expect(page.locator('[data-slot="conflict-radar-banner"]').first()).toBeVisible();
    await expect(page.getByText("同一文档").first()).toBeVisible();

    await page.goto("/daily");
    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    await page.locator('[data-inspector-tab="activity"]').click();
    const capsule = page.getByTestId(`live-session-capsule-${runBindingId}`);
    await expect(capsule).toBeVisible();
    const stepsLog = capsule.locator('[data-slot="agent-steps-log"]').first();
    await expect(stepsLog).toBeVisible();
    await expect(stepsLog).toContainText("扫描动效 Token 定义");
    const steerInput = capsule.getByPlaceholder("发送引导指令给运行中的 Agent…");
    await expect(steerInput).toBeVisible();
    await steerInput.fill(`优先验证微脉冲降级-${suffix}`);
    const [steerRes] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes(`/api/v1/thread-bindings/${runBindingId}/steer`) &&
          r.request().method() === "POST",
      ),
      capsule.getByRole("button", { name: "发送" }).click(),
    ]);
    expect(steerRes.status(), await steerRes.text()).toBe(200);
    await expect(page.getByText("引导指令已加入队列").first()).toBeVisible();
    const persistedSteering = await apiJson<{
      binding: { steeringQueue: ReadonlyArray<{ text: string }> };
    }>(request, "GET", `/api/v1/thread-bindings/${runBindingId}`);
    expect(persistedSteering.status).toBe(200);
    expect(persistedSteering.body.binding.steeringQueue.some((n) =>
      n.text.includes(`优先验证微脉冲降级-${suffix}`),
    )).toBe(true);

    // Verify seeded wait binding exists cleanly; seeder deletes all bindings automatically in finally
    expect(waitBindingId).toMatch(/^bnd_/);
  });

  test("2. Inbox Conflict Triage & Cross-Document Review Center (J/K/Y/N/Z)", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("review-threads");

    // Create scoped agent token to produce genuine agent-authored revisions (`unreadAgentUpdate = true`)
    const tokenCreated = await seeder.createToken({
      name: `Agent Review Bot-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const agentSecret = tokenCreated.rawToken;

    const doc = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_research",
      kind: "article",
      title: `跨文档审阅样本-${suffix}`,
      contentMarkdown: `# 审阅标题\n\n原始段落一 alpha。\n\n原始段落二 beta。`,
    });
    const docId = doc.id;

    // Agent updates doc producing v2 + unreadAgentUpdate: true
    const patchRes = await apiJson<{ document: { version: number; unreadAgentUpdate: boolean } }>(
      request,
      "PATCH",
      `/api/v1/documents/${docId}`,
      {
        token: agentSecret,
        data: {
          contentMarkdown: `# 审阅标题\n\nAgent 建议段落一 alpha-updated。\n\nAgent 建议段落二 beta-updated。`,
          baseVersion: doc.version,
          changeSummary: `Agent 优化表述-${suffix}`,
        },
      },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.document.unreadAgentUpdate).toBe(true);

    // Seed two active bindings on the same document so Inbox System Conflict Radar displays conflict
    await seeder.createBinding({
      target: { entityType: "document", entityId: docId },
      adeKind: "bb",
      externalThreadId: `conflict-1-${suffix}`,
      title: `并发线程 A-${suffix}`,
      status: "running",
    });
    await seeder.createBinding({
      target: { entityType: "document", entityId: docId },
      adeKind: "paseo",
      externalThreadId: `conflict-2-${suffix}`,
      title: `并发线程 B-${suffix}`,
      status: "waiting_input",
    });

    await page.setViewportSize({ width: 1440, height: 920 });

    // Opening the document must NOT silently clear unreadAgentUpdate after a delay.
    await page.goto(`/docs/${docId}`);
    const quietUpdateBanner = page.locator('[data-slot="document-quiet-update-banner"]');
    await expect(quietUpdateBanner).toBeVisible();
    await page.evaluate(
      () => new Promise<void>((resolve) => { window.setTimeout(resolve, 1900); }),
    );
    await expect(quietUpdateBanner).toBeVisible();
    const stillUnread = await apiJson<{ document: { unreadAgentUpdate: boolean } }>(
      request,
      "GET",
      `/api/v1/documents/${docId}`,
    );
    expect(stillUnread.status).toBe(200);
    expect(stillUnread.body.document.unreadAgentUpdate).toBe(true);

    // Topbar no longer shows loud capsule; Inbox badge calmly surfaces unread exceptions in sidebar
    await page.goto("/inbox");
    await expect(page.locator('[data-slot="topbar-quiet-activity-pill"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="review-center-dialog"]')).toHaveCount(0);
    await expect(
      page.locator('aside[data-slot="app-sidebar"] nav a[href="/inbox"]'),
    ).toContainText(/\d+/);

    await page.getByTestId("inbox-pill-tab-system").click();
    const conflictRow = page
      .locator(`button[data-inbox-kind="conflict"][data-inbox-row-id^="cfl:document:${docId}"]`)
      .first();
    await expect(conflictRow).toBeVisible();
    await conflictRow.click();
    await expect(page.locator('[data-slot="conflict-radar-banner"]')).toBeVisible();
    await expect(page.getByText(`跨文档审阅样本-${suffix}`).first()).toBeVisible();
    await page.getByTestId("inbox-conflict-open-diff-btn").click();
    await expect(page).toHaveURL(new RegExp(`/docs/${docId}`));
    await expect(page.locator('[data-slot="document-history-review"]')).toBeVisible();

    // Inspect unread agent changes calmly in Inbox -> Digest tab (single-key diff + Mark Read & Next)
    await page.goto("/inbox?tab=digest");
    const digestRow = page
      .locator('button[data-inbox-kind="digest"]', { hasText: `跨文档审阅样本-${suffix}` })
      .first();
    await expect(digestRow).toBeVisible();
    await digestRow.click();

    const inlineDiff = page.locator('[data-slot="inline-track-changes-viewer"]');
    await expect(inlineDiff).toBeVisible();
    await inlineDiff.click();
    await page.keyboard.press("y");
    await page.keyboard.press("z");
    await page.keyboard.press("n");
    const [markReadRes] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes(`/api/v1/documents/${docId}/read-agent-update`) &&
          r.request().method() === "POST",
      ),
      page.getByRole("button", { name: "标为已阅并继续" }).click(),
    ]);
    expect(markReadRes.status(), await markReadRes.text()).toBe(200);

    await page.goto(`/docs/${docId}`);
    await expect(page.locator('[data-slot="document-quiet-update-banner"]')).toHaveCount(0);
    const explicitlyRead = await apiJson<{ document: { unreadAgentUpdate: boolean } }>(
      request,
      "GET",
      `/api/v1/documents/${docId}`,
    );
    expect(explicitlyRead.status).toBe(200);
    expect(explicitlyRead.body.document.unreadAgentUpdate).toBe(false);
  });

  test("3. Settings Governance: Typeset & Motion persistence, BucketMeter, AutonomyDial, AgentLedgerRow rollback & explicit token revoke", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("gov-v35");

    // Seed an article with multiple revisions by a write token so AgentLedgerRow shows v1->v2 and v2->v3 cascade
    const tokCreated = await seeder.createToken({
      name: `Governance Token-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const tokenSecret = tokCreated.rawToken;
    const tokenId = tokCreated.token.id;

    const doc = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_research",
      kind: "article",
      title: `可逆账本演示文档-${suffix}`,
      contentMarkdown: `# 初始版本 v1\n\n第一版基础段落。`,
    });
    const docId = doc.id;

    const p2 = await apiJson<{ document: { version: number } }>(
      request,
      "PATCH",
      `/api/v1/documents/${docId}`,
      {
        token: tokenSecret,
        data: {
          contentMarkdown: `# 修订版本 v2\n\n新增中间件结构定义。`,
          baseVersion: doc.version,
          changeSummary: `v2 结构定义-${suffix}`,
        },
      },
    );
    expect(p2.status).toBe(200);

    const p3 = await apiJson<{ document: { version: number } }>(
      request,
      "PATCH",
      `/api/v1/documents/${docId}`,
      {
        token: tokenSecret,
        data: {
          contentMarkdown: `# 修订版本 v3\n\n补充多端同步与配额规则。`,
          baseVersion: p2.body.document.version,
          changeSummary: `v3 同步规则-${suffix}`,
        },
      },
    );
    expect(p3.status).toBe(200);

    // Also confirm server rejects hard delete when token has denyHardDelete: true
    const delCheck = await apiJson<{ error?: { code: string } }>(
      request,
      "DELETE",
      `/api/v1/documents/${docId}?hard=true&expectedTrashGeneration=${createPlaceholderTrashGeneration()}`,
      { token: tokenSecret },
    );
    expect(delCheck.status).toBe(403);

    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/settings\/workspace/);

    // 1) Typeset & Motion persistence across the split personal sections
    await expect(page.locator('[data-slot="settings-workspace-status"]')).toBeVisible();

    await page.goto("/settings/appearance");
    await ensureAppearanceCustomizeOpen(page);
    await page.getByRole("combobox", { name: "正文节奏" }).click();
    await page.getByRole("option", { name: "宽松", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-typeset", "relaxed");

    await page.goto("/settings/behavior");
    await page.getByRole("combobox", { name: "动画节奏与静默微脉冲" }).click();
    await page.getByRole("option", { name: "减弱动效（保留微脉冲）", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-motion", "reduced-pulse");

    await page.goto("/settings/appearance");
    await expect(page.locator("html")).toHaveAttribute("data-typeset", "relaxed");
    await page.goto("/settings/behavior");
    await expect(page.locator("html")).toHaveAttribute("data-motion", "reduced-pulse");

    // Reset motion profile back to comfort
    await page.getByRole("combobox", { name: "动画节奏与静默微脉冲" }).click();
    await page.getByRole("option", { name: "舒适动效", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-motion", "comfort");

    // 2) BucketMeter in Storage & Data
    const settingsNav = page.locator('aside[aria-label="设置导航"]');
    await page.goto("/settings/workspace");
    await settingsNav.getByRole("link", { name: "存储与导入导出" }).click();
    await expect(page).toHaveURL(/\/settings\/storage-data/);
    const bucketMeter = page.locator('[data-slot="bucket-meter"]').first();
    await expect(bucketMeter).toBeVisible();
    await expect(bucketMeter.locator('[data-slot="bucket-meter-track"]')).toBeVisible();

    // 3) AutonomyDial lives on /settings/integrations; /settings/tokens-scope links straight to it.
    await settingsNav.getByRole("link", { name: "令牌与作用域" }).click();
    await expect(page).toHaveURL(/\/settings\/tokens-scope/);
    await page.getByRole("button", { name: "前往自主权与护栏" }).click();
    await expect(page).toHaveURL(/\/settings\/integrations/);
    const autonomyDial = page.locator('[data-slot="autonomy-dial"]').first();
    await expect(autonomyDial).toBeVisible();
    await expect(autonomyDial.locator('[data-slot="autonomy-dial-server-lock"]')).toBeVisible();
    await autonomyDial.locator('[data-autonomy-stop="sandbox_only"]').click();
    await expect(autonomyDial).toHaveAttribute("data-mode", "sandbox_only");

    // 4) AgentLedgerRow cascade hover + revision rollback
    await settingsNav.getByRole("link", { name: "安全与审计" }).click();
    await expect(page).toHaveURL(/\/settings\/security-audit/);
    const ledgerTimeline = page.locator('[data-slot="audit-ledger-timeline"]');
    await expect(ledgerTimeline).toBeVisible();
    const docRows = ledgerTimeline
      .locator('[data-slot="agent-ledger-row"][data-reversible="true"]')
      .filter({ hasText: `可逆账本演示文档-${suffix}` });
    const updateRows = docRows.filter({
      has: page.locator('[data-slot="agent-ledger-rollback"]'),
    });
    // Expect 2 reversible update rows (newest first: index 0 is v2->v3, index 1 is v1->v2)
    await expect(updateRows.nth(1)).toBeVisible();
    const earlierRollbackBtn = updateRows.nth(1).locator('[data-slot="agent-ledger-rollback"]');
    await earlierRollbackBtn.hover();
    await expect(updateRows.nth(0).locator('[data-slot="agent-ledger-cascade-badge"]')).toBeVisible();
    const [rollbackRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/audit-logs/") && r.url().includes("/rollback")),
      earlierRollbackBtn.click(),
    ]);
    expect(rollbackRes.status(), await rollbackRes.text()).toBe(200);

    // Verify document content reverted to v1
    const restoredDoc = await apiJson<{ document: { contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${docId}`,
    );
    expect(restoredDoc.body.document.contentMarkdown).toContain("初始版本 v1");

    // 5) Token revocation in the merged Tokens & Scope page: row `⋯` menu -> explicit confirm dialog
    await settingsNav.getByRole("link", { name: "令牌与作用域" }).click();
    await expect(page).toHaveURL(/\/settings\/tokens-scope/);
    // The innermost container holding both the token name and its inline `⋯` menu is the row itself
    const tokenRow = page
      .locator("div")
      .filter({ has: page.getByText(`Governance Token-${suffix}`, { exact: true }) })
      .filter({ has: page.locator('button[aria-label="更多操作"]') })
      .last();
    await expect(tokenRow).toBeVisible();
    await tokenRow.locator('button[aria-label="更多操作"]').first().click();
    await page.getByRole("menuitem", { name: "吊销" }).click();

    const confirmDialog = page.getByRole("alertdialog");
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText(`确认吊销令牌「Governance Token-${suffix}」？`);
    // Fail-closed: the token stays usable until the destructive confirmation is accepted
    const beforeConfirm = await apiJson<{
      tokens: Array<{ id: string; revokedAt: string | null }>;
    }>(request, "GET", "/api/v1/tokens");
    expect(beforeConfirm.body.tokens.find((t) => t.id === tokenId)?.revokedAt).toBeNull();
    // Cancelling keeps the token alive
    await confirmDialog.getByRole("button", { name: "取消" }).click();
    await expect(confirmDialog).toHaveCount(0);
    const afterCancel = await apiJson<{
      tokens: Array<{ id: string; revokedAt: string | null }>;
    }>(request, "GET", "/api/v1/tokens");
    expect(afterCancel.body.tokens.find((t) => t.id === tokenId)?.revokedAt).toBeNull();

    // Explicit confirmation performs the real server-side revocation
    await tokenRow.locator('button[aria-label="更多操作"]').first().click();
    await page.getByRole("menuitem", { name: "吊销" }).click();
    const [revokeRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/v1/tokens/${tokenId}/revoke`)),
      page.getByRole("alertdialog").getByRole("button", { name: "确认吊销" }).click(),
    ]);
    expect(revokeRes.status()).toBe(200);
    const afterRevoke = await apiJson<{
      tokens: Array<{ id: string; revokedAt: string | null }>;
    }>(request, "GET", "/api/v1/tokens");
    expect(afterRevoke.body.tokens.find((t) => t.id === tokenId)?.revokedAt).not.toBeNull();
    // The revoked row drops its `⋯` menu and surfaces the revoked badge
    const revokedRow = page
      .locator("div")
      .filter({ has: page.getByText(`Governance Token-${suffix}`, { exact: true }) })
      .filter({ hasText: "已吊销" })
      .last();
    await expect(revokedRow.getByText("已吊销")).toBeVisible();
    await expect(revokedRow.locator('button[aria-label="更多操作"]')).toHaveCount(0);
  });

  test("4. PublicSharePage: reading progress bar and heading TOC navigation", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("share-v35");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `公开分享阅读节奏-${suffix}`,
      contentMarkdown: [
        `# 公开分享阅读节奏-${suffix}`,
        "",
        "## 第一章 背景与动机",
        "第一章节长文内容。".repeat(30),
        "",
        "## 第二章 流式安全排版",
        "第二章节长文内容。".repeat(30),
        "",
        "## 第三章 收尾验证",
        "第三章节长文内容。".repeat(30),
      ].join("\n"),
    });

    const shareRes = await apiJson<{ shareLink: { id: string; token: string } }>(
      request,
      "POST",
      "/api/v1/share-links",
      {
        data: {
          documentId: doc.id,
        },
      },
    );
    expect(shareRes.status).toBe(201);
    seeder.trackShare(shareRes.body.shareLink.id);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/share/${shareRes.body.shareLink.token}`);
    await expect(page.locator('[data-slot="public-share-progress"]')).toBeVisible();
    await expect(page.locator('[data-slot="public-share-toc-trigger"]')).toBeVisible();
    await page.locator('[data-slot="public-share-toc-trigger"]').click();
    await expect(
      page.getByRole("navigation", { name: "文章目录" }).getByRole("link", {
        name: "第二章 流式安全排版",
      }),
    ).toBeVisible();
  });

  test("5. Quiet Autonomy: Tasks Inbox isolation, Digest Undo Batch & Blocking Question", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p40-ui");
    const taskTitle = `静默自治待办验证-${suffix}`;

    // 1) Create a first-class V2 task, then verify zero legacy Tasks Inbox container leak
    const taskRes = await apiJson<{ task: { id: string } }>(request, "POST", "/api/v1/tasks", {
      data: { spaceId: "spc_research", title: taskTitle, priority: "p2" },
    });
    expect(taskRes.status).toBe(201);
    seeder.trackTask(taskRes.body.task.id);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks");
    await expect(page.getByText(taskTitle).first()).toBeVisible();

    await page.goto("/library");
    await expect(page.getByRole("heading", { name: "资料库", exact: true })).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Tasks Inbox");

    await page.goto("/inbox?tab=clips");
    await expect(page.getByRole("heading", { name: "收件箱", exact: true })).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Tasks Inbox");
    await expect(page.locator("aside")).not.toContainText("Tasks Inbox");

    // 2) Agent writes quietly under shared X-Inkade-Batch-Id -> Digest card supports 1-click Undo Batch
    const agentTok = await seeder.createToken({
      name: `quiet-e2e-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const agentToken = agentTok.rawToken;

    const targetTitle = `静默整批测试-${suffix}`;
    const doc = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_research",
      kind: "article",
      title: targetTitle,
      contentMarkdown: `# ${targetTitle}\n\n原始内容基线 alpha。\n`,
    });
    const docId = doc.id;

    const batchId = `bat_e2e_${suffix}`;
    const patchRes = await request.patch(`/api/v1/documents/${docId}`, {
      headers: {
        authorization: `Bearer ${agentToken}`,
        "x-inkade-batch-id": batchId,
      },
      data: {
        contentMarkdown: `# ${targetTitle}\n\nAgent 静默写入内容 beta。\n`,
        expectedVersion: doc.version,
        changeSummary: `Quiet batch write ${suffix}`,
      },
    });
    expect(patchRes.status()).toBe(200);

    await page.goto("/inbox?tab=digest");
    const digestRow = page
      .locator('button[data-inbox-kind="digest"]', { hasText: targetTitle })
      .first();
    await expect(digestRow).toBeVisible();
    await digestRow.click();

    await page.getByTestId("inbox-digest-undo-batch-btn").click();
    await expect
      .poll(async () => {
        const res = await apiJson<{ document: { contentMarkdown: string } }>(
          request,
          "GET",
          `/api/v1/documents/${docId}`,
        );
        return res.body.document.contentMarkdown;
      })
      .toContain("原始内容基线 alpha。");

    // 3) Agent escalates via request-decision -> Exceptions tab & structured options submit
    const decisionRes = await request.post("/api/v1/thread-bindings/request-decision", {
      headers: { authorization: `Bearer ${agentToken}` },
      data: {
        targetType: "document",
        targetId: docId,
        question: `发布前确认选项-${suffix}`,
        options: ["A. 保持内部草稿", "B. 发布外部摘要"],
        urgency: "high",
      },
    });
    expect(decisionRes.status()).toBe(201);
    const decisionBody = (await decisionRes.json()) as { binding: { id: string } };
    seeder.trackBinding(decisionBody.binding.id);

    await page.goto("/inbox?tab=exceptions");
    const qRow = page
      .locator('button[data-inbox-kind="blocking_question"]', { hasText: `发布前确认选项-${suffix}` })
      .first();
    await expect(qRow).toBeVisible();
    await qRow.click();

    const qCard = page.locator('[data-slot="approval-card"]').first();
    await expect(qCard).toBeVisible();
    await qCard.getByRole("button", { name: "B. 发布外部摘要" }).click();

    await expect
      .poll(async () => {
        const res = await apiJson<{ binding: { pendingApproval?: { decision?: string | null } } }>(
          request,
          "GET",
          `/api/v1/thread-bindings/${decisionBody.binding.id}`,
        );
        return res.body.binding.pendingApproval?.decision ?? null;
      })
      .toBe("approved");
  });
});
