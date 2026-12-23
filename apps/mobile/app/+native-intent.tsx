import "../src/storage/runtime-polyfills.ts";
import { formatCaptureRoutePath } from "../src/lib/capture-intent.ts";
import { isShareHandleConsumed } from "../src/lib/staged-share-intent.ts";
import { capturePendingDeepLink, clearPendingDeepLink } from "../src/shell/pending-deep-link.ts";
import { mapDeepLinkToShellAction } from "../src/shell/web-shell-bridge.ts";
import { formatWidgetTaskActionRoutePath } from "../src/shell/widget-snapshot.ts";
import { useAppStore } from "../src/store/app-store.ts";

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "apikey",
  "api_key",
  "access_token",
  "refresh_token",
  "password",
  "secret",
  "privatekey",
  "private_key",
  "code",
  "signature",
  "sig",
  "x-amz-signature",
  "auth",
  "session",
]);

function stripSensitiveParamString(raw: string): { readonly cleaned: string; readonly mutated: boolean } {
  const params = new URLSearchParams(raw);
  let mutated = false;
  for (const key of [...params.keys()]) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      params.delete(key);
      mutated = true;
    }
  }
  return { cleaned: params.toString(), mutated };
}

function stripSensitiveQueryParams(rawPath: string): string {
  const hashIndex = rawPath.indexOf("#");
  const withoutHash = hashIndex === -1 ? rawPath : rawPath.slice(0, hashIndex);
  const rawHash = hashIndex === -1 ? "" : rawPath.slice(hashIndex + 1);
  const qIndex = withoutHash.indexOf("?");
  let nextBaseAndQuery = withoutHash;
  let mutated = false;

  if (qIndex !== -1) {
    const base = withoutHash.slice(0, qIndex);
    const query = withoutHash.slice(qIndex + 1);
    const res = stripSensitiveParamString(query);
    if (res.mutated) {
      mutated = true;
      nextBaseAndQuery = res.cleaned ? `${base}?${res.cleaned}` : base;
    }
  }

  let nextHash = hashIndex === -1 ? "" : `#${rawHash}`;
  if (rawHash.includes("=")) {
    const res = stripSensitiveParamString(rawHash);
    if (res.mutated) {
      mutated = true;
      nextHash = res.cleaned ? `#${res.cleaned}` : "";
    }
  }

  return mutated ? `${nextBaseAndQuery}${nextHash}` : rawPath;
}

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
  const { connection, sessionMode, sessionExpired, activeWorkspaceId, activeLocalVaultId } =
    useAppStore.getState();
  const isLocalOnly = sessionMode === "local_only";
  const isAuthExpired =
    !isLocalOnly &&
    (sessionMode === "auth_expired" || (connection.status === "connected" && sessionExpired));
  const isUnauthenticated =
    !isLocalOnly &&
    (isAuthExpired ||
      connection.status === "unconfigured" ||
      connection.status === "error");
  const isConnected = isLocalOnly || (connection.status === "connected" && !sessionExpired);

  const action = mapDeepLinkToShellAction(path);
  if (!action) {
    if (isBareLauncherOrSchemeUrl(path)) {
      return "/";
    }
    if (path.trim().toLowerCase().startsWith("inkade://")) {
      return "/+not-found";
    }
    return stripSensitiveQueryParams(path);
  }

  if (action.kind === "connect") {
    return isAuthExpired ? "/connect?mode=reauth" : "/connect";
  }

  if (action.kind === "widget_action") {
    if (!isConnected) {
      capturePendingDeepLink(formatWidgetTaskActionRoutePath(action.action));
      if (isAuthExpired) return "/connect?mode=reauth";
      return isUnauthenticated ? "/connect" : "/";
    }
    let connectedWsId: string | null = null;
    if (isLocalOnly) {
      connectedWsId = activeLocalVaultId ? activeLocalVaultId : "local_vault";
    } else if (activeWorkspaceId) {
      connectedWsId = activeWorkspaceId;
    } else if (connection.status === "connected") {
      connectedWsId = connection.whoami.workspaceId;
    }
    if (!connectedWsId || connectedWsId !== action.action.workspaceId) {
      return "/(tabs)/tasks?widgetError=workspace_mismatch";
    }
    clearPendingDeepLink();
    return formatWidgetTaskActionRoutePath(action.action);
  }

  if (action.kind === "capture" && "shareHandle" in action.params && action.params.shareHandle) {
    if (isShareHandleConsumed(action.params.shareHandle)) {
      return isConnected ? "/(tabs)/daily" : "/";
    }
  }

  const targetPath = stripSensitiveQueryParams(
    action.kind === "capture" ? formatCaptureRoutePath(action.params) : action.path,
  );

  if (isConnected) {
    clearPendingDeepLink();
    return targetPath;
  }

  capturePendingDeepLink(targetPath);
  if (isAuthExpired) return "/connect?mode=reauth";
  return isUnauthenticated ? "/connect" : "/";
}
