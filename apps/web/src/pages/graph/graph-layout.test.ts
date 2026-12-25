import { describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type SpaceId, type WorkspaceGraphEdge, type WorkspaceGraphNode } from "@inkade/core";
import { buildGraphologyInstance, resolveEdgeColorByKind, runGraphForceLayout } from "./graph-layout.ts";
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

  it("relayouts with the same parameters and re-runs relaxGraphNodeLabels without collapsing or overlapping", () => {
    const palette = resolveGraphThemePalette("light", "default", "light", null);
    const spaceA = asSpaceId("spc_alpha");
    const spaceColorMap = new Map<SpaceId, string>([[spaceA, "#123456"]]);
    const nodes: WorkspaceGraphNode[] = [
      { id: asDocumentId("doc_1"), entityType: "document", slug: "alpha-long-title", title: "Alpha Architecture Overview", kind: "article", spaceId: spaceA, degree: 12, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_2"), entityType: "document", slug: "beta-long-title", title: "Beta Protocol Specification", kind: "outline", spaceId: spaceA, degree: 8, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_3"), entityType: "document", slug: "gamma-long-title", title: "Gamma Runtime Diagnostics", kind: "clip", spaceId: spaceA, degree: 3, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_4"), entityType: "document", slug: "delta-long-title", title: "Delta Storage Engine Notes", kind: "article", spaceId: spaceA, degree: 1, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_5"), entityType: "document", slug: "epsilon-long-title", title: "Epsilon Sync Benchmarks", kind: "article", spaceId: spaceA, degree: 2, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
    ];
    const edges: WorkspaceGraphEdge[] = [
      { id: "e1", sourceType: "document", source: nodes[0]!.id, targetType: "document", target: nodes[1]!.id, kind: "explicit", weight: 1 },
      { id: "e2", sourceType: "document", source: nodes[0]!.id, targetType: "document", target: nodes[2]!.id, kind: "explicit", weight: 1 },
      { id: "e3", sourceType: "document", source: nodes[1]!.id, targetType: "document", target: nodes[3]!.id, kind: "explicit", weight: 1 },
      { id: "e4", sourceType: "document", source: nodes[2]!.id, targetType: "document", target: nodes[4]!.id, kind: "semantic", weight: 0.7 },
    ];

    const graph = buildGraphologyInstance(nodes, edges, palette, spaceColorMap);
    // Simulate a clustered/collapsing state before clicking Relayout.
    let nodeIdx = 0;
    graph.forEachNode((key) => {
      graph.setNodeAttribute(key, "x", nodeIdx * 0.5);
      graph.setNodeAttribute(key, "y", nodeIdx * 0.5);
      nodeIdx += 1;
    });
    runGraphForceLayout(graph, false);
    runGraphForceLayout(graph, false);

    const coords: Array<{ x: number; y: number; hw: number; hh: number }> = [];
    graph.forEachNode((_key, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
      const labelLen = Math.min(attrs.label.length, 52);
      coords.push({
        x: attrs.x,
        y: attrs.y,
        hw: labelLen * 4.1 + 30 + attrs.size * 0.5,
        hh: 46 + attrs.size,
      });
    });

    const spanX = Math.max(...coords.map((c) => c.x)) - Math.min(...coords.map((c) => c.x));
    const spanY = Math.max(...coords.map((c) => c.y)) - Math.min(...coords.map((c) => c.y));
    expect(Math.max(spanX, spanY)).toBeGreaterThan(200);

    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const a = coords[i]!;
        const b = coords[j]!;
        const ox = a.hw + b.hw - Math.abs(b.x - a.x);
        const oy = a.hh + b.hh - Math.abs(b.y - a.y);
        expect(ox <= 1e-6 || oy <= 1e-6).toBe(true);
      }
    }
  });

  it("centers 2-6 node low-data graphs near origin without scattering to stage corners", () => {
    const palette = resolveGraphThemePalette("light", "default", "light", null);
    const spaceA = asSpaceId("spc_alpha");
    const spaceColorMap = new Map<SpaceId, string>([[spaceA, "#123456"]]);

    const pairNodes: WorkspaceGraphNode[] = [
      { id: asDocumentId("doc_p1"), entityType: "document", slug: "p1", title: "Note A", kind: "article", spaceId: spaceA, degree: 0, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_p2"), entityType: "document", slug: "p2", title: "Note B", kind: "article", spaceId: spaceA, degree: 0, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
    ];
    const pairGraph = buildGraphologyInstance(pairNodes, [], palette, spaceColorMap);
    const pCoords: Array<{ x: number; y: number }> = [];
    pairGraph.forEachNode((_key, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
      pCoords.push({ x: attrs.x, y: attrs.y });
    });
    const pairMeanX = (pCoords[0]!.x + pCoords[1]!.x) / 2;
    const pairMeanY = (pCoords[0]!.y + pCoords[1]!.y) / 2;
    expect(Math.abs(pairMeanX)).toBeLessThan(1e-6);
    expect(Math.abs(pairMeanY)).toBeLessThan(1e-6);
    expect(Math.abs(pCoords[1]!.x - pCoords[0]!.x)).toBeLessThan(400);

    const fourNodes: WorkspaceGraphNode[] = Array.from({ length: 4 }, (_, idx) => ({
      id: asDocumentId(`doc_q${idx + 1}`),
      entityType: "document",
      slug: `q${idx + 1}`,
      title: `Compact Node ${idx + 1}`,
      kind: "article",
      spaceId: spaceA,
      degree: 0,
      tags: [],
      updatedAt: "2026-12-01T00:00:00.000Z",
    }));
    const fourGraph = buildGraphologyInstance(fourNodes, [], palette, spaceColorMap);
    const qCoords: Array<{ x: number; y: number }> = [];
    fourGraph.forEachNode((_key, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
      qCoords.push({ x: attrs.x, y: attrs.y });
    });
    const meanX = qCoords.reduce((acc, c) => acc + c.x, 0) / qCoords.length;
    const meanY = qCoords.reduce((acc, c) => acc + c.y, 0) / qCoords.length;
    const spanX = Math.max(...qCoords.map((c) => c.x)) - Math.min(...qCoords.map((c) => c.x));
    const spanY = Math.max(...qCoords.map((c) => c.y)) - Math.min(...qCoords.map((c) => c.y));
    expect(Math.abs(meanX)).toBeLessThan(1e-6);
    expect(Math.abs(meanY)).toBeLessThan(1e-6);
    expect(spanX).toBeLessThan(650);
    expect(spanY).toBeLessThan(500);
  });

  it("ignores duplicate edge IDs instead of throwing UsageGraphError (C-P1-33)", () => {
    const palette = resolveGraphThemePalette("light", "default", "light", null);
    const spaceA = asSpaceId("spc_alpha");
    const spaceColorMap = new Map<SpaceId, string>([[spaceA, "#123456"]]);
    const nodes: WorkspaceGraphNode[] = [
      { id: asDocumentId("doc_src"), entityType: "document", slug: "src", title: "Source", kind: "article", spaceId: spaceA, degree: 1, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: asDocumentId("doc_dst"), entityType: "document", slug: "dst", title: "Target", kind: "article", spaceId: spaceA, degree: 1, tags: [], updatedAt: "2026-12-01T00:00:00.000Z" },
    ];
    const dupEdges: WorkspaceGraphEdge[] = [
      { id: "document:doc_src->document:doc_dst:wikilink", sourceType: "document", source: nodes[0]!.id, targetType: "document", target: nodes[1]!.id, relationKind: "wikilink", kind: "explicit", weight: 1 },
      { id: "document:doc_src->document:doc_dst:wikilink", sourceType: "document", source: nodes[0]!.id, targetType: "document", target: nodes[1]!.id, relationKind: "wikilink", kind: "explicit", weight: 1 },
    ];
    const graph = buildGraphologyInstance(nodes, dupEdges, palette, spaceColorMap);
    expect(graph.order).toBe(2);
    expect(graph.size).toBe(1);
  });
});
