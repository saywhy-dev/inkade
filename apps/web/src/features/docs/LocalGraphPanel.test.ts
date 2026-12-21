import { describe, expect, it } from "bun:test";
import { asDocumentId, asLinkId, asSpaceId, type DocumentGraph } from "@inkade/core";
import { SEMANTIC_PALETTE } from "@inkade/ui";
import { buildLocalGraphSimulationData } from "./LocalGraphPanel.tsx";

describe("LocalGraphPanel graph projection", () => {
  it("maps DocumentGraph nodes and edges with space colors and center node highlight", () => {
    const graph: DocumentGraph = {
      centerDocumentId: asDocumentId("doc_center"),
      nodes: [
        {
          id: asDocumentId("doc_center"),
          title: "Architecture",
          slug: "architecture",
          spaceId: asSpaceId("spc_res"),
          kind: "article",
          tags: ["arch"],
          depth: 0,
        },
        {
          id: asDocumentId("doc_hop1"),
          title: "Daily 2026-11-24",
          slug: "daily-2026-11-24",
          spaceId: asSpaceId("spc_daily"),
          kind: "outline",
          tags: [],
          depth: 1,
        },
        {
          id: asDocumentId("doc_hop2"),
          title: "Orphan Note",
          slug: "orphan",
          spaceId: asSpaceId("spc_res"),
          kind: "clip",
          tags: [],
          depth: 2,
        },
      ],
      edges: [
        {
          id: asLinkId("edge_1"),
          sourceDocumentId: asDocumentId("doc_hop1"),
          targetDocumentId: asDocumentId("doc_center"),
          anchorText: "ADR-009",
          kind: "link",
          relationKind: "wikilink",
          direction: "in",
          evidenceQuote: "Cross-referenced ADR-009",
        },
        {
          id: "semantic:doc_center:doc_hop2",
          sourceDocumentId: asDocumentId("doc_center"),
          targetDocumentId: asDocumentId("doc_hop2"),
          anchorText: null,
          kind: "semantic",
          relationKind: null,
          direction: "out",
          evidenceQuote: null,
          weight: 0.87,
        },
        {
          id: asLinkId("edge_dangling"),
          sourceDocumentId: asDocumentId("doc_center"),
          targetDocumentId: asDocumentId("doc_missing"),
          anchorText: null,
          kind: "link",
          relationKind: null,
          direction: "out",
          evidenceQuote: null,
        },
      ],
    };

    const { nodes, links } = buildLocalGraphSimulationData(graph, [
      { id: asSpaceId("spc_res"), color: "emerald" },
      { id: asSpaceId("spc_daily"), color: "amber" },
    ]);

    expect(nodes).toHaveLength(3);
    const center = nodes.find((n) => n.id === "doc_center");
    expect(center?.isCenter).toBe(true);
    expect(center?.colorHex).toBe(SEMANTIC_PALETTE.emerald.oklchBase);
    expect(center?.degree).toBe(3);

    const hop1 = nodes.find((n) => n.id === "doc_hop1");
    expect(hop1?.isCenter).toBe(false);
    expect(hop1?.colorHex).toBe(SEMANTIC_PALETTE.amber.oklchBase);

    // Dangling edges targeting missing nodes are filtered out safely
    expect(links).toHaveLength(2);
    expect(links[0]?.id).toBe("edge_1");
    expect(links[0]).toMatchObject({
      kind: "link",
      relationKind: "wikilink",
      direction: "in",
      evidenceQuote: "Cross-referenced ADR-009",
      sourceTitle: "Daily 2026-11-24",
      targetTitle: "Architecture",
    });
    expect(links[1]).toMatchObject({
      kind: "semantic",
      relationKind: null,
      direction: "out",
      evidenceQuote: null,
      weight: 0.87,
      sourceTitle: "Architecture",
      targetTitle: "Orphan Note",
    });
  });
});
