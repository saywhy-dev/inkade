import {
  asSpaceId,
  asWorkspaceId,
  DOCUMENT_KINDS,
  isPlainRecord,
  normalizeBaseUrl,
  sha256Hex,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { z } from "zod";
import {
  DESKTOP_SERVER_URL_KEY,
  DESKTOP_SPACE_ID_KEY,
  DESKTOP_TOKEN_STORAGE_KEY,
  getStoredBearerToken,
} from "../../lib/api.ts";
import { validateCachedWhoAmI } from "../../lib/session-snapshot.ts";
import {
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "../../lib/draft-owner-key.ts";
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
  writeStorageString,
} from "../../lib/storage.ts";

export const QUICK_CAPTURE_STORAGE_KEYS = {
  serverUrl: DESKTOP_SERVER_URL_KEY,
  token: DESKTOP_TOKEN_STORAGE_KEY,
  spaceId: DESKTOP_SPACE_ID_KEY,
  cachedSpaces: "inkade:qc-cached-spaces:v1",
  cachedWhoami: "inkade:qc-cached-whoami:v1",
  draft: "inkade:quick-capture-draft:v1",
} as const;

/**
 * Draft targets cover every unified creation mode. `space` is the legacy pre-unification label for
 * a plain note; older drafts that still carry it keep restoring as a note instead of being dropped.
 */
const QUICK_CAPTURE_DRAFT_TARGETS = ["note", "task", "daily", "inbox", "space"] as const;

export type QuickCaptureDraftTarget = (typeof QUICK_CAPTURE_DRAFT_TARGETS)[number];

export const QUICK_CAPTURE_DRAFT_TEXT_FIELDS = ["title", "text", "sourceUrl", "tagsText"] as const;

const QUICK_CAPTURE_DRAFT_FIELDS_SCHEMA = z.object({
  target: z.enum(QUICK_CAPTURE_DRAFT_TARGETS),
  /** Optional so drafts written before title persistence still validate. */
  title: z.string().optional(),
  spaceId: z.string(),
  text: z.string(),
  sourceUrl: z.string(),
  tagsText: z.string(),
  captureAsTodo: z.boolean(),
  markForAde: z.boolean(),
  docKind: z.enum(["article", "outline"]).optional(),
});

const QUICK_CAPTURE_DRAFT_SCHEMA = QUICK_CAPTURE_DRAFT_FIELDS_SCHEMA.extend({
  ownerKey: z.string(),
}).partial();

export type StoredQuickCaptureDraft = z.infer<typeof QUICK_CAPTURE_DRAFT_SCHEMA>;

export type QuickCaptureFormDraftValues = z.infer<typeof QUICK_CAPTURE_DRAFT_FIELDS_SCHEMA>;

export function hasQuickCaptureDraftText(
  values: Pick<QuickCaptureFormDraftValues, (typeof QUICK_CAPTURE_DRAFT_TEXT_FIELDS)[number]>,
): boolean {
  return QUICK_CAPTURE_DRAFT_TEXT_FIELDS.some((field) => Boolean(values[field]?.trim()));
}

const CACHED_SPACE_SCHEMA = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  parentId: z.string().nullable(),
  slug: z.string(),
  name: z.string(),
  icon: z.string().optional(),
  color: z.string().optional(),
  defaultKind: z.enum(DOCUMENT_KINDS).optional(),
  sortOrder: z.number(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

function getLocalStorage(): Storage | undefined {
  return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : undefined;
}

function normalizeValidatedSpace(parsed: z.infer<typeof CACHED_SPACE_SCHEMA>): Space {
  return {
    id: asSpaceId(parsed.id),
    workspaceId: asWorkspaceId(parsed.workspaceId),
    parentId: parsed.parentId ? asSpaceId(parsed.parentId) : null,
    slug: parsed.slug,
    name: parsed.name,
    ...(parsed.icon !== undefined ? { icon: parsed.icon } : {}),
    ...(parsed.color !== undefined ? { color: parsed.color } : {}),
    ...(parsed.defaultKind !== undefined ? { defaultKind: parsed.defaultKind } : {}),
    sortOrder: parsed.sortOrder,
    archivedAt: parsed.archivedAt,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
  };
}

export function readCachedCaptureSpaces(): readonly Space[] {
  const raw = readStorageJson<unknown>(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.cachedSpaces);
  const parsed = z.array(CACHED_SPACE_SCHEMA).safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.map(normalizeValidatedSpace);
}

export function writeCachedCaptureSpaces(spaces: readonly Space[]): void {
  const storage = getLocalStorage();
  if (spaces.length === 0) {
    removeStorageKey(storage, QUICK_CAPTURE_STORAGE_KEYS.cachedSpaces);
    return;
  }
  writeStorageJson(storage, QUICK_CAPTURE_STORAGE_KEYS.cachedSpaces, spaces);
}

export function readQuickCaptureConnection(defaultServerUrl: string): {
  readonly serverUrl: string;
  readonly token: string;
  readonly spaceId: SpaceId | "";
} {
  const storage = getLocalStorage();
  const serverUrl = readStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.serverUrl) ?? defaultServerUrl;
  const token = readStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.token) ?? getStoredBearerToken() ?? "";
  const rawSpace = readStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.spaceId) ?? "";
  return {
    serverUrl,
    token,
    spaceId: rawSpace ? asSpaceId(rawSpace) : "",
  };
}

export function saveQuickCaptureConnection(params: {
  readonly serverUrl: string;
  readonly token: string;
  readonly spaceId: SpaceId | "";
}): void {
  const storage = getLocalStorage();
  writeStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.serverUrl, params.serverUrl);
  writeStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.token, params.token);
  writeStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.spaceId, params.spaceId);
}

export function saveQuickCaptureSpaceId(spaceId: SpaceId | ""): void {
  writeStorageString(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.spaceId, spaceId);
}

function resolveQuickCaptureOwnerKey(storage: Storage | undefined): string | undefined {
  const token =
    readStorageString(storage, QUICK_CAPTURE_STORAGE_KEYS.token) ??
    getStoredBearerToken() ??
    "";
  return resolveCurrentDraftOwnerKey(undefined, token);
}

export function readQuickCaptureDraft(): StoredQuickCaptureDraft | null {
  const storage = getLocalStorage();
  const raw = readStorageJson<unknown>(storage, QUICK_CAPTURE_STORAGE_KEYS.draft);
  if (!raw) return null;
  const parsed = QUICK_CAPTURE_DRAFT_SCHEMA.safeParse(raw);
  if (!parsed.success) return null;
  if (!doesDraftOwnerMatch(parsed.data.ownerKey, resolveQuickCaptureOwnerKey(storage))) {
    return null;
  }
  return parsed.data;
}

export function writeQuickCaptureDraft(values: QuickCaptureFormDraftValues): void {
  const storage = getLocalStorage();
  const sanitized = QUICK_CAPTURE_DRAFT_FIELDS_SCHEMA.parse(values);
  if (!hasQuickCaptureDraftText(sanitized)) {
    removeStorageKey(storage, QUICK_CAPTURE_STORAGE_KEYS.draft);
    return;
  }
  const ownerKey = resolveQuickCaptureOwnerKey(storage);
  writeStorageJson(storage, QUICK_CAPTURE_STORAGE_KEYS.draft, {
    ...sanitized,
    ...(ownerKey ? { ownerKey } : {}),
  });
}

export function clearQuickCaptureDraft(): void {
  removeStorageKey(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.draft);
}

export function readCachedCaptureWhoami(
  serverUrl: string,
  token: string,
): WhoAmIScopeResponse | null {
  const cleanUrl = serverUrl.trim();
  const cleanToken = token.trim();
  if (!cleanUrl || !cleanToken) return null;
  const raw = readStorageJson<unknown>(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.cachedWhoami);
  if (!isPlainRecord(raw)) return null;
  if (raw.serverUrl !== normalizeBaseUrl(cleanUrl)) return null;
  if (raw.tokenHash !== sha256Hex(cleanToken).slice(0, 16)) return null;
  return validateCachedWhoAmI(raw.whoami);
}

export function writeCachedCaptureWhoami(
  serverUrl: string,
  token: string,
  whoami: WhoAmIScopeResponse | null,
): void {
  const storage = getLocalStorage();
  const cleanUrl = serverUrl.trim();
  const cleanToken = token.trim();
  if (!whoami || !cleanUrl || !cleanToken) {
    removeStorageKey(storage, QUICK_CAPTURE_STORAGE_KEYS.cachedWhoami);
    return;
  }
  const validated = validateCachedWhoAmI(whoami);
  if (!validated) return;
  writeStorageJson(storage, QUICK_CAPTURE_STORAGE_KEYS.cachedWhoami, {
    serverUrl: normalizeBaseUrl(cleanUrl),
    tokenHash: sha256Hex(cleanToken).slice(0, 16),
    whoami: validated,
  });
}

export function clearCachedCaptureWhoami(): void {
  removeStorageKey(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.cachedWhoami);
}
