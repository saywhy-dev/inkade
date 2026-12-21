import {
  asApiTokenId,
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  AUDIT_PRINCIPAL_KINDS,
  contentTrustTierSchema,
  documentKindSchema,
  entityTypePatternSchema,
  isPlainRecord,
  sha256Hex,
  tokenPermissionSchema,
  tokenScopeSchema,
  type ContentTrustTier,
  type DocumentKind,
  type EntityTypePattern,
  type ScopeEffectiveSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { BootstrapResponse, WhoAmIScopeResponse } from "@inkade/sdk";
import { z } from "zod";
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  removeStorageKeysByPrefix,
  writeStorageJson,
} from "./storage.ts";

/** Bump when the persisted shape changes so stale snapshots are ignored instead of misread. */
const SESSION_SNAPSHOT_VERSION = 1;
const SESSION_SNAPSHOT_KEY_PREFIX = "inkade.offline.session-snapshot.v1:";
const BEARER_TOKEN_STORAGE_KEY = "inkade:auth-token";
const EMBED_TOKEN_STORAGE_KEY = "inkade:embed:access_token";

export const SESSION_HINT_COOKIE_NAME = "inkade_session_hint";

export type SessionSnapshotAuthBinding =
  | { readonly mode: "local-auto" }
  | { readonly mode: "token"; readonly tokenHash: string }
  | { readonly mode: "cookie"; readonly principalHint: string };

/**
 * Last verified non-secret session metadata (`bootstrap` + `whoami`), keyed by origin so a
 * self-hosted server and its reverse-proxied alias never serve each other's snapshot.
 * No bearer token, cookie, or scope secret is ever stored here.
 */
export interface CachedSessionSnapshot {
  readonly version: number;
  readonly identity: string;
  readonly savedAt: string;
  readonly bootstrap: BootstrapResponse;
  readonly whoami: WhoAmIScopeResponse;
  readonly authBinding?: SessionSnapshotAuthBinding | undefined;
}

export function computeSessionPrincipalHint(
  whoami: Pick<WhoAmIScopeResponse, "workspaceId" | "userId">,
): string {
  return sha256Hex(`${whoami.workspaceId}:${whoami.userId ?? ""}`).slice(0, 16);
}

/** Reads one browser cookie by name without exposing the rest of the cookie jar. */
export function readBrowserCookieValue(name: string): string | null {
  if (typeof document === "undefined" || typeof document.cookie !== "string") return null;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    if (trimmed.slice(0, eqIdx).trim() === name) {
      return trimmed.slice(eqIdx + 1).trim() || null;
    }
  }
  return null;
}

export function clearSessionHintCookie(): void {
  if (typeof document === "undefined") return;
  try {
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`;
  } catch {
    // Ignore cookie write errors in restricted/non-cookie runtimes.
  }
}

function readActiveBearerTokenForBinding(): string | null {
  if (typeof window === "undefined") return null;
  const embedToken = readStorageString(window.sessionStorage, EMBED_TOKEN_STORAGE_KEY);
  if (embedToken) return embedToken;
  const storedToken = readStorageString(window.localStorage, BEARER_TOKEN_STORAGE_KEY);
  return storedToken ?? null;
}

function isNullableOptionalString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function parseOptionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseCachedSpace(raw: unknown): Space | null {
  if (!isPlainRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    !raw.id.trim() ||
    typeof raw.workspaceId !== "string" ||
    !raw.workspaceId.trim() ||
    typeof raw.slug !== "string" ||
    typeof raw.name !== "string" ||
    typeof raw.sortOrder !== "number" ||
    !Number.isFinite(raw.sortOrder)
  ) {
    return null;
  }
  if (
    !isNullableOptionalString(raw.parentId) ||
    !isNullableOptionalString(raw.archivedAt) ||
    !isNullableOptionalString(raw.icon) ||
    !isNullableOptionalString(raw.color) ||
    !isNullableOptionalString(raw.guidanceDocId) ||
    (raw.createdAt !== undefined && typeof raw.createdAt !== "string") ||
    (raw.updatedAt !== undefined && typeof raw.updatedAt !== "string")
  ) {
    return null;
  }

  let defaultKind: DocumentKind | null = null;
  if (raw.defaultKind !== undefined && raw.defaultKind !== null) {
    const parsedKind = documentKindSchema.safeParse(raw.defaultKind);
    if (!parsedKind.success) return null;
    defaultKind = parsedKind.data;
  }

  return {
    id: asSpaceId(raw.id),
    workspaceId: asWorkspaceId(raw.workspaceId),
    parentId: typeof raw.parentId === "string" && raw.parentId ? asSpaceId(raw.parentId) : null,
    slug: raw.slug,
    name: raw.name,
    icon: parseOptionalString(raw.icon),
    color: parseOptionalString(raw.color),
    defaultKind,
    guidanceDocId:
      typeof raw.guidanceDocId === "string" && raw.guidanceDocId.trim()
        ? asDocumentId(raw.guidanceDocId)
        : null,
    sortOrder: raw.sortOrder,
    archivedAt: parseOptionalString(raw.archivedAt),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

function parseEffectiveSummary(raw: unknown): ScopeEffectiveSummary | null {
  if (!isPlainRecord(raw)) return null;
  const parsedPermission = tokenPermissionSchema.safeParse(raw.permission);
  if (!parsedPermission.success) return null;
  if (typeof raw.includeDescendants !== "boolean" || typeof raw.denyHardDelete !== "boolean") {
    return null;
  }
  if (
    raw.allowGovernanceMutation !== undefined &&
    typeof raw.allowGovernanceMutation !== "boolean"
  ) {
    return null;
  }

  let allowedSpaceIds: readonly SpaceId[] | "*";
  if (raw.allowedSpaceIds === "*") {
    allowedSpaceIds = "*";
  } else if (Array.isArray(raw.allowedSpaceIds)) {
    const parsedSpaceIds: SpaceId[] = [];
    for (const id of raw.allowedSpaceIds as readonly unknown[]) {
      if (typeof id !== "string" || !id.trim()) return null;
      parsedSpaceIds.push(asSpaceId(id));
    }
    allowedSpaceIds = parsedSpaceIds;
  } else {
    return null;
  }

  let tagAllowlist: readonly string[] | null;
  if (raw.tagAllowlist === null) {
    tagAllowlist = null;
  } else if (Array.isArray(raw.tagAllowlist)) {
    const parsedTags: string[] = [];
    for (const tag of raw.tagAllowlist as readonly unknown[]) {
      if (typeof tag !== "string") return null;
      parsedTags.push(tag);
    }
    tagAllowlist = parsedTags;
  } else {
    return null;
  }

  let allowedEntityTypes: readonly EntityTypePattern[] | null;
  if (raw.allowedEntityTypes === null || raw.allowedEntityTypes === undefined) {
    allowedEntityTypes = null;
  } else if (Array.isArray(raw.allowedEntityTypes)) {
    const parsedTypes: EntityTypePattern[] = [];
    for (const pattern of raw.allowedEntityTypes) {
      const res = entityTypePatternSchema.safeParse(pattern);
      if (!res.success) return null;
      parsedTypes.push(res.data);
    }
    allowedEntityTypes = parsedTypes;
  } else {
    return null;
  }

  let allowedTrustTiers: readonly ContentTrustTier[] | null = null;
  if (raw.allowedTrustTiers !== null && raw.allowedTrustTiers !== undefined) {
    if (!Array.isArray(raw.allowedTrustTiers)) return null;
    const parsedTiers: ContentTrustTier[] = [];
    for (const tier of raw.allowedTrustTiers) {
      const res = contentTrustTierSchema.safeParse(tier);
      if (!res.success) return null;
      parsedTiers.push(res.data);
    }
    allowedTrustTiers = parsedTiers;
  }

  return {
    permission: parsedPermission.data,
    allowedSpaceIds,
    includeDescendants: raw.includeDescendants,
    tagAllowlist,
    allowedEntityTypes,
    allowedTrustTiers,
    denyHardDelete: raw.denyHardDelete,
    ...(raw.allowGovernanceMutation !== undefined
      ? { allowGovernanceMutation: raw.allowGovernanceMutation }
      : {}),
  };
}

export function validateCachedWhoAmI(raw: unknown): WhoAmIScopeResponse | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.workspaceId !== "string" || !raw.workspaceId.trim()) return null;
  if (!AUDIT_PRINCIPAL_KINDS.is(raw.principalKind)) return null;
  if (typeof raw.tokenName !== "string") return null;
  if (raw.tokenId !== null && (typeof raw.tokenId !== "string" || !raw.tokenId.trim())) {
    return null;
  }
  if (raw.userId !== null && (typeof raw.userId !== "string" || !raw.userId.trim())) {
    return null;
  }
  const parsedScope = tokenScopeSchema.safeParse(raw.scope);
  if (!parsedScope.success) return null;
  if (!Array.isArray(raw.visibleSpaces)) return null;

  const visibleSpaces: Space[] = [];
  for (const item of raw.visibleSpaces) {
    const space = parseCachedSpace(item);
    if (!space) return null;
    visibleSpaces.push(space);
  }

  const effectiveSummary = parseEffectiveSummary(raw.effectiveSummary);
  if (!effectiveSummary) return null;

  const serverInstanceId =
    typeof raw.serverInstanceId === "string" && raw.serverInstanceId.trim().length > 0
      ? raw.serverInstanceId.trim()
      : undefined;

  return {
    workspaceId: asWorkspaceId(raw.workspaceId),
    ...(serverInstanceId !== undefined ? { serverInstanceId } : {}),
    principalKind: raw.principalKind,
    tokenId: raw.tokenId ? asApiTokenId(raw.tokenId) : null,
    tokenName: raw.tokenName,
    userId: raw.userId ? asUserId(raw.userId) : null,
    scope: parsedScope.data,
    visibleSpaces,
    effectiveSummary,
  };
}

function buildAuthBinding(
  bootstrap: BootstrapResponse,
  whoami: WhoAmIScopeResponse,
): SessionSnapshotAuthBinding {
  const activeToken = readActiveBearerTokenForBinding();
  if (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.Token || activeToken) {
    return {
      mode: "token",
      tokenHash: activeToken ? sha256Hex(activeToken).slice(0, 16) : "",
    };
  }
  if (bootstrap.authMode === "local-auto") {
    return { mode: "local-auto" };
  }
  return {
    mode: "cookie",
    principalHint: computeSessionPrincipalHint(whoami),
  };
}

function isAuthBindingSatisfied(
  bootstrap: BootstrapResponse,
  whoami: WhoAmIScopeResponse,
  binding: SessionSnapshotAuthBinding | undefined,
): boolean {
  const mode =
    binding?.mode ??
    (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.Token
      ? "token"
      : bootstrap.authMode === "local-auto"
        ? "local-auto"
        : "cookie");

  if (mode === "local-auto") {
    return bootstrap.authMode === "local-auto";
  }

  if (mode === "token") {
    const currentToken = readActiveBearerTokenForBinding();
    if (!currentToken) return false;
    const expectedHash = binding?.mode === "token" ? binding.tokenHash : "";
    if (!expectedHash) return true;
    return sha256Hex(currentToken).slice(0, 16) === expectedHash;
  }

  // Cookie-backed Better Auth session: in browser contexts, verify the non-secret cookie-jar
  // presence hint still matches this principal so clearing/expiring cookies immediately blocks
  // offline fallback for the previous account.
  if (typeof document !== "undefined") {
    const expectedHint =
      binding?.mode === "cookie" ? binding.principalHint : computeSessionPrincipalHint(whoami);
    return readBrowserCookieValue(SESSION_HINT_COOKIE_NAME) === expectedHint;
  }
  return true;
}

function resolveIdentity(origin?: string): string {
  const value =
    origin ??
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://localhost");
  return value.trim().replace(/\/+$/, "");
}

function snapshotStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

function snapshotKey(origin?: string): string {
  return `${SESSION_SNAPSHOT_KEY_PREFIX}${resolveIdentity(origin)}`;
}

const CACHED_BOOTSTRAP_SCHEMA = z.object({
  initialized: z.boolean(),
  hasUsers: z.boolean(),
  authMode: z.enum(["local-auto", "better-auth"]),
  allowSignup: z.boolean().optional(),
  serverInstanceId: z.string().optional(),
  workspace: z
    .object({
      id: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    .nullable(),
});

const CACHED_AUTH_BINDING_SCHEMA = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("local-auto") }),
  z.object({ mode: z.literal("token"), tokenHash: z.string() }),
  z.object({ mode: z.literal("cookie"), principalHint: z.string() }),
]);

export function readCachedSessionSnapshot(origin?: string): CachedSessionSnapshot | null {
  const storage = snapshotStorage();
  const key = snapshotKey(origin);
  const stored = readStorageJson(storage, key);
  if (!isPlainRecord(stored) || stored.version !== SESSION_SNAPSHOT_VERSION) return null;
  const parsedBootstrap = CACHED_BOOTSTRAP_SCHEMA.safeParse(stored.bootstrap);
  if (!parsedBootstrap.success) return null;
  const bootstrap: BootstrapResponse = {
    ...parsedBootstrap.data,
    workspace: parsedBootstrap.data.workspace
      ? {
          ...parsedBootstrap.data.workspace,
          id: asWorkspaceId(parsedBootstrap.data.workspace.id),
        }
      : null,
  };
  const validatedWhoami = validateCachedWhoAmI(stored.whoami);
  if (!validatedWhoami) return null;
  const parsedBinding = CACHED_AUTH_BINDING_SCHEMA.safeParse(stored.authBinding);
  const authBinding: SessionSnapshotAuthBinding | undefined = parsedBinding.success
    ? parsedBinding.data
    : undefined;
  if (!isAuthBindingSatisfied(bootstrap, validatedWhoami, authBinding)) {
    removeStorageKey(storage, key);
    return null;
  }
  return {
    version: stored.version,
    identity: typeof stored.identity === "string" ? stored.identity : resolveIdentity(origin),
    savedAt: typeof stored.savedAt === "string" ? stored.savedAt : new Date().toISOString(),
    bootstrap,
    whoami: validatedWhoami,
    ...(authBinding ? { authBinding } : {}),
  };
}

/** Persists the latest *successfully verified* session metadata. */
export function writeCachedSessionSnapshot(
  bootstrap: BootstrapResponse,
  whoami: WhoAmIScopeResponse,
  origin?: string,
): void {
  const validatedWhoami = validateCachedWhoAmI(whoami);
  if (!validatedWhoami) return;
  const snapshot: CachedSessionSnapshot = {
    version: SESSION_SNAPSHOT_VERSION,
    identity: resolveIdentity(origin),
    savedAt: new Date().toISOString(),
    bootstrap,
    whoami: validatedWhoami,
    authBinding: buildAuthBinding(bootstrap, validatedWhoami),
  };
  writeStorageJson(snapshotStorage(), snapshotKey(origin), snapshot);
}

/** Drops the snapshot after a real auth rejection (401/403) or an identity change. */
export function clearCachedSessionSnapshot(origin?: string): void {
  removeStorageKey(snapshotStorage(), snapshotKey(origin));
}

/** Drops every persisted session snapshot across origins on explicit sign-out. */
export function clearAllCachedSessionSnapshots(): void {
  removeStorageKeysByPrefix(snapshotStorage(), [SESSION_SNAPSHOT_KEY_PREFIX]);
}
