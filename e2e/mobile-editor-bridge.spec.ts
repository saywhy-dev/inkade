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

const E2E_BRIDGE_TOKEN = "e2e_bridge_token";

const E2E_CANVAS_THEME = {
  surface: "light",
  accent: "indigo",
  paperMode: "default",
  readerFont: "sans",
  fontSize: "base",
  uiSkinId: "inkade",
  fontScale: 1,
} as const;

const NARROW_VIEWPORT_WIDTH = 390;
const NARROW_VIEWPORT_HEIGHT = 844;

/** One-line horizontal overflow probes: a 7-column table and a ~200 char fenced code line. */
const WIDE_CONTENT_MARKDOWN = [
  "## Wide Table and Code Scroll Isolation",
  "",
  "Inkade reading ergonomics: alpha beta gamma delta epsilon zeta eta theta. Subsequent sentence keeps the suffix context well populated for the anchor assertion.",
  "",
  "| Surface | Owner | Status | Latency Budget | Fallback Strategy | Observability Hook | Rollout Notes |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| MobileCanvasBridge | ReadingErgonomicsWorkingGroup | UnderActiveDevelopment | 1200ms | DeferredHydrationQueue | mobile-editor-closure-audit | ProbeCellContentWideEnoughToOverflow |",
  "| SelectionActionBar | NativeOverlayConsistencyCrew | ReadyForVerification | 350ms | SerializedSheetTransition | read-selection-anchor-telemetry | ProbeCellContentWideEnoughToOverflow |",
  "",
  "```ts",
  'const horizontalScrollIsolationProbe = buildMobileCanvasHorizontalScrollIsolationProbe({ documentId: "doc_e2e_overflow", viewportWidth: 390, tableColumns: 7, codeBlockLine: "single-line-code-probe-that-must-overflow-its-own-container-without-pushing-the-page-wider-than-the-390px-viewport" });',
  "```",
  "",
  "[Inkade docs](https://example.com/docs)",
].join("\n");

const CARET_CALIBRATION_MARKDOWN = [
  "## Caret Calibration",
  "",
  ...Array.from(
    { length: 40 },
    (_, index) =>
      `Paragraph ${index + 1}: caret calibration probe content that stays long enough to wrap across the narrow viewport.`,
  ),
].join("\n\n");

const CLIP_READ_MARKDOWN = [
  "## Clipped Body",
  "",
  "Clipped reading paragraph never auto-switches into edit mode on a body tap.",
].join("\n");

/** Read-mode interactive surfaces that must never flip a tap into edit mode. */
const DISCLOSURE_READ_MARKDOWN = [
  "## Disclosure Toggles",
  "",
  "<details open>",
  "<summary>Architecture Notes</summary>",
  "",
  "Inside toggle prose that is still tappable for edit mode.",
  "",
  "</details>",
  "",
  "Plain closing paragraph for the disclosure probe.",
].join("\n");

const BINDING_MARK_READ_MARKDOWN = [
  "## Agent Bindings",
  "",
  "Agent binding sentence that carries a clickable thread mark.",
  "",
  "Trailing prose stays plain.",
].join("\n");

async function findBridgeMessage(
  page: Page,
  kind: string,
  predicate: (message: BridgeMessage) => boolean,
  startIndex = 0,
): Promise<BridgeMessage> {
  let found: BridgeMessage | null = null;
  await expect
    .poll(async () => {
      const messages = (await readPostedMessages(page)).slice(startIndex);
      found = messages.find((message) => message.kind === kind && predicate(message)) ?? null;
      return found !== null;
    })
    .toBe(true);
  if (!found) {
    throw new Error(`Bridge message "${kind}" was not posted within the polling window`);
  }
  return found;
}

function readBridgeStringField(message: BridgeMessage, key: string): string {
  const value = message[key];
  return typeof value === "string" ? value : "";
}

function readCanvasKeyboardInset(page: Page): Promise<string> {
  return page.evaluate(() =>
    document.documentElement.style.getPropertyValue("--inkade-mobile-keyboard-inset"),
  );
}

function readCanvasPaddingBottomPx(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-slot="mobile-editor-canvas"]');
    return canvas ? Number.parseFloat(getComputedStyle(canvas).paddingBottom) : Number.NaN;
  });
}

function readDomSelectionRangeCount(page: Page): Promise<number> {
  return page.evaluate(() => window.getSelection()?.rangeCount ?? 0);
}

async function sendHostMessage(
  page: Page,
  message: Record<string, unknown>,
  sessionToken: string | null = E2E_BRIDGE_TOKEN,
): Promise<boolean> {
  return page.evaluate(
    ({
      payload,
      token,
    }: {
      readonly payload: Record<string, unknown>;
      readonly token: string | null;
    }) => {
      const receiver = (
        window as unknown as {
          __INKADE_MOBILE_CANVAS_RECEIVE__?: (raw: unknown, sessionToken?: string) => boolean;
        }
      ).__INKADE_MOBILE_CANVAS_RECEIVE__;
      if (typeof receiver !== "function") {
        return false;
      }
      return token === null ? receiver(payload) : receiver(payload, token);
    },
    { payload: message, token: sessionToken },
  );
}

test.describe("Standalone mobile-editor bundle & WebView bridge E2E", () => {
  const distDir = resolve(import.meta.dirname, "../packages/editor-host/dist");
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
    await page.goto(
      `${server.origin}/mobile-editor/preload?surface=dark&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`,
    );

    // 1. Preload boot emits `ready`, hydrates dark surface, zero desktop shell
    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        return msgs.some((m) => m.kind === "ready" && m.documentId === "__preload__");
      })
      .toBe(true);

    // Tokenless or wrong-token bridge calls must fail closed even in a browser/mock WebView.
    expect(await sendHostMessage(page, { kind: "set_mode", mode: "edit" }, null)).toBe(false);
    expect(await sendHostMessage(page, { kind: "set_mode", mode: "edit" }, "wrong_token")).toBe(false);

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

  test("offline roundtrip preserves inkade-task embeds, stable outline nodeIds + ADE source bindings, conflict metadata and reload recovery", async ({
    page,
    context,
  }) => {
    if (!server) {
      throw new Error("Mobile editor static server failed to initialize");
    }
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const apiRequests: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("request", (req) => {
      if (req.url().includes("/api/v1/")) apiRequests.push(req.url());
    });

    const bridgeUrl = `${server.origin}/mobile-editor/preload?surface=light&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`;
    const theme = {
      surface: "light",
      accent: "indigo",
      paperMode: "default",
      readerFont: "sans",
      fontSize: "base",
      uiSkinId: "inkade",
      fontScale: 1,
    };
    const articleMarkdown = [
      "## Offline Roundtrip",
      "",
      "```inkade-task",
      "id: tsk_e2e_offline_1",
      "title: Preserve offline task reference",
      "display: compact",
      "```",
      "",
      "Body survives suspend and reconnect.",
    ].join("\n");

    await installReactNativeWebViewMock(page);
    await page.goto(bridgeUrl);
    await expect
      .poll(async () => (await readPostedMessages(page)).some((m) => m.kind === "ready"))
      .toBe(true);

    // Offline editing + suspend (pagehide) flush preserves the task-embed fence exactly once.
    await context.setOffline(true);
    expect(
      await sendHostMessage(page, {
        kind: "init",
        documentId: "doc_e2e_offline_article",
        title: "Offline Roundtrip",
        documentKind: "article",
        markdown: articleMarkdown,
        version: 4,
        theme,
        mode: "read",
        bindings: [],
        highlights: [],
      }),
    ).toBe(true);
    await expect(page.locator('[data-slot="mobile-article-read-stage"]')).toBeVisible();
    await expect(page.locator('[data-task-id="tsk_e2e_offline_1"]')).toContainText(
      "Preserve offline task reference",
    );
    expect(await sendHostMessage(page, { kind: "set_mode", mode: "edit" })).toBe(true);
    const editor = page.locator('[data-slot="mobile-article-edit-stage"] .ProseMirror');
    await expect(editor).toBeVisible();
    await editor.click();
    expect(
      await sendHostMessage(page, {
        kind: "exec_command",
        command: "insert_date",
        payload: { date: "2026-12-22" },
      }),
    ).toBe(true);
    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        return msgs.some((m) => m.kind === "dirty_state" && m.dirty === true);
      })
      .toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        return msgs.some(
          (m) => m.kind === "save_markdown" && m.documentId === "doc_e2e_offline_article",
        );
      })
      .toBe(true);
    const suspendSaves = (await readPostedMessages(page)).filter(
      (m) => m.kind === "save_markdown" && m.documentId === "doc_e2e_offline_article",
    );
    expect(suspendSaves).toHaveLength(1);
    expect(suspendSaves[0]?.expectedVersion).toBe(4);
    const firstSuspendSave = suspendSaves[0];
    const savedMarkdown =
      typeof firstSuspendSave?.markdown === "string" ? firstSuspendSave.markdown : "";
    expect(savedMarkdown).toContain("```inkade-task");
    expect(savedMarkdown).toContain("id: tsk_e2e_offline_1");
    expect(savedMarkdown).toContain("title: Preserve offline task reference");
    expect(savedMarkdown).toContain("2026-12-22");
    expect(savedMarkdown.match(/tsk_e2e_offline_1/g)).toHaveLength(1);

    // Reconnect, reload with the host-persisted payload, and recover the same task reference.
    await context.setOffline(false);
    await page.reload();
    await expect
      .poll(async () => (await readPostedMessages(page)).some((m) => m.kind === "ready"))
      .toBe(true);
    expect(
      await sendHostMessage(page, {
        kind: "init",
        documentId: "doc_e2e_offline_article",
        title: "Offline Roundtrip",
        documentKind: "article",
        markdown: savedMarkdown,
        version: 5,
        theme,
        mode: "read",
        bindings: [],
        highlights: [],
      }),
    ).toBe(true);
    await expect(page.locator('[data-task-id="tsk_e2e_offline_1"]')).toHaveCount(1);
    await expect(page.locator('[data-task-id="tsk_e2e_offline_1"]')).toContainText(
      "Preserve offline task reference",
    );
    await expect(page.locator('[data-slot="mobile-article-read-stage"]')).toContainText(
      "2026-12-22",
    );

    // Conflict exposure: server sends a newer version while the canvas holds an unsaved edit.
    expect(await sendHostMessage(page, { kind: "set_mode", mode: "edit" })).toBe(true);
    const conflictEditor = page.locator('[data-slot="mobile-article-edit-stage"] .ProseMirror');
    await expect(conflictEditor).toBeVisible();
    await conflictEditor.click();
    expect(
      await sendHostMessage(page, {
        kind: "exec_command",
        command: "insert_date",
        payload: { date: "2026-12-23" },
      }),
    ).toBe(true);
    expect(
      await sendHostMessage(page, {
        kind: "document_update",
        documentId: "doc_e2e_offline_article",
        title: "Offline Roundtrip",
        documentKind: "article",
        markdown: "## Server concurrent edit\n\nServer body.",
        version: 6,
      }),
    ).toBe(true);
    await expect(conflictEditor).toContainText("2026-12-23");
    await expect(conflictEditor).not.toContainText("Server concurrent edit");
    expect(
      await sendHostMessage(page, { kind: "flush_now", requestId: "e2e_conflict_flush" }),
    ).toBe(true);
    await expect
      .poll(async () => {
        const msgs = await readPostedMessages(page);
        return msgs.some(
          (m) =>
            m.kind === "save_markdown" &&
            m.documentId === "doc_e2e_offline_article" &&
            typeof m.markdown === "string" &&
            m.markdown.includes("2026-12-23"),
        );
      })
      .toBe(true);
    const conflictSave = (await readPostedMessages(page))
      .filter(
        (m) =>
          m.kind === "save_markdown" &&
          m.documentId === "doc_e2e_offline_article" &&
          typeof m.markdown === "string" &&
          m.markdown.includes("2026-12-23"),
      )
      .at(-1);
    expect(conflictSave?.expectedVersion).toBe(5);
    expect(
      (await readPostedMessages(page)).some(
        (m) => m.kind === "flush_ack" && m.requestId === "e2e_conflict_flush" && m.ok === true,
      ),
    ).toBe(true);

    // Outline: stable nodeId + ADE source binding survive suspend/reload with the same identity.
    const bindings = [
      {
        id: "bnd_e2e_offline_ade",
        title: "Offline ADE Thread",
        adeKind: "claude-code",
        status: "running",
        deepLink: "https://example.com/ade/offline",
        lastSummary: "Queued while offline",
      },
    ];
    const outlineNodes = [
      {
        id: "nod_e2e_offline_root",
        documentId: "doc_e2e_offline_outline",
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Ship offline outline",
        checked: false,
        collapsed: false,
        sourceBindingId: "bnd_e2e_offline_ade",
      },
      {
        id: "nod_e2e_offline_child",
        documentId: "doc_e2e_offline_outline",
        parentNodeId: "nod_e2e_offline_root",
        orderKey: "a0",
        contentMarkdown: "Verify ADE binding",
        checked: false,
        collapsed: false,
        sourceBindingId: null,
      },
    ];
    expect(
      await sendHostMessage(page, {
        kind: "init",
        documentId: "doc_e2e_offline_outline",
        title: "Offline Outline",
        documentKind: "outline",
        markdown: "- Ship offline outline\n  - Verify ADE binding",
        version: 2,
        theme,
        mode: "edit",
        bindings,
        highlights: [],
        outlineNodes,
      }),
    ).toBe(true);
    const outlineRoot = page.locator('[data-node-id="nod_e2e_offline_root"]');
    await expect(outlineRoot).toBeVisible();
    await expect(outlineRoot).toHaveAttribute("data-source-binding-id", "bnd_e2e_offline_ade");
    await expect(page.locator('[data-node-id="nod_e2e_offline_child"]')).toContainText(
      "Verify ADE binding",
    );
    const beforeOutlineBatchCount = (await readPostedMessages(page)).filter(
      (m) => m.kind === "outline_batch",
    ).length;
    await outlineRoot
      .locator('[role="checkbox"]')
      .first()
      .dispatchEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    await expect
      .poll(async () => {
        const msgs = (await readPostedMessages(page)).filter((m) => m.kind === "outline_batch");
        return msgs.slice(beforeOutlineBatchCount).some(
          (m) =>
            Array.isArray(m.operations) &&
            m.operations.some(
              (op: Record<string, unknown>) =>
                op.op === "update" &&
                op.nodeId === "nod_e2e_offline_root" &&
                op.checked === true,
            ),
        );
      })
      .toBe(true);
    const updatedNodes = outlineNodes.map((node) =>
      node.id === "nod_e2e_offline_root" ? { ...node, checked: true } : node,
    );

    await page.reload();
    await expect
      .poll(async () => (await readPostedMessages(page)).some((m) => m.kind === "ready"))
      .toBe(true);
    expect(
      await sendHostMessage(page, {
        kind: "init",
        documentId: "doc_e2e_offline_outline",
        title: "Offline Outline",
        documentKind: "outline",
        markdown: "- Ship offline outline\n  - Verify ADE binding",
        version: 3,
        theme,
        mode: "edit",
        bindings,
        highlights: [],
        outlineNodes: updatedNodes,
      }),
    ).toBe(true);
    const recoveredRoot = page.locator('[data-node-id="nod_e2e_offline_root"]');
    await expect(recoveredRoot).toBeVisible();
    await expect(recoveredRoot).toHaveAttribute("data-source-binding-id", "bnd_e2e_offline_ade");
    await expect(recoveredRoot).toHaveAttribute("data-checked", "true");
    await expect(page.locator('[data-node-id="nod_e2e_offline_child"]')).toContainText(
      "Verify ADE binding",
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(apiRequests).toEqual([]);
  });

  test.describe("390px narrow viewport reading ergonomics", () => {
    test.use({ viewport: { width: NARROW_VIEWPORT_WIDTH, height: NARROW_VIEWPORT_HEIGHT } });

    test("wide table and long code block isolate horizontal scroll with zero page-level overflow", async ({
      page,
    }) => {
      if (!server) {
        throw new Error("Mobile editor static server failed to initialize");
      }

      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await installReactNativeWebViewMock(page);
      await page.goto(
        `${server.origin}/mobile-editor/preload?surface=light&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`,
      );
      await expect
        .poll(async () => (await readPostedMessages(page)).some((message) => message.kind === "ready"))
        .toBe(true);

      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_overflow",
          title: "Wide Content Isolation",
          documentKind: "article",
          markdown: WIDE_CONTENT_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "read",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      const readStage = page.locator('[data-slot="mobile-article-read-stage"]');
      await expect(readStage.locator(".inkade-table-wrap")).toBeVisible();
      await expect(readStage.locator('[data-slot="code-block-card"]')).toBeVisible();
      await expect(readStage.locator(".inkade-table-wrap")).toContainText(
        "ProbeCellContentWideEnoughToOverflow",
      );
      await expect(readStage.locator('[data-slot="code-block-card"] pre')).toContainText(
        "single-line-code-probe",
      );

      const overflow = await page.evaluate(() => {
        const stage = document.querySelector('[data-slot="mobile-article-read-stage"]');
        const prose = stage?.querySelector<HTMLElement>(".inkade-prose") ?? null;
        const table = stage?.querySelector<HTMLElement>(".inkade-table-wrap") ?? null;
        const codeCard = stage?.querySelector<HTMLElement>('[data-slot="code-block-card"]') ?? null;
        // Shiki highlights lazily, so the scrolling element can be the direct `<pre>`
        // (deferred) or the highlight wrapper `<div>`/its `<pre>` (hydrated).
        const codeScrollContainers = Array.from(
          codeCard?.querySelectorAll<HTMLElement>("pre, div") ?? [],
        )
          .map((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return {
              clientWidth: element.clientWidth,
              scrollWidth: element.scrollWidth,
              overflowX: style.overflowX,
              overscrollBehaviorX: style.overscrollBehaviorX,
              rect: { left: rect.left, right: rect.right },
            };
          })
          .filter((entry) => entry.overflowX === "auto");
        const codePreMaskImages = Array.from(codeCard?.querySelectorAll<HTMLElement>("pre") ?? []).map(
          (element) => getComputedStyle(element).maskImage,
        );

        const measure = (element: Element | null) => {
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            overflowX: style.overflowX,
            overscrollBehaviorX: style.overscrollBehaviorX,
            rightEdgeCue: getComputedStyle(element, "::after").backgroundImage,
            rect: { left: rect.left, right: rect.right, width: rect.width },
          };
        };

        return {
          innerWidth: window.innerWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          prose: measure(prose),
          table: measure(table),
          codeCard: measure(codeCard),
          codeScrollContainers,
          codePreMaskImages,
        };
      });

      if (!overflow.prose || !overflow.table || !overflow.codeCard) {
        throw new Error("Wide table / code block overflow probe could not resolve canvas content");
      }

      // Zero page-level horizontal overflow at 390px, in both directions of the containment chain.
      expect(overflow.innerWidth).toBe(NARROW_VIEWPORT_WIDTH);
      expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
      expect(overflow.bodyScrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
      expect(overflow.prose.scrollWidth).toBeLessThanOrEqual(overflow.prose.clientWidth);

      // The wide table scrolls inside its own wrapper instead of widening the page.
      expect(overflow.table.overflowX).toBe("auto");
      expect(overflow.table.overscrollBehaviorX).toBe("contain");
      expect(overflow.table.scrollWidth).toBeGreaterThan(overflow.table.clientWidth);
      expect(overflow.table.rect.left).toBeGreaterThanOrEqual(0);
      expect(overflow.table.rect.right).toBeLessThanOrEqual(overflow.innerWidth);
      expect(overflow.table.rightEdgeCue).toContain("gradient");

      // The long single-line code block scrolls inside the card with a right-edge fade cue.
      expect(overflow.codeCard.overscrollBehaviorX).toBe("contain");
      expect(overflow.codeCard.rect.left).toBeGreaterThanOrEqual(0);
      expect(overflow.codeCard.rect.right).toBeLessThanOrEqual(overflow.innerWidth);
      expect(overflow.codeCard.rightEdgeCue).toContain("gradient");
      expect(overflow.codeScrollContainers.length).toBeGreaterThan(0);
      const overflowingCodeContainers = overflow.codeScrollContainers.filter(
        (entry) => entry.scrollWidth > entry.clientWidth,
      );
      expect(overflowingCodeContainers.length).toBeGreaterThan(0);
      expect(overflowingCodeContainers.every((entry) => entry.overscrollBehaviorX === "contain")).toBe(
        true,
      );
      expect(
        overflowingCodeContainers.every(
          (entry) => entry.rect.left >= 0 && entry.rect.right <= overflow.innerWidth,
        ),
      ).toBe(true);
      expect(
        overflow.codePreMaskImages.some((maskImage) => maskImage.includes("linear-gradient")),
      ).toBe(true);

      expect(pageErrors).toEqual([]);
    });

    test("read-mode selection emits a bounded anchor and hides the desktop reader toolbar", async ({
      page,
    }) => {
      if (!server) {
        throw new Error("Mobile editor static server failed to initialize");
      }

      await installReactNativeWebViewMock(page);
      await page.goto(
        `${server.origin}/mobile-editor/preload?surface=light&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`,
      );
      await expect
        .poll(async () => (await readPostedMessages(page)).some((message) => message.kind === "ready"))
        .toBe(true);

      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_overflow",
          title: "Wide Content Isolation",
          documentKind: "article",
          markdown: WIDE_CONTENT_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "read",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      const anchorParagraph = page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose p')
        .first();
      await expect(anchorParagraph).toBeVisible();
      const paragraphText = (await anchorParagraph.textContent()) ?? "";

      // A real pointer drag must reach the host as a read-mode selection anchor.
      const dragStartIndex = (await readPostedMessages(page)).length;
      const box = await anchorParagraph.boundingBox();
      if (!box) throw new Error("Read-mode anchor paragraph has no layout box");
      const dragY = box.y + Math.min(box.height / 2, 16);
      await page.mouse.move(box.x + 2, dragY);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 2, dragY, { steps: 12 });
      await page.mouse.up();

      const dragSelection = await findBridgeMessage(
        page,
        "read_selection_change",
        (message) => message.active === true,
        dragStartIndex,
      );
      expect(dragSelection.documentId).toBe("doc_e2e_overflow");
      const draggedQuote = readBridgeStringField(dragSelection, "quote");
      expect(draggedQuote.length).toBeGreaterThan(0);
      expect(draggedQuote).toBe(draggedQuote.trim());
      expect(paragraphText).toContain(draggedQuote);
      expect(
        (await readPostedMessages(page))
          .slice(dragStartIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);

      // The desktop Web ReaderSelectionToolbar overlay is mounted but suppressed on the mobile canvas.
      const overlay = await page.evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll('[data-inkade-overlay-owner][data-inkade-ui-overlay="true"]'),
        );
        return {
          owners: nodes.map((node) => node.getAttribute("data-inkade-overlay-owner")),
          displays: nodes.map((node) => getComputedStyle(node).display),
        };
      });
      expect(overlay.owners.length).toBeGreaterThan(0);
      expect(overlay.owners.every((owner) => owner === "inkade-article-reader")).toBe(true);
      expect(overlay.displays.every((display) => display === "none")).toBe(true);

      // An exact selection carries the trimmed quote plus bounded prefix/suffix context and a rect.
      const exactStartIndex = (await readPostedMessages(page)).length;
      const exactSelectionApplied = await page.evaluate(() => {
        const stage = document.querySelector('[data-slot="mobile-article-read-stage"]');
        const paragraphs = Array.from(stage?.querySelectorAll(".inkade-prose p") ?? []);
        const target = paragraphs.find((element) =>
          (element.textContent ?? "").includes("alpha beta gamma delta"),
        );
        const textNode = target?.firstChild;
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return false;
        const text = textNode.textContent ?? "";
        const start = text.indexOf("alpha beta gamma delta");
        if (start < 0) return false;
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + "alpha beta gamma delta".length);
        const selection = window.getSelection();
        if (!selection) return false;
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
      });
      expect(exactSelectionApplied).toBe(true);

      const exactSelection = await findBridgeMessage(
        page,
        "read_selection_change",
        (message) => message.quote === "alpha beta gamma delta",
        exactStartIndex,
      );
      expect(exactSelection.active).toBe(true);
      const prefixContext = readBridgeStringField(exactSelection, "prefixContext");
      const suffixContext = readBridgeStringField(exactSelection, "suffixContext");
      expect(prefixContext.length).toBeGreaterThan(0);
      expect(prefixContext.length).toBeLessThanOrEqual(48);
      expect(prefixContext.endsWith("Inkade reading ergonomics: ")).toBe(true);
      expect(suffixContext.length).toBeGreaterThan(0);
      expect(suffixContext.length).toBeLessThanOrEqual(48);
      expect(suffixContext.startsWith(" epsilon zeta eta theta.")).toBe(true);

      const selectionRect = exactSelection.rect as Record<string, unknown>;
      expect(Object.keys(selectionRect).sort()).toEqual(["height", "left", "top", "width"]);
      for (const value of Object.values(selectionRect)) {
        expect(Number.isFinite(value)).toBe(true);
      }
      expect(Number(selectionRect.width)).toBeGreaterThan(0);
      expect(Number(selectionRect.height)).toBeGreaterThan(0);
      expect(Number(selectionRect.left)).toBeGreaterThanOrEqual(0);
      expect(Number(selectionRect.left) + Number(selectionRect.width)).toBeLessThanOrEqual(
        NARROW_VIEWPORT_WIDTH + 1,
      );

      // An authenticated clear_selection drops the DOM range and reports the inactive anchor.
      const clearStartIndex = (await readPostedMessages(page)).length;
      expect(await sendHostMessage(page, { kind: "clear_selection" })).toBe(true);
      const clearedSelection = await findBridgeMessage(
        page,
        "read_selection_change",
        (message) => message.active === false,
        clearStartIndex,
      );
      expect(clearedSelection.documentId).toBe("doc_e2e_overflow");
      expect(await readDomSelectionRangeCount(page)).toBe(0);
    });

    test("smart tap-to-edit requests edit mode for article prose only, never clips, links or drags", async ({
      page,
    }) => {
      if (!server) {
        throw new Error("Mobile editor static server failed to initialize");
      }

      await installReactNativeWebViewMock(page);
      await page.goto(
        `${server.origin}/mobile-editor/preload?surface=light&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`,
      );
      await expect
        .poll(async () => (await readPostedMessages(page)).some((message) => message.kind === "ready"))
        .toBe(true);

      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_overflow",
          title: "Wide Content Isolation",
          documentKind: "article",
          markdown: WIDE_CONTENT_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "read",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      const articleBody = page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose p')
        .first();
      await expect(articleBody).toBeVisible();

      // 1. Plain article body tap -> authenticated request_edit_mode for the open document.
      const tapStartIndex = (await readPostedMessages(page)).length;
      await articleBody.click({ position: { x: 24, y: 10 } });
      const editRequest = await findBridgeMessage(
        page,
        "request_edit_mode",
        (message) => message.documentId === "doc_e2e_overflow",
        tapStartIndex,
      );
      expect(editRequest).toEqual({
        kind: "request_edit_mode",
        documentId: "doc_e2e_overflow",
      });

      // 2. Link tap opens the external URL and must never request edit mode.
      const linkStartIndex = (await readPostedMessages(page)).length;
      await page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose a[href="https://example.com/docs"]')
        .click();
      const externalOpen = await findBridgeMessage(
        page,
        "open_external_url",
        (message) => message.url === "https://example.com/docs",
        linkStartIndex,
      );
      expect(externalOpen.url).toBe("https://example.com/docs");
      expect(
        (await readPostedMessages(page))
          .slice(linkStartIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);

      // 3. A drag selection is not a tap: it emits the read anchor but never requests edit mode.
      const dragStartIndex = (await readPostedMessages(page)).length;
      const box = await articleBody.boundingBox();
      if (!box) throw new Error("Article body paragraph has no layout box");
      const dragY = box.y + Math.min(box.height / 2, 16);
      await page.mouse.move(box.x + 2, dragY);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 2, dragY, { steps: 12 });
      await page.mouse.up();
      await findBridgeMessage(
        page,
        "read_selection_change",
        (message) => message.active === true && readBridgeStringField(message, "quote").length > 0,
        dragStartIndex,
      );
      expect(
        (await readPostedMessages(page))
          .slice(dragStartIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);

      // 4. Dismissing an active selection with a prose tap must NOT flip into edit mode: the tap is a
      // selection-dismiss gesture, and only the pointerup edge ever looks collapsed.
      const dismissStartIndex = (await readPostedMessages(page)).length;
      const dismissSelectionApplied = await page.evaluate(() => {
        const stage = document.querySelector('[data-slot="mobile-article-read-stage"]');
        const paragraphs = Array.from(stage?.querySelectorAll(".inkade-prose p") ?? []);
        const target = paragraphs.find((element) =>
          (element.textContent ?? "").includes("alpha beta gamma delta"),
        );
        const textNode = target?.firstChild;
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return false;
        const text = textNode.textContent ?? "";
        const start = text.indexOf("alpha beta gamma delta");
        if (start < 0) return false;
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + "alpha beta gamma delta".length);
        const selection = window.getSelection();
        if (!selection) return false;
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
      });
      expect(dismissSelectionApplied).toBe(true);
      await findBridgeMessage(
        page,
        "read_selection_change",
        (message) => message.active === true,
        dismissStartIndex,
      );
      await articleBody.click({ position: { x: 24, y: 10 } });
      // The tap collapses the selection, which the read observer reports; by then a tap-to-edit
      // request would already have been posted synchronously from pointerup.
      await findBridgeMessage(
        page,
        "read_selection_change",
        (message) => message.active === false,
        dismissStartIndex,
      );
      expect(
        (await readPostedMessages(page))
          .slice(dismissStartIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);

      // 5. `<summary>` disclosures are interactive read-mode controls, not edit-mode entry points.
      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_disclosure",
          title: "Disclosure Toggles",
          documentKind: "article",
          markdown: DISCLOSURE_READ_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "read",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      const summary = page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose summary')
        .first();
      await expect(summary).toBeVisible();

      // Prose inside the disclosure still enters edit mode (the disclosure itself is not a wall).
      const disclosureBodyIndex = (await readPostedMessages(page)).length;
      await page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose details p')
        .first()
        .click({ position: { x: 40, y: 8 } });
      const disclosureEdit = await findBridgeMessage(
        page,
        "request_edit_mode",
        (message) => message.documentId === "doc_e2e_disclosure",
        disclosureBodyIndex,
      );
      expect(disclosureEdit.documentId).toBe("doc_e2e_disclosure");

      // The `<summary>` toggle itself is an interactive control: toggling it must stay in read mode.
      const disclosureStartIndex = (await readPostedMessages(page)).length;
      await summary.click();
      // The disclosure toggled, proving the click reached the real target before asserting silence.
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const details = document.querySelector(
              '[data-slot="mobile-article-read-stage"] .inkade-prose details',
            );
            return details instanceof HTMLDetailsElement ? details.open : null;
          }),
        )
        .toBe(false);
      expect(
        (await readPostedMessages(page))
          .slice(disclosureStartIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);

      // 6. Agent thread bindings render as `mark[data-binding-id]` in read mode and open the thread
      // instead of entering edit mode. The bridge binding summary carries no quote anchor, so the
      // reader's anchor-wrap shape is injected directly to exercise the real tap listener.
      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_binding_mark",
          title: "Agent Bindings",
          documentKind: "article",
          markdown: BINDING_MARK_READ_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "read",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      const bindingBody = page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose p')
        .first();
      await expect(bindingBody).toBeVisible();
      expect(
        await page.evaluate(() => {
          const paragraph = document.querySelector(
            '[data-slot="mobile-article-read-stage"] .inkade-prose p',
          );
          if (!paragraph) return false;
          const mark = document.createElement("mark");
          mark.setAttribute("data-binding-id", "bnd_e2e_tap");
          mark.setAttribute("data-color", "blue");
          mark.textContent = paragraph.textContent ?? "";
          paragraph.textContent = "";
          paragraph.appendChild(mark);
          return true;
        }),
      ).toBe(true);
      const bindingMark = page
        .locator('[data-slot="mobile-article-read-stage"] mark[data-binding-id="bnd_e2e_tap"]')
        .first();
      await expect(bindingMark).toBeVisible();
      const bindingMarkIndex = (await readPostedMessages(page)).length;
      await bindingMark.click({ position: { x: 20, y: 8 } });
      expect(
        (await readPostedMessages(page))
          .slice(bindingMarkIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);

      // 7. Clip bodies stay read-first: the tap places a caret but never flips into edit mode.
      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_clip",
          title: "Clipped Body",
          documentKind: "clip",
          markdown: CLIP_READ_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "read",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      const clipBody = page
        .locator('[data-slot="mobile-article-read-stage"] .inkade-prose p')
        .first();
      await expect(clipBody).toBeVisible();
      const clipStartIndex = (await readPostedMessages(page)).length;
      await clipBody.click({ position: { x: 30, y: 10 } });
      expect(await readDomSelectionRangeCount(page)).toBeGreaterThan(0);
      expect(
        (await readPostedMessages(page))
          .slice(clipStartIndex)
          .filter((message) => message.kind === "request_edit_mode"),
      ).toEqual([]);
    });

    test("set_keyboard_inset syncs the canvas variable, calibrates caret scroll and resets on read mode", async ({
      page,
    }) => {
      if (!server) {
        throw new Error("Mobile editor static server failed to initialize");
      }

      await installReactNativeWebViewMock(page);
      await page.goto(
        `${server.origin}/mobile-editor/preload?surface=light&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`,
      );
      await expect
        .poll(async () => (await readPostedMessages(page)).some((message) => message.kind === "ready"))
        .toBe(true);

      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_caret",
          title: "Caret Calibration",
          documentKind: "article",
          markdown: CARET_CALIBRATION_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "edit",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);

      await expect(
        page.locator('[data-slot="mobile-article-edit-stage"] .ProseMirror'),
      ).toBeVisible();

      const baselineInset = await readCanvasKeyboardInset(page);
      expect(["", "0px"]).toContain(baselineInset);
      const baselinePaddingBottomPx = await readCanvasPaddingBottomPx(page);

      // The caret sits below the keyboard boundary, then a single synchronous inset message
      // must move exactly the minimal scroll that keeps it 28px above the dock.
      const calibration = await page.evaluate(
        ({ token, viewportHeight }) => {
          window.scrollTo(0, 0);
          const prose = document.querySelector(
            '[data-slot="mobile-article-edit-stage"] .ProseMirror',
          );
          const paragraphs = Array.from(prose?.querySelectorAll("p") ?? []);
          let target: Element | null = null;
          let bestDistance = Number.POSITIVE_INFINITY;
          for (const paragraph of paragraphs) {
            const rect = paragraph.getBoundingClientRect();
            const distance = Math.abs(rect.top + rect.height / 2 - viewportHeight * 0.71);
            if (rect.height > 0 && distance < bestDistance) {
              bestDistance = distance;
              target = paragraph;
            }
          }
          const textNode =
            target && document.createTreeWalker(target, NodeFilter.SHOW_TEXT).nextNode();
          if (!textNode) return null;
          const range = document.createRange();
          range.setStart(textNode, 0);
          range.collapse(true);
          const selection = window.getSelection();
          if (!selection) return null;
          selection.removeAllRanges();
          selection.addRange(range);

          const before = {
            scrollY: window.scrollY,
            caretBottom: range.getBoundingClientRect().bottom,
          };
          const receiver = (
            window as unknown as {
              __INKADE_MOBILE_CANVAS_RECEIVE__?: (
                raw: unknown,
                sessionToken?: string,
              ) => boolean;
            }
          ).__INKADE_MOBILE_CANVAS_RECEIVE__;
          if (typeof receiver !== "function") return null;
          const accepted = receiver({ kind: "set_keyboard_inset", insetPx: 340 }, token);
          const appliedRange = selection.getRangeAt(0).getBoundingClientRect();
          const canvas = document.querySelector('[data-slot="mobile-editor-canvas"]');
          return {
            accepted,
            innerHeight: window.innerHeight,
            before,
            after: {
              scrollY: window.scrollY,
              caretTop: appliedRange.top,
              caretBottom: appliedRange.bottom,
              inset: document.documentElement.style.getPropertyValue(
                "--inkade-mobile-keyboard-inset",
              ),
              paddingBottomPx: canvas
                ? Number.parseFloat(getComputedStyle(canvas).paddingBottom)
                : Number.NaN,
            },
          };
        },
        { token: E2E_BRIDGE_TOKEN, viewportHeight: NARROW_VIEWPORT_HEIGHT },
      );

      if (!calibration) {
        throw new Error("Keyboard inset caret calibration probe could not resolve the editor caret");
      }

      expect(calibration.accepted).toBe(true);
      expect(calibration.after.inset).toBe("340px");
      expect(calibration.after.paddingBottomPx - baselinePaddingBottomPx).toBeCloseTo(340, 1);

      const keyboardBoundary = calibration.innerHeight - 340 - 28;
      const expectedDelta = calibration.before.caretBottom - keyboardBoundary;
      expect(expectedDelta).toBeGreaterThan(0);
      const appliedDelta = calibration.after.scrollY - calibration.before.scrollY;
      expect(appliedDelta).toBeGreaterThan(0);
      expect(Math.abs(appliedDelta - expectedDelta)).toBeLessThanOrEqual(2);
      expect(calibration.after.caretBottom).toBeLessThanOrEqual(keyboardBoundary + 1);
      // The caret calibration must never overshoot past the top edge of the canvas viewport.
      expect(calibration.after.caretTop).toBeGreaterThanOrEqual(-1);

      // Schema bounds stay strict: 1200 is the maximum accepted inset, 1201 / -1 are rejected.
      expect(await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: 1200 })).toBe(true);
      expect(await readCanvasKeyboardInset(page)).toBe("1200px");
      expect(await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: 1201 })).toBe(false);
      expect(await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: -1 })).toBe(false);
      expect(await readCanvasKeyboardInset(page)).toBe("1200px");

      // Leaving edit mode resets the inset, and read-mode insets can never raise it again.
      expect(await sendHostMessage(page, { kind: "set_mode", mode: "read" })).toBe(true);
      await expect.poll(() => readCanvasKeyboardInset(page)).toBe("0px");
      expect(await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: 300 })).toBe(true);
      expect(await readCanvasKeyboardInset(page)).toBe("0px");
    });

    test("tokenless and wrong-token messages fail closed without mutating inset or selection", async ({
      page,
    }) => {
      if (!server) {
        throw new Error("Mobile editor static server failed to initialize");
      }

      await installReactNativeWebViewMock(page);
      await page.goto(
        `${server.origin}/mobile-editor/preload?surface=light&accent=indigo&paper=default&bridgeToken=${E2E_BRIDGE_TOKEN}`,
      );
      await expect
        .poll(async () => (await readPostedMessages(page)).some((message) => message.kind === "ready"))
        .toBe(true);

      expect(
        await sendHostMessage(page, {
          kind: "init",
          documentId: "doc_e2e_caret",
          title: "Caret Calibration",
          documentKind: "article",
          markdown: CARET_CALIBRATION_MARKDOWN,
          version: 1,
          theme: E2E_CANVAS_THEME,
          mode: "edit",
          bindings: [],
          highlights: [],
        }),
      ).toBe(true);
      await expect(
        page.locator('[data-slot="mobile-article-edit-stage"] .ProseMirror'),
      ).toBeVisible();

      expect(await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: 200 })).toBe(true);
      expect(await readCanvasKeyboardInset(page)).toBe("200px");
      const authenticatedPaddingBottomPx = await readCanvasPaddingBottomPx(page);

      expect(
        await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: 640 }, null),
      ).toBe(false);
      expect(
        await sendHostMessage(page, { kind: "set_keyboard_inset", insetPx: 640 }, "wrong_token"),
      ).toBe(false);
      expect(await readCanvasKeyboardInset(page)).toBe("200px");
      expect(await readCanvasPaddingBottomPx(page)).toBe(authenticatedPaddingBottomPx);

      const selectionApplied = await page.evaluate(() => {
        const prose = document.querySelector('[data-slot="mobile-article-edit-stage"] .ProseMirror');
        if (!prose) return false;
        const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode();
        while (textNode && (textNode.textContent ?? "").trim().length < 12) {
          textNode = walker.nextNode();
        }
        if (!textNode) return false;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 12);
        const selection = window.getSelection();
        if (!selection) return false;
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
      });
      expect(selectionApplied).toBe(true);
      await expect.poll(() => readDomSelectionRangeCount(page)).toBe(1);

      expect(await sendHostMessage(page, { kind: "clear_selection" }, null)).toBe(false);
      expect(await sendHostMessage(page, { kind: "clear_selection" }, "wrong_token")).toBe(false);
      expect(await readDomSelectionRangeCount(page)).toBe(1);

      expect(await sendHostMessage(page, { kind: "clear_selection" })).toBe(true);
      await expect.poll(() => readDomSelectionRangeCount(page)).toBe(0);
    });
  });
});
