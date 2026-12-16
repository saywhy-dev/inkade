import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  type CommentAnchorKind,
  type EntityCommentRecord,
  type MobileCanvasToHostMessage,
} from "@inkade/core";
import React, { act } from "react";
import {
  createRoot,
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { wrapWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
import {
  filterQuoteComments,
  toMobileCanvasComments,
} from "./mobile-editor-mappers.ts";
import { MOBILE_PRELOAD_DOC_ID } from "./bridge-contract.ts";
import { syncReadModeCommentNoteDots } from "./useMobileEditorListeners.ts";

function makeComment(partial: {
  readonly id: string;
  readonly anchorKind?: CommentAnchorKind;
  readonly quote?: string;
  readonly bodyMarkdown?: string;
}): EntityCommentRecord {
  const anchorKind: CommentAnchorKind = partial.anchorKind ?? "text_quote";
  return {
    id: asEntityCommentId(partial.id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    targetType: "document",
    targetId: asDocumentId("doc_1"),
    parentId: null,
    anchorKind,
    color: "sky",
    anchor:
      anchorKind === "text_quote"
        ? { quote: partial.quote ?? "sample", anchorStatus: "anchored" }
        : null,
    bodyMarkdown: partial.bodyMarkdown ?? "",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: null,
    authorName: "Owner",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
  };
}

let activeHarness: EditorHostDomHarness | null = null;
let activeRoot: ReturnType<typeof createRoot> | null = null;
let prevNodeFilter: typeof globalThis.NodeFilter | undefined;

const TEST_BRIDGE_TOKEN = "listeners_bridge_token";
const TEST_BRIDGE_URL = `http://localhost/?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`;

function receiveCanvas(payload: unknown): boolean {
  return window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(payload, TEST_BRIDGE_TOKEN) ?? false;
}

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

describe("syncReadModeCommentNoteDots", () => {
  test("places data-has-note only on the last non-whitespace fragment per annotated comment and clears stale markers", () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;

    const root = document.createElement("div");
    root.innerHTML = [
      "<p>",
      '<mark data-comment-id="cmt_note" data-has-note="true">Use </mark>',
      '<code><mark data-comment-id="cmt_note" data-has-note="true">#0B0C0E</mark></code>',
      '<mark data-comment-id="cmt_note" data-has-note="true">   </mark>',
      '<code><mark data-comment-id="cmt_note">#14161B</mark></code>',
      '<mark data-comment-id="cmt_note">   </mark>',
      ' and <mark data-comment-id="cmt_plain" data-has-note="true">unannotated</mark>',
      "</p>",
    ].join("");

    const comments = [
      makeComment({ id: "cmt_note", bodyMarkdown: "Check OLED background contrast" }),
      makeComment({ id: "cmt_plain", bodyMarkdown: "   " }),
    ];

    syncReadModeCommentNoteDots(root, comments);

    const noteMarks = [...root.querySelectorAll<HTMLElement>('mark[data-comment-id="cmt_note"]')];
    expect(noteMarks.map((m) => m.getAttribute("data-has-note"))).toEqual([
      null,
      null,
      null,
      "true",
      null,
    ]);
    const plainMark = root.querySelector<HTMLElement>('mark[data-comment-id="cmt_plain"]');
    expect(plainMark?.getAttribute("data-has-note")).toBeNull();

    // Clearing bodyMarkdown removes data-has-note from every fragment.
    syncReadModeCommentNoteDots(root, [makeComment({ id: "cmt_note", bodyMarkdown: "" })]);
    expect(root.querySelectorAll('mark[data-has-note="true"]').length).toBe(0);
  });

  test("renders a single trailing note dot and zero whitespace marks when a Read-Mode comment spans inline code tags", async () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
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

    const root = createRoot(harness.container);
    activeRoot = root;

    const markdown = "OLED surfaces `#0B0C0E` `#14161B` `#FFFFFF` tokens stay crisp.";
    const quote = "OLED surfaces #0B0C0E #14161B #FFFFFF tokens";

    await act(async () => {
      root.render(
        wrapWithInkadeI18n(
          React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
        ),
      );
      await Promise.resolve();
    });

    await act(async () => {
      const accepted = receiveCanvas({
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
        comments: [
          {
            id: "cmt_split",
            anchorKind: "text_quote",
            quote,
            color: "sky",
            bodyMarkdown: "Single trailing dot only",
            status: "open",
          },
        ],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    const fragments = [
      ...harness.container.querySelectorAll<HTMLElement>('mark[data-comment-id="cmt_split"]'),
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

    // Re-updating the comment without a body removes the trailing dot cleanly.
    await act(async () => {
      const accepted = receiveCanvas({
        kind: "document_update",
        documentId: "doc_split_hl",
        title: "Palette Notes",
        documentKind: "article",
        markdown,
        version: 2,
        comments: [
          {
            id: "cmt_split",
            anchorKind: "text_quote",
            quote,
            color: "sky",
            bodyMarkdown: "",
            status: "open",
          },
        ],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    expect(harness.container.querySelectorAll('mark[data-has-note="true"]').length).toBe(0);
  });

  test("preserves anchorKind='entity' in mapper while excluding entity discussions from quote marks", () => {
    const docId = asDocumentId("doc_anchor_kind");
    const mapped = toMobileCanvasComments(docId, [
      { id: "cmt_quote", anchorKind: "text_quote", quote: "quoted phrase", color: "amber", bodyMarkdown: "Note", status: "open" },
      { id: "cmt_entity", anchorKind: "entity", quote: "fallback", color: "sky", bodyMarkdown: "Overall review", status: "open" },
      { id: "cmt_default", quote: "implicit quote", color: "emerald", bodyMarkdown: "", status: "open" },
    ]);

    expect(mapped.map((item) => item.anchorKind)).toEqual(["text_quote", "entity", "text_quote"]);
    expect(filterQuoteComments(mapped).map((item) => item.id)).toEqual([
      asEntityCommentId("cmt_quote"),
      asEntityCommentId("cmt_default"),
    ]);

    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;
    const root = document.createElement("div");
    root.innerHTML = [
      "<p>",
      '<mark data-comment-id="cmt_quote">quoted phrase</mark>',
      '<mark data-comment-id="cmt_entity" data-has-note="true">should clear</mark>',
      "</p>",
    ].join("");
    syncReadModeCommentNoteDots(root, mapped);
    expect(root.querySelector('mark[data-comment-id="cmt_quote"]')?.getAttribute("data-has-note")).toBe("true");
    expect(root.querySelector('mark[data-comment-id="cmt_entity"]')?.getAttribute("data-has-note")).toBeNull();
  });
});

function findTextNodeContaining(root: Node, needle: string): Text {
  const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === 3 && (current.textContent ?? "").includes(needle)) {
      return current as Text;
    }
    current = walker.nextNode();
  }
  throw new Error(`Expected text node containing ${needle}`);
}

describe("read-mode selection bridge integration", () => {
  test("emits debounced read_selection_change for prose selections and clears DOM selection on clear_selection", async () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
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

    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        wrapWithInkadeI18n(
          React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
        ),
      );
      await Promise.resolve();
    });

    await act(async () => {
      const accepted = receiveCanvas({
        kind: "init",
        documentId: "doc_read_selection",
        title: "Read Selection",
        documentKind: "article",
        markdown: "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau",
        version: 1,
        theme: {
          surface: "light",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          uiSkinId: "inkade",
          fontScale: 1,
        },
        mode: "read",
        bindings: [],
        comments: [],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    const prose = harness.container.querySelector<HTMLElement>(".inkade-prose");
    expect(prose).not.toBeNull();
    if (!prose) throw new Error("Expected read-mode .inkade-prose");
    const textNode = findTextNodeContaining(prose, "beta gamma");
    const text = textNode.textContent ?? "";
    const start = text.indexOf("beta gamma");
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + "beta gamma".length);
    range.getBoundingClientRect = () => ({
      x: 12,
      y: 40,
      top: 40,
      left: 12,
      width: 88,
      height: 20,
      right: 100,
      bottom: 60,
      toJSON: () => ({}),
    });
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    selection.removeAllRanges();
    selection.addRange(range);

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 110));
    });

    const activeMessages = posted.filter((m) => m.kind === "read_selection_change");
    expect(activeMessages).toHaveLength(1);
    const active = activeMessages[0];
    expect(active?.kind === "read_selection_change" && active.documentId).toBe(
      "doc_read_selection",
    );
    expect(active?.kind === "read_selection_change" && active.active).toBe(true);
    expect(active?.kind === "read_selection_change" && active.quote).toBe("beta gamma");
    if (active?.kind !== "read_selection_change") throw new Error("Expected selection change");
    expect(active.prefixContext?.length ?? 0).toBeLessThanOrEqual(48);
    expect(active.suffixContext?.length ?? 0).toBeLessThanOrEqual(48);
    expect(active.prefixContext?.endsWith("Alpha ")).toBe(true);
    expect(active.suffixContext?.startsWith(" delta")).toBe(true);
    expect(active.rect).toEqual({ top: 40, left: 12, width: 88, height: 20 });

    await act(async () => {
      expect(receiveCanvas({ kind: "clear_selection" })).toBe(true);
      await Promise.resolve();
    });
    expect(window.getSelection()?.rangeCount ?? 0).toBe(0);

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 110));
    });
    const latest = posted.filter((m) => m.kind === "read_selection_change").at(-1);
    expect(latest?.kind === "read_selection_change" && latest.active).toBe(false);

    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});
