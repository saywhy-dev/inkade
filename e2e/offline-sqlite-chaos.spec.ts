import type { Page } from "@playwright/test";
import {
  apiJson,
  expect,
  MOD_KEY,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { openCommandPalette, waitForTwoFrames } from "./helpers/ui.ts";
import {
  inspectPhysicalBrowserStorage,
  inspectSyncSqlite,
  waitForReplicaReady,
  waitForSwControl,
} from "./helpers/sqlite-diagnostics.ts";

interface TokenScopePayload {
  readonly permission: "read" | "write";
  readonly spaceIds: readonly string[];
  readonly includeDescendants?: boolean;
  readonly denyHardDelete?: boolean;
}

const VALID_1X1_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function makeSizedPngBuffer(targetBytes: number): Buffer {
  const base = Buffer.from(VALID_1X1_PNG_BASE64, "base64");
  if (targetBytes <= base.byteLength) return base;
  const out = Buffer.alloc(targetBytes, 0x41);
  base.copy(out, 0);
  return out;
}

async function readPopoverRoleText(page: Page): Promise<string> {
  const popover = page.getByTestId("sync-status-popover");
  if ((await popover.count()) === 0 || !(await popover.isVisible())) {
    await page.getByTestId("sync-status-pill").first().click();
    await expect(popover).toBeVisible({ timeout: 10_000 });
  }
  return popover.innerText();
}

async function triggerSyncNowFromPopover(page: Page): Promise<void> {
  const popover = page.getByTestId("sync-status-popover");
  if ((await popover.count()) === 0 || !(await popover.isVisible())) {
    await page.getByTestId("sync-status-pill").first().click();
    await expect(popover).toBeVisible({ timeout: 10_000 });
  }
  const syncNowBtn = popover.getByRole("button", { name: /立即同步|Sync now/i });
  await expect(syncNowBtn).toBeEnabled({ timeout: 10_000 });
  await syncNowBtn.click();
}

async function ensureEditorStaticToolbar(page: Page): Promise<void> {
  const toolbar = page.locator('[data-testid="editor-static-toolbar"]').first();
  if (await toolbar.isVisible()) return;
  await page.getByRole("button", { name: /更多文档操作|More document actions/i }).click();
  await page.getByRole("menuitemcheckbox", { name: /切换格式工具栏|Toggle formatting toolbar/i }).click();
  await expect(toolbar).toBeVisible({ timeout: 10_000 });
}

async function uploadOfflinePngInEditor(
  page: Page,
  filename: string,
  buffer: Buffer,
): Promise<void> {
  await ensureEditorStaticToolbar(page);
  const toolbarBtn = page
    .locator('[data-testid="editor-static-toolbar"]')
    .getByRole("button", { name: /图片|Image/i })
    .first();
  await expect(toolbarBtn).toBeVisible({ timeout: 10_000 });
  await toolbarBtn.click();

  const fileInput = page.locator('input[type="file"][accept="image/*"]').first();
  await expect(fileInput).toBeAttached({ timeout: 10_000 });
  await fileInput.setInputFiles({
    name: filename,
    mimeType: "image/png",
    buffer,
  });
}

test.describe("V3.4b · Real Chromium Web SQLite, OPFS/IDB VFS, Multi-Tab RPC & Physical Wipe Chaos", () => {
  test("1 · Zero COOP/COEP headers on HTML + Worker/WASM and OPFSCoopSyncVFS boots on sync wa-sqlite.wasm", async ({
    page,
    request,
    seeder,
  }) => {
    const observedHeaders: Array<{
      readonly url: string;
      readonly coop: string | null;
      readonly coep: string | null;
    }> = [];
    let sawWorkerAsset = false;
    let sawSyncWasm = false;
    let sawAsyncWasm = false;

    page.on("response", async (res) => {
      const url = res.url();
      const rt = res.request().resourceType();
      const fallbackHeaders: Record<string, string> = {};
      const headers = await res.allHeaders().catch(() => fallbackHeaders);
      const coop = headers["cross-origin-opener-policy"] ?? null;
      const coep = headers["cross-origin-embedder-policy"] ?? null;
      if (rt === "document" || url.includes("sync-sqlite.worker") || url.includes("wa-sqlite")) {
        observedHeaders.push({ url, coop, coep });
      }
      if (url.includes("sync-sqlite.worker")) sawWorkerAsset = true;
      if (/wa-sqlite(?!-async).*\.wasm/i.test(url)) sawSyncWasm = true;
      if (/wa-sqlite-async.*\.wasm/i.test(url)) sawAsyncWasm = true;
    });

    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `COOP Header Check ${uniqueSuffix("sp")}`, icon: "book" } },
    );
    expect(spRes.status).toBe(201);
    seeder.trackSpace(spRes.body.space.id);

    const doc = await seeder.createDocument({
      spaceId: spRes.body.space.id,
      kind: "article",
      title: `OPFS Sync Probe ${uniqueSuffix("doc")}`,
      contentMarkdown: "# OPFS Sync Probe\n\nBaseline content without COOP/COEP.",
    });

    await resetClientAppearanceAndLocale(page);
    await page.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
    await waitForSwControl(page);
    await waitForReplicaReady(page);

    const sqlite = await inspectSyncSqlite(page);
    expect(sqlite.entries.length).toBeGreaterThanOrEqual(1);
    const activeSqlite = sqlite.entries.find((entry) => entry.sqlite !== null)?.sqlite;
    expect(activeSqlite).toBeDefined();
    expect(activeSqlite?.vfsKind).toBe("opfs");
    expect(activeSqlite?.wasmKind).toBe("sync");
    expect(activeSqlite?.journalMode.toUpperCase()).toBe("DELETE");
    expect(activeSqlite?.pragmas.autoVacuum).toBe(2);
    expect(activeSqlite?.pragmas.foreignKeys).toBe(1);
    expect(activeSqlite?.pragmas.cacheSize).toBe(-8000);
    expect(activeSqlite?.fallbackReason).toBeNull();

    const physical = await inspectPhysicalBrowserStorage(page);
    expect(physical.opfsAvailable).toBe(true);
    expect(physical.opfsRootEntries).toContain(activeSqlite?.sqliteFilename ?? "");
    expect(
      physical.idbNames.some(
        (n) => n.startsWith("inkade_replica_") || n.startsWith("inkade_outbox_"),
      ),
    ).toBe(false);

    expect(observedHeaders.length).toBeGreaterThan(0);
    for (const item of observedHeaders) {
      expect(item.coop).toBeNull();
      expect(item.coep).toBeNull();
    }
    expect(sawWorkerAsset || sawSyncWasm).toBe(true);
    expect(sawAsyncWasm).toBe(false);
  });

  test("2 · Multi-tab Follower writes via Leader RPC + local_rpc_dedup and recovers from Leader crash with 0 duplicate writes", async ({
    context,
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `MultiTab RPC ${uniqueSuffix("sp")}`, icon: "book" } },
    );
    expect(spRes.status).toBe(201);
    const spaceId = spRes.body.space.id;
    seeder.trackSpace(spaceId);

    const seedDoc = await seeder.createDocument({
      spaceId,
      kind: "article",
      title: `RPC Seed ${uniqueSuffix("doc")}`,
      contentMarkdown: "# RPC Seed\n\nShared workspace baseline.",
    });

    await context.addInitScript(() => {
      const state = window as unknown as {
        __dropNextLeaderRpcReply?: boolean;
        __droppedLeaderRpcRequestIds?: string[];
      };
      state.__dropNextLeaderRpcReply = false;
      state.__droppedLeaderRpcRequestIds = [];
      const OriginalChannel = globalThis.BroadcastChannel;
      if (typeof OriginalChannel !== "function") return;
      const postMsgDesc = Object.getOwnPropertyDescriptor(OriginalChannel.prototype, "postMessage");
      const rawOrigPostMessage: unknown = postMsgDesc?.value;
      if (typeof rawOrigPostMessage !== "function") return;
      OriginalChannel.prototype.postMessage = function (
        this: BroadcastChannel,
        message: unknown,
      ): void {
        if (
          state.__dropNextLeaderRpcReply &&
          this.name.startsWith("inkade_tab_rpc_") &&
          typeof message === "object" &&
          message !== null &&
          "kind" in message &&
          (message as { kind?: unknown }).kind === "rpc_mutation_response"
        ) {
          state.__dropNextLeaderRpcReply = false;
          const reqId = (message as { requestId?: unknown }).requestId;
          if (typeof reqId === "string") {
            state.__droppedLeaderRpcRequestIds?.push(reqId);
          }
          return;
        }
        Reflect.apply(rawOrigPostMessage, this, [message]);
      };
    });

    // Tab 1 acquires Web Locks Leader first
    await resetClientAppearanceAndLocale(page);
    await page.goto(`/docs/${seedDoc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
    await waitForSwControl(page);
    await waitForReplicaReady(page);
    expect(await readPopoverRoleText(page)).toContain("主标签页");

    // Tab 2 joins as Follower
    const followerPage = await context.newPage();
    await resetClientAppearanceAndLocale(followerPage);
    await followerPage.goto(`/docs/${seedDoc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
    await waitForReplicaReady(followerPage);
    expect(await readPopoverRoleText(followerPage)).toContain("从标签页");

    // Go offline in the shared BrowserContext
    await context.setOffline(true);
    await expect.poll(() => followerPage.evaluate(() => navigator.onLine)).toBe(false);

    // 1. Normal Follower -> Leader RPC write (creates Doc A via UI while Follower)
    const suffix = uniqueSuffix("rpc");
    const followerDocATitle = `Follower RPC DocA ${suffix}`;
    await followerPage.goto("/docs/new", { waitUntil: "domcontentloaded" });
    const titleElA = followerPage.locator('[data-testid="document-inline-title"]').first();
    await expect(titleElA).toBeVisible({ timeout: 15_000 });
    await titleElA.click();
    await followerPage.keyboard.type(followerDocATitle, { delay: 10 });
    await followerPage.keyboard.press("Enter");
    await expect.poll(() => followerPage.url(), { timeout: 15_000 }).toContain("/docs/doc_");
    const docAId = new URL(followerPage.url()).pathname.split("/").pop() ?? "";
    seeder.trackDocument(docAId);

    await expect
      .poll(async () => {
        const leaderDiag = await inspectSyncSqlite(page);
        return {
          rpcDedupCount: leaderDiag.rpcDedupCount,
          hasDocA: leaderDiag.outboxMutations.some((m) => m.entityId === docAId),
        };
      })
      .toEqual({ rpcDedupCount: 1, hasDocA: true });

    // 2. Arm Leader reply drop AFTER Leader commits OPFS tx, write Doc B on Follower, then crash Leader
    await page.evaluate(() => {
      (window as unknown as { __dropNextLeaderRpcReply: boolean }).__dropNextLeaderRpcReply = true;
    });

    const followerDocBTitle = `Follower Crash DocB ${suffix}`;
    await followerPage.goto("/docs/new", { waitUntil: "domcontentloaded" });
    const titleElB = followerPage.locator('[data-testid="document-inline-title"]').first();
    await expect(titleElB).toBeVisible({ timeout: 15_000 });
    await titleElB.click();
    await followerPage.keyboard.type(followerDocBTitle, { delay: 10 });
    await followerPage.keyboard.press("Enter");
    await expect.poll(() => followerPage.url(), { timeout: 15_000 }).toContain("/docs/doc_");
    const docBId = new URL(followerPage.url()).pathname.split("/").pop() ?? "";
    seeder.trackDocument(docBId);

    // Wait until Leader committed Doc B inside runWithRpcDedup and its rpc_response was intercepted, then crash Leader
    await page.waitForFunction(
      () =>
        ((window as unknown as { __droppedLeaderRpcRequestIds?: string[] })
          .__droppedLeaderRpcRequestIds?.length ?? 0) >= 1,
      undefined,
      { timeout: 15_000 },
    );
    const droppedReqId = await page.evaluate(
      () =>
        (window as unknown as { __droppedLeaderRpcRequestIds?: string[] })
          .__droppedLeaderRpcRequestIds?.[0] ?? "",
    );
    expect(droppedReqId.length).toBeGreaterThan(0);

    // Abruptly crash Leader tab BEFORE Follower receives attempt 0 reply
    await page.close();

    // Follower promotes to Leader and retries with identical requestId -> deduplicated via local_rpc_dedup!
    await expect
      .poll(async () => {
        const txt = await readPopoverRoleText(followerPage);
        return txt.includes("主标签页");
      })
      .toBe(true);

    await expect
      .poll(
        async () => {
          const sqlite = await inspectSyncSqlite(followerPage);
          const docAMuts = sqlite.outboxMutations.filter((m) => m.entityId === docAId);
          const docBMuts = sqlite.outboxMutations.filter((m) => m.entityId === docBId);
          return {
            docACount: docAMuts.length,
            docBCount: docBMuts.length,
            dedupHit: sqlite.rpcDedup.some((r) => r.requestId === droppedReqId),
            totalRpcDedup: sqlite.rpcDedupCount,
          };
        },
        { timeout: 20_000 },
      )
      .toEqual({ docACount: 1, docBCount: 1, dedupHit: true, totalRpcDedup: 2 });

    // Reconnect promoted Leader and confirm zero duplicates in server DB
    await context.setOffline(false);
    await followerPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await triggerSyncNowFromPopover(followerPage);

    await expect
      .poll(async () => (await inspectSyncSqlite(followerPage)).outboxMutationCount, {
        timeout: 25_000,
      })
      .toBe(0);

    await expect
      .poll(
        async () => {
          const docsRes = await apiJson<{
            readonly documents: readonly { readonly id: string; readonly title: string }[];
          }>(request, "GET", "/api/v1/documents?limit=200");
          const matchingA = docsRes.body.documents.filter((d) => d.title === followerDocATitle);
          const matchingB = docsRes.body.documents.filter((d) => d.title === followerDocBTitle);
          return { aLen: matchingA.length, bLen: matchingB.length };
        },
        { timeout: 25_000 },
      )
      .toEqual({ aLen: 1, bLen: 1 });
  });

  test("3 · Private-mode OPFS SecurityError falls back to IDBBatchAtomicVFS + wa-sqlite-async.wasm with offline RW and FTS5 search", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("idbfb");
    const uniqueFtsToken = `IDBPRIVATEFTS${suffix.replace(/[^a-zA-Z0-9]/g, "")}`;
    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `IDB Fallback ${suffix}`, icon: "book" } },
    );
    expect(spRes.status).toBe(201);
    seeder.trackSpace(spRes.body.space.id);

    const doc = await seeder.createDocument({
      spaceId: spRes.body.space.id,
      kind: "article",
      title: `Private IDB Note ${suffix}`,
      contentMarkdown: `# Private IDB Note\n\nSearchable marker ${uniqueFtsToken} in IDB VFS.`,
    });

    const privateContext = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      locale: "zh-CN",
    });
    let sawAsyncWasm = false;
    try {
      await privateContext.addInitScript(() => {
        if (typeof navigator !== "undefined" && navigator.storage) {
          Object.defineProperty(navigator.storage, "getDirectory", {
            configurable: true,
            value: () =>
              Promise.reject(new DOMException("Private mode OPFS disabled", "SecurityError")),
          });
        }
      });

      const privatePage = await privateContext.newPage();
      privatePage.on("response", (res) => {
        if (/wa-sqlite-async.*\.wasm/i.test(res.url())) {
          sawAsyncWasm = true;
        }
      });
      await resetClientAppearanceAndLocale(privatePage);
      await privatePage.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      await waitForSwControl(privatePage);
      await waitForReplicaReady(privatePage);
      // Wait for SW idle lazy prewarm manifest to finish caching all lazy chunks (including
      // `GlobalCommandPalette` and its transitive dependencies) before severing network.
      await expect
        .poll(
          () =>
            privatePage.evaluate(async () => {
              const res = await fetch("/prewarm-manifest.json", { cache: "no-store" });
              if (!res.ok) return false;
              const manifest = (await res.json()) as { readonly urls?: readonly string[] };
              const urls = manifest.urls ?? [];
              if (urls.length === 0) return false;
              const cache = await caches.open("inkade-lazy-assets");
              const cachedPaths = new Set((await cache.keys()).map((req) => new URL(req.url).pathname));
              return urls.every((asset) => cachedPaths.has(new URL(asset, location.origin).pathname));
            }),
          { timeout: 20_000 },
        )
        .toBe(true);

      const sqliteOnline = await inspectSyncSqlite(privatePage);
      const idbBackend = sqliteOnline.entries.find((e) => e.sqlite !== null)?.sqlite;
      expect(idbBackend?.vfsKind).toBe("idb");
      expect(idbBackend?.wasmKind).toBe("async");
      expect(idbBackend?.fallbackReason ?? "").toContain("SecurityError");
      expect(sawAsyncWasm).toBe(true);

      const physical = await inspectPhysicalBrowserStorage(privatePage);
      expect(physical.opfsAvailable).toBe(false);
      expect(physical.opfsError ?? "").toContain("SecurityError");
      expect(physical.idbNames.some((n) => n.startsWith("inkade-idb-"))).toBe(true);

      // Go offline and verify both local FTS5 search AND offline read/write durability on IDBBatchAtomicVFS
      await privateContext.setOffline(true);
      await expect.poll(() => privatePage.evaluate(() => navigator.onLine)).toBe(false);

      await openCommandPalette(privatePage, MOD_KEY);
      const cmdInput = privatePage.getByPlaceholder("搜索文档、大纲节点，或运行快捷命令…");
      await expect(cmdInput).toBeVisible({ timeout: 10_000 });
      await cmdInput.fill(uniqueFtsToken);
      await expect(
        privatePage.getByRole("option", { name: new RegExp(`Private IDB Note ${suffix}`) }).first(),
      ).toBeVisible({ timeout: 10_000 });
      await privatePage.keyboard.press("Escape");

      const offlineEditMarker = `IDB-OFFLINE-EDIT-${suffix}`;
      const editor = privatePage.locator(".ProseMirror[contenteditable='true']").first();
      await expect(editor).toBeVisible({ timeout: 10_000 });
      await editor.locator("p").last().click();
      await privatePage.keyboard.press("End");
      await privatePage.keyboard.press("Enter");
      await privatePage.keyboard.insertText(offlineEditMarker);
      await privatePage.keyboard.press(`${MOD_KEY}+s`);

      await expect
        .poll(async () => {
          const sqlite = await inspectSyncSqlite(privatePage);
          return sqlite.outboxMutations.some(
            (m) => m.entityId === doc.id && m.opKind === "prose.patch",
          );
        })
        .toBe(true);

      const sqliteDiag = await inspectSyncSqlite(privatePage);
      expect(JSON.stringify(sqliteDiag)).not.toContain(offlineEditMarker);
      const deepFrozenOk = await privatePage.evaluate(async () => {
        const handle = (
          window as unknown as {
            __INKADE_SYNC_DIAGNOSTICS__?: {
              inspect(): Promise<unknown>;
              inspectAll(): Promise<unknown>;
            };
          }
        ).__INKADE_SYNC_DIAGNOSTICS__;
        if (!handle) return false;
        const isDeepFrozen = (val: unknown): boolean => {
          if (val === null || typeof val !== "object") return true;
          if (!Object.isFrozen(val)) return false;
          return Object.values(val).every((child) => isDeepFrozen(child));
        };
        const [single, all] = await Promise.all([handle.inspect(), handle.inspectAll()]);
        return isDeepFrozen(single) && isDeepFrozen(all);
      });
      expect(deepFrozenOk).toBe(true);

      // Reload offline -> verify IDB VFS persisted the offline edit
      await privatePage.reload({ waitUntil: "domcontentloaded" });
      await waitForReplicaReady(privatePage);
      const reloadedEditor = privatePage.locator(".ProseMirror[contenteditable='true']").first();
      await expect(reloadedEditor).toContainText(offlineEditMarker, { timeout: 15_000 });

      // Come back online -> outbox syncs cleanly onto server
      await privateContext.setOffline(false);
      await privatePage.evaluate(() => window.dispatchEvent(new Event("online")));
      await triggerSyncNowFromPopover(privatePage);

      await expect
        .poll(
          async () => {
            const remote = await apiJson<{
              readonly document: { readonly contentMarkdown: string };
            }>(request, "GET", `/api/v1/documents/${doc.id}`);
            return remote.body.document.contentMarkdown.includes(offlineEditMarker);
          },
          { timeout: 25_000 },
        )
        .toBe(true);
    } finally {
      await privateContext.close();
    }
  });

  test("4 · 20 MiB OPFS spillover + SW CacheStorage offline sandbox serve/eviction + Orphan GC + incremental_vacuum", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("blobgc");
    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `Blob Spillover ${suffix}`, icon: "book" } },
    );
    expect(spRes.status).toBe(201);
    seeder.trackSpace(spRes.body.space.id);

    const doc = await seeder.createDocument({
      spaceId: spRes.body.space.id,
      kind: "article",
      title: `20MiB Attachment Chaos ${suffix}`,
      contentMarkdown: "# Attachment Chaos\n\nInitial text paragraph.",
    });

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      locale: "zh-CN",
    });
    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      await page.clock.install();
      await page.clock.resume();

      await page.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      await waitForSwControl(page);
      await waitForReplicaReady(page);

      const editor = page.locator(".ProseMirror[contenteditable='true']").first();
      await expect(editor).toContainText("Initial text paragraph.", { timeout: 20_000 });
      await waitForTwoFrames(page);

      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

      // 1. Stage a ~512 KiB inline attachment (<= 1 MiB -> lives inside SQLite bytes_blob, expanding SQLite pageCount)
      const inlineBytes = makeSizedPngBuffer(512 * 1024);
      await editor.locator("p").last().click();
      await uploadOfflinePngInEditor(page, `inline-512k-${suffix}.png`, inlineBytes);

      await expect
        .poll(async () => (await inspectSyncSqlite(page)).pendingBlobCount, { timeout: 15_000 })
        .toBe(1);
      const diagWithInline = await inspectSyncSqlite(page);
      const attInlineId = diagWithInline.pendingBlobs[0]?.attachmentId ?? "";
      expect(attInlineId.startsWith("att_")).toBe(true);
      expect(diagWithInline.pendingBlobs[0]?.blobStorageRef).toBeNull();
      const pageCountWithInline =
        diagWithInline.entries.find((e) => e.sqlite !== null)?.sqlite?.pageStats.pageCount ?? 0;
      expect(pageCountWithInline).toBeGreaterThan(100);

      // Remove inline image node from editor offline so it becomes orphaned for GC
      const inlineImageNode = page
        .locator(`[data-type="inkade-image"]:has(img[alt*="inline-512k-${suffix}"])`)
        .first();
      await expect(inlineImageNode).toBeVisible({ timeout: 10_000 });
      await inlineImageNode.locator("figure").hover();
      await inlineImageNode.getByRole("button", { name: /删除图片|Delete image/i }).click();
      await expect(inlineImageNode).toHaveCount(0);

      // 2. Stage a 20 MiB PNG (> 1 MiB -> spills over to OPFS external sidecar + CacheStorage("inkade-att-${ns}"))
      const spilloverBytes = 20 * 1024 * 1024;
      const hugePng = makeSizedPngBuffer(spilloverBytes);
      await editor.locator("p").last().click();
      await uploadOfflinePngInEditor(page, `huge-20m-${suffix}.png`, hugePng);
      const hugeImg = page.locator(`[data-type="inkade-image"] img[alt*="huge-20m-${suffix}"]`).first();
      await expect(hugeImg).toBeVisible({ timeout: 30_000 });

      await expect
        .poll(async () => (await inspectSyncSqlite(page)).externalBlobCount, { timeout: 20_000 })
        .toBe(1);
      await page.keyboard.press(`${MOD_KEY}+s`);

      const diagOffline = await inspectSyncSqlite(page);
      const activeRuntime = diagOffline.entries.find((e) => e.sqlite !== null);
      const activeNs = activeRuntime?.namespace ?? "";
      const hugeBlob = diagOffline.pendingBlobs.find((b) => b.blobStorageRef !== null);
      expect(hugeBlob).toBeDefined();
      const att20mId = hugeBlob?.attachmentId ?? "";
      expect(hugeBlob?.byteSize).toBe(spilloverBytes);
      expect(hugeBlob?.blobStorageRef).toBe(`opfs:inkade-blobs/${activeNs}/${att20mId}`);

      const physicalOffline = await inspectPhysicalBrowserStorage(page);
      expect(physicalOffline.opfsBlobFiles).toContainEqual({
        path: `inkade-blobs/${activeNs}/${att20mId}`,
        size: spilloverBytes,
      });
      const expectedCacheName = `inkade-att-${activeNs}`;
      expect(physicalOffline.cacheNames).toContain(expectedCacheName);

      // Verify offline SW serves the 20 MiB staged attachment directly from CacheStorage with sandbox security headers
      const swOfflineResp = await page.evaluate(
        async ({ attachmentId, cacheBucketName }) => {
          const url = `/api/v1/attachments/${attachmentId}/download`;
          const bucket = await caches.open(cacheBucketName);
          const cachedMatch = await bucket.match(new URL(url, window.location.origin).toString());
          const res = await fetch(url);
          const buf = await res.arrayBuffer();
          return {
            hasCacheEntry: Boolean(cachedMatch),
            status: res.status,
            contentType: res.headers.get("content-type"),
            nosniff: res.headers.get("x-content-type-options"),
            csp: res.headers.get("content-security-policy"),
            byteLength: buf.byteLength,
          };
        },
        { attachmentId: att20mId, cacheBucketName: expectedCacheName },
      );
      expect(swOfflineResp).toEqual({
        hasCacheEntry: true,
        status: 200,
        contentType: "image/png",
        nosniff: "nosniff",
        csp: "sandbox",
        byteLength: spilloverBytes,
      });

      // Confirm <img> element referencing the offline staged 20 MiB PNG rendered cleanly
      await expect(hugeImg).toBeVisible({ timeout: 10_000 });
      await expect
        .poll(() =>
          hugeImg.evaluate((el) => {
            const img = el as HTMLImageElement;
            return img.complete && img.naturalWidth > 0;
          }),
        )
        .toBe(true);

      // Ensure outbox mutation referencing att20mId (and NOT attInlineId) is flushed before reconnecting
      await expect
        .poll(async () => {
          const s = await inspectSyncSqlite(page);
          return s.outboxMutations.some(
            (m) =>
              m.entityId === doc.id &&
              m.opKind === "prose.patch" &&
              m.attachmentIds.includes(att20mId) &&
              !m.attachmentIds.includes(attInlineId),
          );
        })
        .toBe(true);

      // 3. Come back online -> uploads 20 MiB attachment + marks inline orphan -> evicts CacheStorage entry
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await triggerSyncNowFromPopover(page);

      await expect
        .poll(
          async () => {
            const remoteDoc = await apiJson<{
              readonly document: { readonly contentMarkdown: string };
            }>(request, "GET", `/api/v1/documents/${doc.id}`);
            const sqlite = await inspectSyncSqlite(page);
            const hugeSummary = sqlite.pendingBlobs.find((b) => b.attachmentId === att20mId);
            const inlineSummary = sqlite.pendingBlobs.find((b) => b.attachmentId === attInlineId);
            return {
              docHasHuge: remoteDoc.body.document.contentMarkdown.includes(att20mId),
              hugeStatus: hugeSummary?.status ?? null,
              inlineOrphaned: inlineSummary?.orphanedAt !== null,
            };
          },
          { timeout: 45_000 },
        )
        .toEqual({ docHasHuge: true, hugeStatus: "uploaded", inlineOrphaned: true });

      // CacheStorage entry for uploaded 20 MiB blob MUST already be evicted immediately upon upload
      await expect
        .poll(async () => {
          return page.evaluate(
            async ({ attachmentId, cacheBucketName }) => {
              const bucket = await caches.open(cacheBucketName);
              const url = new URL(
                `/api/v1/attachments/${attachmentId}/download`,
                window.location.origin,
              ).toString();
              return Boolean(await bucket.match(url));
            },
            { attachmentId: att20mId, cacheBucketName: expectedCacheName },
          );
        })
        .toBe(false);

      // 4. Advance simulated clock > 24h retention/grace -> trigger Sync so Orphan GC + OPFS sidecar unlink + PRAGMA incremental_vacuum execute
      await page.goto("/settings/sync", { waitUntil: "domcontentloaded" });
      const settingsSyncNowBtn = page.getByRole("button", { name: /立即同步|Sync now/i }).first();
      await expect(settingsSyncNowBtn).toBeEnabled({ timeout: 15_000 });
      await page.clock.fastForward("25:00:00");
      await expect(settingsSyncNowBtn).toBeEnabled({ timeout: 10_000 });
      await settingsSyncNowBtn.click();

      await expect
        .poll(
          async () => {
            const sqlite = await inspectSyncSqlite(page);
            const active = sqlite.entries.find((e) => e.sqlite !== null)?.sqlite;
            const physical = await inspectPhysicalBrowserStorage(page);
            const pageCount = active?.pageStats.pageCount ?? Number.MAX_SAFE_INTEGER;
            const freelistCount = active?.pageStats.freelistCount ?? -1;
            return (
              sqlite.pendingBlobCount === 0 &&
              sqlite.externalBlobCount === 0 &&
              physical.opfsBlobFiles.length === 0 &&
              freelistCount === 0 &&
              pageCount < pageCountWithInline
            );
          },
          { timeout: 25_000 },
        )
        .toBe(true);

      // Verify CacheStorage bucket no longer holds either uploaded or orphaned entry
      const leftoverCached = await page.evaluate(
        async ({ ids, cacheBucketName }) => {
          const bucket = await caches.open(cacheBucketName);
          let hits = 0;
          for (const id of ids) {
            const url = new URL(
              `/api/v1/attachments/${id}/download`,
              window.location.origin,
            ).toString();
            if (await bucket.match(url)) hits += 1;
          }
          return hits;
        },
        { ids: [att20mId, attInlineId], cacheBucketName: expectedCacheName },
      );
      expect(leftoverCached).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("5 · Forced TOKEN_REVOKED triggers full physical wipe across OPFS files/blobs, IndexedDB databases, and CacheStorage buckets", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("wipe");
    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `Revoke Wipe ${suffix}`, icon: "book" } },
    );
    expect(spRes.status).toBe(201);
    const spaceId = spRes.body.space.id;
    seeder.trackSpace(spaceId);

    const doc = await seeder.createDocument({
      spaceId,
      kind: "article",
      title: `Revoke Target ${suffix}`,
      contentMarkdown: "# Revoke Target\n\nContent slated for forced physical erasure.",
    });

    const tokRes = await apiJson<{
      readonly token: { readonly id: string };
      readonly rawToken: string;
    }>(request, "POST", "/api/v1/tokens", {
      data: {
        name: `Revoke Physical Token ${suffix}`,
        scope: {
          permission: "write",
          spaceIds: [spaceId],
          includeDescendants: true,
          denyHardDelete: true,
        } satisfies TokenScopePayload,
      },
    });
    expect(tokRes.status).toBe(201);
    seeder.trackToken(tokRes.body.token.id);
    expect((await apiJson(request, "POST", `/api/v1/tokens/${tokRes.body.token.id}/revoke`)).status).toBe(200);
    const revokedToken = tokRes.body.rawToken;

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      locale: "zh-CN",
    });
    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      await page.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
      await waitForSwControl(page);
      await waitForReplicaReady(page);

      // Go briefly offline and stage a >1 MiB PNG so OPFS sidecar dir + CacheStorage bucket both exist before revocation
      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      const editor = page.locator(".ProseMirror[contenteditable='true']").first();
      await expect(editor).toContainText("Content slated for forced physical erasure.", {
        timeout: 20_000,
      });
      await waitForTwoFrames(page);
      await editor.locator("p").last().click();
      await uploadOfflinePngInEditor(
        page,
        `revoke-sidecar-${suffix}.png`,
        makeSizedPngBuffer(1_500_000),
      );

      await expect
        .poll(async () => (await inspectSyncSqlite(page)).externalBlobCount, { timeout: 15_000 })
        .toBe(1);

      const preRevokeSqlite = await inspectSyncSqlite(page);
      const preRevokeNs = preRevokeSqlite.activeNamespaces[0] ?? "";
      expect(preRevokeNs.length).toBeGreaterThan(0);
      const preRevokePhysical = await inspectPhysicalBrowserStorage(page);
      expect(preRevokePhysical.opfsRootEntries.some((n) => n.startsWith("inkade-sync-"))).toBe(true);
      expect(preRevokePhysical.opfsBlobFiles.length).toBeGreaterThanOrEqual(1);
      expect(preRevokePhysical.cacheNames.some((n) => n.startsWith("inkade-att-"))).toBe(true);

      // Forward revoked Bearer token on sync calls -> live server responds 401 TOKEN_REVOKED
      await page.route("**/api/v1/sync/**", async (route) => {
        const headers = { ...route.request().headers(), authorization: `Bearer ${revokedToken}` };
        await route.continue({ headers });
      });
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));

      const revokedBanner = page.locator(
        '[data-testid="global-status-banner"][data-banner-kind="auth_revoked"]',
      );
      await expect(revokedBanner).toBeVisible({ timeout: 15_000 });

      await expect
        .poll(
          async () => {
            const sqlite = await inspectSyncSqlite(page);
            const physical = await inspectPhysicalBrowserStorage(page);
            const hasNsBlobSubdir = await page.evaluate(async (ns) => {
              const root = await navigator.storage.getDirectory();
              try {
                const blobs = await root.getDirectoryHandle("inkade-blobs", { create: false });
                await blobs.getDirectoryHandle(ns, { create: false });
                return true;
              } catch (err) {
                return !(err instanceof DOMException && err.name === "NotFoundError");
              }
            }, preRevokeNs);
            return {
              activeNamespaces: sqlite.activeNamespaces.length,
              replicaEntityCount: sqlite.replicaEntityCount,
              outboxMutationCount: sqlite.outboxMutationCount,
              hasNsBlobSubdir,
              opfsLeftovers: [
                ...physical.opfsRootEntries.filter((n) => n.startsWith("inkade-sync-")),
                ...physical.opfsBlobFiles.map((f) => f.path),
              ],
              idbLeftovers: physical.idbNames.filter(
                (n) =>
                  n.startsWith("inkade-idb-") ||
                  n.startsWith("inkade-blobs-") ||
                  n.startsWith("inkade_replica_") ||
                  n.startsWith("inkade_outbox_"),
              ),
              cacheLeftovers: physical.cacheNames.filter((n) => n.startsWith("inkade-att-")),
            };
          },
          { timeout: 20_000 },
        )
        .toEqual({
          activeNamespaces: 0,
          replicaEntityCount: 0,
          outboxMutationCount: 0,
          hasNsBlobSubdir: false,
          opfsLeftovers: [],
          idbLeftovers: [],
          cacheLeftovers: [],
        });

      await page.unroute("**/api/v1/sync/**");
    } finally {
      await context.close();
    }
  });

  test("6 · 150-doc inbox batch archive interrupted after first 100 commits resumes remaining 50 via SQLite Outbox across reload without replay", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("batch150");
    const spRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `Batch 150 ${suffix}`, icon: "book" } },
    );
    expect(spRes.status).toBe(201);
    const spaceId = spRes.body.space.id;
    seeder.trackSpace(spaceId);

    const docIds: string[] = [];
    const totalDocs = 150;
    const chunkSize = 25;
    for (let start = 0; start < totalDocs; start += chunkSize) {
      const createdBatch = await Promise.all(
        Array.from({ length: chunkSize }, (_, offset) => {
          const idx = start + offset;
          return seeder.createDocument({
            spaceId,
            kind: "clip",
            title: `Clip 150 ${String(idx).padStart(3, "0")} ${suffix}`,
            contentMarkdown: `# Clip ${idx}\n\nOffline resume test.`,
          });
        }),
      );
      for (const doc of createdBatch) {
        docIds.push(doc.id);
      }
    }
    expect(docIds).toHaveLength(totalDocs);
    const docIdSet = new Set(docIds);

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
    });
    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      await page.goto("/inbox", { waitUntil: "domcontentloaded" });
      await waitForSwControl(page);
      await waitForReplicaReady(page);

      // Ensure SQLite Replica has synced all 150 clip documents before disconnecting
      await expect
        .poll(async () => (await inspectSyncSqlite(page)).replicaEntityCount, { timeout: 25_000 })
        .toBeGreaterThanOrEqual(totalDocs);

      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

      await page.getByTestId("inbox-pill-tab-clips").click();
      const previewBtn = page.getByTestId("inbox-batch-archive-preview-btn");
      await expect(previewBtn).toContainText(`(${totalDocs})`, { timeout: 15_000 });
      await previewBtn.click();

      const previewDialog = page.getByTestId("inbox-batch-preview-dialog");
      await expect(previewDialog).toBeVisible({ timeout: 10_000 });
      await page.getByTestId("inbox-batch-preview-confirm").click();
      await expect(previewDialog).toBeHidden({ timeout: 15_000 });

      await expect
        .poll(
          async () => (await inspectSyncSqlite(page)).outboxMutationCount,
          { timeout: 25_000 },
        )
        .toBe(totalDocs);

      // Reconnect with a route gate that commits batch #1 (100 docs) cleanly and aborts batch #2 (remaining 50)
      const batch1Ids: string[] = [];
      const postReloadIds: string[] = [];
      let abortedSecondBatch = false;
      let afterReload = false;

      await page.route("**/api/v1/sync/push", async (route) => {
        const postRaw = route.request().postData() ?? "{}";
        const body = JSON.parse(postRaw) as {
          readonly mutations?: ReadonlyArray<{
            readonly op?: { readonly op?: string; readonly entityId?: string };
          }>;
        };
        const reqIds = (body.mutations ?? [])
          .map((m) => m.op?.entityId ?? "")
          .filter((id) => docIdSet.has(id));

        if (!afterReload && !abortedSecondBatch && batch1Ids.length >= 100 && reqIds.length > 0) {
          abortedSecondBatch = true;
          await context.setOffline(true);
          await route.abort("internetdisconnected");
          return;
        }

        if (afterReload) {
          postReloadIds.push(...reqIds);
        } else {
          batch1Ids.push(...reqIds);
        }
        const upstream = await route.fetch();
        await route.fulfill({ response: upstream });
      });

      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));

      // First 100 committed & deleted; interrupted second batch retains exact 50 pending mutations
      await expect
        .poll(
          async () => {
            const snap = await inspectSyncSqlite(page);
            return {
              aborted: abortedSecondBatch,
              totalCount: snap.outboxMutationCount,
              remaining: snap.outboxMutations.filter((m) => docIdSet.has(m.entityId)).length,
              deadLetters: snap.deadLetterCount,
            };
          },
          { timeout: 25_000 },
        )
        .toEqual({ aborted: true, totalCount: 50, remaining: 50, deadLetters: 0 });
      expect(batch1Ids).toHaveLength(100);

      // Reload while still offline -> verify SQLite Outbox durably preserves ONLY remaining 50 items
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForReplicaReady(page);

      const snapAfterReload = await inspectSyncSqlite(page);
      const remainingAfterReload = snapAfterReload.outboxMutations.filter((m) =>
        docIdSet.has(m.entityId),
      );
      expect(remainingAfterReload).toHaveLength(50);
      expect(snapAfterReload.deadLetterCount).toBe(0);
      for (const id of batch1Ids) {
        expect(remainingAfterReload.some((m) => m.entityId === id)).toBe(false);
      }

      // Restore online connectivity -> only the remaining 50 push; committed 100 experience 0 replays
      afterReload = true;
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));

      await expect
        .poll(
          async () => {
            const snap = await inspectSyncSqlite(page);
            return {
              pending: snap.outboxMutations.filter((m) => docIdSet.has(m.entityId)).length,
              deadLetters: snap.deadLetterCount,
            };
          },
          { timeout: 25_000 },
        )
        .toEqual({ pending: 0, deadLetters: 0 });

      expect(postReloadIds).toHaveLength(50);
      const batch1Set = new Set(batch1Ids);
      expect(postReloadIds.some((id) => batch1Set.has(id))).toBe(false);
      expect(new Set([...batch1Ids, ...postReloadIds]).size).toBe(totalDocs);

      // Real server confirms all 150 clips archived
      const listed = await apiJson<{
        readonly documents: ReadonlyArray<{
          readonly id: string;
          readonly triage?: { readonly archived?: boolean | undefined } | undefined;
        }>;
      }>(request, "GET", `/api/v1/documents?spaceId=${encodeURIComponent(spaceId)}&limit=250`);
      expect(listed.status).toBe(200);
      const archivedMatches = listed.body.documents.filter(
        (doc) => docIdSet.has(doc.id) && doc.triage?.archived === true,
      );
      expect(archivedMatches).toHaveLength(totalDocs);

      await page.unroute("**/api/v1/sync/push");
    } finally {
      await context.close();
    }
  });
});
