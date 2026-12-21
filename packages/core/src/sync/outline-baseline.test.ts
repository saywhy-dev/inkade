import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
} from "../ids.ts";
import type { OutlineNode, SyncOutlineBatchOperation } from "../types/index.ts";
import {
  canonicalOutlineFieldValue,
  evaluateOutlineBatchBaselines,
  outlineBaselineFromNode,
  withOutlineBatchBaselines,
} from "./outline-baseline.ts";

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
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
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

  test("a rebased edit after delete is allowed when baseDeletedAt matches the server tombstone", () => {
    const removed = node(A, { deletedAt: "2026-01-02T00:00:00.000Z" });
    expect(
      evaluateOutlineBatchBaselines(
        DOC,
        [update(A, { contentMarkdown: "android" }, removed)],
        [removed],
        6,
      ),
    ).toEqual([]);
  });

  test("edit after delete still conflicts when the baseline omits baseDeletedAt", () => {
    const removed = node(A, { deletedAt: "2026-01-02T00:00:00.000Z" });
    const op: SyncOutlineBatchOperation = {
      op: "update",
      nodeId: A,
      contentMarkdown: "android",
      baseFields: { contentMarkdown: removed.contentMarkdown },
      baseUpdatedAt: removed.updatedAt,
    };
    const conflicts = evaluateOutlineBatchBaselines(DOC, [op], [removed], 6);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.kind).toBe("edit_after_delete");
  });

  test("a stale baseDeletedAt cannot bypass conflict detection after a re-delete", () => {
    const staleTombstone = node(A, { deletedAt: "2026-01-02T00:00:00.000Z" });
    const redeleted = node(A, { deletedAt: "2026-03-01T00:00:00.000Z" });
    const conflicts = evaluateOutlineBatchBaselines(
      DOC,
      [update(A, { contentMarkdown: "android" }, staleTombstone)],
      [redeleted],
      7,
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.kind).toBe("edit_after_delete");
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

  test("withOutlineBatchBaselines preserves create/move, existing baselines, and unknown nodes", () => {
    const baselineNode = node(A);
    const createOp: SyncOutlineBatchOperation = {
      op: "create",
      parentNodeId: null,
      contentMarkdown: "new",
      checked: null,
      collapsed: false,
    };
    const moveOp: SyncOutlineBatchOperation = {
      op: "move",
      nodeId: A,
      parentNodeId: null,
    };
    const prefilledUpdate: SyncOutlineBatchOperation = {
      op: "update",
      nodeId: A,
      contentMarkdown: "x",
      baseFields: { contentMarkdown: "preset" },
    };
    const prefilledDelete: SyncOutlineBatchOperation = {
      op: "delete",
      nodeId: A,
      baseDeletedAt: null,
    };
    const missingUpdate: SyncOutlineBatchOperation = {
      op: "update",
      nodeId: B,
      contentMarkdown: "orphan",
    };

    const filled = withOutlineBatchBaselines(
      [createOp, moveOp, prefilledUpdate, prefilledDelete, missingUpdate],
      [baselineNode],
    );
    expect(filled[0]).toBe(createOp);
    expect(filled[1]).toBe(moveOp);
    expect(filled[2]).toBe(prefilledUpdate);
    expect(filled[3]).toBe(prefilledDelete);
    expect(filled[4]).toBe(missingUpdate);
  });

  test("canonicalOutlineFieldValue handles objects regardless of key order, arrays, collapsed booleans, and nulls", () => {
    const a = { entityType: "task", entityId: "tsk_1", tags: ["a", "b"] };
    const b = { tags: ["a", "b"], entityId: "tsk_1", entityType: "task" };
    const c = { entityType: "task", entityId: "tsk_2", tags: ["a", "b"] };
    expect(canonicalOutlineFieldValue("embeddedEntity", a)).toBe(
      canonicalOutlineFieldValue("embeddedEntity", b),
    );
    expect(canonicalOutlineFieldValue("embeddedEntity", a)).not.toBe(
      canonicalOutlineFieldValue("embeddedEntity", c),
    );
    expect(canonicalOutlineFieldValue("embeddedEntity", null)).toBe(
      canonicalOutlineFieldValue("embeddedEntity", undefined),
    );
    expect(canonicalOutlineFieldValue("collapsed", true)).toBe("true");
    expect(canonicalOutlineFieldValue("collapsed", false)).toBe("false");
    expect(canonicalOutlineFieldValue("collapsed", undefined)).toBe("false");
    expect(canonicalOutlineFieldValue("contentMarkdown", "hi")).toBe('"hi"');
  });

  test("outlineBaselineFromNode normalizes optional nullable fields to null", () => {
    const sparse = node(A, {
      noteMarkdown: undefined as unknown as string,
      embeddedEntity: undefined as unknown as null,
      mirrorOfNodeId: undefined as unknown as null,
      rolledOverToDocId: undefined as unknown as null,
    });
    const snap = outlineBaselineFromNode(sparse);
    expect(snap.baseFields.noteMarkdown).toBeNull();
    expect(snap.baseFields.embeddedEntity).toBeNull();
    expect(snap.baseFields.mirrorOfNodeId).toBeNull();
    expect(snap.baseFields.rolledOverToDocId).toBeNull();
  });

  test("evaluateOutlineBatchBaselines supports create-then-update projections and sequential updates", () => {
    const createdId = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA9");
    const opsWithId: readonly SyncOutlineBatchOperation[] = [
      {
        op: "create",
        id: createdId,
        parentNodeId: null,
        contentMarkdown: "hello",
        noteMarkdown: "note",
        checked: true,
        collapsed: true,
        authorType: "agent",
        mirrorOfNodeId: A,
        embeddedEntity: { entityType: "document", entityId: DOC },
      },
      {
        op: "update",
        nodeId: createdId,
        contentMarkdown: "hello v2",
        baseFields: { contentMarkdown: "hello", noteMarkdown: "note", checked: true, collapsed: true },
      },
      {
        op: "update",
        nodeId: createdId,
        contentMarkdown: "hello v3",
        baseFields: { contentMarkdown: "hello v2" },
      },
    ];
    expect(evaluateOutlineBatchBaselines(DOC, opsWithId, [node(A)], 3)).toEqual([]);

    const conflictAfterCreate = evaluateOutlineBatchBaselines(
      DOC,
      [
        {
          op: "create",
          id: createdId,
          parentNodeId: null,
          contentMarkdown: "hello",
          checked: null,
          collapsed: false,
        },
        {
          op: "update",
          nodeId: createdId,
          contentMarkdown: "android",
          baseFields: { contentMarkdown: "stale" },
        },
      ],
      [],
      3,
    );
    expect(conflictAfterCreate).toHaveLength(1);
    expect(conflictAfterCreate[0]?.kind).toBe("field_diverged");
    expect(conflictAfterCreate[0]?.serverNode.authorType).toBe("human");
    expect(conflictAfterCreate[0]?.serverNode.noteMarkdown).toBe("");
    expect(conflictAfterCreate[0]?.serverNode.collapsed).toBe(false);

    const createWithoutId: SyncOutlineBatchOperation = {
      op: "create",
      parentNodeId: null,
      contentMarkdown: "ephemeral",
      checked: null,
      collapsed: false,
    };
    expect(evaluateOutlineBatchBaselines(DOC, [createWithoutId], [], 1)).toEqual([]);
  });

  test("evaluateOutlineBatchBaselines covers missing targets, diverged deleted targets, and delete after updatedAt bump", () => {
    const missingUpdate = evaluateOutlineBatchBaselines(
      DOC,
      [
        {
          op: "update",
          nodeId: A,
          checked: true,
          baseFields: { contentMarkdown: "base" },
          baseDeletedAt: null,
        },
      ],
      [],
      4,
    );
    expect(missingUpdate).toHaveLength(1);
    expect(missingUpdate[0]?.kind).toBe("edit_after_delete");
    expect(missingUpdate[0]?.localContentMarkdown).toBe("base");
    expect(missingUpdate[0]?.fields[0]).toEqual({
      field: "deletedAt",
      baseValue: null,
      serverValue: "missing",
      localValue: "edit",
    });

    const missingDelete = evaluateOutlineBatchBaselines(
      DOC,
      [{ op: "delete", nodeId: A, baseDeletedAt: null }],
      [],
      4,
    );
    expect(missingDelete[0]?.fields[0]?.localValue).toBe("delete");
    expect(missingDelete[0]?.fields[0]?.serverValue).toBe("missing");

    const removedEdited = node(A, {
      contentMarkdown: "server-edited",
      deletedAt: "2026-01-02T00:00:00.000Z",
    });
    const deleteDiverged = evaluateOutlineBatchBaselines(
      DOC,
      [{ op: "delete", nodeId: A, ...outlineBaselineFromNode(node(A)) }],
      [removedEdited],
      6,
    );
    expect(deleteDiverged).toHaveLength(1);
    expect(deleteDiverged[0]?.kind).toBe("edit_after_delete");

    const liveBumped = node(A, { updatedAt: "2026-01-05T00:00:00.000Z" });
    const deleteAfterTimestampBump = evaluateOutlineBatchBaselines(
      DOC,
      [{ op: "delete", nodeId: A, ...outlineBaselineFromNode(node(A)) }],
      [liveBumped],
      7,
    );
    expect(deleteAfterTimestampBump).toHaveLength(1);
    expect(deleteAfterTimestampBump[0]?.kind).toBe("delete_after_edit");
    expect(deleteAfterTimestampBump[0]?.fields).toEqual([
      {
        field: "deletedAt",
        baseValue: "2026-01-01T00:00:00.000Z",
        serverValue: "2026-01-05T00:00:00.000Z",
        localValue: "deleted",
      },
    ]);

    const liveEditedAndBumped = node(A, {
      contentMarkdown: "server",
      updatedAt: "2026-01-05T00:00:00.000Z",
    });
    const deleteAfterFieldAndTimestampBump = evaluateOutlineBatchBaselines(
      DOC,
      [{ op: "delete", nodeId: A, ...outlineBaselineFromNode(node(A)) }],
      [liveEditedAndBumped],
      7,
    );
    expect(deleteAfterFieldAndTimestampBump[0]?.fields.map((f) => f.field)).toEqual(["contentMarkdown"]);

    expect(
      evaluateOutlineBatchBaselines(
        DOC,
        [{ op: "delete", nodeId: A, baseFields: { contentMarkdown: undefined } }],
        [node(A)],
        7,
      ),
    ).toEqual([]);

    const noBaseFieldUpdate = evaluateOutlineBatchBaselines(
      DOC,
      [
        {
          op: "update",
          nodeId: A,
          contentMarkdown: "client",
          baseUpdatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      [node(A, { contentMarkdown: "server" })],
      8,
    );
    expect(noBaseFieldUpdate).toEqual([]);

    const noteConflict = evaluateOutlineBatchBaselines(
      DOC,
      [
        {
          op: "update",
          nodeId: A,
          noteMarkdown: "local-note",
          baseFields: { contentMarkdown: "base", noteMarkdown: "base note" },
        },
      ],
      [node(A, { noteMarkdown: "server-note", updatedAt: "" })],
      8,
    );
    expect(noteConflict).toHaveLength(1);
    expect(noteConflict[0]?.localContentMarkdown).toBe("base");
    expect(noteConflict[0]?.serverUpdatedAt).toBeUndefined();
  });
});
