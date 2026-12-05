import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { TrashPage } from "./TrashPage.tsx";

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

function makeTrashedDoc(id: string, title: string): DocumentSummary {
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
    trashedAt: "2026-12-04T00:00:00.000Z",
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
  };
}

function createStatefulTrashClient(params: {
  readonly initialDocs: DocumentSummary[];
  readonly pageSize: number;
  readonly onRestore?: (id: string) => Promise<DocumentRecord>;
}) {
  const serverDocs = [...params.initialDocs];
  const requestedUrls: string[] = [];

  const client = createInkadeClient({
    baseUrl: "http://127.0.0.1:0",
    fetch: (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes("/api/v1/documents")) {
        const parsed = new URL(url);
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        const slice = serverDocs.slice(offset, offset + params.pageSize);
        const hasMore = offset + slice.length < serverDocs.length;
        return Promise.resolve(
          new Response(
            JSON.stringify({ documents: slice, total: serverDocs.length, hasMore }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    },
  });

  if (params.onRestore) {
    client.documents.restore = params.onRestore;
  } else {
    client.documents.restore = (id) => {
      const idx = serverDocs.findIndex((d) => d.id === id);
      const removed = idx >= 0 ? serverDocs.splice(idx, 1)[0]! : makeTrashedDoc(id, id);
      return Promise.resolve({ ...removed, trashedAt: null, contentMarkdown: "", contentText: "" });
    };
  }

  return { client, serverDocs, requestedUrls };
}

describe("TrashPage server trashedOnly pagination and row-level loading isolation", () => {
  it("queries trashedOnly, isolates per-row restore loading, and preserves boundary rows after local restore", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const doc1 = makeTrashedDoc("doc_trash_1", "Trashed Note One");
      const doc2 = makeTrashedDoc("doc_trash_2", "Trashed Note Two");
      const doc3 = makeTrashedDoc("doc_trash_3", "Trashed Note Three");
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

      let resolveRestore!: (doc: DocumentRecord) => void;
      const { client, serverDocs, requestedUrls } = createStatefulTrashClient({
        initialDocs: [doc1, doc2, doc3],
        pageSize: 2,
        onRestore: (id) =>
          new Promise<DocumentRecord>((resolve) => {
            resolveRestore = (restored) => {
              const idx = serverDocs.findIndex((d) => d.id === id);
              if (idx >= 0) serverDocs.splice(idx, 1);
              resolve(restored);
            };
          }),
      });

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        effectiveSummary: { denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.spaces(true), [space]);

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <TrashPage />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });
      for (let i = 0; i < 15 && !container.textContent?.includes("Trashed Note One"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      const docRequests = requestedUrls.filter((u) => u.includes("/api/v1/documents"));
      expect(docRequests.some((u) => u.includes("trashedOnly=true"))).toBe(true);
      expect(docRequests.some((u) => u.includes("includeTrashed=true"))).toBe(false);
      expect(container.textContent).toContain("Trashed Note One");
      expect(container.textContent).toContain("Trashed Note Two");
      expect(container.textContent).toContain("3");

      // Click Restore on the first row only
      const restoreButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
        btn.textContent?.includes("Restore"),
      );
      expect(restoreButtons.length).toBe(2);

      act(() => {
        restoreButtons[0]!.click();
      });
      for (
        let i = 0;
        i < 15 && !container.querySelector('[data-loading]');
        i += 1
      ) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      // Only row 1 restore button becomes loading/disabled; row 2 stays enabled!
      const updatedRestoreButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
        btn.textContent?.includes("Restore"),
      );
      expect(updatedRestoreButtons[0]?.hasAttribute("data-loading")).toBe(true);
      expect(updatedRestoreButtons[0]?.hasAttribute("disabled")).toBe(true);
      expect(updatedRestoreButtons[1]?.hasAttribute("data-loading")).toBe(false);
      expect(updatedRestoreButtons[1]?.hasAttribute("disabled")).toBe(false);

      act(() => {
        resolveRestore({
          ...doc1,
          trashedAt: null,
          contentMarkdown: "",
          contentText: "",
        });
      });
      for (let i = 0; i < 15 && !container.textContent?.includes("Trashed Note Three"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      // If Load more is still shown (e.g. cache-only update), click it; either way doc2 + doc3 must both be visible
      const loadMoreBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Load more"),
      );
      if (loadMoreBtn) {
        act(() => {
          loadMoreBtn.click();
        });
        for (let i = 0; i < 15 && !container.textContent?.includes("Trashed Note Three"); i += 1) {
          await act(async () => {
            await new Promise((r) => setTimeout(r, 15));
          });
        }
      }

      expect(container.textContent).not.toContain("Trashed Note One");
      expect(container.textContent).toContain("Trashed Note Two");
      expect(container.textContent).toContain("Trashed Note Three");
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

  it("does not skip boundary item doc3 after restoring doc1 in a 4-item trash list and clicking Load More", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const doc1 = makeTrashedDoc("doc_trash_1", "Trashed Note One");
      const doc2 = makeTrashedDoc("doc_trash_2", "Trashed Note Two");
      const doc3 = makeTrashedDoc("doc_trash_3", "Trashed Note Three");
      const doc4 = makeTrashedDoc("doc_trash_4", "Trashed Note Four");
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

      const { client } = createStatefulTrashClient({
        initialDocs: [doc1, doc2, doc3, doc4],
        pageSize: 2,
      });
      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        effectiveSummary: { denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.spaces(true), [space]);
      queryClient = qc;

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <TrashPage />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });
      for (let i = 0; i < 15 && !container.textContent?.includes("Trashed Note One"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      const restoreDoc1Btn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Restore"),
      );
      expect(restoreDoc1Btn).toBeDefined();
      act(() => {
        restoreDoc1Btn!.click();
      });
      for (let i = 0; i < 15 && container.textContent?.includes("Trashed Note One"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      const loadMoreAfterRestore = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Load more"),
      );
      expect(loadMoreAfterRestore).toBeDefined();
      act(() => {
        loadMoreAfterRestore!.click();
      });
      for (let i = 0; i < 15 && !container.textContent?.includes("Trashed Note Four"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      expect(container.textContent).not.toContain("Trashed Note One");
      expect(container.textContent).toContain("Trashed Note Two");
      expect(container.textContent).toContain("Trashed Note Three");
      expect(container.textContent).toContain("Trashed Note Four");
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

  it("rewinds pagination when external concurrent deletion shrinks total before Load More", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const doc1 = makeTrashedDoc("doc_ext_1", "External One");
      const doc2 = makeTrashedDoc("doc_ext_2", "External Two");
      const doc3 = makeTrashedDoc("doc_ext_3", "External Three");
      const doc4 = makeTrashedDoc("doc_ext_4", "External Four");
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

      const { client, serverDocs, requestedUrls } = createStatefulTrashClient({
        initialDocs: [doc1, doc2, doc3, doc4],
        pageSize: 2,
      });

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        effectiveSummary: { denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.spaces(true), [space]);

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <TrashPage />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });
      for (let i = 0; i < 15 && !container.textContent?.includes("External One"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      expect(container.textContent).toContain("External One");
      expect(container.textContent).toContain("External Two");
      expect(container.textContent).toContain("4");

      // Another tab/agent quietly deletes/restores doc1 without notifying this client
      serverDocs.splice(0, 1);
      expect(serverDocs.map((d) => d.id)).toEqual([doc2.id, doc3.id, doc4.id]);

      const loadMoreBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Load more"),
      );
      expect(loadMoreBtn).toBeDefined();

      act(() => {
        loadMoreBtn!.click();
      });
      for (let i = 0; i < 20 && !container.textContent?.includes("External Four"); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      // Verify shrink-rewind hit offset=0 and neither External Three nor External Four was skipped
      expect(requestedUrls.some((u) => u.includes("offset=1"))).toBe(true);
      expect(requestedUrls.filter((u) => u.includes("offset=0")).length).toBeGreaterThanOrEqual(2);
      expect(container.textContent).not.toContain("External One");
      expect(container.textContent).toContain("External Two");
      expect(container.textContent).toContain("External Three");
      expect(container.textContent).toContain("External Four");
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
