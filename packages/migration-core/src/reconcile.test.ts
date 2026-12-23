import { describe, expect, test } from "bun:test";
import { reconcileMigrationCounts } from "./reconcile.ts";

describe("migration-core reconcileMigrationCounts", () => {
  test("verifies 0 diff symmetrically across built-in Class A/B and dynamic custom:* entities", () => {
    const report = reconcileMigrationCounts({
      sourceEntities: [
        { entityType: "space", id: "spc_1" },
        { entityType: "document", id: "doc_local" },
        { entityType: "task", id: "tsk_1" },
        { entityType: "custom:idea", id: "obj_1" },
        { entityType: "attachment_meta", id: "att_1" },
      ],
      targetBeforeEntities: [
        { entityType: "space", id: "spc_existing" },
      ],
      targetAfterEntities: [
        { entityType: "space", id: "spc_existing" },
        { entityType: "space", id: "spc_1" },
        { entityType: "document", id: "doc_remote" },
        { entityType: "task", id: "tsk_1" },
        { entityType: "custom:idea", id: "obj_1" },
        { entityType: "attachment_meta", id: "att_1" },
      ],
      idMap: new Map([["doc_local", "doc_remote"]]),
    });

    expect(report.verified).toBe(true);
    expect(report.totalDiff).toBe(0);
    expect(report.totalMissingCount).toBe(0);
    expect(report.totalExtraCount).toBe(0);
    expect(Object.keys(report.byEntityType).sort()).toEqual([
      "attachment_meta",
      "custom:idea",
      "document",
      "space",
      "task",
    ]);
    expect(report.byEntityType["custom:idea"]?.matched).toBe(true);
    expect(report.byEntityType["attachment_meta"]?.syncClass).toBe("B");
  });

  test("catches missing entities, extra entities, remap collapses, and push count drift", () => {
    const report = reconcileMigrationCounts({
      sourceEntities: [
        { entityType: "document", id: "doc_1" },
        { entityType: "document", id: "doc_2" },
        { entityType: "task", id: "tsk_a" },
        { entityType: "task", id: "tsk_b" },
      ],
      targetAfterEntities: [
        { entityType: "document", id: "doc_1" },
        { entityType: "document", id: "doc_extra" },
        { entityType: "task", id: "tsk_shared" },
      ],
      idMap: new Map([
        ["tsk_a", "tsk_shared"],
        ["tsk_b", "tsk_shared"],
      ]),
      pushedCountByType: new Map([["document", 1]]),
    });

    expect(report.verified).toBe(false);
    expect(report.byEntityType["document"]?.missingIds).toEqual(["doc_2"]);
    expect(report.byEntityType["document"]?.extraIds).toEqual(["doc_extra"]);
    expect(report.byEntityType["task"]?.collapsedSourceIds).toEqual(["tsk_b"]);
    expect(report.totalDiff).toBeGreaterThan(0);

    expect(() =>
      reconcileMigrationCounts({
        sourceEntities: [{ entityType: "bogus_type", id: "x_1" }],
        targetAfterEntities: [],
      }),
    ).toThrow(/Unknown or non-syncable/);
  });
});
