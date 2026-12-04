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
import type { LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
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
    "MutationObserver",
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
    MutationObserver: dom.window.MutationObserver,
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
    kind: "clip",
    title,
    slug: id,
    dailyDate: null,
    excerpt: title,
    tags: ["focus"],
    properties: null,
    version: 1,
    pinned: true,
    unreadAgentUpdate: true,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
  };
}

describe("Library server filter pushdown & URL filter reset", () => {
  it("pushes filters (q, kind, tag, pinnedOnly, unreadOnly) to server and writes cleared filters back to URL", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const doc1 = makeDocSummary("doc_lib_1", "Server Matched Clip");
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

      const requestedUrls: string[] = [];
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          requestedUrls.push(url);
          if (url.includes("/api/v1/documents")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({ documents: [doc1], total: 1, hasMore: false }),
                { status: 200 },
              ),
            );
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({ tags: [] }), { status: 200 }));
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
      });

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.spaces(false), [space]);
      qc.setQueryData(inkadeQueryKeys.spaceSchemas(), []);
      qc.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      qc.setQueryData(inkadeQueryKeys.workspaceSummary(), {
        spaces: [],
        inboxCount: 0,
        attentionThreadsCount: 0,
        runningThreadsCount: 0,
        failedThreadsCount: 0,
        waitingThreadsCount: 0,
        unreadDigestDocsCount: 0,
        failedBriefingsCount: 0,
        tags: [],
        dailyActivity: [],
      });

      const urlPatches: Array<Partial<LibraryViewUrlState>> = [];
      let latestWorkspace!: ReturnType<typeof useLibraryWorkspace>;

      function Harness({ urlState }: { urlState: LibraryViewUrlState }) {
        const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
        latestWorkspace = useLibraryWorkspace({
          initialKind: "clip",
          initialTag: "focus",
          initialPinnedOnly: true,
          initialUnreadOnly: true,
          urlState,
          onUrlStateChange: (patch) => {
            urlPatches.push(patch);
          },
          scrollToDocIdRef,
        });
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness urlState={{ kind: "clip", q: "needle" }} />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });
      for (
        let i = 0;
        i < 15 && !requestedUrls.some((u) => u.includes("/api/v1/documents"));
        i += 1
      ) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      const initialDocReq = requestedUrls.find((u) => u.includes("/api/v1/documents"));
      expect(initialDocReq).toBeDefined();
      expect(initialDocReq).toContain("kind=clip");
      expect(initialDocReq).toContain("tag=focus");
      expect(initialDocReq).toContain("pinnedOnly=true");
      expect(initialDocReq).toContain("unreadOnly=true");
      expect(initialDocReq).toContain("q=needle");

      // Clearing filters resets local state AND writes cleared params back via onUrlStateChange
      urlPatches.length = 0;
      act(() => {
        latestWorkspace.handleResetFilters();
      });

      expect(latestWorkspace.tagFilter).toBeNull();
      expect(latestWorkspace.pinnedOnly).toBe(false);
      expect(latestWorkspace.unreadOnly).toBe(false);
      expect(urlPatches.length).toBeGreaterThan(0);
      const resetPatch = urlPatches[urlPatches.length - 1]!;
      expect(resetPatch).toMatchObject({
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
        spaceId: undefined,
      });
    } finally {
      await queryClient?.cancelQueries();
      act(() => {
        root.unmount();
        queryClient?.clear();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      cleanup();
    }
  });
});
