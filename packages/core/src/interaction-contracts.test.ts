import { describe, expect, test } from "bun:test";
import {
  ACTION_SAFETY_POLICIES,
  canPerformHardDelete,
  DEFAULT_ROW_GESTURE_CONTRACT,
  getSwipeActionSpecs,
  getTaskActionsForSurface,
  resolveActionSafetyPolicy,
  resolveTaskActionContract,
  SWIPE_ACTION_REGISTRY,
  TASK_ACTION_CONTRACTS,
  type ActionSafetyPolicyId,
  type SwipeActionEntityKind,
} from "./interaction-contracts.ts";

describe("interaction-contracts", () => {
  test("ActionSafetyPolicy maps reversible vs irreversible operations consistently", () => {
    const reversibleUndoIds: readonly ActionSafetyPolicyId[] = [
      "task.toggle_done",
      "task.change_priority",
      "task.change_status",
      "task.reschedule",
      "inbox.archive",
      "inbox.snooze",
      "inbox.move_space",
      "document.trash",
      "document.restore",
    ];
    for (const id of reversibleUndoIds) {
      const policy = resolveActionSafetyPolicy(id);
      expect(policy.level).toBe("undo_toast");
      expect(policy.reversible).toBe(true);
    }

    expect(resolveActionSafetyPolicy("inbox.archive").supportsOptionalMemo).toBe(true);

    const confirmSheetIds: readonly ActionSafetyPolicyId[] = [
      "task.delete",
      "document.hard_delete",
      "comment.delete",
      "sync.resolve_conflict",
    ];
    for (const id of confirmSheetIds) {
      const policy = resolveActionSafetyPolicy(id);
      expect(policy.level).toBe("confirm_sheet");
      expect(policy.reversible).toBe(false);
      expect(policy.destructive).toBe(true);
    }

    expect(resolveActionSafetyPolicy("document.hard_delete").requiresHardDeleteCapability).toBe(
      true,
    );
    expect(resolveActionSafetyPolicy("settings.clear_cache").level).toBe("hold_confirm");
    expect(resolveActionSafetyPolicy("settings.discard_dead_letter").level).toBe("hold_confirm");
    expect(resolveActionSafetyPolicy("auth.sign_out").level).toBe("system_alert");
    expect(resolveActionSafetyPolicy("task.edit_details").level).toBe("direct");
    expect(Object.keys(ACTION_SAFETY_POLICIES)).toHaveLength(17);
  });

  test("canPerformHardDelete fails closed when read-only, missing scope, non-admin permission, or denyHardDelete is not false", () => {
    expect(canPerformHardDelete(null)).toBe(false);
    expect(canPerformHardDelete(undefined)).toBe(false);
    expect(canPerformHardDelete({ permission: "admin", denyHardDelete: true })).toBe(false);
    expect(canPerformHardDelete({ permission: "admin", denyHardDelete: undefined })).toBe(false);
    expect(canPerformHardDelete({ permission: "read", denyHardDelete: false })).toBe(false);
    expect(canPerformHardDelete({ permission: "append", denyHardDelete: false })).toBe(false);
    expect(canPerformHardDelete({ permission: "write", denyHardDelete: false })).toBe(false);
    expect(canPerformHardDelete({ permission: undefined, denyHardDelete: false })).toBe(false);
    expect(canPerformHardDelete({ permission: "owner", denyHardDelete: false })).toBe(false);
    expect(
      canPerformHardDelete({ permission: "admin", denyHardDelete: false }, { isReadOnly: true }),
    ).toBe(false);
    expect(canPerformHardDelete({ permission: "admin", denyHardDelete: false })).toBe(true);
  });

  test("canPerformHardDelete fails closed on empty or non-document allowlists from effectiveSummary", () => {
    const base = { permission: "admin", denyHardDelete: false } as const;
    expect(
      canPerformHardDelete({
        ...base,
        allowedSpaceIds: "*",
        tagAllowlist: null,
        allowedEntityTypes: ["*"],
        allowedTrustTiers: null,
      }),
    ).toBe(true);
    expect(
      canPerformHardDelete({
        ...base,
        allowedSpaceIds: ["spc_research"],
        tagAllowlist: ["reading"],
        allowedEntityTypes: ["document"],
        allowedTrustTiers: ["owner_authored"],
      }),
    ).toBe(true);

    expect(canPerformHardDelete({ ...base, allowedSpaceIds: [] })).toBe(false);
    expect(canPerformHardDelete({ ...base, tagAllowlist: [] })).toBe(false);
    expect(canPerformHardDelete({ ...base, allowedEntityTypes: [] })).toBe(false);
    expect(canPerformHardDelete({ ...base, allowedTrustTiers: [] })).toBe(false);
    expect(canPerformHardDelete({ ...base, allowedEntityTypes: ["task"] })).toBe(false);
    expect(canPerformHardDelete({ ...base, allowedEntityTypes: ["task", "project"] })).toBe(false);
    expect(canPerformHardDelete({ ...base, allowedEntityTypes: ["document", "task"] })).toBe(true);
  });

  test("SwipeActionSpec & DEFAULT_ROW_GESTURE_CONTRACT unify entity swipe semantics and gestures", () => {
    expect(DEFAULT_ROW_GESTURE_CONTRACT).toEqual({
      tap: "open_detail",
      longPress: "open_quick_actions",
      trailingFallback: "accessible_more_button",
    });

    const entities: readonly SwipeActionEntityKind[] = ["task", "inbox", "trash"];
    for (const entity of entities) {
      const specs = SWIPE_ACTION_REGISTRY[entity];
      expect(specs.length).toBeGreaterThanOrEqual(2);
      for (const spec of specs) {
        expect(ACTION_SAFETY_POLICIES[spec.safetyPolicyId]).toBeDefined();
      }
    }

    expect(getSwipeActionSpecs("task", "left").map((s) => s.key)).toEqual(["toggle-done"]);
    expect(getSwipeActionSpecs("task", "right").map((s) => s.key)).toEqual(["defer-tomorrow"]);
    expect(getSwipeActionSpecs("inbox", "left").map((s) => s.key)).toEqual(["archive"]);
    expect(getSwipeActionSpecs("inbox", "right").map((s) => s.key)).toEqual(["move", "trash"]);
    expect(getSwipeActionSpecs("trash", "left").map((s) => s.key)).toEqual(["restore"]);
    expect(getSwipeActionSpecs("trash", "right").map((s) => s.key)).toEqual(["hard-delete"]);
  });

  test("TaskActionContract maps task surfaces and links every action to a safety policy", () => {
    for (const contract of Object.values(TASK_ACTION_CONTRACTS)) {
      expect(ACTION_SAFETY_POLICIES[contract.safetyPolicyId]).toBeDefined();
      expect(contract.surfaces.length).toBeGreaterThan(0);
    }

    const detailActions = getTaskActionsForSurface("detail_sheet").map((c) => c.id);
    expect(detailActions).toContain("edit_title");
    expect(detailActions).toContain("edit_notes");
    expect(detailActions).toContain("delete_task");
    expect(detailActions).toContain("change_priority");

    const quickActions = getTaskActionsForSurface("quick_sheet").map((c) => c.id);
    expect(quickActions).toContain("toggle_done");
    expect(quickActions).toContain("change_status");
    expect(quickActions).toContain("reschedule");

    expect(resolveTaskActionContract("delete_task").safetyPolicyId).toBe("task.delete");
    expect(resolveTaskActionContract("change_priority").safetyPolicyId).toBe(
      "task.change_priority",
    );
  });
});
