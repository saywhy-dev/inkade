import {
  asApiTokenId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  documentKindSchema,
  isPlainRecord,
  tokenPermissionSchema,
  tokenScopeSchema,
  type DocumentKind,
  type ScopeEffectiveSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";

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
  if (raw.icon !== undefined && typeof raw.icon !== "string") return null;
  if (raw.color !== undefined && typeof raw.color !== "string") return null;

  let defaultKind: DocumentKind | undefined;
  if (raw.defaultKind !== undefined) {
    const parsedKind = documentKindSchema.safeParse(raw.defaultKind);
    if (!parsedKind.success) return null;
    defaultKind = parsedKind.data;
  }

  return {
    id: asSpaceId(raw.id),
    workspaceId: asWorkspaceId(raw.workspaceId),
    parentId: raw.parentId ? asSpaceId(raw.parentId) : null,
    slug: raw.slug,
    name: raw.name,
    ...(raw.icon !== undefined ? { icon: raw.icon } : {}),
    ...(raw.color !== undefined ? { color: raw.color } : {}),
    ...(defaultKind !== undefined ? { defaultKind } : {}),
    sortOrder: raw.sortOrder,
    archivedAt: raw.archivedAt,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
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

  let allowedKinds: readonly DocumentKind[] | null;
  if (raw.allowedKinds === null) {
    allowedKinds = null;
  } else if (Array.isArray(raw.allowedKinds)) {
    const parsedKinds: DocumentKind[] = [];
    for (const kind of raw.allowedKinds) {
      const res = documentKindSchema.safeParse(kind);
      if (!res.success) return null;
      parsedKinds.push(res.data);
    }
    allowedKinds = parsedKinds;
  } else {
    return null;
  }

  return {
    permission: parsedPermission.data,
    allowedSpaceIds,
    includeDescendants: raw.includeDescendants,
    tagAllowlist,
    allowedKinds,
    denyHardDelete: raw.denyHardDelete,
    ...(raw.allowGovernanceMutation !== undefined
      ? { allowGovernanceMutation: raw.allowGovernanceMutation }
      : {}),
  };
}

export function validateWhoAmIScopeResponse(raw: unknown): WhoAmIScopeResponse | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.workspaceId !== "string" || !raw.workspaceId.trim()) return null;
  if (raw.principalKind !== "token" && raw.principalKind !== "user") return null;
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

export function createOfflineFallbackWhoami(authMode: MobileAuthMode): WhoAmIScopeResponse {
  return {
    workspaceId: asWorkspaceId("ws_default"),
    principalKind: authMode === "token" ? "token" : "user",
    tokenId: null,
    tokenName: "",
    userId: null,
    scope: {
      permission: "append",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: "append",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedKinds: null,
      denyHardDelete: true,
    },
  };
}

export interface WhoamiCacheBinding {
  readonly baseUrl: string;
  readonly authMode: MobileAuthMode;
}

/**
 * Loads and runtime-validates the last known `whoami` scope metadata from local SQLite KV so
 * offline cold starts still have valid `workspaceId`, `serverInstanceId`, and `visibleSpaces` IDs.
 * When `expectedBinding` is supplied and the cache was saved with binding metadata, mismatched
 * server origins or auth modes are rejected cleanly.
 */
export function loadCachedWhoami(expectedBinding?: WhoamiCacheBinding): WhoAmIScopeResponse | null {
  const raw = readKvString(MOBILE_KV_KEYS.whoamiCache);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed) && "whoami" in parsed) {
      if (expectedBinding) {
        const storedBaseUrl =
          typeof parsed.baseUrl === "string" ? parsed.baseUrl.trim().replace(/\/+$/, "") : null;
        const expectedBaseUrl = expectedBinding.baseUrl.trim().replace(/\/+$/, "");
        if (storedBaseUrl !== null && storedBaseUrl !== expectedBaseUrl) {
          return null;
        }
        if (
          typeof parsed.authMode === "string" &&
          parsed.authMode !== expectedBinding.authMode
        ) {
          return null;
        }
      }
      return validateWhoAmIScopeResponse(parsed.whoami);
    }
    return validateWhoAmIScopeResponse(parsed);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function saveCachedWhoami(
  whoami: WhoAmIScopeResponse,
  binding?: WhoamiCacheBinding,
): void {
  try {
    const payload = binding
      ? {
          baseUrl: binding.baseUrl.trim().replace(/\/+$/, ""),
          authMode: binding.authMode,
          whoami,
        }
      : whoami;
    writeKvString(MOBILE_KV_KEYS.whoamiCache, JSON.stringify(payload));
  } catch {
    // Ignore KV persistence failures; in-memory state still works for the session.
  }
}

export function clearCachedWhoami(): void {
  removeKvKey(MOBILE_KV_KEYS.whoamiCache);
}
