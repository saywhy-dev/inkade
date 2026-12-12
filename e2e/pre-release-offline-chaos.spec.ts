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
  const expectedPrewarmCount = await page.evaluate(async () => {
    const res = await fetch("/prewarm-manifest.json", { credentials: "same-origin" });
    if (!res.ok) return 0;
    const json = (await res.json()) as { readonly urls?: readonly string[] } | null;
    return Array.isArray(json?.urls) ? json.urls.length : 0;
  });
  expect(expectedPrewarmCount).toBeGreaterThanOrEqual(35);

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
    .toBeGreaterThanOrEqual(expectedPrewarmCount);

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

function createDeferredGate(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test.describe("Pre-Release Offline Chaos: SW Prewarm, Cold Unvisited Routes, Flapping Convergence & 413 DLQ", () => {
  test("1. SW transitive prewarm serves cold-reloaded unvisited routes offline and supports offline Cmd+K CJK search", async ({
    browser,
    request,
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
    const offlineTaskRes = await apiJson<{ readonly task: { readonly id: string } }>(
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
    expect(offlineTaskRes.status).toBe(201);
    seeder.trackTask(offlineTaskRes.body.task.id);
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

      // Populate >16 KiB body so HTTP 413 reflects a genuinely oversized mutation (not a tiny proxy rejection)
      const editorArea = page.locator(".ProseMirror").first();
      await expect(editorArea).toBeVisible({ timeout: 10_000 });
      await editorArea.click();
      await page.keyboard.insertText(`Oversized payload verification: ${"A".repeat(18 * 1024)}`);
      await expect
        .poll(
          async () =>
            page.evaluate(async () => {
              const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
              for (const dbInfo of dbs.filter((d) => d.name?.startsWith("inkade_outbox_"))) {
                const size = await new Promise<number>((resolve) => {
                  const req = indexedDB.open(dbInfo.name!);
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
                      const json = JSON.stringify(getAll.result ?? []);
                      db.close();
                      resolve(json.length);
                    };
                    getAll.onerror = () => {
                      db.close();
                      resolve(0);
                    };
                  };
                });
                if (size >= 17 * 1024) return size;
              }
              return 0;
            }),
          { timeout: 15_000 },
        )
        .toBeGreaterThanOrEqual(17 * 1024);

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

      // Navigate to Sync settings and verify dead-letter management UI renders directly when dead letters exist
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

  test("4. Slow in-flight /docs/new materialization preserves body typed while POST /documents is pending", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("inflight-new");
    const docTitle = `慢建档飞行防丢标题-${suffix}`;
    const inFlightBody = `飞行途中连续输入的真实正文-${suffix}`;

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);

      let createInFlight = false;
      const createGate = createDeferredGate();
      let interceptedCreate = false;

      await page.route("**/api/v1/documents", async (route) => {
        if (!interceptedCreate && route.request().method() === "POST") {
          interceptedCreate = true;
          createInFlight = true;
          await createGate.promise;
        }
        await route.continue();
      });

      await page.goto("/docs/new", { waitUntil: "domcontentloaded" });
      const titleEl = page.locator('[data-testid="document-inline-title"]').first();
      await expect(titleEl).toBeVisible({ timeout: 15_000 });
      await titleEl.click();
      await page.keyboard.type(docTitle, { delay: 10 });
      await page.keyboard.press("Enter");

      // Wait deterministically until POST /api/v1/documents is genuinely in-flight
      await expect.poll(() => createInFlight, { timeout: 10_000 }).toBe(true);

      // Type body text while document creation is STILL in-flight
      const editorArea = page.locator(".ProseMirror").first();
      await expect(editorArea).toBeVisible({ timeout: 10_000 });
      await editorArea.click();
      await page.keyboard.type(inFlightBody, { delay: 12 });
      await expect(editorArea).toContainText(inFlightBody);

      // Release slow POST /api/v1/documents and verify typed body survives materialization + reload
      createGate.release();
      await expect.poll(() => page.url(), { timeout: 15_000 }).toContain("/docs/doc_");
      const createdId = new URL(page.url()).pathname.split("/").pop() ?? "";
      expect(createdId).toMatch(/^doc_/);
      seeder.trackDocument(createdId);

      await expect
        .poll(
          async () => {
            const res = await apiJson<{ document?: { contentMarkdown?: string } }>(
              request,
              "GET",
              `/api/v1/documents/${createdId}`,
            );
            return res.status === 200
              ? (res.body.document?.contentMarkdown ?? "").includes(inFlightBody)
              : false;
          },
          { timeout: 20_000 },
        )
        .toBe(true);

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.locator(".ProseMirror").first()).toContainText(inFlightBody, {
        timeout: 15_000,
      });
    } finally {
      await context.close();
    }
  });

  test("5. Late online sync/pull never resurrects deleted SavedView, and untouched article pagehide emits zero PATCH", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("late-pull");
    const savedViewName = `防回滚视图-${suffix}`;
    const untouchedTitle = `未编辑零误发文档-${suffix}`;

    const viewRes = await apiJson<{ savedView?: { id: string } }>(
      request,
      "POST",
      "/api/v1/saved-views",
      {
        data: {
          name: savedViewName,
          scope: "library",
          query: { kind: "article" },
        },
      },
    );
    expect(viewRes.status).toBe(201);
    const savedViewId = viewRes.body.savedView?.id ?? "";
    expect(savedViewId).toBeTruthy();
    seeder.trackSavedView(savedViewId);

    const untouchedDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: untouchedTitle,
      contentMarkdown: `# ${untouchedTitle}\n\n原始正文内容（带尾部换行）。\n\n`,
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

      let holdNextPull = false;
      let heldPullIntercepted = false;
      const heldPullGate = createDeferredGate();

      await page.route("**/api/v1/sync/pull", async (route) => {
        if (holdNextPull && !heldPullIntercepted && route.request().method() === "POST") {
          heldPullIntercepted = true;
          const upstream = await route.fetch();
          const body = await upstream.body();
          const headers = upstream.headers();
          const status = upstream.status();
          // Hold the pre-deletion pull snapshot until after the SavedView is deleted
          await heldPullGate.promise;
          await route.fulfill({ status, headers, body });
          return;
        }
        await route.continue();
      });

      await page.goto("/library", { waitUntil: "domcontentloaded" });
      await waitForSyncQuiet(page);
      await expect(page.getByText(savedViewName).first()).toBeVisible({ timeout: 15_000 });

      // Trigger a real sync/pull while SavedView still exists and hold its response in-flight on the live page
      holdNextPull = true;
      await context.setOffline(true);
      await waitForTwoFrames(page);
      await context.setOffline(false);
      await expect.poll(() => heldPullIntercepted, { timeout: 15_000 }).toBe(true);

      // Delete the SavedView on the server and re-enter /library via SPA navigation (keeping the held pull alive!)
      const delRes = await apiJson(request, "DELETE", `/api/v1/saved-views/${savedViewId}`);
      expect([200, 204]).toContain(delRes.status);
      const tasksNav = page.locator('a[href="/tasks"]').first();
      const libraryNav = page.locator('a[href="/library"]').first();
      await expect(tasksNav).toBeVisible({ timeout: 10_000 });
      await tasksNav.click();
      await expect(page).toHaveURL(/\/tasks/);
      await libraryNav.click();
      await expect(page).toHaveURL(/\/library/);
      await expect(page.getByText(savedViewName)).toHaveCount(0, { timeout: 10_000 });

      // Now let the stale pre-deletion pull response land on the active online page -> MUST NOT resurrect
      heldPullGate.release();
      await waitForSyncQuiet(page);
      await waitForTwoFrames(page);
      await expect(page.getByText(savedViewName)).toHaveCount(0);

      // Part B: Untouched article opened -> pagehide + navigate away must emit ZERO PATCH requests
      let untouchedPatchCount = 0;
      page.on("request", (req) => {
        if (
          req.method() === "PATCH" &&
          req.url().includes(`/api/v1/documents/${untouchedDoc.id}`)
        ) {
          untouchedPatchCount += 1;
        }
      });

      await page.goto(`/docs/${untouchedDoc.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText("原始正文内容（带尾部换行）")).toBeVisible({ timeout: 15_000 });
      await waitForTwoFrames(page);

      await page.evaluate(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      await page.goto("/daily", { waitUntil: "domcontentloaded" });
      await waitForTwoFrames(page);
      expect(untouchedPatchCount).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("6. Web sign-out purges active IndexedDB replica and offline outbox with zero cross-account bleed", async ({
    browser,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("signout-purge");
    const secretTitle = `账号A机密离线草稿-${suffix}`;

    const tokenA = await seeder.createToken({
      name: `AccountA-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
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
      await page.addInitScript((tok) => {
        if (!window.sessionStorage.getItem("__inkade_token_a_seeded__")) {
          window.sessionStorage.setItem("__inkade_token_a_seeded__", "1");
          window.localStorage.setItem("inkade:auth-token", tok);
        }
      }, tokenA.rawToken);

      await page.goto("/daily", { waitUntil: "domcontentloaded" });
      await waitForSyncQuiet(page);
      await waitForSwPrewarmAndControl(page);

      // Go offline and create a draft so Account A has live rows in IndexedDB outbox + replica
      await context.setOffline(true);
      await page.goto("/docs/new", { waitUntil: "domcontentloaded" });
      const titleEl = page.locator('[data-testid="document-inline-title"]').first();
      await expect(titleEl).toBeVisible({ timeout: 15_000 });
      await titleEl.click();
      await page.keyboard.type(secretTitle, { delay: 10 });
      await page.keyboard.press("Enter");
      await expect.poll(() => page.url(), { timeout: 12_000 }).toContain("/docs/doc_");
      const docId = new URL(page.url()).pathname.split("/").pop() ?? "";
      seeder.trackDocument(docId);

      const countSyncIdbRows = async (): Promise<{ replicaRows: number; outboxRows: number }> =>
        page.evaluate(async () => {
          const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
          let replicaRows = 0;
          let outboxRows = 0;
          for (const entry of dbs) {
            const dbName = entry.name;
            if (!dbName) continue;
            if (dbName.startsWith("inkade_replica_") || dbName.startsWith("inkade_outbox_")) {
              const count = await new Promise<number>((resolve) => {
                const req = indexedDB.open(dbName);
                req.onerror = () => resolve(0);
                req.onsuccess = () => {
                  const db = req.result;
                  const targetStore = dbName.startsWith("inkade_replica_")
                    ? "entities"
                    : "outbox_mutations";
                  if (!db.objectStoreNames.contains(targetStore)) {
                    db.close();
                    resolve(0);
                    return;
                  }
                  const tx = db.transaction(targetStore, "readonly");
                  const cReq = tx.objectStore(targetStore).count();
                  cReq.onsuccess = () => {
                    const n = typeof cReq.result === "number" ? cReq.result : 0;
                    db.close();
                    resolve(n);
                  };
                  cReq.onerror = () => {
                    db.close();
                    resolve(0);
                  };
                };
              });
              if (dbName.startsWith("inkade_replica_")) replicaRows += count;
              else outboxRows += count;
            }
          }
          return { replicaRows, outboxRows };
        });

      await expect
        .poll(async () => (await countSyncIdbRows()).outboxRows, { timeout: 10_000 })
        .toBeGreaterThanOrEqual(1);

      // Navigate to Account settings and click the real Sign Out button while still holding pending outbox.
      // Simulate production authenticated server behavior after sign-out (401 unauthenticated instead of
      // local-auto immediately re-logging in a fresh default user).
      let signedOut = false;
      await page.route("**/api/v1/whoami", async (route) => {
        if (signedOut) {
          await route.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Signed out" } }),
          });
          return;
        }
        await route.continue();
      });
      await page.route("**/api/v1/bootstrap", async (route) => {
        if (signedOut) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              initialized: true,
              authMode: "better-auth",
              allowSignup: false,
            }),
          });
          return;
        }
        await route.continue();
      });

      // Keep sync push blocked while bringing the browser back online to load the lazy
      // AccountSettings chunk so the pending outbox is deterministically still unsynced when
      // clicking Sign Out: P0-01 MUST intercept destructive sign-out via SessionExitGuardDialog.
      await page.route("**/api/v1/sync/push", async (route) => {
        await route.abort("internetdisconnected");
      });
      await context.setOffline(false);
      await page.goto("/settings/account", { waitUntil: "domcontentloaded" });
      const signOutBtn = page.getByRole("button", { name: /退出登录|Sign out/i }).first();
      await expect(signOutBtn).toBeVisible({ timeout: 15_000 });
      await signOutBtn.click();

      const guardDialog = page.locator('[data-testid="session-exit-guard-dialog"]');
      await expect(guardDialog).toBeVisible({ timeout: 10_000 });
      const discardBtn = page.locator('[data-testid="session-exit-guard-discard"]');
      await expect(discardBtn).toBeDisabled();

      // Canceling the guard MUST keep token, replica, and unsynced outbox completely intact.
      await page.locator('[data-testid="session-exit-guard-cancel"]').click();
      await expect(guardDialog).toBeHidden({ timeout: 10_000 });
      const afterCancel = await countSyncIdbRows();
      expect(afterCancel.outboxRows).toBeGreaterThanOrEqual(1);
      expect(
        await page.evaluate(() => window.localStorage.getItem("inkade:auth-token")),
      ).toBe(tokenA.rawToken);

      // Re-open guard, explicitly confirm discard, and verify full cross-account purge.
      await signOutBtn.click();
      await expect(guardDialog).toBeVisible({ timeout: 10_000 });
      await page.locator('[data-testid="session-exit-guard-discard-toggle"]').click();
      await expect(discardBtn).toBeEnabled({ timeout: 5_000 });
      signedOut = true;
      await discardBtn.click();

      // Behavior lock: confirmed sign-out MUST clear auth token AND wipe every replica + outbox IDB row
      await expect
        .poll(
          async () => {
            const rows = await countSyncIdbRows();
            const remainingToken = await page.evaluate(() =>
              window.localStorage.getItem("inkade:auth-token"),
            );
            return { ...rows, remainingToken };
          },
          { timeout: 15_000 },
        )
        .toEqual({ replicaRows: 0, outboxRows: 0, remainingToken: null });
    } finally {
      await context.close();
    }
  });
});
