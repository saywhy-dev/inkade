import { describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { outlineToProseMirrorDoc, prosemirrorToOutlineBatchOps } from "./outline-diff-ops.ts";
import { getOutlineItemAttrs, outlineSchema } from "./outline-schema.ts";

/**
 * Zoomed outline diffs used to rebuild the scoped subtree set inside the filter predicate
 * (`allActive.filter((n) => new Set(collectSubtreeIds(...)).has(n.id))`), i.e. one full
 * `childrenByParent` map + BFS walk per node. At 1,200 nodes that measured ~102ms per autosave
 * flush on an M-series machine (336ms at 2,400) — a visible typing stall every debounce tick.
 * The set is now hoisted, so the zoomed diff is a single walk. Latency assertions live in the
 * serial Phase B perf shard (`*.perf.test.ts`).
 */
function buildFlatTree(count: number): OutlineNode[] {
  const stamp = "2026-01-01T00:00:00.000Z";
  const makeNode = (id: string, parentId: string | null, orderKey: string, text: string): OutlineNode => ({
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_outline_perf"),
    parentNodeId: parentId === null ? null : asOutlineNodeId(parentId),
    orderKey,
    contentMarkdown: text,
    contentText: text,
    noteMarkdown: "",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: stamp,
    updatedAt: stamp,
    noteText: "",
    mirrorCount: null,
    embeddedEntity: null,
  });
  const root = makeNode("nd_root", null, "a0000", "Root node");
  const children: OutlineNode[] = [];
  for (let index = 1; index < count; index += 1) {
    children.push(
      makeNode(`nd_${index}`, "nd_root", `a${String(index).padStart(5, "0")}`, `Node ${index}`),
    );
  }
  return [root, ...children];
}

/** The zoomed editor doc holds the focus root's children at top level (the root node itself is not in it). */
function zoomedDocOf(nodes: readonly OutlineNode[]) {
  return outlineToProseMirrorDoc(nodes, asOutlineNodeId("nd_root"));
}

function timeZoomedDiff(nodes: readonly OutlineNode[], iterations: number): number {
  const doc = zoomedDocOf(nodes);
  const rootId = asOutlineNodeId("nd_root");
  prosemirrorToOutlineBatchOps(nodes, doc, rootId);
  const startedAt = performance.now();
  for (let index = 0; index < iterations; index += 1) {
    prosemirrorToOutlineBatchOps(nodes, doc, rootId);
  }
  return (performance.now() - startedAt) / iterations;
}

describe("zoomed outline diff complexity", () => {
  it("diffs a zoomed 1,200 and 2,400 node subtree without the quadratic scoped-set rebuild", () => {
    const nodes1200 = buildFlatTree(1_200);
    const nodes2400 = buildFlatTree(2_400);

    // Correctness first: unchanged zoomed docs emit no ops, one edited node emits exactly one update.
    expect(prosemirrorToOutlineBatchOps(nodes1200, zoomedDocOf(nodes1200), asOutlineNodeId("nd_root"))).toEqual([]);
    const edited = nodes1200.map((node, index) =>
      index === 600 ? { ...node, contentMarkdown: "Node 600 edited", contentText: "Node 600 edited" } : node,
    );
    const editedOps = prosemirrorToOutlineBatchOps(nodes1200, zoomedDocOf(edited), asOutlineNodeId("nd_root"));
    expect(editedOps).toHaveLength(1);
    expect(editedOps[0]?.op).toBe("update");

    const elapsed1200 = timeZoomedDiff(nodes1200, 5);
    const elapsed2400 = timeZoomedDiff(nodes2400, 5);
    // Base measurements on the pre-fix implementation: 101.6ms / 336.9ms. The linear version runs
    // ~2.1ms / ~2.8ms, so these ceilings fail the quadratic build with a wide margin.
    expect(elapsed1200).toBeLessThan(60);
    expect(elapsed2400).toBeLessThan(120);
    // Doubling the document must not quadruple the work.
    expect(elapsed2400).toBeLessThan(Math.max(elapsed1200, 0.5) * 4 * 1.5 + 10);
  });

  it("emits the same single update for a zoomed subtree edit as the unzoomed diff does", () => {
    const nodes = buildFlatTree(400);
    const edited = nodes.map((node, index) => (index === 7 ? { ...node, checked: true } : node));
    const unzoomed = prosemirrorToOutlineBatchOps(nodes, outlineToProseMirrorDoc(edited), null);
    const zoomed = prosemirrorToOutlineBatchOps(nodes, zoomedDocOf(edited), asOutlineNodeId("nd_root"));
    expect(zoomed).toHaveLength(1);
    expect(zoomed[0]).toMatchObject({ op: "update", checked: true });
    expect(zoomed[0]).toMatchObject({ nodeId: "nd_7" });
    const unzoomedUpdate = unzoomed.filter((op) => op.op === "update");
    expect(unzoomedUpdate).toHaveLength(1);
    expect(unzoomedUpdate[0]).toMatchObject({ nodeId: "nd_7", checked: true });
    expect(outlineSchema.nodeFromJSON(zoomedDocOf(nodes).toJSON()).childCount).toBe(399);
    expect(getOutlineItemAttrs(zoomedDocOf(nodes).child(0).attrs).nodeId).toBe("nd_1");
  });
});
