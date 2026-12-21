import { describe, expect, test } from "bun:test";
import { asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import {
  reconcileOutlineCommentAnchors,
  resolveAuthorizedMirrorTarget,
  syncPermittedMirrorSiblings,
  validateSiblingPositionRefs,
  wouldCreateParentCycle,
} from "./sync-push-outline-helpers.ts";

registerAutoCleanup();

function makeNode(overrides: Partial<OutlineNode> & Pick<OutlineNode, "id" | "orderKey">): OutlineNode {
  return {
    documentId: "doc_helper_1" as OutlineNode["documentId"],
    parentNodeId: null,
    contentMarkdown: "text",
    contentText: "text",
    noteMarkdown: "",
    noteText: "",
    collapsed: false,
    checked: null,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    ...overrides,
  };
}

describe("sync-push-outline-helpers", () => {
  test("wouldCreateParentCycle detects cycles and ignores deleted ancestors", () => {
    const a = makeNode({ id: asOutlineNodeId("nod_a"), orderKey: "a0" });
    const b = makeNode({ id: asOutlineNodeId("nod_b"), parentNodeId: a.id, orderKey: "a1" });
    const deleted = makeNode({
      id: asOutlineNodeId("nod_del"),
      parentNodeId: b.id,
      orderKey: "a2",
      deletedAt: "2026-01-02T00:00:00.000Z",
    });
    const map = new Map<string, OutlineNode>([
      [a.id, a],
      [b.id, b],
      [deleted.id, deleted],
    ]);

    expect(wouldCreateParentCycle(map, a.id, b.id)).toBe(true);
    expect(wouldCreateParentCycle(map, b.id, a.id)).toBe(false);
    expect(wouldCreateParentCycle(map, a.id, deleted.id)).toBe(false);
  });

  test("validateSiblingPositionRefs keeps matching siblings and drops mismatched or inverted refs", () => {
    const p1 = asOutlineNodeId("nod_p1");
    const p2 = asOutlineNodeId("nod_p2");
    const s1 = makeNode({ id: asOutlineNodeId("nod_s1"), parentNodeId: p1, orderKey: "a0" });
    const s2 = makeNode({ id: asOutlineNodeId("nod_s2"), parentNodeId: p1, orderKey: "a2" });
    const otherParent = makeNode({ id: asOutlineNodeId("nod_s3"), parentNodeId: p2, orderKey: "a1" });
    const map = new Map<string, OutlineNode>([
      [s1.id, s1],
      [s2.id, s2],
      [otherParent.id, otherParent],
    ]);

    const warningsValid: string[] = [];
    const valid = validateSiblingPositionRefs(map, p1, s1.id, s2.id, undefined, "nod_new", warningsValid);
    expect(valid).toEqual({ afterNodeId: s1.id, beforeNodeId: s2.id, orderKey: undefined });
    expect(warningsValid).toHaveLength(0);

    const warningsNullAfter: string[] = [];
    const nullAfter = validateSiblingPositionRefs(map, p1, null, s2.id, undefined, "nod_new", warningsNullAfter);
    expect(nullAfter).toEqual({ afterNodeId: undefined, beforeNodeId: s2.id, orderKey: undefined });
    expect(warningsNullAfter).toHaveLength(0);

    const warningsMismatch: string[] = [];
    const mismatch = validateSiblingPositionRefs(
      map,
      p1,
      otherParent.id,
      otherParent.id,
      "invalid key!",
      "nod_new",
      warningsMismatch,
    );
    expect(mismatch).toEqual({ afterNodeId: undefined, beforeNodeId: undefined, orderKey: undefined });
    expect(warningsMismatch.length).toBe(3);

    const warningsInverted: string[] = [];
    const inverted = validateSiblingPositionRefs(map, p1, s2.id, s1.id, undefined, "nod_new", warningsInverted);
    expect(inverted.afterNodeId).toBe(s2.id);
    expect(inverted.beforeNodeId).toBeUndefined();
    expect(warningsInverted).toHaveLength(1);
  });

  test("reconcileOutlineCommentAnchors marks deleted or unmatched quotes orphaned and restores matches", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-outline-helper-comments-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Comment Anchor Outline",
      contentMarkdown: "",
    });
    const nodeA = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Alpha quote here",
      noteMarkdown: "Note detail",
    });
    const nodeB = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Beta line",
      orderKey: "a1",
    });
    const nodeC = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Gamma changed",
      orderKey: "a1",
    });
    const commentNode = await instance.services.entityComment.createComment(owner, {
      targetType: "outline_node",
      targetId: nodeA.id,
      anchorKind: "text_quote",
      anchor: { nodeId: nodeA.id, quote: "Alpha quote", anchorStatus: "anchored" },
      bodyMarkdown: "node comment",
    });
    const commentLiveUpdated = await instance.services.entityComment.createComment(owner, {
      targetType: "outline_node",
      targetId: nodeC.id,
      anchorKind: "text_quote",
      anchor: { nodeId: nodeC.id, quote: "Original gamma", anchorStatus: "anchored" },
      bodyMarkdown: "live node comment",
    });
    const commentLiveMatched = await instance.services.entityComment.createComment(owner, {
      targetType: "outline_node",
      targetId: nodeC.id,
      anchorKind: "text_quote",
      anchor: { nodeId: nodeC.id, quote: "Gamma changed", anchorStatus: "orphaned" },
      bodyMarkdown: "live matched node comment",
    });
    const commentDoc = await instance.services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Beta line", anchorStatus: "orphaned" },
      bodyMarkdown: "doc comment",
    });
    const commentDocResolved = await instance.services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Missing quote", anchorStatus: "anchored" },
      bodyMarkdown: "resolved doc comment",
    });
    await instance.kernel.object.updateComment(owner.workspaceId, commentDocResolved.id, {
      status: "resolved",
      expectedVersion: commentDocResolved.version,
    });
    const nodeBEntry = { ...nodeB, id: asOutlineNodeId("nod_tie_1"), orderKey: "a1", contentText: "", noteText: "" };
    const nodeCEntry = { ...nodeC, orderKey: "a1", contentText: "", noteText: "" };
    const expectedCombinedQuote = [nodeBEntry, nodeCEntry]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((n) => n.contentMarkdown)
      .join("\n");
    const commentCombinedOrder = await instance.services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "text_quote",
      anchor: { quote: expectedCombinedQuote, anchorStatus: "orphaned" },
      bodyMarkdown: "doc tie-break comment",
    });

    const nodeMap = new Map<string, OutlineNode>([
      [nodeA.id, { ...nodeA, contentText: "", noteText: "", deletedAt: "2026-01-02T00:00:00.000Z" }],
      [nodeBEntry.id, nodeBEntry],
      [nodeCEntry.id, nodeCEntry],
    ]);
    const orphaned = await reconcileOutlineCommentAnchors(
      instance.kernel,
      owner.workspaceId,
      doc.id,
      [{ op: "update", nodeId: nodeC.id, contentMarkdown: "Gamma changed" }],
      nodeMap,
    );
    expect(orphaned.sort()).toEqual([commentNode.id, commentLiveUpdated.id].sort());
    expect((await instance.kernel.object.getCommentById(owner.workspaceId, commentNode.id))?.anchor?.anchorStatus).toBe("orphaned");
    expect((await instance.kernel.object.getCommentById(owner.workspaceId, commentLiveUpdated.id))?.anchor?.anchorStatus).toBe("orphaned");
    expect((await instance.kernel.object.getCommentById(owner.workspaceId, commentLiveMatched.id))?.anchor?.anchorStatus).toBe("anchored");
    expect((await instance.kernel.object.getCommentById(owner.workspaceId, commentDoc.id))?.anchor?.anchorStatus).toBe("anchored");
    expect((await instance.kernel.object.getCommentById(owner.workspaceId, commentDocResolved.id))?.anchor?.anchorStatus).toBe("anchored");
    expect((await instance.kernel.object.getCommentById(owner.workspaceId, commentCombinedOrder.id))?.anchor?.anchorStatus).toBe("anchored");
  });

  test("resolveAuthorizedMirrorTarget allows active permitted target, warns on missing/deleted, and syncPermittedMirrorSiblings updates permitted sibling", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-outline-helper-mirror-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaces = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });
    const docA = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror A",
      contentMarkdown: "",
    });
    const docB = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror B",
      contentMarkdown: "",
    });
    const rootNode = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: docA.id,
      parentNodeId: null,
      contentMarkdown: "Original",
    });
    const mirrorNode = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: docB.id,
      parentNodeId: null,
      contentMarkdown: "Original",
      mirrorOfNodeId: rootNode.id,
    });

    const warnings: string[] = [];
    const deps = { kernel: instance.kernel } as Parameters<typeof resolveAuthorizedMirrorTarget>[0];
    expect(await resolveAuthorizedMirrorTarget(deps, owner, spaces, rootNode.id, warnings, "ctx")).toBe(rootNode.id);
    expect(warnings).toHaveLength(0);
    expect(await resolveAuthorizedMirrorTarget(deps, owner, spaces, "nod_missing_1", warnings, "ctx")).toBeUndefined();
    expect(warnings).toHaveLength(1);

    const stateBefore = await instance.kernel.syncAudit.ensureWorkspaceState(owner.workspaceId);
    await syncPermittedMirrorSiblings(deps, owner, spaces, { ...rootNode, contentMarkdown: "Synced!" });
    expect(
      (await instance.kernel.proseTree.getOutlineNodeById(docB.id, mirrorNode.id))?.contentMarkdown,
    ).toBe("Synced!");
    const changes = await instance.kernel.syncAudit.listChangelogSince(
      owner.workspaceId,
      stateBefore.currentSeq,
      { limit: 20 },
    );
    expect(changes.some((c) => c.entityType === "document" && c.entityId === docB.id)).toBe(true);

    const docC = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror C",
      contentMarkdown: "",
    });
    const mirrorNodeC = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: docC.id,
      parentNodeId: null,
      contentMarkdown: "Original",
      mirrorOfNodeId: mirrorNode.id,
    });
    // Direct self-mirror, 2-hop A -> B -> A, and 3-hop A -> B -> C -> A cycles reject with INVALID_PARENT_CYCLE.
    await expectInkadeError(
      resolveAuthorizedMirrorTarget(deps, owner, spaces, rootNode.id, warnings, rootNode.id),
      { status: 422, code: "INVALID_PARENT_CYCLE" },
    );
    await expectInkadeError(
      resolveAuthorizedMirrorTarget(deps, owner, spaces, mirrorNode.id, warnings, rootNode.id),
      { status: 422, code: "INVALID_PARENT_CYCLE" },
    );
    await expectInkadeError(
      resolveAuthorizedMirrorTarget(deps, owner, spaces, mirrorNodeC.id, warnings, rootNode.id),
      { status: 422, code: "INVALID_PARENT_CYCLE" },
    );
  });

  test("resolveAuthorizedMirrorTarget detects mirror cycles through unauthorized, trashed, or deleted intermediates without leaking IDs or titles", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-outline-helper-cycle-scope-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const secretSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Top Secret Vault",
      slug: "top-secret-vault",
      parentId: null,
    });
    const spaces = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });
    const permittedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Permitted Outline",
      contentMarkdown: "",
    });
    const hiddenDoc = await instance.services.document.createDocument(owner, {
      spaceId: secretSpace.id,
      kind: "outline",
      title: "Classified Secret Title",
      contentMarkdown: "",
    });
    const trashedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Trashed Intermediate Title",
      contentMarkdown: "",
    });

    const nodeA = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: permittedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Node A",
    });
    const hiddenNode = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: hiddenDoc.id,
      parentNodeId: null,
      contentMarkdown: "Hidden middle",
      mirrorOfNodeId: nodeA.id,
    });
    const entryViaHidden = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: permittedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Entry via hidden",
      mirrorOfNodeId: hiddenNode.id,
    });

    const trashedMid = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: trashedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Trashed middle",
      mirrorOfNodeId: nodeA.id,
    });
    const entryViaTrashed = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: permittedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Entry via trashed",
      mirrorOfNodeId: trashedMid.id,
    });
    await instance.services.document.trashDocument(owner, trashedDoc.id);

    const deletedMid = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: permittedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Deleted middle",
      mirrorOfNodeId: nodeA.id,
    });
    const entryViaDeleted = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: permittedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Entry via deleted",
      mirrorOfNodeId: deletedMid.id,
    });
    // Simulate a soft-deleted intermediate node whose incoming mirror pointer has not been unbound
    // yet (e.g. concurrent sync push or legacy row); softDeleteOutlineNode normally clears it.
    instance.sqlite
      .query("UPDATE outline_nodes SET deleted_at = ? WHERE id = ?")
      .run("2026-12-22T00:00:00.000Z", deletedMid.id);

    // Non-cyclic chain through unauthorized intermediate stays permitted.
    const unrelatedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Unrelated Root",
      contentMarkdown: "",
    });
    const unrelatedRoot = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: unrelatedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Root",
    });
    const hiddenNonCyclic = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: hiddenDoc.id,
      parentNodeId: null,
      contentMarkdown: "Hidden bridge",
      mirrorOfNodeId: unrelatedRoot.id,
    });
    const entryNonCyclic = await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
      documentId: permittedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Non-cyclic entry",
      mirrorOfNodeId: hiddenNonCyclic.id,
    });

    const restricted = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    const deps = { kernel: instance.kernel } as Parameters<typeof resolveAuthorizedMirrorTarget>[0];
    const warnings: string[] = [];

    for (const [entryId, forbiddenId, forbiddenTitle] of [
      [entryViaHidden.id, hiddenNode.id, "Classified Secret Title"],
      [entryViaTrashed.id, trashedMid.id, "Trashed Intermediate Title"],
      [entryViaDeleted.id, deletedMid.id, "Deleted middle"],
    ] as const) {
      let caught: unknown = null;
      try {
        await resolveAuthorizedMirrorTarget(deps, restricted, spaces, entryId, warnings, nodeA.id);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeTruthy();
      expect((caught as { code?: string; httpStatus?: number }).code).toBe("INVALID_PARENT_CYCLE");
      expect((caught as { code?: string; httpStatus?: number }).httpStatus).toBe(422);
      const message = (caught as Error).message;
      expect(message).toBe("Mirroring outline node creates a cycle");
      expect(message).not.toContain(forbiddenId);
      expect(message).not.toContain(forbiddenTitle);
      expect(message).not.toContain(entryId);
    }

    expect(
      await resolveAuthorizedMirrorTarget(deps, restricted, spaces, entryNonCyclic.id, warnings, nodeA.id),
    ).toBe(entryNonCyclic.id);
  });
});
