import "../src/storage/runtime-polyfills.ts";
import { formatCaptureRoutePath } from "../src/lib/capture-intent.ts";
import { isShareHandleConsumed } from "../src/lib/staged-share-intent.ts";
import { capturePendingDeepLink, clearPendingDeepLink } from "../src/shell/pending-deep-link.ts";
import { mapDeepLinkToShellAction } from "../src/shell/web-shell-bridge.ts";
import {
  formatWidgetTaskActionRoutePath,
  verifyWidgetActionProof,
  type WidgetTaskToggleAction,
} from "../src/shell/widget-snapshot.ts";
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

interface NativeIntentAuthState {
  readonly isAuthExpired: boolean;
  readonly isUnauthenticated: boolean;
  readonly isConnected: boolean;
  readonly connectedWorkspaceId: string | null;
}

function resolveNativeIntentAuthState(): NativeIntentAuthState {
  const { connection, sessionMode, sessionExpired, activeWorkspaceId, activeLocalVaultId } =
    useAppStore.getState();
  if (sessionMode === "local_only") {
    return {
      isAuthExpired: false,
      isUnauthenticated: false,
      isConnected: true,
      connectedWorkspaceId: activeLocalVaultId ? activeLocalVaultId : "local_vault",
    };
  }
  const isAuthExpired =
    sessionMode === "auth_expired" || (connection.status === "connected" && sessionExpired);
  const isUnauthenticated =
    isAuthExpired || connection.status === "unconfigured" || connection.status === "error";
  const isConnected = connection.status === "connected" && !sessionExpired;
  let connectedWorkspaceId: string | null = null;
  if (activeWorkspaceId) {
    connectedWorkspaceId = activeWorkspaceId;
  } else if (connection.status === "connected") {
    connectedWorkspaceId = connection.whoami.workspaceId;
  }
  return { isAuthExpired, isUnauthenticated, isConnected, connectedWorkspaceId };
}

function resolveUnauthenticatedRedirect(auth: NativeIntentAuthState): string {
  if (auth.isAuthExpired) return "/connect?mode=reauth";
  return auth.isUnauthenticated ? "/connect" : "/";
}

function resolveWidgetActionRedirect(
  action: WidgetTaskToggleAction,
  auth: NativeIntentAuthState,
): string {
  if (!verifyWidgetActionProof(action)) {
    return "/(tabs)/tasks?widgetError=unauthorized";
  }
  const routePath = formatWidgetTaskActionRoutePath(action);
  if (!auth.isConnected) {
    capturePendingDeepLink(routePath);
    return resolveUnauthenticatedRedirect(auth);
  }
  if (!auth.connectedWorkspaceId || auth.connectedWorkspaceId !== action.workspaceId) {
    return "/(tabs)/tasks?widgetError=workspace_mismatch";
  }
  clearPendingDeepLink();
  return routePath;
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
  const auth = resolveNativeIntentAuthState();
  const action = mapDeepLinkToShellAction(path);
  if (!action) {
    if (isBareLauncherOrSchemeUrl(path)) return "/";
    return path.trim().toLowerCase().startsWith("inkade://")
      ? "/+not-found"
      : stripSensitiveQueryParams(path);
  }
  if (action.kind === "connect") {
    return auth.isAuthExpired ? "/connect?mode=reauth" : "/connect";
  }
  if (action.kind === "widget_action") {
    return resolveWidgetActionRedirect(action.action, auth);
  }
  const isConsumedShare =
    action.kind === "capture" &&
    "shareHandle" in action.params &&
    Boolean(action.params.shareHandle) &&
    isShareHandleConsumed(action.params.shareHandle);
  if (isConsumedShare) {
    return auth.isConnected ? "/(tabs)/daily" : "/";
  }
  const targetPath = stripSensitiveQueryParams(
    action.kind === "capture" ? formatCaptureRoutePath(action.params) : action.path,
  );
  if (auth.isConnected) {
    clearPendingDeepLink();
    return targetPath;
  }
  capturePendingDeepLink(targetPath);
  return resolveUnauthenticatedRedirect(auth);
}
