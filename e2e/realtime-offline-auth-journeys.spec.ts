import { SYNC_WIRE_PROTOCOL_VERSION } from "../packages/core/src/types/sync.ts";
import { sha256Hex } from "../packages/core/src/sync/hash.ts";
import {
  apiJson,
  expect,
  MOD_KEY,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { waitForTwoFrames } from "./helpers/ui.ts";
import { inspectPhysicalBrowserStorage, inspectSyncSqlite } from "./helpers/sqlite-diagnostics.ts";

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
  readonly target: { readonly entityType: string; readonly entityId: string };
  readonly anchor?: Record<string, unknown> | null;
  readonly externalThreadId: string;
  readonly status: string;
}

test.describe("Wave 2 P0 Real-Browser E2E Journeys: Realtime Sync Poke, Offline Replay, Outline Bindings & Embed Security", () => {
  test("1. Dual-BrowserContext SSE sync.poke + /api/v1/sync/push propagation + 401 TOKEN_REVOKED eviction", async ({
    browser,
    request,
    seeder,
    baseURL,
  }) => {
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("sync-rt");
    const docTitle = `RealtimeSyncPoke-${suffix}`;
    const initialBody = "Initial collaborative paragraph.";
    const initialMarkdown = `# ${docTitle}\n\n${initialBody}\n`;
    const initialSha256 = sha256Hex(initialMarkdown);
    const syncLiveMarker = `SyncPokePayload-${suffix}`;
    const updatedMarkdown = `# ${docTitle}\n\n${initialBody}\n\n${syncLiveMarker}\n`;
    const updatedSha256 = sha256Hex(updatedMarkdown);

    const doc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: initialMarkdown,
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

      const installToken = async (
        targetPage: import("@playwright/test").Page,
        rawToken: string,
      ) => {
        await targetPage.addInitScript((tok) => {
          window.localStorage.setItem("inkade:auth-token", tok);
        }, rawToken);
      };

      await installToken(pageA, tokenA.rawToken);
      await installToken(pageB, tokenB.rawToken);

      const peerBSseOpen = pageB.waitForResponse(
        (res) => res.url().includes("/api/v1/events") && res.status() === 200,
      );
      const peerBInitialPull = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/sync/pull") &&
          res.request().method() === "POST" &&
          res.status() === 200,
      );

      await Promise.all([pageA.goto(`/docs/${doc.id}`), pageB.goto(`/docs/${doc.id}`)]);
      await expect(pageA.getByText(initialBody)).toBeVisible();
      await expect(pageB.getByText(initialBody)).toBeVisible();
      await Promise.all([peerBSseOpen, peerBInitialPull]);
      await expect(pageB.locator('[data-testid="sync-status-pill"][data-sync-quiet="true"]')).toBeVisible();

      // Context A pushes prose.patch via /api/v1/sync/push -> server publishes SSE sync.poke -> Context B pulls and renders update
      const peerAPokePull = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/sync/pull") &&
          res.request().method() === "POST" &&
          res.status() === 200,
      );

      const pushOutcome = await pageA.evaluate(
        async ({ origin, token, docId, baseSha256, markdown, sha256, unique, protocolVersion }) => {
          const res = await fetch(`${origin}/api/v1/sync/push`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              clientId: `cli_e2e_${unique}`,
              protocolVersion,
              mutations: [
                {
                  mutationId: `mut_e2e_${unique}`,
                  clientId: `cli_e2e_${unique}`,
                  clientSeq: 1,
                  partitionKey: `doc:${docId}`,
                  createdAt: new Date().toISOString(),
                  op: {
                    op: "prose.patch",
                    documentId: docId,
                    baseVersion: 1,
                    baseContentSha256: baseSha256,
                    contentMarkdown: markdown,
                    contentSha256: sha256,
                    referencedAttachmentIds: [],
                  },
                },
              ],
            }),
          });
          return { status: res.status, body: (await res.json()) as { results?: Array<{ status: string }> } };
        },
        {
          origin: appOrigin,
          token: tokenA.rawToken,
          docId: doc.id,
          baseSha256: initialSha256,
          markdown: updatedMarkdown,
          sha256: updatedSha256,
          unique: suffix,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        },
      );
      expect(pushOutcome.status).toBe(200);
      expect(pushOutcome.body.results?.[0]?.status).toBe("applied");

      await peerAPokePull;
      await expect(pageB.getByText(syncLiveMarker)).toBeVisible();

      // Revoke Peer B's scoped API token -> next sync pull receives 401 TOKEN_REVOKED, wipes replica IDB, and evicts to AuthGate
      const revokeRes = await apiJson<{ ok: boolean }>(
        request,
        "POST",
        `/api/v1/tokens/${encodeURIComponent(tokenB.token.id)}/revoke`,
      );
      expect(revokeRes.status).toBe(200);

      const revokedPullPromise = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/sync/pull") &&
          res.request().method() === "POST" &&
          res.status() === 401,
      );
      await pageB.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const revokedPullRes = await revokedPullPromise;
      const revokedPullBody = (await revokedPullRes.json()) as { error?: { code?: string } };
      expect(revokedPullBody.error?.code).toBe("TOKEN_REVOKED");

      await expect(pageB.getByText(syncLiveMarker)).toHaveCount(0);
      await expect(pageB.getByRole("button", { name: /登录|使用令牌进入|Sign in/i }).first()).toBeVisible();

      // Verify Peer B's SQLite diagnostics, OPFS files, IDB VFS/legacy stores, and CacheStorage were wiped clean on TOKEN_REVOKED
      await expect
        .poll(
          async () => {
            const sqliteState = await inspectSyncSqlite(pageB);
            const physical = await inspectPhysicalBrowserStorage(pageB);
            const inkadeOpfsLeftovers = [
              ...physical.opfsRootEntries.filter((n) => n.startsWith("inkade-")),
              ...physical.opfsBlobFiles.map((f) => f.path),
            ];
            const inkadeIdbLeftovers = physical.idbNames.filter(
              (n) =>
                n.startsWith("inkade_replica_") ||
                n.startsWith("inkade_outbox_") ||
                n.startsWith("inkade-idb-") ||
                n.startsWith("inkade-blobs-"),
            );
            const inkadeCacheLeftovers = physical.cacheNames.filter((n) =>
              n.startsWith("inkade-att-"),
            );
            return {
              replicaEntityCount: sqliteState.replicaEntityCount,
              activeNamespaces: sqliteState.activeNamespaces.length,
              opfsCount: inkadeOpfsLeftovers.length,
              idbCount: inkadeIdbLeftovers.length,
              cacheCount: inkadeCacheLeftovers.length,
            };
          },
          { timeout: 15_000 },
        )
        .toEqual({
          replicaEntityCount: 0,
          activeNamespaces: 0,
          opfsCount: 0,
          idbCount: 0,
          cacheCount: 0,
        });

      // Peer B reloading the document after token revocation must remain blocked by AuthGate (no document content)
      await pageB.reload();
      await expect(pageB.getByText(initialBody)).toHaveCount(0);
      await expect(pageB.getByText(syncLiveMarker)).toHaveCount(0);
      await expect(pageB.getByRole("button", { name: /登录|使用令牌进入|Sign in/i }).first()).toBeVisible();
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

      // Offline badge must appear via the unified SyncEngine IndexedDB Outbox (zero legacy localStorage queue)
      await expect(page.getByTestId("qc-offline-queued-badge")).toBeVisible();
      await expect(page.getByTestId("qc-offline-queued-badge")).toContainText("1");
      const legacyQueueKey = await page.evaluate(() =>
        window.localStorage.getItem("inkade:qc-offline-queue:v1"),
      );
      expect(legacyQueueKey).toBeNull();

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
      target: { entityType: "outline_node", entityId: nodeB.id },
      spaceId: "spc_research",
      adeKind: "bb",
      externalThreadId: `thr_outline_keep_${suffix}`,
      title: `Preserve Binding ${suffix}`,
      status: "running",
    });
    expect(binding.target.entityType).toBe("outline_node");
    expect(binding.target.entityId).toBe(nodeB.id);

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
      `/api/v1/thread-bindings?targetType=outline_node&targetId=${encodeURIComponent(nodeB.id)}`,
    );
    expect(bindingsRes.status).toBe(200);
    const persistedBinding = bindingsRes.body.bindings.find((b) => b.id === binding.id);
    expect(persistedBinding).toBeDefined();
    expect(persistedBinding?.target.entityType).toBe("outline_node");
    expect(persistedBinding?.target.entityId).toBe(nodeB.id);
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

      // Compact embed AuthGate rejects entry with localized unauthorized copy (no double-wrap) and never renders document content
      await expect(page2.getByTestId("embed-compact-auth")).toBeVisible();
      await expect(page2.getByTestId("embed-compact-auth")).toContainText(
        /登录状态已失效|Authentication is required/i,
      );
      await expect(page2.getByTestId("embed-compact-auth")).not.toContainText(
        /发生未知错误|Something went wrong/i,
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
