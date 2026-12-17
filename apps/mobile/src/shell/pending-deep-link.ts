import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";

export const PENDING_DEEP_LINK_TTL_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60_000;

interface StoredPendingDeepLink {
  readonly path: string;
  readonly capturedAt: number;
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
    const candidate = parsed as { readonly path?: unknown; readonly capturedAt?: unknown };
    if (
      typeof candidate.path !== "string" ||
      !isValidPendingRoutePath(candidate.path) ||
      typeof candidate.capturedAt !== "number" ||
      !Number.isFinite(candidate.capturedAt)
    ) {
      removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
      return null;
    }
    return {
      path: candidate.path.trim(),
      capturedAt: candidate.capturedAt,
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

/**
 * Captures an unauthenticated deep-link or Android share target path with a bounded TTL so
 * `/connect` can replay it once after authentication succeeds.
 */
export function capturePendingDeepLink(path: string, now: number = Date.now()): boolean {
  const trimmed = path.trim();
  if (!isValidPendingRoutePath(trimmed)) {
    return false;
  }
  const payload: StoredPendingDeepLink = {
    path: trimmed,
    capturedAt: now,
  };
  writeKvString(MOBILE_KV_KEYS.pendingDeepLink, JSON.stringify(payload));
  return true;
}

/**
 * Reads the currently queued deep-link path without consuming it, evicting expired entries.
 */
export function peekPendingDeepLink(
  now: number = Date.now(),
  ttlMs: number = PENDING_DEEP_LINK_TTL_MS,
): string | null {
  const stored = readStoredPendingDeepLink();
  if (!stored) return null;
  if (!isPendingEntryFresh(stored, now, ttlMs)) {
    removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
    return null;
  }
  return stored.path;
}

/**
 * Consumes and removes the pending deep-link path (one-shot replay), returning `null` if none
 * exists or if its TTL has expired.
 */
export function consumePendingDeepLink(
  now: number = Date.now(),
  ttlMs: number = PENDING_DEEP_LINK_TTL_MS,
): string | null {
  const stored = readStoredPendingDeepLink();
  removeKvKey(MOBILE_KV_KEYS.pendingDeepLink);
  if (!stored) return null;
  if (!isPendingEntryFresh(stored, now, ttlMs)) {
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
