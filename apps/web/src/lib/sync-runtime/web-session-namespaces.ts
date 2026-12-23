import { ignoreExpectedError } from "@inkade/core";
import type { SessionIdentity } from "@inkade/client-runtime/controllers";
import type { SyncNamespaceMeta } from "@inkade/sync-engine";
import { readCachedSessionSnapshot } from "../session-snapshot.ts";
import { resolveCurrentWebSessionIdentity } from "./web-session-fence.ts";

const COLD_TOKEN_HASH_RE = /^tok:[0-9a-f]{16}$/;

function normalizeOriginSafe(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return rawUrl;
  }
}

function collectPrincipalCandidates(identity: SessionIdentity): Set<string> {
  const candidates = new Set<string>();
  const add = (val: string | undefined) => {
    if (!val) return;
    candidates.add(val);
    if (val.startsWith("user:")) candidates.add(val.slice("user:".length));
    if (val.startsWith("token:")) candidates.add(val.slice("token:".length));
  };
  add(identity.accountId);
  add(identity.sessionId);
  add(identity.ownerKey);
  if (identity.accountId !== "local-session" && !identity.accountId.includes(":")) {
    candidates.add(`user:${identity.accountId}`);
    candidates.add(`token:${identity.accountId}`);
  }
  if (identity.accountId === "local-session") {
    candidates.add("anonymous");
  }
  return candidates;
}

export function isSameCoreIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.endpoint === b.endpoint && a.accountId === b.accountId && a.sessionId === b.sessionId;
}

export function doesNamespaceMatchIdentity(
  meta: SyncNamespaceMeta,
  identity: SessionIdentity,
  allowColdLastActiveFallback: boolean,
  activeIdentitySnapshot: SessionIdentity | null,
): boolean {
  if (normalizeOriginSafe(meta.serverOrigin) !== normalizeOriginSafe(identity.endpoint)) {
    return false;
  }
  if (identity.workspaceId && meta.workspaceId !== identity.workspaceId) {
    return false;
  }
  if (collectPrincipalCandidates(identity).has(meta.principalId)) {
    return true;
  }
  if (
    !allowColdLastActiveFallback ||
    !COLD_TOKEN_HASH_RE.test(identity.accountId) ||
    COLD_TOKEN_HASH_RE.test(meta.principalId)
  ) {
    return false;
  }
  if (
    activeIdentitySnapshot &&
    !isSameCoreIdentity(activeIdentitySnapshot, identity) &&
    collectPrincipalCandidates(activeIdentitySnapshot).has(meta.principalId)
  ) {
    return false;
  }
  const cached = readCachedSessionSnapshot(identity.endpoint);
  if (cached) {
    const cachedIdentity = resolveCurrentWebSessionIdentity({
      baseUrl: identity.endpoint,
      snapshot: cached,
      token: null,
    });
    if (
      !isSameCoreIdentity(cachedIdentity, identity) &&
      collectPrincipalCandidates(cachedIdentity).has(meta.principalId)
    ) {
      return false;
    }
  }
  return true;
}

export function extractQuarantinedNamespacesFromRawFence(
  raw: string | null,
  identity?: SessionIdentity,
): readonly string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const rec = parsed as Record<string, unknown>;
  if (identity) {
    const hasEndpoint = typeof rec.endpoint === "string" && rec.endpoint.length > 0;
    const hasAccount = typeof rec.accountId === "string" && rec.accountId.length > 0;
    const hasSession = typeof rec.sessionId === "string" && rec.sessionId.length > 0;
    if (
      (hasEndpoint && rec.endpoint !== identity.endpoint) ||
      (hasAccount && rec.accountId !== identity.accountId) ||
      (hasSession && rec.sessionId !== identity.sessionId)
    ) {
      return [];
    }
  }
  if (!Array.isArray(rec.quarantinedNamespaces)) return [];
  return rec.quarantinedNamespaces.filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
}
