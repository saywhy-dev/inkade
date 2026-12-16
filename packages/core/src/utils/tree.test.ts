import { describe, expect, it } from "bun:test";
import { collectSubtreeIds, type SubtreeNodeLike } from "./tree.ts";

function node(id: string, parentNodeId: string | null, deletedAt: string | null = null): SubtreeNodeLike {
  return { id, parentNodeId, deletedAt };
}

describe("collectSubtreeIds breadth-first traversal", () => {
  it("collects descendants level by level, skipping deleted nodes when activeOnly is set", () => {
    const nodes = [
      node("root", null),
      node("a", "root"),
      node("b", "root"),
      node("a1", "a"),
      node("a2", "a"),
      node("b1", "b"),
      node("gone", "root", "2026-01-01T00:00:00.000Z"),
      node("goneChild", "gone"),
      node("orphan", null),
    ];

    expect(collectSubtreeIds(nodes, "root")).toEqual(["a", "b", "gone", "a1", "a2", "b1", "goneChild"]);
    expect(collectSubtreeIds(nodes, "root", { includeRoot: true })).toEqual([
      "root",
      "a",
      "b",
      "gone",
      "a1",
      "a2",
      "b1",
      "goneChild",
    ]);
    expect(collectSubtreeIds(nodes, "root", { activeOnly: true })).toEqual([
      "a",
      "b",
      "a1",
      "a2",
      "b1",
    ]);
  });

  it("is cycle-safe and visits each node once", () => {
    const nodes = [node("a", "b"), node("b", "a"), node("root", null), node("child", "root")];
    expect(collectSubtreeIds(nodes, "a")).toEqual(["b"]);
    expect(collectSubtreeIds(nodes, "root")).toEqual(["child"]);
  });

  it("traverses a 50k-wide subtree with the index-cursor queue", () => {
    const width = 50_000;
    const nodes: SubtreeNodeLike[] = [node("root", null)];
    for (let index = 0; index < width; index += 1) {
      nodes.push(node(`n${index}`, "root"));
    }

    const startedAt = performance.now();
    const result = collectSubtreeIds(nodes, "root");
    const elapsedMs = performance.now() - startedAt;
    console.log(`collectSubtreeIds(50k children) = ${elapsedMs.toFixed(1)}ms`);

    expect(result).toHaveLength(width);
    expect(result[0]).toBe("n0");
    expect(result[width - 1]).toBe(`n${width - 1}`);
    // Smoke guard only: the cursor keeps BFS strictly O(nodes + edges) regardless of engine
    // `Array#shift` fast paths.
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
