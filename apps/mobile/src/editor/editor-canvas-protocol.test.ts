import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  type OutlineNode,
  type RelatedDocumentHit,
} from "@inkade/core";
import type {
  MobileCanvasSelectionState,
  MobileCanvasToHostMessage,
  MobileHostToCanvasMessage,
  MobileSelectionIntent,
} from "@inkade/core/pure";
import { enUS, zhCN } from "@inkade/i18n";
import {
  computeDocumentInspectorStats,
  countDocumentChecklistTasks,
  filterRelatedByHideSameTag,
  formatInNoteFindCounter,
  formatInspectorCount,
} from "./document-inspector-helpers.ts";
import {
  QUICK_VIEW_HIDE_SCROLL_Y,
  QUICK_VIEW_SHOW_SCROLL_Y,
  resolveQuickViewVisibleForScroll,
} from "./editor-canvas-mappers.ts";
import {
  closeFormatMatrixWithImeRestore,
  dismissEditorKeyboardAndMatrix,
  dispatchMobileCanvasToHostMessage,
  execFormatMatrixCommand,
  openFormatMatrixWithImeDismiss,
  resolveEditBottomDockState,
  resolveEditorToolbarSpec,
  type FormatMatrixCanvasBridge,
} from "./editor-canvas-protocol.ts";
import { createCanvasHandle } from "./editor-canvas-handle.ts";
import { buildInjectHostMessageScript } from "./editor-canvas-url.ts";
import {
  isValidKeyboardStickyComponent,
  resolveKeyboardStickyView,
} from "./keyboard-sticky-adapter.ts";

function lookupNestedKey(obj: unknown, path: string): unknown {
  let cursor = obj;
  for (const part of path.split(".")) {
    if (!cursor || typeof cursor !== "object" || !(part in cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

describe("keyboard-sticky-adapter forwardRef resolution", () => {
  test("accepts React.forwardRef exotic component objects and function components", () => {
    const forwardRefMock = {
      $$typeof: Symbol.for("react.forward_ref"),
      render: () => null,
    };
    const memoMock = {
      $$typeof: Symbol.for("react.memo"),
      type: () => null,
    };
    const fnComponent = () => null;

    expect(isValidKeyboardStickyComponent(forwardRefMock)).toBe(true);
    expect(isValidKeyboardStickyComponent(memoMock)).toBe(true);
    expect(isValidKeyboardStickyComponent(fnComponent)).toBe(true);
    expect(isValidKeyboardStickyComponent(null)).toBe(false);
    expect(isValidKeyboardStickyComponent(undefined)).toBe(false);
    expect(isValidKeyboardStickyComponent({})).toBe(false);
    expect(isValidKeyboardStickyComponent("KeyboardStickyView")).toBe(false);

    expect(resolveKeyboardStickyView(() => ({ KeyboardStickyView: forwardRefMock }))).toBe(
      forwardRefMock as never,
    );
    expect(resolveKeyboardStickyView(() => ({ KeyboardStickyView: {} }))).toBeNull();
    expect(
      resolveKeyboardStickyView(() => {
        throw new Error("module unavailable");
      }),
    ).toBeNull();
    // Default call inside Bun runtime degrades cleanly to null
    expect(resolveKeyboardStickyView()).toBeNull();
  });
});

describe("editor-canvas-protocol outline_batch and selection intent routing", () => {
  test("routes outline_batch messages with node operations to onOutlineBatch", () => {
    const received: Array<{
      readonly documentId: string;
      readonly operationCount: number;
      readonly firstKind: string;
    }> = [];

    const docId = asDocumentId("doc_outline_1");
    const nodeId = asOutlineNodeId("nod_alpha");

    const parsed = dispatchMobileCanvasToHostMessage(
      JSON.stringify({
        kind: "outline_batch",
        documentId: docId,
        operations: [
          {
            op: "update",
            nodeId,
            contentMarkdown: "Updated node keeping AdeThreadBinding",
          },
        ],
      }),
      {
        onOutlineBatch: ({ documentId, operations }) => {
          received.push({
            documentId,
            operationCount: operations.length,
            firstKind: operations[0]?.op ?? "",
          });
        },
      },
    );

    expect(parsed?.kind).toBe("outline_batch");
    expect(received).toEqual([
      {
        documentId: docId,
        operationCount: 1,
        firstKind: "update",
      },
    ]);
  });

  test("preserves dispatch_selection intent for highlight vs ask_agent vs omitted", () => {
    const dispatched: Array<{
      readonly documentId: string;
      readonly quote: string;
      readonly intent: string | undefined;
    }> = [];

    const handlers = {
      onDispatchSelection: (payload: {
        readonly documentId: string;
        readonly quote: string;
        readonly intent?: MobileSelectionIntent | undefined;
      }) => {
        dispatched.push({
          documentId: payload.documentId,
          quote: payload.quote,
          intent: payload.intent,
        });
      },
    };

    dispatchMobileCanvasToHostMessage(
      {
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Important excerpt",
        intent: "highlight",
      },
      handlers,
    );
    dispatchMobileCanvasToHostMessage(
      {
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Question excerpt",
        intent: "ask_agent",
      },
      handlers,
    );
    dispatchMobileCanvasToHostMessage(
      {
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Legacy excerpt",
        prefixContext: "Before ",
        suffixContext: " after",
      },
      handlers,
    );

    expect(dispatched).toEqual([
      { documentId: "doc_1", quote: "Important excerpt", intent: "highlight" },
      { documentId: "doc_1", quote: "Question excerpt", intent: "ask_agent" },
      { documentId: "doc_1", quote: "Legacy excerpt", intent: undefined },
    ]);
  });

  test("forwards prefixContext and suffixContext on dispatch_selection when present", () => {
    const received: Array<{
      readonly prefixContext?: string | undefined;
      readonly suffixContext?: string | undefined;
    }> = [];
    dispatchMobileCanvasToHostMessage(
      {
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "target",
        intent: "ask_agent",
        prefixContext: "Lead ",
        suffixContext: " trail",
      },
      {
        onDispatchSelection: (payload) => {
          received.push({
            prefixContext: payload.prefixContext,
            suffixContext: payload.suffixContext,
          });
        },
      },
    );
    expect(received).toEqual([{ prefixContext: "Lead ", suffixContext: " trail" }]);
  });
});

describe("resolveQuickViewVisibleForScroll hysteresis", () => {
  test("hides QuickView past 24px, keeps hysteresis band stable, re-shows <= 16px, and always hides in edit mode", () => {
    expect(QUICK_VIEW_HIDE_SCROLL_Y).toBe(24);
    expect(QUICK_VIEW_SHOW_SCROLL_Y).toBe(16);

    expect(resolveQuickViewVisibleForScroll(true, 0, "read")).toBe(true);
    expect(resolveQuickViewVisibleForScroll(true, 16, "read")).toBe(true);
    expect(resolveQuickViewVisibleForScroll(true, 20, "read")).toBe(true);
    expect(resolveQuickViewVisibleForScroll(true, 24, "read")).toBe(true);
    expect(resolveQuickViewVisibleForScroll(true, 25, "read")).toBe(false);
    expect(resolveQuickViewVisibleForScroll(false, 20, "read")).toBe(false);
    expect(resolveQuickViewVisibleForScroll(false, 17, "read")).toBe(false);
    expect(resolveQuickViewVisibleForScroll(false, 16, "read")).toBe(true);
    expect(resolveQuickViewVisibleForScroll(false, 0, "read")).toBe(true);
    expect(resolveQuickViewVisibleForScroll(true, 0, "edit")).toBe(false);
  });
});

describe("editor-canvas-protocol V2 find_matches, open_library_view, and structure-first toolbar", () => {
  test("routes find_matches and open_library_view bridge events cleanly", () => {
    const findEvents: Array<{ readonly current: number; readonly total: number }> = [];
    const libraryEvents: Array<{
      readonly viewId?: string | undefined;
      readonly spaceId?: string | undefined;
      readonly query?: string | undefined;
    }> = [];

    const findMsg = dispatchMobileCanvasToHostMessage(
      JSON.stringify({ kind: "find_matches", current: 3, total: 7 }),
      {
        onFindMatches: (payload) => findEvents.push(payload),
      },
    );
    expect(findMsg?.kind).toBe("find_matches");
    expect(findEvents).toEqual([{ current: 3, total: 7 }]);

    const libMsg = dispatchMobileCanvasToHostMessage(
      JSON.stringify({
        kind: "open_library_view",
        viewId: "documents",
        spaceId: "spc_research",
        query: "sync",
      }),
      {
        onOpenLibraryView: (payload) => libraryEvents.push(payload),
      },
    );
    expect(libMsg?.kind).toBe("open_library_view");
    expect(libraryEvents).toEqual([
      { viewId: "documents", spaceId: "spc_research", query: "sync" },
    ]);

    // Invalid negative match indices are rejected at the schema boundary
    expect(
      dispatchMobileCanvasToHostMessage(
        { kind: "find_matches", current: -1, total: 2 },
        { onFindMatches: (payload) => findEvents.push(payload) },
      ),
    ).toBeNull();
    expect(findEvents).toHaveLength(1);
  });

  test("resolves Notion Mobile + Bear structure-first toolbar order for Outline and Article modes", () => {
    const outlineSelection: MobileCanvasSelectionState = {
      activeMarks: [],
      activeBlock: "taskList",
      isOutline: true,
      canIndent: true,
      canOutdent: false,
      canMoveUp: false,
      canMoveDown: true,
      canUndo: true,
      canRedo: false,
      zoomBreadcrumb: [
        { id: "__root__", label: "Root" },
        { id: "nod_1", label: "Focus" },
      ],
      isDirty: false,
    };

    const outlineSpec = resolveEditorToolbarSpec("outline", outlineSelection, {
      formatMatrixOpen: true,
    });
    expect(outlineSpec.mode).toBe("outline");
    expect(outlineSpec.scrollableItems.map((i) => i.id)).toEqual([
      "outdent",
      "indent",
      "moveUp",
      "moveDown",
      "taskList",
      "zoomIn",
      "wikilink",
      "blockMenu",
      "formatMatrix",
    ]);
    expect(outlineSpec.dismissItem.id).toBe("dismissKeyboard");
    expect(outlineSpec.dismissItem.pinnedRight).toBe(true);
    expect(outlineSpec.scrollableItems.find((i) => i.id === "outdent")?.disabled).toBe(true);
    expect(outlineSpec.scrollableItems.find((i) => i.id === "indent")?.disabled).toBe(false);
    expect(outlineSpec.scrollableItems.find((i) => i.id === "moveUp")?.disabled).toBe(true);
    expect(outlineSpec.scrollableItems.find((i) => i.id === "moveDown")?.disabled).toBe(false);
    expect(outlineSpec.scrollableItems.find((i) => i.id === "zoomIn")?.active).toBe(true);
    expect(outlineSpec.scrollableItems.find((i) => i.id === "formatMatrix")?.active).toBe(true);

    const articleSelection: MobileCanvasSelectionState = {
      activeMarks: ["bold", "code"],
      activeBlock: "heading2",
      isOutline: false,
      canIndent: false,
      canOutdent: false,
      canMoveUp: false,
      canMoveDown: false,
      canUndo: true,
      canRedo: false,
      zoomBreadcrumb: [],
      isDirty: true,
    };

    const articleSpec = resolveEditorToolbarSpec("article", articleSelection, {
      formatMatrixOpen: false,
    });
    expect(articleSpec.mode).toBe("article");
    expect(articleSpec.scrollableItems.map((i) => i.id)).toEqual([
      "formatMatrix",
      "blockMenu",
      "wikilink",
      "heading",
      "taskList",
      "blockquote",
      "code",
      "bold",
      "italic",
    ]);
    expect(articleSpec.scrollableItems.find((i) => i.id === "formatMatrix")?.active).toBe(false);
    expect(articleSpec.scrollableItems.find((i) => i.id === "heading")?.active).toBe(true);
    expect(articleSpec.scrollableItems.find((i) => i.id === "heading")?.command).toBe("heading3");
    expect(articleSpec.scrollableItems.find((i) => i.id === "bold")?.active).toBe(true);
    expect(articleSpec.scrollableItems.find((i) => i.id === "code")?.active).toBe(true);

    for (const item of [...outlineSpec.items, ...articleSpec.items]) {
      expect(typeof lookupNestedKey(zhCN, item.labelKey)).toBe("string");
      expect(typeof lookupNestedKey(enUS, item.labelKey)).toBe("string");
    }
  });
});

describe("editor-canvas-protocol P0-1 Format Matrix IME suppression & bottom dock layout", () => {
  test("suppresses WebView IME, blurs, and dismisses keyboard on open; preserves blur on commands; restores IME on close/dismiss", () => {
    const events: string[] = [];
    const bridge: FormatMatrixCanvasBridge = {
      setImeSuppressed: (suppressed) => {
        events.push(`ime:${suppressed ? "suppressed" : "restored"}`);
      },
      execCommand: (command, payload) => {
        events.push(`cmd:${command}:${JSON.stringify(payload ?? null)}`);
      },
    };
    const dismissKeyboard = (): void => {
      events.push("keyboard:dismiss");
    };

    openFormatMatrixWithImeDismiss(bridge, dismissKeyboard);
    expect(events).toEqual(["ime:suppressed", "cmd:blur:null", "keyboard:dismiss"]);

    events.length = 0;
    execFormatMatrixCommand(bridge, "bold");
    execFormatMatrixCommand(bridge, "toggle_highlight", { color: "amber" });
    expect(events).toEqual([
      'cmd:bold:{"preserveBlur":true}',
      'cmd:toggle_highlight:{"color":"amber","preserveBlur":true}',
    ]);

    events.length = 0;
    closeFormatMatrixWithImeRestore(bridge);
    expect(events).toEqual(["ime:restored"]);

    events.length = 0;
    dismissEditorKeyboardAndMatrix(bridge, dismissKeyboard);
    expect(events).toEqual(["ime:restored", "cmd:blur:null", "keyboard:dismiss"]);
  });

  test("keeps edit toolbar lifted above keyboard during Gboard dismissal transition and docks matrix once keyboardHeight reaches 0", () => {
    // Transition frame: user tapped Aa while Gboard (320px) is animating down
    const dismissing = resolveEditBottomDockState({
      mode: "edit",
      findOpen: false,
      formatMatrixOpen: true,
      keyboardHeight: 320,
      insetBottom: 24,
      usesNativeSticky: true,
    });
    expect(dismissing).toEqual({
      canvasMarginBottom: 0,
      showFormatMatrix: false,
      toolbarUseSticky: true,
      toolbarFallbackMarginBottom: 0,
    });

    // Settled frame: keyboard dismissed (height === 0), matrix renders flush beneath toolbar
    const matrixOpenSettled = resolveEditBottomDockState({
      mode: "edit",
      findOpen: false,
      formatMatrixOpen: true,
      keyboardHeight: 0,
      insetBottom: 24,
      usesNativeSticky: true,
    });
    expect(matrixOpenSettled).toEqual({
      canvasMarginBottom: 0,
      showFormatMatrix: true,
      toolbarUseSticky: false,
      toolbarFallbackMarginBottom: 0,
    });

    // Fallback non-sticky host keeps toolbar marginBottom lifted while keyboardHeight > 0
    const fallbackDismissing = resolveEditBottomDockState({
      mode: "edit",
      findOpen: false,
      formatMatrixOpen: true,
      keyboardHeight: 300,
      insetBottom: 20,
      usesNativeSticky: false,
    });
    expect(fallbackDismissing).toEqual({
      canvasMarginBottom: 0,
      showFormatMatrix: false,
      toolbarUseSticky: false,
      toolbarFallbackMarginBottom: 280,
    });
  });
});

describe("edit dock occlusion ownership (native flow vs canvas keyboard inset)", () => {
  test("never reserves the dock inside native edit flow because the canvas owns the inset", () => {
    // Regression: `set_keyboard_inset` already tells the WebView the whole bottom occlusion
    // (`keyboard + toolbar`, or the 260dp matrix deck), and the canvas calibrates the caret
    // against `window.innerHeight - insetPx - 28`. Reserving the same dock a second time with a
    // native `marginBottom` shrinks `window.innerHeight` below the inset and scrolls the caret off
    // the top of the WebView, so edit mode must never reserve it in native flow.
    for (const usesNativeSticky of [true, false]) {
      for (const keyboardHeight of [0, 320, 336]) {
        for (const formatMatrixOpen of [true, false]) {
          for (const insetBottom of [0, 24, 34]) {
            const state = resolveEditBottomDockState({
              mode: "edit",
              findOpen: false,
              formatMatrixOpen,
              keyboardHeight,
              insetBottom,
              usesNativeSticky,
            });
            expect(state.canvasMarginBottom).toBe(0);
          }
        }
      }
    }
  });

  test("keeps the native lift only for the read-mode find bar, which sends no canvas inset", () => {
    const readFind = resolveEditBottomDockState({
      mode: "read",
      findOpen: true,
      formatMatrixOpen: false,
      keyboardHeight: 336,
      insetBottom: 34,
      usesNativeSticky: true,
    });
    expect(readFind.canvasMarginBottom).toBe(302);

    const readFindClosedKeyboard = resolveEditBottomDockState({
      mode: "read",
      findOpen: true,
      formatMatrixOpen: false,
      keyboardHeight: 0,
      insetBottom: 34,
      usesNativeSticky: true,
    });
    expect(readFindClosedKeyboard.canvasMarginBottom).toBe(0);

    const readWithoutFind = resolveEditBottomDockState({
      mode: "read",
      findOpen: false,
      formatMatrixOpen: false,
      keyboardHeight: 336,
      insetBottom: 34,
      usesNativeSticky: true,
    });
    expect(readWithoutFind.canvasMarginBottom).toBe(0);
  });
});

describe("document-inspector-helpers task ring, stats bento, find counter & hideSameTag", () => {
  test("counts checklist tasks in Markdown while ignoring fenced code blocks", () => {
    const md = [
      "# Sprint Plan",
      "- [x] Ship bridge protocol",
      "- [ ] Build Bear format matrix",
      "  * [X] Verify Android touch targets",
      "> - [ ] Quoted follow-up task",
      "```markdown",
      "- [ ] Example task inside code block must be ignored",
      "```",
      "~~~",
      "- [x] Tilde fence task must also be ignored",
      "~~~",
      "1. [ ] Ordered checklist task",
    ].join("\n");

    const counts = countDocumentChecklistTasks({ kind: "article", contentMarkdown: md });
    expect(counts).toEqual({
      completed: 2,
      total: 5,
      remaining: 3,
      progress: 0.4,
    });
  });

  test("counts outline checklist tasks excluding deleted and non-task nodes", () => {
    const makeOutlineNode = (
      id: string,
      checked: boolean | null,
      deletedAt: string | null = null,
    ): OutlineNode => ({
      id: asOutlineNodeId(id),
      documentId: asDocumentId("doc_out_1"),
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: `Task ${id}`,
      contentText: `Task ${id}`,
      checked,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: "2026-12-08T08:00:00.000Z",
      updatedAt: "2026-12-08T08:00:00.000Z",
      deletedAt,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    });

    const counts = countDocumentChecklistTasks({
      kind: "outline",
      contentMarkdown: "",
      outlineNodes: [
        makeOutlineNode("nod_1", true),
        makeOutlineNode("nod_2", false),
        makeOutlineNode("nod_3", null),
        makeOutlineNode("nod_4", false, "2026-12-08T09:00:00.000Z"),
      ],
    });
    expect(counts).toEqual({
      completed: 1,
      total: 2,
      remaining: 1,
      progress: 0.5,
    });
  });

  test("filters related documents by hideSameTag case-insensitively and strips leading #", () => {
    const makeHit = (id: string, tags: readonly string[]): RelatedDocumentHit => ({
      documentId: asDocumentId(id),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: `Doc ${id}`,
      excerpt: "Excerpt",
      tags,
      similarity: 0.82,
      updatedAt: "2026-12-08T08:00:00.000Z",
    });

    const hits = [
      makeHit("doc_same_case", ["Research", "ai"]),
      makeHit("doc_same_hash", ["#mobile"]),
      makeHit("doc_cross_topic", ["design", "typography"]),
      makeHit("doc_untagged", []),
    ];

    expect(filterRelatedByHideSameTag(hits, ["research", "Mobile"], false)).toHaveLength(4);
    expect(
      filterRelatedByHideSameTag(hits, ["#Research", "Mobile"], true).map((h) => h.documentId),
    ).toEqual([asDocumentId("doc_cross_topic"), asDocumentId("doc_untagged")]);
    expect(filterRelatedByHideSameTag(hits, [], true)).toHaveLength(4);
  });

  test("computes CJK-aware inspector reading stats and formats in-note find counter", () => {
    const stats = computeDocumentInspectorStats({
      kind: "article",
      contentMarkdown: "墨枢笔记 Inkade sync engine\n- [x] Done\n- [ ] Todo",
    });
    expect(stats.wordCount).toBeGreaterThanOrEqual(8);
    expect(stats.charCount).toBeGreaterThan(20);
    expect(stats.readingMinutes).toBe(1);
    expect(stats.completedTasks).toBe(1);
    expect(stats.totalTasks).toBe(2);
    expect(stats.remainingTasks).toBe(1);

    expect(formatInNoteFindCounter("   ", 0, 0, "No matches")).toEqual({
      kind: "empty",
      text: "",
    });
    expect(formatInNoteFindCounter("inkade", 0, 0, "No matches")).toEqual({
      kind: "no_matches",
      text: "No matches",
    });
    expect(formatInNoteFindCounter("inkade", 3, 7, "No matches")).toEqual({
      kind: "matches",
      text: "3/7",
    });
    expect(formatInNoteFindCounter("inkade", 0, 4, "No matches")).toEqual({
      kind: "matches",
      text: "1/4",
    });

    expect(formatInspectorCount(1250, "en-US")).toBe("1,250");
    expect(formatInspectorCount(-5, "en-US")).toBe("0");
    expect(formatInspectorCount(Number.NaN, "en-US")).toBe("0");
  });
});

describe("editor-canvas-protocol read selection, tap-to-edit & keyboard inset bridge APIs", () => {
  type ReadSelectionMessage = Extract<
    MobileCanvasToHostMessage,
    { readonly kind: "read_selection_change" }
  >;
  type RequestEditModeMessage = Extract<
    MobileCanvasToHostMessage,
    { readonly kind: "request_edit_mode" }
  >;

  function createRecordingHandle() {
    const sent: MobileHostToCanvasMessage[] = [];
    const handle = createCanvasHandle(
      (message) => sent.push(message),
      () => Promise.resolve(true),
    );
    return { handle, sent };
  }

  test("setKeyboardInset forwards the exact inset, including 0, through the token-bearing injector", () => {
    const { handle, sent } = createRecordingHandle();

    handle.setKeyboardInset(0);
    handle.setKeyboardInset(312.5);
    handle.setKeyboardInset(1200);

    expect(sent).toEqual([
      { kind: "set_keyboard_inset", insetPx: 0 },
      { kind: "set_keyboard_inset", insetPx: 312.5 },
      { kind: "set_keyboard_inset", insetPx: 1200 },
    ]);

    const zeroInsetMessage = sent[0];
    if (!zeroInsetMessage) throw new Error("expected a set_keyboard_inset message");
    const sessionToken = "session_token_1234567890";
    const script = buildInjectHostMessageScript(zeroInsetMessage, { sessionToken });
    expect(script).toContain(
      `window.__INKADE_MOBILE_CANVAS_RECEIVE__(msg,"${sessionToken}")`,
    );
    expect(script).toContain(`"__inkade_mobile_bridge_token":"${sessionToken}"`);
    expect(script).toContain('"kind":"set_keyboard_inset"');
    expect(script).toContain('"insetPx":0');
  });

  test("clearSelection sends only clear_selection and never touches mode or IME", () => {
    const { handle, sent } = createRecordingHandle();

    handle.clearSelection();

    expect(sent).toEqual([{ kind: "clear_selection" }]);
  });

  test("routes read_selection_change and request_edit_mode to typed host handlers", () => {
    const selections: ReadSelectionMessage[] = [];
    const editRequests: RequestEditModeMessage[] = [];
    const handlers = {
      onReadSelectionChange: (payload: ReadSelectionMessage) => selections.push(payload),
      onRequestEditMode: (payload: RequestEditModeMessage) => editRequests.push(payload),
    };

    const activeMessage: ReadSelectionMessage = {
      kind: "read_selection_change",
      documentId: "doc_1",
      active: true,
      quote: "Bear-style selection",
      prefixContext: "Lead ",
      suffixContext: " trail",
      rect: { top: 120.5, left: 16, width: 240, height: 22 },
    };
    const parsedActive = dispatchMobileCanvasToHostMessage(
      JSON.stringify(activeMessage),
      handlers,
    );
    expect(parsedActive?.kind).toBe("read_selection_change");
    expect(selections).toEqual([activeMessage]);

    const inactiveMessage: ReadSelectionMessage = {
      kind: "read_selection_change",
      documentId: "doc_1",
      active: false,
    };
    dispatchMobileCanvasToHostMessage(inactiveMessage, handlers);
    expect(selections).toEqual([activeMessage, inactiveMessage]);

    const editMessage: RequestEditModeMessage = {
      kind: "request_edit_mode",
      documentId: "doc_1",
    };
    const parsedEdit = dispatchMobileCanvasToHostMessage(editMessage, handlers);
    expect(parsedEdit?.kind).toBe("request_edit_mode");
    expect(editRequests).toEqual([editMessage]);
  });

  test("ignores malformed read_selection_change and request_edit_mode payloads without firing handlers", () => {
    const selections: ReadSelectionMessage[] = [];
    const editRequests: RequestEditModeMessage[] = [];
    const handlers = {
      onReadSelectionChange: (payload: ReadSelectionMessage) => selections.push(payload),
      onRequestEditMode: (payload: RequestEditModeMessage) => editRequests.push(payload),
    };

    const malformedReads: readonly unknown[] = [
      JSON.stringify({ kind: "read_selection_change", active: true, quote: "Missing doc id" }),
      JSON.stringify({ kind: "read_selection_change", documentId: "doc_1", active: "true" }),
      JSON.stringify({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: 1, left: 2, height: 4 },
      }),
      {
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: Number.NaN, left: 2, width: 3, height: 4 },
      },
      {
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: 1, left: 2, width: -3, height: 4 },
      },
      {
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        quote: "q".repeat(4001),
      },
      { kind: "request_edit_mode" },
      { kind: "request_edit_mode", documentId: "" },
      { kind: "request_edit_mode", documentId: 42 },
    ];

    for (const raw of malformedReads) {
      expect(dispatchMobileCanvasToHostMessage(raw, handlers)).toBeNull();
    }
    expect(selections).toHaveLength(0);
    expect(editRequests).toHaveLength(0);
  });

  test("optional read-selection and edit-mode host handlers may be absent without throwing", () => {
    const readMessage: ReadSelectionMessage = {
      kind: "read_selection_change",
      documentId: "doc_1",
      active: false,
    };
    const editMessage: RequestEditModeMessage = {
      kind: "request_edit_mode",
      documentId: "doc_1",
    };

    expect(() => dispatchMobileCanvasToHostMessage(readMessage, {})).not.toThrow();
    expect(() => dispatchMobileCanvasToHostMessage(editMessage, {})).not.toThrow();
    expect(dispatchMobileCanvasToHostMessage(readMessage, {})?.kind).toBe(
      "read_selection_change",
    );
    expect(dispatchMobileCanvasToHostMessage(editMessage, {})?.kind).toBe("request_edit_mode");
  });
});
