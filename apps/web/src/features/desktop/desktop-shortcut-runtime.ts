import {
  DEFAULT_QUICK_CAPTURE_SHORTCUT,
  DESKTOP_SHORTCUT_CONFLICT_EVENT,
  createGlobalQuickCaptureShortcut,
  detectTauriRuntime,
  getQuickCaptureShortcutStatus,
  registerGlobalQuickCaptureShortcut,
  type QuickCaptureShortcutStatus,
  type TauriRuntimeBridge,
} from "@inkade/desktop/bridge";
import { t } from "@inkade/i18n";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { readStorageString, writeStorageString } from "../../lib/storage.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export const QUICK_CAPTURE_SHORTCUT_STORAGE_KEY = "inkade:desktop:quick-capture-shortcut";

export const QUICK_CAPTURE_SHORTCUT_PRESETS = [
  DEFAULT_QUICK_CAPTURE_SHORTCUT,
  "CommandOrControl+Shift+I",
  "CommandOrControl+Alt+Space",
] as const;

export interface DesktopShortcutSnapshot {
  readonly status: QuickCaptureShortcutStatus | null;
  readonly configuredShortcut: string;
  readonly loading: boolean;
  readonly applying: boolean;
  readonly lastError: string | null;
}

export type ApplyShortcutResult =
  | { readonly ok: true; readonly accelerator: string }
  | { readonly ok: false; readonly error: string };

const INITIAL_SNAPSHOT: DesktopShortcutSnapshot = {
  status: null,
  configuredShortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT,
  loading: false,
  applying: false,
  lastError: null,
};

let snapshot: DesktopShortcutSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();

function emitSnapshot(next: DesktopShortcutSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribeSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): DesktopShortcutSnapshot {
  return snapshot;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readPersistedQuickCaptureShortcut(): string {
  const storage = typeof window !== "undefined" ? window.localStorage : undefined;
  const raw = readStorageString(storage, QUICK_CAPTURE_SHORTCUT_STORAGE_KEY);
  if (!raw) return DEFAULT_QUICK_CAPTURE_SHORTCUT;
  try {
    return createGlobalQuickCaptureShortcut(raw).accelerator;
  } catch (error) {
    emitSnapshot({
      ...snapshot,
      lastError: errorMessage(error),
    });
    return DEFAULT_QUICK_CAPTURE_SHORTCUT;
  }
}

function writePersistedQuickCaptureShortcut(accelerator: string): boolean {
  const storage = typeof window !== "undefined" ? window.localStorage : undefined;
  return writeStorageString(storage, QUICK_CAPTURE_SHORTCUT_STORAGE_KEY, accelerator);
}

function parseShortcutConflictPayload(
  payload: unknown,
): { readonly accelerator: string; readonly error: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const accelerator = record["accelerator"];
  const error = record["error"];
  if (typeof accelerator !== "string" || typeof error !== "string") return null;
  return { accelerator, error };
}

export function resetDesktopShortcutStoreForTests(): void {
  emitSnapshot({
    ...INITIAL_SNAPSHOT,
    configuredShortcut: readPersistedQuickCaptureShortcut(),
  });
}

export async function refreshQuickCaptureShortcutStatus(
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<QuickCaptureShortcutStatus | null> {
  if (!runtime) return null;
  emitSnapshot({ ...snapshot, loading: true });
  try {
    const status = await getQuickCaptureShortcutStatus(runtime);
    const configured = status?.configuredShortcut || readPersistedQuickCaptureShortcut();
    emitSnapshot({
      ...snapshot,
      status,
      configuredShortcut: configured,
      loading: false,
      lastError: status?.conflictError ?? null,
    });
    return status;
  } catch (error) {
    emitSnapshot({
      ...snapshot,
      loading: false,
      lastError: errorMessage(error),
    });
    return null;
  }
}

export async function applyAndPersistQuickCaptureShortcut(
  accelerator: string,
  runtime: TauriRuntimeBridge | null = detectTauriRuntime(),
): Promise<ApplyShortcutResult> {
  let normalized: string;
  try {
    normalized = createGlobalQuickCaptureShortcut(accelerator).accelerator;
  } catch (error) {
    const msg = errorMessage(error);
    emitSnapshot({
      ...snapshot,
      applying: false,
      lastError: msg,
    });
    return { ok: false, error: msg };
  }

  emitSnapshot({ ...snapshot, applying: true, lastError: null });
  try {
    await registerGlobalQuickCaptureShortcut(normalized, runtime);
    writePersistedQuickCaptureShortcut(normalized);
    emitSnapshot({
      status: {
        activeShortcut: normalized,
        configuredShortcut: normalized,
        conflictError: null,
      },
      configuredShortcut: normalized,
      loading: false,
      applying: false,
      lastError: null,
    });
    return { ok: true, accelerator: normalized };
  } catch (error) {
    const msg = errorMessage(error);
    emitSnapshot({
      status: {
        activeShortcut: snapshot.status?.activeShortcut ?? "",
        configuredShortcut: normalized,
        conflictError: msg,
      },
      configuredShortcut: normalized,
      loading: false,
      applying: false,
      lastError: msg,
    });
    return { ok: false, error: msg };
  }
}

export function useDesktopShortcutState(): DesktopShortcutSnapshot {
  return useSyncExternalStore(subscribeSnapshot, getSnapshot, getSnapshot);
}

/**
 * Syncs the persisted quick-capture hotkey with Tauri on cold start and listens for
 * `inkade://shortcut-conflict` events so the user gets an actionable recovery notice.
 */
export function useDesktopShortcutRuntime(options: {
  readonly runtime?: TauriRuntimeBridge | null | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
}): void {
  const onOpenSettingsRef = useRef(options.onOpenSettings);
  const notifiedConflictRef = useRef<string | null>(null);
  onOpenSettingsRef.current = options.onOpenSettings;

  const runtime = options.runtime === undefined ? detectTauriRuntime() : options.runtime;

  useEffect(() => {
    if (!runtime) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const notifyConflictOnce = (accelerator: string, error: string): void => {
      const key = `${accelerator}::${error}`;
      if (notifiedConflictRef.current === key) return;
      notifiedConflictRef.current = key;
      inkadeNotifier.withAction({
        type: "warning",
        title: t("desktop.shortcutConflictTitle"),
        description: t("desktop.shortcutConflictDesc", { shortcut: accelerator, error }),
        actionLabel: t("desktop.shortcutConflictGoSettingsAction"),
        onAction: () => {
          onOpenSettingsRef.current?.();
        },
      });
    };

    const persisted = readPersistedQuickCaptureShortcut();
    emitSnapshot({ ...snapshot, configuredShortcut: persisted });

    const syncStartup = async (): Promise<boolean> => {
      const initialStatus = await refreshQuickCaptureShortcutStatus(runtime);
      if (disposed) return initialStatus !== null;
      if (persisted !== DEFAULT_QUICK_CAPTURE_SHORTCUT) {
        const result = await applyAndPersistQuickCaptureShortcut(persisted, runtime);
        if (!disposed && !result.ok) {
          notifyConflictOnce(persisted, result.error);
        }
        return result.ok;
      }
      if (initialStatus?.conflictError) {
        notifyConflictOnce(initialStatus.configuredShortcut || persisted, initialStatus.conflictError);
      }
      return initialStatus !== null;
    };
    void syncStartup();

    if (runtime.listen) {
      void Promise.resolve(
        runtime.listen(DESKTOP_SHORTCUT_CONFLICT_EVENT, (payload) => {
          if (disposed) return;
          const parsed = parseShortcutConflictPayload(payload);
          if (!parsed) return;
          emitSnapshot({
            ...snapshot,
            status: {
              activeShortcut: snapshot.status?.activeShortcut ?? "",
              configuredShortcut: parsed.accelerator,
              conflictError: parsed.error,
            },
            configuredShortcut: parsed.accelerator,
            lastError: parsed.error,
          });
          notifyConflictOnce(parsed.accelerator, parsed.error);
        }),
      )
        .then(
          (fn) => {
            if (disposed) fn();
            else unlisten = fn;
          },
          (error: unknown) => {
            if (!disposed) {
              emitSnapshot({
                ...snapshot,
                lastError: errorMessage(error),
              });
            }
          },
        );
    }

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [runtime]);
}
