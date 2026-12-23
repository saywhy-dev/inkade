import { AUDIT_PRINCIPAL_KINDS, type AuditPrincipalKind } from "@inkade/core/clipper-lite";
import { TOKEN_PERMISSIONS, type TokenPermission } from "@inkade/core/pure";
import {
  CLIPPER_VERIFIED_IDENTITY_KEY,
  asRecord,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "./area.ts";

const IDENTITY_CACHE_VERSION = 1;
const MAX_CACHED_IDENTITIES = 8;

/**
 * Server-attested identity of one connection scope, captured from an authenticated `whoami` call.
 *
 * It never contains the token itself: `scopeKey` is the deterministic non-secret fingerprint, so a
 * cached entry can only ever be matched back to the exact credentials that produced it.
 */
export interface ClipperVerifiedIdentity {
  readonly scopeKey: string;
  readonly serverUrl: string;
  readonly workspaceId: string;
  readonly userId: string | null;
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId: string | null;
  readonly permission: TokenPermission;
  readonly verifiedAt: string;
}

interface IdentityCacheEnvelope {
  readonly version: number;
  readonly byScope: Record<string, ClipperVerifiedIdentity>;
}

function parseOptionalIdentityField(
  raw: unknown,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "string" || raw.trim().length === 0) return { ok: false };
  return { ok: true, value: raw };
}

function parseIdentity(raw: unknown): ClipperVerifiedIdentity | null {
  const record = asRecord<Partial<ClipperVerifiedIdentity>>(raw);
  if (!record) return null;
  if (
    typeof record.scopeKey !== "string" ||
    typeof record.serverUrl !== "string" ||
    typeof record.workspaceId !== "string" ||
    !TOKEN_PERMISSIONS.is(record.permission) ||
    typeof record.verifiedAt !== "string"
  ) {
    return null;
  }
  if (
    record.principalKind !== AUDIT_PRINCIPAL_KINDS.byKey.Token &&
    record.principalKind !== AUDIT_PRINCIPAL_KINDS.byKey.User
  ) {
    return null;
  }
  const userId = parseOptionalIdentityField(record.userId);
  const tokenId = parseOptionalIdentityField(record.tokenId);
  if (!userId.ok || !tokenId.ok) return null;
  return {
    scopeKey: record.scopeKey,
    serverUrl: record.serverUrl,
    workspaceId: record.workspaceId,
    userId: userId.value,
    principalKind: record.principalKind,
    tokenId: tokenId.value,
    permission: record.permission,
    verifiedAt: record.verifiedAt,
  };
}

function parseEnvelope(raw: unknown): IdentityCacheEnvelope {
  const record = asRecord<{ readonly version?: unknown; readonly byScope?: unknown }>(raw);
  const byScope: Record<string, ClipperVerifiedIdentity> = {};
  const source = asRecord<Record<string, unknown>>(record?.byScope);
  if (source) {
    for (const [scopeKey, value] of Object.entries(source)) {
      const parsed = parseIdentity(value);
      if (parsed && parsed.scopeKey === scopeKey) byScope[scopeKey] = parsed;
    }
  }
  return { version: IDENTITY_CACHE_VERSION, byScope };
}

async function writeEnvelope(envelope: IdentityCacheEnvelope): Promise<void> {
  await writeStored(getLocalOnlyArea(), CLIPPER_VERIFIED_IDENTITY_KEY, envelope, {
    mirrorToLocalStorage: false,
  });
}

export async function loadCachedClipperIdentity(
  scopeKey: string | null,
): Promise<ClipperVerifiedIdentity | null> {
  if (!scopeKey) return null;
  const envelope = await readStored(
    getLocalOnlyArea(),
    CLIPPER_VERIFIED_IDENTITY_KEY,
    parseEnvelope,
  );
  return envelope?.byScope[scopeKey] ?? null;
}

export async function saveCachedClipperIdentity(
  identity: ClipperVerifiedIdentity,
): Promise<void> {
  const current = await readStored(
    getLocalOnlyArea(),
    CLIPPER_VERIFIED_IDENTITY_KEY,
    parseEnvelope,
  );
  const byScope = { ...(current?.byScope ?? {}), [identity.scopeKey]: identity };
  const ordered = Object.values(byScope)
    .sort((a, b) => b.verifiedAt.localeCompare(a.verifiedAt))
    .slice(0, MAX_CACHED_IDENTITIES);
  await writeEnvelope({
    version: IDENTITY_CACHE_VERSION,
    byScope: Object.fromEntries(ordered.map((entry) => [entry.scopeKey, entry])),
  });
}

/**
 * Same principal means the same human owner (`userId`). Token-only principals without an owner
 * fall back to the exact token id, which never crosses identities.
 */
export function isSameClipperPrincipal(
  a: ClipperVerifiedIdentity,
  b: ClipperVerifiedIdentity,
): boolean {
  if (a.userId !== null && b.userId !== null) return a.userId === b.userId;
  if (a.tokenId !== null && b.tokenId !== null) return a.tokenId === b.tokenId;
  return false;
}

export function isSameClipperWorkspace(
  a: ClipperVerifiedIdentity,
  b: ClipperVerifiedIdentity,
): boolean {
  return a.workspaceId === b.workspaceId;
}

/** `append` is the lowest permission that can create (clip) entities; `read` cannot write. */
export function hasClipperWritePermission(permission: TokenPermission): boolean {
  return permission !== TOKEN_PERMISSIONS.byKey.Read;
}
