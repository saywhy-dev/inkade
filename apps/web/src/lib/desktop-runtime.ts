import {
  detectTauriRuntime,
  getLocalSidecarStatus,
  startLocalSidecar,
  type LocalSidecarStatus,
  type StartLocalSidecarInput,
  type TauriRuntimeBridge,
} from "@inkade/desktop/bridge";
import { t } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import {
  getEffectiveServerBaseUrl,
  getSidecarSecret,
  setRemoteServerBaseUrl,
  setSidecarSecret,
} from "./api.ts";
import { readStorageString, removeStorageKey, writeStorageString } from "./storage.ts";

export const DESKTOP_MODE_STORAGE_KEY = "inkade:desktop:mode";
export const DESKTOP_DATA_DIR_STORAGE_KEY = "inkade:desktop:dataDir";

export type DesktopWorkspaceMode = "local" | "remote";

export type DesktopBootstrapResult =
  | { readonly kind: "not_desktop" }
  | {
      readonly kind: "ready";
      readonly mode: DesktopWorkspaceMode;
      readonly status?: LocalSidecarStatus | undefined;
    }
  | {
      readonly kind: "needs_onboarding";
      readonly initialMode: DesktopWorkspaceMode;
      readonly error?: string | undefined;
    };

export interface BootstrapDesktopSidecarDeps {
  readonly detectRuntime?: (() => TauriRuntimeBridge | null) | undefined;
  readonly getSidecarStatus?:
    | ((bridge?: TauriRuntimeBridge | null) => Promise<LocalSidecarStatus>)
    | undefined;
  readonly startSidecar?:
    | ((
        input?: StartLocalSidecarInput,
        bridge?: TauriRuntimeBridge | null,
      ) => Promise<LocalSidecarStatus>)
    | undefined;
}

function getLocalStorageSafe(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

function isLoopbackHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1" ||
        parsed.hostname === "[::1]")
    );
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

export function readDesktopModePreference(): DesktopWorkspaceMode | null {
  const raw = readStorageString(getLocalStorageSafe(), DESKTOP_MODE_STORAGE_KEY);
  return raw === "local" || raw === "remote" ? raw : null;
}

export function writeDesktopModePreference(mode: DesktopWorkspaceMode | null): void {
  const storage = getLocalStorageSafe();
  if (!mode) {
    removeStorageKey(storage, DESKTOP_MODE_STORAGE_KEY);
    return;
  }
  writeStorageString(storage, DESKTOP_MODE_STORAGE_KEY, mode);
}

export function readDesktopDataDirPreference(): string | null {
  return readStorageString(getLocalStorageSafe(), DESKTOP_DATA_DIR_STORAGE_KEY);
}

export function writeDesktopDataDirPreference(dataDir: string | null): void {
  const storage = getLocalStorageSafe();
  const trimmed = dataDir?.trim() ?? "";
  if (!trimmed) {
    removeStorageKey(storage, DESKTOP_DATA_DIR_STORAGE_KEY);
    return;
  }
  writeStorageString(storage, DESKTOP_DATA_DIR_STORAGE_KEY, trimmed);
}

export function clearDesktopRuntimePreferences(): void {
  writeDesktopModePreference(null);
  writeDesktopDataDirPreference(null);
}

/**
 * Binds the Web API client to a running local desktop Sidecar and persists local standalone mode.
 */
export function applyLocalSidecarConnection(status: LocalSidecarStatus): void {
  if (!status.running || !status.url) {
    throw new Error("Local desktop Sidecar is not running with a valid URL.");
  }
  setSidecarSecret(status.secret);
  setRemoteServerBaseUrl(status.url);
  writeDesktopModePreference("local");
  if (status.dataDir) {
    writeDesktopDataDirPreference(status.dataDir);
  }
}

/**
 * Binds the Web API client to a remote self-hosted Inkade server and clears local Sidecar secret.
 */
export function applyRemoteDesktopConnection(remoteUrl: string): void {
  setSidecarSecret(null);
  setRemoteServerBaseUrl(remoteUrl);
  writeDesktopModePreference("remote");
}

/**
 * Returns true when running inside Tauri Desktop before any reachable server/Sidecar connection
 * has been bound, so background sync loops wait until onboarding or auto-start completes.
 */
export function shouldDeferTauriSyncStart(client: InkadeClient): boolean {
  if (detectTauriRuntime() === null) {
    return false;
  }
  const baseUrl = client.getConnectionConfig().baseUrl;
  if (!/^https?:\/\//i.test(baseUrl)) {
    return true;
  }
  if (readDesktopModePreference() === "local" && getSidecarSecret() === null) {
    return true;
  }
  return false;
}

/**
 * Ensures the Tauri desktop shell has a live backend connection before `AuthGate` probes `/bootstrap`:
 * - Re-hydrates the in-memory Sidecar secret on reload / secondary window when Sidecar is already live.
 * - Auto-starts the local Sidecar when the user previously chose Local Standalone mode.
 * - Falls back to `needs_onboarding` on first run (zero server configured) or if Sidecar start fails.
 */
export async function bootstrapDesktopSidecarIfNeeded(
  deps: BootstrapDesktopSidecarDeps = {},
): Promise<DesktopBootstrapResult> {
  const detectFn = deps.detectRuntime ?? detectTauriRuntime;
  const bridge = detectFn();
  if (!bridge) {
    return { kind: "not_desktop" };
  }

  const getStatusFn = deps.getSidecarStatus ?? getLocalSidecarStatus;
  const startFn = deps.startSidecar ?? startLocalSidecar;

  try {
    const current = await getStatusFn(bridge);
    if (current.running && current.url) {
      applyLocalSidecarConnection(current);
      return { kind: "ready", mode: "local", status: current };
    }
  } catch (error) {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return {
      kind: "needs_onboarding",
      initialMode: readDesktopModePreference() ?? "local",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const savedMode = readDesktopModePreference();
  if (savedMode === "local") {
    const savedDataDir = readDesktopDataDirPreference();
    try {
      const started = await startFn(
        {
          ...(savedDataDir ? { dataDir: savedDataDir } : {}),
          allowCloudSync: false,
        },
        bridge,
      );
      if (started.running && started.url) {
        applyLocalSidecarConnection(started);
        return { kind: "ready", mode: "local", status: started };
      }
      return {
        kind: "needs_onboarding",
        initialMode: "local",
        // Translate before it leaves the bootstrap call so the onboarding surface renders a
        // localized sentence instead of raw English nested inside a localized prefix.
        error: t("desktop.sidecarStoppedUnexpectedly"),
      };
    } catch (error) {
      // intentional-fallback: best-effort operation failed; return structured fallback result
      return {
        kind: "needs_onboarding",
        initialMode: "local",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const effectiveBaseUrl = getEffectiveServerBaseUrl();
  const hasHttpBaseUrl = /^https?:\/\//i.test(effectiveBaseUrl);
  if (savedMode === "remote" && hasHttpBaseUrl) {
    setSidecarSecret(null);
    return { kind: "ready", mode: "remote" };
  }

  // Legacy desktop config compatibility: keep an existing non-loopback remote server URL.
  if (savedMode === null && hasHttpBaseUrl && !isLoopbackHttpUrl(effectiveBaseUrl)) {
    setSidecarSecret(null);
    return { kind: "ready", mode: "remote" };
  }

  return {
    kind: "needs_onboarding",
    initialMode: savedMode ?? "local",
  };
}
