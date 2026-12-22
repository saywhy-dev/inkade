import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { saveClipperSettingsForTests as saveClipperSettings } from "../test-helpers/seed-connection.ts";
import { asSpaceId } from "@inkade/core/clipper-lite";
import { initInkadeI18n, t } from "@inkade/i18n";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";

import { sendMessageEnsuringScript } from "../shared/webext.ts";
import {
  createDeferredResponse,
  jsonResponse,
  makeSampleArticle,
} from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import {
  handleClipLinkAction,
  handleClipPageAction,
  handleSaveImageAction,
} from "./handlers/clip-actions.ts";
import { handleClipSelectionOnlyAction } from "./handlers/highlight-actions.ts";
import { dispatchBackgroundMessage } from "./router.ts";

const SAMPLE_ARTICLE = makeSampleArticle({
  url: "https://example.com/actions",
  title: "Actions Spec Article",
});

function makeDocRecord(id = "doc_act_1", title = "Actions Spec Article") {
  return {
    id,
    workspaceId: "ws_1",
    spaceId: "spc_inbox",
    kind: "clip",
    title,
    slug: "actions-spec-article",
    dailyDate: null,
    contentMarkdown: "# Body",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    sourceUrl: "https://example.com/actions",
    sourceMeta: {},
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function makeCommentRecord(id = "cmt_1", targetId = "doc_act_1", quote = "Key insight") {
  return {
    id,
    workspaceId: "ws_1",
    spaceId: "spc_inbox",
    targetType: "document",
    targetId,
    parentId: null,
    anchorKind: "text_quote",
    anchor: {
      quote,
      prefixContext: "before ",
      suffixContext: " after",
    },
    color: "amber",
    bodyMarkdown: "Initial note",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: null,
    authorName: "",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
  };
}

describe("@inkade/clipper background actions & webext helpers", () => {
  let webExt: InstalledWebExtMock;
  let prevFetch: typeof globalThis.fetch;
  let prevLocalStorage: PropertyDescriptor | undefined;
  let openOptionsCalls = 0;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    prevFetch = globalThis.fetch;
    prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    delete (globalThis as { localStorage?: Storage }).localStorage;
    openOptionsCalls = 0;

    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: true }),
      tabsSendMessage: (_tabId, msg) => {
        const typed = msg as { type?: string };
        if (typed.type === "INKADE_EXTRACT_BUNDLE") {
          return Promise.resolve({
            article: SAMPLE_ARTICLE,
            selection: null,
            selectionMarkdown: "> Selected snippet",
          });
        }
        return Promise.resolve({ ok: true });
      },
    });
    const runtime = webExt.chromeMock["runtime"] as { openOptionsPage: () => Promise<void> };
    runtime.openOptionsPage = () => {
      openOptionsCalls += 1;
      return Promise.resolve();
    };
  });

  afterEach(() => {
    webExt.restore();
    globalThis.fetch = prevFetch;
    if (prevLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });

  test("clip-actions sets '!' badge on restricted URLs, opens Options when unconfigured, and queues offline on network error", async () => {
    // Restricted tab URL sets '!' error badge without opening Options
    await handleClipPageAction({ id: 3, url: "chrome://settings" });
    expect(webExt.badgeTexts).toContainEqual({ text: "!", tabId: 3 });
    expect(openOptionsCalls).toBe(0);

    // Unconfigured settings opens Options page across page/link/image actions
    await handleClipPageAction({ id: 4, url: "https://example.com/actions" });
    await handleClipLinkAction("https://example.com/linked", { id: 4, url: "https://example.com/actions" });
    await handleSaveImageAction("https://cdn.example.com/pic.png", {
      id: 4,
      url: "https://example.com/actions",
      title: "Page",
    });
    expect(openOptionsCalls).toBe(3);

    // Configured settings + network error queues offline items instead of dropping clips
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_1",
      defaultSpaceId: asSpaceId("spc_inbox"),
    });
    globalThis.fetch = (() =>
      Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof globalThis.fetch;

    await handleClipPageAction({ id: 4, url: "https://example.com/actions" });
    await handleClipLinkAction("https://example.com/linked", { id: 4, url: "https://example.com/actions" });

    const queued = await loadOfflineQueueItems();
    expect(queued.map((item) => item.kind)).toEqual(["clip-page", "ingest-url"]);
  });

  test("highlight-actions supports create, restore, update, and selection clip flows", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      webAppUrl: "https://app.inkade.test",
      token: "tok_hl",
      defaultSpaceId: asSpaceId("spc_inbox"),
    });

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/clips/lookup")) {
        return Promise.resolve(jsonResponse({ found: true, document: makeDocRecord(), comments: [] }));
      }
      if (url.endsWith("/api/v1/comments") && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          anchor?: { quote?: string };
          bodyMarkdown?: string;
        };
        return Promise.resolve(
          jsonResponse(
            { comment: makeCommentRecord("cmt_created", "doc_act_1", body.anchor?.quote ?? "Key insight") },
            201,
          ),
        );
      }
      if (url.includes("/api/v1/comments") && method === "GET") {
        return Promise.resolve(
          jsonResponse({ comments: [makeCommentRecord("cmt_created", "doc_act_1", "Key insight")] }),
        );
      }
      if (url.endsWith("/api/v1/comments/cmt_created") && method === "PATCH") {
        return Promise.resolve(
          jsonResponse({
            comment: {
              ...makeCommentRecord("cmt_created", "doc_act_1", "Key insight"),
              color: "sky",
              bodyMarkdown: "Updated note",
            },
          }),
        );
      }
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        return Promise.resolve(jsonResponse({ document: makeDocRecord("doc_sel_1", "Selection Title") }, 201));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    }) as unknown as typeof globalThis.fetch;

    // 1. Create highlight
    const createRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: "INKADE_UI_CREATE_HIGHLIGHT",
          anchor: {
            url: "https://example.com/actions",
            title: "Actions Spec Article",
            quote: "Key insight",
            prefixContext: "before ",
            suffixContext: " after",
          },
          color: "amber",
          bodyMarkdown: "Initial note",
        },
        { tabId: 9, tabUrl: "https://example.com/actions", tabTitle: "Actions Spec Article" },
        createRes.sendResponse,
      ),
    ).toBe(true);
    expect(await createRes.promise).toMatchObject({
      ok: true,
      documentId: "doc_act_1",
      createdClip: false,
      openUrl: "https://app.inkade.test/docs/doc_act_1",
    });

    // 2. Restore highlight
    const restoreRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: "INKADE_UI_RESTORE_HIGHLIGHT",
          documentId: "doc_act_1",
          anchor: {
            url: "https://example.com/actions",
            title: "Actions Spec Article",
            quote: "Restored quote",
            prefixContext: "",
            suffixContext: "",
          },
          color: "emerald",
        },
        { tabId: 9 },
        restoreRes.sendResponse,
      ),
    ).toBe(true);
    expect(await restoreRes.promise).toMatchObject({
      ok: true,
      comment: { anchor: { quote: "Restored quote" } },
    });

    // 3. Update highlight
    const updateRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: "INKADE_UI_UPDATE_HIGHLIGHT",
          commentId: "cmt_created",
          patch: { color: "sky", bodyMarkdown: "Updated note" },
        },
        { tabId: 9 },
        updateRes.sendResponse,
      ),
    ).toBe(true);
    expect(await updateRes.promise).toMatchObject({
      ok: true,
      comment: { id: "cmt_created", color: "sky", bodyMarkdown: "Updated note" },
    });

    // 4. Selection clip via runtime message and via context menu action
    const selMsgRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: "INKADE_UI_CLIP_SELECTION",
          url: "https://example.com/actions",
          title: "Selection Title",
          selectionMarkdown: "> Selected quote",
        },
        { tabId: 9 },
        selMsgRes.sendResponse,
      ),
    ).toBe(true);
    expect(await selMsgRes.promise).toMatchObject({
      ok: true,
      documentId: "doc_sel_1",
      message: t("clipper.selectionClipSuccess", { title: "Selection Title" }),
    });

    await handleClipSelectionOnlyAction(
      { id: 9, url: "https://example.com/actions", title: "Selection Title" },
      "Fallback selection",
    );
    expect(webExt.badgeTexts).toContainEqual({ text: "✓", tabId: 9 });

    // Empty selection must NOT silently fail or fall back to clipping the full page.
    webExt.restore();
    webExt = installWebExtMock({
      tabsSendMessage: (_tabId, msg) => {
        const typed = msg as { type?: string };
        if (typed.type === "INKADE_EXTRACT_BUNDLE") {
          return Promise.resolve({
            article: SAMPLE_ARTICLE,
            selection: null,
            selectionMarkdown: "",
          });
        }
        return Promise.resolve({ ok: true });
      },
    });
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_hl",
      defaultSpaceId: asSpaceId("spc_inbox"),
    });
    await handleClipSelectionOnlyAction({
      id: 14,
      url: "https://example.com/actions",
      title: "Empty Selection Page",
    });
    expect(webExt.badgeTexts).toContainEqual({ text: "!", tabId: 14 });
  });

  test("sendMessageEnsuringScript skips injection when listener replies, and dynamically injects + retries on undefined or error", async () => {
    // Case 1: direct reply -> no executeScript call
    webExt.restore();
    webExt = installWebExtMock({
      tabsSendMessage: () => Promise.resolve({ ready: true }),
    });
    expect(await sendMessageEnsuringScript(10, "content-page-ui.js", { type: "PING" })).toEqual({
      ready: true,
    });
    expect(webExt.executedScripts).toHaveLength(0);

    // Case 2: MV3 undefined reply -> injects script and retries once
    let attempt = 0;
    webExt.restore();
    webExt = installWebExtMock({
      tabsSendMessage: () => {
        attempt += 1;
        return Promise.resolve(attempt === 1 ? undefined : { injected: true });
      },
    });
    expect(await sendMessageEnsuringScript(11, "content-extractor.js", { type: "EXTRACT" })).toEqual(
      { injected: true },
    );
    expect(webExt.executedScripts).toEqual([
      { target: { tabId: 11 }, files: ["content-extractor.js"] },
    ]);

    // Case 3: initial sendMessage throws -> injects script and retries once
    let errAttempt = 0;
    webExt.restore();
    webExt = installWebExtMock({
      tabsSendMessage: () => {
        errAttempt += 1;
        if (errAttempt === 1) {
          return Promise.reject(new Error("Could not establish connection. Receiving end does not exist."));
        }
        return Promise.resolve({ recovered: true });
      },
    });
    expect(await sendMessageEnsuringScript(12, "content-page-ui.js", { type: "TOAST" })).toEqual({
      recovered: true,
    });
    expect(webExt.executedScripts).toEqual([
      { target: { tabId: 12 }, files: ["content-page-ui.js"] },
    ]);

    // Case 4: executeScript fails -> returns null safely
    const scripting = webExt.chromeMock["scripting"] as {
      executeScript: () => Promise<unknown[]>;
    };
    scripting.executeScript = () => Promise.reject(new Error("Cannot access chrome:// URL"));
    const tabs = webExt.chromeMock["tabs"] as {
      sendMessage: () => Promise<unknown>;
    };
    tabs.sendMessage = () => Promise.reject(new Error("No receiver"));
    expect(await sendMessageEnsuringScript(13, "content-page-ui.js", { type: "TOAST" })).toBeNull();
  });
});
