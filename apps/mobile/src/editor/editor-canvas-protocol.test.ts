import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import {
  QUICK_VIEW_HIDE_SCROLL_Y,
  QUICK_VIEW_SHOW_SCROLL_Y,
  resolveQuickViewVisibleForScroll,
} from "./editor-canvas-mappers.ts";
import { dispatchMobileCanvasToHostMessage } from "./editor-canvas-protocol.ts";
import {
  isValidKeyboardStickyComponent,
  resolveKeyboardStickyView,
} from "./keyboard-sticky-adapter.ts";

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
        readonly intent?: "highlight" | "ask_agent" | undefined;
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
      },
      handlers,
    );

    expect(dispatched).toEqual([
      { documentId: "doc_1", quote: "Important excerpt", intent: "highlight" },
      { documentId: "doc_1", quote: "Question excerpt", intent: "ask_agent" },
      { documentId: "doc_1", quote: "Legacy excerpt", intent: undefined },
    ]);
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
