import { afterEach, describe, expect, test } from "bun:test";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ToastProvider, toastManager } from "@inkade/ui";
import { useBoundMutation } from "./useBoundMutation.ts";

let cleanupDom: (() => void) | null = null;
let activeRoot: Root | null = null;

async function flushScheduler(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  });
}

afterEach(async () => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  await flushScheduler();
  cleanupDom?.();
  cleanupDom = null;
});

function setupDom(): HTMLElement {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.navigator = dom.window.navigator;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  cleanupDom = () => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.navigator = prevNavigator;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    dom.window.close();
  };

  return dom.window.document.getElementById("root")!;
}

describe("useBoundMutation", () => {
  test("binds static context into mutate/mutateAsync and keeps callback identity stable", async () => {
    const rootEl = setupDom();
    const received: Array<{ readonly value: string; readonly workspaceId: string }> = [];
    let latestMutate: ((value: string) => void) | null = null;
    const seenMutateRefs: Array<(value: string) => void> = [];
    let latestMutateAsync: ((value: string) => Promise<string>) | null = null;

    function Harness({ workspaceId }: { readonly workspaceId: string }) {
      const mutation = useBoundMutation<
        string,
        Error,
        string,
        { readonly workspaceId: string }
      >({
        bound: { workspaceId },
        mutationFn: (value, bound) => {
          received.push({ value, workspaceId: bound.workspaceId });
          return Promise.resolve(`${bound.workspaceId}:${value}`);
        },
      });
      latestMutate = mutation.mutate;
      latestMutateAsync = mutation.mutateAsync;
      seenMutateRefs.push(mutation.mutate);
      return null;
    }

    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    activeRoot = createRoot(rootEl);

    const origSchedule = notifyManager.schedule;
    notifyManager.setScheduler((cb) => cb());
    try {
      act(() => {
        activeRoot!.render(
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <Harness workspaceId="ws_1" />
            </ToastProvider>
          </QueryClientProvider>,
        );
      });

      act(() => {
        activeRoot!.render(
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <Harness workspaceId="ws_2" />
            </ToastProvider>
          </QueryClientProvider>,
        );
      });

      expect(seenMutateRefs.length).toBeGreaterThanOrEqual(2);
      expect(seenMutateRefs[0]).toBe(seenMutateRefs[1]);

      let res = "";
      await act(async () => {
        res = await latestMutateAsync!("hello");
      });
      expect(res).toBe("ws_2:hello");

      await act(async () => {
        latestMutate!("world");
        await new Promise((r) => setTimeout(r, 0));
      });
      queryClient.clear();

      expect(received).toEqual([
        { value: "hello", workspaceId: "ws_2" },
        { value: "world", workspaceId: "ws_2" },
      ]);
    } finally {
      notifyManager.setScheduler(origSchedule);
    }
  });

  test("notifies inkadeNotifier.error automatically when errorTitle is configured", async () => {
    const rootEl = setupDom();
    const toasts: Array<{ readonly title?: unknown; readonly type?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ title: opts.title, type: opts.type });
      return "toast_test_1";
    }) as typeof toastManager.add;

    let runMutateAsync: ((val: string) => Promise<void>) | null = null;

    function ErrorHarness() {
      const mutation = useBoundMutation<void, Error, string, { readonly id: string }>({
        bound: { id: "doc_1" },
        errorTitle: "Save failed",
        mutationFn: () => Promise.reject(new Error("network down")),
      });
      runMutateAsync = mutation.mutateAsync;
      return null;
    }

    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const origSchedule = notifyManager.schedule;
    notifyManager.setScheduler((cb) => cb());
    activeRoot = createRoot(rootEl);
    try {
      act(() => {
        activeRoot!.render(
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <ErrorHarness />
            </ToastProvider>
          </QueryClientProvider>,
        );
      });

      const errorHolder: { err: unknown } = { err: null };
      await act(async () => {
        try {
          await runMutateAsync!("x");
        } catch (err) {
          errorHolder.err = err;
        }
      });
      expect(errorHolder.err instanceof Error ? errorHolder.err.message : null).toBe("network down");
      queryClient.clear();
      expect(toasts).toEqual([{ title: "Save failed", type: "error" }]);
    } finally {
      notifyManager.setScheduler(origSchedule);
      toastManager.add = origAdd;
    }
  });
});
