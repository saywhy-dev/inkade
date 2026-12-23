import { describe, expect, test } from "bun:test";
import {
  CORE_ENTITY_TYPES,
  ENTITY_REGISTRY,
  SYNC_LOCAL_INBOX_SPACE_ID,
} from "@inkade/core/pure";
import {
  buildMergeCollisionPlan,
  getEntityDependencyTier,
  getSortedEntityTypesByTier,
  MigrationParentCycleError,
  sortEntitiesTopologically,
  UnknownMigrationEntityTypeError,
} from "./topology.ts";

describe("migration-core topology", () => {
  test("sorts all syncable entity types strictly by ENTITY_REGISTRY Tier 0–6", () => {
    const shuffled = [
      CORE_ENTITY_TYPES.byKey.EntityTag,
      CORE_ENTITY_TYPES.byKey.Task,
      CORE_ENTITY_TYPES.byKey.Document,
      CORE_ENTITY_TYPES.byKey.Project,
      CORE_ENTITY_TYPES.byKey.WorkflowState,
      CORE_ENTITY_TYPES.byKey.Space,
      CORE_ENTITY_TYPES.byKey.Workspace,
      CORE_ENTITY_TYPES.byKey.EntityLink,
      CORE_ENTITY_TYPES.byKey.OutlineNode,
      CORE_ENTITY_TYPES.byKey.ProjectMilestone,
      CORE_ENTITY_TYPES.byKey.ObjectType,
      CORE_ENTITY_TYPES.byKey.AttachmentMeta,
      "custom:meeting_note",
    ];
    const sorted = getSortedEntityTypesByTier(shuffled);
    for (let i = 1; i < sorted.length; i += 1) {
      const prevTier = getEntityDependencyTier(sorted[i - 1]!);
      const currTier = getEntityDependencyTier(sorted[i]!);
      expect(currTier).toBeGreaterThanOrEqual(prevTier);
    }
    expect(sorted[0]).toBe(CORE_ENTITY_TYPES.byKey.Workspace);
    expect(getEntityDependencyTier(CORE_ENTITY_TYPES.byKey.Space)).toBe(
      ENTITY_REGISTRY.space.dependencyTier,
    );
    expect(getEntityDependencyTier("custom:meeting_note")).toBe(4);

    // Fails closed on unknown or derived entity types.
    expect(() => getEntityDependencyTier("entity_property_index")).toThrow(
      UnknownMigrationEntityTypeError,
    );
    expect(() => getEntityDependencyTier("nonexistent_type")).toThrow(
      UnknownMigrationEntityTypeError,
    );
  });

  test("orders parent entities before children deterministically regardless of input order", () => {
    const ordered = sortEntitiesTopologically([
      { entityType: "entity_comment", id: "cmt_child", data: { parentId: "cmt_root" } },
      { entityType: "entity_comment", id: "cmt_root", data: { parentId: null } },
      { entityType: "outline_node", id: "nod_mirror", data: { parentNodeId: "nod_parent", mirrorOfNodeId: "nod_orig" } },
      { entityType: "outline_node", id: "nod_parent", data: { parentNodeId: null } },
      { entityType: "outline_node", id: "nod_orig", data: { parentNodeId: null } },
      { entityType: "task", id: "tsk_leaf", data: { parentTaskId: "tsk_mid" } },
      { entityType: "task", id: "tsk_mid", data: { parentTaskId: "tsk_root" } },
      { entityType: "task", id: "tsk_root", data: { parentTaskId: null } },
      { entityType: "custom:spec", id: "obj_child", data: { parentId: "obj_parent" } },
      { entityType: "custom:spec", id: "obj_parent", data: { parentId: null } },
      { entityType: "space", id: "spc_sub", data: { parentId: "spc_top" } },
      { entityType: "space", id: "spc_top", data: { parentId: null } },
      { entityType: "workspace", id: "ws_1" },
    ]);

    const indexOf = (id: string): number => ordered.findIndex((item) => item.id === id);
    expect(indexOf("ws_1")).toBeLessThan(indexOf("spc_top"));
    expect(indexOf("spc_top")).toBeLessThan(indexOf("spc_sub"));
    expect(indexOf("spc_sub")).toBeLessThan(indexOf("obj_parent"));
    expect(indexOf("obj_parent")).toBeLessThan(indexOf("obj_child"));
    expect(indexOf("obj_child")).toBeLessThan(indexOf("tsk_root"));
    expect(indexOf("tsk_root")).toBeLessThan(indexOf("tsk_mid"));
    expect(indexOf("tsk_mid")).toBeLessThan(indexOf("tsk_leaf"));
    expect(indexOf("nod_orig")).toBeLessThan(indexOf("nod_mirror"));
    expect(indexOf("nod_parent")).toBeLessThan(indexOf("nod_mirror"));
    expect(indexOf("cmt_root")).toBeLessThan(indexOf("cmt_child"));
  });

  test("detects self-loops and multi-node cycles with structured cyclePath", () => {
    try {
      sortEntitiesTopologically([
        { entityType: "space", id: "spc_self", data: { parentId: "spc_self" } },
      ]);
      expect.unreachable("Expected self-loop cycle error");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationParentCycleError);
      if (error instanceof MigrationParentCycleError) {
        expect(error.code).toBe("INVALID_PARENT_CYCLE");
        expect(error.entityType).toBe("space");
        expect(error.cyclePath).toEqual(["spc_self", "spc_self"]);
      }
    }

    try {
      sortEntitiesTopologically([
        { entityType: "task", id: "tsk_a", data: { parentTaskId: "tsk_b" } },
        { entityType: "task", id: "tsk_b", data: { parentTaskId: "tsk_c" } },
        { entityType: "task", id: "tsk_c", data: { parentTaskId: "tsk_a" } },
      ]);
      expect.unreachable("Expected 3-node cycle error");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationParentCycleError);
      if (error instanceof MigrationParentCycleError) {
        expect(error.entityType).toBe("task");
        expect(error.cyclePath[0]).toBe(error.cyclePath.at(-1));
        expect(new Set(error.cyclePath)).toEqual(new Set(["tsk_a", "tsk_b", "tsk_c"]));
      }
    }
  });

  test("buildMergeCollisionPlan remaps spc_local_inbox, system spaces, colliding IDs, slugs, and keyPrefixes", () => {
    let counter = 0;
    const plan = buildMergeCollisionPlan({
      sourceEntities: [
        { entityType: "space", id: SYNC_LOCAL_INBOX_SPACE_ID, slug: "inbox" },
        { entityType: "space", id: "spc__system_local", slug: "system" },
        { entityType: "space", id: "spc_dup", slug: "notes" },
        { entityType: "project", id: "prj_dup", slug: "alpha", keyPrefix: "ALP" },
        { entityType: "document", id: "doc_free" },
      ],
      remoteEntities: [
        { entityType: "space", id: "spc_inbox", slug: "inbox" },
        { entityType: "space", id: "_system", slug: "_system" },
        { entityType: "space", id: "spc_dup", slug: "notes" },
        { entityType: "project", id: "prj_dup", slug: "alpha", keyPrefix: "ALP" },
      ],
      allocateId: (prefix) => {
        counter += 1;
        return `${prefix}_fresh_${counter}`;
      },
    });

    expect(plan.idMap.get(SYNC_LOCAL_INBOX_SPACE_ID)).toBe("spc_inbox");
    expect(plan.idMap.get("spc__system_local")).toBe("_system");
    expect(plan.skippedSourceIdsByType.get("space")?.has(SYNC_LOCAL_INBOX_SPACE_ID)).toBe(true);
    expect(plan.skippedSourceIdsByType.get("space")?.has("spc__system_local")).toBe(true);
    expect(plan.idMap.get("spc_dup")).toBe("spc_fresh_1");
    expect(plan.slugRemaps.get("spc_dup")).toBe("notes-imported-1");
    expect(plan.idMap.get("prj_dup")).toBe("prj_fresh_2");
    expect(plan.slugRemaps.get("prj_dup")).toBe("alpha-imported-1");
    expect(plan.keyPrefixRemaps.get("prj_dup")).toBe("ALP1");
    // Identity mapping persisted for resume safety.
    expect(plan.idMap.get("doc_free")).toBe("doc_free");

    // Resuming with persisted identity mapping must never reallocate already-written entities.
    const resumedPlan = buildMergeCollisionPlan({
      sourceEntities: [
        { entityType: "space", id: SYNC_LOCAL_INBOX_SPACE_ID, slug: "inbox" },
        { entityType: "space", id: "spc_work", slug: "work" },
      ],
      remoteEntities: [
        { entityType: "space", id: "spc_inbox", slug: "inbox" },
        { entityType: "space", id: "spc_work", slug: "work" },
      ],
      existingIdMap: new Map([
        [SYNC_LOCAL_INBOX_SPACE_ID, "spc_inbox"],
        ["spc_work", "spc_work"],
      ]),
      allocateId: (prefix) => `${prefix}_unexpected_realloc`,
    });
    expect(resumedPlan.idMap.get(SYNC_LOCAL_INBOX_SPACE_ID)).toBe("spc_inbox");
    expect(resumedPlan.skippedSourceIdsByType.get("space")?.has(SYNC_LOCAL_INBOX_SPACE_ID)).toBe(true);
    expect(resumedPlan.idMap.get("spc_work")).toBe("spc_work");
  });
});
