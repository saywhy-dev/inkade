import { describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId, type Space } from "@inkade/core";
import {
  buildSpaceHierarchy,
  flattenSpaceHierarchy,
  resolveSpaceParentChain,
} from "./space-hierarchy.ts";

function makeSpace(
  id: string,
  name: string,
  options: {
    readonly parentId?: string | null;
    readonly sortOrder?: number;
    readonly archivedAt?: string | null;
  } = {},
): Space {
  return {
    id: asSpaceId(id),
    workspaceId: asWorkspaceId("ws_1"),
    parentId: options.parentId ? asSpaceId(options.parentId) : null,
    name,
    slug: id,
    defaultKind: "article",
    sortOrder: options.sortOrder ?? 0,
    archivedAt: options.archivedAt ?? null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    icon: null,
    color: null,
    guidanceDocId: null,
  };
}

describe("space-hierarchy", () => {
  test("excludes archived spaces, sorts siblings by sortOrder then name, and reparents orphans to root", () => {
    const rootB = makeSpace("spc_b", "Beta", { sortOrder: 2 });
    const rootA = makeSpace("spc_a", "Alpha", { sortOrder: 1 });
    const childB = makeSpace("spc_child_b", "Second", { parentId: "spc_a", sortOrder: 2 });
    const childA = makeSpace("spc_child_a", "First", { parentId: "spc_a", sortOrder: 1 });
    const archivedParent = makeSpace("spc_arch", "Archived", {
      sortOrder: 0,
      archivedAt: "2026-11-02T00:00:00.000Z",
    });
    const childUnderArchived = makeSpace("spc_orphan", "Orphan", {
      parentId: "spc_arch",
      sortOrder: 3,
    });

    const tree = buildSpaceHierarchy([
      rootB,
      childB,
      childA,
      archivedParent,
      childUnderArchived,
      rootA,
    ]);

    expect(tree.map((n) => n.space.id)).toEqual([
      asSpaceId("spc_a"),
      asSpaceId("spc_b"),
      asSpaceId("spc_orphan"),
    ]);
    expect(tree[0]?.children.map((n) => n.space.id)).toEqual([
      asSpaceId("spc_child_a"),
      asSpaceId("spc_child_b"),
    ]);
  });

  test("flattens space hierarchy with depth and path labels without infinite recursion on cycles", () => {
    const parent = makeSpace("spc_p", "Engineering", { sortOrder: 0 });
    const child = makeSpace("spc_c", "RFCs", { parentId: "spc_p", sortOrder: 0 });
    const grandchild = makeSpace("spc_g", "2026", { parentId: "spc_c", sortOrder: 0 });
    const cyc1 = makeSpace("spc_x", "CycleX", { parentId: "spc_y" });
    const cyc2 = makeSpace("spc_y", "CycleY", { parentId: "spc_x" });

    const flat = flattenSpaceHierarchy([grandchild, child, parent, cyc1, cyc2]);
    expect(flat.map((item) => [item.space.id, item.depth, item.pathLabel])).toEqual([
      [asSpaceId("spc_p"), 0, "Engineering"],
      [asSpaceId("spc_c"), 1, "Engineering / RFCs"],
      [asSpaceId("spc_g"), 2, "Engineering / RFCs / 2026"],
    ]);
  });

  test("resolveSpaceParentChain returns ordered root-to-leaf ancestor chain and breaks cycles safely", () => {
    const root = makeSpace("spc_root", "Root");
    const sub = makeSpace("spc_sub", "Sub", { parentId: "spc_root" });
    const leaf = makeSpace("spc_leaf", "Leaf", { parentId: "spc_sub" });
    const cyc1 = makeSpace("spc_c1", "Cycle1", { parentId: "spc_c2" });
    const cyc2 = makeSpace("spc_c2", "Cycle2", { parentId: "spc_c1" });

    expect(
      resolveSpaceParentChain([leaf, root, sub], "spc_leaf").map((s) => s.id),
    ).toEqual([asSpaceId("spc_root"), asSpaceId("spc_sub"), asSpaceId("spc_leaf")]);
    expect(resolveSpaceParentChain([cyc1, cyc2], "spc_c1").map((s) => s.id)).toEqual([
      asSpaceId("spc_c2"),
      asSpaceId("spc_c1"),
    ]);
    expect(resolveSpaceParentChain([root], "spc_missing")).toEqual([]);
  });
});
