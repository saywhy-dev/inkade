import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type Space,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { useInboxTriage } from "./useInboxTriage.ts";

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

function makeClip(id: string, title: string, snoozedUntil: string | null = null): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: title,
    contentText: title,
    excerpt: title,
    tags: [],
    properties: null,
    triage: snoozedUntil ? { archived: false, snoozedUntil, markedUnread: false } : undefined,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-04T08:00:00.000Z",
    updatedAt: "2026-12-04T09:00:00.000Z",
  };
}

describe("useInboxTriage selection race & minute snooze clock", () => {
  it("removes vars.itemId instead of newly selected item when archive resolves after switching selection", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const inboxSpace: Space = {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Inbox",
        slug: "inbox",
        icon: "inbox",
        color: "slate",
        defaultKind: "clip",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const researchSpace: Space = {
        ...inboxSpace,
        id: asSpaceId("spc_research"),
        name: "Research",
        slug: "research",
      };
      const doc1 = makeClip("doc_clip_1", "Clip One");
      const doc2 = makeClip("doc_clip_2", "Clip Two");

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: {
          permission: "admin",
          spaceIds: "*",
          tagAllowlist: "*",
          allowedKinds: ["outline", "article", "clip"],
          denyHardDelete: false,
        },
      });
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace]);
      queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
      queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

      let resolveArchive!: (doc: DocumentRecord) => void;
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }));
          }
          if (url.includes("/documents/doc_clip_1")) {
            return Promise.resolve(new Response(JSON.stringify({ document: doc1 }), { status: 200 }));
          }
          if (url.includes("/documents/doc_clip_2")) {
            return Promise.resolve(new Response(JSON.stringify({ document: doc2 }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("[]", { status: 200 }));
        },
      });
      client.documents.update = () =>
        new Promise<DocumentRecord>((resolve) => {
          resolveArchive = resolve;
        });

      let latestTriage!: ReturnType<typeof useInboxTriage>;

      function Harness() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        latestTriage = useInboxTriage({
          initialTab: "clips",
          initialItemId: "clip:doc_clip_1",
          scrollToIndexRef,
        });
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_1");

      // Start archiving clip 1
      await act(async () => {
        latestTriage.archiveOutMutation.mutate(doc1);
        await Promise.resolve();
      });

      // Before archive resolves, user switches selection to clip 2
      act(() => {
        latestTriage.setSelectedItemId("clip:doc_clip_2");
      });
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_2");

      // Archive for doc_clip_1 finishes
      await act(async () => {
        resolveArchive({
          ...doc1,
          spaceId: researchSpace.id,
          triage: { archived: true, snoozedUntil: null, markedUnread: false },
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      // Must animate-exit clip:doc_clip_1 (NOT clip:doc_clip_2) and keep clip:doc_clip_2 selected!
      expect(latestTriage.exitingItemIds.has("clip:doc_clip_1")).toBe(true);
      expect(latestTriage.exitingItemIds.has("clip:doc_clip_2")).toBe(false);
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_2");
    } finally {
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });

  it("resurfaces snoozed documents automatically when the 60s clock ticks past snoozedUntil", () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const realDateNow = Date.now;
    const realSetInterval = dom.window.setInterval;
    const intervalCallbacks: Array<() => void> = [];
    let currentNow = Date.parse("2026-12-04T10:00:00.000Z");

    Date.now = () => currentNow;
    dom.window.setInterval = ((cb: () => void, ms?: number) => {
      if (ms === 60_000) {
        intervalCallbacks.push(cb);
      }
      return 1;
    }) as typeof dom.window.setInterval;
    dom.window.clearInterval = () => {};

    try {
      const inboxSpace: Space = {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Inbox",
        slug: "inbox",
        icon: "inbox",
        color: "slate",
        defaultKind: "clip",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const snoozedClip = makeClip(
        "doc_snoozed",
        "Snoozed Clip",
        "2026-12-04T10:00:30.000Z",
      );

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: {
          permission: "admin",
          spaceIds: "*",
          tagAllowlist: "*",
          allowedKinds: ["outline", "article", "clip"],
          denyHardDelete: false,
        },
      });
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
      queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [snoozedClip]);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
      queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("[]", { status: 200 }));
        },
      });

      let latestTriage!: ReturnType<typeof useInboxTriage>;
      function Harness() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        latestTriage = useInboxTriage({
          initialTab: "clips",
          scrollToIndexRef,
        });
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      expect(latestTriage.snoozedItems.length).toBe(1);
      expect(latestTriage.unifiedItems.length).toBe(0);

      // Advance clock past snoozedUntil and fire 60s interval ticks
      currentNow = Date.parse("2026-12-04T10:01:00.000Z");
      act(() => {
        for (const cb of intervalCallbacks) cb();
      });

      expect(latestTriage.snoozedItems.length).toBe(0);
      expect(latestTriage.unifiedItems.some((item) => item.id === "clip:doc_snoozed")).toBe(true);
    } finally {
      Date.now = realDateNow;
      dom.window.setInterval = realSetInterval;
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });
});
