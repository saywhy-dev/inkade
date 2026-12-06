import {
  asSpaceId,
  asWorkspaceId,
  createDocumentInputSchema,
  DOCUMENT_KINDS,
  type Space,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  isLikelyNetworkError,
  type OfflineCacheBackend,
  type OfflineMutationPayload,
  type OfflineQueuedMutation,
} from "@inkade/sdk/offline";
import { z } from "zod";
import {
  DESKTOP_SERVER_URL_KEY,
  DESKTOP_SPACE_ID_KEY,
  DESKTOP_TOKEN_STORAGE_KEY,
  getStoredBearerToken,
} from "../../lib/api.ts";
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
  offlineQueue: "inkade:qc-offline-queue:v1",
  draft: "inkade:quick-capture-draft:v1",
} as const;

export const QUICK_CAPTURE_DRAFT_SCHEMA = z
  .object({
    target: z.enum(["daily", "inbox", "space"]),
    spaceId: z.string(),
    text: z.string(),
    sourceUrl: z.string(),
    tagsText: z.string(),
    captureAsTodo: z.boolean(),
    markForAde: z.boolean(),
  })
  .partial();

export type StoredQuickCaptureDraft = z.infer<typeof QUICK_CAPTURE_DRAFT_SCHEMA>;

export interface QuickCaptureFormDraftValues {
  readonly target: "daily" | "inbox" | "space";
  readonly spaceId: string;
  readonly text: string;
  readonly sourceUrl: string;
  readonly tagsText: string;
  readonly captureAsTodo: boolean;
  readonly markForAde: boolean;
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

const OFFLINE_ERROR_SCHEMA = z.object({
  status: z.number().optional(),
  code: z.string().optional(),
  message: z.string(),
  at: z.string(),
});

const OFFLINE_ENVELOPE_BASE = {
  id: z.string().min(1),
  queuedAt: z.string().min(1),
  sequence: z.number().optional(),
  attempts: z.number().int().nonnegative(),
};

const OFFLINE_DAILY_APPEND_SCHEMA = z.object({
  ...OFFLINE_ENVELOPE_BASE,
  kind: z.literal("daily_append"),
  workspaceId: z.string().min(1),
  date: z.string().min(1),
  input: z.object({
    contentMarkdown: z.string(),
    checked: z.boolean().nullable().optional(),
    authorType: z.enum(["human", "agent"]).optional(),
  }),
  status: z.enum(["pending", "retry_wait", "dead_letter", "evicted"]).optional(),
  nextRetryAt: z.string().nullable().optional(),
  lastError: OFFLINE_ERROR_SCHEMA.optional(),
});

const OFFLINE_CREATE_DOCUMENT_SCHEMA = z.object({
  ...OFFLINE_ENVELOPE_BASE,
  kind: z.literal("create_document"),
  workspaceId: z.string().min(1),
  clientTempId: z.string().optional(),
  input: createDocumentInputSchema,
  status: z.enum(["pending", "retry_wait", "dead_letter", "evicted"]).optional(),
  nextRetryAt: z.string().nullable().optional(),
  lastError: OFFLINE_ERROR_SCHEMA.optional(),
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

function parseValidatedOfflineMutation(rawItem: unknown): OfflineQueuedMutation | null {
  const dailyParsed = OFFLINE_DAILY_APPEND_SCHEMA.safeParse(rawItem);
  if (dailyParsed.success) {
    const val = dailyParsed.data;
    const base = {
      id: val.id,
      queuedAt: val.queuedAt,
      attempts: val.attempts,
      ...(val.sequence !== undefined ? { sequence: val.sequence } : {}),
      kind: "daily_append" as const,
      workspaceId: asWorkspaceId(val.workspaceId),
      date: val.date,
      input: val.input,
    };
    if (val.status === "retry_wait" && val.nextRetryAt && val.lastError) {
      return { ...base, status: "retry_wait", nextRetryAt: val.nextRetryAt, lastError: val.lastError };
    }
    if (val.status === "dead_letter" && val.lastError) {
      return { ...base, status: "dead_letter", nextRetryAt: null, lastError: val.lastError };
    }
    if (val.status === "evicted") {
      return { ...base, status: "evicted", ...(val.lastError ? { lastError: val.lastError } : {}) };
    }
    return base;
  }
  const docParsed = OFFLINE_CREATE_DOCUMENT_SCHEMA.safeParse(rawItem);
  if (!docParsed.success) return null;
  const val = docParsed.data;
  const payload: OfflineMutationPayload = {
    kind: "create_document",
    workspaceId: asWorkspaceId(val.workspaceId),
    ...(val.clientTempId ? { clientTempId: val.clientTempId } : {}),
    input: {
      ...val.input,
      spaceId: asSpaceId(val.input.spaceId),
    },
  };
  if (val.status === "retry_wait" && val.nextRetryAt && val.lastError) {
    return { ...payload, id: val.id, queuedAt: val.queuedAt, attempts: val.attempts, ...(val.sequence !== undefined ? { sequence: val.sequence } : {}), status: "retry_wait", nextRetryAt: val.nextRetryAt, lastError: val.lastError };
  }
  if (val.status === "dead_letter" && val.lastError) {
    return { ...payload, id: val.id, queuedAt: val.queuedAt, attempts: val.attempts, ...(val.sequence !== undefined ? { sequence: val.sequence } : {}), status: "dead_letter", nextRetryAt: null, lastError: val.lastError };
  }
  if (val.status === "evicted") {
    return { ...payload, id: val.id, queuedAt: val.queuedAt, attempts: val.attempts, ...(val.sequence !== undefined ? { sequence: val.sequence } : {}), status: "evicted", ...(val.lastError ? { lastError: val.lastError } : {}) };
  }
  return { ...payload, id: val.id, queuedAt: val.queuedAt, attempts: val.attempts, ...(val.sequence !== undefined ? { sequence: val.sequence } : {}) };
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

export function createQuickCaptureOfflineBackend(): OfflineCacheBackend {
  const readList = (): OfflineQueuedMutation[] => {
    const raw = readStorageJson<unknown>(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.offlineQueue);
    if (!Array.isArray(raw)) return [];
    const validated: OfflineQueuedMutation[] = [];
    for (const item of raw) {
      const parsed = parseValidatedOfflineMutation(item);
      if (parsed) validated.push(parsed);
    }
    return validated;
  };
  const writeList = (items: readonly OfflineQueuedMutation[]): void => {
    const storage = getLocalStorage();
    if (items.length === 0) {
      removeStorageKey(storage, QUICK_CAPTURE_STORAGE_KEYS.offlineQueue);
      return;
    }
    writeStorageJson(storage, QUICK_CAPTURE_STORAGE_KEYS.offlineQueue, items);
  };
  return {
    getDocument: () => Promise.resolve(null),
    listDocuments: () => Promise.resolve([]),
    putDocument: () => Promise.resolve(),
    deleteDocument: () => Promise.resolve(),
    listMutations: () => Promise.resolve(readList()),
    putMutation: (mutation) => {
      const next = readList().filter((m) => m.id !== mutation.id);
      next.push(mutation);
      writeList(next);
      return Promise.resolve();
    },
    deleteMutation: (id) => {
      writeList(readList().filter((m) => m.id !== id));
      return Promise.resolve();
    },
    clearMutations: () => {
      writeList([]);
      return Promise.resolve();
    },
  };
}

export function isCaptureNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return isLikelyNetworkError(error);
}

export function enqueueOfflineQuickCaptureMutation(
  backend: OfflineCacheBackend,
  payload: OfflineMutationPayload,
  workspaceIdFallback: WorkspaceId = asWorkspaceId("ws_default"),
): Promise<OfflineQueuedMutation> {
  const mutationId = `qc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const normalizedPayload: OfflineMutationPayload =
    payload.kind === "daily_append"
      ? { ...payload, workspaceId: payload.workspaceId || workspaceIdFallback }
      : payload;
  return enqueueOfflineMutationWithCache(backend, normalizedPayload, mutationId);
}

export function flushQuickCaptureOfflineQueue(
  backend: OfflineCacheBackend,
  client: InkadeClient,
) {
  return flushOfflineMutationQueue(backend, client, {
    respectBackoff: false,
    maxRetryAttempts: 6,
  });
}

export function readQuickCaptureDraft(): StoredQuickCaptureDraft | null {
  const raw = readStorageJson<unknown>(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.draft);
  if (!raw) return null;
  const parsed = QUICK_CAPTURE_DRAFT_SCHEMA.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function writeQuickCaptureDraft(values: QuickCaptureFormDraftValues): void {
  const storage = getLocalStorage();
  if (!values.text.trim() && !values.sourceUrl.trim() && !values.tagsText.trim()) {
    removeStorageKey(storage, QUICK_CAPTURE_STORAGE_KEYS.draft);
    return;
  }
  writeStorageJson(storage, QUICK_CAPTURE_STORAGE_KEYS.draft, values);
}

export function clearQuickCaptureDraft(): void {
  removeStorageKey(getLocalStorage(), QUICK_CAPTURE_STORAGE_KEYS.draft);
}
