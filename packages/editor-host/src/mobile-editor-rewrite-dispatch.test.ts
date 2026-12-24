import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { parseMobileHostMessage, type MobileCanvasToHostMessage } from "@inkade/core/pure";
import { installEditorHostDomHarness, type EditorHostDomHarness } from "./test-utils/dom-harness.ts";
import { createMobileFindController } from "./mobile-editor-find.ts";
import { createDirtySaveGuard, createScrollDirectionTracker } from "./mobile-editor-guards.ts";
import {
  dispatchMobileHostMessage,
  type HostMessageDispatchContext,
} from "./mobile-editor-host-dispatch.ts";
import type { MobileOutlineBatchMutateResult } from "./useMobileEditorSaveActions.ts";
import type { MobileCanvasDocumentState } from "./bridge-contract.ts";

let harness: EditorHostDomHarness | null = null;

afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function createOutlineNode(): OutlineNode {
  const documentId = asDocumentId("doc_outline_rw");
  return {
    id: asOutlineNodeId("nod_dispatch_1"),
    documentId,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Original item",
    contentText: "Original item",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    deletedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

function createOutlineDispatchContext(
  node: OutlineNode,
  status: "version_mismatch" | "delivery_failed" | "applied",
): { readonly ctx: HostMessageDispatchContext; readonly mutateCalls: number[] } {
  const mutateCalls: number[] = [];
  const state: MobileCanvasDocumentState = {
    documentId: "doc_outline_rw",
    title: "Outline",
    documentKind: "outline",
    markdown: "- Original item",
    version: 3,
    sourceUrl: null,
    mode: "edit",
    bindings: [],
    comments: [],
    outlineNodes: undefined,
    hasReceivedDocument: true,
  };
  const result: MobileOutlineBatchMutateResult = {
    status,
    documentId: asDocumentId("doc_outline_rw"),
    tempIdMap: {},
    created: [],
    updated: [],
    moved: [],
    deletedIds: [],
    nodes: [node],
  };
  const ctx: HostMessageDispatchContext = {
    state,
    focusRootId: null,
    canvasRoot: null,
    articleHandle: null,
    outlineHandle: null,
    dirtySaveGuard: createDirtySaveGuard(),
    scrollTracker: createScrollDirectionTracker(),
    findController: createMobileFindController(),
    activeTrigger: null,
    localOutlineNodes: [node],
    latestMarkdown: state.markdown,
    setLocalOutlineNodes: () => undefined,
    setLatestMarkdown: () => undefined,
    setLastDirtyEmitted: () => undefined,
    setTheme: () => undefined,
    setFocusRootId: () => undefined,
    setIsDirty: () => undefined,
    setLiveMarkdown: () => undefined,
    setState: () => undefined,
    flushImmediately: () => undefined,
    handleArticleSave: () => true,
    handleOutlineBatchMutate: (operations) => {
      mutateCalls.push(operations.length);
      return Promise.resolve(result);
    },
    scheduleScrollAnchorRestore: () => undefined,
    resetTransientBridgeCursors: () => undefined,
    clearActiveTrigger: () => undefined,
    handleFocusRootChange: () => undefined,
    scheduleSelectionAndTriggerEmit: () => undefined,
    imeSuppressed: false,
    setImeSuppressed: () => undefined,
    getLastArticleSelection: () => null,
    setLastArticleSelection: () => undefined,
    setKeyboardInset: () => 0,
    clearCanvasSelection: () => undefined,
  };
  return { ctx, mutateCalls };
}

describe("apply_rewrite parse->dispatch integration", () => {
  test("preserves explicit expectedVersion and maps outline version_mismatch / delivery_failed precisely", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage: (raw: string) => {
        posted.push(JSON.parse(raw) as MobileCanvasToHostMessage);
      },
    };
    const node = createOutlineNode();

    const versionMismatchMsg = parseMobileHostMessage(
      JSON.stringify({
        kind: "apply_rewrite",
        documentId: "doc_outline_rw",
        originalText: "Original",
        rewrittenText: "Updated",
        expectedVersion: 3,
        requestId: "req_outline_version_race",
      }),
    );
    expect(versionMismatchMsg?.kind).toBe("apply_rewrite");
    if (versionMismatchMsg?.kind !== "apply_rewrite") throw new Error("expected apply_rewrite");
    const mismatchCtx = createOutlineDispatchContext(node, "version_mismatch");
    dispatchMobileHostMessage(versionMismatchMsg, mismatchCtx.ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(mismatchCtx.mutateCalls).toEqual([1]);
    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_outline_version_race" &&
          m.applied === false &&
          m.error === "VERSION_MISMATCH",
      ),
    ).toBe(true);

    const deliveryFailedMsg = parseMobileHostMessage(
      JSON.stringify({
        kind: "apply_rewrite",
        documentId: "doc_outline_rw",
        originalText: "Original",
        rewrittenText: "Updated",
        requestId: "req_outline_delivery_fail",
      }),
    );
    if (deliveryFailedMsg?.kind !== "apply_rewrite") throw new Error("expected apply_rewrite");
    const deliveryCtx = createOutlineDispatchContext(node, "delivery_failed");
    dispatchMobileHostMessage(deliveryFailedMsg, deliveryCtx.ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_outline_delivery_fail" &&
          m.applied === false &&
          m.error === "DELIVERY_FAILED",
      ),
    ).toBe(true);

    const staleExplicit = parseMobileHostMessage(
      JSON.stringify({
        kind: "apply_rewrite",
        documentId: "doc_outline_rw",
        originalText: "Original",
        rewrittenText: "Updated",
        expectedVersion: 2,
        requestId: "req_outline_explicit_stale",
      }),
    );
    if (staleExplicit?.kind !== "apply_rewrite") throw new Error("expected apply_rewrite");
    const staleCtx = createOutlineDispatchContext(node, "applied");
    dispatchMobileHostMessage(staleExplicit, staleCtx.ctx);
    await Promise.resolve();
    expect(staleCtx.mutateCalls).toEqual([]);
    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_outline_explicit_stale" &&
          m.applied === false &&
          m.error === "VERSION_MISMATCH",
      ),
    ).toBe(true);
  });
});
