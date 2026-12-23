import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
} from "@inkade/core";
import { initInkadeI18n, zhCN } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { jsonResponse, makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { SidePanelAdeTab } from "./SidePanelAdeTab.tsx";
import { SidePanelCaptureTab } from "./SidePanelCaptureTab.tsx";
import { SidePanelRelatedTab } from "./SidePanelRelatedTab.tsx";
import { resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";
import { buildHandoffContextText, useSidePanelAdeActions } from "./useSidePanelAdeActions.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
    pretendToBeVisual: true,
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedNavigator = globalThis.navigator;
  const savedNode = globalThis.Node;
  const savedElement = globalThis.Element;
  const savedHTMLElement = globalThis.HTMLElement;
  const savedMutationObserver = globalThis.MutationObserver;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as unknown as { navigator: unknown }).navigator = dom.window.navigator;
  (globalThis as unknown as { Node: unknown }).Node = dom.window.Node;
  (globalThis as unknown as { Element: unknown }).Element = dom.window.Element;
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
  (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
    dom.window.MutationObserver;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as unknown as { navigator: unknown }).navigator = savedNavigator;
      (globalThis as unknown as { Node: unknown }).Node = savedNode;
      (globalThis as unknown as { Element: unknown }).Element = savedElement;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = savedHTMLElement;
      (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
        savedMutationObserver;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

function makeBinding(status: AdeThreadBinding["status"] = "running"): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_s54_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_inbox"),
    target: { entityType: "document", entityId: asDocumentId("doc_s54") },
    targetTitle: null,
    anchor: null,
    adeKind: "bb",
    externalWorkspaceId: null,
    externalThreadId: "thr_s54",
    deepLink: null,
    title: "Active external review",
    status,
    lastSummary: "Working...",
    unreadResult: false,
    lastSyncedAt: "2026-12-23T00:00:00.000Z",
    createdAt: "2026-12-23T00:00:00.000Z",
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    activities: [],
    pendingApproval: null,
    steeringQueue: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
  };
}

describe("Stage 5.4 C13 sidepanel on-demand handoff & outbound confirmation", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;
  const prevFetch = globalThis.fetch;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_s54",
        defaultSpaceId: asSpaceId("spc_inbox"),
      },
    });
    useSidePanelStore.setState({
      activeTab: { id: 1, url: "https://example.com/article", title: "Sample Article" },
      extracted: makeSampleArticle({ url: "https://example.com/article", title: "Sample Article" }),
      selection: {
        quote: "Selected quote for handoff",
        prefixContext: "",
        suffixContext: "",
        url: "https://example.com/article",
        title: "Sample Article",
      },
      connectionStatus: "connected",
      adeKind: "bb",
      adePrompt: "Summarize this quote",
      adeIncludeSelection: true,
      adeAppendDaily: false,
      adeSubmitting: false,
      lookup: {
        found: true,
        normalizedUrl: "https://example.com/article",
        document: null,
        comments: [],
        threadBindings: [makeBinding("running")],
      },
      status: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    webExt?.restore();
    webExt = null;
    restoreDom?.();
    restoreDom = null;
    globalThis.fetch = prevFetch;
  });

  test("Capture and Related views expose on-demand handoff triggers, and AdeTab shows scope preview + Stop button", () => {
    const env = setupDom();
    restoreDom = env.restore;
    const handoffCalls: Array<{ readonly includeSelection?: boolean } | undefined> = [];
    const canceledIds: string[] = [];

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(
        <SidePanelCaptureTab
          isConfigured
          onDeleteHighlight={() => undefined}
          onFlushNoteNow={() => undefined}
          onLocateHighlight={() => undefined}
          onNoteChange={() => undefined}
          onOpenDoc={() => undefined}
          onOpenHandoff={(opts) => handoffCalls.push(opts)}
          onOpenOptions={() => undefined}
          onQuickClip={() => undefined}
          onQuickCreateHighlight={() => undefined}
          onRetryConnect={() => undefined}
          onSaveClipMeta={() => undefined}
          onUndoDeleteHighlight={() => undefined}
          onUpdateHighlightColor={() => undefined}
        />,
      );
    });

    const handoffBtn = env.rootEl.querySelector<HTMLButtonElement>(
      '[data-testid="sidepanel-handoff-trigger"]',
    );
    const sendQuoteBtn = env.rootEl.querySelector<HTMLButtonElement>(
      '[data-testid="sidepanel-send-quote-trigger"]',
    );
    expect(handoffBtn).not.toBeNull();
    expect(sendQuoteBtn).not.toBeNull();
    expect(handoffBtn?.textContent).toContain("1");

    act(() => {
      handoffBtn?.click();
      sendQuoteBtn?.click();
    });
    expect(handoffCalls).toEqual([undefined, { includeSelection: true }]);

    useSidePanelStore.setState({
      relatedHits: [
        {
          documentId: asDocumentId("doc_rel"),
          title: "Related Doc",
          snippet: "snippet",
          matchSource: "keyword",
        },
      ],
    });
    act(() => {
      root?.render(
        <SidePanelRelatedTab
          isConfigured
          onAppendDaily={() => undefined}
          onCiteInAde={() => undefined}
          onOpenDoc={() => undefined}
          onSearchSubmit={() => undefined}
        />,
      );
    });
    expect(env.rootEl.querySelector('[data-testid="related-handoff-trigger"]')).not.toBeNull();

    // Render handoff drawer body offline
    useSidePanelStore.setState({ connectionStatus: "error" });
    act(() => {
      root?.render(
        <SidePanelAdeTab
          isConfigured
          onCancelBinding={(id) => canceledIds.push(id)}
          onCopyContext={() => undefined}
          onDispatchAde={() => undefined}
          onIncludeFullPageChange={() => undefined}
          onOpenDoc={() => undefined}
        />,
      );
    });
    const text = env.rootEl.textContent ?? "";
    expect(text).toContain(zhCN.clipper.sidePanelHandoffOfflineNotice);
    expect(text).toContain(zhCN.clipper.sidePanelHandoffFullPageExcluded);
    expect(text).toContain("Selected quote for handoff");

    const stopBtn = Array.from(env.rootEl.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes(zhCN.clipper.sidePanelBindingStopBtn),
    );
    expect(stopBtn).toBeDefined();
    act(() => {
      stopBtn?.click();
    });
    expect(canceledIds).toEqual(["bnd_s54_1"]);
  });

  test("useSidePanelAdeActions gates outbound dispatch behind confirmPayload, omits full page by default, queues offline honestly, and builds copy context", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const queuedPayloads: unknown[] = [];

    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        queuedPayloads.push(msg);
        return Promise.resolve({ ok: true, snapshot: [] });
      },
    });

    const contextText = buildHandoffContextText({
      prompt: "Check claims",
      url: "https://example.com/article",
      title: "Sample Article",
      quote: "Selected quote",
      includeFullPage: false,
      fullPageMarkdown: "SECRET FULL PAGE BODY",
    });
    expect(contextText).toContain("Check claims");
    expect(contextText).toContain("Selected quote");
    expect(contextText).not.toContain("SECRET FULL PAGE BODY");

    let api!: ReturnType<typeof useSidePanelAdeActions>;
    function Harness() {
      api = useSidePanelAdeActions({
        isConfigured: true,
        isHandoffOpen: true,
        refreshContext: () => Promise.resolve(),
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // Offline handoff request opens confirmation dialog with honest offline warning
    useSidePanelStore.setState({ connectionStatus: "error" });
    act(() => {
      api.requestDispatchAde();
    });
    expect(api.confirmPayload).not.toBeNull();
    expect(api.confirmPayload?.scopeSummary).toContain(zhCN.clipper.sidePanelHandoffFullPageExcluded);
    expect(api.confirmPayload?.warningText).toContain(zhCN.clipper.sidePanelHandoffOfflineNotice);
    expect(queuedPayloads).toHaveLength(0);

    // Confirming while offline queues awaiting confirmation without pretending sent or including full page
    await act(async () => {
      await api.handleDispatchAde();
    });
    expect(queuedPayloads).toHaveLength(1);
    const queuedMsg = queuedPayloads[0] as { readonly payload?: { readonly extracted?: unknown } };
    expect(queuedMsg.payload?.extracted).toBeUndefined();
    expect(useSidePanelStore.getState().status?.text).toContain("待确认");

    // Cancel active binding calls backend cancel endpoint
    const cancelCalls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      cancelCalls.push(`${init?.method ?? "GET"} ${url}`);
      return Promise.resolve(jsonResponse({ binding: makeBinding("canceled") }));
    }) as unknown as typeof fetch;

    await act(async () => {
      await api.handleCancelBinding(asThreadBindingId("bnd_s54_1"));
    });
    expect(cancelCalls.some((c) => c.includes("/cancel"))).toBe(true);
    expect(useSidePanelStore.getState().lookup?.threadBindings[0]?.status).toBe("canceled");
  });

  test("resets adeIncludeFullPage and closes confirmPayload on tab/account switch, and blocks mismatched confirm snapshot", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const queuedPayloads: unknown[] = [];

    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        queuedPayloads.push(msg);
        return Promise.resolve({ ok: true, snapshot: [] });
      },
    });

    const activeContextKeyRef = { current: "tab-1|https://example.com/a" };
    const activeScopeKeyRef = { current: "https://api.inkade.test|tok_a" };

    let api!: ReturnType<typeof useSidePanelAdeActions>;
    function Harness() {
      api = useSidePanelAdeActions({
        isConfigured: true,
        isHandoffOpen: true,
        activeContextKeyRef,
        activeScopeKeyRef,
        refreshContext: () => Promise.resolve(),
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // Enable full-page opt-in and lock a confirm snapshot on page A / account A.
    useSidePanelStore.setState({
      connectionStatus: "error",
      adePrompt: "Locked prompt A",
    });
    act(() => {
      api.setAdeIncludeFullPage(true);
    });
    act(() => {
      api.requestDispatchAde();
    });
    expect(api.adeIncludeFullPage).toBe(true);
    expect(api.confirmPayload).not.toBeNull();
    const initialSettings = useClipperSettingsStore.getState().settings;
    expect(api.confirmPayload?.contextKey).toBe("tab-1|https://example.com/a");
    expect(api.confirmPayload?.scopeKey).toBe(
      resolveSidePanelScopeKey(initialSettings.serverUrl, initialSettings.token),
    );
    expect(api.confirmPayload?.includeFullPage).toBe(true);
    expect(api.confirmPayload?.preset).toBe("Locked prompt A");
    expect(Object.isFrozen(api.confirmPayload)).toBe(true);

    // Mutating context key before confirm MUST reject dispatch with zero send and close dialog.
    activeContextKeyRef.current = "tab-2|https://example.com/b";
    useSidePanelStore.setState({ adePrompt: "Prompt B" });
    await act(async () => {
      await api.handleDispatchAde();
    });
    expect(queuedPayloads).toHaveLength(0);
    expect(api.confirmPayload).toBeNull();
    expect(api.adeIncludeFullPage).toBe(false);
    expect(useSidePanelStore.getState().status?.kind).toBe("error");

    // Re-open on tab-2, then simulate external settings store account switch WITHOUT mutating stale activeScopeKeyRef -> resets includeFullPage & confirmPayload and blocks stale dispatch.
    act(() => {
      api.setAdeIncludeFullPage(true);
    });
    act(() => {
      api.requestDispatchAde();
    });
    expect(api.confirmPayload).not.toBeNull();
    // Intentionally leave activeScopeKeyRef.current pointing to the old account!
    act(() => {
      useClipperSettingsStore.setState({
        settings: {
          ...useClipperSettingsStore.getState().settings,
          serverUrl: "https://api.other.test",
          token: "tok_b",
        },
      });
    });
    expect(api.adeIncludeFullPage).toBe(false);
    expect(api.confirmPayload).toBeNull();

    // Even before React re-renders, switching settings mid-confirm must block handleDispatchAde with zero fetch.
    activeScopeKeyRef.current = resolveSidePanelScopeKey("https://api.other.test", "tok_b");
    act(() => {
      api.setAdeIncludeFullPage(true);
    });
    act(() => {
      api.requestDispatchAde();
    });
    expect(api.confirmPayload).not.toBeNull();
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.third.test",
        token: "tok_c",
      },
    });
    await act(async () => {
      await api.handleDispatchAde();
    });
    expect(queuedPayloads).toHaveLength(0);
    expect(api.confirmPayload).toBeNull();
    expect(api.adeIncludeFullPage).toBe(false);

    // handleCancelBinding must ignore stale response after context switches mid-flight.
    let resolveCancel!: (res: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveCancel = resolve;
      })) as unknown as typeof fetch;
    useSidePanelStore.setState({
      lookup: {
        found: true,
        normalizedUrl: "https://example.com/b",
        document: null,
        comments: [],
        threadBindings: [makeBinding("running")],
      },
    });
    const cancelPromise = act(async () => {
      const p = api.handleCancelBinding(asThreadBindingId("bnd_s54_1"));
      activeContextKeyRef.current = "tab-3|https://example.com/c";
      resolveCancel(jsonResponse({ binding: makeBinding("canceled") }));
      await p;
    });
    await cancelPromise;
    expect(useSidePanelStore.getState().lookup?.threadBindings[0]?.status).toBe("running");
  });
});
