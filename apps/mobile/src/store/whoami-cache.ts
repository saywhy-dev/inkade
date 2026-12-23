import {
  asApiTokenId,
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  AUDIT_PRINCIPAL_KINDS,
  contentTrustTierSchema,
  DOCUMENT_KINDS,
  entityTypePatternSchema,
  isPlainRecord,
  TOKEN_SCOPE_FIELDS,
  tokenPermissionSchema,
  tokenScopeSchema,
  type ContentTrustTier,
  type EntityTypePattern,
  type ScopeEffectiveSummary,
  type Space,
  type SpaceId,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";

export const WHOAMI_CACHE_VERSION = 3 as const;

const V2_TOKEN_SCOPE_KEY_SET = new Set<string>(TOKEN_SCOPE_FIELDS);
const V2_EFFECTIVE_SUMMARY_KEY_SET = new Set<string>([
  "permission",
  "allowedSpaceIds",
  "includeDescendants",
  "tagAllowlist",
  "allowedEntityTypes",
  "allowedTrustTiers",
  "denyHardDelete",
  "allowGovernanceMutation",
]);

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
    !Number.isFinite(raw.sortOrder) ||
    typeof raw.createdAt !== "string" ||
    typeof raw.updatedAt !== "string"
  ) {
    return null;
  }
  if (raw.parentId !== null && typeof raw.parentId !== "string") return null;
  if (raw.archivedAt !== null && typeof raw.archivedAt !== "string") return null;
  if (raw.icon !== undefined && raw.icon !== null && typeof raw.icon !== "string") return null;
  if (raw.color !== undefined && raw.color !== null && typeof raw.color !== "string") return null;
  if (
    raw.defaultKind !== undefined &&
    raw.defaultKind !== null &&
    !DOCUMENT_KINDS.is(raw.defaultKind)
  ) {
    return null;
  }
  if (
    raw.guidanceDocId !== undefined &&
    raw.guidanceDocId !== null &&
    (typeof raw.guidanceDocId !== "string" || !raw.guidanceDocId.trim())
  ) {
    return null;
  }

  return {
    id: asSpaceId(raw.id),
    workspaceId: asWorkspaceId(raw.workspaceId),
    parentId: raw.parentId ? asSpaceId(raw.parentId) : null,
    slug: raw.slug,
    name: raw.name,
    icon: raw.icon ?? null,
    color: raw.color ?? null,
    defaultKind: raw.defaultKind ?? null,
    guidanceDocId: raw.guidanceDocId ? asDocumentId(raw.guidanceDocId.trim()) : null,
    sortOrder: raw.sortOrder,
    archivedAt: raw.archivedAt,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

function parseEffectiveSummary(raw: unknown): ScopeEffectiveSummary | null {
  if (!isPlainRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!V2_EFFECTIVE_SUMMARY_KEY_SET.has(key)) {
      return null;
    }
  }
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
  if (raw.allowedEntityTypes === null) {
    allowedEntityTypes = null;
  } else if (Array.isArray(raw.allowedEntityTypes)) {
    const parsedTypes: EntityTypePattern[] = [];
    for (const pattern of raw.allowedEntityTypes as readonly unknown[]) {
      const res = entityTypePatternSchema.safeParse(pattern);
      if (!res.success) return null;
      parsedTypes.push(res.data);
    }
    allowedEntityTypes = parsedTypes;
  } else {
    return null;
  }

  let allowedTrustTiers: readonly ContentTrustTier[] | null;
  if (raw.allowedTrustTiers === null) {
    allowedTrustTiers = null;
  } else if (Array.isArray(raw.allowedTrustTiers)) {
    const parsedTiers: ContentTrustTier[] = [];
    for (const tier of raw.allowedTrustTiers as readonly unknown[]) {
      const res = contentTrustTierSchema.safeParse(tier);
      if (!res.success) return null;
      parsedTiers.push(res.data);
    }
    allowedTrustTiers = parsedTiers;
  } else {
    return null;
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

export function validateWhoAmIScopeResponse(raw: unknown): WhoAmIScopeResponse | null {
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
  if (!isPlainRecord(raw.scope)) return null;
  for (const key of Object.keys(raw.scope)) {
    if (!V2_TOKEN_SCOPE_KEY_SET.has(key)) {
      return null;
    }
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

export function createOfflineFallbackWhoami(
  authMode: MobileAuthMode,
  workspaceId?: string | null,
): WhoAmIScopeResponse {
  const resolvedWs =
    typeof workspaceId === "string" && workspaceId.trim().length > 0
      ? asWorkspaceId(workspaceId.trim())
      : asWorkspaceId("ws_default");
  return {
    workspaceId: resolvedWs,
    principalKind: authMode === "token" ? "token" : "user",
    tokenId: null,
    tokenName: "",
    userId: null,
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Read,
      spaceIds: [],
      includeDescendants: false,
      denyHardDelete: true,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: TOKEN_PERMISSIONS.byKey.Read,
      allowedSpaceIds: [],
      includeDescendants: false,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: true,
    },
  };
}

export interface WhoamiCacheBinding {
  readonly baseUrl: string;
  readonly authMode: MobileAuthMode;
}

export interface CachedWhoamiRecord {
  readonly whoami: WhoAmIScopeResponse;
  readonly baseUrl?: string | undefined;
  readonly authMode?: MobileAuthMode | undefined;
}

/**
 * Loads and runtime-validates the last known `whoami` scope metadata plus optional server/auth
 * binding metadata from local SQLite KV.
 */
export function loadCachedWhoamiWithBinding(
  expectedBinding?: WhoamiCacheBinding,
): CachedWhoamiRecord | null {
  const raw = readKvString(MOBILE_KV_KEYS.whoamiCache);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isPlainRecord(parsed) ||
      parsed.version !== WHOAMI_CACHE_VERSION ||
      !("whoami" in parsed)
    ) {
      clearCachedWhoami();
      return null;
    }
    const storedBaseUrl =
      typeof parsed.baseUrl === "string" ? parsed.baseUrl.trim().replace(/\/+$/, "") : undefined;
    const storedAuthMode: MobileAuthMode | undefined =
      parsed.authMode === "token" || parsed.authMode === "local-auto"
        ? parsed.authMode
        : undefined;
    if (expectedBinding) {
      const expectedBaseUrl = expectedBinding.baseUrl.trim().replace(/\/+$/, "");
      if (storedBaseUrl !== undefined && storedBaseUrl !== expectedBaseUrl) {
        return null;
      }
      if (storedAuthMode !== undefined && storedAuthMode !== expectedBinding.authMode) {
        return null;
      }
    }
    const validated = validateWhoAmIScopeResponse(parsed.whoami);
    if (!validated) {
      clearCachedWhoami();
      return null;
    }
    return {
      whoami: validated,
      ...(storedBaseUrl !== undefined ? { baseUrl: storedBaseUrl } : {}),
      ...(storedAuthMode !== undefined ? { authMode: storedAuthMode } : {}),
    };
  } catch {
    // intentional-fallback: fail closed and evict malformed cached whoami payload
    clearCachedWhoami();
    return null;
  }
}

/**
 * Loads and runtime-validates the last known `whoami` scope metadata from local SQLite KV so
 * offline cold starts still have valid `workspaceId`, `serverInstanceId`, and `visibleSpaces` IDs.
 * When `expectedBinding` is supplied and the cache was saved with binding metadata, mismatched
 * server origins or auth modes are rejected cleanly.
 */
export function loadCachedWhoami(expectedBinding?: WhoamiCacheBinding): WhoAmIScopeResponse | null {
  return loadCachedWhoamiWithBinding(expectedBinding)?.whoami ?? null;
}

export function saveCachedWhoami(
  whoami: WhoAmIScopeResponse,
  binding?: WhoamiCacheBinding,
): void {
  try {
    const payload = {
      version: WHOAMI_CACHE_VERSION,
      ...(binding
        ? {
            baseUrl: binding.baseUrl.trim().replace(/\/+$/, ""),
            authMode: binding.authMode,
          }
        : {}),
      whoami,
    };
    writeKvString(MOBILE_KV_KEYS.whoamiCache, JSON.stringify(payload));
  } catch {
    // Ignore KV persistence failures; in-memory state still works for the session.
  }
}

export function clearCachedWhoami(): void {
  removeKvKey(MOBILE_KV_KEYS.whoamiCache);
}
