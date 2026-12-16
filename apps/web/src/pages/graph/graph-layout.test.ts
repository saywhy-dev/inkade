import { describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type SpaceId, type WorkspaceGraphEdge, type WorkspaceGraphNode } from "@inkade/core";
import { buildGraphologyInstance, resolveEdgeColorByKind } from "./graph-layout.ts";
import { resolveGraphThemePalette } from "./graph-theme.ts";

describe("graph-layout & theme palette resolution", () => {
  it("computes bounded coordinates, degree sizing, and dash styles across edge kinds", () => {
    const palette = resolveGraphThemePalette("light", "default", "light", null);
    const spaceA = asSpaceId("spc_alpha");
    const spaceColorMap = new Map<SpaceId, string>([[spaceA, "#123456"]]);

    const nodes: WorkspaceGraphNode[] = [
      { id: asDocumentId("doc_1"), entityType: "document", slug: "root-architecture-notes", title: "Root architecture notes", kind: "article", spaceId: spaceA, degree: 4, tags: ["arch"], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_2"), entityType: "document", slug: "query-engine-benchmarks", title: "Query engine benchmarks", kind: "outline", spaceId: spaceA, degree: 1, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_3"), entityType: "document", slug: "web-gl-canvas-pipeline", title: "WebGL canvas pipeline", kind: "clip", spaceId: spaceA, degree: 2, tags: ["ui"], updatedAt: "2026-12-01T00:00:00.000Z" },
    ];
    const edges: WorkspaceGraphEdge[] = [
      { id: "edge_explicit", sourceType: "document", source: nodes[0]!.id, targetType: "document", target: nodes[1]!.id, kind: "explicit", weight: 1 },
      { id: "edge_semantic", sourceType: "document", source: nodes[1]!.id, targetType: "document", target: nodes[2]!.id, kind: "semantic", weight: 0.85 },
      { id: "edge_mirror", sourceType: "document", source: nodes[0]!.id, targetType: "document", target: nodes[2]!.id, kind: "mirror", weight: 1 },
    ];

    const graph = buildGraphologyInstance(nodes, edges, palette, spaceColorMap);
    expect(graph.order).toBe(3);
    expect(graph.size).toBe(3);

    expect(graph.getNodeAttribute(nodes[0]!.id, "baseColor")).toBe("#123456");
    expect(graph.getNodeAttribute(nodes[0]!.id, "size")).toBeGreaterThan(
      graph.getNodeAttribute(nodes[1]!.id, "size"),
    );

    graph.forEachNode((_key, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
    });

    expect(graph.getEdgeAttribute("edge_explicit", "color")).toBe(resolveEdgeColorByKind("explicit", palette));
    expect(graph.getEdgeAttribute("edge_semantic", "gapSize")).toBe(6);
    expect(graph.getEdgeAttribute("edge_explicit", "gapSize")).toBe(0);
    expect(graph.getEdgeAttribute("edge_mirror", "size")).toBe(1.9);
  });
});
