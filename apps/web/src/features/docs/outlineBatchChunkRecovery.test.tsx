import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type BatchRollbackResult,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, OutlineBatchChunkError } from "@inkade/sdk";
import { toastManager } from "@inkade/ui";
import { act, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { runDocOutlineBatch } from "./document-mutation-helpers.ts";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

function makeOutlineDoc(id = "doc_out_1"): DocumentRecord {
  return makeTestDoc({
    id: asDocumentId(id),
    kind: "outline",
    title: "Outline Doc",
    slug: "outline-doc",
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    properties: null,
  });
}

function makeNode(id: string, docId: string, contentMarkdown: string, orderKey = "a0"): OutlineNode {
  return makeTestNode({
    id: asOutlineNodeId(id),
    documentId: asDocumentId(docId),
    orderKey,
    contentMarkdown,
    contentText: contentMarkdown,
    noteMarkdown: "",
  });
}

const DEFAULT_TYPOGRAPHY: ReaderTypographyPrefs = {
  fontFamily: "sans",
  fontSize: "base",
  measure: "72ch",
  paper: "default",
};

describe("OutlineBatchChunkError partial commit recovery", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("merges committed partialResult nodes into query cache and returns tempIdMap without invalidating uncommitted edits", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastCalls: Array<{ title?: unknown; type?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title, type: opts.type });
      return origAdd(opts);
    }) as typeof toastManager.add;

    const primaryDoc = makeOutlineDoc("doc_out_primary");
    const splitDoc = makeOutlineDoc("doc_out_split");
    const initialPrimaryNode = makeNode("node_existing", primaryDoc.id, "Existing", "a0");
    const committedPrimaryNode = makeNode("node_real_1", primaryDoc.id, "Chunk 1 item", "a1");
    const committedSplitNode = makeNode("node_split_real_1", splitDoc.id, "Split Chunk 1", "a1");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(primaryDoc.id), [initialPrimaryNode]);
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDoc.id), []);

    let batchMode: "partial" | "zero" = "partial";
    const client = createTestInkadeClient();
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
      const [, setConflict] = useState<null>(null);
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
        setConflict: setConflict as never,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      api = {
        runPrimary: mutations.handlePrimaryOutlineBatch,
        runSplit: (ops) =>
          runDocOutlineBatch({
            execute: () => client.outlineNodes.batch({ documentId: splitDoc.id, operations: [...ops] }),
            applyNodesToCache: (nodes) => queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDoc.id), nodes),
            onFullFailureInvalidate: () =>
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(splitDoc.id) }),
            t,
          }),
      };
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const primaryRes = await api!.runPrimary([]);
      expect(primaryRes).toBeDefined();
      expect(primaryRes?.tempIdMap).toEqual({ temp_pm_1: asOutlineNodeId("node_real_1") });
      expect(
        queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(primaryDoc.id)),
      ).toEqual([initialPrimaryNode, committedPrimaryNode]);
      expect(
        queryClient.getQueryState(inkadeQueryKeys.outlineNodes(primaryDoc.id))?.isInvalidated,
      ).toBe(false);
      expect(String(toastCalls[0]?.title)).toContain("partially saved");

      const splitRes = await api!.runSplit([]);
      expect(splitRes?.tempIdMap).toEqual({
        temp_pm_split_1: asOutlineNodeId("node_split_real_1"),
      });
      expect(
        queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(splitDoc.id)),
      ).toEqual([committedSplitNode]);

      // When failedChunkIndex === 0 (nothing committed), existing cache must NOT be overwritten with []
      batchMode = "zero";
      toastCalls.length = 0;
      const zeroRes = await api!.runPrimary([]);
      expect(zeroRes).toBeUndefined();
      expect(
        queryClient.getQueryData<OutlineNode[]>(inkadeQueryKeys.outlineNodes(primaryDoc.id)),
      ).toEqual([initialPrimaryNode, committedPrimaryNode]);
      expect(String(toastCalls[0]?.title)).toContain("Failed to save outline changes");
    } finally {
      toastManager.add = origAdd;
      await handle.unmount();
    }
  });

  it("reconciles committed temp_pm_* IDs in ProseMirrorOutlineEditor and keeps failed chunk dirty for retry", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeOutlineDoc("doc_out_editor");
    const baseNode = makeNode("node_base", doc.id, "Base item", "a0");
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(doc.id), [baseNode]);

    const recordedBatches: Array<readonly OutlineBatchOperation[]> = [];
    let callCount = 0;

    const client = createTestInkadeClient();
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
      const [, setConflict] = useState<null>(null);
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
        setConflict: setConflict as never,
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
          syncDebounceMs={0}
        />
      );
    }

    const handle = await renderWithApp(<EditorHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      const win = harness.window;
      const pmEl = container.querySelector<HTMLElement>(".ProseMirror")!;
      const basePara = container.querySelector<HTMLElement>(
        '[data-node-id="node_base"] [data-outline-paragraph]',
      )!;
      const range = harness.document.createRange();
      const baseText = basePara.firstChild!;
      range.setStart(baseText, (baseText.textContent ?? "").length);
      range.collapse(true);
      const domSel = win.getSelection()!;
      domSel.removeAllRanges();
      domSel.addRange(range);

      // Paste multi-line items at end of Base item -> assigns temp_pm_* IDs and schedules immediate 0ms flush
      const pasteEv = new win.Event("paste", {
        bubbles: true,
        cancelable: true,
      }) as unknown as ClipboardEvent;
      Object.defineProperty(pasteEv, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/plain" ? "- Committed item\n- Uncommitted item" : "",
        },
      });

      await act(async () => {
        pmEl.dispatchEvent(pasteEv);
        await Promise.resolve();
      });

      await waitForCondition(
        () =>
          recordedBatches.length === 1 &&
          container.querySelector('[data-node-id="node_committed_1"]') !== null,
        { label: "first chunked batch reconciliation" },
      );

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
      const retryRange = harness.document.createRange();
      const paraTextNode = uncommittedPara!.firstChild!;
      retryRange.setStart(paraTextNode, (paraTextNode.textContent ?? "").length);
      retryRange.collapse(true);
      domSel.removeAllRanges();
      domSel.addRange(retryRange);
      const retryPaste = new win.Event("paste", {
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
        await Promise.resolve();
      });

      await waitForCondition(
        () =>
          recordedBatches.length === 2 &&
          container.querySelector('[data-node-id="node_committed_2"]') !== null,
        { label: "second retry batch reconciliation" },
      );

      expect(recordedBatches).toHaveLength(2);
      const retryCreates = recordedBatches[1]!.filter(
        (op): op is Extract<OutlineBatchOperation, { op: "create" }> => op.op === "create",
      );
      // Committed item must NOT be re-created; only uncommitted create(s) remain
      expect(retryCreates.some((op) => op.tempId === committedTempId)).toBe(false);
      expect(retryCreates.some((op) => op.tempId === uncommittedTempId)).toBe(true);
      expect(container.querySelector('[data-node-id="node_committed_2"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("routes document detail undoBatchMutation outcomes through notifyBatchRollbackOutcome cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastCalls: Array<{ title?: unknown; type?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title, type: opts.type });
      return origAdd(opts);
    }) as typeof toastManager.add;

    const doc = makeOutlineDoc("doc_undo_detail");
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    const batchId = asAuditBatchId("batch_detail_1");
    let nextRollbackResult: BatchRollbackResult = {
      batchId,
      rolledBackCount: 0,
      skippedAlreadyReversedCount: 2,
      conflicts: [],
      items: [],
    };
    const client = createTestInkadeClient();
    client.auditLogs.rollbackBatch = () => Promise.resolve(nextRollbackResult);

    let capturedShowAgentDiff = true;
    let capturedUndoMutation: ReturnType<typeof useDocumentDetailMutations>["undoBatchMutation"] | null =
      null;

    function UndoHarness() {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("");
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const [, setConflict] = useState<null>(null);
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
        setConflict: setConflict as never,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });
      capturedUndoMutation = mutations.undoBatchMutation;
      return null;
    }

    const handle = await renderWithApp(<UndoHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // 1. force: true with conflicts and rolledBackCount === 0 -> error toast & keep agent diff drawer open
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 0,
        conflicts: [
          {
            target: { entityType: "document", entityId: doc.id },
            targetTitle: doc.title,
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
      await handle.unmount();
    }
  });
});
