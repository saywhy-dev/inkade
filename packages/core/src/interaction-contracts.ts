import type { TokenPermission } from "./types/common.ts";

/**
 * Unified cross-platform operation safety levels shared by Web and native Mobile.
 * - `direct`: non-destructive inline edits (e.g. title/note saves)
 * - `undo_toast`: reversible mutations executed immediately with a 5-7s Undo Toast
 * - `confirm_sheet`: irreversible data mutations requiring explicit sheet/dialog confirmation
 * - `hold_confirm`: high-risk connection/cache/dead-letter resets using press-and-hold
 * - `system_alert`: blocking OS-level session/sign-out alert
 */
export type ActionSafetyLevel =
  | "direct"
  | "undo_toast"
  | "confirm_sheet"
  | "hold_confirm"
  | "system_alert";

export type ActionSafetyPolicyId =
  | "task.toggle_done"
  | "task.edit_details"
  | "task.change_priority"
  | "task.change_status"
  | "task.reschedule"
  | "task.delete"
  | "inbox.archive"
  | "inbox.snooze"
  | "inbox.move_space"
  | "document.trash"
  | "document.restore"
  | "document.hard_delete"
  | "comment.delete"
  | "sync.resolve_conflict"
  | "settings.clear_cache"
  | "settings.discard_dead_letter"
  | "auth.sign_out";

export interface ActionSafetyPolicy {
  readonly actionId: ActionSafetyPolicyId;
  readonly level: ActionSafetyLevel;
  readonly reversible: boolean;
  readonly destructive: boolean;
  readonly supportsOptionalMemo?: boolean | undefined;
  readonly requiresHardDeleteCapability?: boolean | undefined;
}

export const ACTION_SAFETY_POLICIES: Readonly<Record<ActionSafetyPolicyId, ActionSafetyPolicy>> = {
  "task.toggle_done": {
    actionId: "task.toggle_done",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "task.edit_details": {
    actionId: "task.edit_details",
    level: "direct",
    reversible: true,
    destructive: false,
  },
  "task.change_priority": {
    actionId: "task.change_priority",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "task.change_status": {
    actionId: "task.change_status",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "task.reschedule": {
    actionId: "task.reschedule",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "task.delete": {
    actionId: "task.delete",
    level: "confirm_sheet",
    reversible: false,
    destructive: true,
  },
  "inbox.archive": {
    actionId: "inbox.archive",
    level: "undo_toast",
    reversible: true,
    destructive: false,
    supportsOptionalMemo: true,
  },
  "inbox.snooze": {
    actionId: "inbox.snooze",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "inbox.move_space": {
    actionId: "inbox.move_space",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "document.trash": {
    actionId: "document.trash",
    level: "undo_toast",
    reversible: true,
    destructive: true,
  },
  "document.restore": {
    actionId: "document.restore",
    level: "undo_toast",
    reversible: true,
    destructive: false,
  },
  "document.hard_delete": {
    actionId: "document.hard_delete",
    level: "confirm_sheet",
    reversible: false,
    destructive: true,
    requiresHardDeleteCapability: true,
  },
  "comment.delete": {
    actionId: "comment.delete",
    level: "confirm_sheet",
    reversible: false,
    destructive: true,
  },
  "sync.resolve_conflict": {
    actionId: "sync.resolve_conflict",
    level: "confirm_sheet",
    reversible: false,
    destructive: true,
  },
  "settings.clear_cache": {
    actionId: "settings.clear_cache",
    level: "hold_confirm",
    reversible: false,
    destructive: true,
  },
  "settings.discard_dead_letter": {
    actionId: "settings.discard_dead_letter",
    level: "hold_confirm",
    reversible: false,
    destructive: true,
  },
  "auth.sign_out": {
    actionId: "auth.sign_out",
    level: "system_alert",
    reversible: false,
    destructive: true,
  },
};

export function resolveActionSafetyPolicy(actionId: ActionSafetyPolicyId): ActionSafetyPolicy {
  return ACTION_SAFETY_POLICIES[actionId];
}

export interface HardDeleteScopeInput {
  readonly permission?: TokenPermission | (string & {}) | undefined;
  readonly denyHardDelete?: boolean | undefined;
  readonly allowedSpaceIds?: readonly string[] | "*" | null | undefined;
  readonly tagAllowlist?: readonly string[] | null | undefined;
  readonly allowedEntityTypes?: readonly string[] | null | undefined;
  readonly allowedTrustTiers?: readonly string[] | null | undefined;
}

function isEmptyAllowlist(value: readonly unknown[] | "*" | null | undefined): boolean {
  if (value === undefined || value === null || value === "*") return false;
  return Array.isArray(value) && value.length === 0;
}

/**
 * Fail-closed capability gate for permanent Trash hard deletion across Web and native Mobile.
 */
export function canPerformHardDelete(
  scope?: HardDeleteScopeInput | null,
  options?: { readonly isReadOnly?: boolean | undefined },
): boolean {
  if (options?.isReadOnly) return false;
  if (!scope) return false;
  if (scope.permission !== "admin" || scope.denyHardDelete !== false) return false;
  if (
    isEmptyAllowlist(scope.allowedSpaceIds) ||
    isEmptyAllowlist(scope.tagAllowlist) ||
    isEmptyAllowlist(scope.allowedEntityTypes) ||
    isEmptyAllowlist(scope.allowedTrustTiers)
  ) {
    return false;
  }
  const allowedEntityTypes = scope.allowedEntityTypes;
  if (allowedEntityTypes !== undefined && allowedEntityTypes !== null) {
    if (!allowedEntityTypes.includes("*") && !allowedEntityTypes.includes("document")) {
      return false;
    }
  }
  return true;
}

export type SwipeActionDirection = "left" | "right";
export type SwipeActionTone = "default" | "primary" | "success" | "warning" | "destructive";
export type SwipeActionEntityKind = "task" | "inbox" | "trash";

export interface SwipeActionSpec {
  readonly key: string;
  readonly entity: SwipeActionEntityKind;
  readonly direction: SwipeActionDirection;
  readonly tone: SwipeActionTone;
  readonly safetyPolicyId: ActionSafetyPolicyId;
  readonly labelKey: string;
}

export interface RowGestureContract {
  readonly tap: "open_detail";
  readonly longPress: "open_quick_actions";
  readonly trailingFallback: "accessible_more_button";
}

export const DEFAULT_ROW_GESTURE_CONTRACT: RowGestureContract = {
  tap: "open_detail",
  longPress: "open_quick_actions",
  trailingFallback: "accessible_more_button",
};

export const SWIPE_ACTION_REGISTRY: Readonly<
  Record<SwipeActionEntityKind, readonly SwipeActionSpec[]>
> = {
  task: [
    {
      key: "toggle-done",
      entity: "task",
      direction: "left",
      tone: "success",
      safetyPolicyId: "task.toggle_done",
      labelKey: "mobile.common.done",
    },
    {
      key: "defer-tomorrow",
      entity: "task",
      direction: "right",
      tone: "primary",
      safetyPolicyId: "task.reschedule",
      labelKey: "mobile.daily.deferTomorrow",
    },
  ],
  inbox: [
    {
      key: "archive",
      entity: "inbox",
      direction: "left",
      tone: "success",
      safetyPolicyId: "inbox.archive",
      labelKey: "mobile.inbox.swipeArchive",
    },
    {
      key: "move",
      entity: "inbox",
      direction: "right",
      tone: "primary",
      safetyPolicyId: "inbox.move_space",
      labelKey: "mobile.inbox.swipeMove",
    },
    {
      key: "trash",
      entity: "inbox",
      direction: "right",
      tone: "destructive",
      safetyPolicyId: "document.trash",
      labelKey: "mobile.inbox.swipeTrash",
    },
  ],
  trash: [
    {
      key: "restore",
      entity: "trash",
      direction: "left",
      tone: "success",
      safetyPolicyId: "document.restore",
      labelKey: "mobile.library.restore",
    },
    {
      key: "hard-delete",
      entity: "trash",
      direction: "right",
      tone: "destructive",
      safetyPolicyId: "document.hard_delete",
      labelKey: "trash.hardDelete",
    },
  ],
};

export function getSwipeActionSpecs(
  entity: SwipeActionEntityKind,
  direction?: SwipeActionDirection,
): readonly SwipeActionSpec[] {
  const specs = SWIPE_ACTION_REGISTRY[entity];
  if (!direction) return specs;
  return specs.filter((spec) => spec.direction === direction);
}

export type TaskActionId =
  | "toggle_done"
  | "edit_title"
  | "edit_notes"
  | "change_status"
  | "change_priority"
  | "reschedule"
  | "defer_tomorrow"
  | "delete_task";

export type TaskSurfaceScope = "list_row" | "quick_sheet" | "detail_sheet" | "agenda_block";

export interface TaskActionContract {
  readonly id: TaskActionId;
  readonly safetyPolicyId: ActionSafetyPolicyId;
  readonly surfaces: readonly TaskSurfaceScope[];
  readonly requiresWriteAccess: boolean;
}

export const TASK_ACTION_CONTRACTS: Readonly<Record<TaskActionId, TaskActionContract>> = {
  toggle_done: {
    id: "toggle_done",
    safetyPolicyId: "task.toggle_done",
    surfaces: ["list_row", "quick_sheet", "detail_sheet", "agenda_block"],
    requiresWriteAccess: true,
  },
  edit_title: {
    id: "edit_title",
    safetyPolicyId: "task.edit_details",
    surfaces: ["detail_sheet"],
    requiresWriteAccess: true,
  },
  edit_notes: {
    id: "edit_notes",
    safetyPolicyId: "task.edit_details",
    surfaces: ["detail_sheet"],
    requiresWriteAccess: true,
  },
  change_status: {
    id: "change_status",
    safetyPolicyId: "task.change_status",
    surfaces: ["quick_sheet", "detail_sheet"],
    requiresWriteAccess: true,
  },
  change_priority: {
    id: "change_priority",
    safetyPolicyId: "task.change_priority",
    surfaces: ["detail_sheet"],
    requiresWriteAccess: true,
  },
  reschedule: {
    id: "reschedule",
    safetyPolicyId: "task.reschedule",
    surfaces: ["quick_sheet", "detail_sheet", "agenda_block"],
    requiresWriteAccess: true,
  },
  defer_tomorrow: {
    id: "defer_tomorrow",
    safetyPolicyId: "task.reschedule",
    surfaces: ["list_row", "quick_sheet", "detail_sheet"],
    requiresWriteAccess: true,
  },
  delete_task: {
    id: "delete_task",
    safetyPolicyId: "task.delete",
    surfaces: ["detail_sheet"],
    requiresWriteAccess: true,
  },
};

export function resolveTaskActionContract(actionId: TaskActionId): TaskActionContract {
  return TASK_ACTION_CONTRACTS[actionId];
}

export function getTaskActionsForSurface(surface: TaskSurfaceScope): readonly TaskActionContract[] {
  return Object.values(TASK_ACTION_CONTRACTS).filter((contract) =>
    contract.surfaces.includes(surface),
  );
}
