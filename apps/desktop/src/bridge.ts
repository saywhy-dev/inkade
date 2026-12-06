import {
  formatInkadeDeepLink,
  parseInkadeDeepLink,
  type DistributiveOmit,
  type InkadeDeepLinkRoute,
} from "@inkade/core";

export { formatInkadeDeepLink, parseInkadeDeepLink, type DistributiveOmit, type InkadeDeepLinkRoute };

export const DEFAULT_QUICK_CAPTURE_SHORTCUT = "CommandOrControl+Shift+Space";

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

export interface TauriRuntimeBridge {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen?(
    event: string,
    handler: (payload: unknown) => void,
  ): Promise<() => void> | (() => void);
}

type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type TauriListenFn = (
  event: string,
  handler: (event: { readonly payload: unknown }) => void,
) => Promise<() => void>;

function hasProp<K extends string>(target: unknown, key: K): target is Record<K, unknown> {
  return typeof target === "object" && target !== null && key in target;
}

function readProp(target: unknown, key: string): unknown {
  return hasProp(target, key) ? target[key] : undefined;
}

function isTauriInvokeFn(value: unknown): value is TauriInvokeFn {
  return typeof value === "function";
}

function isTauriListenFn(value: unknown): value is TauriListenFn {
  return typeof value === "function";
}

/**
 * Computes tray badge display and attention status from the number of `waiting_input` ADE threads.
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
 * Detects an active Tauri v2 webview bridge, returning `null` safely in plain browser or test contexts.
 */
export function detectTauriRuntime(): TauriRuntimeBridge | null {
  const tauriGlobal = readProp(globalThis, "__TAURI__");
  const coreInvoke = readProp(readProp(tauriGlobal, "core"), "invoke");
  const internalsInvoke = readProp(readProp(globalThis, "__TAURI_INTERNALS__"), "invoke");

  let resolvedInvoke: TauriInvokeFn | null = null;
  if (isTauriInvokeFn(coreInvoke)) {
    resolvedInvoke = coreInvoke;
  } else if (isTauriInvokeFn(internalsInvoke)) {
    resolvedInvoke = internalsInvoke;
  }
  if (!resolvedInvoke) {
    return null;
  }

  const rawListen = readProp(readProp(tauriGlobal, "event"), "listen");
  const resolvedListen = isTauriListenFn(rawListen) ? rawListen : null;

  return {
    invoke: <T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> =>
      resolvedInvoke<T>(command, args),
    ...(resolvedListen
      ? {
          listen: (event: string, handler: (payload: unknown) => void) =>
            resolvedListen(event, (ev) => handler(ev.payload)),
        }
      : {}),
  };
}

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
