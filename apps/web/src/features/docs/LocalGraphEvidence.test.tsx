import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentGraph } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { LocalGraphPanel } from "./LocalGraphPanel.tsx";

const CENTER_ID = asDocumentId("doc_center");
const PEER_ID = asDocumentId("doc_peer");

function makeEvidenceGraph(): DocumentGraph {
  return {
    centerDocumentId: CENTER_ID,
    nodes: [
      {
        id: CENTER_ID,
        title: "Center Note",
        slug: "center-note",
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        tags: [],
        depth: 0,
      },
      {
        id: PEER_ID,
        title: "Peer Note",
        slug: "peer-note",
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        tags: [],
        depth: 1,
      },
    ],
    edges: [
      {
        id: "edge_quote",
        sourceDocumentId: CENTER_ID,
        targetDocumentId: PEER_ID,
        anchorText: "quoted anchor",
        kind: "link",
        relationKind: "wikilink",
        direction: "out",
        evidenceQuote: "Original quoted sentence from center",
      },
      {
        id: "semantic:doc_center:doc_peer",
        sourceDocumentId: CENTER_ID,
        targetDocumentId: PEER_ID,
        anchorText: null,
        kind: "semantic",
        relationKind: null,
        direction: "out",
        evidenceQuote: null,
        weight: 0.82,
      },
    ],
  };
}

describe("LocalGraphPanel edge evidence", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("distinguishes link and semantic edges and reveals directional quote evidence on click", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const openedIds: string[] = [];
    const handle = await renderWithApp(
      <LocalGraphPanel
        depth={1}
        graph={makeEvidenceGraph()}
        onSelectDocument={(documentId) => openedIds.push(documentId)}
      />,
      { container: harness.container, queryClient: createTestQueryClient() },
    );
    try {
      const linkLine = harness.container.querySelector('[data-edge-id="edge_quote"]');
      const semanticLine = harness.container.querySelector(
        '[data-edge-id="semantic:doc_center:doc_peer"]',
      );
      expect(linkLine?.getAttribute("data-edge-kind")).toBe("link");
      expect(linkLine?.getAttribute("marker-end")).toContain("inkade-local-graph-arrow");
      expect(linkLine?.getAttribute("stroke-dasharray")).toBeNull();
      expect(semanticLine?.getAttribute("data-edge-kind")).toBe("semantic");
      expect(semanticLine?.getAttribute("stroke-dasharray")).toBe("5 4");
      expect(semanticLine?.getAttribute("marker-end")).toBeNull();
      expect(harness.container.querySelectorAll("[data-edge-hit]")).toHaveLength(2);

      const linkHit = harness.container.querySelector('[data-edge-hit="edge_quote"]');
      expect(linkHit?.getAttribute("role")).toBe("button");
      expect(linkHit?.getAttribute("tabindex")).toBe("0");
      expect(linkHit?.getAttribute("aria-label")).toContain("Center Note");
      act(() => {
        linkHit?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      const card = harness.container.querySelector('[data-testid="local-graph-edge-evidence"]');
      expect(card).not.toBeNull();
      expect(card?.textContent).toContain("Quoted Link");
      expect(card?.textContent).toContain("Original quoted sentence from center");
      expect(card?.textContent).toContain("Outgoing from this note");
      expect(card?.textContent).toContain("Center Note");
      expect(card?.textContent).toContain("Peer Note");

      const openRelated = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="local-graph-edge-open-related"]',
      );
      act(() => {
        openRelated?.click();
      });
      expect(openedIds).toEqual([PEER_ID]);

      const semanticHit = harness.container.querySelector(
        '[data-edge-hit="semantic:doc_center:doc_peer"]',
      );
      act(() => {
        semanticHit?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      const semanticCard = harness.container.querySelector(
        '[data-testid="local-graph-edge-evidence"]',
      );
      expect(semanticCard?.textContent).toContain("Semantic Similarity");
      expect(semanticCard?.textContent).toContain("Related by semantic similarity");
      expect(semanticCard?.textContent).toContain("82% similarity");
      expect(semanticCard?.textContent).not.toContain("Original quoted sentence from center");
    } finally {
      await handle.unmount();
    }
  });
});
