import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  type ClipLookupResult,
  type EntityCommentRecord,
} from "@inkade/core/clipper-lite";
import { InkadeI18nProvider, initInkadeI18n, zhCN } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, createRef, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { jsonResponse, makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { saveClipperSettingsForTests } from "../../test-helpers/seed-connection.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { buildSidePanelContextIdentity } from "./sidepanel-draft-isolation.ts";
import { SidePanelCaptureTab } from "./SidePanelCaptureTab.tsx";
import { SidePanelHighlightsCard } from "./SidePanelHighlightsCard.tsx";
import { SidePanelRelatedTab } from "./SidePanelRelatedTab.tsx";
import { useSidePanelContextSync } from "./useSidePanelContextSync.ts";
import { useSidePanelHighlights } from "./useSidePanelHighlights.ts";
import { useSidePanelRelatedSearch } from "./useSidePanelRelatedSearch.ts";

function makeDoc(
  id: string,
  title: string,
  url: string,
  tags: string[] = [],
): NonNullable<ClipLookupResult["document"]> {
  return {
    id: asDocumentId(id),
    workspaceId: "ws_1" as NonNullable<ClipLookupResult["document"]>["workspaceId"],
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: "Body",
    contentText: "Body",
    excerpt: "Body",
    tags,
    sourceUrl: url,
    sourceMeta: {},
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    trashGeneration: null,
  };
}

const HL: EntityCommentRecord = {
  id: asEntityCommentId("cmt_s24_hl"),
  workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
  spaceId: asSpaceId("spc_inbox"),
  targetType: "document",
  targetId: asDocumentId("doc_a"),
  parentId: null,
  anchorKind: "text_quote",
  color: "amber",
  anchor: {
    quote: "Important quote excerpt",
    prefixContext: "",
    suffixContext: "",
  },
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

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedElement = globalThis.Element;
  const savedHTMLElement = globalThis.HTMLElement;
  const savedNode = globalThis.Node;
  const savedMutationObserver = globalThis.MutationObserver;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;
  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as unknown as { Element: unknown }).Element = dom.window.Element;
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
  (globalThis as unknown as { Node: unknown }).Node = dom.window.Node;
  (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
    dom.window.MutationObserver;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;
  return {
    dom,
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as unknown as { Element: unknown }).Element = savedElement;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = savedHTMLElement;
      (globalThis as unknown as { Node: unknown }).Node = savedNode;
      (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
        savedMutationObserver;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

describe("@inkade/clipper S2.4 C10/C11/C12 sidepanel workflows", () => {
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
        token: "tok_s24",
      },
    });
    useSidePanelStore.setState({
      spaces: [],
      spaceId: asSpaceId("spc_inbox"),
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
      sectionTab: "capture",
      relatedQuery: "",
      relatedQueryEdited: false,
      relatedScope: "title",
      relatedHits: [],
      relatedLoading: false,
      relatedError: "",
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
    webExt?.restore();
    webExt = null;
    restoreDom?.();
    restoreDom = null;
    globalThis.fetch = prevFetch;
  });

  test("C10: buildSidePanelContextIdentity isolates drafts across scope, tab, and normalized URL", () => {
    const a1 = buildSidePanelContextIdentity({
      scopeKey: "scope_a",
      tabId: 1,
      url: "https://example.com/post?utm_source=x#top",
    });
    const a1Clean = buildSidePanelContextIdentity({
      scopeKey: "scope_a",
      tabId: 1,
      url: "https://example.com/post",
    });
    const bTab = buildSidePanelContextIdentity({
      scopeKey: "scope_a",
      tabId: 2,
      url: "https://example.com/post",
    });
    const bScope = buildSidePanelContextIdentity({
      scopeKey: "scope_b",
      tabId: 1,
      url: "https://example.com/post",
    });

    expect(a1.key).toBe(a1Clean.key);
    expect(a1.key).not.toBe(bTab.key);
    expect(a1.key).not.toBe(bScope.key);
  });

  test("C10: Tab A -> B -> A preserves A's hand-edited draft without bleeding into B and discards stale lookup responses", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    const tabs: Record<number, { id: number; url: string; title: string }> = {
      1: { id: 1, url: "https://example.com/a", title: "Page A" },
      2: { id: 2, url: "https://example.com/b", title: "Page B" },
    };
    let resolveDelayedA: ((res: Response) => void) | null = null;
    let lookupACalls = 0;

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/clips/lookup")) {
        if (url.includes("example.com%2Fa")) {
          lookupACalls += 1;
          if (lookupACalls === 2) {
            return new Promise<Response>((resolve) => {
              resolveDelayedA = resolve;
            });
          }
          return Promise.resolve(
            jsonResponse({
              found: true,
              normalizedUrl: "https://example.com/a",
              document: makeDoc("doc_a", "Server A Title", "https://example.com/a", ["server-tag"]),
              comments: [HL],
              threadBindings: [],
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({
            found: true,
            normalizedUrl: "https://example.com/b",
            document: makeDoc("doc_b", "Server B Title", "https://example.com/b", ["b-tag"]),
            comments: [],
            threadBindings: [],
          }),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            tokenName: "Clipper",
            principalKind: "token",
            workspaceId: "ws_1",
            userId: null,
            tokenId: "tok_1",
            effectiveSummary: { permission: "write" },
            visibleSpaces: [{ id: "spc_inbox", name: "Inbox", slug: "inbox", archivedAt: null }],
          }),
        );
      }
      if (url.includes("/api/v1/workspace/summary")) {
        return Promise.resolve(jsonResponse({ tags: [] }));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) as unknown as typeof fetch;

    webExt = installWebExtMock({
      tabsQuery: () => Promise.resolve([tabs[1]!]),
      tabsGet: (id: number) => Promise.resolve(tabs[id]),
      runtimeSendMessage: (msg) => {
        if ((msg as { type?: string }).type === CLIPPER_MESSAGES.offlineQueueSnapshot) {
          return Promise.resolve({ ok: true, items: [] });
        }
        return Promise.resolve({ ok: true });
      },
      tabsSendMessage: (tabId: number) => {
        const tInfo = tabs[tabId]!;
        return Promise.resolve({
          article: makeSampleArticle({ url: tInfo.url, title: tInfo.title }),
          selection: null,
        });
      },
    });

    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "tok_s24",
    });

    const dirtyRef = createRef<Set<string>>() as MutableRefObject<Set<string>>;
    dirtyRef.current = new Set<string>();
    const contextKeyRef = createRef<string>() as MutableRefObject<string>;
    contextKeyRef.current = "";

    let sync!: ReturnType<typeof useSidePanelContextSync>;
    function Harness() {
      sync = useSidePanelContextSync(dirtyRef, undefined, contextKeyRef);
      return null;
    }

    root = createRoot(env.rootEl);
    await act(async () => {
      root?.render(<Harness />);
      await new Promise((r) => setTimeout(r, 40));
    });

    // User hand-edits Tab A draft.
    act(() => {
      sync.updateTitleDraft("My Hand-Edited A");
      sync.updateTagsDraft(["custom-a"]);
    });
    expect(useSidePanelStore.getState().clipTitleDraft).toBe("My Hand-Edited A");

    // Switch Tab A -> Tab B: B must NOT inherit A's draft.
    await act(async () => {
      await sync.refreshContext(undefined, { preferredTabId: 2 });
    });
    // Drain any background workspace.summary() microtasks before tearing down jsdom.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(useSidePanelStore.getState().lookup?.document?.id).toBe(asDocumentId("doc_b"));
    expect(useSidePanelStore.getState().clipTitleDraft).toBe("Server B Title");
    expect(useSidePanelStore.getState().clipTagsDraft).toEqual(["b-tag"]);

    // Switch Tab B -> Tab A (lookup 2 is delayed), verify A's hand-edited draft restores immediately.
    let pendingRefreshA!: Promise<void>;
    act(() => {
      pendingRefreshA = sync.refreshContext(undefined, { preferredTabId: 1 });
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useSidePanelStore.getState().clipTitleDraft).toBe("My Hand-Edited A");
    expect(useSidePanelStore.getState().clipTagsDraft).toEqual(["custom-a"]);

    // Before delayed A resolves, switch to Tab B; then resolve delayed A -> B must stay intact!
    await act(async () => {
      await sync.refreshContext(undefined, { preferredTabId: 2 });
    });
    await act(async () => {
      resolveDelayedA?.(
        jsonResponse({
          found: true,
          normalizedUrl: "https://example.com/a",
          document: makeDoc("doc_a", "Stale Server A", "https://example.com/a", ["stale"]),
          comments: [HL],
          threadBindings: [],
        }),
      );
      await pendingRefreshA;
    });
    // Drain any background workspace.summary() microtasks before tearing down jsdom.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(useSidePanelStore.getState().lookup?.document?.id).toBe(asDocumentId("doc_b"));
    expect(useSidePanelStore.getState().clipTitleDraft).toBe("Server B Title");
  });

  test("C10/C11: CaptureTab shows switching indicator & single-line source; HighlightsCard shows 3-state failure + retry + copy quote + relocate", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    const captureMarkup = renderToStaticMarkup(
      <InkadeI18nProvider>
        <SidePanelCaptureTab
          isConfigured
          noteSaveErrors={{}}
          onDeleteHighlight={() => undefined}
          onFlushNoteNow={() => undefined}
          onLocateHighlight={() => undefined}
          onNoteChange={() => undefined}
          onOpenDoc={() => undefined}
          onOpenOptions={() => undefined}
          onQuickClip={() => undefined}
          onQuickCreateHighlight={() => undefined}
          onRetryConnect={() => undefined}
          onSaveClipMeta={() => undefined}
          onUndoDeleteHighlight={() => undefined}
          onUpdateHighlightColor={() => undefined}
          switching
        />
      </InkadeI18nProvider>,
    );
    expect(captureMarkup).toContain(zhCN.clipper.sidePanelSwitchingTab);

    const cardMarkup = renderToStaticMarkup(
      <InkadeI18nProvider>
        <SidePanelHighlightsCard
          busyHlId={null}
          driftedHighlightIds={[HL.id]}
          highlights={[HL]}
          noteDrafts={{ [HL.id]: "unsaved offline note" }}
          noteSaveErrors={{ [HL.id]: "Network offline" }}
          noteSaveStates={{ [HL.id]: "dirty" }}
          onDelete={() => undefined}
          onFlushNoteNow={() => undefined}
          onLocate={() => undefined}
          onNoteChange={() => undefined}
          onRetryNoteSave={() => undefined}
          onUpdateColor={() => undefined}
        />
      </InkadeI18nProvider>,
    );
    expect(cardMarkup).toContain(zhCN.clipper.noteSaveFailed);
    expect(cardMarkup).toContain(zhCN.clipper.sidePanelCopyNoteDraft);
    expect(cardMarkup).toContain(zhCN.common.retry);
    expect(cardMarkup).toContain(zhCN.clipper.overlayRelocateBtn);
    expect(cardMarkup).toContain(zhCN.clipper.sidePanelHighlightCopyQuoteBtn);

    // Hook test: update failure keeps dirty + sets noteSaveErrors.
    useSidePanelStore.setState({
      lookup: {
        found: true,
        normalizedUrl: "https://example.com/a",
        document: makeDoc("doc_a", "A", "https://example.com/a"),
        comments: [HL],
        threadBindings: [],
      },
    });
    globalThis.fetch = (() => Promise.reject(new Error("Failed to fetch"))) as unknown as typeof fetch;

    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "tok_s24",
    });

    const dirtyRef = createRef<Set<string>>() as MutableRefObject<Set<string>>;
    dirtyRef.current = new Set<string>([HL.id]);
    let hlApi!: ReturnType<typeof useSidePanelHighlights>;
    function Harness() {
      hlApi = useSidePanelHighlights({ isConfigured: true, dirtyNoteIdsRef: dirtyRef });
      return null;
    }
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });
    await act(async () => {
      await hlApi.handleUpdateHighlight(HL.id, { bodyMarkdown: "keep me safe" });
    });
    expect(dirtyRef.current.has(HL.id)).toBe(true);
    expect(hlApi.noteSaveErrors[HL.id]).toBeTruthy();
  });

  test("C12: SidePanelRelatedTab demotes external AI, resets to article related on clear, and shows scope notice & empty hint", () => {
    const env = setupDom();
    restoreDom = env.restore;

    useSidePanelStore.setState({
      spaces: [
        {
          id: asSpaceId("spc_1"),
          workspaceId: "ws_1" as NonNullable<ClipLookupResult["document"]>["workspaceId"],
          parentId: null,
          name: "Inbox",
          slug: "inbox",
          icon: null,
          color: null,
          defaultKind: null,
          guidanceDocId: null,
          sortOrder: 0,
          archivedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      extracted: makeSampleArticle({ url: "https://example.com/post", title: "Article Title" }),
      relatedQuery: "custom query",
      relatedQueryEdited: true,
      relatedScope: "title",
      relatedLoading: false,
      relatedError: "",
      relatedHits: [
        {
          documentId: asDocumentId("doc_rel_1"),
          title: "Related Note One",
          snippet: "Matched <mark>keyword</mark> snippet",
          matchSource: "keyword",
        },
      ],
    });

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(
        <InkadeI18nProvider>
          <SidePanelRelatedTab
            isConfigured
            onAppendDaily={() => undefined}
            onCiteInAde={() => undefined}
            onOpenDoc={() => undefined}
            onSearchSubmit={() => undefined}
          />
        </InkadeI18nProvider>,
      );
    });

    const text = env.rootEl.textContent ?? "";
    expect(text).toContain(zhCN.clipper.sidePanelRelatedMatchKeyword);
    expect(text).toContain(zhCN.clipper.sidePanelRelatedScopeNotice.replace("{{count}}", "1"));
    expect(text).toContain(zhCN.clipper.sidePanelRelatedPreviewBtn);
    expect(text).toContain(zhCN.clipper.openInInkade);
    expect(text).toContain(zhCN.clipper.sidePanelCopyWikilink);
    expect(text).toContain(zhCN.clipper.sidePanelAppendDailyBtn);

    // Clear resets back to article-related (relatedQueryEdited=false).
    const clearBtn = env.rootEl.querySelector(
      `button[aria-label="${zhCN.clipper.sidePanelSearchClearAria}"]`,
    ) as HTMLButtonElement;
    act(() => {
      clearBtn.click();
    });
    expect(useSidePanelStore.getState().relatedQueryEdited).toBe(false);
    expect(useSidePanelStore.getState().relatedQuery).toBe("");
    expect(useSidePanelStore.getState().relatedScope).toBe("title");

    // Empty state displays refine-keywords hint + Back-to-article button when edited.
    useSidePanelStore.setState({
      relatedHits: [],
      relatedQuery: "no hits",
      relatedQueryEdited: true,
    });
    act(() => {
      root?.render(
        <InkadeI18nProvider>
          <SidePanelRelatedTab
            isConfigured
            onAppendDaily={() => undefined}
            onCiteInAde={() => undefined}
            onOpenDoc={() => undefined}
            onSearchSubmit={() => undefined}
          />
        </InkadeI18nProvider>,
      );
    });
    expect(env.rootEl.textContent).toContain(zhCN.clipper.sidePanelRelatedEmptyHint);
    expect(env.rootEl.textContent).toContain(zhCN.clipper.sidePanelRelatedBackToArticle);
  });

  test("C12: useSidePanelRelatedSearch discards stale responses after switching pages", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    let resolveFirst!: (res: Response) => void;
    let callCount = 0;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      callCount += 1;
      if (callCount === 1 && url.includes("search")) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(
        jsonResponse({
          hits: [
            {
              documentId: "doc_fresh",
              title: "Fresh Hit",
              snippet: "Fresh snippet",
            },
          ],
        }),
      );
    }) as unknown as typeof fetch;

    useSidePanelStore.setState({
      sectionTab: "related",
      activeTab: { id: 1, url: "https://example.com/a", title: "Alpha" },
      extracted: makeSampleArticle({ url: "https://example.com/a", title: "Alpha" }),
      relatedScope: "clips",
      relatedQueryEdited: false,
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

    // Trigger first slow query, then immediately switch page/run new query.
    let p1!: Promise<void>;
    act(() => {
      p1 = api.loadRelatedForQuery(
        "old topic",
        useClipperSettingsStore.getState().settings,
        undefined,
        "clips",
      );
    });
    await act(async () => {
      await api.loadRelatedForQuery(
        "new topic",
        useClipperSettingsStore.getState().settings,
        undefined,
        "clips",
      );
    });
    await act(async () => {
      resolveFirst?.(
        jsonResponse({
          hits: [{ documentId: "doc_stale", title: "Stale Hit", snippet: "Should be dropped" }],
        }),
      );
      await p1;
    });

    const hits = useSidePanelStore.getState().relatedHits;
    expect(hits).toHaveLength(1);
    expect(hits[0]?.title).toBe("Fresh Hit");
    expect(hits[0]?.matchSource).toBe("keyword");
  });

  test("C10/C11 security: in-flight note failure across scope switch never leaks to new scope & context switch clears busy flags", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    let activeTab = { id: 1, url: "https://example.com/a", title: "Alpha" };
    const fetchCalls: Array<{ readonly url: string; readonly auth: string }> = [];
    let rejectCommentUpdate!: (err: unknown) => void;

    webExt = installWebExtMock({
      tabsQuery: () => Promise.resolve([activeTab]),
      tabsGet: () => Promise.resolve(activeTab),
      runtimeSendMessage: (msg) => {
        if ((msg as { type?: string }).type === CLIPPER_MESSAGES.offlineQueueSnapshot) {
          return Promise.resolve({ ok: true, items: [] });
        }
        return Promise.resolve({ ok: true });
      },
      tabsSendMessage: () =>
        Promise.resolve({
          article: makeSampleArticle({ url: activeTab.url, title: activeTab.title }),
          selection: null,
        }),
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      fetchCalls.push({ url, auth: headers.get("authorization") ?? "" });
      if (url.includes("/comments/")) {
        return await new Promise<Response>((_res, rej) => {
          rejectCommentUpdate = rej;
        });
      }
      if (url.includes("/api/v1/clips/lookup")) {
        const docId = activeTab.id === 1 ? "doc_a" : "doc_b";
        return jsonResponse({
          found: true,
          normalizedUrl: activeTab.url,
          document: makeDoc(docId, activeTab.title, activeTab.url, []),
          comments: activeTab.id === 1 ? [HL] : [],
          threadBindings: [],
        });
      }
      if (url.includes("/api/v1/whoami")) {
        return jsonResponse({
          tokenName: "Clipper",
          principalKind: "token",
          workspaceId: url.includes("api-1.test") ? "ws_1" : "ws_2",
          userId: null,
          tokenId: url.includes("api-1.test") ? "tok_1" : "tok_2",
          effectiveSummary: { permission: "write" },
          visibleSpaces: [{ id: "spc_inbox", name: "Inbox", slug: "inbox", archivedAt: null }],
        });
      }
      return jsonResponse({ spaces: [], tags: [] });
    }) as unknown as typeof fetch;

    const baseSettings = useClipperSettingsStore.getState().settings;
    const scope1Settings = {
      ...baseSettings,
      serverUrl: "https://api-1.test",
      token: "tok_1",
    };
    const scope2Settings = {
      ...baseSettings,
      serverUrl: "https://api-2.test",
      token: "tok_2",
    };
    useClipperSettingsStore.setState({ settings: scope1Settings });

    const dirtyRef = { current: new Set<string>() };
    const flushRef = { current: null as (() => void) | null };
    const contextKeyRef = { current: "" };
    const commitBeforeSwitchRef = { current: null as (() => void) | null };

    let sync!: ReturnType<typeof useSidePanelContextSync>;
    let highlights!: ReturnType<typeof useSidePanelHighlights>;

    function Harness() {
      sync = useSidePanelContextSync(dirtyRef, flushRef, contextKeyRef, commitBeforeSwitchRef);
      highlights = useSidePanelHighlights({
        isConfigured: true,
        dirtyNoteIdsRef: dirtyRef,
        flushPendingNotesRef: flushRef,
        activeContextKeyRef: contextKeyRef,
        commitBeforeSwitchRef,
        onBackgroundNoteSaveFailed: sync.retainFailedNoteDraft,
      });
      return null;
    }

    root = createRoot(env.rootEl);
    await act(async () => {
      root?.render(<Harness />);
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      await sync.refreshContext(scope1Settings, { preferredTabId: 1 });
    });

    // Simulate in-flight clip + in-flight note update in scope 1, then switch to scope 2 + Tab B.
    act(() => {
      useSidePanelStore.getState().patch({ clipping: true, adeSubmitting: true });
    });
    let pendingUpdate!: Promise<void>;
    act(() => {
      pendingUpdate = highlights.handleUpdateHighlight(
        HL.id,
        { bodyMarkdown: "Scope 1 private note" },
        { silentToast: true },
      );
    });

    activeTab = { id: 2, url: "https://example.com/b", title: "Beta" };
    await act(async () => {
      await sync.refreshContext(scope2Settings, { preferredTabId: 2 });
    });

    // Busy flags MUST be unlocked immediately upon context change.
    expect(useSidePanelStore.getState().clipping).toBe(false);
    expect(useSidePanelStore.getState().adeSubmitting).toBe(false);
    expect(useSidePanelStore.getState().busyHlId).toBeNull();

    // Now the stale Scope 1 update rejects; it must NOT pollute Scope 2 dirtyRef or flush to api-2.
    await act(async () => {
      rejectCommentUpdate(new Error("Offline"));
      await pendingUpdate;
    });
    expect(dirtyRef.current.has(HL.id)).toBe(false);

    // Flushing pending notes in Scope 2 must NOT send Scope 1's comment to api-2.test.
    act(() => {
      highlights.flushAllPendingNotes();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const leakedToScope2 = fetchCalls.filter(
      (c) => c.url.includes("api-2.test") && c.url.includes("/comments/"),
    );
    expect(leakedToScope2).toHaveLength(0);
  });
});
