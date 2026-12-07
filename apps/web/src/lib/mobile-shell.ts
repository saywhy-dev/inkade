import {
  MOBILE_ACCENT_PRESETS,
  MOBILE_SURFACE_THEMES,
  type MobileAccentPreset,
  type MobileShellWebToHostMessage,
  type MobileSurfaceTheme,
} from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";

export interface InkadeMobileShellBootstrap {
  readonly version: 1;
  readonly platform: string;
  readonly authMode: "token" | "local-auto";
  readonly token?: string | undefined;
  readonly locale?: string | undefined;
  readonly nativeBridge?: boolean | undefined;
  readonly offlineShellOrigin?: string | undefined;
  readonly serverOrigin?: string | undefined;
  readonly cachedWhoami?: unknown;
  readonly cachedBootstrap?: unknown;
}

export interface InkadeMobileNativeBridge {
  readonly version: 1;
  readonly listReplicaEntities?: (
    entityType: "space" | "document" | "outline_node",
    opts?: { readonly spaceId?: string | undefined; readonly documentId?: string | undefined },
  ) => Promise<{ readonly ok?: boolean; readonly entities?: readonly unknown[] }>;
}

declare global {
  interface Window {
    __INKADE_MOBILE_SHELL__?: InkadeMobileShellBootstrap;
    __INKADE_MOBILE_BRIDGE__?: InkadeMobileNativeBridge;
    ReactNativeWebView?: {
      postMessage?: (data: string) => void;
    };
  }
}

export function getMobileNativeBridge(): InkadeMobileNativeBridge | null {
  if (typeof window === "undefined") return null;
  return window.__INKADE_MOBILE_BRIDGE__ ?? null;
}

export function isNativeMobileShell(): boolean {
  if (typeof window === "undefined") return false;
  return (
    Boolean(window.__INKADE_MOBILE_SHELL__) ||
    typeof window.ReactNativeWebView?.postMessage === "function"
  );
}

/**
 * Returns true when running inside the bundled native offline shell where `/api/v1/*`
 * travels over the request-response Keychain RPC bridge rather than direct streaming HTTP.
 */
export function isBundledMobileRpcBridge(): boolean {
  if (typeof window === "undefined") return false;
  return window.__INKADE_MOBILE_SHELL__?.nativeBridge === true;
}

export function getMobileShellInjectedToken(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const boot = window.__INKADE_MOBILE_SHELL__;
  if (!boot || boot.authMode !== "token" || !boot.token) return undefined;
  const trimmed = boot.token.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function getMobileShellServerOrigin(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = window.__INKADE_MOBILE_SHELL__?.serverOrigin?.trim();
  return raw && /^https?:\/\//i.test(raw) ? raw.replace(/\/+$/, "") : undefined;
}

export function clearMobileShellInjectedToken(): void {
  if (typeof window === "undefined") return;
  const boot = window.__INKADE_MOBILE_SHELL__;
  if (boot) {
    window.__INKADE_MOBILE_SHELL__ = {
      ...boot,
      token: undefined,
      cachedWhoami: undefined,
      cachedBootstrap: undefined,
    };
  }
}

export function postToNativeShell(msg: MobileShellWebToHostMessage): boolean {
  if (typeof window === "undefined") return false;
  const post = window.ReactNativeWebView?.postMessage;
  if (typeof post !== "function") return false;
  try {
    post.call(window.ReactNativeWebView, JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

function parseDatasetEnum<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
): T | undefined {
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

export function notifyNativeShellTheme(): void {
  if (typeof document === "undefined" || !isNativeMobileShell()) return;
  const root = document.documentElement;
  const isDark = root.classList.contains("dark");
  const computedBg =
    typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(root).getPropertyValue("--background").trim()
      : "";
  const backgroundColor = computedBg || (isDark ? "#141517" : "#ffffff");
  const surface = parseDatasetEnum<MobileSurfaceTheme>(root.dataset.surface, MOBILE_SURFACE_THEMES);
  const accent = parseDatasetEnum<MobileAccentPreset>(root.dataset.accent, MOBILE_ACCENT_PRESETS);
  const rawThemePref = root.dataset.themePreference;
  const preference: "system" | MobileSurfaceTheme | undefined =
    rawThemePref === "system" ? "system" : surface;
  postToNativeShell({
    kind: "theme_sync",
    isDark,
    backgroundColor,
    ...(preference ? { preference } : {}),
    ...(surface ? { surface } : {}),
    ...(accent ? { accent } : {}),
  });
}

export function installMobileShellBridge(options: {
  readonly queryClient: QueryClient;
  readonly navigateToPath: (path: string) => void;
}): () => void {
  if (typeof window === "undefined" || typeof document === "undefined" || !isNativeMobileShell()) {
    return () => {};
  }

  document.documentElement.dataset.mobileShell = "native";
  notifyNativeShellTheme();

  const observer =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          notifyNativeShellTheme();
        })
      : null;
  observer?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme-preference", "data-surface", "data-accent", "data-paper"],
  });

  const onRefresh = (): void => {
    void options.queryClient.invalidateQueries();
  };

  const onNavigate = (event: Event): void => {
    const custom = event as CustomEvent<{ readonly path?: string | undefined }>;
    const path = custom.detail?.path;
    if (typeof path === "string" && path.startsWith("/")) {
      options.navigateToPath(path);
    }
  };

  window.addEventListener("inkade:mobile-shell-refresh", onRefresh);
  window.addEventListener("inkade:mobile-shell-navigate", onNavigate);

  return () => {
    observer?.disconnect();
    window.removeEventListener("inkade:mobile-shell-refresh", onRefresh);
    window.removeEventListener("inkade:mobile-shell-navigate", onNavigate);
  };
}
