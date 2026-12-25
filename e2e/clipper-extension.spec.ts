import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { apiJson, expect, test, uniqueSuffix } from "./fixtures.ts";
import { resolveCachedChromiumExecutable } from "./helpers/chromium.ts";

function createPngChunk(type: string, data: Uint8Array): Buffer {
  const buf = Buffer.alloc(12 + data.length);
  buf.writeUInt32BE(data.length, 0);
  buf.write(type, 4, 4, "ascii");
  Buffer.from(data).copy(buf, 8);
  // Compute IEEE 802.3 CRC32 over type + data
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) {
    crc ^= buf[i]!;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  buf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return buf;
}

function createSolidPng(width: number, height: number): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowSize;
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowOff + 1 + x * 3;
      raw[px] = 79;
      raw[px + 1] = 70;
      raw[px + 2] = 229;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    createPngChunk("IHDR", ihdr),
    createPngChunk("IDAT", idat),
    createPngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const DIAGRAM_PNG_BYTES = createSolidPng(120, 80);

async function startMockWebpageServer(
  title: string,
  highlightQuote: string,
  imageHost: string,
): Promise<{
  readonly port: number;
  close(): Promise<void>;
}> {
  let boundPort = 0;
  const renderHtml = () => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <meta name="author" content="Inkade E2E Suite" />
</head>
<body>
  <header><nav><a href="/">Home</a></nav></header>
  <main>
    <article>
      <h1>${title}</h1>
      <p>Inkade Flagship Web Clipper converts rich HTML semantics into local-first Markdown documents.</p>
      <p>${highlightQuote}</p>
      <table>
        <thead>
          <tr><th>Engine</th><th>License</th></tr>
        </thead>
        <tbody>
          <tr><td>defuddle/full</td><td>MIT</td></tr>
        </tbody>
      </table>
      <pre><code class="language-ts">export const clipperVersion = 2;</code></pre>
      <p><img src="http://${imageHost}:${boundPort}/diagram.png" alt="Architecture Diagram" width="120" height="80" /></p>
    </article>
  </main>
</body>
</html>`;

  const server: Server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/diagram.png") {
      res.writeHead(200, {
        "content-type": "image/png",
        "access-control-allow-origin": "*",
      });
      res.end(DIAGRAM_PNG_BYTES);
      return;
    }
    if (reqUrl.pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (reqUrl.pathname === "/article") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
      });
      res.end(renderHtml());
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => resolvePromise());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  boundPort = port;
  return {
    port,
    close: () =>
      new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      }),
  };
}

test.describe("Real Chromium MV3 Inkade Web Clipper E2E", () => {
  test("configures extension, clips article with image mirror, restores W3C highlight on reload, and dispatches ADE binding", async ({
    request,
    baseURL,
  }) => {
    const serverBaseUrl = (baseURL ?? "http://127.0.0.1:3457").replace(/\/+$/, "");
    const suffix = uniqueSuffix("clipext");
    const articleTitle = `Inkade Flagship Clipper E2E ${suffix}`;
    const highlightQuote = `Inkade MV3 extension verifies cross-node W3C highlight restoration ${suffix}.`;

    const extensionDir = resolve(import.meta.dirname, "../apps/clipper/dist/chrome");
    if (!existsSync(join(extensionDir, "manifest.json"))) {
      throw new Error(
        `Built Chrome MV3 bundle missing at ${extensionDir}. Run "bun run --filter @inkade/clipper build" first.`,
      );
    }

    // 1. Mint a scoped write token via real Inkade server
    const tokenRes = await apiJson<{ readonly rawToken: string }>(
      request,
      "POST",
      "/api/v1/tokens",
      {
        data: {
          name: `clipper-ext-${suffix}`,
          scope: {
            permission: "write",
            spaceIds: "*",
            includeDescendants: true,
            denyHardDelete: false,
          },
        },
      },
    );
    expect(tokenRes.status).toBe(201);
    const rawToken = tokenRes.body.rawToken;
    expect(rawToken.startsWith("ink_")).toBe(true);

    // Keep the article page on 127.0.0.1 (matches manifest host_permissions) while serving the
    // image from a public-shaped RFC 2606 CORS host mapped to loopback so production's fail-closed
    // SSRF guard (`isSafeProxyFetchTarget`) stays 100% intact.
    const mockWeb = await startMockWebpageServer(articleTitle, highlightQuote, "img.example.com");
    const articleUrl = `http://127.0.0.1:${mockWeb.port}/article`;
    const userDataDir = mkdtempSync(join(tmpdir(), "inkade-clipper-ext-e2e-"));
    const executablePath = resolveCachedChromiumExecutable();

    const context = await chromium.launchPersistentContext(userDataDir, {
      ...(executablePath ? { executablePath } : {}),
      headless: false,
      args: [
        "--headless=new",
        "--no-proxy-server",
        "--host-resolver-rules=MAP img.example.com 127.0.0.1",
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });

    try {
      let [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) {
        serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
      }
      const extensionId = new URL(serviceWorker.url()).host;
      expect(extensionId.length).toBeGreaterThan(10);

      const pageErrors: string[] = [];

      // 2. Configure Options page & verify live connection test
      const optionsPage = await context.newPage();
      optionsPage.on("pageerror", (err) => pageErrors.push(`options:${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
        waitUntil: "domcontentloaded",
      });
      await optionsPage.locator("#opt-server").fill(serverBaseUrl);
      await optionsPage.locator("#opt-token").fill(rawToken);
      await expect(optionsPage.getByTestId("clipper-brand-logo").first()).toBeVisible();
      await optionsPage.getByRole("button", { name: /测试连接|Test Connection/ }).click();
      const optionsToast = optionsPage
        .locator('[data-control-family="popup"][data-popup-kind="toast"][data-slot="root"]')
        .first();
      await expect(optionsToast).toBeVisible();
      await optionsPage.locator('button[type="submit"]').click();
      await expect(optionsToast).toContainText(/已保存|Settings saved/);

      // Verify full-viewport Options shell has no horizontal shift between short (AI) and tall (System) max-w-3xl sections
      await optionsPage.getByRole("button", { name: /AI 增强|AI Interpreter/ }).click();
      const shortMainBox = await optionsPage.locator("main > div").boundingBox();
      await optionsPage.getByRole("button", { name: /队列与快捷键|Queue & Shortcuts/ }).click();
      const tallMainBox = await optionsPage.locator("main > div").boundingBox();
      expect(shortMainBox).not.toBeNull();
      expect(tallMainBox).not.toBeNull();
      expect(Math.abs((shortMainBox?.x ?? 0) - (tallMainBox?.x ?? 0))).toBeLessThanOrEqual(1);
      // Verify macOS/Windows shortcuts render as distinct split <kbd> keycaps (at least 3 caps for ⇧⌘K / Ctrl+Shift+K)
      await expect(optionsPage.locator('[data-control-ui="kbd"]').nth(2)).toBeVisible();

      // Verify Sites & Rules Showcase: Live URL Rule Inspector, 34 site cards with brand logos, DNR shield & Rich App toggles
      await optionsPage.getByRole("button", { name: /站点与规则|Sites & Rules/ }).click();
      await expect(optionsPage.getByTestId("sites-url-inspector")).toBeVisible();
      await expect(optionsPage.getByTestId("sites-extractor-gallery")).toBeVisible();
      await expect(optionsPage.locator("[data-site-id='zhihu']")).toBeVisible();
      await expect(optionsPage.locator("[data-site-id='github']")).toBeVisible();
      await expect(optionsPage.getByTestId("sites-dnr-shield")).toBeVisible();
      await expect(optionsPage.locator("[data-blocklist-app='docs.google.com']")).toBeVisible();

      // Switch to Appearance section and verify shared 4-tier surface theme & 10-skin switching
      await optionsPage.getByRole("button", { name: /外观与皮肤|Appearance/ }).click();
      await optionsPage.getByRole("radio", { name: /柔雾石板|Dark Dimmed/ }).click();
      await expect
        .poll(() =>
          optionsPage.evaluate(() => ({
            surface: document.documentElement.dataset.surface,
            isDark: document.documentElement.classList.contains("dark"),
          })),
        )
        .toEqual({ surface: "dark-dimmed", isDark: true });
      await optionsPage.getByRole("radio", { name: /跟随系统|Follow System/ }).click();

      // Verify shared Control UI skin switching (10 skins) on Clipper Options
      await optionsPage.locator("#setting-ui-skin button[role='combobox']").click();
      await optionsPage.getByRole("option", { name: /Linear/ }).click();
      await expect(
        optionsPage.locator("[data-inkade-skin-boundary='true'][data-skin='linear'][data-icon-pack]"),
      ).toHaveCount(1);
      await optionsPage.locator("#setting-ui-skin button[role='combobox']").click();
      await optionsPage.getByRole("option", { name: /Inkade/ }).click();

      // Verify multi-digit StepperNumberInput in Capture & Reader section
      await optionsPage.getByRole("button", { name: /采集与阅读|Capture & Reader/ }).click();
      const fontInput = optionsPage.locator("#opt-reader-font");
      await fontInput.fill("20");
      await fontInput.press("Enter");
      await expect(fontInput).toHaveValue("20");

      // Verify Template Studio Master-Detail Directory & semantic LiquidTemplateEditor pills
      await optionsPage.getByRole("button", { name: /模板工坊|Templates/ }).click();
      await expect(optionsPage.getByTestId("template-studio-directory")).toBeVisible();
      await expect(optionsPage.getByTestId("template-studio-editor")).toBeVisible();
      await expect(optionsPage.locator(".inkade-tpl-token").first()).toBeVisible({ timeout: 10_000 });
      await optionsPage.close();

      // 3. Visit live mock webpage & ensure clean zero-error loader injection
      const articlePage = await context.newPage();
      articlePage.on("pageerror", (err) => pageErrors.push(`article:${err.message}`));
      await articlePage.goto(articleUrl, { waitUntil: "networkidle" });
      await expect(articlePage.locator("h1")).toHaveText(articleTitle);

      // 4. Open Popup, confirm extracted DOM metadata, and clip to Inkade (assert Control UI Toast)
      const popupPage = await context.newPage();
      popupPage.on("pageerror", (err) => pageErrors.push(`popup:${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`, {
        waitUntil: "domcontentloaded",
      });
      await expect(popupPage.locator("#clip-title")).toHaveValue(articleTitle, { timeout: 12_000 });
      // Wave 4 one-key default: title + Space + primary clip are above the fold; optional metadata
      // is intentionally collapsed, so verify the default before expanding anything.
      await expect(popupPage.getByTestId("clip-details-toggle")).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(popupPage.getByTestId("clip-body-tabs")).toHaveCount(0);
      // C-P1-18: header connection status pill/trigger must never carry data-icon-only="true"
      await expect(popupPage.locator("header [data-control-family='badge']").first()).toBeVisible();
      await expect(popupPage.locator("header [data-control-family='badge'][data-icon-only='true']")).toHaveCount(0);
      await expect(popupPage.locator("header button[data-icon-only='true']:has([data-control-family='badge'])")).toHaveCount(0);
      const statusTrigger = popupPage.getByTestId("clipper-connection-status-trigger");
      if ((await statusTrigger.count()) > 0) {
        await expect(statusTrigger).not.toHaveAttribute("data-icon-only", "true");
      }
      // C-P1-17: Popup at 210px (200% zoom) must have zero horizontal overflow
      await popupPage.setViewportSize({ width: 210, height: 600 });
      const popupOverflow = await popupPage.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(popupOverflow.scrollWidth).toBeLessThanOrEqual(popupOverflow.clientWidth + 1);
      await popupPage.setViewportSize({ width: 420, height: 600 });
      const submitBtn = popupPage.getByRole("button", {
        name: /剪藏整页到 Inkade|Clip Page to Inkade/,
      });
      const submitBtnBox = await submitBtn.boundingBox();
      await submitBtn.click();
      const toastRoot = popupPage
        .locator('[data-control-family="popup"][data-popup-kind="toast"][data-slot="root"]')
        .first();
      await expect(toastRoot).toBeVisible({ timeout: 15_000 });
      await expect(popupPage.getByTestId("popup-receipt-saved")).toBeVisible({ timeout: 15_000 });
      expect(
        await popupPage
          .locator(".popup-shell")
          .evaluate((el) => getComputedStyle(el).marginTop),
      ).toBe("0px");
      const toastBox = await toastRoot.boundingBox();
      expect(toastBox).not.toBeNull();
      expect(submitBtnBox).not.toBeNull();
      if (toastBox && submitBtnBox) {
        // Toast stays anchored at top without overlapping the bottom primary submit button.
        expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(submitBtnBox.y);
      }
      await popupPage.close();

      // 5. Verify exact URL lookup, rich Markdown (table + code), and async background image mirror
      type ClipLookupDto = {
        readonly found: boolean;
        readonly document: {
          readonly id: string;
          readonly kind: string;
          readonly contentMarkdown: string;
        } | null;
      };
      let clippedDoc: ClipLookupDto["document"] = null;
      await expect
        .poll(
          async () => {
            const res = await apiJson<ClipLookupDto>(
              request,
              "GET",
              `/api/v1/clips/lookup?url=${encodeURIComponent(articleUrl)}`,
              { token: rawToken },
            );
            if (res.status !== 200 || !res.body.found || !res.body.document) return false;
            clippedDoc = res.body.document;
            return res.body.document.contentMarkdown.includes("/api/v1/attachments/");
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      expect(clippedDoc).toBeTruthy();
      expect(clippedDoc!.kind).toBe("clip");
      expect(clippedDoc!.contentMarkdown).toContain("/api/v1/attachments/");
      expect(clippedDoc!.contentMarkdown).toContain("defuddle/full");
      expect(clippedDoc!.contentMarkdown).toContain("clipperVersion");
      const docId = clippedDoc!.id;

      // 6. Create a persisted W3C entity comment highlight and verify Shadow DOM overlay renders on page reload
      const hlRes = await apiJson<{ readonly comment: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/comments",
        {
          token: rawToken,
          data: {
            targetType: "document",
            targetId: docId,
            anchorKind: "text_quote",
            anchor: {
              quote: highlightQuote,
              prefixContext: "clean HTML semantics into local-first Markdown documents.",
              suffixContext: "",
            },
            color: "amber",
            bodyMarkdown: "Playwright extension verification note",
          },
        },
      );
      expect(hlRes.status).toBe(201);

      await articlePage.reload({ waitUntil: "load" });
      await expect
        .poll(
          async () =>
            articlePage.evaluate(() => {
              const host = document.querySelector("#inkade-clipper-root");
              const rects = host?.shadowRoot?.querySelectorAll(".ink-hl-rect") ?? [];
              return rects.length;
            }),
          { timeout: 15_000 },
        )
        .toBeGreaterThan(0);

      // 7. Open Side Panel, verify clipped state & highlight card, and dispatch queued external AI thread
      const sidePanelPage = await context.newPage();
      sidePanelPage.on("pageerror", (err) => pageErrors.push(`sidepanel:${err.message}`));
      await sidePanelPage.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: "domcontentloaded",
      });
      await expect(
        sidePanelPage.locator('[data-control-family="badge"][data-color="green"]', {
          hasText: /已连接|Connected/,
        }),
      ).toBeVisible({ timeout: 12_000 });
      await expect(
        sidePanelPage.locator('[data-control-family="badge"][data-color="green"]', {
          hasText: /已入库|Saved in Inkade/,
        }),
      ).toBeVisible({ timeout: 12_000 });
      await expect(sidePanelPage.locator(".ink-quote-preview")).toContainText(highlightQuote);

      await sidePanelPage.getByTestId("sidepanel-handoff-trigger").click();
      await expect(sidePanelPage.getByTestId("sidepanel-handoff-drawer")).toBeVisible();
      const adeEditor = sidePanelPage.locator('[data-testid="sp-ade-prompt"] .ProseMirror');
      await adeEditor.click();
      await adeEditor.fill(`Inspect clipped doc ${suffix}`);
      await sidePanelPage.getByTestId("sidepanel-handoff-send-btn").click();
      await expect(sidePanelPage.getByTestId("outbound-confirm-dialog")).toBeVisible();
      await sidePanelPage.getByTestId("outbound-confirm-submit").click();
      await expect(
        sidePanelPage
          .locator('[data-control-family="popup"][data-popup-kind="toast"][data-slot="root"]')
          .first(),
      ).toBeVisible({ timeout: 12_000 });
      await sidePanelPage.keyboard.press("Escape");
      await expect(sidePanelPage.getByTestId("sidepanel-handoff-drawer")).toBeHidden();

      // Verify Recall tab shows search box and excludes self docId
      await sidePanelPage.getByRole("tab", { name: /知识回忆|Recall/ }).click();
      await expect(sidePanelPage.locator("#sp-related-query")).toBeVisible();
      await expect(
        sidePanelPage
          .getByRole("tabpanel", { name: /知识回忆|Recall/ })
          .locator("strong", { hasText: articleTitle }),
      ).toHaveCount(0);
      await sidePanelPage.close();

      // 8. Reopen Popup on clipped page: verify live Template Preview tab & uncommitted tag flush on metadata update
      const popupRevisit = await context.newPage();
      popupRevisit.on("pageerror", (err) => pageErrors.push(`popup-revisit:${err.message}`));
      await popupRevisit.goto(`chrome-extension://${extensionId}/popup.html`, {
        waitUntil: "domcontentloaded",
      });
      await expect(
        popupRevisit.locator('[data-control-family="badge"][data-color="green"]', {
          hasText: /已入库|Saved in Inkade/,
        }),
      ).toBeVisible({
        timeout: 12_000,
      });
      // The revisit flow edits tags/template, so open the collapsed detail drawer first.
      await popupRevisit.getByTestId("clip-details-toggle").click();
      await expect(popupRevisit.getByTestId("clip-details-panel")).toBeVisible();
      await popupRevisit.getByRole("tab", { name: /模板预览|Template Preview/ }).click();
      await expect(
        popupRevisit.getByRole("tabpanel", { name: /模板预览|Template Preview/ }),
      ).toContainText("defuddle/full");
      // Type tag without pressing Enter to prove flushPending() commits pending tag draft on submit
      await popupRevisit.locator("#clip-tags").fill(`e2e-chip-${suffix}`);
      await popupRevisit.locator("#clip-update-meta-submit").click();
      const metaToast = popupRevisit
        .locator('[data-control-family="popup"][data-popup-kind="toast"][data-slot="root"]')
        .first();
      await expect(metaToast).toBeVisible({ timeout: 12_000 });
      await expect(metaToast).toContainText(/已更新标题与标签|Title & tags updated/);
      await popupRevisit.close();

      // 8b. Verify flagship Reader Mode & Region Picker inside Shadow DOM on live articlePage
      const readerTriggerPopup = await context.newPage();
      readerTriggerPopup.on("pageerror", (err) => pageErrors.push(`popup-reader:${err.message}`));
      await readerTriggerPopup.goto(`chrome-extension://${extensionId}/popup.html`, {
        waitUntil: "domcontentloaded",
      });
      await expect(readerTriggerPopup.locator("#clip-title")).toBeVisible({ timeout: 12_000 });
      await readerTriggerPopup.getByRole("button", { name: /阅读视图|Reader View/ }).click();
      await readerTriggerPopup.close();

      await expect
        .poll(
          async () =>
            articlePage.evaluate(() => {
              const shadow = document.querySelector("#inkade-clipper-root")?.shadowRoot;
              return Boolean(
                shadow?.querySelector(".ink-reader-backdrop") &&
                  shadow?.querySelector(".ink-reader-hero-title"),
              );
            }),
          { timeout: 15_000 },
        )
        .toBe(true);

      // Install a host-page keydown spy and assert Reader hotkeys never leak through.
      await articlePage.evaluate(() => {
        const w = window as unknown as {
          __inkadeHostKeySpy?: string[];
          __inkadeHostKeyListener?: (e: KeyboardEvent) => void;
        };
        w.__inkadeHostKeySpy = [];
        w.__inkadeHostKeyListener = (e: KeyboardEvent) => {
          w.__inkadeHostKeySpy?.push(e.key);
        };
        window.addEventListener("keydown", w.__inkadeHostKeyListener);
      });
      expect(
        await articlePage.evaluate(() => {
          const dialog = document
            .querySelector("#inkade-clipper-root")
            ?.shadowRoot?.querySelector(".ink-reader-backdrop");
          return {
            role: dialog?.getAttribute("role"),
            ariaModal: dialog?.getAttribute("aria-modal"),
            tabIndex: dialog?.getAttribute("tabindex"),
          };
        }),
      ).toEqual({ role: "dialog", ariaModal: "true", tabIndex: "-1" });
      await articlePage.keyboard.press("j");
      await articlePage.keyboard.press("k");
      await articlePage.keyboard.press("t");
      await articlePage.keyboard.press("t");

      // Open Aa prefs popover via keyboard shortcut and close cleanly via layered Escape
      await articlePage.keyboard.press("a");
      await expect
        .poll(async () =>
          articlePage.evaluate(() =>
            Boolean(
              document
                .querySelector("#inkade-clipper-root")
                ?.shadowRoot?.querySelector(".ink-reader-prefs-popover"),
            ),
          ),
        )
        .toBe(true);
      await articlePage.keyboard.press("Escape");
      await expect
        .poll(async () =>
          articlePage.evaluate(() => ({
            prefsOpen: Boolean(
              document
                .querySelector("#inkade-clipper-root")
                ?.shadowRoot?.querySelector(".ink-reader-prefs-popover"),
            ),
            readerOpen: Boolean(
              document
                .querySelector("#inkade-clipper-root")
                ?.shadowRoot?.querySelector(".ink-reader-backdrop"),
            ),
          })),
        )
        .toEqual({ prefsOpen: false, readerOpen: true });
      await articlePage.keyboard.press("Escape");
      await expect
        .poll(async () =>
          articlePage.evaluate(() =>
            Boolean(
              document
                .querySelector("#inkade-clipper-root")
                ?.shadowRoot?.querySelector(".ink-reader-backdrop"),
            ),
          ),
        )
        .toBe(false);
      expect(
        await articlePage.evaluate(() => {
          const w = window as unknown as {
            __inkadeHostKeySpy?: string[];
            __inkadeHostKeyListener?: (e: KeyboardEvent) => void;
          };
          const leaked = [...(w.__inkadeHostKeySpy ?? [])];
          if (w.__inkadeHostKeyListener) {
            window.removeEventListener("keydown", w.__inkadeHostKeyListener);
          }
          delete w.__inkadeHostKeySpy;
          delete w.__inkadeHostKeyListener;
          return leaked;
        }),
      ).toEqual([]);

      // 8c. Verify RegionPicker stale-style extension-reload hygiene & single-row HUD height <= 64px
      await articlePage.setViewportSize({ width: 900, height: 700 });
      await articlePage.evaluate(() => {
        const host = document.querySelector<HTMLElement>("#inkade-clipper-root");
        if (host?.shadowRoot) {
          const stale = document.createElement("style");
          stale.textContent =
            ".ink-region-hud { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); }";
          host.shadowRoot.prepend(stale);
          host.style.cssText = "";
        }
      });
      await serviceWorker.evaluate(async () => {
        interface SwChrome {
          tabs: {
            query: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>;
            sendMessage: (tabId: number, msg: unknown) => Promise<unknown>;
          };
          scripting: {
            executeScript: (opts: {
              target: { tabId: number };
              files?: string[];
              func?: () => void;
            }) => Promise<unknown>;
          };
        }
        const c = (globalThis as unknown as { chrome: SwChrome }).chrome;
        const tabs = await c.tabs.query({});
        const tab = tabs.find((t) => (t.url ?? "").includes("/article"));
        if (tab?.id !== undefined) {
          await c.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
              delete (window as unknown as { __inkadePageUiAttached?: boolean })
                .__inkadePageUiAttached;
            },
          });
          await c.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content-page-ui.js"],
          });
          await c.tabs.sendMessage(tab.id, { type: "INKADE_START_REGION_PICKER" });
        }
      });
      await expect
        .poll(async () =>
          articlePage.evaluate(() => {
            const host = document.querySelector<HTMLElement>("#inkade-clipper-root");
            const shadow = host?.shadowRoot;
            const hud = shadow?.querySelector<HTMLElement>(".ink-region-hud");
            if (!host || !shadow || !hud) return null;
            const hr = hud.getBoundingClientRect();
            return {
              styleCount: shadow.querySelectorAll("style").length,
              hostPosition: getComputedStyle(host).position,
              hudHeight: Math.round(hr.height),
            };
          }),
        )
        .toEqual({ styleCount: 1, hostPosition: "fixed", hudHeight: expect.any(Number) });
      // Lock a region so the widest HUD state (re-pick + confirm + cancel) is measured at 900px.
      await articlePage.locator("article p").first().hover();
      await articlePage.locator("article p").first().click();
      await expect
        .poll(async () =>
          articlePage.evaluate(() => {
            const hud = document
              .querySelector("#inkade-clipper-root")
              ?.shadowRoot?.querySelector<HTMLElement>(".ink-region-hud");
            if (!hud) return null;
            return {
              buttonCount: hud.querySelectorAll("button").length,
              height: Math.round(hud.getBoundingClientRect().height),
            };
          }),
        )
        .toEqual({ buttonCount: expect.any(Number), height: expect.any(Number) });
      const lockedHudMetrics = await articlePage.evaluate(() => {
        const hud = document
          .querySelector("#inkade-clipper-root")
          ?.shadowRoot?.querySelector<HTMLElement>(".ink-region-hud");
        return {
          buttonCount: hud ? hud.querySelectorAll("button").length : 0,
          height: hud ? Math.round(hud.getBoundingClientRect().height) : 999,
        };
      });
      expect(lockedHudMetrics.buttonCount).toBeGreaterThanOrEqual(2);
      expect(lockedHudMetrics.height).toBeLessThanOrEqual(64);
      await articlePage.keyboard.press("Escape");

      const updatedLookup = await apiJson<{
        readonly document: { readonly tags: readonly string[] } | null;
      }>(
        request,
        "GET",
        `/api/v1/clips/lookup?url=${encodeURIComponent(articleUrl)}`,
        { token: rawToken },
      );
      expect(updatedLookup.body.document?.tags).toContain(`e2e-chip-${suffix}`);

      const afterAdeLookup = await apiJson<{
        readonly found: boolean;
        readonly threadBindings: ReadonlyArray<{
          readonly adeKind: string;
          readonly status: string;
        }>;
      }>(
        request,
        "GET",
        `/api/v1/clips/lookup?url=${encodeURIComponent(articleUrl)}`,
        { token: rawToken },
      );
      expect(afterAdeLookup.status).toBe(200);
      expect(afterAdeLookup.body.found).toBe(true);
      expect(afterAdeLookup.body.threadBindings.length).toBeGreaterThanOrEqual(1);
      expect(afterAdeLookup.body.threadBindings[0]?.adeKind).toBe("any");
      expect(afterAdeLookup.body.threadBindings[0]?.status).toBe("queued");

      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
      await mockWeb.close();
    }
  });

  test("supports one-click pairing from Web /clipper/pair to Clipper extension", async ({ baseURL }) => {
    const serverBaseUrl = (baseURL ?? "http://127.0.0.1:3457").replace(/\/+$/, "");
    const extensionDir = resolve(import.meta.dirname, "../apps/clipper/dist/chrome");
    const userDataDir = mkdtempSync(join(tmpdir(), "inkade-clipper-pair-e2e-"));
    const executablePath = resolveCachedChromiumExecutable();

    const context = await chromium.launchPersistentContext(userDataDir, {
      ...(executablePath ? { executablePath } : {}),
      headless: false,
      args: [
        "--headless=new",
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });

    try {
      let [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) {
        serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
      }
      const extensionId = new URL(serviceWorker.url()).host;
      const pageErrors: string[] = [];

      const optionsPage = await context.newPage();
      optionsPage.on("pageerror", (err) => pageErrors.push(`options:${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
        waitUntil: "domcontentloaded",
      });
      await optionsPage.locator("#opt-server").fill(serverBaseUrl);
      await optionsPage.locator("#opt-webapp").fill(serverBaseUrl);

      const pairPopupPromise = context.waitForEvent("page", { timeout: 15_000 });
      await optionsPage.getByRole("button", { name: /一键授权配对|One-Click Pair/ }).click();
      const pairPage = await pairPopupPromise;
      pairPage.on("pageerror", (err) => pageErrors.push(`pair:${err.message}`));

      await expect(pairPage.getByText(/授权连接 Inkade Web Clipper|Connect Inkade Web Clipper/)).toBeVisible({
        timeout: 15_000,
      });
      await expect(pairPage.getByText(/插件握手就绪|Extension Handshake Ready/)).toBeVisible();

      await pairPage.getByRole("button", { name: /授权并自动连接插件|Authorize & Connect Extension/ }).click();
      await expect(pairPage.getByText(/配对完成，插件已可立即使用|Paired & Verified Successfully/)).toBeVisible({
        timeout: 15_000,
      });
      await pairPage.close();

      await expect(optionsPage.locator("#opt-token")).toHaveValue(/^ink_/, { timeout: 10_000 });
      await expect(
        optionsPage.locator('aside [data-control-family="badge"][data-color="green"]'),
      ).toBeVisible({ timeout: 10_000 });
      await optionsPage.close();

      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
