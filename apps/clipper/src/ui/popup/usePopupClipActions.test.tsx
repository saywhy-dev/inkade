import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { asSpaceId, clipperTemplateSchema } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { inkadeNotifier } from "@inkade/ui/composites";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { jsonResponse, makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../../test-helpers/seed-connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { useOptionsController } from "../options/useOptionsController.ts";
import { useTemplateManagerState } from "../templates/useTemplateManagerState.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { usePopupActions } from "./usePopupActions.ts";
import { usePopupClipActions } from "./usePopupClipActions.ts";
import { usePopupHighlightActions } from "./usePopupHighlightActions.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

const SAMPLE_ARTICLE = makeSampleArticle();

/** A template whose Liquid body cannot be parsed (`{% if %}` never closed). */
const BROKEN_TEMPLATE = clipperTemplateSchema.parse({
  id: "tpl_broken",
  name: "Broken Liquid",
  triggers: [],
  behavior: "create",
  titleTemplate: "{{title}}",
  tagsTemplate: "",
  contentTemplate: "{% if author %}hello",
});

describe("@inkade/clipper usePopupClipActions template failure recovery", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_popup_clip",
      },
    });
    usePopupStore.setState({
      extraction: { status: "ready", article: SAMPLE_ARTICLE },
      templates: [BROKEN_TEMPLATE],
      selectedTemplateId: BROKEN_TEMPLATE.id,
      submittingClip: false,
      status: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
    initInkadeI18n("zh-CN");
  });

  test("S11-F02: a Liquid syntax error surfaces an error status and always releases submittingClip", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    let clip!: (action: "create-new" | "update-body" | "update-meta") => Promise<void>;
    function Harness() {
      clip = usePopupClipActions({
        discardDraft: () => {},
        scheduleAutoCloseIfEnabled: () => {},
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    await act(async () => {
      await clip("create-new");
    });

    const state = usePopupStore.getState();
    expect(state.submittingClip).toBe(false);
    expect(state.status?.kind).toBe("error");
    expect(state.status?.text).not.toContain("{% if author %}");
    expect(state.status?.text).toContain("剪藏失败：未知错误");

    // The submit lock is released, so the retry runs instead of being short-circuited by the
    // `state.submittingClip` guard left set by the failed render.
    act(() => {
      usePopupStore.setState({ status: null });
    });
    await act(async () => {
      await clip("create-new");
    });
    expect(usePopupStore.getState().status?.kind).toBe("error");
    expect(usePopupStore.getState().submittingClip).toBe(false);
  });

  test("queued offline clip discards the draft and never auto-closes the popup", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    const validTemplate = clipperTemplateSchema.parse({
      id: "tpl_plain",
      name: "Plain",
      triggers: [],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "",
      contentTemplate: "{{content}}",
    });
    let webExt: InstalledWebExtMock | null = null;

    try {
      webExt = installWebExtMock({
        runtimeSendMessage: () =>
          Promise.resolve({ ok: true, queued: true, message: "Queued offline", snapshot: [] }),
      });
      useClipperSettingsStore.setState({
        settings: {
          ...useClipperSettingsStore.getState().settings,
          autoClosePopupOnClip: true,
        },
      });
      usePopupStore.setState({
        extraction: { status: "ready", article: SAMPLE_ARTICLE },
        templates: [validTemplate],
        selectedTemplateId: validTemplate.id,
        submittingClip: false,
        status: null,
      });

      const autoCloseCalls: number[] = [];
      let discardCalls = 0;
      let clipFn!: (action: "create-new" | "update-body" | "update-meta") => Promise<void>;
      function QueuedHarness() {
        clipFn = usePopupClipActions({
          discardDraft: () => {
            discardCalls += 1;
          },
          scheduleAutoCloseIfEnabled: () => autoCloseCalls.push(1),
        });
        return null;
      }

      root = createRoot(env.rootEl);
      act(() => {
        root?.render(<QueuedHarness />);
      });
      await act(async () => {
        await clipFn("create-new");
      });

      expect(discardCalls).toBe(1);
      expect(autoCloseCalls).toEqual([]);
      expect(usePopupStore.getState().status?.kind).toBe("success");
      expect(
        webExt.sentMessages.filter(
          (m) => (m as { readonly type?: unknown }).type === CLIPPER_MESSAGES.bgClipPage,
        ),
      ).toHaveLength(1);
    } finally {
      webExt?.restore();
    }
  });

  test("online background clip success discards the draft and clears prior auto-close timers on repeat scheduling", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    const validTemplate = clipperTemplateSchema.parse({
      id: "tpl_plain",
      name: "Plain",
      triggers: [],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "",
      contentTemplate: "{{content}}",
    });
    let webExt: InstalledWebExtMock | null = null;
    const prevSetTimeout: unknown = Reflect.get(globalThis.window, "setTimeout");
    const prevClearTimeout: unknown = Reflect.get(globalThis.window, "clearTimeout");
    const prevWinClose: unknown = Reflect.get(globalThis.window, "close");
    let nextTimerId = 100;
    const scheduledIds: number[] = [];
    const clearedIds: number[] = [];
    let closedCount = 0;

    try {
      webExt = installWebExtMock({
        runtimeSendMessage: () => Promise.resolve({ ok: true, message: "Clipped online" }),
      });
      useClipperSettingsStore.setState({
        settings: {
          ...useClipperSettingsStore.getState().settings,
          autoClosePopupOnClip: true,
        },
      });
      usePopupStore.setState({
        extraction: { status: "ready", article: SAMPLE_ARTICLE },
        templates: [validTemplate],
        selectedTemplateId: validTemplate.id,
        submittingClip: false,
        status: null,
      });

      // Verify useAutoCloseScheduler cancels previous timer before scheduling another.
      (globalThis.window as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((
        _cb: TimerHandler,
      ) => {
        const id = (nextTimerId += 1);
        scheduledIds.push(id);
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout;
      (globalThis.window as unknown as { clearTimeout: typeof clearTimeout }).clearTimeout = ((
        id: number,
      ) => {
        clearedIds.push(id);
      }) as unknown as typeof clearTimeout;
      (globalThis.window as unknown as { close: () => void }).close = () => {
        closedCount += 1;
      };

      const dummyRef = { current: false };
      let discardCalls = 0;
      let popupActions!: ReturnType<typeof usePopupActions>;
      function ActionsHarness() {
        popupActions = usePopupActions({
          userEditedFormRef: dummyRef,
          markUserEdited: () => undefined,
          discardDraft: () => {
            discardCalls += 1;
          },
          applyTemplatePreview: () => undefined,
          extractFromTab: () => Promise.resolve(null),
        });
        return null;
      }

      root = createRoot(env.rootEl);
      act(() => {
        root?.render(<ActionsHarness />);
      });
      await act(async () => {
        await popupActions.handleClipPage("create-new");
        await popupActions.handleClipPage("create-new");
      });

      expect(discardCalls).toBe(2);
      expect(scheduledIds).toHaveLength(2);
      expect(clearedIds).toContain(scheduledIds[0]!);
      expect(
        webExt.sentMessages.filter(
          (m) => (m as { readonly type?: unknown }).type === CLIPPER_MESSAGES.bgClipPage,
        ),
      ).toHaveLength(2);
      expect(closedCount).toBe(0);
    } finally {
      webExt?.restore();
      (globalThis.window as unknown as Record<string, unknown>).setTimeout = prevSetTimeout;
      (globalThis.window as unknown as Record<string, unknown>).clearTimeout = prevClearTimeout;
      (globalThis.window as unknown as Record<string, unknown>).close = prevWinClose;
    }
  });
});

describe("@inkade/clipper highlight direct fallback & inkadeNotifier migration", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;
  let prevFetch: typeof globalThis.fetch | undefined;

  function setupHighlightDom() {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://example.com/post",
    });
    const keys = [
      "window",
      "document",
      "HTMLElement",
      "Node",
      "Event",
      "CustomEvent",
      "getComputedStyle",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ] as const;
    const prev = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
    Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: dom.window.HTMLElement });
    Object.defineProperty(globalThis, "Node", { configurable: true, value: dom.window.Node });
    Object.defineProperty(globalThis, "Event", { configurable: true, value: dom.window.Event });
    Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: dom.window.CustomEvent });
    Object.defineProperty(globalThis, "getComputedStyle", {
      configurable: true,
      value: dom.window.getComputedStyle.bind(dom.window),
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      value: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      value: (id: number) => clearTimeout(id),
    });
    const matchMediaMock = () => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
    Object.defineProperty(dom.window, "matchMedia", { configurable: true, value: matchMediaMock });
    Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: matchMediaMock });
    return {
      container: dom.window.document.getElementById("root")!,
      restore: () => {
        for (const [k, desc] of prev) {
          if (desc) {
            Object.defineProperty(globalThis, k, desc);
          } else {
            delete (globalThis as Record<string, unknown>)[k];
          }
        }
        dom.window.close();
      },
    };
  }

  beforeEach(() => {
    initInkadeI18n("en-US");
    prevFetch = globalThis.fetch;
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    restoreDom?.();
    restoreDom = null;
    webExt?.restore();
    webExt = null;
    if (prevFetch) {
      globalThis.fetch = prevFetch;
    }
  });

  test("usePopupHighlightActions falls back to runDirect when background channel disconnects for highlight sync and selection clip", async () => {
    const env = setupHighlightDom();
    restoreDom = env.restore;
    root = createRoot(env.container);
    let requestSeq = 0;

    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        const type = (msg as { readonly type?: unknown }).type;
        if (type === CLIPPER_MESSAGES.bgSyncHighlight || type === CLIPPER_MESSAGES.bgClipSelection) {
          return Promise.reject(new Error("Could not establish connection. Receiving end does not exist."));
        }
        return Promise.resolve({ ok: true });
      },
    });
    await saveClipperSettingsForTests({
      serverUrl: "https://inkade.example.test",
      token: "tok_popup_hl",
      defaultSpaceId: asSpaceId("spc_hl"),
    });

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      requestSeq += 1;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/clips/lookup")) {
        return Promise.resolve(jsonResponse({ found: false, document: null, comments: [] }));
      }
      if (url.endsWith("/api/v1/spaces") && method === "GET") {
        return Promise.resolve(jsonResponse({ spaces: [{ id: "spc_hl", workspaceId: "ws_1", name: "HL", slug: "hl", icon: "folder", color: "indigo", sortOrder: 0, isInbox: true, archivedAt: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }] }));
      }
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          mutations?: Array<{
            mutationId: string;
            clientSeq: number;
            op: {
              op: string;
              relation?: string;
              action?: string;
              entityId: string;
              targetId?: string;
              spaceId?: string;
              input?: Record<string, unknown>;
            };
          }>;
        };
        const results = (body.mutations ?? []).map((m) => ({
          mutationId: m.mutationId,
          clientSeq: m.clientSeq,
          status: "applied",
          entity:
            m.op.op === "relation.mutate" &&
            m.op.relation === "entity_comment" &&
            m.op.action === "create"
              ? {
                  id: m.op.entityId,
                  workspaceId: "ws_1",
                  spaceId: m.op.spaceId ?? "spc_hl",
                  targetType: "document",
                  targetId: m.op.targetId ?? "doc_hl_direct_1",
                  parentId: null,
                  anchorKind: "text_quote",
                  color: "amber",
                  anchor: {
                    url: "https://example.com/post",
                    title: "Direct Fallback Article",
                    quote: "Highlighted sentence",
                    prefixContext: "",
                    suffixContext: "",
                    anchorStatus: "anchored",
                  },
                  bodyMarkdown: "Highlight note",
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
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  deletedAt: null,
                }
              : {
                  id: m.op.entityId,
                  workspaceId: "ws_1",
                  spaceId: "spc_hl",
                  title: "Direct Fallback Article",
                  slug: "direct-fallback-article",
                  kind: "clip",
                  contentMarkdown: "Quote body",
                  excerpt: "Quote body",
                  tags: [],
                  version: 1,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                },
        }));
        return Promise.resolve(jsonResponse({ results, serverHlc: "2026-01-01T00:00:00.000Z#0" }));
      }
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              document: {
                id: "doc_hl_direct_1",
                workspaceId: "ws_1",
                spaceId: "spc_hl",
                title: "Direct Fallback Article",
                slug: "direct-fallback-article",
                kind: "clip",
                contentMarkdown: "Quote body",
                excerpt: "Quote body",
                tags: [],
                version: 1,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/comments") && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              comment: {
                id: "cmt_direct_1",
                workspaceId: "ws_1",
                entityType: "document",
                entityId: "doc_hl_direct_1",
                bodyMarkdown: "Highlight note",
                color: "amber",
                anchor: {
                  url: "https://example.com/post",
                  title: "Direct Fallback Article",
                  quote: "Highlighted sentence",
                  prefixContext: "",
                  suffixContext: "",
                },
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            },
            201,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    }) as unknown as typeof globalThis.fetch;

    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://inkade.example.test",
        token: "tok_popup_hl",
        defaultSpaceId: asSpaceId("spc_hl"),
      },
    });
    usePopupStore.setState({
      activeTab: { id: 1, url: "https://example.com/post", title: "Direct Fallback Article" },
      extraction: { status: "ready", article: makeSampleArticle() },
      selection: {
        url: "https://example.com/post",
        title: "Direct Fallback Article",
        quote: "Highlighted sentence",
        prefixContext: "",
        suffixContext: "",
      },
      selectionMarkdown: "> Highlighted sentence",
      title: "Direct Fallback Article",
      spaceId: asSpaceId("spc_hl"),
      highlightColor: "amber",
      highlightNote: "Highlight note",
    });

    let actions!: ReturnType<typeof usePopupHighlightActions>;
    const discardCalls: number[] = [];
    const autoCloseCalls: number[] = [];
    function HighlightHarness() {
      actions = usePopupHighlightActions({
        discardDraft: () => discardCalls.push(1),
        scheduleAutoCloseIfEnabled: () => autoCloseCalls.push(1),
      });
      return null;
    }
    act(() => {
      root?.render(<HighlightHarness />);
    });

    await act(async () => {
      await actions.handleSyncHighlight();
    });
    expect(usePopupStore.getState().status?.kind).toBe("success");
    expect(requestSeq).toBeGreaterThanOrEqual(2);
    expect(discardCalls).toHaveLength(1);
    expect(autoCloseCalls).toHaveLength(1);

    const callsBeforeSelection = requestSeq;
    await act(async () => {
      await actions.handleClipSelectionOnly();
    });
    expect(usePopupStore.getState().status?.kind).toBe("success");
    expect(requestSeq).toBeGreaterThan(callsBeforeSelection);
    // Direct fallback shares the same online success tail: discard draft + auto-close.
    expect(discardCalls).toHaveLength(2);
    expect(autoCloseCalls).toHaveLength(2);
  });

  test("background highlight/selection success discards drafts and auto-closes online, while queued offline discards without auto-close", async () => {
    const env = setupHighlightDom();
    restoreDom = env.restore;
    root = createRoot(env.container);
    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({ ok: true, documentId: "doc_hl_bg_1", message: "Saved highlight" }),
    });
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://inkade.example.test",
        token: "tok_popup_hl",
        defaultSpaceId: asSpaceId("spc_hl"),
        autoClosePopupOnClip: true,
      },
    });
    usePopupStore.setState({
      activeTab: { id: 1, url: "https://example.com/post", title: "BG Highlight Article" },
      extraction: { status: "ready", article: makeSampleArticle() },
      selection: {
        url: "https://example.com/post",
        title: "BG Highlight Article",
        quote: "Highlighted sentence",
        prefixContext: "",
        suffixContext: "",
      },
      selectionMarkdown: "> Highlighted sentence",
      title: "BG Highlight Article",
      spaceId: asSpaceId("spc_hl"),
      highlightColor: "amber",
      highlightNote: "Highlight note",
    });

    let actions!: ReturnType<typeof usePopupHighlightActions>;
    const discardCalls: number[] = [];
    const autoCloseCalls: number[] = [];
    function HighlightHarness() {
      actions = usePopupHighlightActions({
        discardDraft: () => discardCalls.push(1),
        scheduleAutoCloseIfEnabled: () => autoCloseCalls.push(1),
      });
      return null;
    }
    act(() => {
      root?.render(<HighlightHarness />);
    });

    await act(async () => {
      await actions.handleSyncHighlight();
    });
    await act(async () => {
      await actions.handleClipSelectionOnly();
    });
    expect(discardCalls).toHaveLength(2);
    expect(autoCloseCalls).toHaveLength(2);

    // Queued offline background ack: discard drafts but never auto-close.
    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({ ok: true, queued: true, message: "Queued offline", snapshot: [] }),
    });
    usePopupStore.setState({
      selection: {
        url: "https://example.com/post",
        title: "BG Highlight Article",
        quote: "Highlighted sentence",
        prefixContext: "",
        suffixContext: "",
      },
      selectionMarkdown: "> Highlighted sentence",
      title: "BG Highlight Article",
      spaceId: asSpaceId("spc_hl"),
      highlightColor: "amber",
      highlightNote: "Queued note",
    });

    await act(async () => {
      await actions.handleSyncHighlight();
    });
    expect(discardCalls).toHaveLength(3);
    expect(autoCloseCalls).toHaveLength(2);
    expect(usePopupStore.getState().status?.kind).toBe("success");

    act(() => {
      usePopupStore.setState({ status: null });
    });
    await act(async () => {
      await actions.handleClipSelectionOnly();
    });
    expect(discardCalls).toHaveLength(4);
    expect(autoCloseCalls).toHaveLength(2);
    expect(usePopupStore.getState().status?.kind).toBe("success");
  });

  test("useOptionsController and useTemplateManagerState notify through inkadeNotifier rather than raw toastManager", async () => {
    const env = setupHighlightDom();
    restoreDom = env.restore;
    root = createRoot(env.container);
    webExt = installWebExtMock();

    const successSpy = spyOn(inkadeNotifier, "success").mockImplementation(() => undefined);
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => undefined);

    let controller!: ReturnType<typeof useOptionsController>;
    let templateState!: ReturnType<typeof useTemplateManagerState>;
    const failingTemplateClient = {
      templates: {
        list: () => Promise.reject(new Error("sync pull offline")),
      },
    } as unknown as Parameters<typeof useTemplateManagerState>[0]["client"];
    function HooksHarness() {
      controller = useOptionsController();
      templateState = useTemplateManagerState({ client: failingTemplateClient });
      return null;
    }

    try {
      await act(async () => {
        root?.render(<HooksHarness />);
        await Promise.resolve();
      });

      await act(async () => {
        await controller.handleClearTagCache();
        await Promise.resolve();
      });
      expect(successSpy).toHaveBeenCalled();

      await act(async () => {
        await templateState.runCloudSync("pull");
        await Promise.resolve();
      });
      expect(errorSpy).toHaveBeenCalled();
      expect(String(errorSpy.mock.calls[0]?.[0] ?? "")).not.toContain("NETWORK_ERROR");
      expect(String(errorSpy.mock.calls[0]?.[0] ?? "")).not.toContain("sync pull offline");

      errorSpy.mockClear();
      const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(
        new TypeError("connect ECONNREFUSED"),
      );
      try {
        await act(async () => {
          await controller.handleTestConnection();
          await Promise.resolve();
        });
      } finally {
        fetchSpy.mockRestore();
      }
      expect(errorSpy).toHaveBeenCalled();
      expect(String(errorSpy.mock.calls[0]?.[0] ?? "")).not.toContain("UNKNOWN");
      expect(String(errorSpy.mock.calls[0]?.[0] ?? "")).not.toContain("TIMEOUT");
    } finally {
      successSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test("usePopupClipActions localizes classified TIMEOUT write error instead of leaking raw code", async () => {
    const env = setupHighlightDom();
    restoreDom = env.restore;
    initInkadeI18n("en-US");
    const validTemplate = clipperTemplateSchema.parse({
      id: "tpl_plain_timeout",
      name: "Plain",
      triggers: [],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "",
      contentTemplate: "{{content}}",
    });
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "TIMEOUT" }),
    });
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_popup_timeout",
      },
    });
    usePopupStore.setState({
      extraction: { status: "ready", article: makeSampleArticle() },
      templates: [validTemplate],
      selectedTemplateId: validTemplate.id,
      submittingClip: false,
      status: null,
    });
    let clip!: (action: "create-new" | "update-body" | "update-meta") => Promise<void>;
    function TimeoutHarness() {
      clip = usePopupClipActions({
        discardDraft: () => {},
        scheduleAutoCloseIfEnabled: () => {},
      });
      return null;
    }
    root = createRoot(env.container);
    act(() => {
      root?.render(<TimeoutHarness />);
    });
    await act(async () => {
      await clip("create-new");
    });
    const text = usePopupStore.getState().status?.text ?? "";
    expect(text).not.toContain("TIMEOUT");
    expect(text).not.toContain("UNKNOWN");
    expect(text).toContain("No confirmation was received");
  });

  test("C-P1-01: authRequired replies surface error status, preserve drafts/notes, and skip auto-close", async () => {
    const env = setupHighlightDom();
    restoreDom = env.restore;
    initInkadeI18n("zh-CN");
    const validTemplate = clipperTemplateSchema.parse({
      id: "tpl_plain_auth_req",
      name: "Plain",
      triggers: [],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "",
      contentTemplate: "{{content}}",
    });
    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({
          ok: true,
          queued: true,
          authRequired: true,
          message: "令牌已失效：已暂存",
          snapshot: [],
        }),
    });
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_revoked",
        autoClosePopupOnClip: true,
      },
    });
    usePopupStore.setState({
      extraction: { status: "ready", article: makeSampleArticle() },
      templates: [validTemplate],
      selectedTemplateId: validTemplate.id,
      selection: {
        url: "https://example.com/post",
        title: "Auth Required Article",
        quote: "Highlighted quote",
        prefixContext: "",
        suffixContext: "",
      },
      selectionMarkdown: "> Highlighted quote",
      title: "Auth Required Article",
      personalNote: "Keep this personal note",
      highlightNote: "Keep this highlight note",
      submittingClip: false,
      submittingHighlight: false,
      status: null,
    });

    let discardCalls = 0;
    let autoCloseCalls = 0;
    let clip!: (action: "create-new" | "update-body" | "update-meta") => Promise<void>;
    let hlActions!: ReturnType<typeof usePopupHighlightActions>;
    function AuthRequiredHarness() {
      clip = usePopupClipActions({
        discardDraft: () => {
          discardCalls += 1;
        },
        scheduleAutoCloseIfEnabled: () => {
          autoCloseCalls += 1;
        },
      });
      hlActions = usePopupHighlightActions({
        discardDraft: () => {
          discardCalls += 1;
        },
        scheduleAutoCloseIfEnabled: () => {
          autoCloseCalls += 1;
        },
      });
      return null;
    }
    root = createRoot(env.container);
    act(() => {
      root?.render(<AuthRequiredHarness />);
    });

    act(() => {
      usePopupStore.setState({ connection: { status: "connected" }, status: null });
    });
    await act(async () => {
      await clip("create-new");
    });
    expect(usePopupStore.getState().status?.kind).toBe("error");
    expect(usePopupStore.getState().connection).toEqual({
      status: "error",
      error: "登录或访问令牌已失效，请重新配置。",
    });
    expect(usePopupStore.getState().personalNote).toBe("Keep this personal note");
    expect(discardCalls).toBe(0);
    expect(autoCloseCalls).toBe(0);

    act(() => {
      usePopupStore.setState({ connection: { status: "connected" }, status: null });
    });
    await act(async () => {
      await hlActions.handleSyncHighlight();
    });
    expect(usePopupStore.getState().status?.kind).toBe("error");
    expect(usePopupStore.getState().connection).toEqual({
      status: "error",
      error: "登录或访问令牌已失效，请重新配置。",
    });
    expect(usePopupStore.getState().highlightNote).toBe("Keep this highlight note");
    expect(discardCalls).toBe(0);
    expect(autoCloseCalls).toBe(0);

    act(() => {
      usePopupStore.setState({ connection: { status: "connected" }, status: null });
    });
    await act(async () => {
      await hlActions.handleClipSelectionOnly();
    });
    expect(usePopupStore.getState().status?.kind).toBe("error");
    expect(usePopupStore.getState().connection).toEqual({
      status: "error",
      error: "登录或访问令牌已失效，请重新配置。",
    });
    expect(usePopupStore.getState().highlightNote).toBe("Keep this highlight note");
    expect(discardCalls).toBe(0);
    expect(autoCloseCalls).toBe(0);
  });
});
