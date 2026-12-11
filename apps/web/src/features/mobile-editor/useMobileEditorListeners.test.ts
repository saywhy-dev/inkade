import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asWorkspaceId,
  type DocumentHighlight,
  type HighlightAnchorKind,
  type MobileCanvasToHostMessage,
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
import {
  filterQuoteHighlights,
  toMobileCanvasHighlights,
} from "./mobile-editor-mappers.ts";
import { MOBILE_PRELOAD_DOC_ID } from "./mobile-editor-protocol.ts";
import { syncReadModeHighlightNoteDots } from "./useMobileEditorListeners.ts";

function makeHighlight(partial: {
  readonly id: string;
  readonly anchorKind?: HighlightAnchorKind;
  readonly quote?: string;
  readonly noteMarkdown?: string;
}): DocumentHighlight {
  return {
    id: asHighlightId(partial.id),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_1"),
    anchorKind: partial.anchorKind ?? "quote",
    quote: partial.quote ?? "sample",
    prefixContext: "",
    suffixContext: "",
    color: "blue",
    noteMarkdown: partial.noteMarkdown ?? "",
    status: "open",
    bindingId: null,
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

let activeHarness: WebDomHarness | null = null;
let activeRoot: ReturnType<typeof createRoot> | null = null;
let prevNodeFilter: typeof globalThis.NodeFilter | undefined;

afterEach(async () => {
  if (activeRoot) {
    const rootToUnmount = activeRoot;
    activeRoot = null;
    await act(async () => {
      rootToUnmount.unmount();
      await Promise.resolve();
    });
  }
  if (prevNodeFilter === undefined) {
    Reflect.deleteProperty(globalThis, "NodeFilter");
  } else {
    globalThis.NodeFilter = prevNodeFilter;
  }
  prevNodeFilter = undefined;
  if (activeHarness) {
    activeHarness.cleanup();
    activeHarness = null;
  }
});

describe("syncReadModeHighlightNoteDots", () => {
  test("places data-has-note only on the last non-whitespace fragment per annotated highlight and clears stale markers", () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    activeHarness = harness;

    const root = document.createElement("div");
    root.innerHTML = [
      "<p>",
      '<mark data-highlight-id="hl_note" data-has-note="true">Use </mark>',
      '<code><mark data-highlight-id="hl_note" data-has-note="true">#0B0C0E</mark></code>',
      '<mark data-highlight-id="hl_note" data-has-note="true">   </mark>',
      '<code><mark data-highlight-id="hl_note">#14161B</mark></code>',
      '<mark data-highlight-id="hl_note">   </mark>',
      ' and <mark data-highlight-id="hl_plain" data-has-note="true">unannotated</mark>',
      "</p>",
    ].join("");

    const highlights = [
      makeHighlight({ id: "hl_note", noteMarkdown: "Check OLED background contrast" }),
      makeHighlight({ id: "hl_plain", noteMarkdown: "   " }),
    ];

    syncReadModeHighlightNoteDots(root, highlights);

    const noteMarks = [...root.querySelectorAll<HTMLElement>('mark[data-highlight-id="hl_note"]')];
    expect(noteMarks.map((m) => m.getAttribute("data-has-note"))).toEqual([
      null,
      null,
      null,
      "true",
      null,
    ]);
    const plainMark = root.querySelector<HTMLElement>('mark[data-highlight-id="hl_plain"]');
    expect(plainMark?.getAttribute("data-has-note")).toBeNull();

    // Clearing noteMarkdown removes data-has-note from every fragment.
    syncReadModeHighlightNoteDots(root, [makeHighlight({ id: "hl_note", noteMarkdown: "" })]);
    expect(root.querySelectorAll('mark[data-has-note="true"]').length).toBe(0);
  });

  test("renders a single trailing note dot and zero whitespace marks when a Read-Mode highlight spans inline code tags", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    activeHarness = harness;
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;

    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage: (raw: string) => {
        posted.push(JSON.parse(raw) as MobileCanvasToHostMessage);
      },
    };

    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot(harness.container);
    activeRoot = root;

    const markdown = "OLED surfaces `#0B0C0E` `#14161B` `#FFFFFF` tokens stay crisp.";
    const quote = "OLED surfaces #0B0C0E #14161B #FFFFFF tokens";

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

    await act(async () => {
      const accepted = window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "init",
        documentId: "doc_split_hl",
        title: "Palette Notes",
        documentKind: "article",
        markdown,
        version: 1,
        theme: {
          surface: "dark",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          uiSkinId: "inkade",
          fontScale: 1,
        },
        mode: "read",
        bindings: [],
        highlights: [
          {
            id: "hl_split",
            quote,
            color: "blue",
            noteMarkdown: "Single trailing dot only",
          },
        ],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    const fragments = [
      ...harness.container.querySelectorAll<HTMLElement>('mark[data-highlight-id="hl_split"]'),
    ];
    expect(fragments.length).toBe(5);
    expect(fragments.map((el) => el.textContent)).toEqual([
      "OLED surfaces",
      "#0B0C0E",
      "#14161B",
      "#FFFFFF",
      "tokens",
    ]);
    expect(fragments.every((el) => (el.textContent ?? "").trim().length > 0)).toBe(true);

    const dottedFragments = fragments.filter((el) => el.getAttribute("data-has-note") === "true");
    expect(dottedFragments).toHaveLength(1);
    expect(dottedFragments[0]).toBe(fragments[fragments.length - 1]);
    expect(dottedFragments[0]?.textContent?.trim()).toBe("tokens");

    // Re-updating the highlight without a note removes the trailing dot cleanly.
    await act(async () => {
      const accepted = window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "document_update",
        documentId: "doc_split_hl",
        title: "Palette Notes",
        documentKind: "article",
        markdown,
        version: 2,
        highlights: [
          {
            id: "hl_split",
            quote,
            color: "blue",
            noteMarkdown: "",
          },
        ],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    expect(harness.container.querySelectorAll('mark[data-has-note="true"]').length).toBe(0);
  });

  test("preserves anchorKind='document' in mapper while excluding document discussions from quote marks", () => {
    const docId = asDocumentId("doc_anchor_kind");
    const mapped = toMobileCanvasHighlights(docId, [
      { id: "hl_quote", anchorKind: "quote", quote: "quoted phrase", color: "amber", noteMarkdown: "Note" },
      { id: "hl_doc", anchorKind: "document", quote: "fallback", color: "blue", noteMarkdown: "Overall review" },
      { id: "hl_legacy", quote: "implicit quote", color: "emerald", noteMarkdown: "" },
    ]);

    expect(mapped.map((item) => item.anchorKind)).toEqual(["quote", "document", "quote"]);
    expect(filterQuoteHighlights(mapped).map((item) => item.id)).toEqual([
      asHighlightId("hl_quote"),
      asHighlightId("hl_legacy"),
    ]);

    const harness = installWebDomHarness({ locale: "en-US" });
    activeHarness = harness;
    const root = document.createElement("div");
    root.innerHTML = [
      "<p>",
      '<mark data-highlight-id="hl_quote">quoted phrase</mark>',
      '<mark data-highlight-id="hl_doc" data-has-note="true">should clear</mark>',
      "</p>",
    ].join("");
    syncReadModeHighlightNoteDots(root, mapped);
    expect(root.querySelector('mark[data-highlight-id="hl_quote"]')?.getAttribute("data-has-note")).toBe("true");
    expect(root.querySelector('mark[data-highlight-id="hl_doc"]')?.getAttribute("data-has-note")).toBeNull();
  });
});
