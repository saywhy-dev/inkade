import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asDocumentId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { Tabs, ToastProvider } from "@inkade/ui";
import { InspectorActivityThreadsTab } from "../docs/inspector/InspectorActivityThreadsTab.tsx";
import { ThreadBindingCard } from "./ThreadBindingCard.tsx";
import { useThreadsWorkspace } from "./useThreadsWorkspace.ts";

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
    "requestAnimationFrame",
    "cancelAnimationFrame",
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
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id),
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

function makeBinding(id: string, externalThreadId: string, deepLink: string | null): AdeThreadBinding {
  return {
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_1"),
    documentId: asDocumentId("doc_1"),
    nodeId: null,
    selectionAnchor: null,
    adeKind: "bb",
    externalWorkspaceId: null,
    externalThreadId,
    deepLink,
    title: `Thread ${externalThreadId}`,
    status: "running",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: "2026-12-04T00:00:00.000Z",
    createdAt: "2026-12-04T00:00:00.000Z",
  };
}

describe("ThreadBindingCard & InspectorActivityThreadsTab deepLink sanitization", () => {
  it("refuses javascript:, //evil.com, and data: deepLinks while rendering safe https/inkade/relative hrefs", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const bindings: AdeThreadBinding[] = [
        makeBinding("bnd_js", "thr_js", "javascript:alert(1)"),
        makeBinding("bnd_proto", "thr_proto", "//evil.com/payload"),
        makeBinding("bnd_data", "thr_data", "data:text/html,<script>alert(1)</script>"),
        makeBinding("bnd_https", "thr_https", "https://example.com/threads/1"),
        makeBinding("bnd_inkade", "thr_inkade", "inkade://thread/42"),
        makeBinding("bnd_rel", "thr_rel", "/threads/1"),
      ];

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", allowedKinds: ["article"], denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.documents({ limit: 500 }), []);
      qc.setQueryData(inkadeQueryKeys.threadBindings({}), bindings);

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });

      function Harness() {
        const state = useThreadsWorkspace();
        return (
          <div>
            <div data-testid="cards">
              {bindings.map((b) => (
                <ThreadBindingCard binding={b} key={b.id} state={state} />
              ))}
            </div>
            <Tabs value="activity">
              <InspectorActivityThreadsTab
                activityFilter="all"
                actorLabels={{ human: "Human", agent: "Agent", system: "System" }}
                auditLogs={[]}
                auditPending={false}
                bindings={bindings}
                bindingsError={false}
                bindingsPending={false}
                diffData={undefined}
                diffPending={false}
                docVersion={1}
                onChangeActivityFilter={() => {}}
                onDispatchAde={() => {}}
                onMarkRead={() => {}}
                onOpenInAde={() => {}}
                onRestoreRevision={() => {}}
                onRetryBindings={() => {}}
                onRetryTimeline={() => {}}
                onSelectRevision={() => {}}
                onUnbind={() => {}}
                restoring={false}
                revisions={[]}
                revisionsError={false}
                revisionsPending={false}
                selectedRevision={null}
              />
            </Tabs>
          </div>
        );
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      const anchors = Array.from(container.querySelectorAll("a"));
      const hrefs = anchors.map((a) => a.getAttribute("href"));

      expect(hrefs).not.toContain("javascript:alert(1)");
      expect(hrefs).not.toContain("//evil.com/payload");
      expect(hrefs).not.toContain("data:text/html,<script>alert(1)</script>");

      // Each safe deepLink appears twice: once in ThreadBindingCard, once in InspectorActivityThreadsTab
      expect(hrefs.filter((h) => h === "https://example.com/threads/1")).toHaveLength(2);
      expect(hrefs.filter((h) => h === "inkade://thread/42")).toHaveLength(2);
      expect(hrefs.filter((h) => h === "/threads/1")).toHaveLength(2);

      // Unsafe cards fall back to rendering externalThreadId text
      const cardsText = container.querySelector('[data-testid="cards"]')?.textContent ?? "";
      expect(cardsText).toContain("thr_js");
      expect(cardsText).toContain("thr_proto");
      expect(cardsText).toContain("thr_data");
    } finally {
      await queryClient?.cancelQueries();
      act(() => {
        root.unmount();
        queryClient?.clear();
      });
      cleanup();
    }
  });
});
