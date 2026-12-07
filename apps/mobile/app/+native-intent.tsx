import "../src/storage/runtime-polyfills.ts";
import { formatCaptureRoutePath } from "../src/lib/capture-intent.ts";
import { mapDeepLinkToShellAction } from "../src/shell/web-shell-bridge.ts";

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
 */
export function redirectSystemPath({
  path,
}: {
  readonly path: string;
  readonly initial: boolean;
}): string {
  const action = mapDeepLinkToShellAction(path);
  if (!action) {
    if (isBareLauncherOrSchemeUrl(path)) {
      return "/";
    }
    if (path.trim().toLowerCase().startsWith("inkade://")) {
      return DEFAULT_NATIVE_FALLBACK_ROUTE;
    }
    return path;
  }

  switch (action.kind) {
    case "capture":
      return formatCaptureRoutePath(action.params);
    case "shell":
      return "/shell";
    case "connect":
      return "/connect";
    case "native_route":
      return action.path;
  }
}
