import {
  apiJson,
  expect,
  MOD_KEY,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { openCommandPalette, waitForTwoFrames } from "./helpers/ui.ts";

async function waitForSyncQuiet(page: import("@playwright/test").Page, timeout = 25_000): Promise<void> {
  await expect(
    page.locator('[data-testid="sync-status-pill"][data-sync-quiet="true"][data-sync-bootstrapped="true"]'),
  ).toBeVisible({ timeout });
}

async function waitForSwPrewarmAndControl(page: import("@playwright/test").Page): Promise<void> {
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
    await waitForSyncQuiet(page);
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller)), {
        timeout: 15_000,
      })
      .toBe(true);
  }
}

test.describe("Pre-Release Offline Chaos: SW Prewarm, Cold Unvisited Routes, Flapping Convergence & 413 DLQ", () => {
  test("1. SW transitive prewarm serves cold-reloaded unvisited routes offline and supports offline Cmd+K CJK search", async ({
    browser,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("offline-sw");
    const richTitle = `量子同步架构手册-${suffix}`;
    const clipTitle = `离线剪藏待分拣-${suffix}`;
    const taskTitle = `离线待办验证任务-${suffix}`;

    const richDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: richTitle,
      tags: ["architecture", "offline-qa"],
      contentMarkdown: [
        `# ${richTitle}`,
        "",
        "这是一篇用于验证离线冷刷新与未访问路由分包预热的文章。",
        "",
        `- [ ] ${taskTitle}`,
      ].join("\n"),
    });
    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "clip",
      title: clipTitle,
      sourceUrl: "https://example.com/offline-clip",
      tags: ["reading"],
      contentMarkdown: `# ${clipTitle}\n\n剪藏正文摘录内容。`,
    });

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      // Visit ONLY /daily while online so /library, /tasks, /inbox, /trash, /docs/:id remain unvisited
      await page.goto("/daily", { waitUntil: "domcontentloaded" });
      await waitForSyncQuiet(page);

      // Wait until Service Worker activates, controls the page, and completes transitive prewarm
      await waitForSwPrewarmAndControl(page);

      // Clear HTTP memory/disk cache so ONLY Service Worker Cache Storage can serve unvisited route chunks
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      await context.setOffline(true);

      // Cold reload /daily offline
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.locator("[data-skin]").first()).toBeVisible({ timeout: 15_000 });

      // Navigate unvisited routes purely offline via client/full navigation
      await page.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(richTitle).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-testid="view-error-boundary"]')).toHaveCount(0);

      await page.goto("/tasks", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(taskTitle).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-testid="view-error-boundary"]')).toHaveCount(0);

      await page.goto("/inbox?tab=clips", { waitUntil: "domcontentloaded" });
      await expect(page.getByText(clipTitle).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-testid="view-error-boundary"]')).toHaveCount(0);

      await page.goto("/trash", { waitUntil: "domcontentloaded" });
      await expect(page.locator("[data-skin]").first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-testid="view-error-boundary"]')).toHaveCount(0);

      await page.goto(`/docs/${richDoc.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText("验证离线冷刷新与未访问路由分包预热")).toBeVisible({
        timeout: 15_000,
      });

      // Cmd+K offline CJK search must return local replica hit
      const dialog = await openCommandPalette(page, MOD_KEY);
      const input = dialog.locator('input[cmdk-input], input[placeholder*="搜索"], input').first();
      await expect(input).toBeVisible();
      await input.fill("量子同步架构手册");
      await expect(dialog.getByText(richTitle).first()).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Escape");

      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("2. Offline /docs/new preserves full CJK title during typing, supports post-materialization offline title edit, and converges after 3x rapid flapping", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("offline-new");
    const initialTitle = `纯离线新建长文-${suffix}`;
    const revisedTitle = `${initialTitle}·已修订`;
    const bodyText = `离线断网防丢正文段落-${suffix}`;

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto("/daily", { waitUntil: "domcontentloaded" });
      await waitForSyncQuiet(page);
      await waitForSwPrewarmAndControl(page);

      await context.setOffline(true);
      await page.goto("/docs/new", { waitUntil: "domcontentloaded" });

      const titleEl = page.locator('[data-testid="document-inline-title"]').first();
      await expect(titleEl).toBeVisible({ timeout: 15_000 });
      await titleEl.click();
      await page.keyboard.type(initialTitle, { delay: 12 });

      // Regression guard: keystroke-driven draft state updates must NEVER jump caret or drop characters
      await expect(titleEl).toHaveText(initialTitle);
      await page.keyboard.press("Enter");

      // Deterministic offline materialization promotes /docs/new -> /docs/doc_<ulid>
      await expect.poll(() => page.url(), { timeout: 12_000 }).toContain("/docs/doc_");
      const materializedId = new URL(page.url()).pathname.split("/").pop() ?? "";
      expect(materializedId).toMatch(/^doc_/);
      seeder.trackDocument(materializedId);

      // Type article body offline
      const editorArea = page.locator(".ProseMirror").first();
      await expect(editorArea).toBeVisible({ timeout: 10_000 });
      await editorArea.click();
      await page.keyboard.type(bodyText, { delay: 10 });

      // Also verify editing title AFTER materialization while STILL offline enqueues document.patch_meta
      await titleEl.click();
      await page.keyboard.press(`${MOD_KEY}+KeyA`);
      await page.keyboard.type(revisedTitle, { delay: 10 });
      await page.keyboard.press("Enter");
      await waitForTwoFrames(page);
      await expect(titleEl).toHaveText(revisedTitle);

      // Wait for debounced local draft content flush into outbox while still offline
      await expect
        .poll(
          async () =>
            page.evaluate(async (expectedBody) => {
              const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
              const outboxDbs = dbs.filter((d) => d.name?.startsWith("inkade_outbox_"));
              let matchedCount = 0;
              for (const outboxDb of outboxDbs) {
                if (!outboxDb.name) continue;
                const count = await new Promise<number>((resolve) => {
                  const req = indexedDB.open(outboxDb.name!);
                  req.onerror = () => resolve(0);
                  req.onsuccess = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains("outbox_mutations")) {
                      db.close();
                      resolve(0);
                      return;
                    }
                    const tx = db.transaction("outbox_mutations", "readonly");
                    const getAll = tx.objectStore("outbox_mutations").getAll();
                    getAll.onsuccess = () => {
                      const rows = Array.isArray(getAll.result)
                        ? (getAll.result as Array<{
                            op?: {
                              kind?: string;
                              contentMarkdown?: string;
                              input?: { contentMarkdown?: string };
                            };
                          }>)
                        : [];
                      const hasBodyInOutbox = rows.some(
                        (r) =>
                          (r.op?.kind === "document.update_content" &&
                            Boolean(r.op.contentMarkdown?.includes(expectedBody))) ||
                          (r.op?.kind === "document.create" &&
                            Boolean(r.op.input?.contentMarkdown?.includes(expectedBody))),
                      );
                      db.close();
                      resolve(hasBodyInOutbox ? rows.length : 0);
                    };
                    getAll.onerror = () => {
                      db.close();
                      resolve(0);
                    };
                  };
                });
                matchedCount += count;
              }
              return matchedCount;
            }, bodyText),
          { timeout: 15_000 },
        )
        .toBeGreaterThanOrEqual(1);

      // 3x rapid online/offline flapping then settle online
      for (let i = 0; i < 3; i += 1) {
        await context.setOffline(false);
        await waitForTwoFrames(page);
        await context.setOffline(true);
        await waitForTwoFrames(page);
      }
      await context.setOffline(false);
      await waitForSyncQuiet(page, 25_000);

      // Verify exact converged document on real SQLite server
      await expect
        .poll(
          async () => {
            const res = await apiJson<{
              document?: { id: string; title: string; contentMarkdown: string };
            }>(request, "GET", `/api/v1/documents/${materializedId}`);
            return {
              status: res.status,
              title: res.body.document?.title ?? "",
              hasBody: (res.body.document?.contentMarkdown ?? "").includes(bodyText),
            };
          },
          { timeout: 20_000 },
        )
        .toEqual({
          status: 200,
          title: revisedTitle,
          hasBody: true,
        });

      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("3. HTTP 413 push rejection isolates mutation into Dead-Letter Queue and Retry recovers cleanly", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("dlq-413");
    const dlqTitle = `死信隔离恢复验证-${suffix}`;

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);

      let rejectPush413 = false;
      await page.route("**/api/v1/sync/push", async (route) => {
        if (rejectPush413 && route.request().method() === "POST") {
          await route.fulfill({
            status: 413,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "PAYLOAD_TOO_LARGE", message: "Simulated 413 payload limit" },
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto("/daily", { waitUntil: "domcontentloaded" });
      await waitForSyncQuiet(page);

      // Go offline, create a document so a mutation enters outbox, then reconnect with 413 active
      await waitForSwPrewarmAndControl(page);

      await context.setOffline(true);
      await page.goto("/docs/new", { waitUntil: "domcontentloaded" });
      const titleEl = page.locator('[data-testid="document-inline-title"]').first();
      await expect(titleEl).toBeVisible({ timeout: 15_000 });
      await titleEl.click();
      await page.keyboard.type(dlqTitle, { delay: 10 });
      await page.keyboard.press("Enter");
      await expect.poll(() => page.url(), { timeout: 12_000 }).toContain("/docs/doc_");
      const docId = new URL(page.url()).pathname.split("/").pop() ?? "";
      seeder.trackDocument(docId);

      rejectPush413 = true;
      await context.setOffline(false);

      // Wait until outbox records a dead_letter entry (never silently dropped!)
      await expect
        .poll(
          async () =>
            page.evaluate(async () => {
              const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
              const outboxDbs = dbs.filter((d) => d.name?.startsWith("inkade_outbox_"));
              let deadLetterTotal = 0;
              for (const outboxDb of outboxDbs) {
                if (!outboxDb.name) continue;
                const count = await new Promise<number>((resolve) => {
                  const req = indexedDB.open(outboxDb.name!);
                  req.onerror = () => resolve(0);
                  req.onsuccess = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains("dead_letters")) {
                      db.close();
                      resolve(0);
                      return;
                    }
                    const tx = db.transaction("dead_letters", "readonly");
                    const getAll = tx.objectStore("dead_letters").getAll();
                    getAll.onsuccess = () => {
                      const rows = Array.isArray(getAll.result) ? getAll.result : [];
                      db.close();
                      resolve(rows.length);
                    };
                    getAll.onerror = () => {
                      db.close();
                      resolve(0);
                    };
                  };
                });
                deadLetterTotal += count;
              }
              return deadLetterTotal;
            }),
          { timeout: 20_000 },
        )
        .toBeGreaterThanOrEqual(1);

      // Navigate to Sync settings and verify dead-letter management UI renders
      await page.goto("/settings?section=sync", { waitUntil: "domcontentloaded" });
      const retryBtn = page.getByRole("button", { name: /重试|Retry/i }).first();
      await expect(retryBtn).toBeVisible({ timeout: 15_000 });

      // Lift the 413 fault and click Retry -> document persists cleanly on server
      rejectPush413 = false;
      await retryBtn.click();
      await expect
        .poll(
          async () => {
            const res = await apiJson<{ document?: { title: string } }>(
              request,
              "GET",
              `/api/v1/documents/${docId}`,
            );
            return res.status === 200 ? res.body.document?.title : null;
          },
          { timeout: 20_000 },
        )
        .toBe(dlqTitle);
    } finally {
      await context.close();
    }
  });
});
