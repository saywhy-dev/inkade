import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  parseMobileCanvasMessage,
  type MobileCanvasToHostMessage,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
import { MOBILE_PRELOAD_DOC_ID } from "./mobile-editor-protocol.ts";

const INIT_THEME = {
  surface: "light",
  accent: "indigo",
  paperMode: "default",
  readerFont: "sans",
  fontSize: "base",
} as const;

describe("Bridge v2 handshake idempotency (DEF-01 ready storm / init draft loss)", () => {
  let harness: WebDomHarness | null = null;
  let activeRoot: ReturnType<typeof createRoot> | null = null;
  let prevNodeFilter: typeof globalThis.NodeFilter | undefined;
  let sharedQueryClient: QueryClient | null = null;
  let sharedClient: ReturnType<typeof createInkadeClient> | null = null;

  beforeEach(() => {
    prevNodeFilter = globalThis.NodeFilter;
  });

  afterEach(async () => {
    if (activeRoot) {
      const toUnmount = activeRoot;
      activeRoot = null;
      await act(async () => {
        toUnmount.unmount();
        await Promise.resolve();
      });
    }
    if (prevNodeFilter === undefined) {
      Reflect.deleteProperty(globalThis, "NodeFilter");
    } else {
      globalThis.NodeFilter = prevNodeFilter;
    }
    prevNodeFilter = undefined;
    harness?.cleanup();
    harness = null;
    sharedQueryClient = null;
    sharedClient = null;
  });

  async function mountCanvas(): Promise<MobileCanvasToHostMessage[]> {
    harness = installWebDomHarness({ locale: "en-US" });
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    sharedQueryClient = queryClient;
    sharedClient = client;
    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
      );
      await Promise.resolve();
    });
    return posted;
  }

  function countReady(posted: readonly MobileCanvasToHostMessage[]): number {
    return posted.filter((m) => m.kind === "ready").length;
  }

  /** Forces a benign re-render exactly as a theme/dirty/selection state update would. */
  async function rerenderCanvas(): Promise<void> {
    const queryClient = sharedQueryClient;
    const client = sharedClient;
    if (!queryClient || !client) throw new Error("canvas not mounted");
    await act(async () => {
      activeRoot?.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
      );
      await Promise.resolve();
    });
  }

  test("emits `ready` exactly once per mount no matter how many re-renders happen", async () => {
    const posted = await mountCanvas();
    expect(countReady(posted)).toBe(1);

    await rerenderCanvas();
    await rerenderCanvas();
    await rerenderCanvas();

    expect(countReady(posted)).toBe(1);
    expect(posted[0]).toEqual({
      kind: "ready",
      documentId: "__preload__",
      protocolVersion: 2,
    });
  });

  test("ignores a replayed init for the same dirty document and flushes the local draft", async () => {
    const posted = await mountCanvas();

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_handshake_1",
        title: "Handshake Spec",
        documentKind: "article",
        markdown: "Original body",
        version: 4,
        theme: INIT_THEME,
        mode: "edit",
        bindings: [],
        highlights: [],
      });
      await Promise.resolve();
    });

    // Real edit through the Bridge command channel marks the canvas dirty.
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "insert_date",
        payload: { date: "2026-12-08" },
      });
      await Promise.resolve();
    });
    expect(posted.some((m) => m.kind === "dirty_state" && m.dirty)).toBe(true);

    const savedBeforeReplay = posted.filter((m) => m.kind === "save_markdown").length;
    const contentBeforeReplay = harness?.container.textContent ?? "";
    expect(contentBeforeReplay).toContain("2026-12-08");

    // A spurious `hello` + `init` replay arrives with the stale host copy of the document.
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_handshake_1",
        title: "Handshake Spec",
        documentKind: "article",
        markdown: "Original body",
        version: 4,
        theme: INIT_THEME,
        mode: "edit",
        bindings: [],
        highlights: [],
      });
      await Promise.resolve();
    });

    const savedOnReplay = posted
      .filter((m): m is Extract<MobileCanvasToHostMessage, { kind: "save_markdown" }> => m.kind === "save_markdown")
      .slice(savedBeforeReplay);
    expect(savedOnReplay.length).toBe(1);
    expect(savedOnReplay[0]?.documentId).toBe("doc_handshake_1");
    expect(savedOnReplay[0]?.markdown).toContain("2026-12-08");
    expect(savedOnReplay[0]?.expectedVersion).toBe(4);

    // The dirty buffer survives the replay: the stale host body never replaces live content.
    expect(harness?.container.textContent).toBe(contentBeforeReplay);

    // A later explicit flush still carries the user edit, proving nothing was swallowed.
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "replay_check" });
      await Promise.resolve();
    });
    const lastSave = [...posted].reverse().find((m) => m.kind === "save_markdown");
    expect(lastSave?.kind === "save_markdown" && lastSave.markdown).toContain("2026-12-08");
    expect(posted.some((m) => m.kind === "flush_ack" && m.requestId === "replay_check")).toBe(true);
  });

  test("applies a clean init replay for the same document without any stale save", async () => {
    const posted = await mountCanvas();

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_handshake_clean",
        title: "Clean Spec",
        documentKind: "article",
        markdown: "First body",
        version: 2,
        theme: INIT_THEME,
        mode: "read",
        bindings: [],
        highlights: [],
      });
      await Promise.resolve();
    });

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_handshake_clean",
        title: "Clean Spec v2",
        documentKind: "article",
        markdown: "Second body",
        version: 3,
        theme: INIT_THEME,
        mode: "read",
        bindings: [],
        highlights: [],
      });
      await Promise.resolve();
    });

    const host = harness?.container.querySelector('[data-slot="mobile-editor-canvas"]');
    expect(host?.getAttribute("data-mobile-document-id")).toBe("doc_handshake_clean");
    expect(harness?.container.textContent).toContain("Second body");
    // A clean document has nothing to protect, so the replay must not fake a save.
    expect(posted.some((m) => m.kind === "save_markdown")).toBe(false);
  });

  test("flushes the outgoing document draft when the host switches documents", async () => {
    const posted = await mountCanvas();

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_switch_a",
        title: "Switch A",
        documentKind: "article",
        markdown: "Body A",
        version: 7,
        theme: INIT_THEME,
        mode: "edit",
        bindings: [],
        highlights: [],
      });
      await Promise.resolve();
    });

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "insert_date",
        payload: { date: "2027-01-09" },
      });
      await Promise.resolve();
    });

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_switch_b",
        title: "Switch B",
        documentKind: "article",
        markdown: "Body B",
        version: 1,
        theme: INIT_THEME,
        mode: "read",
        bindings: [],
        highlights: [],
      });
      await Promise.resolve();
    });

    const savedForA = posted.find(
      (m): m is Extract<MobileCanvasToHostMessage, { kind: "save_markdown" }> =>
        m.kind === "save_markdown" && m.documentId === "doc_switch_a",
    );
    expect(savedForA?.markdown).toContain("2027-01-09");
    expect(savedForA?.expectedVersion).toBe(7);
    expect(
      harness?.container
        .querySelector('[data-slot="mobile-editor-canvas"]')
        ?.getAttribute("data-mobile-document-id"),
    ).toBe("doc_switch_b");
  });

  test("re-registers the Bridge listener only once while staying able to receive host messages", async () => {
    await mountCanvas();
    const receive = window.__INKADE_MOBILE_CANVAS_RECEIVE__;
    expect(typeof receive).toBe("function");

    await rerenderCanvas();
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__).toBe(receive);

    const initMessage: MobileHostToCanvasMessage = {
      kind: "init",
      documentId: "doc_listener_1",
      title: "Listener Spec",
      documentKind: "article",
      markdown: "Listener body",
      version: 1,
      theme: INIT_THEME,
      mode: "read",
      bindings: [],
      highlights: [],
    };
    await act(async () => {
      expect(receive?.(initMessage)).toBe(true);
      await Promise.resolve();
    });
    expect(
      harness?.container
        .querySelector('[data-slot="mobile-editor-canvas"]')
        ?.getAttribute("data-mobile-document-id"),
    ).toBe("doc_listener_1");
  });
});
