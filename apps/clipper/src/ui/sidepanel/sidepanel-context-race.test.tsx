import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asEntityCommentId, asSpaceId } from "@inkade/core/clipper-lite";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, createRef, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { jsonResponse, makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../../test-helpers/seed-connection.ts";
import { CLIPPER_ADE_DRAFT_KEY } from "../../shared/storage/area.ts";
import { resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { useSidePanelContextSync } from "./useSidePanelContextSync.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    Element: Object.getOwnPropertyDescriptor(globalThis, "Element"),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
    Node: Object.getOwnPropertyDescriptor(globalThis, "Node"),
    MutationObserver: Object.getOwnPropertyDescriptor(globalThis, "MutationObserver"),
    act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
      .IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;
  return {
    rootEl: dom.window.document.getElementById("root") as HTMLElement,
    restore: () => {
      if (saved.window) Object.defineProperty(globalThis, "window", saved.window);
      if (saved.document) Object.defineProperty(globalThis, "document", saved.document);
      if (saved.Element) Object.defineProperty(globalThis, "Element", saved.Element);
      if (saved.HTMLElement) Object.defineProperty(globalThis, "HTMLElement", saved.HTMLElement);
      if (saved.Node) Object.defineProperty(globalThis, "Node", saved.Node);
      if (saved.MutationObserver) {
        Object.defineProperty(globalThis, "MutationObserver", saved.MutationObserver);
      }
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        saved.act;
      dom.window.close();
    },
  };
}

describe("SidePanel context sync A→B→C interleaving", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;
  const prevFetch = globalThis.fetch;

  beforeEach(async () => {
    initInkadeI18n("zh-CN");
    useSidePanelStore.setState({
      activeTab: null,
      extracted: null,
      selection: null,
      lookup: null,
      clipTitleDraft: "",
      clipTagsDraft: [],
      appendToDaily: false,
      noteDrafts: {},
      noteSaveStates: {},
      driftedHighlightIds: [],
      busyHlId: null,
      pendingDeleteHl: null,
      status: null,
    });
    const tabs: Record<number, { id: number; url: string; title: string }> = {
      1: { id: 1, url: "https://example.com/a", title: "Tab A" },
      2: { id: 2, url: "https://example.com/b", title: "Tab B" },
      3: { id: 3, url: "https://example.com/c", title: "Tab C" },
    };
    webExt = installWebExtMock({
      tabsGet: (id) => Promise.resolve(tabs[id]!),
      tabsQuery: () => Promise.resolve([tabs[1]!]),
      tabsSendMessage: (tabId, msg) => {
        if ((msg as { type?: string }).type === "INKADE_EXTRACT_BUNDLE") {
          const tab = tabs[tabId]!;
          return Promise.resolve({
            article: makeSampleArticle({ url: tab.url, title: tab.title }),
            selection: null,
          });
        }
        return Promise.resolve({ ok: true });
      },
      runtimeSendMessage: () => Promise.resolve(undefined),
    });
    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "tok_race",
      defaultSpaceId: asSpaceId("spc_inbox"),
    });
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/clips/lookup")) {
        return Promise.resolve(
          jsonResponse({ found: false, normalizedUrl: "", document: null, comments: [], threadBindings: [] }),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            tokenName: "Clipper",
            principalKind: "token",
            workspaceId: "ws_1",
            userId: null,
            tokenId: "tok",
            effectiveSummary: { permission: "write" },
            visibleSpaces: [{ id: "spc_inbox", name: "Inbox", slug: "inbox", archivedAt: null }],
          }),
        );
      }
      if (url.includes("/workspace/summary")) {
        return Promise.resolve(jsonResponse({ spaces: [], tags: [] }));
      }
      return Promise.resolve(jsonResponse({}));
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    webExt?.restore();
    webExt = null;
    restoreDom?.();
    restoreDom = null;
  });

  test("does not commit B refs before loadAdeDraft resolves and flushes A notes with explicit old key", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    root = createRoot(env.rootEl);

    const dirtyRef = createRef<Set<string>>() as MutableRefObject<Set<string>>;
    dirtyRef.current = new Set<string>();
    const flushKeys: Array<string | undefined> = [];
    const flushRef = { current: ((key?: string) => flushKeys.push(key)) as ((key?: string) => void) | null };
    const contextKeyRef = createRef<string>() as MutableRefObject<string>;
    contextKeyRef.current = "";
    const activeScopeKeyRef = { current: "" };
    const commitRef = { current: null as (() => void) | null };

    let sync!: ReturnType<typeof useSidePanelContextSync>;
    function Harness() {
      sync = useSidePanelContextSync(
        dirtyRef,
        flushRef,
        contextKeyRef,
        commitRef,
        undefined,
        activeScopeKeyRef,
      );
      return null;
    }

    await act(async () => {
      root?.render(<Harness />);
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      await sync.refreshContext(undefined, { preferredTabId: 1 });
    });
    const keyA = contextKeyRef.current;
    const scopeKey = resolveSidePanelScopeKey("https://api.inkade.test", "tok_race");
    expect(keyA).toBe(`${scopeKey}::tab:1::url:https://example.com/a`);

    const hlId = asEntityCommentId("cmt_race_note");
    act(() => {
      sync.updateTitleDraft("Draft A");
      useSidePanelStore.getState().patch({ noteDrafts: { [hlId]: "Pending note A" } });
      dirtyRef.current.add(hlId);
    });

    // Delay only the ADE draft read for Tab B so we can interleave Tab C before B settles.
    const session = webExt!.session;
    const originalGet = session.get;
    let resolveDelayedAde: (() => void) | null = null;
    let delayNextAdeRead = true;
    session.get = (keys?: string | readonly string[] | Record<string, unknown> | null) => {
      if (delayNextAdeRead && keys === CLIPPER_ADE_DRAFT_KEY) {
        delayNextAdeRead = false;
        return new Promise((resolve) => {
          resolveDelayedAde = () => {
            void Promise.resolve(originalGet(keys)).then(resolve);
          };
        });
      }
      return originalGet(keys);
    };

    let pendingB!: Promise<void>;
    act(() => {
      pendingB = sync.refreshContext(undefined, { preferredTabId: 2 });
    });
    for (let i = 0; i < 20 && resolveDelayedAde === null; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(resolveDelayedAde).not.toBeNull();

    // While B's draft load is pending, context refs and dirty notes still belong to A.
    expect(contextKeyRef.current).toBe(keyA);
    expect(useSidePanelStore.getState().clipTitleDraft).toBe("Draft A");
    expect(dirtyRef.current.has(hlId)).toBe(true);

    // Interleave C before B settles; C must win and B must not overwrite it afterwards.
    await act(async () => {
      await sync.refreshContext(undefined, { preferredTabId: 3 });
    });
    const keyC = contextKeyRef.current;
    expect(keyC).toBe(`${scopeKey}::tab:3::url:https://example.com/c`);
    expect(useSidePanelStore.getState().activeTab?.id).toBe(3);
    expect(flushKeys.length).toBeGreaterThanOrEqual(1);
    expect(flushKeys.every((key) => key === keyA)).toBe(true);

    await act(async () => {
      resolveDelayedAde?.();
      await pendingB;
    });
    expect(contextKeyRef.current).toBe(keyC);
    expect(useSidePanelStore.getState().activeTab?.id).toBe(3);

    // Switching back to A restores both the edited title and the pending dirty note draft.
    await act(async () => {
      await sync.refreshContext(undefined, { preferredTabId: 1 });
    });
    expect(contextKeyRef.current).toBe(keyA);
    expect(useSidePanelStore.getState().clipTitleDraft).toBe("Draft A");
  });
});
