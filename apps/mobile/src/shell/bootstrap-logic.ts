import {
  parseMobileShellWebMessage,
  type MobileAccentPreset,
  type MobileCaptureTarget,
  type MobileShellHapticStyle,
  type MobileSurfaceTheme,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { isStrictHttpUrl } from "../lib/url.ts";
import type { StoredConnectionCredentials } from "../storage/credentials.ts";

export interface MobileBootstrapDeps {
  readonly loadCredentials: () => Promise<StoredConnectionCredentials | null>;
  readonly loadCachedWhoami: (creds: StoredConnectionCredentials) => WhoAmIScopeResponse | null;
  readonly fetchWhoami: (creds: StoredConnectionCredentials) => Promise<WhoAmIScopeResponse>;
  readonly onUnconfigured: () => void;
  readonly onConnecting: (creds: StoredConnectionCredentials) => void;
  readonly onConnected: (
    creds: StoredConnectionCredentials,
    whoami: WhoAmIScopeResponse,
  ) => void;
  readonly onAuthError: (message: string) => void;
  readonly onOfflineFallback: (
    cachedWhoami: WhoAmIScopeResponse | null,
    creds: StoredConnectionCredentials,
  ) => void;
  readonly fallbackErrorMessage: string;
  readonly isActive?: () => boolean;
}

export type MobileBootstrapOutcome =
  | { readonly kind: "cancelled" }
  | { readonly kind: "unconfigured" }
  | { readonly kind: "connected"; readonly whoami: WhoAmIScopeResponse }
  | { readonly kind: "auth_error"; readonly status: 401 | 403; readonly message: string }
  | { readonly kind: "offline_fallback"; readonly cachedWhoami: WhoAmIScopeResponse | null };

function extractHttpStatus(error: unknown): number | null {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { readonly status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return null;
}

/**
 * Pure cold-start connection state machine shared by `app/_layout.tsx` and unit tests:
 * - missing credentials -> `unconfigured`
 * - 401 / 403 -> `error` (never falls back offline)
 * - transient / network error -> `connected` with `isOnline=false` preserving `cachedWhoami`
 */
export async function runMobileAppBootstrap(
  deps: MobileBootstrapDeps,
): Promise<MobileBootstrapOutcome> {
  const creds = await deps.loadCredentials();
  if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
  if (!creds) {
    deps.onUnconfigured();
    return { kind: "unconfigured" };
  }

  deps.onConnecting(creds);
  try {
    const whoami = await deps.fetchWhoami(creds);
    if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
    deps.onConnected(creds, whoami);
    return { kind: "connected", whoami };
  } catch (error) {
    if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
    const status = extractHttpStatus(error);
    if (status === 401 || status === 403) {
      const message = error instanceof Error ? error.message : deps.fallbackErrorMessage;
      deps.onAuthError(message);
      return { kind: "auth_error", status, message };
    }
    const cachedWhoami = deps.loadCachedWhoami(creds);
    deps.onOfflineFallback(cachedWhoami, creds);
    return { kind: "offline_fallback", cachedWhoami };
  }
}

export function isSafeMobileExternalUrl(rawUrl: string): boolean {
  return isStrictHttpUrl(rawUrl);
}

export interface MobileWebShellMessageHandlers {
  readonly onReady: (path: string) => void;
  readonly onServerUnreachable: (message: string) => void;
  readonly onThemeSync: (payload: {
    readonly isDark: boolean;
    readonly backgroundColor: string;
    readonly preference?: "system" | MobileSurfaceTheme | undefined;
    readonly surface?: MobileSurfaceTheme | undefined;
    readonly accent?: MobileAccentPreset | undefined;
  }) => void;
  readonly onOpenNativeCapture: (params: {
    readonly target?: MobileCaptureTarget | undefined;
    readonly text?: string | undefined;
    readonly url?: string | undefined;
    readonly title?: string | undefined;
  }) => void;
  readonly onOpenShellSettings: () => void;
  readonly clearCredentials: () => Promise<void>;
  readonly onSignOutComplete: () => void;
  readonly openExternalUrl: (url: string) => Promise<void> | void;
  readonly onHaptic: (style: MobileShellHapticStyle) => void;
  readonly offlineFallbackMessage: string;
}

/**
 * Pure WebView postMessage dispatcher extracted from `app/web.tsx`.
 * Validates payloads through `@inkade/core`'s `parseMobileShellWebMessage` and enforces
 * strict `http:`/`https:` protocol gating on `open_external_url`.
 */
export async function handleMobileWebShellMessage(
  rawData: unknown,
  handlers: MobileWebShellMessageHandlers,
): Promise<boolean> {
  const msg = parseMobileShellWebMessage(rawData);
  if (!msg) return false;

  switch (msg.kind) {
    case "ready":
      handlers.onReady(msg.path);
      return true;
    case "server_unreachable":
      handlers.onServerUnreachable(msg.message || handlers.offlineFallbackMessage);
      return true;
    case "theme_sync":
      handlers.onThemeSync({
        isDark: msg.isDark,
        backgroundColor: msg.backgroundColor,
        preference: msg.preference,
        surface: msg.surface,
        accent: msg.accent,
      });
      return true;
    case "open_native_capture":
      handlers.onOpenNativeCapture({
        target: msg.target,
        text: msg.text,
        url: msg.url,
        title: msg.title,
      });
      return true;
    case "open_shell_settings":
      handlers.onOpenShellSettings();
      return true;
    case "sign_out":
      try {
        await handlers.clearCredentials();
      } catch {
        // Proceed clearing session even if credential cleanup fails.
      }
      handlers.onSignOutComplete();
      return true;
    case "open_external_url":
      if (isSafeMobileExternalUrl(msg.url)) {
        try {
          await handlers.openExternalUrl(msg.url);
        } catch {
          // Ignore blocked or unsupported external URLs.
        }
      }
      return true;
    case "haptic":
      handlers.onHaptic(msg.style);
      return true;
  }
}
