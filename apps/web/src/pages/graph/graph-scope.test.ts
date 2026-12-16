import { describe, expect, it } from "bun:test";
import {
  GRAPH_DEFAULT_NODE_LIMIT,
  GRAPH_DEFAULT_WINDOW_DAYS,
  resolveGraphScope,
  resolveIsolatedGraphFallback,
} from "./graph-scope.ts";
import { asSpaceId, type WorkspaceGraphEdge, type WorkspaceGraphNode } from "@inkade/core";

const SPACE = asSpaceId("spc_res");

function makeNode(id: string, updatedAt: string, degree = 1): WorkspaceGraphNode {
  return {
    id,
    entityType: "document",
    title: id,
    slug: id,
    kind: "article",
    spaceId: SPACE,
    tags: [],
    updatedAt,
    degree,
  };
}

function makeEdge(source: string, target: string): WorkspaceGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    sourceType: "document",
    source,
    targetType: "document",
    target,
    kind: "explicit",
    weight: 1,
  };
}

describe("resolveGraphScope", () => {
  const now = new Date("2026-12-31T00:00:00.000Z");

  it("keeps only notes inside the 90-day window, ranked by degree, and caps at 200 nodes", () => {
    const nodes = [
      makeNode("doc_recent_low", "2026-12-30T00:00:00.000Z", 1),
      makeNode("doc_recent_high", "2026-12-29T00:00:00.000Z", 9),
      makeNode("doc_stale", "2021-01-01T00:00:00.000Z", 40),
    ];
    const edges = [
      makeEdge("doc_recent_low", "doc_recent_high"),
      makeEdge("doc_stale", "doc_recent_high"),
    ];

    const scope = resolveGraphScope({ nodes, edges, expanded: false, now });
    expect(scope.windowDays).toBe(GRAPH_DEFAULT_WINDOW_DAYS);
    expect(scope.nodeLimit).toBe(GRAPH_DEFAULT_NODE_LIMIT);
    expect(scope.nodes.map((node) => node.id)).toEqual(["doc_recent_high", "doc_recent_low"]);
    // Edges whose endpoints were dropped can never survive.
    expect(scope.edges.map((edge) => edge.id)).toEqual(["edge_doc_recent_low_doc_recent_high"]);
    expect(scope.truncatedByWindow).toBe(true);
    expect(scope.truncatedByNodeLimit).toBe(false);
    expect(scope.isScoped).toBe(true);
  });

  it("reports the node ceiling instead of silently hiding notes", () => {
    const nodes = Array.from({ length: 5 }, (_, idx) =>
      makeNode(`doc_${idx}`, "2026-12-15T00:00:00.000Z", idx),
    );
    const scope = resolveGraphScope({ nodes, edges: [], expanded: false, now, nodeLimit: 2 });
    expect(scope.nodes.map((node) => node.id)).toEqual(["doc_4", "doc_3"]);
    expect(scope.truncatedByNodeLimit).toBe(true);
    expect(scope.truncatedByWindow).toBe(false);
    expect(scope.totalNodeCount).toBe(5);
  });

  it("returns the untouched graph when the user explicitly expands the whole vault", () => {
    const nodes = [
      makeNode("doc_recent", "2026-12-30T00:00:00.000Z"),
      makeNode("doc_stale", "2021-01-01T00:00:00.000Z"),
    ];
    const scope = resolveGraphScope({
      nodes,
      edges: [makeEdge("doc_recent", "doc_stale")],
      expanded: true,
      now,
    });
    expect(scope.nodes).toHaveLength(2);
    expect(scope.edges).toHaveLength(1);
    expect(scope.truncatedByWindow).toBe(false);
    expect(scope.truncatedByNodeLimit).toBe(false);
    expect(scope.isScoped).toBe(false);
  });

  it("never hides a note whose timestamp cannot be parsed", () => {
    const scope = resolveGraphScope({
      nodes: [makeNode("doc_broken", "not-a-date")],
      edges: [],
      expanded: false,
      now,
    });
    expect(scope.nodes.map((node) => node.id)).toEqual(["doc_broken"]);
    expect(scope.truncatedByWindow).toBe(false);
  });
});

describe("resolveIsolatedGraphFallback", () => {
  const recent = makeNode("doc_isolated", "2026-12-30T00:00:00.000Z", 0);

  it("surfaces isolated notes when the connected-only graph is empty", () => {
    expect(resolveIsolatedGraphFallback([], [recent], [])).toEqual([recent]);
  });

  it("never overrides connected results, an empty probe, or a linked wider graph", () => {
    expect(
      resolveIsolatedGraphFallback([makeNode("doc_linked", "2026-12-30T00:00:00")], [recent], []),
    ).toBeNull();
    expect(resolveIsolatedGraphFallback([], [], [])).toBeNull();
    expect(resolveIsolatedGraphFallback([], [recent], [makeEdge("a", "b")])).toBeNull();
  });

  it("keeps the recent/node-limit guard when the fallback nodes are scoped", () => {
    const scope = resolveGraphScope({
      nodes: [recent, makeNode("doc_stale", "2020-01-01T00:00:00.000Z", 0)],
      edges: [],
      expanded: false,
      now: new Date("2026-12-31T00:00:00.000Z"),
    });
    expect(scope.nodes.map((node) => node.id)).toEqual(["doc_isolated"]);
    expect(scope.edges).toHaveLength(0);
  });
});
