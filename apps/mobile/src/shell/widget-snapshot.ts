import { ignoreExpectedError } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import {
  clearWidgetSnapshotNative,
  reloadWidgetsNative,
  writeWidgetSnapshotNative,
  type InkadeOfflineShellNativeModule,
} from "../../modules/inkade-offline-shell/index.ts";
import { removeKvKey, writeKvString } from "../storage/kv.ts";

export const WIDGET_MAX_TASKS = 5;
const WIDGET_SNAPSHOT_SCHEMA_VERSION = 1;
const WIDGET_SNAPSHOT_KV_KEY = "inkade:mobile:widget-snapshot.v1";
const MAX_WORKSPACE_NAME_CHARS = 80;
const MAX_TASK_TITLE_CHARS = 120;
const MAX_SLOT_CHARS = 32;
const UNSAFE_CONTROL_RE = /[\0\r\n]/;

export interface WidgetSnapshotTaskInput {
  readonly taskId: string;
  readonly title: string;
  readonly completed: boolean;
  readonly scheduledSlot?: string | null | undefined;
}

export interface WidgetSnapshotTask {
  readonly taskId: string;
  readonly title: string;
  readonly completed: boolean;
  readonly scheduledSlot: string | null;
}

export interface WidgetSnapshotPayload {
  readonly schemaVersion: typeof WIDGET_SNAPSHOT_SCHEMA_VERSION;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly lockscreenRedacted: boolean;
  readonly summaryLabel: string;
  readonly taskCount: number;
  readonly completedCount: number;
  readonly tasks: readonly WidgetSnapshotTask[];
  readonly updatedAt: string;
}

export interface BuildWidgetSnapshotInput {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly tasks: readonly WidgetSnapshotTaskInput[];
  readonly lockscreenRedacted?: boolean | undefined;
  readonly nowIso?: string | undefined;
}

export interface WidgetTaskToggleAction {
  readonly action: "toggle-task";
  readonly taskId: string;
  readonly expectedCompleted: boolean;
  readonly workspaceId: string;
}

export type WidgetTaskToggleResult =
  | {
      readonly applied: true;
      readonly taskId: string;
      readonly completed: boolean;
      readonly message: string;
    }
  | {
      readonly applied: false;
      readonly reason:
        | "invalid_action"
        | "workspace_mismatch"
        | "unauthorized"
        | "task_not_found"
        | "already_in_expected_state";
      readonly message?: string | undefined;
    };

function isSafeIdentifier(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 && !UNSAFE_CONTROL_RE.test(trimmed);
}

function clampText(raw: string, maxChars: number): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (clean.length <= maxChars) return clean;
  let end = maxChars;
  if (end > 0) {
    const code = clean.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return clean.slice(0, end);
}

/**
 * Projects a strictly minimal, allow-listed snapshot for Android AppWidget & iOS WidgetKit.
 * Contains ONLY workspace display name, counts, and up to 5 `{ taskId, title, completed, scheduledSlot }`.
 * When `lockscreenRedacted` is enabled, task titles are blanked so sensitive text never leaks to lock screens.
 */
export function buildWidgetSnapshot(input: BuildWidgetSnapshotInput): WidgetSnapshotPayload {
  const workspaceId = clampText(input.workspaceId, 128);
  const lockscreenRedacted = input.lockscreenRedacted === true;
  const workspaceName = lockscreenRedacted
    ? "Inkade"
    : clampText(input.workspaceName, MAX_WORKSPACE_NAME_CHARS);
  const validTasks = input.tasks.filter((task) => isSafeIdentifier(task.taskId));
  const completedCount = validTasks.filter((task) => task.completed).length;

  const projectedTasks: WidgetSnapshotTask[] = lockscreenRedacted
    ? []
    : validTasks.slice(0, WIDGET_MAX_TASKS).map((task) => {
        const slot =
          typeof task.scheduledSlot === "string" && task.scheduledSlot.trim().length > 0
            ? clampText(task.scheduledSlot, MAX_SLOT_CHARS)
            : null;
        return {
          taskId: task.taskId.trim(),
          title: clampText(task.title, MAX_TASK_TITLE_CHARS),
          completed: task.completed === true,
          scheduledSlot: slot,
        };
      });

  let summaryLabel = `${completedCount} / ${validTasks.length}`;
  if (lockscreenRedacted) {
    summaryLabel = inkadeT("mobile.shell.widgetLockscreenHidden", { count: validTasks.length });
  } else if (validTasks.length === 0) {
    summaryLabel = inkadeT("mobile.shell.widgetEmpty");
  }

  return {
    schemaVersion: WIDGET_SNAPSHOT_SCHEMA_VERSION,
    workspaceId,
    workspaceName,
    lockscreenRedacted,
    summaryLabel,
    taskCount: validTasks.length,
    completedCount,
    tasks: projectedTasks,
    updatedAt: input.nowIso ?? new Date().toISOString(),
  };
}

export async function syncWidgetSnapshot(
  input: BuildWidgetSnapshotInput,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<WidgetSnapshotPayload | null> {
  if (!isSafeIdentifier(input.workspaceId)) {
    return null;
  }
  const snapshot = buildWidgetSnapshot(input);
  const serialized = JSON.stringify(snapshot);
  writeKvString(WIDGET_SNAPSHOT_KV_KEY, serialized);
  await writeWidgetSnapshotNative(serialized, nativeModuleOverride);
  await reloadWidgetsNative(nativeModuleOverride);
  return snapshot;
}

export async function clearAllWidgetSnapshots(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<void> {
  removeKvKey(WIDGET_SNAPSHOT_KV_KEY);
  await clearWidgetSnapshotNative(nativeModuleOverride);
  await reloadWidgetsNative(nativeModuleOverride);
}

/**
 * Builds an idempotent widget task toggle deep link carrying `expectedCompleted` and `workspaceId`
 * so double taps never flip state back and stale widgets cannot mutate another workspace.
 */
export function buildWidgetToggleTaskDeepLink(action: {
  readonly taskId: string;
  readonly expectedCompleted: boolean;
  readonly workspaceId: string;
}): string {
  const sp = new URLSearchParams();
  sp.set("action", "toggle-task");
  sp.set("taskId", action.taskId);
  sp.set("expectedCompleted", action.expectedCompleted ? "true" : "false");
  sp.set("workspaceId", action.workspaceId);
  return `inkade://widget-action?${sp.toString()}`;
}

export function parseWidgetActionDeepLink(rawUrl: string): WidgetTaskToggleAction | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
  if (parsed.protocol !== "inkade:" || parsed.hostname.toLowerCase() !== "widget-action") {
    return null;
  }
  const action = parsed.searchParams.get("action")?.trim();
  if (action !== "toggle-task") return null;

  const rawTaskId = parsed.searchParams.get("taskId");
  const rawWorkspaceId = parsed.searchParams.get("workspaceId");
  const rawExpectedParam = parsed.searchParams.get("expectedCompleted");
  if (rawTaskId === null || rawWorkspaceId === null || rawExpectedParam === null) {
    return null;
  }
  const taskId = rawTaskId.trim();
  const workspaceId = rawWorkspaceId.trim();
  const rawExpected = rawExpectedParam.trim();
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(workspaceId)) {
    return null;
  }
  if (rawExpected !== "true" && rawExpected !== "false") {
    return null;
  }
  return {
    action: "toggle-task",
    taskId,
    expectedCompleted: rawExpected === "true",
    workspaceId,
  };
}

export function formatWidgetTaskActionRoutePath(action: WidgetTaskToggleAction): string {
  const sp = new URLSearchParams();
  sp.set("taskId", action.taskId);
  sp.set("widgetAction", "toggle-task");
  sp.set("expectedCompleted", action.expectedCompleted ? "true" : "false");
  sp.set("workspaceId", action.workspaceId);
  return `/(tabs)/tasks?${sp.toString()}`;
}

/**
 * Applies a widget task toggle action with fail-closed workspace verification and idempotent
 * `expectedCompleted` semantics.
 */
export async function applyWidgetTaskToggleAction(
  action: WidgetTaskToggleAction,
  context: {
    readonly activeWorkspaceId: string | null | undefined;
    readonly isAuthenticated: boolean;
    readonly isReadOnly?: boolean | undefined;
    readonly getCurrentCompleted?: ((taskId: string) => boolean | null | Promise<boolean | null>) | undefined;
    readonly setTaskCompleted: (taskId: string, completed: boolean) => Promise<void> | void;
  },
): Promise<WidgetTaskToggleResult> {
  if (!isSafeIdentifier(action.taskId) || !isSafeIdentifier(action.workspaceId)) {
    return { applied: false, reason: "invalid_action" };
  }
  if (!context.isAuthenticated || context.isReadOnly === true) {
    return { applied: false, reason: "unauthorized" };
  }
  const activeWs = typeof context.activeWorkspaceId === "string" ? context.activeWorkspaceId.trim() : "";
  if (!activeWs || activeWs !== action.workspaceId) {
    return {
      applied: false,
      reason: "workspace_mismatch",
      message: inkadeT("mobile.shell.widgetWorkspaceMismatch"),
    };
  }
  if (context.getCurrentCompleted) {
    const current = await context.getCurrentCompleted(action.taskId);
    if (current === null) {
      return { applied: false, reason: "task_not_found" };
    }
    if (current === action.expectedCompleted) {
      return { applied: false, reason: "already_in_expected_state" };
    }
  }
  await context.setTaskCompleted(action.taskId, action.expectedCompleted);
  return {
    applied: true,
    taskId: action.taskId,
    completed: action.expectedCompleted,
    message: inkadeT("mobile.shell.widgetTaskUpdated"),
  };
}
