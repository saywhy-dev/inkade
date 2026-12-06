import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  apiJson,
  expect,
  MOD_KEY,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { waitForTwoFrames } from "./helpers/ui.ts";

let cachedYjsBrowserBundle: string | null = null;
function getYjsBrowserBundle(): string {
  if (!cachedYjsBrowserBundle) {
    cachedYjsBrowserBundle = execFileSync(
      "bun",
      [
        "build",
        "--target=browser",
        "--format=esm",
        "--minify",
        resolve(process.cwd(), "packages/sdk/src/sync-adapter.ts"),
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
  }
  return cachedYjsBrowserBundle;
}

interface OutlineNodeDto {
  readonly id: string;
  readonly documentId: string;
  readonly parentNodeId: string | null;
  readonly sortOrder: number;
  readonly contentMarkdown: string;
  readonly contentText: string;
}

interface ThreadBindingDto {
  readonly id: string;
  readonly documentId: string;
  readonly nodeId: string | null;
  readonly externalThreadId: string;
  readonly status: string;
}

test.describe("Wave 2 P0 Real-Browser E2E Journeys: Realtime Yjs, Offline Replay, Outline Bindings & Embed Security", () => {
  test("1. Dual-BrowserContext realtime Yjs WS /sync/:docId collaboration + 4001 token revocation eviction", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("yjs-rt");
    const docTitle = `RealtimeCollab-${suffix}`;
    const yjsLiveMarker = `YjsLivePayload-${suffix}`;
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: `# ${docTitle}\n\nInitial collaborative paragraph.\n`,
    });

    const tokenA = await seeder.createToken({
      name: `PeerA-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const tokenB = await seeder.createToken({
      name: `PeerB-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const ctxA = await browser.newContext({ baseURL: appOrigin, locale: "zh-CN" });
    const ctxB = await browser.newContext({ baseURL: appOrigin, locale: "zh-CN" });

    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await resetClientAppearanceAndLocale(pageA);
      await resetClientAppearanceAndLocale(pageB);

      // Pin each isolated BrowserContext to its own scoped API token and hook WebSocket close tracking
      const installTokenAndWsSpy = async (
        targetPage: import("@playwright/test").Page,
        rawToken: string,
      ) => {
        await targetPage.addInitScript((tok) => {
          window.localStorage.setItem("inkade:auth-token", tok);
          const wsCloses: Array<{ readonly url: string; readonly code: number; readonly reason: string }> = [];
          (window as unknown as { __e2eWsCloses: typeof wsCloses }).__e2eWsCloses = wsCloses;
          const NativeWs = window.WebSocket;
          class TrackedWebSocket extends NativeWs {
            constructor(url: string | URL, protocols?: string | string[]) {
              super(url, protocols);
              this.addEventListener("close", (evt) => {
                wsCloses.push({
                  url: String(url),
                  code: evt.code,
                  reason: evt.reason,
                });
              });
            }
          }
          Object.defineProperty(window, "WebSocket", {
            value: TrackedWebSocket,
            configurable: true,
            writable: true,
          });
        }, rawToken);
      };

      await installTokenAndWsSpy(pageA, tokenA.rawToken);
      await installTokenAndWsSpy(pageB, tokenB.rawToken);

      await Promise.all([pageA.goto(`/docs/${doc.id}`), pageB.goto(`/docs/${doc.id}`)]);
      await expect(pageA.getByText("Initial collaborative paragraph.")).toBeVisible();
      await expect(pageB.getByText("Initial collaborative paragraph.")).toBeVisible();

      // Serve the real @inkade/sdk/sync ESM bundle from the same origin so strict CSP `script-src 'self'` allows it
      const syncBundle = getYjsBrowserBundle();
      const registerSyncRoute = async (targetPage: import("@playwright/test").Page) => {
        await targetPage.route(`${appOrigin}/__e2e_yjs_sync.js`, (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/javascript; charset=utf-8",
            body: syncBundle,
          }),
        );
      };
      await Promise.all([registerSyncRoute(pageA), registerSyncRoute(pageB)]);

      // Connect both BrowserContexts to the live Yjs WS /api/v1/sync/:docId endpoint via single-use tickets
      const connectPeer = async (
        targetPage: import("@playwright/test").Page,
        rawToken: string,
      ) => {
        await targetPage.evaluate(
          async ({ docId, origin, token }) => {
            const mod = (await import(`${origin}/__e2e_yjs_sync.js`)) as {
              YjsDocumentSyncClient: new (opts: Record<string, unknown>) => {
                connect(): Promise<void>;
                disconnect(): Promise<void>;
                getStatus(): string;
                ydoc: { getText(name: string): { insert(idx: number, text: string): void; toString(): string } };
              };
            };
            const client = new mod.YjsDocumentSyncClient({
              docId,
              baseUrl: origin,
              token,
              enableIndexedDb: false,
            });
            (window as unknown as { __e2eYjsClient: typeof client }).__e2eYjsClient = client;
            await client.connect();
          },
          { docId: doc.id, origin: appOrigin, token: rawToken },
        );
      };

      await Promise.all([connectPeer(pageA, tokenA.rawToken), connectPeer(pageB, tokenB.rawToken)]);

      await expect
        .poll(() =>
          pageA.evaluate(
            () => (window as unknown as { __e2eYjsClient: { getStatus(): string } }).__e2eYjsClient.getStatus(),
          ),
        )
        .toBe("connected");
      await expect
        .poll(() =>
          pageB.evaluate(
            () => (window as unknown as { __e2eYjsClient: { getStatus(): string } }).__e2eYjsClient.getStatus(),
          ),
        )
        .toBe("connected");

      // Mutate Yjs document in Context A -> must sync in realtime over /api/v1/sync/:docId to Context B
      await pageA.evaluate((marker) => {
        const client = (
          window as unknown as {
            __e2eYjsClient: { ydoc: { getText(name: string): { insert(idx: number, text: string): void } } };
          }
        ).__e2eYjsClient;
        client.ydoc.getText("content").insert(0, marker);
      }, yjsLiveMarker);

      await expect
        .poll(() =>
          pageB.evaluate(() =>
            (
              window as unknown as {
                __e2eYjsClient: { ydoc: { getText(name: string): { toString(): string } } };
              }
            ).__e2eYjsClient.ydoc
              .getText("content")
              .toString(),
          ),
        )
        .toContain(yjsLiveMarker);

      // Revoke Peer B's scoped API token -> server must evict active Yjs peer immediately with close code 4001
      const revokeRes = await apiJson<{ ok: boolean }>(
        request,
        "POST",
        `/api/v1/tokens/${encodeURIComponent(tokenB.token.id)}/revoke`,
      );
      expect(revokeRes.status).toBe(200);

      await expect
        .poll(() =>
          pageB.evaluate(() => {
            const closes = (
              window as unknown as {
                __e2eWsCloses: Array<{ readonly url: string; readonly code: number; readonly reason: string }>;
              }
            ).__e2eWsCloses;
            return closes.find((c) => c.url.includes("/api/v1/sync/")) ?? null;
          }),
        )
        .toMatchObject({ code: 4001 });

      await expect
        .poll(() =>
          pageB.evaluate(
            () => (window as unknown as { __e2eYjsClient: { getStatus(): string } }).__e2eYjsClient.getStatus(),
          ),
        )
        .toBe("offline");

      // Peer B reloading the document after token revocation must be blocked by AuthGate (no document content)
      await pageB.reload();
      await expect(pageB.getByText("Initial collaborative paragraph.")).toHaveCount(0);
      await expect(pageB.getByRole("button", { name: /登录|使用令牌进入|Sign in/i }).first()).toBeVisible();

      // Cleanup live Yjs client handles
      await pageA.evaluate(() =>
        (window as unknown as { __e2eYjsClient?: { disconnect(): Promise<void> } }).__e2eYjsClient?.disconnect(),
      );
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test("2. Real offline capture with setOffline(true) survives reload and auto-replays to DB on setOffline(false)", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("offline-replay");
    const offlineTitle = `OfflineSavedDoc-${suffix}`;
    const offlineBody = `Offline persisted body content ${suffix}`;

    const scopedToken = await seeder.createToken({
      name: `OfflineQC-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const context = await browser.newContext({ baseURL: appOrigin, locale: "zh-CN" });
    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);

      // Seed QuickCapture connection settings in localStorage before loading /quick-capture
      await page.addInitScript(
        ({ origin, token }) => {
          window.localStorage.setItem("inkade:desktop:serverUrl", origin);
          window.localStorage.setItem("inkade:desktop:token", token);
          window.localStorage.setItem("inkade:desktop:spaceId", "spc_research");
        },
        { origin: appOrigin, token: scopedToken.rawToken },
      );

      // Load online first so Service Worker precaches shell & QuickCapture caches spaces
      await page.goto("/quick-capture");
      const composer = page.locator('[data-testid="quick-capture-page-composer"] .ProseMirror');
      await expect(composer).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const raw = window.localStorage.getItem("inkade:qc-cached-spaces:v1");
            return raw ? (JSON.parse(raw) as unknown[]).length : 0;
          }),
        )
        .toBeGreaterThan(0);

      // Wait for Service Worker registration & activation so reload() runs genuinely offline
      await expect
        .poll(async () =>
          page.evaluate(async () => {
            if (!("serviceWorker" in navigator)) return false;
            const reg = await navigator.serviceWorker.getRegistration();
            return Boolean(reg?.active);
          }),
        )
        .toBe(true);
      const hasController = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
      if (!hasController) {
        await page.reload();
        await expect(composer).toBeVisible();
      }
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

      // Disconnect network completely via Playwright CDP offline emulation
      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

      // Fill title + rich composer content and submit while offline
      const titleInput = page.locator('input[type="text"]').first();
      await titleInput.fill(offlineTitle);
      await composer.click();
      await page.keyboard.insertText(offlineBody);
      await page.locator('button[type="submit"]').click();

      // Offline badge must appear and local queue must persist the pending create_document mutation
      await expect(page.getByTestId("qc-offline-queued-badge")).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const raw = window.localStorage.getItem("inkade:qc-offline-queue:v1");
            return raw ? (JSON.parse(raw) as Array<{ input?: { title?: string } }>).length : 0;
          }),
        )
        .toBe(1);

      // Reload while STILL truly offline (served by Workbox SW) and confirm local queued draft survives
      await page.reload();
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      await expect(page.getByTestId("qc-offline-queued-badge")).toBeVisible();

      // Confirm server DB does not yet contain the offline document before reconnect
      const beforeDocs = await apiJson<{ documents: Array<{ readonly id: string; readonly title: string }> }>(
        request,
        "GET",
        "/api/v1/documents?limit=100",
      );
      expect(beforeDocs.status).toBe(200);
      expect(beforeDocs.body.documents.some((d) => d.title === offlineTitle)).toBe(false);

      // Reconnect network -> online event triggers automatic offline queue replay to SQLite DB
      await context.setOffline(false);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
      // Dispatch explicit online event if Chromium's CDP toggle did not emit it synchronously
      await page.evaluate(() => window.dispatchEvent(new Event("online")));

      await expect(page.getByTestId("qc-offline-queued-badge")).toHaveCount(0);

      let syncedDocId: string | null = null;
      await expect
        .poll(async () => {
          const afterDocs = await apiJson<{
            documents: Array<{ readonly id: string; readonly title: string }>;
          }>(request, "GET", "/api/v1/documents?limit=100");
          const match = afterDocs.body.documents.find((d) => d.title === offlineTitle);
          if (match) syncedDocId = match.id;
          return Boolean(match);
        })
        .toBe(true);

      expect(syncedDocId).toBeTruthy();
      seeder.trackDocument(syncedDocId!);

      const persistedDoc = await apiJson<{ document: { readonly contentMarkdown: string } }>(
        request,
        "GET",
        `/api/v1/documents/${encodeURIComponent(syncedDocId!)}`,
      );
      expect(persistedDoc.status).toBe(200);
      expect(persistedDoc.body.document.contentMarkdown).toContain(offlineBody);
    } finally {
      await context.setOffline(false).catch(() => undefined);
      await context.close();
    }
  });

  test("3. Outline Tab indent, Shift+Tab outdent, and Mod+Z undo preserve AdeThreadBinding.nodeId and DB tree order across reload", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("out-bind");
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "outline",
      title: `OutlineBindingGuard-${suffix}`,
    });

    const nodeARes = await apiJson<{ node: OutlineNodeDto }>(request, "POST", "/api/v1/outline-nodes", {
      data: { documentId: doc.id, parentNodeId: null, contentMarkdown: `锚点父节点A-${suffix}` },
    });
    expect(nodeARes.status).toBe(201);
    const nodeA = nodeARes.body.node;

    const nodeBRes = await apiJson<{ node: OutlineNodeDto }>(request, "POST", "/api/v1/outline-nodes", {
      data: { documentId: doc.id, parentNodeId: null, contentMarkdown: `受保护绑定节点B-${suffix}` },
    });
    expect(nodeBRes.status).toBe(201);
    const nodeB = nodeBRes.body.node;

    const nodeCRes = await apiJson<{ node: OutlineNodeDto }>(request, "POST", "/api/v1/outline-nodes", {
      data: { documentId: doc.id, parentNodeId: null, contentMarkdown: `尾节点C-${suffix}` },
    });
    expect(nodeCRes.status).toBe(201);
    const nodeC = nodeCRes.body.node;

    const binding = await seeder.createBinding<ThreadBindingDto>({
      documentId: doc.id,
      nodeId: nodeB.id,
      adeKind: "bb",
      externalThreadId: `thr_outline_keep_${suffix}`,
      title: `Preserve Binding ${suffix}`,
      status: "running",
    });
    expect(binding.nodeId).toBe(nodeB.id);

    await page.goto(`/docs/${doc.id}`);
    const outliner = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(outliner).toBeVisible();

    const itemA = outliner.locator(`[data-outline-item][data-node-id="${nodeA.id}"]`);
    const itemB = outliner.locator(`[data-outline-item][data-node-id="${nodeB.id}"]`);
    const itemC = outliner.locator(`[data-outline-item][data-node-id="${nodeC.id}"]`);
    await expect(itemA).toBeVisible();
    await expect(itemB).toBeVisible();
    await expect(itemC).toBeVisible();

    // 1. Focus node B and execute Tab (indent under A) -> wait for server batch persistence
    await itemB.locator("[data-outline-paragraph]").first().click();
    await page.keyboard.press("Tab");
    const nestedB = itemA.locator(`.inkade-pm-content > [data-outline-item][data-node-id="${nodeB.id}"]`);
    await expect(nestedB).toBeVisible();

    await expect
      .poll(async () => {
        const res = await apiJson<{ nodes: OutlineNodeDto[] }>(
          request,
          "GET",
          `/api/v1/documents/${encodeURIComponent(doc.id)}/nodes`,
        );
        return res.body.nodes.find((n) => n.id === nodeB.id)?.parentNodeId ?? null;
      })
      .toBe(nodeA.id);

    // 2. Mod+Z undo reverts the indent back to root while preserving stable nodeId
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect(nestedB).toHaveCount(0);
    await expect(itemB).toBeVisible();
    await expect(page.getByRole("button", { name: "重做" })).toBeEnabled();

    await expect
      .poll(async () => {
        const res = await apiJson<{ nodes: OutlineNodeDto[] }>(
          request,
          "GET",
          `/api/v1/documents/${encodeURIComponent(doc.id)}/nodes`,
        );
        const found = res.body.nodes.find((n) => n.id === nodeB.id);
        return found ? found.parentNodeId : "__MISSING__";
      })
      .toBeNull();

    // 3. Re-indent with Tab, outdent with Shift+Tab, and re-indent with Tab to persist a non-trivial nested tree
    await page.keyboard.press("Tab");
    await expect(nestedB).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(nestedB).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(nestedB).toBeVisible();

    await expect
      .poll(async () => {
        const res = await apiJson<{ nodes: OutlineNodeDto[] }>(
          request,
          "GET",
          `/api/v1/documents/${encodeURIComponent(doc.id)}/nodes`,
        );
        return res.body.nodes.find((n) => n.id === nodeB.id)?.parentNodeId ?? null;
      })
      .toBe(nodeA.id);

    // Reload and verify DOM + DB tree order AND intact AdeThreadBinding.nodeId
    await page.reload();
    const reloadedOutliner = page.locator(".inkade-pm-outliner .ProseMirror");
    await expect(reloadedOutliner).toBeVisible();
    const reloadedA = reloadedOutliner.locator(`[data-outline-item][data-node-id="${nodeA.id}"]`);
    const reloadedNestedB = reloadedA.locator(
      `.inkade-pm-content > [data-outline-item][data-node-id="${nodeB.id}"]`,
    );
    await expect(reloadedNestedB).toBeVisible();

    const finalNodesRes = await apiJson<{ nodes: OutlineNodeDto[] }>(
      request,
      "GET",
      `/api/v1/documents/${encodeURIComponent(doc.id)}/nodes`,
    );
    expect(finalNodesRes.status).toBe(200);
    const rootIds = finalNodesRes.body.nodes
      .filter((n) => n.parentNodeId === null)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((n) => n.id);
    expect(rootIds).toEqual([nodeA.id, nodeC.id]);
    const persistedB = finalNodesRes.body.nodes.find((n) => n.id === nodeB.id);
    expect(persistedB?.parentNodeId).toBe(nodeA.id);

    const bindingsRes = await apiJson<{ bindings: ThreadBindingDto[] }>(
      request,
      "GET",
      `/api/v1/thread-bindings?documentId=${encodeURIComponent(doc.id)}`,
    );
    expect(bindingsRes.status).toBe(200);
    const persistedBinding = bindingsRes.body.bindings.find((b) => b.id === binding.id);
    expect(persistedBinding).toBeDefined();
    expect(persistedBinding?.nodeId).toBe(nodeB.id);
  });

  test("4. Embed readonly=1 emits zero PATCH requests on typing and rejects single-use embedTicket replay", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("embed-sec");
    const docTitle = `EmbedReadOnlyDoc-${suffix}`;
    const docBodyText = `Readonly embed body ${suffix}`;
    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: `# ${docTitle}\n\n${docBodyText}\n`,
    });

    const tokenCreated = await seeder.createToken({
      name: `EmbedSec-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const ticketRes = await apiJson<{ ticket: string }>(
      request,
      "POST",
      "/api/v1/auth/embed-ticket",
      { token: tokenCreated.rawToken },
    );
    expect(ticketRes.status).toBe(201);
    const singleUseTicket = ticketRes.body.ticket;

    // 1. First redeem succeeds in Context 1 under readonly=1 and typing produces 0 PATCH requests
    const ctx1 = await browser.newContext({ baseURL: appOrigin, locale: "zh-CN" });
    try {
      const page1 = await ctx1.newPage();
      await resetClientAppearanceAndLocale(page1);

      let patchRequests = 0;
      page1.on("request", (req) => {
        if (req.method() === "PATCH" && req.url().includes(`/api/v1/documents/${doc.id}`)) {
          patchRequests += 1;
        }
      });

      const firstExchangePromise = page1.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/auth/embed-ticket/exchange") &&
          res.request().method() === "POST",
      );
      await page1.goto(
        `/docs/${doc.id}?embed=1&chrome=none&readonly=1&embedTicket=${encodeURIComponent(singleUseTicket)}`,
      );
      expect((await firstExchangePromise).status()).toBe(200);

      const bodyParagraph = page1.getByText(docBodyText);
      await expect(bodyParagraph).toBeVisible();
      await expect.poll(() => page1.evaluate(() => window.location.search)).not.toContain("embedTicket");
      await expect(page1.locator('.ProseMirror[contenteditable="true"]')).toHaveCount(0);
      await expect(
        page1.locator('[data-testid="document-inline-title"][contenteditable="true"]'),
      ).toHaveCount(0);

      await bodyParagraph.click();
      await page1.keyboard.type("ILLEGAL_READONLY_TYPING");
      await waitForTwoFrames(page1);

      await expect(page1.locator("body")).not.toContainText("ILLEGAL_READONLY_TYPING");
      expect(patchRequests).toBe(0);

      const serverDoc = await apiJson<{ document: { readonly contentMarkdown: string } }>(
        request,
        "GET",
        `/api/v1/documents/${encodeURIComponent(doc.id)}`,
      );
      expect(serverDoc.status).toBe(200);
      expect(serverDoc.body.document.contentMarkdown).not.toContain("ILLEGAL_READONLY_TYPING");
    } finally {
      await ctx1.close();
    }

    // 2. Replaying the already-redeemed embedTicket in a fresh Context 2 must be explicitly rejected (401 + AuthGate)
    const ctx2 = await browser.newContext({ baseURL: appOrigin, locale: "zh-CN" });
    try {
      const page2 = await ctx2.newPage();
      await resetClientAppearanceAndLocale(page2);
      // Install a revoked/non-existent token sentinel so localAutoAuth cannot mask the rejected embedTicket
      await page2.addInitScript(() => {
        window.localStorage.setItem("inkade:auth-token", "ink_invalid_replay_sentinel");
      });

      const replayExchangePromise = page2.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/auth/embed-ticket/exchange") &&
          res.request().method() === "POST",
      );
      await page2.goto(
        `/docs/${doc.id}?embed=1&chrome=none&readonly=1&embedTicket=${encodeURIComponent(singleUseTicket)}`,
      );

      const replayExchangeRes = await replayExchangePromise;
      expect(replayExchangeRes.status()).toBe(401);

      // Compact embed AuthGate rejects entry with explicit ticket error and never renders document content
      await expect(page2.getByTestId("embed-compact-auth")).toBeVisible();
      await expect(page2.getByTestId("embed-compact-auth")).toContainText(
        /Invalid or expired embed ticket/i,
      );
      await expect(page2.getByText(docBodyText)).toHaveCount(0);

      const mintedEmbedToken = await page2.evaluate(() =>
        window.sessionStorage.getItem("inkade:embed:access_token"),
      );
      expect(mintedEmbedToken).toBeNull();
    } finally {
      await ctx2.close();
    }
  });
});
