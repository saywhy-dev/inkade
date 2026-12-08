import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

interface BridgeMessage {
  readonly kind: string;
  readonly [key: string]: unknown;
}

interface StaticServerHandle {
  readonly origin: string;
  readonly close: () => Promise<void>;
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

function startMobileEditorStaticServer(distDir: string): Promise<StaticServerHandle> {
  const indexHtmlPath = join(distDir, "index.html");
  if (!existsSync(indexHtmlPath)) {
    throw new Error(
      `Built mobile-editor bundle missing at ${indexHtmlPath}. Run "bun run build:mobile-editor" first.`,
    );
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const rawUrl = req.url ?? "/";
    const pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
    const candidate = resolve(distDir, `.${pathname}`);
    const insideDist = candidate === distDir || candidate.startsWith(`${distDir}/`);

    let targetFile = indexHtmlPath;
    if (insideDist && existsSync(candidate) && statSync(candidate).isFile()) {
      targetFile = candidate;
    } else if (extname(pathname) !== "") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const mime = MIME_BY_EXT[extname(targetFile)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": mime });
    res.end(readFileSync(targetFile));
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo | null;
      if (!address) {
        rejectPromise(new Error("Failed to bind ephemeral mobile-editor static server"));
        return;
      }
      resolvePromise({
        origin: `http://127.0.0.1:${address.port}`,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((err) => (err ? fail(err) : done()));
          }),
      });
    });
  });
}

async function installReactNativeWebViewMock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const messages: BridgeMessage[] = [];
    (window as unknown as { __postedMobileMessages: BridgeMessage[] }).__postedMobileMessages =
      messages;
    (
      window as unknown as {
        ReactNativeWebView: { postMessage: (raw: string) => void };
      }
    ).ReactNativeWebView = {
      postMessage(raw: string) {
        try {
          messages.push(JSON.parse(raw) as BridgeMessage);
        } catch {
          messages.push({ kind: "__invalid_json__", raw });
        }
      },
    };
  });
}

function readPostedMessages(page: Page): Promise<BridgeMessage[]> {
  return page.evaluate(() => {
    const list = (window as unknown as { __postedMobileMessages?: BridgeMessage[] })
      .__postedMobileMessages;
    return list ? [...list] : [];
  });
}

async function sendHostMessage(page: Page, message: Record<string, unknown>): Promise<boolean> {
  return page.evaluate((payload) => {
    const receiver = (
      window as unknown as { __INKADE_MOBILE_CANVAS_RECEIVE__?: (raw: unknown) => boolean }
    ).__INKADE_MOBILE_CANVAS_RECEIVE__;
    if (typeof receiver !== "function") {
      return false;
    }
    return receiver(payload);
  }, message);
}

test.describe("Standalone mobile-editor bundle & WebView bridge E2E", () => {
  const distDir = resolve(import.meta.dirname, "../apps/web/dist-mobile-editor");
  let server: StaticServerHandle | null = null;

  test.beforeAll(async () => {
    server = await startMobileEditorStaticServer(distDir);
  });

  test.afterAll(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  test("boots preload canvas with zero API calls, edits article via ArticleEditorHandle commands, runs find, switches theme, and mounts outline", async ({
    page,
  }) => {
    if (!server) {
      throw new Error("Mobile editor static server failed to initialize");
    }

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const apiRequests: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("request", (req) => {
      if (req.url().includes("/api/v1/")) {
        apiRequests.push(req.url());
      }
    });

    await installReactNativeWebViewMock(page);
    await page.goto(`${server.origin}/mobile-editor/preload?surface=dark&accent=indigo&paper=default`);

    // 1. Preload boot emits `ready`, hydrates dark surface, zero desktop shell
    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        return msgs.some((m) => m.kind === "ready" && m.documentId === "__preload__");
      })
      .toBe(true);

    const rootMeta = await page.evaluate(() => ({
      isDark: document.documentElement.classList.contains("dark"),
      surface: document.documentElement.dataset.surface,
      accent: document.documentElement.dataset.accent,
      paper: document.documentElement.dataset.paper,
      mobileEditor: document.documentElement.dataset.mobileEditor,
      hasDesktopShell: document.querySelector(".inkade-shell-root") !== null,
    }));
    expect(rootMeta).toEqual({
      isDark: true,
      surface: "dark",
      accent: "indigo",
      paper: "default",
      mobileEditor: "true",
      hasDesktopShell: false,
    });

    // 2. Init article document -> verify render, edit commands, selection/dirty state & flush save
    const articleMarkdown = [
      "## Architecture Overview",
      "",
      "Inkade mobile canvas renders **markdown**, inline math $E = mc^2$, and finds inkade tokens.",
      "",
      "```ts",
      "const status: string = 'ready';",
      "```",
      "",
      "```mermaid",
      "flowchart LR",
      "  Host[RN Host] --> Canvas[Mobile Canvas]",
      "```",
    ].join("\n");

    expect(
      await sendHostMessage(page, {
        kind: "init",
        documentId: "doc_e2e_article",
        title: "Mobile Bridge Spec",
        documentKind: "article",
        markdown: articleMarkdown,
        version: 5,
        theme: {
          surface: "dark",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          uiSkinId: "inkade",
          fontScale: 1,
        },
        mode: "read",
        bindings: [],
        highlights: [],
      }),
    ).toBe(true);

    await expect(page.locator('[data-slot="mobile-article-read-stage"]')).toBeVisible();
    await expect(page.getByText("Architecture Overview")).toBeVisible();
    await expect(page.locator(".katex")).toBeVisible();

    // Switch to edit mode & run commands through typed ArticleEditorHandle
    expect(await sendHostMessage(page, { kind: "set_mode", mode: "edit" })).toBe(true);
    await expect(page.locator('[data-slot="mobile-article-edit-stage"] .ProseMirror')).toBeVisible();

    await page.locator('[data-slot="mobile-article-edit-stage"] .ProseMirror').click();
    expect(await sendHostMessage(page, { kind: "exec_command", command: "heading1" })).toBe(true);
    expect(await sendHostMessage(page, { kind: "exec_command", command: "bold" })).toBe(true);
    expect(await sendHostMessage(page, { kind: "exec_command", command: "taskList" })).toBe(true);
    expect(
      await sendHostMessage(page, {
        kind: "insert_at_trigger",
        text: "Bridge Verified Item",
      }),
    ).toBe(true);
    expect(await sendHostMessage(page, { kind: "exec_command", command: "undo" })).toBe(true);
    expect(await sendHostMessage(page, { kind: "exec_command", command: "redo" })).toBe(true);

    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        const hasSelection = msgs.some((m) => m.kind === "selection_state");
        const hasDirty = msgs.some(
          (m) => m.kind === "dirty_state" && m.documentId === "doc_e2e_article" && m.dirty === true,
        );
        return hasSelection && hasDirty;
      })
      .toBe(true);

    expect(
      await sendHostMessage(page, { kind: "flush_now", requestId: "e2e_flush_1" }),
    ).toBe(true);

    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        const saved = msgs.find(
          (m) => m.kind === "save_markdown" && m.documentId === "doc_e2e_article",
        );
        return typeof saved?.markdown === "string" ? saved.markdown : "";
      })
      .toContain("Bridge Verified Item");

    // 3. In-article Find: set_query -> step next -> close
    const findStartIdx = (await readPostedMessages(page)).length;
    expect(
      await sendHostMessage(page, { kind: "find_set_query", query: "inkade" }),
    ).toBe(true);
    await expect
      .poll(async () => {
        const msgs = (await readPostedMessages(page)).slice(findStartIdx);
        return msgs.find((m) => m.kind === "find_matches");
      })
      .toEqual({ kind: "find_matches", current: 1, total: 2 });

    expect(await sendHostMessage(page, { kind: "find_step", direction: "next" })).toBe(true);
    await expect
      .poll(async () => {
        const msgs = (await readPostedMessages(page))
          .slice(findStartIdx)
          .filter((m) => m.kind === "find_matches");
        return msgs[msgs.length - 1];
      })
      .toEqual({ kind: "find_matches", current: 2, total: 2 });

    expect(await sendHostMessage(page, { kind: "find_close" })).toBe(true);
    await expect
      .poll(async () => {
        const msgs = (await readPostedMessages(page))
          .slice(findStartIdx)
          .filter((m) => m.kind === "find_matches");
        return msgs[msgs.length - 1];
      })
      .toEqual({ kind: "find_matches", current: 0, total: 0 });

    // 4. Live theme_change (light + sepia) updates document & canvas attributes
    expect(
      await sendHostMessage(page, {
        kind: "theme_change",
        theme: {
          surface: "light",
          accent: "terracotta",
          paperMode: "sepia",
          readerFont: "serif",
          fontSize: "lg",
          uiSkinId: "inkade",
          fontScale: 1.1,
        },
      }),
    ).toBe(true);

    await expect
      .poll(() =>
        page.evaluate(() => ({
          isDark: document.documentElement.classList.contains("dark"),
          surface: document.documentElement.dataset.surface,
          paper: document.documentElement.dataset.paper,
          accent: document.documentElement.dataset.accent,
          hasSepiaClass:
            document
              .querySelector('[data-slot="mobile-editor-canvas"]')
              ?.classList.contains("inkade-paper-sepia") ?? false,
        })),
      )
      .toEqual({
        isDark: false,
        surface: "light",
        paper: "sepia",
        accent: "terracotta",
        hasSepiaClass: true,
      });

    // 5. Init outline document -> mounts ProseMirrorOutlineEditor and renders nodes cleanly
    expect(
      await sendHostMessage(page, {
        kind: "init",
        documentId: "doc_e2e_outline",
        title: "Sprint Outline",
        documentKind: "outline",
        markdown: "- Ship standalone mobile bundle\n  - Verify Playwright bridge",
        version: 2,
        theme: {
          surface: "light",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          uiSkinId: "inkade",
          fontScale: 1,
        },
        mode: "edit",
        bindings: [],
        highlights: [],
        outlineNodes: [
          {
            id: "nod_e2e_root",
            documentId: "doc_e2e_outline",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Ship standalone mobile bundle",
            checked: false,
            collapsed: false,
          },
          {
            id: "nod_e2e_child",
            documentId: "doc_e2e_outline",
            parentNodeId: "nod_e2e_root",
            orderKey: "a0",
            contentMarkdown: "Verify Playwright bridge",
            checked: true,
            collapsed: false,
          },
        ],
      }),
    ).toBe(true);

    await expect(page.locator('[data-slot="mobile-outline-stage"]')).toBeVisible();
    await expect(page.locator('[data-node-id="nod_e2e_root"]')).toContainText(
      "Ship standalone mobile bundle",
    );
    await expect(page.locator('[data-node-id="nod_e2e_child"]')).toContainText(
      "Verify Playwright bridge",
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(apiRequests).toEqual([]);
  });
});
