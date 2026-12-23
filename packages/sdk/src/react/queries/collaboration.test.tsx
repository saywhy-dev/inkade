import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asThreadBindingId, asWorkspaceId, type AdeThreadBinding } from "@inkade/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type React from "react";
import { act } from "react";
import { createInkadeClient, type FetchLike, type ListThreadBindingsParams } from "../../client.ts";
import { InkadeSdkProvider } from "../provider.tsx";
import { useInkadeThreadBindings } from "./collaboration.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): unknown;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

afterEach(() => {
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) {
        Object.defineProperty(globalThis, key, prev);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    }
    savedDescriptors.clear();
  }
});

function makeBinding(id: string, documentId: string): AdeThreadBinding {
  const now = "2026-12-19T00:00:00.000Z";
  return {
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_default"),
    target: { entityType: "document", entityId: asDocumentId(documentId) },
    adeKind: "codex",
    externalThreadId: `ext_${id}`,
    title: `Thread ${id}`,
    status: "running",
    deepLinkUrl: null,
    anchor: { quote: "Quoted binding text" },
    lastSummary: null,
    lastEventAt: now,
    createdAt: now,
    updatedAt: now,
    meta: {},
    pendingApproval: null,
  } as unknown as AdeThreadBinding;
}

async function flushQueryTick(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("useInkadeThreadBindings placeholderData isolation", () => {
  it("omits keepPreviousData when params.targetId is provided and preserves it for workspace-wide lists", async () => {
    const dom = installDom();
    const docABinding = makeBinding("thr_a", "doc_a");
    const docBBinding = makeBinding("thr_b", "doc_b");
    let resolveDocB!: (items: readonly AdeThreadBinding[]) => void;

    const noopFetch: FetchLike = () =>
      Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4100",
      token: "tok_test",
      fetch: noopFetch,
    });
    client.threadBindings.list = (params: ListThreadBindingsParams) => {
      if (params.targetId === "doc_a") return Promise.resolve([docABinding]);
      if (params.targetId === "doc_b") {
        return new Promise<readonly AdeThreadBinding[]>((resolve) => {
          resolveDocB = resolve;
        });
      }
      if (params.status === "running") return Promise.resolve([docABinding]);
      return new Promise<readonly AdeThreadBinding[]>(() => {});
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const root = createRoot(container);
    let latestScoped: ReturnType<typeof useInkadeThreadBindings> | null = null;
    let latestList: ReturnType<typeof useInkadeThreadBindings> | null = null;

    function Probe({ targetId, status }: { readonly targetId: string; readonly status: "running" | "waiting_input" }) {
      latestScoped = useInkadeThreadBindings({ targetType: "document", targetId: asDocumentId(targetId) });
      latestList = useInkadeThreadBindings({ status });
      return null;
    }

    try {
      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={client} queryClient={queryClient}>
              <Probe status="running" targetId="doc_a" />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
      });
      await flushQueryTick();

      expect(latestScoped!.data?.map((b) => b.id)).toEqual([docABinding.id]);
      expect(latestList!.data?.map((b) => b.id)).toEqual([docABinding.id]);

      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={client} queryClient={queryClient}>
              <Probe status="waiting_input" targetId="doc_b" />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
      });
      await flushQueryTick();

      // Scoped targetId queries must NOT keep Doc A's binding as placeholderData
      expect(latestScoped!.isPlaceholderData).toBe(false);
      expect(latestScoped!.data).toBeUndefined();
      // Workspace-wide queries without targetId continue keeping previous data
      expect(latestList!.isPlaceholderData).toBe(true);
      expect(latestList!.data?.map((b) => b.id)).toEqual([docABinding.id]);

      act(() => {
        resolveDocB([docBBinding]);
      });
      await flushQueryTick();
      expect(latestScoped!.data?.map((b) => b.id)).toEqual([docBBinding.id]);
    } finally {
      act(() => {
        root.unmount();
      });
      await flushQueryTick(0);
      queryClient.clear();
    }
  });

  it("forwards AbortSignal through threadBindings.list to fetch", async () => {
    let seenSignal: AbortSignal | null | undefined;
    const toReasonError = (reason: unknown): Error =>
      reason instanceof Error ? reason : new Error(typeof reason === "string" ? reason : "aborted");
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4100",
      token: "tok_test",
      fetch: (_input: string | URL | Request, init?: RequestInit) => {
        seenSignal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(toReasonError(init.signal.reason));
            return;
          }
          init?.signal?.addEventListener(
            "abort",
            () => reject(toReasonError(init.signal?.reason)),
            { once: true },
          );
        });
      },
    });
    const controller = new AbortController();
    const pending = client.threadBindings.list({}, { signal: controller.signal });
    controller.abort(new Error("caller cancelled"));
    let caught: unknown;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("caller cancelled");
    expect(seenSignal).toBeDefined();
    expect(seenSignal?.aborted).toBe(true);
  });
});
