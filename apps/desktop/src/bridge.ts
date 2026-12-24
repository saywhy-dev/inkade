import {
  formatInkadeDeepLink,
  parseInkadeDeepLink,
  type DistributiveOmit,
  type InkadeDeepLinkRoute,
} from "@inkade/core";
import {
  detectTauriRuntime,
  resolveTauriRuntimeBridge,
  getLocalSidecarStatus,
  startLocalSidecar,
  stopLocalSidecar,
  checkDataDirCloudSync,
  type TauriRuntimeBridge,
  type LocalSidecarStatus,
  type StartLocalSidecarInput,
  type CloudSyncCheckResult,
} from "./sidecar-bridge.ts";
import {
  migrateLocalToRemote,
  LocalToRemoteMigrationError,
  assertDesktopStorageWriterCurrent,
  DESKTOP_CHECKPOINT_FILENAME,
  DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME,
  DESKTOP_WRITER_GENERATION_FILENAME,
  DesktopStorageMigrationError,
  runDesktopStorageMigration,
  type DesktopStorageMigrationErrorCode,
  type DesktopStorageMigrationFileSystem,
  type DesktopStorageMigrationResult,
  type DesktopStorageMigrationStageHookEvent,
  type RunDesktopStorageMigrationInput,
  type AssignedTaskFieldsEntry,
  type EntityTypeReconciliationEntry,
  type LocalToRemoteMigrationMode,
  type MigrationProgressPhase,
  type MigrationProgressEvent,
  type MigrationClientLike,
  type MigrationCheckpoint,
  type MigratedEntitiesBreakdown,
  type MigrationReconciliationReport,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationErrorCode,
  type MigrationTargetPreflight,
  type BlankRemoteSeedPolicy,
} from "./migration-engine.ts";
import {
  createNodeMirrorFileSystem,
  runMarkdownEscapeMirror,
  createScheduledMarkdownMirror,
  renderMirrorDocuments,
  joinMirrorPath,
  MarkdownMirrorOperationError,
  MIRROR_MANIFEST_FILENAME,
  MIRROR_JOURNAL_FILENAME,
  MIRROR_MANIFEST_VERSION,
  type MirrorFileSystem,
  type MarkdownMirrorSpace,
  type MarkdownMirrorDocument,
  type MarkdownMirrorManifest,
  type RunMarkdownEscapeMirrorInput,
  type MarkdownMirrorRunResult,
  type ScheduledMarkdownMirrorOptions,
  type ScheduledMarkdownMirrorController,
  type MarkdownMirrorConflict,
  type MirrorConflictReason,
  type MirrorFsOperation,
  type RenderedMirrorFile,
} from "./markdown-mirror.ts";
import {
  clearTauriMirrorAuthorizedState,
  createTauriMirrorFileSystem,
  type DesktopMirrorFileSystem,
  type TauriMirrorInvoker,
} from "./mirror-tauri-fs.ts";

export {
  formatInkadeDeepLink,
  parseInkadeDeepLink,
  detectTauriRuntime,
  resolveTauriRuntimeBridge,
  getLocalSidecarStatus,
  startLocalSidecar,
  stopLocalSidecar,
  checkDataDirCloudSync,
  migrateLocalToRemote,
  LocalToRemoteMigrationError,
  assertDesktopStorageWriterCurrent,
  DESKTOP_CHECKPOINT_FILENAME,
  DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME,
  DESKTOP_WRITER_GENERATION_FILENAME,
  DesktopStorageMigrationError,
  runDesktopStorageMigration,
  type DesktopStorageMigrationErrorCode,
  type DesktopStorageMigrationFileSystem,
  type DesktopStorageMigrationResult,
  type DesktopStorageMigrationStageHookEvent,
  type RunDesktopStorageMigrationInput,
  createNodeMirrorFileSystem,
  runMarkdownEscapeMirror,
  createScheduledMarkdownMirror,
  clearTauriMirrorAuthorizedState,
  createTauriMirrorFileSystem,
  renderMirrorDocuments,
  joinMirrorPath,
  MarkdownMirrorOperationError,
  MIRROR_MANIFEST_FILENAME,
  MIRROR_JOURNAL_FILENAME,
  MIRROR_MANIFEST_VERSION,
  type DistributiveOmit,
  type InkadeDeepLinkRoute,
  type TauriRuntimeBridge,
  type LocalSidecarStatus,
  type StartLocalSidecarInput,
  type CloudSyncCheckResult,
  type AssignedTaskFieldsEntry,
  type EntityTypeReconciliationEntry,
  type LocalToRemoteMigrationMode,
  type MigrationProgressPhase,
  type MigrationProgressEvent,
  type MigrationClientLike,
  type MigrationCheckpoint,
  type MigratedEntitiesBreakdown,
  type MigrationReconciliationReport,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationErrorCode,
  type MigrationTargetPreflight,
  type BlankRemoteSeedPolicy,
  type MirrorFileSystem,
  type MarkdownMirrorSpace,
  type MarkdownMirrorDocument,
  type MarkdownMirrorManifest,
  type RunMarkdownEscapeMirrorInput,
  type MarkdownMirrorRunResult,
  type ScheduledMarkdownMirrorOptions,
  type ScheduledMarkdownMirrorController,
  type MarkdownMirrorConflict,
  type MirrorConflictReason,
  type MirrorFsOperation,
  type RenderedMirrorFile,
  type DesktopMirrorFileSystem,
  type TauriMirrorInvoker,
};

export const DEFAULT_QUICK_CAPTURE_SHORTCUT = "CommandOrControl+Shift+Space";
export const DESKTOP_SHORTCUT_CONFLICT_EVENT = "inkade://shortcut-conflict";
export const DESKTOP_MENU_ACTION_EVENT = "inkade://menu-action";

export type DesktopMenuAction =
  | "open-settings"
  | "close-tab-or-window"
  | "command-palette"
  | "toggle-sidebar";

export interface QuickCaptureShortcutStatus {
  readonly activeShortcut: string;
  readonly configuredShortcut: string;
  readonly conflictError: string | null;
}

const SHORTCUT_MODIFIERS = new Set([
  "command", "cmd", "commandorcontrol", "cmdorctrl",
  "control", "ctrl", "shift", "alt", "option", "super", "meta",
]);

const SHORTCUT_NAMED_KEYS = new Set([
  "space", "tab", "enter", "return", "escape", "esc",
  "backspace", "delete", "insert", "up", "down", "left", "right",
  "home", "end", "pageup", "pagedown",
]);

/** True for a single alphanumeric key, `F1`–`F24`, or a named key. */
function isValidShortcutKey(token: string): boolean {
  return (
    /^[A-Za-z0-9]$/.test(token) ||
    /^F([1-9]|1[0-9]|2[0-4])$/i.test(token) ||
    SHORTCUT_NAMED_KEYS.has(token.toLowerCase())
  );
}

function invalidShortcutAccelerator(accelerator: string, reason: string): never {
  throw new Error(`Invalid global shortcut accelerator "${accelerator}": ${reason}`);
}

export interface TrayAttentionState {
  readonly waitingCount: number;
  readonly hasAttention: boolean;
  readonly badgeText: string;
  readonly status: "idle" | "attention";
}

export interface GlobalShortcutRegistration {
  readonly accelerator: string;
  readonly action: "toggle-quick-capture";
  readonly webviewWindow: "quick-capture";
}

export interface DesktopNotificationPayload {
  readonly title: string;
  readonly body: string;
  readonly deepLink?: string | undefined;
}

/**
 * Computes tray badge display and attention status from the number of `waiting_input` external sessions.
 */
export function resolveTrayAttentionBadge(waitingCount: number): TrayAttentionState {
  const safeCount = Number.isFinite(waitingCount) ? Math.max(0, Math.floor(waitingCount)) : 0;
  if (safeCount === 0) {
    return {
      waitingCount: 0,
      hasAttention: false,
      badgeText: "",
      status: "idle",
    };
  }
  return {
    waitingCount: safeCount,
    hasAttention: true,
    badgeText: safeCount > 99 ? "99+" : String(safeCount),
    status: "attention",
  };
}

/**
 * Validates and constructs the Tauri v2 global quick-capture shortcut descriptor.
 */
export function createGlobalQuickCaptureShortcut(
  accelerator: string = DEFAULT_QUICK_CAPTURE_SHORTCUT,
): GlobalShortcutRegistration {
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  const key = parts.pop();
  // A bare key or a modifier-only string would register a hotkey nobody asked for.
  if (key === undefined || parts.length === 0) {
    invalidShortcutAccelerator(accelerator, "expected at least one modifier followed by one key");
  }

  const seenModifiers = new Set<string>();
  for (const modifier of parts) {
    const normalized = modifier.toLowerCase();
    if (!SHORTCUT_MODIFIERS.has(normalized)) {
      invalidShortcutAccelerator(accelerator, `"${modifier}" is not a modifier`);
    }
    if (seenModifiers.has(normalized)) {
      invalidShortcutAccelerator(accelerator, `duplicate modifier "${modifier}"`);
    }
    seenModifiers.add(normalized);
  }
  if (!isValidShortcutKey(key)) {
    invalidShortcutAccelerator(accelerator, `"${key}" is not a supported key`);
  }

  return {
    accelerator: [...parts, key].join("+"),
    action: "toggle-quick-capture",
    webviewWindow: "quick-capture",
  };
}

/**
 * Registers the desktop quick-capture global shortcut when running under Tauri.
 */

export async function registerGlobalQuickCaptureShortcut(
  accelerator: string = DEFAULT_QUICK_CAPTURE_SHORTCUT,
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<GlobalShortcutRegistration> {
  const registration = createGlobalQuickCaptureShortcut(accelerator);
  if (runtime) {
    await runtime.invoke("register_quick_capture_shortcut", {
      accelerator: registration.accelerator,
    });
  }
  return registration;
}

/**
 * Reads the OS-registered quick-capture hotkey state and any active conflict error.
 * Resolves `null` outside the desktop shell.
 */
export async function getQuickCaptureShortcutStatus(
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<QuickCaptureShortcutStatus | null> {
  if (!runtime) return null;
  const raw = await runtime.invoke<unknown>("get_quick_capture_shortcut_status");
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") {
    throw new Error('Invalid desktop IPC field "shortcutStatus": expected object.');
  }
  const record = raw as Record<string, unknown>;
  const activeShortcut = record["activeShortcut"];
  const configuredShortcut = record["configuredShortcut"];
  const conflictError = record["conflictError"];
  if (typeof activeShortcut !== "string" || typeof configuredShortcut !== "string") {
    throw new Error(
      'Invalid desktop IPC field "shortcutStatus": expected string activeShortcut and configuredShortcut.',
    );
  }
  let normalizedConflictError: string | null = null;
  if (typeof conflictError === "string") {
    normalizedConflictError = conflictError;
  } else if (conflictError !== null && conflictError !== undefined) {
    throw new Error(
      'Invalid desktop IPC field "shortcutStatus": expected string or null conflictError.',
    );
  }
  return {
    activeShortcut,
    configuredShortcut,
    conflictError: normalizedConflictError,
  };
}

/**
 * Hides the desktop main window to the tray instead of destroying it.
 * Resolves `false` outside the desktop shell.
 */
export async function hideMainWindow(
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<boolean> {
  if (!runtime) return false;
  await runtime.invoke("hide_main_window");
  return true;
}

export async function toggleQuickCaptureWindow(
  visible?: boolean,
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<boolean> {
  if (runtime) {
    return await runtime.invoke<boolean>("toggle_quick_capture", {
      ...(visible !== undefined ? { visible } : {}),
    });
  }
  return visible ?? false;
}

export async function syncTrayWaitingInputCount(
  waitingCount: number,
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<TrayAttentionState> {
  const state = resolveTrayAttentionBadge(waitingCount);
  if (runtime) {
    await runtime.invoke("update_tray_attention", {
      waitingCount: state.waitingCount,
    });
  }
  return state;
}

export async function dispatchDesktopNotification(
  payload: DesktopNotificationPayload,
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<boolean> {
  if (runtime) {
    await runtime.invoke("send_desktop_notification", {
      title: payload.title,
      body: payload.body,
      deepLink: payload.deepLink ?? null,
    });
    return true;
  }

  if (typeof globalThis.Notification === "function" && globalThis.Notification.permission === "granted") {
    new globalThis.Notification(payload.title, { body: payload.body });
    return true;
  }

  return false;
}

export async function openDeepLinkInMainWindow(
  rawUrl: string,
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<InkadeDeepLinkRoute | null> {
  const route = parseInkadeDeepLink(rawUrl);
  if (!route) return null;

  if (runtime) {
    await runtime.invoke("navigate_main_window", {
      path: route.webPath,
    });
  }
  return route;
}

export interface DesktopDirectoryPickInput {
  /** Native dialog title, e.g. "Choose where Markdown files are mirrored". */
  readonly title?: string | undefined;
  /** Absolute path the picker should open at, when the host can honour it. */
  readonly defaultPath?: string | undefined;
}

export interface PickedDesktopDirectory {
  readonly path: string;
  readonly handle: string;
}

/**
 * Opens the host's native folder picker and resolves the chosen canonical directory together
 * with the session-scoped handle required by `mirror_authorize_root`.
 *
 * Resolves `null` when no Tauri bridge is present (plain browser, tests) or when the user
 * cancels — never a guessed path. Only desktop builds that ship the `pick_directory` command
 * can succeed, so callers must hide the affordance outside the desktop shell.
 */
export async function pickDesktopDirectory(
  input: DesktopDirectoryPickInput = {},
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<PickedDesktopDirectory | null> {
  if (!runtime) return null;
  const picked = await runtime.invoke<unknown>("pick_directory", {
    title: input.title ?? null,
    defaultPath: input.defaultPath ?? null,
  });
  if (picked === null || picked === undefined) return null;
  if (typeof picked !== "object") {
    throw new Error('Invalid desktop IPC field "picked": expected { path, handle }.');
  }
  const record = picked as Record<string, unknown>;
  const path = record["path"];
  const handle = record["handle"];
  if (
    typeof path !== "string" ||
    path.trim().length === 0 ||
    typeof handle !== "string" ||
    handle.trim().length === 0
  ) {
    throw new Error('Invalid desktop IPC field "picked": expected non-empty path and handle.');
  }
  return { path, handle };
}

/** True when this renderer runs inside the desktop shell that owns the native picker. */
export function supportsNativeDirectoryPicker(
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): boolean {
  return runtime !== null;
}
