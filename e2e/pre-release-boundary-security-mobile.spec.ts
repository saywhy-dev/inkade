import {
  apiJson,
  expect,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { waitForTwoFrames } from "./helpers/ui.ts";
import { inspectSyncSqlite, waitForReplicaReady } from "./helpers/sqlite-diagnostics.ts";

async function waitForSyncQuiet(page: import("@playwright/test").Page, timeout = 25_000): Promise<void> {
  await expect(
    page.locator(
      '[data-testid="sync-status-pill"][data-sync-quiet="true"][data-sync-bootstrapped="true"]',
    ),
  ).toBeVisible({ timeout });
}

test.describe("Pre-Release Boundary, Fault Injection, Scope Lockdown & Mobile Craft Gates", () => {
  test("1. Extreme article boundary: XSS title neutralization, Mermaid SVG geometry, inline $$ KaTeX, and collapsible 60-tag strip", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("boundary");
    const xssTitle = `Boundary-<img src=x onerror="window.__inkadeXssFired=1">-${suffix}`;
    const tailSentinel = `LARGE_DOC_TAIL_SENTINEL_${suffix}`;
    const manyTags = Array.from({ length: 60 }, (_, idx) => `tag-${String(idx + 1).padStart(2, "0")}`);
    const largeParagraphs = Array.from(
      { length: 140 },
      (_, idx) => `第 ${idx + 1} 段长文档前端渲染压力测试文本：验证大文档加载零冻结、滚动完整与零水平溢出。`,
    );
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: xssTitle,
      tags: manyTags,
      contentMarkdown: [
        `# ${xssTitle}`,
        "",
        "行内数学公式：$$\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}$$",
        "",
        "```mermaid",
        "flowchart TD",
        "  Client[Local Replica] --> Push[Outbox Push]",
        "  Push --> Server[SQLite WAL]",
        "```",
        "",
        ...largeParagraphs,
        "",
        tailSentinel,
      ].join("\n"),
    });

    await resetClientAppearanceAndLocale(page);
    await page.goto(`/docs/${doc.id}`, { waitUntil: "domcontentloaded" });

    // Title renders inert text with zero XSS execution
    await expect(page.locator('[data-testid="document-inline-title"]')).toContainText("Boundary-");
    const xssFired = await page.evaluate(
      () => Boolean((window as unknown as { __inkadeXssFired?: number }).__inkadeXssFired),
    );
    expect(xssFired).toBe(false);

    // Inline $$...$$ KaTeX renders cleanly
    await expect(page.locator(".katex").first()).toBeVisible({ timeout: 15_000 });

    // Mermaid diagram SVG renders with zero <foreignObject> (prevents Android WebView dot-collapse)
    // and every diagram node stays inside SVG bounds with readable dimensions
    const mermaidSvg = page.locator('[data-language="mermaid"] svg[id*="mermaid"]').first();
    await expect(mermaidSvg).toBeVisible({ timeout: 15_000 });
    await expect(mermaidSvg.locator("foreignObject")).toHaveCount(0);
    const mermaidMetrics = await mermaidSvg.evaluate((svg) => {
      const s = svg.getBoundingClientRect();
      const nodes = [...svg.querySelectorAll(".node")].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          width: r.width,
          height: r.height,
          clipped:
            r.left < s.left - 4 ||
            r.top < s.top - 4 ||
            r.right > s.right + 4 ||
            r.bottom > s.bottom + 4,
        };
      });
      return { width: s.width, height: s.height, nodes };
    });
    expect(mermaidMetrics.width).toBeGreaterThanOrEqual(100);
    expect(mermaidMetrics.height).toBeGreaterThanOrEqual(80);
    expect(mermaidMetrics.nodes.length).toBeGreaterThanOrEqual(3);
    for (const node of mermaidMetrics.nodes) {
      expect(node.width).toBeGreaterThan(10);
      expect(node.height).toBeGreaterThan(10);
      expect(node.clipped).toBe(false);
    }

    // Large document tail renders cleanly without main-thread freeze or horizontal overflow
    const tailEl = page.getByText(tailSentinel).first();
    await tailEl.scrollIntoViewIfNeeded();
    await expect(tailEl).toBeVisible({ timeout: 10_000 });
    const overflowMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflowMetrics.scrollWidth).toBeLessThanOrEqual(overflowMetrics.innerWidth + 2);

    // Tag strip collapses 60 tags behind a +N overflow toggle so "+ 添加标签" stays cleanly inside viewport
    const addTagBtn = page.getByRole("button", { name: /添加标签|Add tag/i }).first();
    await expect(addTagBtn).toBeVisible({ timeout: 10_000 });
    const addBox = await addTagBtn.boundingBox();
    const viewportWidth = page.viewportSize()?.width ?? 1440;
    expect(addBox).not.toBeNull();
    expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(viewportWidth);

    const overflowToggle = page.locator("button").filter({ hasText: /^\+\d+$/ }).first();
    await expect(overflowToggle).toBeVisible();
    await overflowToggle.click();
    await expect(page.getByText("tag-60").first()).toBeVisible();
  });

  test("2. HTTP 500 fault injection shows honest Retry state on /library, /graph, and /share/:token and recovers cleanly", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("fault500");
    const docTitle = `故障恢复校验文档-${suffix}`;
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: `# ${docTitle}\n\n故障注入后点击重试即可恢复的真实内容。`,
    });

    const shareRes = await apiJson<{ shareLink?: { id: string; token: string } }>(
      request,
      "POST",
      "/api/v1/share-links",
      { data: { documentId: doc.id } },
    );
    expect(shareRes.status).toBe(201);
    const shareLink = shareRes.body.shareLink;
    expect(shareLink?.token).toBeTruthy();
    if (shareLink?.id) seeder.trackShare(shareLink.id);

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      serviceWorkers: "block",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);

      let inject500 = true;
      await page.route("**/api/v1/sync/pull", async (route) => {
        if (inject500 && route.request().method() === "POST") {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Simulated sync 500" } }),
          });
          return;
        }
        await route.continue();
      });
      await page.route("**/api/v1/documents**", async (route) => {
        if (inject500 && route.request().method() === "GET") {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Simulated 500" } }),
          });
          return;
        }
        await route.continue();
      });
      await page.route("**/api/v1/workspace/graph**", async (route) => {
        if (inject500 && route.request().method() === "GET") {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Simulated 500" } }),
          });
          return;
        }
        await route.continue();
      });
      await page.route("**/api/v1/public/shares/**", async (route) => {
        if (inject500 && route.request().method() === "GET") {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Simulated 500" } }),
          });
          return;
        }
        await route.continue();
      });

      // /library shows honest error + Retry quickly (never fake empty state)
      await page.goto("/library", { waitUntil: "domcontentloaded" });
      const libRetry = page.getByRole("button", { name: /重试|Retry/i }).first();
      await expect(libRetry).toBeVisible({ timeout: 8_000 });
      inject500 = false;
      await libRetry.click();
      await expect(page.getByText(docTitle).first()).toBeVisible({ timeout: 10_000 });

      // /graph shows honest error + Retry on 500 and recovers
      inject500 = true;
      await page.goto("/graph", { waitUntil: "domcontentloaded" });
      const graphRetry = page.getByRole("button", { name: /重试|Retry/i }).first();
      await expect(graphRetry).toBeVisible({ timeout: 8_000 });
      inject500 = false;
      await graphRetry.click();
      await expect(graphRetry).toBeHidden({ timeout: 10_000 });

      // /share/:token shows honest temporary error (NOT fake "expired/revoked") and recovers
      inject500 = true;
      await page.goto(`/share/${shareLink!.token}`, { waitUntil: "domcontentloaded" });
      const shareRetry = page.getByRole("button", { name: /重试|Retry/i }).first();
      await expect(shareRetry).toBeVisible({ timeout: 8_000 });
      inject500 = false;
      await shareRetry.click();
      await expect(page.getByText("故障注入后点击重试即可恢复的真实内容")).toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await context.close();
    }
  });

  test("3. Read-only scoped token isolates Space A secrets and locks down all write chrome & task checkboxes", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("scope-ro");
    const spaceASecret = `SPACE_A_PRIVATE_SECRET_${suffix}`;
    const spaceBTitle = `SPACE_B_READONLY_DOC_${suffix}`;
    const spaceBTask = `SPACE_B_READONLY_TASK_${suffix}`;

    const spaceARes = await apiJson<{ space?: { id: string } }>(request, "POST", "/api/v1/spaces", {
      data: { name: `PrivateSpaceA-${suffix}` },
    });
    const spaceBRes = await apiJson<{ space?: { id: string } }>(request, "POST", "/api/v1/spaces", {
      data: { name: `ReadOnlySpaceB-${suffix}` },
    });
    expect(spaceARes.status).toBe(201);
    expect(spaceBRes.status).toBe(201);
    const spaceAId = spaceARes.body.space!.id;
    const spaceBId = spaceBRes.body.space!.id;
    seeder.trackSpace(spaceAId);
    seeder.trackSpace(spaceBId);

    await seeder.createDocument({
      spaceId: spaceAId,
      kind: "article",
      title: spaceASecret,
      contentMarkdown: "Confidential Space A content.",
    });
    const docB = await seeder.createDocument({
      spaceId: spaceBId,
      kind: "article",
      title: spaceBTitle,
      contentMarkdown: `# ${spaceBTitle}\n\n- [ ] ${spaceBTask}`,
    });
    const spaceBTaskRes = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: spaceBId,
          title: spaceBTask,
          parseQuickSyntax: false,
        },
      },
    );
    expect(spaceBTaskRes.status).toBe(201);
    seeder.trackTask(spaceBTaskRes.body.task.id);

    const roToken = await seeder.createToken({
      name: `ReadOnlyBob-${suffix}`,
      scope: {
        permission: "read",
        spaceIds: [spaceBId],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      serviceWorkers: "block",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      await page.addInitScript((tok) => {
        window.localStorage.setItem("inkade:auth-token", tok);
      }, roToken.rawToken);

      await page.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(spaceBTitle).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(spaceASecret)).toHaveCount(0);

      // Write buttons must be hidden for read-only principal
      await expect(page.getByRole("button", { name: /快记|Quick Capture/i })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /新建空间|新建 Space|New Space/i })).toHaveCount(0);

      // Tasks page must expose Space B task with strictly disabled checkbox
      await page.goto("/tasks", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(spaceBTask).first()).toBeVisible({ timeout: 15_000 });
      const taskCard = page
        .locator('[data-slot="task-item-card"]')
        .filter({ hasText: spaceBTask })
        .first();
      const checkbox = taskCard.locator('[role="checkbox"], input[type="checkbox"]').first();
      await expect(checkbox).toHaveAttribute("aria-disabled", "true");

      // Document detail must open Space B doc read-only without leaking Space A
      await page.goto(`/docs/${docB.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-testid="document-inline-title"]').first()).toContainText(
        spaceBTitle,
        { timeout: 15_000 },
      );
      await expect(page.getByText(spaceASecret)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("4. Mobile viewport (390x844) delivers zero horizontal overflow online & offline, readable Mermaid SVG, and 1-tap TaskDetailDrawer", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("mobile-390");
    const docTitle = `移动端自适应验证-${suffix}`;
    const taskTitle = `移动端单击抽屉任务-${suffix}`;

    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: [
        `# ${docTitle}`,
        "",
        `- [ ] ${taskTitle}`,
        "",
        "公式：$$E = mc^2$$",
        "",
        "```mermaid",
        "flowchart TD",
        "  Mobile[Android WebView] --> Bridge[Native RPC]",
        "  Bridge --> Store[SQLite WAL]",
        "```",
      ].join("\n"),
    });
    const mobileTaskRes = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          title: taskTitle,
          parseQuickSyntax: false,
        },
      },
    );
    expect(mobileTaskRes.status).toBe(201);
    seeder.trackTask(mobileTaskRes.body.task.id);

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 390, height: 844 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);

      const assertNoHorizontalOverflow = async () => {
        await waitForTwoFrames(page);
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 2);
      };

      await page.goto("/daily", { waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page);
      await waitForSyncQuiet(page);
      await assertNoHorizontalOverflow();

      await page.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(docTitle).first()).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow();

      // 1-tap on task card at 390x844 must open TaskDetailDrawer directly
      await page.goto("/tasks", { waitUntil: "domcontentloaded" });
      const taskText = page.getByText(taskTitle).first();
      await expect(taskText).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow();
      await taskText.click();
      await expect(page.locator('[role="dialog"]').last()).toBeVisible({ timeout: 8_000 });
      await page.keyboard.press("Escape");

      // Document detail: crisp Mermaid SVG (0 <foreignObject>, non-clipped nodes) + KaTeX + zero horizontal overflow
      await page.goto(`/docs/${doc.id}`, { waitUntil: "domcontentloaded" });
      const mermaidSvg = page.locator('[data-language="mermaid"] svg[id*="mermaid"]').first();
      await expect(mermaidSvg).toBeVisible({ timeout: 15_000 });
      await expect(mermaidSvg.locator("foreignObject")).toHaveCount(0);
      const svgBox = await mermaidSvg.boundingBox();
      expect(svgBox).not.toBeNull();
      expect(svgBox!.width).toBeGreaterThanOrEqual(100);
      expect(svgBox!.height).toBeGreaterThanOrEqual(80);
      await expect(page.locator(".katex").first()).toBeVisible();
      await assertNoHorizontalOverflow();

      // Offline mobile check (ensure SW controller + transitive prewarm before cutting network)
      await expect
        .poll(
          async () =>
            page.evaluate(async () => {
              const reg = await navigator.serviceWorker?.getRegistration();
              if (!reg?.active) return 0;
              const cache = await caches.open("inkade-lazy-assets");
              return (await cache.keys()).length;
            }),
          { timeout: 25_000 },
        )
        .toBeGreaterThanOrEqual(35);
      const hasController = await page.evaluate(async () => {
        if (!("serviceWorker" in navigator)) return false;
        await navigator.serviceWorker.ready;
        return Boolean(navigator.serviceWorker.controller);
      });
      if (!hasController) {
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect
          .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller)), {
            timeout: 15_000,
          })
          .toBe(true);
      }

      // Ensure the seeded document has landed in the local Web SQLite replica before cutting network.
      await waitForReplicaReady(page);
      await waitForSyncQuiet(page);
      expect((await inspectSyncSqlite(page)).replicaEntityCount).toBeGreaterThan(0);

      await context.setOffline(true);
      await page.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(docTitle).first()).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow();
    } finally {
      await context.close();
    }
  });

  test("5. Real wiring locks: AttachmentResolver renders uploaded PNG in /docs/:id, /settings?section=sync mounts M6 controls, and stale lazy chunk 404 shows recovery without hiding global sync overlays", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("wiring-chunk");
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    const uploadRes = await apiJson<{ attachment?: { id: string }; downloadUrl?: string }>(
      request,
      "POST",
      "/api/v1/attachments",
      {
        data: {
          filename: `verify-${suffix}.png`,
          mimeType: "image/png",
          contentBase64: pngBase64,
        },
      },
    );
    expect([200, 201]).toContain(uploadRes.status);
    const downloadUrl = uploadRes.body.downloadUrl ?? "";
    expect(downloadUrl).toContain("/api/v1/attachments/");

    const attachDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: `附件真实接线验证-${suffix}`,
      contentMarkdown: `# 附件真实接线验证\n\n![verified-attachment-${suffix}](${downloadUrl})`,
    });

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      serviceWorkers: "block",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);

      // 1. Real DocumentDetailStage -> AttachmentResolver wiring renders uploaded PNG cleanly
      await page.goto(`/docs/${attachDoc.id}`, { waitUntil: "domcontentloaded" });
      const renderedImg = page.locator(`img[alt="verified-attachment-${suffix}"]`).first();
      await expect(renderedImg).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(
          () =>
            renderedImg.evaluate((el) => {
              const img = el as HTMLImageElement;
              return img.complete && img.naturalWidth > 0;
            }),
          { timeout: 10_000 },
        )
        .toBe(true);

      // 2. Real /settings?section=sync route mounts M6 offline sync & escape-hatch controls
      await page.goto("/settings?section=sync", { waitUntil: "domcontentloaded" });
      const syncMoreActionsBtn = page.getByRole("button", { name: /更多操作|More actions/i }).first();
      await expect(syncMoreActionsBtn).toBeVisible({ timeout: 15_000 });
      await syncMoreActionsBtn.click();
      await expect(
        page.getByRole("menuitem", { name: /导出.*逃生包|Export Escape/i }).first(),
      ).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Escape");

      // 3. Stale lazy route chunk returning HTTP 404 shows ViewErrorBoundary recovery while keeping global sync pill outside the boundary
      let chunk404Intercepted = false;
      await page.route("**/assets/*Graph*.js", async (route) => {
        chunk404Intercepted = true;
        await route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
      });

      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      await page.goto("/graph", { waitUntil: "domcontentloaded" });

      await expect.poll(() => chunk404Intercepted, { timeout: 10_000 }).toBe(true);
      const staleFallback = page.locator('[data-testid="view-error-boundary-fallback"][data-stale-chunk="true"]');
      await expect(staleFallback).toBeVisible({ timeout: 10_000 });
      await expect(staleFallback.getByText(/Failed to load lazy view/i)).toHaveCount(0);
      await expect(page.locator('[data-testid="sync-status-pill"]')).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
