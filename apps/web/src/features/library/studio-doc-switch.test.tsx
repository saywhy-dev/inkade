import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import {
  clearUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
} from "../shell/workspace-shell-store.ts";
import type { LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
  clearUnsavedNavigationBlocker();
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "KeyboardEvent",
    "Event",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) prev[k] = (globalThis as Record<string, unknown>)[k];
  Object.defineProperty(dom.window, "matchMedia", {
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    }),
    configurable: true,
    writable: true,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    KeyboardEvent: dom.window.KeyboardEvent,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    dom,
    cleanup: () => {
      for (const k of keys) (globalThis as Record<string, unknown>)[k] = prev[k];
      dom.window.close();
    },
  };
}

function makeDocSummary(id: string, title: string): DocumentSummary {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    title,
    slug: id,
    dailyDate: null,
    excerpt: title,
    tags: [],
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
  };
}

describe("Studio doc-switch draft loss prevention", () => {
  it("does not synchronously switch studioDocId when unsaved blocker is active in table/board mode", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      clearUnsavedNavigationBlocker();
      const doc1 = makeDocSummary("doc_studio_1", "Studio Doc 1");
      const doc2 = makeDocSummary("doc_studio_2", "Studio Doc 2");
      const space: Space = {
        id: asSpaceId("spc_1"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Notes",
        slug: "notes",
        icon: "book",
        color: "slate",
        defaultKind: "article",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
      queryClient.setQueryData(inkadeQueryKeys.spaceSchemas(), []);
      queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
        pages: [[doc1, doc2]],
        pageParams: [0],
      });
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("[]", { status: 200 })),
      });

      const urlPatches: Array<Partial<LibraryViewUrlState>> = [];
      let currentUrlState: LibraryViewUrlState = { view: "table" };
      let latestWorkspace!: ReturnType<typeof useLibraryWorkspace>;

      function Harness({ urlState }: { urlState: LibraryViewUrlState }) {
        const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
        latestWorkspace = useLibraryWorkspace({
          urlState,
          onUrlStateChange: (patch) => {
            urlPatches.push(patch);
          },
          scrollToDocIdRef,
        });
        return <div />;
      }

      const renderWithUrl = (urlState: LibraryViewUrlState) => {
        currentUrlState = urlState;
        act(() => {
          root.render(
            <InkadeI18nProvider>
              <QueryClientProvider client={queryClient}>
                <ToastProvider>
                  <InkadeSdkProvider client={client}>
                    <Harness urlState={currentUrlState} />
                  </InkadeSdkProvider>
                </ToastProvider>
              </QueryClientProvider>
            </InkadeI18nProvider>,
          );
        });
      };

      renderWithUrl({ view: "table" });

      // Open doc1 in table studio mode
      act(() => {
        latestWorkspace.handleOpenStudioDoc(doc1);
      });
      renderWithUrl({ view: "table", doc: doc1.id });
      expect(latestWorkspace.studioDocId).toBe(doc1.id);

      // Simulate unsaved edit within 1.5s debounce window
      let flushed = false;
      setUnsavedNavigationBlocker({
        shouldBlock: true,
        confirmMessage: "unsaved",
        options: {
          onSaveAndLeave: () => {
            flushed = true;
            return Promise.resolve(true);
          },
        },
      });

      // Attempt to switch to doc2 while blocker is active
      urlPatches.length = 0;
      act(() => {
        latestWorkspace.handleOpenStudioDoc(doc2);
      });

      // MUST stay on doc1 until router blocker confirms & updates urlState.doc!
      expect(urlPatches.some((p) => p.doc === doc2.id)).toBe(true);
      expect(latestWorkspace.studioDocId).toBe(doc1.id);

      // Now simulate router blocker confirming & updating urlState.doc -> doc2.id
      renderWithUrl({ view: "table", doc: doc2.id });
      expect(latestWorkspace.studioDocId).toBe(doc2.id);
      expect(flushed).toBe(false);

      // Also verify non-URL-controlled fallback flushes before switching studioDocId
      renderWithUrl({ view: "table", doc: doc2.id });
      let fallbackWorkspace!: ReturnType<typeof useLibraryWorkspace>;
      function UncontrolledHarness() {
        const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
        fallbackWorkspace = useLibraryWorkspace({
          activeViewId: "sv_1" as never,
          scrollToDocIdRef,
        });
        return <div />;
      }
      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <UncontrolledHarness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });
      act(() => {
        fallbackWorkspace.handleViewModeChange("table");
      });
      clearUnsavedNavigationBlocker();
      act(() => {
        fallbackWorkspace.handleOpenStudioDoc(doc1);
      });
      expect(fallbackWorkspace.studioDocId).toBe(doc1.id);

      let savedBeforeSwitch = false;
      setUnsavedNavigationBlocker({
        shouldBlock: true,
        confirmMessage: "unsaved",
        options: {
          onSaveAndLeave: () => {
            savedBeforeSwitch = true;
            return Promise.resolve(true);
          },
        },
      });
      await act(async () => {
        fallbackWorkspace.handleOpenStudioDoc(doc2);
        await Promise.resolve();
      });
      expect(savedBeforeSwitch).toBe(true);
      expect(fallbackWorkspace.studioDocId).toBe(doc2.id);
    } finally {
      clearUnsavedNavigationBlocker();
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });
});
