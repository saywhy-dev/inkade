import { ignoreExpectedError, sha256Hex } from "@inkade/core";
import {
  isPlainRecordPure,
  parsePersistedGenerationFence,
  type LocalCodecParseFailureReason,
  type ParsedPersistedGenerationFence,
} from "@inkade/core/worker-safe";
import {
  SharedFenceWriteBlockedError,
  StaleSessionGenerationError,
  type ArchiveCodec,
  type IsolateOwnerDraftsInput,
  type IsolatedOwnerDraft,
  type IsolatedOwnerEscapeBundle,
  type PersistedGenerationFence,
  type SessionIdentity,
} from "@inkade/sdk";
import type { InkadeClient } from "@inkade/sdk";
import {
  destroyBrowserNamespaceStorage,
  SyncNamespaceRegistry,
  type KeyValueStorageLike,
  type WaSqliteBackendDependencies,
} from "@inkade/sync-engine/browser";
import * as fflate from "fflate";
import {
  listAllPendingNewDocOfflineQueueItems,
  OFFLINE_CREATE_QUEUE_PREFIX,
} from "../../features/shell/new-doc-offline-queue.ts";
import { triggerBrowserDownload } from "../escape-export.ts";
import { purgeSwAttachmentCache } from "../pwa-update.ts";
import {
  collectWebRevocationDraftCandidates,
  mergeIsolatedDraftsPreservingCorruptRaw,
  parseIsolatedOwnerDraftItem,
  parseStorageRawJson,
  QC_OFFLINE_QUEUE_PREFIX,
  type WebCorruptStorageDiagnostic,
  type WebIsolatedOwnerDraftsInspection,
  type WebOwnerEscapeBundleInspection,
} from "./web-revocation-candidates.ts";
import {
  clearAllCachedSessionSnapshots,
  clearCachedSessionSnapshot,
  clearSessionHintCookie,
  readBrowserCookieValue,
  readCachedSessionSnapshot,
  SESSION_HINT_COOKIE_NAME,
  type CachedSessionSnapshot,
} from "../session-snapshot.ts";
import {
  readStorageJson,
  readStorageRaw,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
} from "../storage.ts";
import {
  clearUserScopedLocalStorage,
  inspectLocalDraftRisk,
} from "../user-scoped-storage.ts";
import { getWebMirrorExportBaselineNamespaceKey } from "../web-mirror-export-baseline-keys.ts";

export { collectWebRevocationDraftCandidates };

export const GENERATION_FENCE_STORAGE_KEY = "inkade:sync:generation_fence:v1";
const GENERATION_FENCE_CHANNEL_NAME = "inkade:sync:generation_fence:v1";
const COORDINATION_PROBE_KEY = "inkade:sync:coord_probe:v1";
const ISOLATED_OWNER_DRAFTS_PREFIX = "inkade:isolated-owner-drafts:v1:";
const ISOLATED_OWNER_ESCAPE_BUNDLE_PREFIX = "inkade:isolated-owner-escape-bundle:v1:";
const TOKEN_STORAGE_KEY = "inkade:auth-token";
const ACTIVE_WORKSPACE_ID_KEY = "inkade:active-workspace-id";
const WORKSPACE_COOKIE_NAME = "inkade_workspace_id";
const DESKTOP_TOKEN_STORAGE_KEY = "inkade:desktop:token";
const DESKTOP_SPACE_ID_KEY = "inkade:desktop:spaceId";
const EMBED_SESSION_TOKEN_KEY = "inkade:embed:access_token";
const EMBED_SESSION_ID_KEY = "inkade:embed:session_id";
const PEER_ACK_WAIT_MS = 120;

export const WEB_ARCHIVE_CODEC: ArchiveCodec = {
  zip: (files) => fflate.zipSync(files, { level: 6 }),
  unzip: (bytes) => fflate.unzipSync(bytes),
};

export interface SharedCoordinationStatus {
  readonly available: boolean;
  readonly error?: string | undefined;
}

export function formatSyncLifecycleError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function getBrowserLocalStorage(override?: KeyValueStorageLike): KeyValueStorageLike | null {
  if (override) return override;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch (error) {
    console.warn("[web-session-fence] localStorage access denied", error);
    return null;
  }
}

let headlessMemoryFence: PersistedGenerationFence | null = null;

export type PersistedGenerationFenceFailureReason =
  | LocalCodecParseFailureReason
  | "storage_read_error";

export interface CorruptGenerationFenceDiagnostic {
  readonly key: string;
  readonly reason: PersistedGenerationFenceFailureReason;
  readonly detail: string;
  readonly raw: string | null;
}

export type PersistedGenerationFenceInspection =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly fence: PersistedGenerationFence }
  | ({ readonly status: "corrupt" } & CorruptGenerationFenceDiagnostic);

let lastCorruptFenceDiagnostic: CorruptGenerationFenceDiagnostic | null = null;

export function getLastCorruptGenerationFenceDiagnostic(): CorruptGenerationFenceDiagnostic | null {
  return lastCorruptFenceDiagnostic;
}

export function clearHeadlessMemoryFence(): void {
  headlessMemoryFence = null;
  lastCorruptFenceDiagnostic = null;
}

function probeSharedCoordination(override?: KeyValueStorageLike): SharedCoordinationStatus {
  if (!override && typeof window === "undefined") {
    return { available: true };
  }
  const storage = getBrowserLocalStorage(override);
  if (!storage) {
    return { available: false, error: "Shared browser storage is unavailable" };
  }
  const probeValue = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    storage.setItem(COORDINATION_PROBE_KEY, probeValue);
    const readBack = storage.getItem(COORDINATION_PROBE_KEY);
    storage.removeItem(COORDINATION_PROBE_KEY);
    if (readBack !== probeValue) {
      return { available: false, error: "Shared storage probe verification failed" };
    }
    return { available: true };
  } catch (error) {
    return { available: false, error: formatSyncLifecycleError(error) };
  }
}

function toPersistedGenerationFence(
  parsed: ParsedPersistedGenerationFence,
): PersistedGenerationFence {
  return {
    generation: parsed.generation,
    endpoint: parsed.endpoint,
    accountId: parsed.accountId,
    sessionId: parsed.sessionId,
    ownerKey: parsed.ownerKey,
    reason: parsed.reason,
    retryPending: parsed.retryPending,
    quarantinedNamespaces: [...parsed.quarantinedNamespaces],
    fencedAt: parsed.fencedAt ?? new Date().toISOString(),
    ...(parsed.localError !== undefined ? { localError: parsed.localError } : {}),
  };
}

function parsePersistedFenceInspection(raw: string | null): PersistedGenerationFenceInspection {
  const parsed = parsePersistedGenerationFence(raw);
  if (parsed === null) {
    return { status: "missing" };
  }
  if (!parsed.ok) {
    return {
      status: "corrupt",
      key: GENERATION_FENCE_STORAGE_KEY,
      reason: parsed.reason,
      detail: parsed.detail,
      raw,
    };
  }
  return { status: "ok", fence: toPersistedGenerationFence(parsed.value) };
}

function recordCorruptFenceDiagnostic(
  diagnostic: CorruptGenerationFenceDiagnostic,
  context: string,
): void {
  lastCorruptFenceDiagnostic = diagnostic;
  console.warn(`[web-session-fence] ${context}`, {
    key: diagnostic.key,
    reason: diagnostic.reason,
    detail: diagnostic.detail,
  });
}

export function inspectPersistedGenerationFenceSync(
  override?: KeyValueStorageLike,
): PersistedGenerationFenceInspection {
  if (!override && typeof window === "undefined") {
    lastCorruptFenceDiagnostic = null;
    return headlessMemoryFence
      ? { status: "ok", fence: headlessMemoryFence }
      : { status: "missing" };
  }
  const storage = getBrowserLocalStorage(override);
  if (!storage) {
    return { status: "missing" };
  }
  let raw: string | null;
  try {
    raw = storage.getItem(GENERATION_FENCE_STORAGE_KEY);
  } catch (error) {
    const diagnostic: CorruptGenerationFenceDiagnostic = {
      key: GENERATION_FENCE_STORAGE_KEY,
      reason: "storage_read_error",
      detail: formatSyncLifecycleError(error),
      raw: null,
    };
    recordCorruptFenceDiagnostic(diagnostic, "failed reading generation fence");
    return { status: "corrupt", ...diagnostic };
  }
  const inspection = parsePersistedFenceInspection(raw);
  if (inspection.status === "corrupt") {
    recordCorruptFenceDiagnostic(inspection, "corrupt generation fence retained");
    return inspection;
  }
  lastCorruptFenceDiagnostic = null;
  return inspection;
}

export function readPersistedGenerationFenceSync(
  override?: KeyValueStorageLike,
): PersistedGenerationFence | null {
  const inspection = inspectPersistedGenerationFenceSync(override);
  return inspection.status === "ok" ? inspection.fence : null;
}

export function persistGenerationFenceStrict(
  fence: PersistedGenerationFence,
  override?: KeyValueStorageLike,
): void {
  if (!override && typeof window === "undefined") {
    headlessMemoryFence = fence;
    lastCorruptFenceDiagnostic = null;
    return;
  }
  const coord = probeSharedCoordination(override);
  if (!coord.available) {
    throw new SharedFenceWriteBlockedError(coord.error ?? "Shared coordination unavailable");
  }
  const storage = getBrowserLocalStorage(override);
  if (!storage) {
    throw new SharedFenceWriteBlockedError("Shared storage unavailable for fence persistence");
  }
  const existing = inspectPersistedGenerationFenceSync(override);
  if (existing.status === "corrupt") {
    throw new SharedFenceWriteBlockedError(
      `Refusing to overwrite corrupt generation fence (${existing.reason}): ${existing.detail}`,
    );
  }
  const encoded = JSON.stringify(fence);
  storage.setItem(GENERATION_FENCE_STORAGE_KEY, encoded);
  const confirmed = parsePersistedFenceInspection(storage.getItem(GENERATION_FENCE_STORAGE_KEY));
  if (confirmed.status !== "ok" || confirmed.fence.generation < fence.generation) {
    throw new SharedFenceWriteBlockedError("Failed to verify persisted session generation fence");
  }
  lastCorruptFenceDiagnostic = null;
}

interface FenceBroadcastPayload {
  readonly type: "fence_advance" | "fence_ack";
  readonly generation: number;
}

function parseBroadcastPayload(data: unknown): FenceBroadcastPayload | null {
  if (!isPlainRecordPure(data)) return null;
  if (
    (data.type === "fence_advance" || data.type === "fence_ack") &&
    typeof data.generation === "number" &&
    Number.isFinite(data.generation)
  ) {
    return { type: data.type, generation: data.generation };
  }
  return null;
}

export async function broadcastWebGenerationFence(
  generation: number,
  ackTimeoutMs: number = PEER_ACK_WAIT_MS,
): Promise<void> {
  if (typeof globalThis.BroadcastChannel !== "function") return;
  const channel = new globalThis.BroadcastChannel(GENERATION_FENCE_CHANNEL_NAME);
  try {
    await new Promise<void>((resolve) => {
      let settled = false;
      const timer = setTimeout(
        () => {
          if (settled) return;
          settled = true;
          resolve();
        },
        Math.max(1, Math.min(ackTimeoutMs, PEER_ACK_WAIT_MS)),
      );
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const msg = parseBroadcastPayload(event.data);
        if (!settled && msg?.type === "fence_ack" && msg.generation >= generation) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      channel.postMessage({ type: "fence_advance", generation } satisfies FenceBroadcastPayload);
    });
  } finally {
    channel.close();
  }
}

export function subscribeWebGenerationFence(
  onRemoteGeneration: (generation: number) => void | Promise<void>,
): () => void {
  const cleanups: Array<() => void> = [];
  if (typeof globalThis.BroadcastChannel === "function") {
    try {
      const channel = new globalThis.BroadcastChannel(GENERATION_FENCE_CHANNEL_NAME);
      let closed = false;
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const msg = parseBroadcastPayload(event.data);
        if (!msg || msg.type !== "fence_advance") return;
        void Promise.resolve(onRemoteGeneration(msg.generation))
          .catch((error: unknown) => {
            console.warn("[web-session-fence] remote generation observer failed", error);
          })
          .finally(() => {
            if (!closed) {
              try {
                channel.postMessage({
                  type: "fence_ack",
                  generation: msg.generation,
                } satisfies FenceBroadcastPayload);
              } catch (postError) {
                // Channel closed while async stale runtime teardown settled.
                ignoreExpectedError(postError, "stream_closed");
              }
            }
          });
      };
      cleanups.push(() => {
        closed = true;
        channel.close();
      });
    } catch (error) {
      console.warn("[web-session-fence] BroadcastChannel subscription failed", error);
    }
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const win = window;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== GENERATION_FENCE_STORAGE_KEY || !event.newValue) return;
      const inspection = parsePersistedFenceInspection(event.newValue);
      if (inspection.status === "corrupt") {
        recordCorruptFenceDiagnostic(inspection, "corrupt generation fence storage event");
        return;
      }
      if (inspection.status === "ok") {
        void Promise.resolve(onRemoteGeneration(inspection.fence.generation)).catch(
          (error: unknown) => {
            console.warn("[web-session-fence] storage event remote generation sync failed", error);
          },
        );
      }
    };
    win.addEventListener("storage", onStorage);
    cleanups.push(() => win.removeEventListener("storage", onStorage));
  }
  return () => {
    for (const dispose of cleanups) dispose();
  };
}

function removeNamespaceSidecarKeys(namespace: string): void {
  if (typeof window === "undefined") return;
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch (error) {
    console.warn("[web-session-fence] unable to clean sidecars from localStorage", error);
    return;
  }
  const needle = `:${namespace}`;
  const exportBaselineKey = getWebMirrorExportBaselineNamespaceKey(namespace);
  const toRemove: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (
      !key ||
      key === GENERATION_FENCE_STORAGE_KEY ||
      key.startsWith("inkade:sync:migration_v3_v4:v1")
    ) {
      continue;
    }
    if (
      key === exportBaselineKey ||
      (key.startsWith("inkade:sync:") && (key.endsWith(needle) || key.includes(`${needle}:`)))
    ) {
      toRemove.push(key);
    }
  }
  for (const key of toRemove) {
    removeStorageKey(storage, key);
  }
}

export async function deleteNamespaceStoragePhysicallyWeb(args: {
  readonly namespace: string;
  readonly sessionGeneration?: number | undefined;
  readonly disposeMountedRuntime?: (() => Promise<void>) | undefined;
  readonly registry?: SyncNamespaceRegistry | null | undefined;
  readonly backendDeps?: WaSqliteBackendDependencies | undefined;
}): Promise<void> {
  if (args.disposeMountedRuntime) {
    await args.disposeMountedRuntime();
  } else {
    const destroyRes = await destroyBrowserNamespaceStorage(
      args.namespace,
      args.sessionGeneration ?? 1,
      args.backendDeps,
    );
    if (!destroyRes.ok) {
      throw new Error(
        destroyRes.errors.length > 0
          ? destroyRes.errors.join("; ")
          : `Failed destroying local storage for namespace "${args.namespace}"`,
      );
    }
  }
  await purgeSwAttachmentCache(args.namespace);
  removeNamespaceSidecarKeys(args.namespace);
  args.registry?.removeNamespace(args.namespace);
}

function normalizeEndpoint(rawUrl?: string): string {
  const candidate = rawUrl?.trim();
  if (candidate && /^https?:\/\//i.test(candidate)) {
    try {
      return new URL(candidate).origin;
    } catch {
      // intentional-fallback: non-standard base URL falls back to raw trimmed origin string
      return candidate;
    }
  }
  if (candidate && candidate.length > 0) return candidate;
  if (typeof window !== "undefined" && window.location?.origin) return window.location.origin;
  return "http://localhost";
}

function resolveTokenHashPrefix(token: string | null | undefined): string | undefined {
  const clean = token?.trim();
  return clean ? sha256Hex(clean).slice(0, 16) : undefined;
}

function resolveStoredTokenForIdentity(
  options: { readonly token?: string | null | undefined } | undefined,
  connToken: string | undefined,
): string | null | undefined {
  if (options?.token !== undefined) return options.token;
  if (connToken !== undefined) return connToken;
  if (typeof window !== "undefined") {
    return readStorageString(window.localStorage, TOKEN_STORAGE_KEY);
  }
  return null;
}

function resolveAccountIdForIdentity(
  whoami: CachedSessionSnapshot["whoami"] | null,
  tokHash: string | undefined,
  principalHint: string | null,
): string {
  if (whoami?.userId) return whoami.userId;
  if (whoami?.tokenId) return whoami.tokenId;
  if (tokHash) return `tok:${tokHash}`;
  if (principalHint) return `cookie:${principalHint}`;
  return "local-session";
}

function resolveSessionIdForIdentity(
  whoami: CachedSessionSnapshot["whoami"] | null,
  tokHash: string | undefined,
  principalHint: string | null,
  accountId: string,
): string {
  if (tokHash) return `tok:${tokHash}`;
  if (whoami?.tokenId) return `token:${whoami.tokenId}`;
  if (principalHint) return `cookie:${principalHint}`;
  return `acct:${accountId}`;
}

function resolveOwnerKeyForIdentity(
  snapshot: CachedSessionSnapshot | null,
  tokHash: string | undefined,
  principalHint: string | null,
  workspaceId: string | undefined,
  accountId: string,
): string {
  if (tokHash) return `tok:${tokHash}`;
  if (principalHint) return `cookie:${principalHint}`;
  if (workspaceId && snapshot?.authBinding?.mode === "local-auto") return `local:${workspaceId}`;
  return accountId;
}

export function resolveCurrentWebSessionIdentity(options?: {
  readonly client?: InkadeClient | undefined;
  readonly whoami?: CachedSessionSnapshot["whoami"] | null | undefined;
  readonly snapshot?: CachedSessionSnapshot | null | undefined;
  readonly token?: string | null | undefined;
  readonly baseUrl?: string | undefined;
}): SessionIdentity {
  const conn = options?.client?.getConnectionConfig();
  const baseUrl = options?.baseUrl ?? conn?.baseUrl;
  const endpoint = normalizeEndpoint(baseUrl);
  const snapshot = options?.snapshot ?? readCachedSessionSnapshot(baseUrl);
  const whoami = options?.whoami ?? snapshot?.whoami ?? null;
  const storedToken = resolveStoredTokenForIdentity(options, conn?.token);
  const tokHash = resolveTokenHashPrefix(storedToken);
  const cookieHint = readBrowserCookieValue(SESSION_HINT_COOKIE_NAME);
  const principalHint =
    snapshot?.authBinding?.mode === "cookie" && snapshot.authBinding.principalHint
      ? snapshot.authBinding.principalHint
      : cookieHint;
  const workspaceId =
    whoami?.workspaceId ??
    conn?.workspaceId ??
    (typeof window !== "undefined"
      ? readStorageString(window.localStorage, ACTIVE_WORKSPACE_ID_KEY) ?? undefined
      : undefined);

  const accountId = resolveAccountIdForIdentity(whoami, tokHash, principalHint);
  const sessionId = resolveSessionIdForIdentity(whoami, tokHash, principalHint, accountId);
  const ownerKey = resolveOwnerKeyForIdentity(snapshot, tokHash, principalHint, workspaceId, accountId);

  return {
    endpoint,
    accountId,
    sessionId,
    ...(workspaceId ? { workspaceId } : {}),
    ownerKey,
  };
}

function isolatedDraftsStorageKey(ownerKey: string): string {
  return `${ISOLATED_OWNER_DRAFTS_PREFIX}${encodeURIComponent(ownerKey)}`;
}

export function isolateWebOwnerPersonalDrafts(input: IsolateOwnerDraftsInput): void {
  if (typeof window === "undefined" || input.drafts.length === 0) return;
  const storage = window.localStorage;
  mergeIsolatedDraftsPreservingCorruptRaw({
    key: isolatedDraftsStorageKey(input.ownerKey),
    ownerKey: input.ownerKey,
    incoming: input.drafts,
    readRaw: (key) => readStorageRaw(storage, key),
    writeRaw: (key, value) => {
      storage.setItem(key, value);
    },
  });
}

export function inspectWebOwnerIsolatedDrafts(
  ownerKey: string,
): WebIsolatedOwnerDraftsInspection {
  if (typeof window === "undefined" || !ownerKey) {
    return { status: "missing", drafts: [], diagnostics: [] };
  }
  const key = isolatedDraftsStorageKey(ownerKey);
  const parsedRes = parseStorageRawJson(window.localStorage, key, "isolated owner drafts");
  if (parsedRes.status === "missing") {
    return { status: "missing", drafts: [], diagnostics: [] };
  }
  if (parsedRes.status === "corrupt") {
    console.warn("[web-session-fence] corrupt isolated owner drafts retained", {
      key,
      reason: parsedRes.diagnostic.reason,
      detail: parsedRes.diagnostic.detail,
    });
    return { status: "corrupt", drafts: [], diagnostics: [parsedRes.diagnostic] };
  }
  if (!Array.isArray(parsedRes.value)) {
    const diagnostic: WebCorruptStorageDiagnostic = {
      key,
      reason: "invalid_shape",
      detail: "isolated owner drafts: expected JSON array",
      raw: parsedRes.raw,
    };
    console.warn("[web-session-fence] corrupt isolated owner drafts retained", {
      key,
      reason: diagnostic.reason,
      detail: diagnostic.detail,
    });
    return { status: "corrupt", drafts: [], diagnostics: [diagnostic] };
  }
  const drafts: IsolatedOwnerDraft[] = [];
  const diagnostics: WebCorruptStorageDiagnostic[] = [];
  parsedRes.value.forEach((item, index) => {
    const entry = parseIsolatedOwnerDraftItem(
      item,
      ownerKey,
      key,
      index,
      "isolated owner drafts",
      parsedRes.raw,
    );
    if (entry.ok) {
      drafts.push(entry.draft);
    } else {
      diagnostics.push(entry.diagnostic);
    }
  });
  if (diagnostics.length > 0) {
    console.warn("[web-session-fence] corrupt isolated owner draft entries retained", {
      key,
      count: diagnostics.length,
    });
  }
  let status: WebIsolatedOwnerDraftsInspection["status"] = "corrupt";
  if (diagnostics.length === 0) {
    status = "ok";
  } else if (drafts.length > 0) {
    status = "partial_corrupt";
  }
  return {
    status,
    drafts,
    diagnostics,
  };
}

export function readWebOwnerIsolatedDrafts(ownerKey: string): IsolatedOwnerDraft[] {
  return inspectWebOwnerIsolatedDrafts(ownerKey).drafts;
}

/**
 * Atomically quarantines every shared-key draft/conflict/queue entry under the previous identity's
 * owner key before the shared keys are wiped for an account switch. Fails closed if read-back
 * verification cannot confirm the quarantined copy exists.
 */
export function quarantineWebIdentitySwitchSharedDrafts(
  identity: SessionIdentity,
): { readonly quarantinedDraftCount: number } {
  if (typeof window === "undefined") return { quarantinedDraftCount: 0 };
  const fallbackOwnerKey = identity.ownerKey.trim();
  const candidates = collectWebRevocationDraftCandidates(identity);
  const isolatedAt = new Date().toISOString();
  const draftsByOwner = new Map<string, IsolatedOwnerDraft[]>();
  for (const candidate of candidates) {
    if (candidate.containsCredentials === true || candidate.containsAttachments === true) {
      continue;
    }
    if (!candidate.contentMarkdown.trim() && !candidate.title.trim()) continue;
    const ownerKey = candidate.ownerKey.trim() || fallbackOwnerKey;
    if (!ownerKey) {
      throw new Error("Cannot quarantine identity-switch drafts without an owner key");
    }
    const list = draftsByOwner.get(ownerKey) ?? [];
    list.push({
      id: `switch:${candidate.id}`,
      ownerKey,
      title: candidate.title || candidate.id,
      contentMarkdown: candidate.contentMarkdown,
      updatedAt: candidate.updatedAt,
      isolatedAt,
      ...(candidate.spaceId !== undefined ? { spaceId: candidate.spaceId } : {}),
    });
    draftsByOwner.set(ownerKey, list);
  }
  let total = 0;
  for (const [ownerKey, drafts] of draftsByOwner) {
    isolateWebOwnerPersonalDrafts({
      ownerKey,
      generation: 0,
      drafts,
    });
    const persisted = readWebOwnerIsolatedDrafts(ownerKey);
    const persistedIds = new Set(
      persisted.filter((draft) => draft.ownerKey === ownerKey).map((draft) => draft.id),
    );
    const missing = drafts.filter((draft) => !persistedIds.has(draft.id));
    if (missing.length > 0) {
      throw new Error(
        `Failed to verify quarantined drafts for identity switch (${missing.length} missing)`,
      );
    }
    total += drafts.length;
  }
  return { quarantinedDraftCount: total };
}

function isolatedEscapeBundleStorageKey(ownerKey: string): string {
  return `${ISOLATED_OWNER_ESCAPE_BUNDLE_PREFIX}${encodeURIComponent(ownerKey)}`;
}

export function writeWebOwnerEscapeBundle(input: IsolatedOwnerEscapeBundle): void {
  if (typeof window === "undefined" || !input.ownerKey) return;
  const written = writeStorageJson(
    window.localStorage,
    isolatedEscapeBundleStorageKey(input.ownerKey),
    input,
  );
  if (!written) {
    throw new Error(`Failed persisting isolated escape bundle for owner "${input.ownerKey}"`);
  }
}

export function inspectWebOwnerEscapeBundle(
  ownerKey: string,
): WebOwnerEscapeBundleInspection {
  if (typeof window === "undefined" || !ownerKey) {
    return { status: "missing", bundle: null, diagnostics: [] };
  }
  const key = isolatedEscapeBundleStorageKey(ownerKey);
  const parsedRes = parseStorageRawJson(window.localStorage, key, "isolated owner escape bundle");
  if (parsedRes.status === "missing") {
    return { status: "missing", bundle: null, diagnostics: [] };
  }
  if (parsedRes.status === "corrupt") {
    console.warn("[web-session-fence] corrupt isolated escape bundle retained", {
      key,
      reason: parsedRes.diagnostic.reason,
      detail: parsedRes.diagnostic.detail,
    });
    return { status: "corrupt", bundle: null, diagnostics: [parsedRes.diagnostic] };
  }
  if (!isPlainRecordPure(parsedRes.value) || parsedRes.value.ownerKey !== ownerKey) {
    const diagnostic: WebCorruptStorageDiagnostic = {
      key,
      reason: isPlainRecordPure(parsedRes.value) ? "invalid_field" : "invalid_shape",
      detail: isPlainRecordPure(parsedRes.value)
        ? "isolated owner escape bundle: ownerKey mismatch"
        : "isolated owner escape bundle: expected JSON object",
      raw: parsedRes.raw,
    };
    console.warn("[web-session-fence] corrupt isolated escape bundle retained", {
      key,
      reason: diagnostic.reason,
      detail: diagnostic.detail,
    });
    return { status: "corrupt", bundle: null, diagnostics: [diagnostic] };
  }
  const rec = parsedRes.value;
  const diagnostics: WebCorruptStorageDiagnostic[] = [];
  const serverReplicaDrafts: IsolatedOwnerDraft[] = [];
  if (Array.isArray(rec.serverReplicaDrafts)) {
    rec.serverReplicaDrafts.forEach((draft, index) => {
      const entry = parseIsolatedOwnerDraftItem(
        draft,
        ownerKey,
        key,
        index,
        "isolated owner escape bundle.serverReplicaDrafts",
        parsedRes.raw,
      );
      if (entry.ok) {
        serverReplicaDrafts.push(entry.draft);
      } else {
        diagnostics.push(entry.diagnostic);
      }
    });
  } else if (rec.serverReplicaDrafts !== undefined) {
    diagnostics.push({
      key,
      reason: "invalid_field",
      detail: "isolated owner escape bundle: serverReplicaDrafts must be an array",
      raw: parsedRes.raw,
    });
  }
  if (diagnostics.length > 0) {
    console.warn("[web-session-fence] corrupt isolated escape bundle entries retained", {
      key,
      count: diagnostics.length,
    });
  }
  return {
    status: diagnostics.length === 0 ? "ok" : "partial_corrupt",
    bundle: {
      ownerKey,
      generation: typeof rec.generation === "number" && Number.isFinite(rec.generation)
        ? rec.generation
        : 0,
      capturedAt:
        typeof rec.capturedAt === "string" ? rec.capturedAt : new Date().toISOString(),
      namespaces: Array.isArray(rec.namespaces)
        ? (rec.namespaces as IsolatedOwnerEscapeBundle["namespaces"])
        : [],
      serverReplicaDrafts,
    },
    diagnostics,
  };
}

export function readWebOwnerEscapeBundle(
  ownerKey: string,
): IsolatedOwnerEscapeBundle | null {
  return inspectWebOwnerEscapeBundle(ownerKey).bundle;
}

function doesBrowserStorageMatchIdentity(revokedIdentity: SessionIdentity): boolean {
  if (typeof window === "undefined") return false;

  const currentBearer = readStorageString(window.localStorage, TOKEN_STORAGE_KEY);
  const currentTokHash = resolveTokenHashPrefix(currentBearer);
  const revokedTokSession = revokedIdentity.sessionId.startsWith("tok:")
    ? revokedIdentity.sessionId
    : null;

  // Never erase credentials or user-scoped drafts belonging to a newer concurrent session.
  if (revokedTokSession !== null) {
    if (currentBearer !== null) {
      return currentTokHash !== undefined && `tok:${currentTokHash}` === revokedTokSession;
    }
    const currentIdentity = resolveCurrentWebSessionIdentity({
      baseUrl: revokedIdentity.endpoint,
    });
    return (
      currentIdentity.accountId === "local-session" ||
      currentIdentity.accountId === revokedIdentity.accountId ||
      currentIdentity.sessionId === revokedIdentity.sessionId ||
      currentIdentity.ownerKey === revokedIdentity.ownerKey
    );
  }

  if (currentBearer !== null) {
    return false;
  }
  const currentIdentity = resolveCurrentWebSessionIdentity({
    baseUrl: revokedIdentity.endpoint,
    token: null,
  });
  return (
    currentIdentity.accountId === "local-session" ||
    currentIdentity.accountId === revokedIdentity.accountId ||
    currentIdentity.sessionId === revokedIdentity.sessionId ||
    currentIdentity.ownerKey === revokedIdentity.ownerKey
  );
}

export function clearWebRevokedCredentialsAndDraftCaches(revokedIdentity: SessionIdentity): void {
  if (typeof window === "undefined") return;
  if (!doesBrowserStorageMatchIdentity(revokedIdentity)) return;

  clearUserScopedLocalStorage();
  const currentBearer = readStorageString(window.localStorage, TOKEN_STORAGE_KEY);
  const currentTokHash = resolveTokenHashPrefix(currentBearer);
  if (
    revokedIdentity.sessionId.startsWith("tok:") &&
    currentTokHash !== undefined &&
    `tok:${currentTokHash}` === revokedIdentity.sessionId
  ) {
    removeStorageKey(window.localStorage, TOKEN_STORAGE_KEY);
  }
  removeStorageKey(window.localStorage, ACTIVE_WORKSPACE_ID_KEY);
  removeStorageKey(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY);
  removeStorageKey(window.localStorage, DESKTOP_SPACE_ID_KEY);
  removeStorageKey(window.sessionStorage, EMBED_SESSION_TOKEN_KEY);
  removeStorageKey(window.sessionStorage, EMBED_SESSION_ID_KEY);
  clearCachedSessionSnapshot(revokedIdentity.endpoint);
  clearAllCachedSessionSnapshots();
  clearSessionHintCookie();
  if (typeof document !== "undefined") {
    try {
      document.cookie = `${WORKSPACE_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`;
    } catch {
      // intentional-fallback: restricted environments disallow cookie mutation
    }
  }
}

function countCorruptOfflineCreateQueues(): number {
  if (typeof window === "undefined") return 0;
  let corruptCount = 0;
  try {
    const storage = window.localStorage;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(OFFLINE_CREATE_QUEUE_PREFIX)) continue;
      const raw = readStorageRaw(storage, key);
      if (!raw) continue;
      const parsed = readStorageJson(storage, key);
      if (!Array.isArray(parsed)) corruptCount += 1;
    }
  } catch (error) {
    console.warn("[web-session-fence] unable to inspect offline create queue", error);
    return 1;
  }
  return corruptCount;
}

export function countSupplementalWebDrafts(): {
  readonly localDrafts: number;
  readonly createQueueItems: number;
} {
  const risk = inspectLocalDraftRisk();
  const createQueueItems =
    listAllPendingNewDocOfflineQueueItems().length + countCorruptOfflineCreateQueues();
  let qcQueued = 0;
  if (typeof window !== "undefined") {
    try {
      const storage = window.localStorage;
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (!key || !key.startsWith(QC_OFFLINE_QUEUE_PREFIX)) continue;
        const raw = readStorageRaw(storage, key);
        if (!raw) continue;
        const parsed = readStorageJson(storage, key);
        qcQueued += Array.isArray(parsed) ? parsed.length : 1;
      }
    } catch (error) {
      console.warn("[web-session-fence] failed inspecting qc queue", error);
      qcQueued += 1;
    }
  }
  return {
    localDrafts: risk.drafts + qcQueued,
    createQueueItems,
  };
}

export function deliverWebBackupZip(bytes: Uint8Array, filename: string): void {
  triggerBrowserDownload(bytes, filename, "application/zip");
}

export function assertWebFenceAllowsWrite(args: {
  readonly writerGeneration: number;
  readonly namespace: string;
  readonly embed: boolean;
  readonly storage?: KeyValueStorageLike | undefined;
  readonly assertControllerAllowed?: ((writerGen: number, ns: string) => void) | undefined;
}): void {
  if (args.embed) {
    args.assertControllerAllowed?.(args.writerGeneration, args.namespace);
    return;
  }
  const coord = probeSharedCoordination(args.storage);
  if (!coord.available) {
    throw new SharedFenceWriteBlockedError(
      coord.error ?? "Shared storage/coordination unavailable: refusing shared write",
    );
  }
  const inspection = inspectPersistedGenerationFenceSync(args.storage);
  if (inspection.status === "corrupt") {
    throw new SharedFenceWriteBlockedError(
      `Shared writes blocked: persisted generation fence is corrupt (${inspection.reason}): ${inspection.detail}`,
    );
  }
  if (inspection.status === "ok") {
    const fence = inspection.fence;
    if (fence.generation > args.writerGeneration) {
      throw new StaleSessionGenerationError(fence.generation, args.writerGeneration);
    }
    const blockedByRetry =
      fence.retryPending && (fence.reason !== "identity_switch" || fence.quarantinedNamespaces.length === 0);
    if (blockedByRetry || fence.quarantinedNamespaces.includes(args.namespace)) {
      throw new SharedFenceWriteBlockedError(
        `Shared writes blocked: namespace "${args.namespace}" is quarantined pending cleanup`,
      );
    }
  }
  args.assertControllerAllowed?.(args.writerGeneration, args.namespace);
}
