import {
  DEFAULT_HOME_VIEWS,
  SEND_MESSAGE_KEYS,
  type DefaultHomeView,
  type SendMessageKey,
} from "@inkade/core";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
import { isImeEvent } from "./shortcuts.ts";
import { readStorageString, removeStorageKey, writeStorageString } from "./storage.ts";

/**
 * Single source of truth for "which key submits a composer" and for remembering the last
 * main workspace view so `preferences.layout.defaultHomeView === "last"` is real.
 */

export const LAST_HOME_VIEW_STORAGE_KEY = "inkade:last-home-view";

export const HOME_VIEW_PATHS = ["/daily", "/tasks", "/inbox", "/library"] as const;

export type HomeViewPath = (typeof HOME_VIEW_PATHS)[number];

const HOME_VIEW_PATH_SET: ReadonlySet<string> = new Set(HOME_VIEW_PATHS);

export function isHomeViewPath(path: string): path is HomeViewPath {
  return HOME_VIEW_PATH_SET.has(path);
}

/** Strips a deployment base path (`/inkade`) so `/inkade/daily` still matches `/daily`. */
export function stripHomeViewBasePath(pathname: string, basePath: string): string {
  if (!basePath) return pathname;
  if (pathname === basePath) return "/";
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length);
  return pathname;
}

function defaultStorage(): Storage | undefined {
  return typeof window === "undefined" ? undefined : window.localStorage;
}

/** Last visited main view, or `null` when the user never visited one yet. */
export function readLastHomeViewPath(storage: Storage | undefined = defaultStorage()): HomeViewPath | null {
  const stored = readStorageString(storage, LAST_HOME_VIEW_STORAGE_KEY);
  if (!stored) return null;
  return isHomeViewPath(stored) ? stored : null;
}

export function writeLastHomeViewPath(
  path: HomeViewPath,
  storage: Storage | undefined = defaultStorage(),
): void {
  if (!isHomeViewPath(path)) return;
  writeStorageString(storage, LAST_HOME_VIEW_STORAGE_KEY, path);
}

export function clearLastHomeViewPath(storage: Storage | undefined = defaultStorage()): void {
  removeStorageKey(storage, LAST_HOME_VIEW_STORAGE_KEY);
}

/**
 * Records the resolved pathname when it is one of the four main views. Returns the recorded
 * path (or `null`) so callers can keep their own short-circuit bookkeeping.
 */
export function recordHomeView(
  pathname: string,
  options: { readonly basePath?: string; readonly storage?: Storage | undefined } = {},
): HomeViewPath | null {
  const resolved = stripHomeViewBasePath(pathname, options.basePath ?? "");
  if (!isHomeViewPath(resolved)) return null;
  writeLastHomeViewPath(resolved, options.storage ?? defaultStorage());
  return resolved;
}

const DEFAULT_HOME_VIEW_TARGETS: Readonly<Record<Exclude<DefaultHomeView, "last">, HomeViewPath>> = {
  daily: "/daily",
  tasks: "/tasks",
  inbox: "/inbox",
  library: "/library",
};

/** Resolves the `/` landing target for the current `defaultHomeView` preference. */
export function resolveDefaultHomeRoute(
  defaultHomeView: DefaultHomeView,
  storage: Storage | undefined = defaultStorage(),
): HomeViewPath {
  if (defaultHomeView === DEFAULT_HOME_VIEWS.byKey.Last) {
    return readLastHomeViewPath(storage) ?? "/daily";
  }
  return DEFAULT_HOME_VIEW_TARGETS[defaultHomeView] ?? "/daily";
}

export interface SendKeyEventLike {
  readonly key: string;
  readonly shiftKey?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number } | undefined;
}

/**
 * IME guard: an Enter that confirms a pinyin/Japanese candidate must never submit a composer.
 * Reads both the synthetic React event and the underlying native KeyboardEvent.
 */
export function isSendKeyImePending(event: SendKeyEventLike): boolean {
  const native = event.nativeEvent;
  if (native && isImeEvent({ isComposing: Boolean(native.isComposing), keyCode: native.keyCode ?? 0 })) {
    return true;
  }
  return isImeEvent({ isComposing: Boolean(event.isComposing), keyCode: event.keyCode ?? 0 });
}

/**
 * The one place that decides whether a keydown submits.
 * - `mod-enter`: `⌘/Ctrl + Enter` submits, plain `Enter` inserts a newline.
 * - `enter`: plain `Enter` submits, `Shift+Enter` inserts a newline.
 */
export function shouldSubmitWithSendKey(
  event: SendKeyEventLike,
  sendMessageKey: SendMessageKey,
): boolean {
  if (event.key !== "Enter") return false;
  if (isSendKeyImePending(event)) return false;

  const shift = event.shiftKey === true;
  const meta = event.metaKey === true;
  const ctrl = event.ctrlKey === true;
  const alt = event.altKey === true;

  if (sendMessageKey === SEND_MESSAGE_KEYS.byKey.ModEnter) return meta || ctrl;
  return !shift && !meta && !ctrl && !alt;
}

/**
 * Live `preferences.layout.sendMessageKey`. Lives here (not in a feature slice) so composer
 * components across agents / ask / docs can share one implementation without feature cycles.
 */
export function useSendMessageKey(): SendMessageKey {
  const { preferences } = useUserPreferences();
  return preferences.layout.sendMessageKey;
}
