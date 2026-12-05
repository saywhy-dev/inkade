import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type BatchOutlineNodesResult,
  type BatchRollbackResult,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import {
  createInkadeClient,
  inkadeQueryKeys,
  OutlineBatchChunkError,
} from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider, toastManager } from "@inkade/ui";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const win = dom.window;
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "HTMLIFrameElement",
    "SVGElement",
    "KeyboardEvent",
    "MouseEvent",
    "Event",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) {
    prev[k] = (globalThis as Record<string, unknown>)[k];
  }
  const matchMediaStub = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  Object.defineProperty(win, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMediaStub,
  });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    SVGElement: win.SVGElement,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    Event: win.Event,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: matchMediaStub,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  if (typeof win.Range !== "undefined") {
    const emptyRect: DOMRect = {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      toJSON: () => ({}),
    };
    win.Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as unknown as DOMRectList;
    win.Range.prototype.getBoundingClientRect = () => emptyRect;
  }

  return {
    dom,
    cleanup: () => {
      for (const k of keys) {
        (globalThis as Record<string, unknown>)[k] = prev[k];
      }
      dom.window.close();
    },
  };
}

function makeOutlineDoc(id = "doc_out_1"): DocumentRecord {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "outline",
    title: "Outline Doc",
    slug: "outline-doc",
    dailyDate: null,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: [],
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeNode(id: string, docId: string, contentMarkdown: string, orderKey = "a0"): OutlineNode {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId(docId),
    parentNodeId: null,
    orderKey,
    contentMarkdown,
    contentText: contentMarkdown,
    noteMarkdown: "",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

const DEFAULT_TYPOGRAPHY: ReaderTypographyPrefs = {
  fontFamily: "sans",
  fontSize: "base",
  measure: "72ch",
  paper: "default",
};

describe("OutlineBatchChunkError partial commit recovery", () => {
  it("merges committed partialResult nodes into query cache and returns tempIdMap without invalidating uncommitted edits", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const toastCalls: Array<{ title?: unknown; type?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title, type: opts.type });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      const primaryDoc = makeOutlineDoc("doc_out_primary");
      const splitDoc = makeOutlineDoc("doc_out_split");
      const initialPrimaryNode = makeNode("node_existing", primaryDoc.id, "Existing", "a0");
      const committedPrimaryNode = makeNode("node_real_1", primaryDoc.id, "Chunk 1 item", "a1");
      const committedSplitNode = makeNode("node_split_real_1", splitDoc.id, "Split Chunk 1", "a1");

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(primaryDoc.id), [initialPrimaryNode]);
      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDoc.id), []);

      let batchMode: "partial" | "zero" = "partial";
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.outlineNodes.batch = (input) => {
        if (batchMode === "zero") {
          return Promise.reject(
            new OutlineBatchChunkError("Chunk 1/2 failed", {
              cause: new Error("500"),
              failedChunkIndex: 0,
              totalChunks: 2,
              operationCount: 500,
              partialResult: {
                documentId: null,
                tempIdMap: {},
                created: [],
                updated: [],
                moved: [],
                deletedIds: [],
                nodes: [],
              },
            }),
          );
        }
        const targetId = input.documentId ?? primaryDoc.id;
        const isSplit = targetId === splitDoc.id;
        const committedNode = isSplit ? committedSplitNode : committedPrimaryNode;
        const tempKey = isSplit ? "temp_pm_split_1" : "temp_pm_1";
        return Promise.reject(
          new OutlineBatchChunkError("Chunk 2/2 failed", {
            cause: new Error("500"),
            failedChunkIndex: 1,
            totalChunks: 2,
            operationCount: 500,
            partialResult: {
              documentId: targetId,
              tempIdMap: { [tempKey]: committedNode.id },
              created: [committedNode],
              updated: [],
              moved: [],
              deletedIds: [],
              nodes: isSplit ? [committedNode] : [initialPrimaryNode, committedNode],
            },
          }),
        );
      };

      let api: {
        runPrimary: (ops: readonly OutlineBatchOperation[]) => Promise<BatchOutlineNodesResult | void>;
        runSplit: (ops: readonly OutlineBatchOperation[]) => Promise<BatchOutlineNodesResult | void>;
      } | null = null;

      function Harness() {
        const { t } = useInkadeTranslation();
        const latestDraftRef = useRef("");
        const primaryContentRef = useRef<HTMLDivElement | null>(null);
        const [, setHasConflict] = useState(false);
        const [, setConflictServerDoc] = useState<DocumentRecord | null>(null);
        const [, setIsDirty] = useState(false);
        const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
        const [, setShowAgentDiff] = useState(false);
        const [, setUndoBatchConflict] = useState<null>(null);

        const mutations = useDocumentDetailMutations({
          t,
          documentId: primaryDoc.id,
          doc: primaryDoc,
          today: "2026-12-01",
          spaces: [],
          splitDocId: splitDoc.id,
          effectiveTheme: "light",
          typographyPrefs: DEFAULT_TYPOGRAPHY,
          latestDraftRef,
          primaryContentRef,
          setHasConflict,
          setConflictServerDoc,
          setIsDirty,
          setAutosaveStatus,
          setShowAgentDiff,
          setUndoBatchConflict: setUndoBatchConflict as never,
        });

        api = {
          runPrimary: mutations.handlePrimaryOutlineBatch,
          runSplit: mutations.handleSplitOutlineBatch,
        };
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      const primaryRes = await api!.runPrimary([]);
      expect(primaryRes).toBeDefined();
      expect(primaryRes?.tempIdMap).toEqual({ temp_pm_1: asOutlineNodeId("node_real_1") });
      expect(queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(primaryDoc.id))).toEqual([
        initialPrimaryNode,
        committedPrimaryNode,
      ]);
      expect(queryClient.getQueryState(inkadeQueryKeys.outlineNodes(primaryDoc.id))?.isInvalidated).toBe(
        false,
      );
      expect(String(toastCalls[0]?.title)).toContain("partially saved");

      const splitRes = await api!.runSplit([]);
      expect(splitRes?.tempIdMap).toEqual({
        temp_pm_split_1: asOutlineNodeId("node_split_real_1"),
      });
      expect(queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(splitDoc.id))).toEqual([
        committedSplitNode,
      ]);

      // When failedChunkIndex === 0 (nothing committed), existing cache must NOT be overwritten with []
      batchMode = "zero";
      toastCalls.length = 0;
      const zeroRes = await api!.runPrimary([]);
      expect(zeroRes).toBeUndefined();
      expect(queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(primaryDoc.id))).toEqual([
        initialPrimaryNode,
        committedPrimaryNode,
      ]);
      expect(String(toastCalls[0]?.title)).toContain("Failed to save outline changes");
    } finally {
      toastManager.add = origAdd;
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });

  it("reconciles committed temp_pm_* IDs in ProseMirrorOutlineEditor and keeps failed chunk dirty for retry", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const doc = makeOutlineDoc("doc_out_editor");
      const baseNode = makeNode("node_base", doc.id, "Base item", "a0");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(doc.id), [baseNode]);

      const recordedBatches: Array<readonly OutlineBatchOperation[]> = [];
      let callCount = 0;

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.outlineNodes.batch = (input) => {
        callCount += 1;
        recordedBatches.push(input.operations);
        const creates = input.operations.filter(
          (op): op is Extract<OutlineBatchOperation, { op: "create" }> => op.op === "create",
        );
        if (callCount === 1) {
          // Simulate chunk 0 committing the first created node while chunk 1 fails
          const firstCreate = creates[0]!;
          const committedNode = makeNode(
            "node_committed_1",
            doc.id,
            firstCreate.contentMarkdown,
            firstCreate.orderKey ?? "a1",
          );
          return Promise.reject(
            new OutlineBatchChunkError("Chunk 2/2 failed", {
              cause: new Error("500"),
              failedChunkIndex: 1,
              totalChunks: 2,
              operationCount: input.operations.length,
              partialResult: {
                documentId: doc.id,
                tempIdMap: firstCreate.tempId ? { [firstCreate.tempId]: committedNode.id } : {},
                created: [committedNode],
                updated: [],
                moved: [],
                deletedIds: [],
                nodes: [baseNode, committedNode],
              },
            }),
          );
        }
        // Second flush succeeds with remaining create(s)
        const committed2 = creates.map((op, idx) =>
          makeNode(`node_committed_${idx + 2}`, doc.id, op.contentMarkdown, op.orderKey ?? "a2"),
        );
        const tempIdMap: Record<string, OutlineNodeId> = {};
        creates.forEach((op, idx) => {
          if (op.tempId && committed2[idx]) {
            tempIdMap[op.tempId] = committed2[idx].id;
          }
        });
        const existingNodes =
          queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(doc.id)) ?? [baseNode];
        return Promise.resolve({
          documentId: doc.id,
          tempIdMap,
          created: committed2,
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [...existingNodes, ...committed2],
        });
      };

      function EditorHarness() {
        const { t } = useInkadeTranslation();
        const latestDraftRef = useRef("");
        const primaryContentRef = useRef<HTMLDivElement | null>(null);
        const [, setHasConflict] = useState(false);
        const [, setConflictServerDoc] = useState<DocumentRecord | null>(null);
        const [, setIsDirty] = useState(false);
        const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
        const [, setShowAgentDiff] = useState(false);
        const [, setUndoBatchConflict] = useState<null>(null);

        const mutations = useDocumentDetailMutations({
          t,
          documentId: doc.id,
          doc,
          today: "2026-12-01",
          spaces: [],
          splitDocId: null,
          effectiveTheme: "light",
          typographyPrefs: DEFAULT_TYPOGRAPHY,
          latestDraftRef,
          primaryContentRef,
          setHasConflict,
          setConflictServerDoc,
          setIsDirty,
          setAutosaveStatus,
          setShowAgentDiff,
          setUndoBatchConflict: setUndoBatchConflict as never,
        });

        const nodes =
          queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(doc.id)) ?? [baseNode];

        return (
          <ProseMirrorOutlineEditor
            documentId={doc.id}
            nodes={nodes}
            onBatchMutate={mutations.handlePrimaryOutlineBatch}
            rootTitle={doc.title}
          />
        );
      }

      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <EditorHarness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });

      const pmEl = container.querySelector<HTMLElement>(".ProseMirror")!;
      const basePara = container.querySelector<HTMLElement>(
        '[data-node-id="node_base"] [data-outline-paragraph]',
      )!;
      const range = dom.window.document.createRange();
      const baseText = basePara.firstChild!;
      range.setStart(baseText, (baseText.textContent ?? "").length);
      range.collapse(true);
      const domSel = dom.window.getSelection()!;
      domSel.removeAllRanges();
      domSel.addRange(range);

      // Paste multi-line items at end of Base item -> assigns temp_pm_* IDs and schedules flush
      const pasteEv = new dom.window.Event("paste", {
        bubbles: true,
        cancelable: true,
      }) as unknown as ClipboardEvent;
      Object.defineProperty(pasteEv, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/plain"
              ? "- Committed item\n- Uncommitted item"
              : "",
        },
      });

      await act(async () => {
        pmEl.dispatchEvent(pasteEv);
        await Promise.resolve();
      });

      // Wait for 280ms debounced outline flush -> chunk 0 commits first create, chunk 1 fails on remaining create
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 420));
      });

      expect(recordedBatches).toHaveLength(1);
      const firstBatchCreates = recordedBatches[0]!.filter(
        (op): op is Extract<OutlineBatchOperation, { op: "create" }> => op.op === "create",
      );
      expect(firstBatchCreates.length).toBeGreaterThanOrEqual(2);
      const committedTempId = firstBatchCreates[0]!.tempId!;
      const uncommittedTempId = firstBatchCreates[1]!.tempId!;

      // Verify committed item's tempId was replaced by node_committed_1 while uncommitted tempId stays in PM doc
      expect(container.querySelector('[data-node-id="node_committed_1"]')).not.toBeNull();
      expect(container.querySelector(`[data-node-id="${committedTempId}"]`)).toBeNull();
      expect(container.querySelector(`[data-node-id="${uncommittedTempId}"]`)).not.toBeNull();

      // Trigger an edit on uncommitted node to retry flush
      const uncommittedPara = container.querySelector<HTMLElement>(
        `[data-node-id="${uncommittedTempId}"] [data-outline-paragraph]`,
      );
      expect(uncommittedPara).not.toBeNull();
      const retryRange = dom.window.document.createRange();
      const paraTextNode = uncommittedPara!.firstChild!;
      retryRange.setStart(paraTextNode, (paraTextNode.textContent ?? "").length);
      retryRange.collapse(true);
      domSel.removeAllRanges();
      domSel.addRange(retryRange);
      const retryPaste = new dom.window.Event("paste", {
        bubbles: true,
        cancelable: true,
      }) as unknown as ClipboardEvent;
      Object.defineProperty(retryPaste, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? " retry" : ""),
        },
      });
      await act(async () => {
        pmEl.dispatchEvent(retryPaste);
        await new Promise((resolve) => setTimeout(resolve, 420));
      });

      expect(recordedBatches).toHaveLength(2);
      const retryCreates = recordedBatches[1]!.filter(
        (op): op is Extract<OutlineBatchOperation, { op: "create" }> => op.op === "create",
      );
      // Committed item must NOT be re-created; only uncommitted create(s) remain
      expect(retryCreates.some((op) => op.tempId === committedTempId)).toBe(false);
      expect(retryCreates.some((op) => op.tempId === uncommittedTempId)).toBe(true);
      expect(container.querySelector('[data-node-id="node_committed_2"]')).not.toBeNull();
    } finally {
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });

  it("routes document detail undoBatchMutation outcomes through notifyBatchRollbackOutcome cleanly", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const toastCalls: Array<{ title?: unknown; type?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title, type: opts.type });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      const doc = makeOutlineDoc("doc_undo_detail");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      const batchId = asAuditBatchId("batch_detail_1");
      let nextRollbackResult: BatchRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 2,
        conflicts: [],
        items: [],
      };
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.auditLogs.rollbackBatch = () => Promise.resolve(nextRollbackResult);

      let capturedShowAgentDiff = true;
      let capturedUndoMutation: ReturnType<typeof useDocumentDetailMutations>["undoBatchMutation"] | null = null;

      function UndoHarness() {
        const { t } = useInkadeTranslation();
        const latestDraftRef = useRef("");
        const primaryContentRef = useRef<HTMLDivElement | null>(null);
        const [, setHasConflict] = useState(false);
        const [, setConflictServerDoc] = useState<DocumentRecord | null>(null);
        const [, setIsDirty] = useState(false);
        const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
        const [showAgentDiff, setShowAgentDiff] = useState(true);
        const [, setUndoBatchConflict] = useState<null>(null);
        capturedShowAgentDiff = showAgentDiff;

        const mutations = useDocumentDetailMutations({
          t,
          documentId: doc.id,
          doc,
          today: "2026-12-01",
          spaces: [],
          splitDocId: null,
          effectiveTheme: "light",
          typographyPrefs: DEFAULT_TYPOGRAPHY,
          latestDraftRef,
          primaryContentRef,
          setHasConflict,
          setConflictServerDoc,
          setIsDirty,
          setAutosaveStatus,
          setShowAgentDiff,
          setUndoBatchConflict: setUndoBatchConflict as never,
        });
        capturedUndoMutation = mutations.undoBatchMutation;
        return null;
      }

      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <UndoHarness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });

      // 1. force: true with conflicts and rolledBackCount === 0 -> error toast & keep agent diff drawer open
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 0,
        conflicts: [
          {
            documentId: doc.id,
            documentTitle: doc.title,
            conflictReason: "Locked",
            conflictingAuditIds: [asAuditLogId("aud_lock_1")],
            latestHumanEditAt: "2026-12-01T01:00:00.000Z",
          },
        ],
        items: [],
      };
      await act(async () => {
        await capturedUndoMutation!.mutateAsync({ batchId, force: true });
      });
      expect(toastCalls[0]?.type).toBe("error");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);
      expect(capturedShowAgentDiff).toBe(true);

      // 2. rolledBackCount === 0 with skippedAlreadyReversedCount > 0 -> info toast, never success
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 2,
        conflicts: [],
        items: [],
      };
      await act(async () => {
        await capturedUndoMutation!.mutateAsync({ batchId });
      });
      expect(toastCalls[0]?.type).toBe("info");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 3. Clean rollback -> success toast & closes agent diff drawer
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 2,
        skippedAlreadyReversedCount: 0,
        conflicts: [],
        items: [],
      };
      await act(async () => {
        await capturedUndoMutation!.mutateAsync({ batchId });
      });
      expect(toastCalls[0]?.type).toBe("success");
      expect(capturedShowAgentDiff).toBe(false);
    } finally {
      toastManager.add = origAdd;
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });
});
