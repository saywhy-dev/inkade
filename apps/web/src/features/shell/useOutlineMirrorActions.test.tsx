import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider, toastManager } from "@inkade/ui";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { registerEmbedHostBridge } from "./embed-host-bridge.ts";
import { useOutlineMirrorActions } from "./useOutlineMirrorActions.ts";

let cleanupEnv: (() => void) | null = null;
let activeRoot: Root | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

afterEach(async () => {
  registerEmbedHostBridge(null);
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 15));
  cleanupEnv?.();
  cleanupEnv = null;
});

function setupDom(): HTMLElement {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevScrollTo = globalThis.scrollTo;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.navigator = dom.window.navigator;
  globalThis.scrollTo = () => {};
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  cleanupEnv = () => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.navigator = prevNavigator;
    globalThis.scrollTo = prevScrollTo;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    dom.window.close();
  };

  return dom.window.document.getElementById("root")!;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useOutlineMirrorActions.handleCopyBlockLink", () => {
  test("routes clipboard copy through host bridge and shows honest success vs failure toast", async () => {
    const container = setupDom();
    const toasts: Array<{ readonly type?: unknown; readonly title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ type: opts.type, title: opts.title });
      return "toast_clip";
    }) as typeof toastManager.add;

    const copiedTexts: string[] = [];
    let shouldSucceed = true;
    registerEmbedHostBridge({
      connected: true,
      hostId: "cursor",
      canSpawnThread: false,
      canOpenThread: false,
      canCopyClipboard: true,
      canOpenExternalUrl: false,
      requestSpawnThread: () => Promise.resolve(undefined),
      requestOpenThread: () => Promise.resolve(undefined),
      requestCopy: (text) => {
        copiedTexts.push(text);
        return Promise.resolve(shouldSucceed);
      },
      requestOpenUrl: () => Promise.resolve(undefined),
    });

    let copyFn: ((nodeId: ReturnType<typeof asOutlineNodeId>, deepLinkUri?: string) => void) | null =
      null;

    function HookHarness() {
      const actions = useOutlineMirrorActions({ documentId: asDocumentId("doc_1") });
      copyFn = actions.handleCopyBlockLink;
      return null;
    }

    const rootRoute = createRootRoute({ component: HookHarness });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();
    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:0" });

    activeRoot = createRoot(container);
    try {
      await act(async () => {
        activeRoot!.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <InkadeSdkProvider client={client}>
                <ToastProvider>
                  <RouterProvider router={router} />
                </ToastProvider>
              </InkadeSdkProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });

      const nodeId = asOutlineNodeId("ond_42");
      copyFn!(nodeId);
      await flushMicrotasks();

      expect(copiedTexts).toEqual(["inkade://doc/doc_1#node=ond_42"]);
      expect(toasts).toHaveLength(1);
      expect(toasts[0]?.type).toBe("success");

      shouldSucceed = false;
      copyFn!(nodeId, "inkade://doc/doc_1#node=ond_99");
      await flushMicrotasks();

      expect(copiedTexts).toEqual([
        "inkade://doc/doc_1#node=ond_42",
        "inkade://doc/doc_1#node=ond_99",
      ]);
      expect(toasts).toHaveLength(2);
      expect(toasts[1]?.type).toBe("error");
    } finally {
      toastManager.add = origAdd;
    }
  });
});
