import { describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId, type Space } from "@inkade/core";
import { buildSpaceHierarchy, flattenSpaceHierarchy } from "./space-hierarchy.ts";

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
});
