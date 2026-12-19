import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { router } from "../../router.tsx";
import { APP_HOTKEYS } from "./app-hotkeys.ts";
import {
  WORKSPACE_BREADCRUMB_RULES,
  WORKSPACE_NAV_ITEMS,
} from "./workspace-commands.ts";
import { DEFAULT_ROUTE_STATIC_DATA, type WorkspaceRightRailKind } from "./route-meta.ts";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";

interface RouteNodeLike {
  readonly fullPath?: string | undefined;
  readonly path?: string | undefined;
  readonly staticData?: { readonly rightRailCapabilities?: readonly string[] | undefined } | undefined;
  readonly children?: readonly RouteNodeLike[] | undefined;
}

function collectRouteNodes(node: RouteNodeLike, out: RouteNodeLike[] = []): RouteNodeLike[] {
  out.push(node);
  for (const child of node.children ?? []) collectRouteNodes(child, out);
  return out;
}

const ROUTE_NODES = collectRouteNodes(router.routeTree as unknown as RouteNodeLike);
const ROUTE_PATHS = ROUTE_NODES.map((node) => node.fullPath ?? node.path ?? "");

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("retired Web Ask shell leaves zero residue", () => {
  test("no nav item, breadcrumb rule, or shortcut still targets the built-in Ask surface", () => {
    expect(WORKSPACE_NAV_ITEMS.map((item) => item.id)).not.toContain("ask" as never);
    expect(WORKSPACE_NAV_ITEMS.map((item) => item.routePath)).not.toContain("/ask");
    expect(WORKSPACE_BREADCRUMB_RULES.map((rule) => rule.id)).not.toContain("ask" as never);
    expect(WORKSPACE_BREADCRUMB_RULES.some((rule) => rule.exactPaths?.includes("/ask"))).toBe(false);

    const appEntries = Object.values(APP_HOTKEYS);
    const shortcutIds = appEntries.map((spec) => spec.id);
    expect(shortcutIds).not.toContain("cmd-shift-j" as never);
    expect(shortcutIds).not.toContain("go-ask" as never);
    expect(
      appEntries.some(
        (spec) => Array.isArray(spec.hotkey) && spec.hotkey[0] === "G" && spec.hotkey[1] === "A",
      ),
    ).toBe(false);
  });

  test("the live route tree has no `/ask` page and keeps the search landing route", () => {
    expect(ROUTE_PATHS).not.toContain("/ask");
    expect(ROUTE_PATHS).toContain("/search");
    for (const node of ROUTE_NODES) {
      expect(node.staticData?.rightRailCapabilities ?? []).not.toContain("ask");
    }
  });

  test("the right rail only exposes real, mounted panes (never a retired Ask slot)", () => {
    const kinds = DEFAULT_ROUTE_STATIC_DATA.rightRailCapabilities;
    expect(kinds).not.toContain("ask" as WorkspaceRightRailKind);
    expect([...kinds].sort()).toEqual(["inspector"]);
  });

  test("the shell store carries the ContextPack export draft instead of Ask prefill state", () => {
    const state = useWorkspaceShellStore.getState() as unknown as Record<string, unknown>;
    expect(state["askPrefill"]).toBeUndefined();
    expect(state["openAskWithScope"]).toBeUndefined();
    expect(state["clearAskPrefill"]).toBeUndefined();
    expect(state["contextPackExportDraft"]).toBeNull();
    expect(typeof state["openContextPackExport"]).toBe("function");
    expect(typeof state["closeContextPackExport"]).toBe("function");
  });

  test("opening and closing a ContextPack export keeps the dialog state single-sourced", () => {
    useWorkspaceShellStore.getState().openContextPackExport({
      source: "document",
      title: "Architecture spec",
      input: { documentIds: ["doc_spec"] },
    });
    expect(useWorkspaceShellStore.getState().contextPackExportDraft?.title).toBe("Architecture spec");

    useWorkspaceShellStore.getState().closeContextPackExport();
    expect(useWorkspaceShellStore.getState().contextPackExportDraft).toBeNull();
  });
});
