import { AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl, type WorkspaceId } from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { useAppStore, type MobileAppState } from "../store/app-store.ts";
import { loadCachedWhoami, loadCachedWhoamiWithBinding } from "../store/whoami-cache.ts";

export const PENDING_DEEP_LINK_TTL_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60_000;

interface StoredPendingDeepLink {
  readonly path: string;
  readonly capturedAt: number;
  readonly scopeKey: string | null;
}

export interface PendingDeepLinkScopeArgs {
  readonly baseUrl: string;
  readonly authMode: MobileAuthMode;
  readonly whoami: WhoAmIScopeResponse;
  readonly activeWorkspaceId?: WorkspaceId | null | undefined;
}

export interface CapturePendingDeepLinkOptions {
  readonly now?: number | undefined;
  readonly scopeKey?: string | null | undefined;
}

export interface ReadPendingDeepLinkOptions {
  readonly now?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly scopeKey?: string | null | undefined;
}

/**
 * Formats an account + workspace scope key mirroring `EditorCanvasSessionFence`
 * (excluding async-resolved `bundledShellOrigin` so cold-start capture matches connected consumption).
 */
export function formatPendingDeepLinkScopeKey(args: PendingDeepLinkScopeArgs): string {
  const baseUrl = normalizeBaseUrl(args.baseUrl);
  const principalKey =
    args.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${args.whoami.userId ?? ""}`
      : `token:${args.whoami.tokenId ?? ""}`;
  const workspaceId = args.activeWorkspaceId ?? args.whoami.workspaceId;
  return `${baseUrl}|${args.authMode}|${principalKey}|${workspaceId}`;
}

/**
 * Resolves the active account/workspace scope key from current connection or cached whoami state.
 */
export function resolvePendingDeepLinkScopeKey(
  state: Pick<MobileAppState, "connection" | "activeWorkspaceId"> = useAppStore.getState(),
): string | null {
  const conn = state.connection;
  if (conn.status === "connected") {
    return formatPendingDeepLinkScopeKey({
      baseUrl: conn.baseUrl,
      authMode: conn.authMode,
      whoami: conn.whoami,
      activeWorkspaceId: state.activeWorkspaceId,
    });
  }
  if (conn.status === "connecting") {
    const baseUrl = normalizeBaseUrl(conn.baseUrl);
    const cached = loadCachedWhoami({ baseUrl, authMode: conn.authMode });
    if (cached) {
      return formatPendingDeepLinkScopeKey({
        baseUrl,
        authMode: conn.authMode,
        whoami: cached,
        activeWorkspaceId: state.activeWorkspaceId,
      });
    }
    return `${baseUrl}|${conn.authMode}`;
  }
  if (conn.status === "booting") {
    const cachedRecord = loadCachedWhoamiWithBinding();
    if (cachedRecord?.baseUrl && cachedRecord.authMode) {
      return formatPendingDeepLinkScopeKey({
        baseUrl: cachedRecord.baseUrl,
        authMode: cachedRecord.authMode,
        whoami: cachedRecord.whoami,
        activeWorkspaceId: state.activeWorkspaceId,
      });
    }
  }
  return null;
}

function isPendingDeepLinkScopeCompatible(
  storedScopeKey: string | null,
  currentScopeKey: string | null,
): boolean {
  if (storedScopeKey === null) {
    return true;
  }
  if (currentScopeKey === null) {
    return false;
  }
  if (storedScopeKey === currentScopeKey) {
    return true;
  }
  const storedParts = storedScopeKey.split("|");
  const currentParts = currentScopeKey.split("|");
  return (
    storedParts.length === 2 &&
    currentParts.length === 4 &&
    currentScopeKey.startsWith(`${storedScopeKey}|`)
  );
}

function isValidPendingRoutePath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return false;
  }
  if (trimmed === "/" || trimmed === "/index" || trimmed === "/connect" || trimmed.startsWith("/connect?")) {
    return false;
  }
  return true;
}

function readStoredPendingDeepLink(): StoredPendingDeepLink | null {
  const raw = readKvString(MOBILE_KV_KEYS.pendingDeepLink);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
      return null;
    }
    const candidate = parsed as {
      readonly path?: unknown;
      readonly capturedAt?: unknown;
      readonly scopeKey?: unknown;
    };
    const scopeValid =
      candidate.scopeKey === undefined ||
      candidate.scopeKey === null ||
      typeof candidate.scopeKey === "string";
    if (
      typeof candidate.path !== "string" ||
      !isValidPendingRoutePath(candidate.path) ||
      typeof candidate.capturedAt !== "number" ||
      !Number.isFinite(candidate.capturedAt) ||
      !scopeValid
    ) {
      removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
      return null;
    }
    const normalizedScope =
      typeof candidate.scopeKey === "string" && candidate.scopeKey.trim().length > 0
        ? candidate.scopeKey.trim()
        : null;
    return {
      path: candidate.path.trim(),
      capturedAt: candidate.capturedAt,
      scopeKey: normalizedScope,
    };
  } catch {
    // intentional-fallback: corrupt pending deep link entry is evicted fail-closed
    removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
    return null;
  }
}

function isPendingEntryFresh(
  entry: StoredPendingDeepLink,
  now: number,
  ttlMs: number,
): boolean {
  if (entry.capturedAt > now + MAX_CLOCK_SKEW_MS) return false;
  return now - entry.capturedAt <= ttlMs;
}

function resolveReadArgs(
  nowOrOptions?: number | ReadPendingDeepLinkOptions,
  ttlMsArg?: number,
): {
  readonly now: number;
  readonly ttlMs: number;
  readonly scopeKey: string | null;
} {
  if (typeof nowOrOptions === "object" && nowOrOptions !== null) {
    return {
      now: nowOrOptions.now ?? Date.now(),
      ttlMs: nowOrOptions.ttlMs ?? PENDING_DEEP_LINK_TTL_MS,
      scopeKey:
        nowOrOptions.scopeKey !== undefined
          ? nowOrOptions.scopeKey
          : resolvePendingDeepLinkScopeKey(),
    };
  }
  return {
    now: nowOrOptions ?? Date.now(),
    ttlMs: ttlMsArg ?? PENDING_DEEP_LINK_TTL_MS,
    scopeKey: resolvePendingDeepLinkScopeKey(),
  };
}

/**
 * Captures an unauthenticated or booting deep-link / Android share target path with a bounded TTL
 * and optional account/workspace scope binding so `/connect` or cold-start bootstrap can replay it
 * once for the matching scope.
 */
export function capturePendingDeepLink(
  path: string,
  nowOrOptions?: number | CapturePendingDeepLinkOptions,
): boolean {
  const trimmed = path.trim();
  if (!isValidPendingRoutePath(trimmed)) {
    return false;
  }
  const now =
    typeof nowOrOptions === "number" ? nowOrOptions : (nowOrOptions?.now ?? Date.now());
  const scopeKey =
    typeof nowOrOptions === "object" && nowOrOptions !== null && nowOrOptions.scopeKey !== undefined
      ? nowOrOptions.scopeKey
      : resolvePendingDeepLinkScopeKey();
  const payload: StoredPendingDeepLink = {
    path: trimmed,
    capturedAt: now,
    scopeKey,
  };
  writeKvString(MOBILE_KV_KEYS.pendingDeepLink, JSON.stringify(payload));
  return true;
}

/**
 * Reads the currently queued deep-link path without consuming it, evicting expired or
 * cross-account mismatched entries fail-closed.
 */
export function peekPendingDeepLink(
  nowOrOptions?: number | ReadPendingDeepLinkOptions,
  ttlMsArg?: number,
): string | null {
  const { now, ttlMs, scopeKey } = resolveReadArgs(nowOrOptions, ttlMsArg);
  const stored = readStoredPendingDeepLink();
  if (!stored) return null;
  if (!isPendingEntryFresh(stored, now, ttlMs)) {
    removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
    return null;
  }
  if (!isPendingDeepLinkScopeCompatible(stored.scopeKey, scopeKey)) {
    if (scopeKey !== null) {
      removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
    }
    return null;
  }
  return stored.path;
}

/**
 * Consumes and removes the pending deep-link path (one-shot replay), returning `null` if none
 * exists, its TTL has expired, or its bound account/workspace scope mismatches.
 */
export function consumePendingDeepLink(
  nowOrOptions?: number | ReadPendingDeepLinkOptions,
  ttlMsArg?: number,
): string | null {
  const { now, ttlMs, scopeKey } = resolveReadArgs(nowOrOptions, ttlMsArg);
  const stored = readStoredPendingDeepLink();
  removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
  if (!stored) return null;
  if (!isPendingEntryFresh(stored, now, ttlMs)) {
    return null;
  }
  if (!isPendingDeepLinkScopeCompatible(stored.scopeKey, scopeKey)) {
    return null;
  }
  return stored.path;
}

/**
 * Clears any pending deep-link / share target (e.g. on sign-out, revocation, or authenticated launch).
 */
export function clearPendingDeepLink(): void {
  removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
}
