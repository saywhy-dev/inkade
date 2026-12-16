import "../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  type WorkspaceGraphEdge,
  type WorkspaceGraphNode,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import React, { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../test-utils/render-with-app.tsx";

type GraphPageModule = typeof import("./GraphPage.tsx");

function makeGraphNode(
  id: string,
  overrides: Partial<WorkspaceGraphNode> = {},
): WorkspaceGraphNode {
  return {
    id: asDocumentId(id),
    entityType: "document",
    title: `Doc ${id}`,
    slug: id,
    kind: "article",
    spaceId: asSpaceId("spc_a"),
    tags: [],
    updatedAt: "2026-12-01T00:00:00.000Z",
    degree: 1,
    ...overrides,
  };
}

function makeGraphEdge(
  id: string,
  source: string,
  target: string,
  overrides: Partial<WorkspaceGraphEdge> = {},
): WorkspaceGraphEdge {
  return {
    id,
    sourceType: "document",
    source: asDocumentId(source),
    targetType: "document",
    target: asDocumentId(target),
    kind: "explicit",
    weight: 1,
    ...overrides,
  };
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe("GraphPage topology construction & isolated-node filtering", () => {
  const prevWebGl2Descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebGL2RenderingContext");
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let graphMod: GraphPageModule;
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeAll(async () => {
    if (typeof (globalThis as Record<string, unknown>).WebGL2RenderingContext === "undefined") {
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
    graphMod = await import("./GraphPage.tsx");
  });

  afterAll(() => {
    if (prevWebGl2Descriptor) {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", prevWebGl2Descriptor);
    } else {
      delete (globalThis as Record<string, unknown>).WebGL2RenderingContext;
    }
  });

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    Object.defineProperty(window, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1280,
    });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).scrollTo;
    }
    harness?.cleanup();
    harness = null;
  });

  it("builds multi-edge topology, styles edge kinds, drops dangling edges, and assigns finite coordinates", () => {
    const palette = graphMod.resolveGraphThemePalette("inkade", "normal", "light", null);
    expect(palette.series.length).toBeGreaterThan(0);

    const spaceColorMap = new Map([
      [asSpaceId("spc_a"), "#112233"],
      [asSpaceId("spc_b"), "#445566"],
    ]);

    const nodes: WorkspaceGraphNode[] = [
      makeGraphNode("doc_hub", { title: "Hub Document", spaceId: asSpaceId("spc_a"), degree: 4 }),
      makeGraphNode("doc_mirror", { title: "Mirror Note", spaceId: asSpaceId("spc_b"), degree: 2 }),
      makeGraphNode("doc_leaf", { title: "Leaf Clip", spaceId: asSpaceId("spc_unmapped"), degree: 1 }),
      makeGraphNode("doc_iso", { title: "Isolated Memo", spaceId: asSpaceId("spc_a"), degree: 0 }),
    ];

    const edges: WorkspaceGraphEdge[] = [
      makeGraphEdge("e_explicit", "doc_hub", "doc_mirror", { kind: "explicit", weight: 1 }),
      // Parallel semantic edge between the same pair must coexist in MultiGraph
      makeGraphEdge("e_semantic", "doc_hub", "doc_mirror", { kind: "semantic", weight: 0.82 }),
      makeGraphEdge("e_mirror", "doc_hub", "doc_leaf", { kind: "mirror", weight: 1 }),
      // Dangling edge targeting a node absent from `nodes` must be dropped safely
      makeGraphEdge("e_dangling", "doc_hub", "doc_filtered_out", { kind: "explicit", weight: 1 }),
    ];

    const graph = graphMod.buildGraphologyInstance(nodes, edges, palette, spaceColorMap);

    expect(graph.order).toBe(4);
    expect(graph.size).toBe(3);
    expect(graph.hasEdge("e_explicit")).toBe(true);
    expect(graph.hasEdge("e_semantic")).toBe(true);
    expect(graph.hasEdge("e_mirror")).toBe(true);
    expect(graph.hasEdge("e_dangling")).toBe(false);

    const hubAttrs = graph.getNodeAttributes("doc_hub");
    const isoAttrs = graph.getNodeAttributes("doc_iso");
    expect(hubAttrs.color).toBe("#112233");
    expect(hubAttrs.size).toBeCloseTo(6 + Math.min(13, Math.sqrt(4) * 3.2), 5);
    expect(isoAttrs.size).toBeCloseTo(6 + Math.min(13, Math.sqrt(1) * 3.2), 5);
    expect(graph.getNodeAttributes("doc_mirror").color).toBe("#445566");
    expect(graph.getNodeAttributes("doc_leaf").color).toBeTruthy();

    expect(graph.getEdgeAttributes("e_explicit")).toMatchObject({
      size: 1.5,
      color: palette.explicitEdge,
      edgeKind: "explicit",
      gapSize: 0,
    });
    expect(graph.getEdgeAttributes("e_mirror")).toMatchObject({
      size: 1.9,
      color: palette.mirrorEdge,
      edgeKind: "mirror",
      gapSize: 0,
    });
    expect(graph.getEdgeAttributes("e_semantic")).toMatchObject({
      size: 1.2,
      color: palette.semanticEdge,
      edgeKind: "semantic",
      dashSize: 7,
      gapSize: 6,
    });

    graph.forEachNode((_key, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
    });
  });

  it("handles isolated-only graphs without edges and truncates date/long titles on narrow viewports", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 390,
    });

    const palette = graphMod.resolveGraphThemePalette("inkade", "normal", "dark", null);
    const isolatedNodes: WorkspaceGraphNode[] = [
      makeGraphNode("doc_iso_1", { title: "Daily · 2026-12-05", degree: 0 }),
      makeGraphNode("doc_iso_2", { title: "2026年12月5日 复盘", degree: 0 }),
      makeGraphNode("doc_iso_3", { title: "Very Long Isolated Document Title", degree: 0 }),
      makeGraphNode("doc_iso_4", { title: "Short Title", degree: 0 }),
    ];

    const graph = graphMod.buildGraphologyInstance(isolatedNodes, [], palette, new Map());

    expect(graph.order).toBe(4);
    expect(graph.size).toBe(0);
    expect(graph.getNodeAttribute("doc_iso_1", "label")).toBe("12-05");
    expect(graph.getNodeAttribute("doc_iso_2", "label")).toBe("12/5");
    expect(graph.getNodeAttribute("doc_iso_3", "label")).toBe("Very Long Is…");
    expect(graph.getNodeAttribute("doc_iso_4", "label")).toBe("Short Title");

    const coords: Array<[number, number]> = [];
    graph.forEachNode((_key, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
      coords.push([attrs.x, attrs.y]);
    });
    const uniqueCoords = new Set(coords.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`));
    expect(uniqueCoords.size).toBeGreaterThan(1);
  });

  it("propagates includeIsolated and includeSemantic switch toggles to workspace graph queries", async () => {
    const requestedUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(
          new Response(JSON.stringify({ spaces: [makeTestSpace()] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/workspace/graph")) {
        return Promise.resolve(
          new Response(JSON.stringify({ nodes: [], edges: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const rootRoute = createRootRoute({
      component: () => React.createElement(graphMod.GraphPage),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/graph"] }),
    });

    mounted = await renderWithApp(React.createElement(RouterProvider, { router }), {
      container: harness!.container,
      client,
    });
    await flushUi(8);

    const graphRequests = () => requestedUrls.filter((u) => u.includes("/api/v1/workspace/graph"));
    expect(graphRequests().length).toBeGreaterThanOrEqual(1);
    // Day-30 hairball guard: semantic + isolated edges stay off until asked for.
    expect(graphRequests()[0]).toContain("includeSemantic=false");
    expect(graphRequests()[0]).toContain("includeIsolated=false");
    // The bounded scope is spelled out instead of silently hiding notes.
    expect(harness!.container.querySelector('[data-testid="graph-scope-banner"]')).not.toBeNull();

    const switches = Array.from(harness!.container.querySelectorAll<HTMLElement>('[role="switch"]'));
    expect(switches.length).toBeGreaterThanOrEqual(2);
    const semanticSwitch = switches[0]!;
    const isolatedSwitch = switches[1]!;

    await act(async () => {
      isolatedSwitch.click();
      await Promise.resolve();
    });
    await flushUi(8);

    expect(graphRequests().some((u) => u.includes("includeIsolated=true"))).toBe(true);

    await act(async () => {
      semanticSwitch.click();
      await Promise.resolve();
    });
    await flushUi(8);

    expect(
      graphRequests().some(
        (u) => u.includes("includeSemantic=true") && u.includes("includeIsolated=true"),
      ),
    ).toBe(true);
  });

  it("preserves focusSpaceId when urlState syncs without explicit spaceId", async () => {
    const requestedUrls: string[] = [];
    const focusedSpace = makeTestSpace({ id: asSpaceId("spc_focused"), name: "Focused Space" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(
          new Response(JSON.stringify({ spaces: [focusedSpace] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/workspace/graph")) {
        return Promise.resolve(
          new Response(JSON.stringify({ nodes: [], edges: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    function FocusedGraphHarness(): React.ReactElement {
      const [q, setQ] = React.useState("");
      React.useEffect(() => {
        (globalThis as Record<string, unknown>)["__setGraphTestQ"] = setQ;
        return () => {
          delete (globalThis as Record<string, unknown>)["__setGraphTestQ"];
        };
      }, []);
      return React.createElement<import("./GraphPage.tsx").GraphPageProps>(graphMod.GraphPage, {
        focusSpaceId: focusedSpace.id,
        urlState: { q },
      });
    }

    const rootRoute = createRootRoute({
      component: FocusedGraphHarness,
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/graph"] }),
    });

    mounted = await renderWithApp(React.createElement(RouterProvider, { router }), {
      container: harness!.container,
      client,
    });
    await flushUi(8);

    const graphRequests = () => requestedUrls.filter((u) => u.includes("/api/v1/workspace/graph"));
    expect(graphRequests().some((u) => u.includes(`spaceId=${focusedSpace.id}`))).toBe(true);

    const beforeCount = graphRequests().length;
    await act(async () => {
      const setQ = (globalThis as Record<string, unknown>)["__setGraphTestQ"] as ((val: string) => void) | undefined;
      setQ?.("notes");
      await Promise.resolve();
    });
    await flushUi(8);

    const afterRequests = graphRequests().slice(beforeCount);
    expect(afterRequests.every((u) => u.includes(`spaceId=${focusedSpace.id}`))).toBe(true);
    expect(harness!.container.textContent).not.toContain("Workspace");
    expect(harness!.container.textContent).toContain("Focused Space");
  });
});
