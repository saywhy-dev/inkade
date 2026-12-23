import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  type EntityCommentRecord,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, createRef, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../test-helpers/seed-connection.ts";
import { useClipperSettingsStore } from "./stores/settings-store.ts";
import { usePopupStore } from "./stores/popup-store.ts";
import { useSidePanelStore } from "./stores/sidepanel-store.ts";
import { usePopupActions } from "./popup/usePopupActions.ts";
import { useSidePanelRelatedSearch } from "./sidepanel/useSidePanelRelatedSearch.ts";
import { useSidePanelHighlights } from "./sidepanel/useSidePanelHighlights.ts";
import { useSelectionToolbarState } from "../content/use-selection-toolbar.ts";
import { useOptionsController } from "./options/useOptionsController.ts";

function asMockFetch(fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): typeof fetch {
  return Object.assign(fn, { preconnect: () => undefined });
}

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  dom.window.matchMedia = () =>
    ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;
  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;
  return {
    dom,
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

function makeHighlight(id: string): EntityCommentRecord {
  return {
    id: asEntityCommentId(id),
    workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
    spaceId: asSpaceId("spc_inbox"),
    targetType: "document",
    targetId: asDocumentId("doc_1"),
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: { quote: "Quote text", prefixContext: "", suffixContext: "" },
    bodyMarkdown: "",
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
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    deletedAt: null,
  };
}

describe("Wave 3B Lane 2 UI hook remediations", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;
  const origFetch = globalThis.fetch;

  beforeEach(async () => {
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock();
    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "ink_ui_test",
      aiProvider: {
        enabled: true,
        kind: "openai-compatible",
        baseUrl: "https://ai.example.test",
        model: "gpt-test",
        apiKey: "sk-test",
      },
    });
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "ink_ui_test",
        aiProvider: {
          enabled: true,
          kind: "openai-compatible",
          baseUrl: "https://ai.example.test",
          model: "gpt-test",
          apiKey: "sk-test",
        },
      },
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    webExt?.restore();
    webExt = null;
    globalThis.fetch = origFetch;
    restoreDom?.();
    restoreDom = null;
    initInkadeI18n("zh-CN");
  });

  test("L4-P2-3: AI enrich re-reads latest tagsList and skips concurrent calls; failed applyTemplatePreview keeps pending replace", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "",
        token: "",
        aiProvider: {
          enabled: true,
          kind: "openai-compatible",
          baseUrl: "https://ai.example.test",
          model: "gpt-test",
          apiKey: "sk-test",
        },
      },
    });
    const article = makeSampleArticle({ url: "https://example.com/ai" });
    usePopupStore.setState({
      extraction: { status: "ready", article },
      tagsList: ["initial"],
      aiEnriching: false,
      selectedTemplateId: "tpl_a",
      templates: [
        { id: "tpl_a", name: "A" } as never,
        { id: "tpl_b", name: "B" } as never,
      ],
      bodyEditedManually: true,
      status: null,
    });

    let releaseAi!: () => void;
    let aiCalls = 0;
    globalThis.fetch = asMockFetch(() => {
      aiCalls += 1;
      return new Promise<Response>((resolve) => {
        releaseAi = () =>
          resolve(
            jsonResponse({
              choices: [
                {
                  message: {
                    content: JSON.stringify({ summary: "AI summary", tags: ["ai-tag"] }),
                  },
                },
              ],
            }),
          );
      });
    });

    const editedRef = createRef<boolean>() as MutableRefObject<boolean>;
    editedRef.current = true;
    let api!: ReturnType<typeof usePopupActions>;
    function Harness() {
      api = usePopupActions({
        userEditedFormRef: editedRef,
        markUserEdited: () => {
          editedRef.current = true;
        },
        discardDraft: () => undefined,
        applyTemplatePreview: () => Promise.reject(new Error("render boom")),
        extractFromTab: () => Promise.resolve(null),
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // Fire two AI enrich calls concurrently — only the first runs.
    let firstRun!: Promise<void>;
    act(() => {
      firstRun = api.handleRunAiEnrich();
      void api.handleRunAiEnrich();
    });
    expect(aiCalls).toBe(1);

    // User adds a tag while AI request is in flight.
    act(() => {
      usePopupStore.setState({ tagsList: ["initial", "user-midflight"] });
    });
    await act(async () => {
      releaseAi();
      await firstRun;
    });
    expect(usePopupStore.getState().tagsList).toEqual(["initial", "user-midflight", "ai-tag"]);

    // Selecting another template while dirty sets pendingReplaceKind; failed apply retains pending state.
    act(() => {
      api.handleSelectTemplate("tpl_b");
    });
    expect(api.pendingReplaceKind).toBe("template");
    await act(async () => {
      api.handleConfirmReplace();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.pendingReplaceKind).toBe("template");
    expect(editedRef.current).toBe(true);
    expect(usePopupStore.getState().selectedTemplateId).toBe("tpl_a");
    expect(usePopupStore.getState().status?.kind).toBe("error");
  });

  test("L4-P2-4/L4-P3-12: site: + keyword preserves semantic search and surfaces fallback hint on semantic error", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    useSidePanelStore.setState({
      spaces: [],
      sectionTab: "related",
      relatedQuery: "",
      relatedQueryEdited: true,
      relatedScope: "title",
      relatedHits: [],
      relatedError: "",
      relatedFallbackHint: "",
    });

    const requested: string[] = [];
    globalThis.fetch = asMockFetch((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      requested.push(url);
      if (url.includes("/api/v1/search/semantic")) {
        return Promise.resolve(jsonResponse({ error: { code: "UNAVAILABLE", message: "down" } }, 503));
      }
      if (url.includes("/api/v1/search?")) {
        expect(url).toContain("q=crdt");
        expect(url).not.toContain("github.com");
        return Promise.resolve(
          jsonResponse({
            hits: [
              {
                entityType: "document",
                entityId: "doc_gh",
                documentId: "doc_gh",
                nodeId: null,
                spaceId: "spc_inbox",
                title: "GH CRDT",
                snippet: "sync",
                tags: [],
                score: 1,
                updatedAt: "2026-12-23T00:00:00.000Z",
              },
              {
                entityType: "document",
                entityId: "doc_other",
                documentId: "doc_other",
                nodeId: null,
                spaceId: "spc_inbox",
                title: "Other CRDT",
                snippet: "sync",
                tags: [],
                score: 0.9,
                updatedAt: "2026-12-23T00:00:00.000Z",
              },
            ],
          }),
        );
      }
      if (url.includes("/api/v1/documents?")) {
        return Promise.resolve(
          jsonResponse({
            documents: [
              {
                id: "doc_gh",
                title: "GH CRDT",
                slug: "gh-crdt",
                excerpt: "sync",
                sourceUrl: "https://github.com/org/repo",
              },
              {
                id: "doc_other",
                title: "Other CRDT",
                slug: "other-crdt",
                excerpt: "sync",
                sourceUrl: "https://example.org/post",
              },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    let api!: ReturnType<typeof useSidePanelRelatedSearch>;
    function Harness() {
      api = useSidePanelRelatedSearch(true);
      return null;
    }
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    await act(async () => {
      await api.loadRelatedForQuery("site:github.com crdt", {
        serverUrl: "https://api.inkade.test",
        token: "ink_ui_test",
      });
    });

    expect(requested.some((u) => u.includes("/api/v1/search/semantic"))).toBe(true);
    expect(useSidePanelStore.getState().relatedHits).toHaveLength(1);
    expect(useSidePanelStore.getState().relatedHits[0]?.documentId).toBe(asDocumentId("doc_gh"));
    expect(useSidePanelStore.getState().relatedHits[0]?.slug).toBe("gh-crdt");
    expect(useSidePanelStore.getState().relatedFallbackHint.length).toBeGreaterThan(0);
  });

  test("L4-P3-9/L4-P3-10: busyHlId clears only its own highlight and flushAllPendingNotes preserves timers when disconnected", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const h1 = makeHighlight("cmt_1");
    const h2 = makeHighlight("cmt_2");
    useSidePanelStore.setState({
      lookup: {
        found: true,
        normalizedUrl: "https://example.com/",
        document: { id: asDocumentId("doc_1") } as never,
        comments: [h1, h2],
        threadBindings: [],
      },
      busyHlId: null,
      noteDrafts: {},
      noteSaveStates: {},
    });

    let resolveFirst!: () => void;
    globalThis.fetch = asMockFetch((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("cmt_1")) {
        return new Promise<Response>((resolve) => {
          resolveFirst = () => resolve(jsonResponse({ comment: { ...h1, version: 2 } }));
        });
      }
      return Promise.resolve(jsonResponse({ comment: { ...h2, version: 2 } }));
    });

    const dirtyRef = createRef<Set<string>>() as MutableRefObject<Set<string>>;
    dirtyRef.current = new Set<string>();
    let api!: ReturnType<typeof useSidePanelHighlights>;
    function Harness() {
      api = useSidePanelHighlights({ isConfigured: true, dirtyNoteIdsRef: dirtyRef });
      return null;
    }
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // Overlapping updates: h1 finishing while h2 is busy must NOT clear h2's busyHlId.
    let p1!: Promise<void>;
    act(() => {
      p1 = api.handleUpdateHighlight(h1.id, { color: "sky" }, { silentToast: true });
      useSidePanelStore.setState({ busyHlId: h2.id });
    });
    await act(async () => {
      resolveFirst();
      await p1;
    });
    expect(useSidePanelStore.getState().busyHlId).toBe(h2.id);

    // Disconnected flushAllPendingNotes must not drop pending entries or timers.
    act(() => {
      api.handleNoteInputChange(h1.id, "pending note");
      useClipperSettingsStore.setState({
        settings: { ...useClipperSettingsStore.getState().settings, token: "" },
      });
      api.flushAllPendingNotes();
    });
    expect(dirtyRef.current.has(h1.id)).toBe(true);
  });

  test("L4-P2-10: useSelectionToolbarState skips repeated empty onSelectionChange broadcasts on scroll", () => {
    const env = setupDom();
    restoreDom = env.restore;
    let emptyCalls = 0;
    const onSelectionChange = (sel: unknown) => {
      if (sel === null) emptyCalls += 1;
    };
    const origRaf = env.dom.window.requestAnimationFrame;
    const rafQueue: FrameRequestCallback[] = [];
    env.dom.window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globalThis.window.requestAnimationFrame = env.dom.window.requestAnimationFrame;
    env.dom.window.getSelection = () => ({ isCollapsed: true, rangeCount: 0 } as Selection);
    globalThis.window.getSelection = env.dom.window.getSelection;

    function Harness() {
      useSelectionToolbarState({
        enabled: true,
        defaultHighlightColor: "amber",
        onSelectionChange,
      });
      return null;
    }
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });
    const afterMountCalls = emptyCalls;
    act(() => {
      env.dom.window.dispatchEvent(new env.dom.window.Event("scroll"));
      env.dom.window.dispatchEvent(new env.dom.window.Event("scroll"));
      while (rafQueue.length > 0) rafQueue.shift()?.(0);
    });
    expect(rafQueue).toHaveLength(0);
    expect(emptyCalls).toBe(afterMountCalls);
    env.dom.window.requestAnimationFrame = origRaf;
  });

  test("L4-P2-14: useOptionsController rolls back capture state when saveClipperSettings fails", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    let ctrl!: ReturnType<typeof useOptionsController>;
    function Harness() {
      ctrl = useOptionsController();
      return null;
    }
    root = createRoot(env.rootEl);
    await act(async () => {
      root?.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const origSyncSet = webExt!.sync.set;
    webExt!.sync.set = () => Promise.reject(new Error("storage write rejected"));
    const prevMirror = ctrl.capture.mirrorImages;
    await act(async () => {
      await ctrl.updateCapturePatch({ mirrorImages: !prevMirror });
    });
    expect(ctrl.capture.mirrorImages).toBe(prevMirror);
    webExt!.sync.set = origSyncSet;
  });

  test("EXT-33: dirty form confirm-replace clears dirty flag before applying template or reextracting", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const article = makeSampleArticle({ url: "https://example.com/ext33", title: "Fresh Extracted" });
    usePopupStore.setState({
      activeTab: { id: 7, url: article.url, title: article.title },
      extraction: { status: "ready", article },
      title: "Dirty User Title",
      tagsList: ["dirty-tag"],
      bodyOverride: "Dirty manual body",
      bodyEditedManually: true,
      selectedTemplateId: "tpl_a",
      templates: [
        { id: "tpl_a", name: "A" } as never,
        { id: "tpl_b", name: "B" } as never,
      ],
      status: null,
    });

    const editedRef = createRef<boolean>() as MutableRefObject<boolean>;
    editedRef.current = true;
    let discardCalls = 0;
    const seenTemplateCalls: Array<{
      readonly refAtCall: boolean;
      readonly forceReplace: boolean | undefined;
    }> = [];
    const seenExtractCalls: Array<{
      readonly refAtCall: boolean;
      readonly forceReplace: boolean | undefined;
    }> = [];
    let api!: ReturnType<typeof usePopupActions>;

    function Harness() {
      api = usePopupActions({
        userEditedFormRef: editedRef,
        markUserEdited: () => {
          editedRef.current = true;
        },
        discardDraft: () => {
          discardCalls += 1;
        },
        applyTemplatePreview: (_tpl, _art, _base, _comments, options) => {
          seenTemplateCalls.push({
            refAtCall: editedRef.current,
            forceReplace: options?.forceReplace,
          });
          if (!options?.forceReplace && editedRef.current) return;
          usePopupStore.getState().patch({
            title: "Template B Title",
            tagsList: ["tpl-b"],
            bodyOverride: "",
            bodyEditedManually: false,
          });
        },
        extractFromTab: async (_tab, _catalog, _base, options) => {
          seenExtractCalls.push({
            refAtCall: editedRef.current,
            forceReplace: options?.forceReplace,
          });
          if (options?.forceReplace || !editedRef.current) {
            usePopupStore.getState().patch({
              title: "Fresh Extracted",
              tagsList: [],
              bodyOverride: "",
              bodyEditedManually: false,
            });
          }
          return Promise.resolve({ article, selection: null, selectionMarkdown: "" });
        },
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // Confirm template replace while dirty -> ref cleared BEFORE applyTemplatePreview runs.
    act(() => {
      api.handleSelectTemplate("tpl_b");
    });
    expect(api.pendingReplaceKind).toBe("template");
    await act(async () => {
      api.handleConfirmReplace();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(seenTemplateCalls).toEqual([{ refAtCall: false, forceReplace: true }]);
    expect(usePopupStore.getState().title).toBe("Template B Title");
    expect(usePopupStore.getState().tagsList).toEqual(["tpl-b"]);
    expect(usePopupStore.getState().bodyEditedManually).toBe(false);
    expect(api.pendingReplaceKind).toBeNull();

    // Mark dirty again and confirm reextract -> ref cleared BEFORE extractFromTab runs and draft discarded.
    editedRef.current = true;
    usePopupStore.getState().patch({ title: "Dirty Again", bodyEditedManually: true });
    act(() => {
      api.handleRequestReextract();
    });
    expect(api.pendingReplaceKind).toBe("reextract");
    await act(async () => {
      api.handleConfirmReplace();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(seenExtractCalls).toEqual([{ refAtCall: false, forceReplace: true }]);
    expect(usePopupStore.getState().title).toBe("Fresh Extracted");
    expect(discardCalls).toBe(1);
    expect(api.pendingReplaceKind).toBeNull();
  });
});
