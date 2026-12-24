import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  type WorkspaceGraphEdge,
  type WorkspaceGraphNode,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { GraphLegend } from "./GraphLegend.tsx";
import { GraphListView } from "./GraphListView.tsx";
import { GraphNodeDrawer } from "./GraphNodeDrawer.tsx";
import { resolveGraphThemePalette } from "./graph-theme.ts";
import { computeGraphNeighbors } from "./graph-neighbors.ts";
import { resolveGraphScope } from "./graph-scope.ts";
import { GraphToolbar } from "./GraphToolbar.tsx";
import { resolveGraphPrimaryNodeTarget } from "./graph-navigation.ts";
import { buildGraphNodeContextMenuEntries } from "../../features/shell/EntityContextMenus.tsx";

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
  let resolveGraphRestorableCamera: typeof import("../GraphPage.tsx").resolveGraphRestorableCamera;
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
    ({ resolveGraphRestorableCamera } = await import("../GraphPage.tsx"));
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
        onClearFilters={() => {}}
        onKindFilterChange={() => {}}
        onResetCamera={() => {}}
        onRunLayout={() => {}}
        onSearchQueryChange={() => {}}
        onSpaceFilterChange={() => {}}
        onTagFilterChange={() => {}}
        onToggleScopeExpanded={() => {}}
        scope={resolveGraphScope({ nodes: [], edges: [], expanded: false })}
        scopeExpanded={false}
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
      expect(h.container.textContent).toContain("12 nodes · 5 connections");
      expect(h.container.textContent).not.toContain("notes");

      const switches = Array.from(h.container.querySelectorAll<HTMLElement>('[role="switch"]'));
      expect(switches).toHaveLength(2);
      expect(switches[0]?.getAttribute("aria-label")).toBe("Semantic Links");
      expect(switches[1]?.getAttribute("aria-label")).toBe("Show Isolated");

      // Neither switch label wrapper carries a heavy pill border box
      const semanticLabel = switches[0]?.closest("label");
      const isolatedLabel = switches[1]?.closest("label");
      expect(semanticLabel?.className).not.toContain("border");
      expect(isolatedLabel?.className).not.toContain("border");

      // #15 [V3]: Search InputGroup and FilterSelect triggers share the exact sm:h-7 (28px) height contract
      const searchGroup = h.container
        .querySelector('[data-testid="graph-search-input"]')
        ?.closest('[data-slot="root"]');
      const spaceSelect = h.container.querySelector('[data-testid="graph-filter-space"]');
      expect(searchGroup?.className).toContain("sm:h-7");
      expect(spaceSelect?.className).toContain("sm:h-7");

      // The default bounded scope is explained in the toolbar, with a one-click escape hatch.
      const banner = h.container.querySelector('[data-testid="graph-scope-banner"]');
      expect(banner).not.toBeNull();
      expect(h.container.querySelector('[data-testid="graph-scope-toggle"]')).not.toBeNull();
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

  it("preserves neighbor direction and visible quotes through computeGraphNeighbors and GraphNodeDrawer", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const queryClient = createTestQueryClient();
    const makeTitleNode = (id: string, title: string): WorkspaceGraphNode => ({
      ...makeNode(id, "spc_res"),
      title,
    });
    const selected = makeTitleNode("doc_a", "Center");
    const mutual = makeTitleNode("doc_b", "Mutual Note");
    const incoming = makeTitleNode("doc_c", "Incoming Note");
    const outgoing = makeTitleNode("doc_e", "Outgoing Note");
    const semantic = makeTitleNode("doc_d", "Semantic Note");
    const nodeById = new Map(
      [selected, mutual, incoming, outgoing, semantic].map((node) => [node.id, node]),
    );
    const edges: WorkspaceGraphEdge[] = [
      {
        id: "edge_out_b",
        sourceType: "document",
        source: "doc_a",
        targetType: "document",
        target: "doc_b",
        kind: "explicit",
        weight: 1,
        anchorText: "Outgoing quote B",
        evidenceQuote: "Outgoing quote B",
      },
      {
        id: "edge_in_b",
        sourceType: "document",
        source: "doc_b",
        targetType: "document",
        target: "doc_a",
        kind: "explicit",
        weight: 1,
        anchorText: "Incoming quote B",
        evidenceQuote: "Incoming quote B",
      },
      {
        id: "edge_in_c",
        sourceType: "document",
        source: "doc_c",
        targetType: "document",
        target: "doc_a",
        kind: "explicit",
        weight: 1,
        anchorText: "Incoming quote C",
        evidenceQuote: "Incoming quote C",
      },
      {
        id: "edge_out_e",
        sourceType: "document",
        source: "doc_a",
        targetType: "document",
        target: "doc_e",
        kind: "explicit",
        weight: 1,
        anchorText: "Outgoing quote E",
        evidenceQuote: "Outgoing quote E",
      },
      {
        id: "edge_semantic_d",
        sourceType: "document",
        source: "doc_a",
        targetType: "document",
        target: "doc_d",
        kind: "semantic",
        weight: 0.77,
      },
    ];
    const groups = computeGraphNeighbors(selected, edges, nodeById);
    expect(groups.directNeighbors).toHaveLength(3);
    const mutualNeighbor = groups.directNeighbors.find((entry) => entry.node.id === "doc_b");
    expect(mutualNeighbor?.direction).toBe("both");
    expect(mutualNeighbor?.quotes).toEqual(["Outgoing quote B", "Incoming quote B"]);
    expect(groups.directNeighbors.find((entry) => entry.node.id === "doc_c")?.direction).toBe("in");
    expect(groups.directNeighbors.find((entry) => entry.node.id === "doc_e")?.direction).toBe("out");
    expect(groups.semanticNeighbors).toHaveLength(1);
    expect(groups.semanticNeighbors[0]?.node.id).toBe("doc_d");

    let closed = 0;
    const handle = await renderWithApp(
      <GraphNodeDrawer
        directNeighbors={groups.directNeighbors}
        excerpt="Center excerpt"
        excerptPending={false}
        kindLabels={{ article: "Article", outline: "Outline", clip: "Clip" }}
        linkPending={false}
        onClose={() => { closed += 1; }}
        onLinkSemantic={() => {}}
        onOpenPrimary={() => {}}
        onOpenSplit={() => {}}
        onSelectNode={() => {}}
        selectedNode={selected}
        semanticNeighbors={groups.semanticNeighbors}
        spaceNameMap={new Map([[asSpaceId("spc_res"), "Research"]])}
      />,
      { container: h.container, queryClient },
    );
    try {
      const directionBadges = Array.from(
        h.container.querySelectorAll<HTMLElement>("[data-direction]"),
      ).map((el) => el.getAttribute("data-direction"));
      expect(directionBadges).toContain("both");
      expect(directionBadges).toContain("in");
      expect(directionBadges).toContain("out");
      expect(h.container.textContent).toContain("Mutual");
      expect(h.container.textContent).toContain("Outgoing quote B");
      expect(h.container.textContent).toContain("Incoming quote C");
      expect(h.container.textContent).toContain("Suggested Semantic Links");
      expect(h.container.textContent).toContain("Semantic Note");
      const closeBtn = h.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close preview"]',
      );
      expect(closeBtn).not.toBeNull();
      expect(closeBtn?.getAttribute("data-inkade-size")).toBe("icon-sm");
      expect(closeBtn?.getAttribute("data-touch-expand")).toBe("true");
      act(() => { closeBtn?.click(); });
      expect(closed).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("deep-links task nodes by stable taskId and keeps dark fallbacks semantic", () => {
    const taskNode: WorkspaceGraphNode = {
      ...makeNode("doc_task", "spc_res"),
      id: "tsk_graph_1",
      entityType: "task",
      title: "Graph Task",
    };
    expect(resolveGraphPrimaryNodeTarget(taskNode)).toEqual({
      kind: "task",
      taskId: asTaskId("tsk_graph_1"),
    });

    const darkPalette = resolveGraphThemePalette("inkade", "normal", "dark", null);
    expect(darkPalette.canvasBg).not.toBe("#ffffff");
    expect(darkPalette.labelColor).not.toBe("#111111");
    expect(darkPalette.labelBg).toContain("rgba(11, 11, 12");
  });

  it("provides semi-transparent labelBackgroundColor and labelBackgroundPadding in Sigma node styles", () => {
    const palette = resolveGraphThemePalette("inkade", "normal", "light", null);
    expect(palette.labelBg).toBe("rgba(255, 255, 255, 0.86)");

    const paletteRef: React.RefObject<typeof palette> = { current: palette };
    const options = buildGraphSigmaOptions(paletteRef);
    expect(typeof options.styles.nodes.labelBackgroundColor).toBe("function");
    expect(options.styles.nodes.labelBackgroundColor()).toBe("rgba(255, 255, 255, 0.86)");
    expect(options.styles.nodes.labelBackgroundPadding).toBeGreaterThanOrEqual(2);
    expect(options.settings.stagePadding).toBeGreaterThanOrEqual(100);
  });

  it("scopes GraphNodeDrawer semantic link spinner strictly to pendingTargetId", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const queryClient = createTestQueryClient();
    const selected = { ...makeNode("doc_center", "spc_res"), title: "Center" };
    const semA = { ...makeNode("doc_sem_a", "spc_res"), title: "Semantic A" };
    const semB = { ...makeNode("doc_sem_b", "spc_res"), title: "Semantic B" };

    const handle = await renderWithApp(
      <GraphNodeDrawer
        directNeighbors={[]}
        excerpt={null}
        excerptPending={false}
        kindLabels={{ article: "Article", outline: "Outline", clip: "Clip" }}
        linkPending
        onClose={() => {}}
        onLinkSemantic={() => {}}
        onOpenPrimary={() => {}}
        onOpenSplit={() => {}}
        onSelectNode={() => {}}
        pendingTargetId={semA.id}
        selectedNode={selected}
        semanticNeighbors={[
          { node: semA, weight: 0.9, direction: "out" },
          { node: semB, weight: 0.8, direction: "in" },
        ]}
        spaceNameMap={new Map([[asSpaceId("spc_res"), "Research"]])}
      />,
      { container: h.container, queryClient },
    );
    try {
      const btnA = h.container.querySelector<HTMLButtonElement>(
        `[data-testid="graph-link-semantic-${semA.id}"]`,
      );
      const btnB = h.container.querySelector<HTMLButtonElement>(
        `[data-testid="graph-link-semantic-${semB.id}"]`,
      );
      expect(btnA?.hasAttribute("data-loading")).toBe(true);
      expect(btnB?.hasAttribute("data-loading")).toBe(false);
      expect(btnB?.disabled).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("guards Sigma camera restoration on matching layoutVersion, disables no-op primary open for custom entities, and omits mobile Split menu entry", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/graph", locale: "en-US" });
    initInkadeI18n("en-US");
    const h = harness;
    const camera = { x: 1.5, y: -2.25, ratio: 0.65, angle: 0.1 };
    expect(
      resolveGraphRestorableCamera(
        {
          kind: "graph",
          camera,
          scopeExpanded: true,
          layoutVersion: "v1:3:doc_1,doc_2",
        },
        "v1:3:doc_1,doc_2",
      ),
    ).toEqual(camera);

    expect(
      resolveGraphRestorableCamera(
        {
          kind: "graph",
          camera,
          scopeExpanded: true,
          layoutVersion: "v1:2:doc_1",
        },
        "v1:3:doc_1,doc_2",
      ),
    ).toBeUndefined();

    const customNode: WorkspaceGraphNode = {
      ...makeNode("custom_obj_1", "spc_res"),
      id: "custom_obj_1",
      entityType: "custom:note",
      title: "Custom Graph Item",
    };
    expect(resolveGraphPrimaryNodeTarget(customNode)).toBeNull();

    // Custom entity context menu omits open-primary; mobile document context menu (< lg -> onOpenSplit=undefined) omits open-split.
    const customMenu = buildGraphNodeContextMenuEntries(
      {
        node: customNode,
        onInspectNode: () => {},
        onOpenPrimary: undefined,
        onOpenSplit: undefined,
      },
      t,
    );
    expect(customMenu.some((entry) => entry.id === "open-primary")).toBe(false);
    expect(customMenu.some((entry) => entry.id === "open-split")).toBe(false);

    const docNode = makeNode("doc_menu_1", "spc_res");
    const mobileDocMenu = buildGraphNodeContextMenuEntries(
      {
        node: docNode,
        onInspectNode: () => {},
        onOpenPrimary: () => {},
        onOpenSplit: undefined,
      },
      t,
    );
    expect(mobileDocMenu.some((entry) => entry.id === "open-primary")).toBe(true);
    expect(mobileDocMenu.some((entry) => entry.id === "open-split")).toBe(false);

    const desktopDocMenu = buildGraphNodeContextMenuEntries(
      {
        node: docNode,
        onInspectNode: () => {},
        onOpenPrimary: () => {},
        onOpenSplit: () => {},
      },
      t,
    );
    expect(desktopDocMenu.some((entry) => entry.id === "open-split")).toBe(true);

    // GraphNodeDrawer disables primary open button for custom entities and prevents onOpenPrimary calls.
    let primaryOpened = 0;
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <GraphNodeDrawer
        buildNodeMenuItems={() => []}
        directNeighbors={[]}
        excerpt={null}
        excerptPending={false}
        kindLabels={{ outline: "Outline", article: "Article", clip: "Clip" }}
        linkPending={false}
        onClose={() => {}}
        onLinkSemantic={() => {}}
        onOpenPrimary={() => {
          primaryOpened += 1;
        }}
        onOpenSplit={() => {}}
        onSelectNode={() => {}}
        selectedNode={customNode}
        semanticNeighbors={[]}
        spaceNameMap={new Map([[asSpaceId("spc_res"), "Research"]])}
      />,
      { container: h.container, queryClient },
    );
    try {
      const openBtn = h.container.querySelector<HTMLButtonElement>(
        '[data-testid="graph-drawer-open-primary"]',
      );
      expect(openBtn).not.toBeNull();
      expect(openBtn?.disabled).toBe(true);
      act(() => {
        openBtn?.click();
      });
      expect(primaryOpened).toBe(0);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("separates graph palette roles, aligns semanticEdge fallback to amber, and uses warning badge in GraphListView", async () => {
    const light = resolveGraphThemePalette("inkade", "default", "light", null);
    const dark = resolveGraphThemePalette("inkade", "default", "dark", null);

    for (const p of [light, dark]) {
      expect(p.explicitEdge).not.toBe(p.dimEdge);
      expect(p.explicitEdge).not.toBe(p.dimNode);
      expect(p.dimEdge).not.toBe(p.dimNode);
      expect(p.highlightNode).not.toBe(p.defaultNode);
      expect(p.highlightNode).not.toBe(p.series[0]);
      // Semantic fallback is amber (aligned with --warning), never legacy purple #7c3aed
      expect(p.semanticEdge.toLowerCase()).not.toBe("#7c3aed");
    }
    expect(light.semanticEdge.toLowerCase()).toBe("#d97706");
    expect(dark.semanticEdge.toLowerCase()).toBe("#fbbf24");

    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const probe = h.document.createElement("div");
    probe.style.setProperty("--background", "#ffffff");
    probe.style.setProperty("--foreground", "#111111");
    probe.style.setProperty("--card", "#faf9f6");
    probe.style.setProperty("--muted-foreground", "#666a71");
    probe.style.setProperty("--success", "#10b981");
    probe.style.setProperty("--warning", "#f59e0b");
    probe.style.setProperty("--border", "rgba(0, 0, 0, 0.068)");
    probe.style.setProperty("--input", "rgba(0, 0, 0, 0.11)");
    probe.style.setProperty("--primary", "#18181b");
    probe.style.setProperty("--secondary-foreground", "#3f3f46");
    probe.style.setProperty("--info", "#3b82f6");
    h.document.body.appendChild(probe);

    const runtimeLight = resolveGraphThemePalette("inkade", "default", "light", probe);
    expect(runtimeLight.explicitEdge).not.toBe(runtimeLight.dimEdge);
    expect(runtimeLight.explicitEdge).not.toBe(runtimeLight.dimNode);
    expect(runtimeLight.highlightNode).not.toBe(runtimeLight.defaultNode);
    expect(runtimeLight.highlightNode).not.toBe(runtimeLight.series[0]);

    const nodeA = makeNode("doc_sem_1", "spc_res");
    const nodeB = makeNode("doc_sem_2", "spc_res");
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <GraphListView
        edges={[
          {
            id: "edge_sem_1",
            sourceType: "document",
            source: nodeA.id,
            targetType: "document",
            target: nodeB.id,
            kind: "semantic",
            weight: 0.85,
          },
        ]}
        nodes={[nodeA, nodeB]}
        onOpenPrimary={() => {}}
        onSelectNode={() => {}}
        selectedNodeId={null}
        spaceNameMap={new Map([[asSpaceId("spc_res"), "Research"]])}
      />,
      { container: h.container, queryClient },
    );
    try {
      const semanticBadge = Array.from(
        h.container.querySelectorAll<HTMLElement>("[data-inkade-size]"),
      ).find((el) => el.textContent?.includes("1 suggested"));
      expect(semanticBadge).toBeDefined();
      expect(
        semanticBadge?.getAttribute("data-color") === "yellow" ||
          semanticBadge?.className.includes("yellow") ||
          semanticBadge?.className.includes("amber"),
      ).toBe(true);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders zoom buttons, visible narrow tag filter, clear-filters xs alignment, Escape drawer close, safe fallbacks, and GraphListView empty CTAs (W5-05)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const queryClient = createTestQueryClient();
    const space = makeTestSpace({ id: asSpaceId("spc_res"), name: "Research" });
    let zoomInCount = 0;
    let zoomOutCount = 0;
    let drawerClosed = 0;
    let clearedCount = 0;
    let shownIsolated = 0;

    const handle = await renderWithApp(
      <GraphToolbar
        availableTags={[]}
        edgeCount={0}
        includeIsolated
        includeSemantic={false}
        kindFilter={null}
        nodeCount={0}
        onClearFilters={() => { clearedCount += 1; }}
        onIncludeIsolatedChange={() => {}}
        onIncludeSemanticChange={() => {}}
        onKindFilterChange={() => {}}
        onResetCamera={() => {}}
        onRunLayout={() => {}}
        onSearchQueryChange={() => {}}
        onSpaceFilterChange={() => {}}
        onTagFilterChange={() => {}}
        onToggleScopeExpanded={() => {}}
        onZoomIn={() => { zoomInCount += 1; }}
        onZoomOut={() => { zoomOutCount += 1; }}
        scope={resolveGraphScope({ nodes: [], edges: [], expanded: false })}
        scopeExpanded={false}
        searchQuery=""
        spaceFilter={null}
        spaces={[space]}
        tagFilter="orphan-url-tag"
      />,
      { container: h.container, queryClient },
    );

    try {
      const zoomInBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="graph-zoom-in"]');
      const zoomOutBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="graph-zoom-out"]');
      expect(zoomInBtn?.getAttribute("aria-label")).toBe("Zoom in");
      expect(zoomOutBtn?.getAttribute("aria-label")).toBe("Zoom out");
      expect(zoomInBtn?.getAttribute("data-inkade-size")).toBe("icon-xs");
      act(() => {
        zoomInBtn?.click();
        zoomOutBtn?.click();
      });
      expect(zoomInCount).toBe(1);
      expect(zoomOutCount).toBe(1);

      const tagSelect = h.container.querySelector('[data-testid="graph-filter-tag"]');
      expect(tagSelect).not.toBeNull();
      expect(tagSelect?.className).not.toContain("hidden");
      expect(tagSelect?.textContent).toContain("#orphan-url-tag");

      const clearBtn = h.container.querySelector('[data-testid="graph-clear-filters"]');
      expect(clearBtn?.getAttribute("data-inkade-size")).toBe("xs");
      expect(clearBtn?.className).toContain("sm:h-7");

      // GraphNodeDrawer Escape close + untitled semantic fallback + unknownSpace fallback + z-index above legend
      const selected = { ...makeNode("doc_esc", "spc_missing"), title: "   " };
      const untitledSem = { ...makeNode("doc_sem_blank", "spc_missing"), title: "" };
      await handle.rerender(
        <GraphNodeDrawer
          directNeighbors={[]}
          excerpt={null}
          excerptPending={false}
          kindLabels={{ article: "Article", outline: "Outline", clip: "Clip" }}
          linkPending={false}
          onClose={() => { drawerClosed += 1; }}
          onLinkSemantic={() => {}}
          onOpenPrimary={() => {}}
          onOpenSplit={() => {}}
          onSelectNode={() => {}}
          selectedNode={selected}
          semanticNeighbors={[{ node: untitledSem, weight: 0.8, direction: "out" }]}
          spaceNameMap={new Map()}
        />,
      );
      const drawer = h.container.querySelector('[data-slot="graph-node-drawer"]');
      expect(drawer?.className).toContain("sm:bottom-3");
      expect(drawer?.className).toContain("z-[calc(var(--z-graph-legend)+1)]");
      expect(drawer?.textContent).toContain("Unknown space");
      expect(drawer?.textContent).not.toContain("spc_missing");
      expect(drawer?.textContent).toContain("Untitled");
      act(() => {
        h.window.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(drawerClosed).toBe(1);

      // GraphListView empty CTAs distinguish filter empty vs isolated hidden
      await handle.rerender(
        <GraphListView
          edges={[]}
          hasActiveFilters
          includeIsolated
          nodes={[]}
          onClearFilters={() => { clearedCount += 1; }}
          onOpenPrimary={() => {}}
          onSelectNode={() => {}}
          selectedNodeId={null}
          spaceNameMap={new Map()}
        />,
      );
      act(() => {
        h.container.querySelector<HTMLButtonElement>('[data-testid="graph-list-empty-clear-filters"]')?.click();
      });
      expect(clearedCount).toBe(1);

      await handle.rerender(
        <GraphListView
          edges={[]}
          hasActiveFilters={false}
          includeIsolated={false}
          nodes={[]}
          onOpenPrimary={() => {}}
          onSelectNode={() => {}}
          onShowIsolated={() => { shownIsolated += 1; }}
          selectedNodeId={null}
          spaceNameMap={new Map()}
        />,
      );
      act(() => {
        h.container.querySelector<HTMLButtonElement>('[data-testid="graph-list-empty-show-isolated"]')?.click();
      });
      expect(shownIsolated).toBe(1);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
