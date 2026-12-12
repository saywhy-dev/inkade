import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
} from "../ids.ts";
import type { OutlineNode, SyncOutlineBatchOperation } from "../types/index.ts";
import { evaluateOutlineBatchBaselines, outlineBaselineFromNode, withOutlineBatchBaselines } from "./outline-baseline.ts";

const DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const A = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const B = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA2");

function node(id: typeof A, overrides: Partial<OutlineNode> = {}): OutlineNode {
  return {
    id,
    documentId: DOC,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "base",
    contentText: "base",
    noteMarkdown: "base note",
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

function update(
  target: typeof A,
  patch: Record<string, unknown>,
  baselineNode: OutlineNode = node(target),
): SyncOutlineBatchOperation {
  return {
    op: "update",
    nodeId: target,
    ...patch,
    ...outlineBaselineFromNode(baselineNode),
  };
}

describe("outline field-baseline comparison", () => {
  test("distinct nodes and disjoint fields never conflict", () => {
    const nodes = [node(A), node(B)];
    const ops: readonly SyncOutlineBatchOperation[] = [
      update(A, { contentMarkdown: "web" }),
      update(A, { noteMarkdown: "android note" }),
      update(B, { checked: true }),
    ];
    expect(evaluateOutlineBatchBaselines(DOC, ops, nodes, 4)).toEqual([]);
  });

  test("same field divergence is reported with base/server/local values", () => {
    const server = node(A, { contentMarkdown: "web", updatedAt: "2026-01-02T00:00:00.000Z" });
    const conflicts = evaluateOutlineBatchBaselines(
      DOC,
      [update(A, { contentMarkdown: "android" }, node(A))],
      [server],
      5,
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.kind).toBe("field_diverged");
    expect(conflicts[0]?.fields.map((f) => f.field)).toEqual(["contentMarkdown"]);
    expect(conflicts[0]?.baseContentMarkdown).toBe("base");
    expect(conflicts[0]?.serverContentMarkdown).toBe("web");
    expect(conflicts[0]?.localContentMarkdown).toBe("android");
    expect(conflicts[0]?.serverVersion).toBe(5);
  });

  test("content already equal to the server value is a no-op, not a conflict", () => {
    const server = node(A, { contentMarkdown: "web" });
    expect(evaluateOutlineBatchBaselines(DOC, [update(A, { contentMarkdown: "web" })], [server], 5)).toEqual([]);
  });

  test("edit after delete and delete after edit both conflict", () => {
    const removed = node(A, { deletedAt: "2026-01-02T00:00:00.000Z" });
    expect(
      evaluateOutlineBatchBaselines(DOC, [update(A, { contentMarkdown: "android" })], [removed], 6)[0]?.kind,
    ).toBe("edit_after_delete");
    const edited = node(A, { contentMarkdown: "web" });
    expect(
      evaluateOutlineBatchBaselines(
        DOC,
        [{ op: "delete", nodeId: A, ...outlineBaselineFromNode(node(A)) }],
        [edited],
        6,
      )[0]?.kind,
    ).toBe("delete_after_edit");
  });

  test("repeated delete against an already-deleted node is idempotent", () => {
    const removed = node(A, { deletedAt: "2026-01-02T00:00:00.000Z" });
    expect(
      evaluateOutlineBatchBaselines(
        DOC,
        [{ op: "delete", nodeId: A, ...outlineBaselineFromNode(node(A)) }],
        [removed],
        6,
      ),
    ).toEqual([]);
  });

  test("missing baselines are left to legacy internal callers without a false conflict", () => {
    expect(
      evaluateOutlineBatchBaselines(
        DOC,
        [{ op: "update", nodeId: A, contentMarkdown: "anything" }],
        [node(A, { contentMarkdown: "server" })],
        1,
      ),
    ).toHaveLength(0);
  });

  test("withOutlineBatchBaselines fills update and delete ops from the local baseline", () => {
    const baselineNode = node(A);
    const ops: readonly SyncOutlineBatchOperation[] = [
      { op: "update", nodeId: A, contentMarkdown: "local" },
      { op: "delete", nodeId: B },
    ];
    const filled = withOutlineBatchBaselines(ops, [baselineNode, node(B)]);
    expect(filled[0]).toMatchObject({
      op: "update",
      baseFields: { contentMarkdown: "base" },
      baseDeletedAt: null,
    });
    expect(filled[1]).toMatchObject({
      op: "delete",
      baseFields: { contentMarkdown: "base" },
      baseDeletedAt: null,
    });
    expect(filled[0]).not.toBe(ops[0]);
  });
});
