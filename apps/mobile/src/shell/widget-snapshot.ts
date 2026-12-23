import { ignoreExpectedError, sha256Hex } from "@inkade/core/pure";
import { t as inkadeT } from "@inkade/i18n";
import {
  clearWidgetSnapshotNative,
  getSecureRandomBytes,
  reloadWidgetsNative,
  writeWidgetSnapshotNative,
  type InkadeOfflineShellNativeModule,
} from "../../modules/inkade-offline-shell/index.ts";
import { truncateUtf16Safe } from "../lib/staged-share-intent.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";

export const WIDGET_MAX_TASKS = 5;
const WIDGET_SNAPSHOT_SCHEMA_VERSION = 1;
const WIDGET_SNAPSHOT_KV_KEY = "inkade:mobile:widget-snapshot.v1";
const WIDGET_ACTION_SECRET_BYTES = 32;
const WIDGET_ACTION_SECRET_RE = /^[0-9a-f]{64}$/;
const WIDGET_ACTION_PROOF_RE = /^[0-9a-f]{32}$/;
const MAX_WORKSPACE_NAME_CHARS = 80;
const MAX_TASK_TITLE_CHARS = 120;
const MAX_SLOT_CHARS = 32;
const UNSAFE_CONTROL_RE = /[\0\r\n]/;

let widgetSnapshotEpoch = 0;

export function getWidgetSnapshotEpoch(): number {
  return widgetSnapshotEpoch;
}

export interface WidgetActionSecretOptions {
  readonly nativeModuleOverride?: InkadeOfflineShellNativeModule | null | undefined;
  readonly getRandomBytes?: ((size: number) => Uint8Array | null) | undefined;
  readonly allowGlobalCrypto?: boolean | undefined;
}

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
  readonly toggleProof?: string | undefined;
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
  readonly actionSecret?: string | null | undefined;
}

export interface WidgetTaskToggleAction {
  readonly action: "toggle-task";
  readonly taskId: string;
  readonly expectedCompleted: boolean;
  readonly workspaceId: string;
  readonly proof: string;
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

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function readCsprngBytes(
  size: number,
  options?: WidgetActionSecretOptions,
): Uint8Array | null {
  if (options?.getRandomBytes) {
    const injected = options.getRandomBytes(size);
    return injected && injected.byteLength === size ? injected : null;
  }
  const nativeBytes = getSecureRandomBytes(size, options?.nativeModuleOverride);
  if (nativeBytes && nativeBytes.byteLength === size) {
    return nativeBytes;
  }
  if (options?.allowGlobalCrypto !== false) {
    const hostCrypto = globalThis.crypto;
    if (typeof hostCrypto?.getRandomValues === "function") {
      const buf = new Uint8Array(size);
      hostCrypto.getRandomValues(buf);
      return buf;
    }
  }
  return null;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isValidWidgetActionProofFormat(proof: string | null | undefined): proof is string {
  return typeof proof === "string" && WIDGET_ACTION_PROOF_RE.test(proof);
}

/**
 * Returns the per-install CSPRNG widget action secret (32 bytes hex) stored in KV, or creates
 * and persists a new one when absent or corrupt. Fails closed (`null`) if no CSPRNG is available.
 */
export function getOrCreateWidgetActionSecret(options?: WidgetActionSecretOptions): string | null {
  const existing = readKvString(MOBILE_KV_KEYS.widgetActionSecret);
  if (existing && WIDGET_ACTION_SECRET_RE.test(existing)) {
    return existing;
  }
  const bytes = readCsprngBytes(WIDGET_ACTION_SECRET_BYTES, options);
  if (!bytes) {
    if (existing !== null) {
      removeKvKey(MOBILE_KV_KEYS.widgetActionSecret);
    }
    return null;
  }
  const nextSecret = bytesToHex(bytes);
  writeKvString(MOBILE_KV_KEYS.widgetActionSecret, nextSecret);
  return nextSecret;
}

/**
 * Computes a 128-bit keyed SHA-256 digest binding a widget toggle action to the per-install
 * secret, workspace ID, task ID, and target completion state.
 */
export function computeWidgetActionProof(
  secret: string,
  action: {
    readonly workspaceId: string;
    readonly taskId: string;
    readonly expectedCompleted: boolean;
  },
): string {
  const stateBit = action.expectedCompleted ? "1" : "0";
  return sha256Hex(`inkade-widget-v1:${secret}:${action.workspaceId}:${action.taskId}:${stateBit}`).slice(
    0,
    32,
  );
}

/**
 * Verifies a widget toggle action's `proof` against the persisted per-install secret using a
 * constant-time comparison. Never creates a secret and fails closed when absent or invalid.
 */
export function verifyWidgetActionProof(action: {
  readonly workspaceId: string;
  readonly taskId: string;
  readonly expectedCompleted: boolean;
  readonly proof: string | null | undefined;
}): boolean {
  if (!isValidWidgetActionProofFormat(action.proof)) {
    return false;
  }
  if (!isSafeIdentifier(action.taskId) || !isSafeIdentifier(action.workspaceId)) {
    return false;
  }
  const secret = readKvString(MOBILE_KV_KEYS.widgetActionSecret);
  if (!secret || !WIDGET_ACTION_SECRET_RE.test(secret)) {
    return false;
  }
  const expectedProof = computeWidgetActionProof(secret, action);
  return constantTimeEqual(expectedProof, action.proof);
}

function clampText(raw: string, maxChars: number): string {
  return truncateUtf16Safe(raw.trim().replace(/\s+/g, " "), maxChars);
}

/**
 * Projects a strictly minimal, allow-listed snapshot for Android AppWidget & iOS WidgetKit.
 * Contains ONLY workspace display name, counts, and up to 5 `{ taskId, title, completed, scheduledSlot, toggleProof }`.
 * When `lockscreenRedacted` is enabled, task entries and proofs are omitted completely.
 */
export function buildWidgetSnapshot(input: BuildWidgetSnapshotInput): WidgetSnapshotPayload {
  const workspaceId = clampText(input.workspaceId, 128);
  const lockscreenRedacted = input.lockscreenRedacted === true;
  const workspaceName = lockscreenRedacted
    ? "Inkade"
    : clampText(input.workspaceName, MAX_WORKSPACE_NAME_CHARS);
  const validTasks = input.tasks.filter((task) => isSafeIdentifier(task.taskId));
  const completedCount = validTasks.filter((task) => task.completed).length;

  let secretCandidate: string | null = null;
  if (!lockscreenRedacted && validTasks.length > 0) {
    secretCandidate =
      input.actionSecret !== undefined ? input.actionSecret : getOrCreateWidgetActionSecret();
  }
  const signingSecret =
    secretCandidate && WIDGET_ACTION_SECRET_RE.test(secretCandidate) ? secretCandidate : null;

  const projectedTasks: WidgetSnapshotTask[] = lockscreenRedacted
    ? []
    : validTasks.slice(0, WIDGET_MAX_TASKS).map((task) => {
        const taskId = task.taskId.trim();
        const completed = task.completed === true;
        const slot =
          typeof task.scheduledSlot === "string" && task.scheduledSlot.trim().length > 0
            ? clampText(task.scheduledSlot, MAX_SLOT_CHARS)
            : null;
        const toggleProof = signingSecret
          ? computeWidgetActionProof(signingSecret, {
              workspaceId,
              taskId,
              expectedCompleted: !completed,
            })
          : undefined;
        return {
          taskId,
          title: clampText(task.title, MAX_TASK_TITLE_CHARS),
          completed,
          scheduledSlot: slot,
          ...(toggleProof ? { toggleProof } : {}),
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
  let actionSecret: string | null = null;
  if (input.actionSecret !== undefined) {
    actionSecret = input.actionSecret;
  } else if (input.lockscreenRedacted !== true && input.tasks.length > 0) {
    actionSecret = getOrCreateWidgetActionSecret({ nativeModuleOverride });
  }
  const snapshot = buildWidgetSnapshot({ ...input, actionSecret });
  const serialized = JSON.stringify(snapshot);
  writeKvString(WIDGET_SNAPSHOT_KV_KEY, serialized);
  await writeWidgetSnapshotNative(serialized, nativeModuleOverride);
  await reloadWidgetsNative(nativeModuleOverride);
  return snapshot;
}

export async function clearAllWidgetSnapshots(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<void> {
  widgetSnapshotEpoch += 1;
  removeKvKey(WIDGET_SNAPSHOT_KV_KEY);
  removeKvKey(MOBILE_KV_KEYS.widgetActionSecret);
  await clearWidgetSnapshotNative(nativeModuleOverride);
  await reloadWidgetsNative(nativeModuleOverride);
}

/**
 * Builds an idempotent widget task toggle deep link carrying `expectedCompleted`, `workspaceId`,
 * and per-install keyed `proof` so forged external intents and double taps are rejected.
 */
export function buildWidgetToggleTaskDeepLink(action: {
  readonly taskId: string;
  readonly expectedCompleted: boolean;
  readonly workspaceId: string;
  readonly proof: string;
}): string {
  const sp = new URLSearchParams();
  sp.set("action", "toggle-task");
  sp.set("taskId", action.taskId);
  sp.set("expectedCompleted", action.expectedCompleted ? "true" : "false");
  sp.set("workspaceId", action.workspaceId);
  sp.set("proof", action.proof);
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
  const rawProofParam = parsed.searchParams.get("proof");
  if (
    rawTaskId === null ||
    rawWorkspaceId === null ||
    rawExpectedParam === null ||
    !isValidWidgetActionProofFormat(rawProofParam)
  ) {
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
    proof: rawProofParam,
  };
}

export function formatWidgetTaskActionRoutePath(action: WidgetTaskToggleAction): string {
  const sp = new URLSearchParams();
  sp.set("taskId", action.taskId);
  sp.set("widgetAction", "toggle-task");
  sp.set("expectedCompleted", action.expectedCompleted ? "true" : "false");
  sp.set("workspaceId", action.workspaceId);
  sp.set("proof", action.proof);
  return `/(tabs)/tasks?${sp.toString()}`;
}

/**
 * Applies a widget task toggle action with fail-closed proof & workspace verification and
 * idempotent `expectedCompleted` semantics.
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
  if (!context.isAuthenticated || context.isReadOnly === true || !verifyWidgetActionProof(action)) {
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
