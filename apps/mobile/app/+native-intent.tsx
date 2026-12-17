import "../src/storage/runtime-polyfills.ts";
import { formatCaptureRoutePath } from "../src/lib/capture-intent.ts";
import { capturePendingDeepLink, clearPendingDeepLink } from "../src/shell/pending-deep-link.ts";
import { mapDeepLinkToShellAction } from "../src/shell/web-shell-bridge.ts";
import { useAppStore } from "../src/store/app-store.ts";

const DEFAULT_NATIVE_FALLBACK_ROUTE = "/(tabs)/daily";

function isBareLauncherOrSchemeUrl(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "/") {
    return true;
  }
  if (!trimmed.toLowerCase().startsWith("inkade://")) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    const hasHost = parsed.hostname.trim().length > 0;
    const hasNonSlashPath = parsed.pathname.replace(/\//g, "").length > 0;
    return !hasHost && !hasNonSlashPath;
  } catch {
    return /^inkade:\/\/\/*$/i.test(trimmed);
  }
}

/**
 * Normalizes incoming `inkade://` deep links and Android `ACTION_SEND` share intents at the
 * Expo Router boundary before Expo Router attempts URL-to-route matching.
 * Bare launcher / empty scheme URLs route to `"/"` so `app/index.tsx` enforces the auth gate.
 * Unauthenticated deep links & shares are captured in TTL-bounded `pendingDeepLink` storage
 * and replayed once after `/connect` succeeds.
 */
export function redirectSystemPath({
  path,
}: {
  readonly path: string;
  readonly initial: boolean;
}): string {
  const { connection, sessionExpired } = useAppStore.getState();
  const isUnauthenticated =
    connection.status === "unconfigured" ||
    connection.status === "error" ||
    (connection.status === "connected" && sessionExpired);
  const isConnected = connection.status === "connected" && !sessionExpired;

  const action = mapDeepLinkToShellAction(path);
  if (!action) {
    if (isBareLauncherOrSchemeUrl(path)) {
      return "/";
    }
    if (path.trim().toLowerCase().startsWith("inkade://")) {
      return isUnauthenticated ? "/connect" : DEFAULT_NATIVE_FALLBACK_ROUTE;
    }
    return path;
  }

  if (action.kind === "connect") {
    return "/connect";
  }

  const targetPath =
    action.kind === "capture" ? formatCaptureRoutePath(action.params) : action.path;

  if (isConnected) {
    clearPendingDeepLink();
    return targetPath;
  }

  capturePendingDeepLink(targetPath);
  return isUnauthenticated ? "/connect" : targetPath;
}
