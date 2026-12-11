import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type WorkspaceGraphNode } from "@inkade/core";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { GraphLegend } from "./GraphLegend.tsx";
import { resolveGraphThemePalette } from "./graph-theme.ts";
import { GraphToolbar } from "./GraphToolbar.tsx";

function makeNode(id: string, spaceId: string): WorkspaceGraphNode {
  return {
    id: asDocumentId(id),
    entityType: "document",
    title: `Node ${id}`,
    slug: id,
    kind: "article",
    spaceId: asSpaceId(spaceId),
    tags: [],
    updatedAt: "2026-12-01T00:00:00.000Z",
    degree: 1,
  };
}

describe("Knowledge Graph Wave 3.3 remediation (h1, legend spaces, switches, label backdrop)", () => {
  const prevWebGl2Descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebGL2RenderingContext");
  let buildGraphSigmaOptions: typeof import("./graph-sigma.ts").buildGraphSigmaOptions;
  let harness: WebDomHarness | null = null;

  beforeAll(async () => {
    if (typeof (globalThis as Record<string, unknown>)["WebGL2RenderingContext"] === "undefined") {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", {
        configurable: true,
        writable: true,
        value: {
          BYTE: 0x1400,
          UNSIGNED_BYTE: 0x1401,
          SHORT: 0x1402,
          UNSIGNED_SHORT: 0x1403,
          INT: 0x1404,
          UNSIGNED_INT: 0x1405,
          FLOAT: 0x1406,
          POINTS: 0x0000,
          LINES: 0x0001,
          TRIANGLES: 0x0004,
        },
      });
    }
    ({ buildGraphSigmaOptions } = await import("./graph-sigma.ts"));
  });

  afterAll(() => {
    if (prevWebGl2Descriptor) {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", prevWebGl2Descriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["WebGL2RenderingContext"];
    }
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders h1 heading and borderless standard Switch controls in GraphToolbar", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const queryClient = createTestQueryClient();
    const space = makeTestSpace({ id: asSpaceId("spc_res"), name: "Research" });
    let semanticVal = true;
    let isolatedVal = true;

    const handle = await renderWithApp(
      <GraphToolbar
        availableTags={["sync"]}
        edgeCount={5}
        includeIsolated={isolatedVal}
        includeSemantic={semanticVal}
        kindFilter={null}
        nodeCount={12}
        onIncludeIsolatedChange={(next) => {
          isolatedVal = next;
        }}
        onIncludeSemanticChange={(next) => {
          semanticVal = next;
        }}
        onKindFilterChange={() => {}}
        onResetCamera={() => {}}
        onRunLayout={() => {}}
        onSearchQueryChange={() => {}}
        onSpaceFilterChange={() => {}}
        onTagFilterChange={() => {}}
        searchQuery=""
        spaceFilter={null}
        spaces={[space]}
        tagFilter={null}
      />,
      { container: h.container, queryClient },
    );

    try {
      const h1 = h.container.querySelector("h1");
      expect(h1?.textContent).toBe("Knowledge Graph");

      const switches = Array.from(h.container.querySelectorAll<HTMLElement>('[role="switch"]'));
      expect(switches).toHaveLength(2);
      expect(switches[0]?.getAttribute("aria-label")).toBe("Semantic Links");
      expect(switches[1]?.getAttribute("aria-label")).toBe("Show Isolated");

      // Neither switch label wrapper carries a heavy pill border box
      const semanticLabel = switches[0]?.closest("label");
      const isolatedLabel = switches[1]?.closest("label");
      expect(semanticLabel?.className).not.toContain("border");
      expect(isolatedLabel?.className).not.toContain("border");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders collapsible Spaces color legend decoding canvas node tints and toggles cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const queryClient = createTestQueryClient();
    const resSpace = makeTestSpace({ id: asSpaceId("spc_res"), name: "Research", slug: "research" });
    const projSpace = makeTestSpace({ id: asSpaceId("spc_proj"), name: "Projects", slug: "projects" });
    const palette = resolveGraphThemePalette("inkade", "normal", "light", null);
    const spaceColorMap = new Map([
      [resSpace.id, "#2563eb"],
      [projSpace.id, "#059669"],
    ]);

    const handle = await renderWithApp(
      <GraphLegend
        hasSelectedNode={false}
        nodes={[makeNode("doc_1", resSpace.id), makeNode("doc_2", projSpace.id)]}
        palette={palette}
        spaceColorMap={spaceColorMap}
        spaces={[resSpace, projSpace]}
      />,
      { container: h.container, queryClient },
    );

    try {
      const toggleBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="graph-legend-spaces-toggle"]');
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
      expect(toggleBtn?.textContent).toContain("Spaces");
      expect(toggleBtn?.textContent).toContain("2");

      const list = h.container.querySelector('[data-testid="graph-legend-spaces-list"]');
      expect(list?.textContent).toContain("Research");
      expect(list?.textContent).toContain("Projects");

      act(() => {
        toggleBtn?.click();
      });
      expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
      expect(h.container.querySelector('[data-testid="graph-legend-spaces-list"]')).toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("provides semi-transparent labelBackgroundColor and labelBackgroundPadding in Sigma node styles", () => {
    const palette = resolveGraphThemePalette("inkade", "normal", "light", null);
    expect(palette.labelBg).toBe("rgba(255, 255, 255, 0.86)");

    const paletteRef: React.RefObject<typeof palette> = { current: palette };
    const options = buildGraphSigmaOptions(paletteRef);
    expect(typeof options.styles.nodes.labelBackgroundColor).toBe("function");
    expect(options.styles.nodes.labelBackgroundColor()).toBe("rgba(255, 255, 255, 0.86)");
    expect(options.styles.nodes.labelBackgroundPadding).toBeGreaterThanOrEqual(2);
  });
});
