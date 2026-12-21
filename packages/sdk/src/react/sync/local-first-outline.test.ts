/** P0-04: local-first outline operations must carry the original remote field baseline. */
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  evaluateOutlineBatchBaselines,
  type OutlineNode,
  type SyncOutlineBatchOperation,
} from "@inkade/core";
import {
  applyOutlineBatchToDraft,
  type OutlineBatchDraftState,
} from "./local-first-outline.ts";

const DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const NODE = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA1");

function remoteNode(): OutlineNode {
  return {
    id: NODE,
    documentId: DOC,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "v5 decision",
    contentText: "v5 decision",
    noteMarkdown: "base note",
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

function draft(): OutlineBatchDraftState {
  const node = remoteNode();
  return {
    documentId: DOC,
    nowIso: "2026-01-03T00:00:00.000Z",
    nodesById: new Map([[NODE, node]]),
    baselineById: new Map([[NODE, { ...node }]]),
    dirtyPutIds: new Set(),
    deleteIds: new Set(),
    tempIdMap: {},
    normalizedOps: [],
  };
}

describe("P0-04 local-first outline baseline injection", () => {
  test("update operations carry the pre-edit field values", () => {
    const state = draft();
    applyOutlineBatchToDraft(state, [
      { op: "update", nodeId: NODE, contentMarkdown: "WebDecision93" },
    ]);
    const op = state.normalizedOps[0]!;
    expect(op.op).toBe("update");
    if (op.op !== "update") return;
    expect(op.baseFields?.contentMarkdown).toBe("v5 decision");
    expect(op.baseFields?.noteMarkdown).toBe("base note");
    expect(op.baseUpdatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(op.baseDeletedAt).toBeNull();
    expect(state.nodesById.get(NODE)?.contentMarkdown).toBe("WebDecision93");
  });

  test("repeated offline edits keep the original remote baseline, not the local draft", () => {
    const state = draft();
    const operations: readonly SyncOutlineBatchOperation[] = [
      { op: "update", nodeId: NODE, contentMarkdown: "WebDecision93" },
      { op: "update", nodeId: NODE, noteMarkdown: "second local edit" },
    ];
    applyOutlineBatchToDraft(state, operations);
    expect(state.normalizedOps).toHaveLength(2);
    for (const op of state.normalizedOps) {
      expect(op.op).toBe("update");
      if (op.op !== "update") continue;
      expect(op.baseFields?.contentMarkdown).toBe("v5 decision");
      expect(op.baseFields?.noteMarkdown).toBe("base note");
      expect(op.baseUpdatedAt).toBe("2026-01-01T00:00:00.000Z");
    }
    const second = state.normalizedOps[1]!;
    if (second.op !== "update") return;
    expect(second.contentMarkdown).toBeUndefined();
    expect(second.noteMarkdown).toBe("second local edit");
    expect(state.nodesById.get(NODE)?.contentMarkdown).toBe("WebDecision93");
  });

  test("cross-page edits compare with the prior write without masking a real concurrent edit", () => {
    const state = draft();
    applyOutlineBatchToDraft(state, [
      { op: "update", nodeId: NODE, contentMarkdown: "first" },
      { op: "update", nodeId: NODE, contentMarkdown: "second" },
    ]);
    const nextPage = state.normalizedOps.slice(1);
    const acknowledged = { ...remoteNode(), contentMarkdown: "first", updatedAt: state.nowIso };
    expect(evaluateOutlineBatchBaselines(DOC, nextPage, [acknowledged], 6)).toEqual([]);
    const concurrent = { ...acknowledged, contentMarkdown: "other" };
    expect(evaluateOutlineBatchBaselines(DOC, nextPage, [concurrent], 7)[0]?.kind).toBe("field_diverged");
  });

  test("a same-page create and delete has no invented remote timestamp", () => {
    const state = draft();
    const id = asOutlineNodeId("nod_transient");
    applyOutlineBatchToDraft(state, [
      { op: "create", id, contentMarkdown: "transient" },
      { op: "delete", nodeId: id },
    ]);
    expect(evaluateOutlineBatchBaselines(DOC, state.normalizedOps, [remoteNode()], 5)).toEqual([]);
    expect(state.normalizedOps[1]).toMatchObject({ baseFields: { contentMarkdown: "transient" } });
  });

  test("ambiguous temporary node identifiers never retarget later edits", () => {
    for (const tempId of ["__proto__", "constructor", "tmp_repeat"]) {
      const op = { op: "create" as const, tempId, contentMarkdown: "ambiguous" };
      expect(() => applyOutlineBatchToDraft(draft(), [op, op])).toThrow(/temporary/i);
    }
  });

  test("delete operations carry the pre-delete baseline", () => {
    const state = draft();
    applyOutlineBatchToDraft(state, [{ op: "delete", nodeId: NODE }]);
    const op = state.normalizedOps[0]!;
    expect(op.op).toBe("delete");
    if (op.op !== "delete") return;
    expect(op.baseFields?.contentMarkdown).toBe("v5 decision");
    expect(op.baseDeletedAt).toBeNull();
  });
});
