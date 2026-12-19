import { ignoreExpectedError, isPlainRecord, sha256Hex } from "@inkade/core";
import {
  SharedFenceWriteBlockedError,
  StaleSessionGenerationError,
  type ArchiveCodec,
  type IsolateOwnerDraftsInput,
  type IsolatedOwnerDraft,
  type IsolatedOwnerEscapeBundle,
  type PersistedGenerationFence,
  type SessionExitAuditReason,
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
  QC_OFFLINE_QUEUE_PREFIX,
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

export function clearHeadlessMemoryFence(): void {
  headlessMemoryFence = null;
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

const VALID_AUDIT_REASONS: ReadonlySet<string> = new Set([
  "token_revoked",
  "session_revoked",
  "permission_revoked",
  "user_confirmed",
  "identity_switch",
]);

function parsePersistedFenceRaw(raw: string | null): PersistedGenerationFence | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn("[web-session-fence] corrupt generation fence JSON", error);
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  if (
    typeof parsed.generation !== "number" ||
    !Number.isFinite(parsed.generation) ||
    typeof parsed.endpoint !== "string" ||
    typeof parsed.accountId !== "string" ||
    typeof parsed.sessionId !== "string" ||
    typeof parsed.ownerKey !== "string"
  ) {
    return null;
  }
  const reasonRaw = typeof parsed.reason === "string" && VALID_AUDIT_REASONS.has(parsed.reason)
    ? (parsed.reason as SessionExitAuditReason)
    : "token_revoked";
  const quarantinedNamespaces = Array.isArray(parsed.quarantinedNamespaces)
    ? parsed.quarantinedNamespaces.filter((ns): ns is string => typeof ns === "string" && ns.length > 0)
    : [];
  return {
    generation: parsed.generation,
    endpoint: parsed.endpoint,
    accountId: parsed.accountId,
    sessionId: parsed.sessionId,
    ownerKey: parsed.ownerKey,
    reason: reasonRaw,
    retryPending: parsed.retryPending === true,
    quarantinedNamespaces,
    fencedAt: typeof parsed.fencedAt === "string" ? parsed.fencedAt : new Date().toISOString(),
    ...(typeof parsed.localError === "string" ? { localError: parsed.localError } : {}),
  };
}

export function readPersistedGenerationFenceSync(
  override?: KeyValueStorageLike,
): PersistedGenerationFence | null {
  if (!override && typeof window === "undefined") {
    return headlessMemoryFence;
  }
  const storage = getBrowserLocalStorage(override);
  if (!storage) return null;
  try {
    return parsePersistedFenceRaw(storage.getItem(GENERATION_FENCE_STORAGE_KEY));
  } catch (error) {
    console.warn("[web-session-fence] failed reading generation fence", error);
    return null;
  }
}

export function persistGenerationFenceStrict(
  fence: PersistedGenerationFence,
  override?: KeyValueStorageLike,
): void {
  if (!override && typeof window === "undefined") {
    headlessMemoryFence = fence;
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
  const encoded = JSON.stringify(fence);
  storage.setItem(GENERATION_FENCE_STORAGE_KEY, encoded);
  const confirmed = parsePersistedFenceRaw(storage.getItem(GENERATION_FENCE_STORAGE_KEY));
  if (!confirmed || confirmed.generation < fence.generation) {
    throw new SharedFenceWriteBlockedError("Failed to verify persisted session generation fence");
  }
}

interface FenceBroadcastPayload {
  readonly type: "fence_advance" | "fence_ack";
  readonly generation: number;
}

function parseBroadcastPayload(data: unknown): FenceBroadcastPayload | null {
  if (!isPlainRecord(data)) return null;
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
      const parsed = parsePersistedFenceRaw(event.newValue);
      if (parsed) {
        void Promise.resolve(onRemoteGeneration(parsed.generation)).catch((error: unknown) => {
          console.warn("[web-session-fence] storage event remote generation sync failed", error);
        });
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
  const toRemove: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || key === GENERATION_FENCE_STORAGE_KEY) continue;
    if (key.includes(needle) && key.startsWith("inkade:sync:")) {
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
  const storedToken =
    options?.token !== undefined
      ? options.token
      : conn?.token ??
        (typeof window !== "undefined"
          ? readStorageString(window.localStorage, TOKEN_STORAGE_KEY)
          : null);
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

  const accountId =
    whoami?.userId ??
    whoami?.tokenId ??
    (tokHash ? `tok:${tokHash}` : principalHint ? `cookie:${principalHint}` : "local-session");

  const sessionId = tokHash
    ? `tok:${tokHash}`
    : whoami?.tokenId
      ? `token:${whoami.tokenId}`
      : principalHint
        ? `cookie:${principalHint}`
        : `acct:${accountId}`;

  const ownerKey = tokHash
    ? `tok:${tokHash}`
    : principalHint
      ? `cookie:${principalHint}`
      : workspaceId && snapshot?.authBinding?.mode === "local-auto"
        ? `local:${workspaceId}`
        : accountId;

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
  const key = isolatedDraftsStorageKey(input.ownerKey);
  const existing = readWebOwnerIsolatedDrafts(input.ownerKey);
  const byId = new Map<string, IsolatedOwnerDraft>(existing.map((d) => [d.id, d]));
  for (const draft of input.drafts) {
    if (draft.ownerKey !== input.ownerKey) continue;
    byId.set(draft.id, draft);
  }
  writeStorageJson(window.localStorage, key, [...byId.values()]);
}

export function readWebOwnerIsolatedDrafts(ownerKey: string): IsolatedOwnerDraft[] {
  if (typeof window === "undefined" || !ownerKey) return [];
  const parsed = readStorageJson<unknown>(window.localStorage, isolatedDraftsStorageKey(ownerKey));
  if (!Array.isArray(parsed)) return [];
  const out: IsolatedOwnerDraft[] = [];
  for (const item of parsed) {
    if (!isPlainRecord(item)) continue;
    if (
      typeof item.id === "string" &&
      item.ownerKey === ownerKey &&
      typeof item.title === "string" &&
      typeof item.contentMarkdown === "string"
    ) {
      out.push({
        id: item.id,
        ownerKey: item.ownerKey,
        title: item.title,
        contentMarkdown: item.contentMarkdown,
        updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString(),
        isolatedAt: typeof item.isolatedAt === "string" ? item.isolatedAt : new Date().toISOString(),
        ...(typeof item.spaceId === "string" ? { spaceId: item.spaceId } : {}),
      });
    }
  }
  return out;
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

export function readWebOwnerEscapeBundle(
  ownerKey: string,
): IsolatedOwnerEscapeBundle | null {
  if (typeof window === "undefined" || !ownerKey) return null;
  const parsed = readStorageJson<Partial<IsolatedOwnerEscapeBundle>>(
    window.localStorage,
    isolatedEscapeBundleStorageKey(ownerKey),
  );
  if (!parsed || typeof parsed !== "object") return null;
  if (parsed.ownerKey !== ownerKey) return null;
  return {
    ownerKey,
    generation: typeof parsed.generation === "number" ? parsed.generation : 0,
    capturedAt:
      typeof parsed.capturedAt === "string" ? parsed.capturedAt : new Date().toISOString(),
    namespaces: Array.isArray(parsed.namespaces) ? parsed.namespaces : [],
    serverReplicaDrafts: Array.isArray(parsed.serverReplicaDrafts)
      ? parsed.serverReplicaDrafts.filter(
          (draft): draft is IsolatedOwnerDraft =>
            isPlainRecord(draft) && draft.ownerKey === ownerKey && typeof draft.id === "string",
        )
      : [],
  };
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
      const parsed = readStorageJson<unknown>(storage, key);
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
        const parsed = readStorageJson<unknown>(storage, key);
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
  const fence = readPersistedGenerationFenceSync(args.storage);
  if (fence) {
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
