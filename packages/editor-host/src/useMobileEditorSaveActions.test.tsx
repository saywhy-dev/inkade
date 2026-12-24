import "./test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import {
  MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH,
  registerMobileCanvasMessageSink,
  type MobileCanvasToHostMessage,
} from "@inkade/core/pure";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type React from "react";
import { act } from "react";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { renderWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";
import { createDirtySaveGuard } from "./mobile-editor-guards.ts";
import {
  useMobileEditorSaveActions,
  type MobileSaveDeliveryReport,
} from "./useMobileEditorSaveActions.ts";
import type { MobileEditorLatestSnapshot } from "./useMobileEditorSelectionActions.ts";

function createHarnessParams(flushedMarkdown: string) {
  const guard = createDirtySaveGuard();
  guard.syncClean("doc_article", 4, "");
  guard.markDirty();
  guard.recordDraft(flushedMarkdown);
  const dirtyStates: Array<{ documentId: string; dirty: boolean }> = [];
  const deliveryReports: MobileSaveDeliveryReport[] = [];
  const latestRef: React.RefObject<MobileEditorLatestSnapshot> = {
    current: {
      state: {
        documentId: "doc_article",
        title: "Article",
        documentKind: "article",
        markdown: flushedMarkdown,
        version: 4,
        sourceUrl: null,
        mode: "edit",
        bindings: [],
        comments: [],
        outlineNodes: undefined,
        hasReceivedDocument: true,
      },
      focusRootId: null,
      isDirty: true,
      t: (key: string) => key,
    },
  };
  const articleEditorRef: React.RefObject<ArticleEditorHandle | null> = {
    current: {
      focusStart: () => {},
      focusEnd: () => {},
      flushMarkdown: () => flushedMarkdown,
      hasPendingChanges: () => true,
      getMode: () => "rich",
      setMode: () => {},
      toggleToolbar: () => {},
      replaceRangeWithWikilink: () => {},
      executeCommand: () => false,
      getSelectionState: (isDirty = false) => ({
        activeMarks: [],
        activeBlock: "paragraph",
        isOutline: false,
        canIndent: false,
        canOutdent: false,
        canMoveUp: false,
        canMoveDown: false,
        canUndo: false,
        canRedo: false,
        zoomBreadcrumb: [],
        isDirty,
      }),
      getSelectionRange: () => null,
      setSelectionRange: () => false,
      detectActiveTrigger: () => null,
      insertAtTrigger: () => false,
      setFindQuery: () => ({ current: 0, total: 0 }),
      stepFindMatch: () => ({ current: 0, total: 0 }),
      clearFind: () => {},
      setImeSuppressed: () => {},
      subscribeSelectionChange: () => () => {},
    },
  };
  const params = {
    latestRef,
    articleEditorRef,
    dirtySaveGuardRef: { current: guard } as React.RefObject<ReturnType<typeof createDirtySaveGuard>>,
    latestMarkdownRef: { current: flushedMarkdown } as React.RefObject<string>,
    localOutlineNodesRef: { current: [] } as React.RefObject<readonly OutlineNode[]>,
    setLiveMarkdown: (() => undefined) as React.Dispatch<React.SetStateAction<string>>,
    setLocalOutlineNodes: (() => undefined) as React.Dispatch<
      React.SetStateAction<readonly OutlineNode[]>
    >,
    setFocusRootId: (() => undefined) as React.Dispatch<React.SetStateAction<OutlineNodeId | null>>,
    emitDirtyState: (documentId: string, dirty: boolean) => {
      dirtyStates.push({ documentId, dirty });
    },
    scheduleSelectionAndTriggerEmit: () => undefined,
    reportSaveDelivery: (report: MobileSaveDeliveryReport) => {
      deliveryReports.push(report);
    },
  };
  return { params, guard, dirtyStates, deliveryReports };
}

describe("useMobileEditorSaveActions delivery guard", () => {
  let harness: EditorHostDomHarness;

  beforeEach(() => {
    harness = installEditorHostDomHarness();
  });

  afterEach(() => {
    registerMobileCanvasMessageSink(null);
    harness.cleanup();
  });

  test("a markdown payload above the 5 MiB bridge ceiling keeps the document dirty and never posts a save", async () => {
    const posted: MobileCanvasToHostMessage[] = [];
    registerMobileCanvasMessageSink({
      postMessage: (payload) => posted.push(JSON.parse(payload) as MobileCanvasToHostMessage),
    });
    const oversized = "a".repeat(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH + 1);
    const { params, guard, dirtyStates, deliveryReports } = createHarnessParams(oversized);
    const handle: { current: ReturnType<typeof useMobileEditorSaveActions> | null } = { current: null };
    function Probe(): null {
      handle.current = useMobileEditorSaveActions(params);
      return null;
    }
    const rendered = await renderWithInkadeI18n(<Probe />);

    await act(async () => {
      handle.current!.flushImmediately();
      await Promise.resolve();
    });

    expect(posted.some((message) => message.kind === "save_markdown")).toBe(false);
    expect(dirtyStates.at(-1)).toEqual({ documentId: "doc_article", dirty: true });
    expect(deliveryReports.at(-1)).toEqual({ documentId: "doc_article", failure: "payload_too_large" });
    expect(guard.isDirty()).toBe(true);

    await rendered.unmount();
  });

  test("a rejected host sink keeps the document dirty instead of reporting a successful save", async () => {
    registerMobileCanvasMessageSink({
      postMessage: () => {
        throw new Error("host bridge torn down");
      },
    });
    const { params, guard, dirtyStates, deliveryReports } = createHarnessParams("Fresh body");
    const handle: { current: ReturnType<typeof useMobileEditorSaveActions> | null } = { current: null };
    function Probe(): null {
      handle.current = useMobileEditorSaveActions(params);
      return null;
    }
    const rendered = await renderWithInkadeI18n(<Probe />);

    await act(async () => {
      handle.current!.flushImmediately();
      await Promise.resolve();
    });

    expect(dirtyStates.at(-1)).toEqual({ documentId: "doc_article", dirty: true });
    expect(deliveryReports.at(-1)).toEqual({ documentId: "doc_article", failure: "delivery_failed" });
    expect(guard.isDirty()).toBe(true);

    await rendered.unmount();
  });

  test("a delivered save posts once and clears the dirty state", async () => {
    const posted: MobileCanvasToHostMessage[] = [];
    registerMobileCanvasMessageSink({
      postMessage: (payload) => posted.push(JSON.parse(payload) as MobileCanvasToHostMessage),
    });
    const { params, guard, dirtyStates, deliveryReports } = createHarnessParams("Saved body");
    const handle: { current: ReturnType<typeof useMobileEditorSaveActions> | null } = { current: null };
    function Probe(): null {
      handle.current = useMobileEditorSaveActions(params);
      return null;
    }
    const rendered = await renderWithInkadeI18n(<Probe />);

    await act(async () => {
      handle.current!.flushImmediately();
      await Promise.resolve();
    });

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      kind: "save_markdown",
      documentId: asDocumentId("doc_article"),
      markdown: "Saved body",
      expectedVersion: 4,
    });
    expect(dirtyStates.at(-1)).toEqual({ documentId: "doc_article", dirty: false });
    expect(deliveryReports.at(-1)).toEqual({ documentId: "doc_article", failure: null });
    expect(guard.isDirty()).toBe(false);

    await rendered.unmount();
  });

  test("an explicit editor save above the ceiling does not sync-clean the guard", async () => {
    const posted: MobileCanvasToHostMessage[] = [];
    registerMobileCanvasMessageSink({
      postMessage: (payload) => posted.push(JSON.parse(payload) as MobileCanvasToHostMessage),
    });
    const { params, guard, dirtyStates, deliveryReports } = createHarnessParams("Body");
    const handle: { current: ReturnType<typeof useMobileEditorSaveActions> | null } = { current: null };
    function Probe(): null {
      handle.current = useMobileEditorSaveActions(params);
      return null;
    }
    const rendered = await renderWithInkadeI18n(<Probe />);

    const oversized = "b".repeat(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH + 1);
    await act(async () => {
      handle.current!.handleArticleSave(oversized, 9);
      await Promise.resolve();
    });

    expect(posted).toHaveLength(0);
    expect(guard.isDirty()).toBe(true);
    expect(dirtyStates.at(-1)).toEqual({ documentId: "doc_article", dirty: true });
    expect(deliveryReports.at(-1)?.failure).toBe("payload_too_large");

    await rendered.unmount();
  });

  test("outline batch mutations return distinguishable applied / version_mismatch / delivery_failed statuses", async () => {
    const posted: MobileCanvasToHostMessage[] = [];
    let failDelivery = false;
    registerMobileCanvasMessageSink({
      postMessage: (payload) => {
        if (failDelivery) throw new Error("bridge unavailable");
        posted.push(JSON.parse(payload) as MobileCanvasToHostMessage);
      },
    });
    const { params, deliveryReports } = createHarnessParams("Body");
    const outlineNode: OutlineNode = {
      id: asOutlineNodeId("nod_save_1"),
      documentId: asDocumentId("doc_article"),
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
    params.latestRef.current = {
      ...params.latestRef.current,
      state: {
        ...params.latestRef.current.state,
        documentKind: "outline",
        version: 4,
        outlineNodes: [outlineNode],
      },
    };
    params.localOutlineNodesRef.current = [outlineNode];
    const handle: { current: ReturnType<typeof useMobileEditorSaveActions> | null } = { current: null };
    function Probe(): null {
      handle.current = useMobileEditorSaveActions(params);
      return null;
    }
    const rendered = await renderWithInkadeI18n(<Probe />);
    const operations = [
      {
        op: "update" as const,
        nodeId: outlineNode.id,
        contentMarkdown: "Updated item",
      },
    ];

    const mismatch = await handle.current!.handleOutlineBatchMutate(operations, {
      expectedVersion: 3,
    });
    expect(mismatch && mismatch.status).toBe("version_mismatch");
    expect(posted).toHaveLength(0);

    const applied = await handle.current!.handleOutlineBatchMutate(operations, {
      expectedVersion: 4,
    });
    expect(applied && applied.status).toBe("applied");
    expect(posted.some((m) => m.kind === "outline_batch")).toBe(true);

    failDelivery = true;
    const failed = await handle.current!.handleOutlineBatchMutate(
      [{ ...operations[0]!, contentMarkdown: "Second update" }],
      { expectedVersion: 4 },
    );
    expect(failed && failed.status).toBe("delivery_failed");
    expect(deliveryReports.at(-1)?.failure).toBe("delivery_failed");

    await rendered.unmount();
  });
});
