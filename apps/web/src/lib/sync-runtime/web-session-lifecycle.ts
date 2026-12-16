import {
  inkadeQueryKeys,
  SessionLifecycleController,
  SessionExitBlockedError,
  SessionExitExportError,
  SharedFenceWriteBlockedError,
  type AuthEventOutcome,
  type AuthLifecycleEvent,
  type IsolatedDraftBackupReceipt,
  type IsolatedOwnerDraft,
  type PlatformSessionAdapter,
  type ResourceDenialScope,
  type SessionExitAuditReason,
  type SessionExitBackupReceipt,
  type SessionExitRiskReport,
  type SessionIdentity,
  type SupplementalEscapeDraft,
  type VoluntaryExitAuthorization,
} from "@inkade/sdk";
import {
  checkAccountSwitchGuard,
  type OutboxEscapeBundle,
  type SyncNamespaceMeta,
} from "@inkade/sync-engine";
import { SyncNamespaceRegistry } from "@inkade/sync-engine/browser";
import type { QueryClient } from "@tanstack/react-query";
import { listAllPendingNewDocOfflineQueueItems } from "../../features/shell/new-doc-offline-queue.ts";
import { sessionConnectivityStore } from "../session-connectivity-store.ts";
import { readCachedSessionSnapshot } from "../session-snapshot.ts";
import { purgeSwAttachmentCache } from "../pwa-update.ts";
import { readStorageJson, readStorageRaw } from "../storage.ts";
import { createWebNamespaceStorage, resetRuntimeDiagnosticsProviders } from "./env-and-namespace.ts";
import { recordSessionExitAudit } from "./session-exit-audit.ts";
import {
  openTemporaryWebSqliteOutbox,
  type TemporaryOutboxHandle,
} from "./sqlite-backend.ts";
import type { ActiveWebSyncRuntimeHandle } from "./types.ts";
import {
  assertWebFenceAllowsWrite,
  broadcastWebGenerationFence,
  clearHeadlessMemoryFence,
  clearWebRevokedCredentialsAndDraftCaches,
  collectWebRevocationDraftCandidates,
  countSupplementalWebDrafts,
  deleteNamespaceStoragePhysicallyWeb,
  deliverWebBackupZip,
  formatSyncLifecycleError,
  isolateWebOwnerPersonalDrafts,
  persistGenerationFenceStrict,
  readPersistedGenerationFenceSync,
  readWebOwnerEscapeBundle,
  readWebOwnerIsolatedDrafts,
  resolveCurrentWebSessionIdentity,
  writeWebOwnerEscapeBundle,
  subscribeWebGenerationFence,
  WEB_ARCHIVE_CODEC,
} from "./web-session-fence.ts";

export interface TrackedRuntimeEntry {
  readonly handle: ActiveWebSyncRuntimeHandle;
  readonly writerGeneration: number;
}

const activeWebSyncRuntimes = new Set<ActiveWebSyncRuntimeHandle>();
const runtimeGenerationMap = new WeakMap<ActiveWebSyncRuntimeHandle, number>();

let activeController: SessionLifecycleController | null = null;
let unsubscribeFence: (() => void) | null = null;
let unsubscribeControllerState: (() => void) | null = null;
let boundWindowRef: unknown = undefined;
let lastInspectionRawError: unknown = null;
let lastSyncRawError: unknown = null;
let activeQueryClientRef: QueryClient | null = null;
let testPurgerOverride: (() => Promise<void>) | null = null;
let activeIdentitySnapshot: SessionIdentity | null = null;
let pendingBootFenceReconcile: Promise<void> | null = null;

async function openDormantWebOutbox(namespace: string): Promise<TemporaryOutboxHandle | null> {
  return openTemporaryWebSqliteOutbox(namespace);
}

export function setWebSessionQueryClient(queryClient: QueryClient | null): void {
  activeQueryClientRef = queryClient;
}

export function registerCustomWebSyncPurgerOverride(purger: (() => Promise<void>) | null): void {
  testPurgerOverride = purger;
}

export function trackActiveWebSyncRuntime(
  handle: ActiveWebSyncRuntimeHandle,
  writerGeneration?: number,
): void {
  activeWebSyncRuntimes.add(handle);
  const controller = ensureWebSessionController();
  runtimeGenerationMap.set(handle, writerGeneration ?? controller.getGeneration());
}

export function untrackActiveWebSyncRuntime(handle: ActiveWebSyncRuntimeHandle): void {
  activeWebSyncRuntimes.delete(handle);
}

export function getActiveWebSyncRuntimeForNamespace(
  namespace: string,
): ActiveWebSyncRuntimeHandle | null {
  for (const handle of activeWebSyncRuntimes) {
    if (handle.namespace === namespace) return handle;
  }
  return null;
}

function getTrackedRuntimeGeneration(handle: ActiveWebSyncRuntimeHandle): number {
  return runtimeGenerationMap.get(handle) ?? ensureWebSessionController().getGeneration();
}

interface SessionPurgeTargets {
  readonly runtimes: readonly ActiveWebSyncRuntimeHandle[];
  readonly namespaces: readonly string[];
}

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

function isSameCoreIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.endpoint === b.endpoint && a.accountId === b.accountId && a.sessionId === b.sessionId;
}

function doesNamespaceMatchIdentity(
  meta: SyncNamespaceMeta,
  identity: SessionIdentity,
  allowColdLastActiveFallback: boolean,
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

function collectNamespacesForIdentity(identity: SessionIdentity): readonly string[] {
  const namespaces = new Set<string>();
  const metaByNamespace = new Map<string, SyncNamespaceMeta>();
  let lastActive: SyncNamespaceMeta | null = null;
  try {
    const storage = createWebNamespaceStorage();
    const registry = new SyncNamespaceRegistry({ storage });
    for (const meta of registry.listKnownNamespaces()) {
      metaByNamespace.set(meta.namespace, meta);
      if (doesNamespaceMatchIdentity(meta, identity, false)) {
        namespaces.add(meta.namespace);
      }
    }
    lastActive = registry.getLastActiveNamespace();
    if (lastActive) {
      metaByNamespace.set(lastActive.namespace, lastActive);
      if (doesNamespaceMatchIdentity(lastActive, identity, true)) {
        namespaces.add(lastActive.namespace);
      }
    }
  } catch (error) {
    console.warn("[web-session-lifecycle] failed reading SyncNamespaceRegistry", error);
  }
  for (const handle of activeWebSyncRuntimes) {
    const meta = metaByNamespace.get(handle.namespace);
    if (meta) {
      if (doesNamespaceMatchIdentity(meta, identity, meta.namespace === lastActive?.namespace)) {
        namespaces.add(handle.namespace);
      }
    } else if (!activeIdentitySnapshot || isSameCoreIdentity(activeIdentitySnapshot, identity)) {
      namespaces.add(handle.namespace);
    }
  }
  const fence = readPersistedGenerationFenceSync();
  if (
    fence &&
    (!fence.accountId ||
      (fence.endpoint === identity.endpoint &&
        fence.accountId === identity.accountId &&
        (!fence.sessionId || fence.sessionId === identity.sessionId)))
  ) {
    for (const qNs of fence.quarantinedNamespaces) {
      const meta = metaByNamespace.get(qNs);
      if (!meta || doesNamespaceMatchIdentity(meta, identity, meta.namespace === lastActive?.namespace)) {
        namespaces.add(qNs);
      }
    }
  }
  if (namespaces.size === 0 && !activeIdentitySnapshot && identity.accountId === "local-session") {
    for (const ns of collectSessionPurgeTargets().namespaces) {
      namespaces.add(ns);
    }
  }
  return [...namespaces];
}

function collectSessionPurgeTargets(): SessionPurgeTargets {
  const runtimes = [...activeWebSyncRuntimes];
  const namespaces = new Set<string>();
  for (const handle of runtimes) namespaces.add(handle.namespace);
  try {
    const storage = createWebNamespaceStorage();
    const registry = new SyncNamespaceRegistry({ storage });
    for (const meta of registry.listKnownNamespaces()) namespaces.add(meta.namespace);
    const lastActive = registry.getLastActiveNamespace();
    if (lastActive) namespaces.add(lastActive.namespace);
  } catch (error) {
    console.warn("[web-session-lifecycle] failed reading SyncNamespaceRegistry", error);
  }
  const fence = readPersistedGenerationFenceSync();
  if (fence) {
    for (const qNs of fence.quarantinedNamespaces) namespaces.add(qNs);
  }
  return { runtimes, namespaces: [...namespaces] };
}

function collectSupplementalEscapeDrafts(): SupplementalEscapeDraft[] {
  if (typeof window === "undefined") return [];
  const drafts: SupplementalEscapeDraft[] = [];
  const seen = new Set<string>();
  for (const entry of listAllPendingNewDocOfflineQueueItems()) {
    seen.add(`queue:${entry.draftKey}`);
    drafts.push({
      id: `queue:${entry.draftKey}`,
      title: entry.item.input.title ?? entry.draftKey,
      contentMarkdown: entry.item.input.contentMarkdown ?? "",
      updatedAt: entry.item.queuedAt,
    });
  }
  try {
    const storage = window.localStorage;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith("inkade:new-doc-draft:v1:")) continue;
      if (readStorageRaw(storage, key) === null) continue;
      const parsed = readStorageJson<Record<string, unknown>>(storage, key);
      if (!parsed || typeof parsed !== "object") continue;
      const draftKey = key.slice(key.lastIndexOf(":") + 1);
      if (seen.has(`queue:${draftKey}`)) continue;
      const title = typeof parsed.title === "string" ? parsed.title : draftKey;
      const md = typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "";
      if (!title.trim() && !md.trim()) continue;
      drafts.push({
        id: `draft:${draftKey}`,
        title,
        contentMarkdown: md,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      });
    }
  } catch (error) {
    console.warn("[web-session-lifecycle] failed reading supplemental drafts", error);
  }
  return drafts;
}

async function closeTemporaryOutboxQuietly(
  temp: TemporaryOutboxHandle,
  namespace: string,
): Promise<void> {
  try {
    await temp.close();
  } catch (error) {
    console.warn(`[web-session-lifecycle] failed closing temporary outbox for ${namespace}`, error);
  }
}

async function runFreezeRuntimes(runtimes: readonly ActiveWebSyncRuntimeHandle[]): Promise<void> {
  const failures: unknown[] = [];
  await Promise.all(
    runtimes.map(async (handle) => {
      try {
        await handle.freezeForSessionExit();
      } catch (error) {
        failures.push(error);
        console.warn(`[web-session-lifecycle] freezeForSessionExit failed for ${handle.namespace}`, error);
      }
    }),
  );
  if (failures.length > 0) {
    throw failures[0] instanceof Error ? failures[0] : new Error(String(failures[0]));
  }
}

async function runReleaseRuntimes(runtimes: readonly ActiveWebSyncRuntimeHandle[]): Promise<void> {
  const failures: unknown[] = [];
  await Promise.all(
    runtimes.map(async (handle) => {
      try {
        await handle.resumeAfterSessionExitGuard();
      } catch (error) {
        failures.push(error);
        console.warn(`[web-session-lifecycle] resumeAfterSessionExitGuard failed for ${handle.namespace}`, error);
      }
    }),
  );
  if (failures.length > 0) {
    throw failures[0] instanceof Error ? failures[0] : new Error(String(failures[0]));
  }
}

async function inspectSingleNamespace(
  namespace: string,
  handle: ActiveWebSyncRuntimeHandle | undefined,
): Promise<{
  readonly namespace: string;
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
}> {
  let guard = null;
  if (handle) {
    guard = await checkAccountSwitchGuard(handle.outboxStore);
  } else {
    const temp = await openDormantWebOutbox(namespace);
    if (temp) {
      try {
        guard = await checkAccountSwitchGuard(temp.outboxStore);
      } finally {
        await closeTemporaryOutboxQuietly(temp, namespace);
      }
    }
  }
  if (!guard) {
    return {
      namespace,
      pending: 0,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    };
  }
  return {
    namespace,
    pending: guard.pendingCount,
    conflicts: guard.conflictCount,
    deadLetters: guard.deadLetterCount,
    attachments: guard.pendingBlobCount,
    mergeReviews: guard.mergeReviewCount,
  };
}

function createWebPlatformSessionAdapter(): PlatformSessionAdapter {
  const createRegistry = (): SyncNamespaceRegistry | null => {
    try {
      return new SyncNamespaceRegistry({ storage: createWebNamespaceStorage() });
    } catch (error) {
      console.warn("[web-session-lifecycle] SyncNamespaceRegistry unavailable", error);
      return null;
    }
  };

  return {
    archiveCodec: WEB_ARCHIVE_CODEC,
    peerAckTimeoutMs: 250,
    listNamespaces: () => collectSessionPurgeTargets().namespaces,
    listNamespacesForIdentity: (identity) => collectNamespacesForIdentity(identity),
    freezeWrites: async () => {
      await runFreezeRuntimes(collectSessionPurgeTargets().runtimes);
    },
    releaseWrites: async () => {
      await runReleaseRuntimes(collectSessionPurgeTargets().runtimes);
    },
    flushAllDrafts: async () => {
      await Promise.all(
        collectSessionPurgeTargets().runtimes.map((handle) => handle.flushLocalDraftsNow()),
      );
    },
    inspectNamespace: async (namespace) => {
      const { runtimes } = collectSessionPurgeTargets();
      const handle = runtimes.find((item) => item.namespace === namespace);
      try {
        return await inspectSingleNamespace(namespace, handle);
      } catch (error) {
        lastInspectionRawError = error;
        throw error;
      }
    },
    inspectSupplementalDraftsAndCreateQueues: () => Promise.resolve(countSupplementalWebDrafts()),
    syncActive: async () => {
      const { runtimes } = collectSessionPurgeTargets();
      await Promise.all(runtimes.map((handle) => handle.flushLocalDraftsNow()));
      try {
        await Promise.all(runtimes.map((handle) => handle.syncNow()));
      } catch (error) {
        lastSyncRawError = error;
        throw error;
      }
    },
    exportEscapeBundle: async (namespace): Promise<OutboxEscapeBundle> => {
      const handle = collectSessionPurgeTargets().runtimes.find(
        (item) => item.namespace === namespace,
      );
      if (handle) return handle.exportEscapeBundle();
      const temp = await openDormantWebOutbox(namespace);
      if (!temp) {
        throw new Error(`No outbox store available for namespace "${namespace}"`);
      }
      try {
        return await temp.outboxStore.exportEscapeBundle();
      } finally {
        await closeTemporaryOutboxQuietly(temp, namespace);
      }
    },
    exportSupplementalEscapeDrafts: () => Promise.resolve(collectSupplementalEscapeDrafts()),
    deliverBackup: (bytes, filename) => {
      deliverWebBackupZip(bytes, filename);
    },
    revokeRemoteSession: () => Promise.resolve({ status: "skipped" as const }),
    clearCredentialsAndCaches: (identity) => {
      clearWebRevokedCredentialsAndDraftCaches(identity);
    },
    deleteNamespaceStoragePhysically: async (namespace) => {
      const matchingHandles = [...activeWebSyncRuntimes].filter(
        (item) => item.namespace === namespace,
      );
      for (const handle of matchingHandles) {
        activeWebSyncRuntimes.delete(handle);
      }
      const registry = createRegistry();
      await deleteNamespaceStoragePhysicallyWeb({
        namespace,
        sessionGeneration: activeController?.getGeneration() ?? 1,
        disposeMountedRuntime:
          matchingHandles.length > 0
            ? async () => {
                for (const handle of matchingHandles) {
                  await handle.purgeAndDispose();
                }
              }
            : undefined,
        registry,
      });
    },
    persistGenerationFence: (fence) => {
      persistGenerationFenceStrict(fence);
      return Promise.resolve();
    },
    readPersistedGenerationFence: () => Promise.resolve(readPersistedGenerationFenceSync()),
    broadcastGenerationFence: async (generation) => {
      await broadcastWebGenerationFence(generation);
    },
    collectRevocationDraftCandidates: (identity) =>
      Promise.resolve(collectWebRevocationDraftCandidates(identity)),
    isolateOwnerPersonalDrafts: (input) => {
      isolateWebOwnerPersonalDrafts(input);
      return Promise.resolve();
    },
    readOwnerIsolatedDrafts: (ownerKey) => Promise.resolve(readWebOwnerIsolatedDrafts(ownerKey)),
    persistIsolatedOwnerEscapeBundle: (input) => {
      writeWebOwnerEscapeBundle(input);
      const persisted = readWebOwnerEscapeBundle(input.ownerKey);
      if (!persisted) {
        throw new Error("Isolated escape bundle failed persistence read-back verification");
      }
      return Promise.resolve();
    },
    readIsolatedOwnerEscapeBundle: (ownerKey) =>
      Promise.resolve(readWebOwnerEscapeBundle(ownerKey)),
    pauseTransport: () => {
      // Transport / fallback polling is paused by SyncEngine (`paused_session_expired`) or
      // offline connectivity guard without stopping engines permanently or clearing local stores.
    },
    abortResourceOperation: (_scope: ResourceDenialScope) => {
      // Resource denial only aborts the denied resource scope without freezing or wiping identity stores.
    },
    reconcileScopeAccess: async (scope: ResourceDenialScope) => {
      if (!activeQueryClientRef) return;
      if (scope.resourceType === "document" && scope.resourceId) {
        await activeQueryClientRef.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      } else {
        await activeQueryClientRef.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      }
    },
    recordClosedSetAudit: (event) => {
      recordSessionExitAudit({
        kind: event.kind,
        ...(event.reason ? { reason: event.reason } : {}),
        counts: event.counts,
      });
    },
  };
}

async function closeStaleRuntimesForGeneration(newGeneration: number): Promise<void> {
  const staleHandles = [...activeWebSyncRuntimes].filter(
    (handle) => getTrackedRuntimeGeneration(handle) < newGeneration,
  );
  await Promise.all(
    staleHandles.map(async (handle) => {
      activeWebSyncRuntimes.delete(handle);
      try {
        await handle.closeForStaleGeneration();
      } catch (error) {
        console.warn(`[web-session-lifecycle] stale runtime close failed for ${handle.namespace}`, error);
      }
    }),
  );
}

function attachLifecycleObservers(controller: SessionLifecycleController): void {
  unsubscribeControllerState?.();
  let hadLifecyclePurgeError = false;
  unsubscribeControllerState = controller.subscribe((snapshot) => {
    if (snapshot.phase === "cleanup_failed" || (snapshot.retryRequired && snapshot.lastError)) {
      hadLifecyclePurgeError = true;
      sessionConnectivityStore.setSyncPurgeError(
        snapshot.lastError ?? "Local sync storage cleanup failed",
      );
      return;
    }
    if (
      (snapshot.phase === "revoked" || (hadLifecyclePurgeError && snapshot.phase === "active")) &&
      !snapshot.retryRequired &&
      !snapshot.lastError
    ) {
      hadLifecyclePurgeError = false;
      sessionConnectivityStore.setSyncPurgeError(null);
    }
  });

  unsubscribeFence?.();
  unsubscribeFence = subscribeWebGenerationFence(async (remoteGen) => {
    if (remoteGen > controller.getGeneration()) {
      await closeStaleRuntimesForGeneration(remoteGen);
      try {
        await controller.reconcilePersistedFence();
      } catch (error: unknown) {
        sessionConnectivityStore.setSyncPurgeError(formatSyncLifecycleError(error));
      }
    }
  });
}

function createFreshController(
  initialIdentity: SessionIdentity | null,
  minGeneration = 1,
): SessionLifecycleController {
  const persisted = readPersistedGenerationFenceSync();
  const initialGeneration = Math.max(minGeneration, persisted?.generation ?? 1);
  const controller = new SessionLifecycleController({
    adapter: createWebPlatformSessionAdapter(),
    initialIdentity,
    initialGeneration,
  });
  attachLifecycleObservers(controller);
  return controller;
}

function reconcileActiveWindowScope(): void {
  const currentWindow: unknown = typeof window !== "undefined" ? window : null;
  if (boundWindowRef !== undefined && boundWindowRef !== currentWindow) {
    resetWebSessionLifecycleForTests();
  }
  boundWindowRef = currentWindow;
}

export function ensureWebSessionController(): SessionLifecycleController {
  reconcileActiveWindowScope();

  if (!activeController) {
    activeController = createFreshController(activeIdentitySnapshot);
    return activeController;
  }

  const snap = activeController.getSnapshot();
  if (
    (snap.phase === "signed_out" || (snap.phase === "revoked" && !snap.retryRequired && snap.quarantinedNamespaces.length === 0))
  ) {
    const nextGen = Math.max(activeController.getGeneration(), readPersistedGenerationFenceSync()?.generation ?? 1);
    activeController = createFreshController(activeIdentitySnapshot, nextGen);
  }
  return activeController;
}

export function syncWebSessionIdentity(identity: SessionIdentity): SessionLifecycleController {
  activeIdentitySnapshot = identity;
  const controller = ensureWebSessionController();
  controller.setActiveIdentity(identity);
  return controller;
}

export function resetWebSessionLifecycleForTests(): void {
  unsubscribeFence?.();
  unsubscribeFence = null;
  unsubscribeControllerState?.();
  unsubscribeControllerState = null;
  activeController = null;
  activeWebSyncRuntimes.clear();
  resetRuntimeDiagnosticsProviders();
  activeIdentitySnapshot = null;
  pendingBootFenceReconcile = null;
  lastInspectionRawError = null;
  lastSyncRawError = null;
  clearHeadlessMemoryFence();
  boundWindowRef = typeof window !== "undefined" ? window : null;
}

async function inspectExitGuardOrThrow(
  controller: SessionLifecycleController,
): Promise<SessionExitRiskReport> {
  lastInspectionRawError = null;
  const report = await controller.beginVoluntaryExit();
  if (report.totals.inspectionErrors > 0) {
    const rawError = lastInspectionRawError;
    lastInspectionRawError = null;
    await controller.cancelVoluntaryExit();
    if (rawError !== null) {
      throw rawError instanceof Error ? rawError : new Error(formatSyncLifecycleError(rawError));
    }
    throw new SessionExitBlockedError(
      report,
      report.inspectionErrorMessages?.[0] ?? "Session exit inspection failed",
    );
  }
  return report;
}

export async function beginWebSessionExitGuard(): Promise<SessionExitRiskReport> {
  return inspectExitGuardOrThrow(ensureWebSessionController());
}

export async function cancelWebSessionExitGuard(): Promise<boolean> {
  if (!activeController) return false;
  return activeController.cancelVoluntaryExit();
}

export async function recheckWebSessionExitRisk(): Promise<SessionExitRiskReport> {
  return inspectExitGuardOrThrow(ensureWebSessionController());
}

export async function syncWebBeforeSessionExit(): Promise<SessionExitRiskReport> {
  const controller = ensureWebSessionController();
  lastSyncRawError = null;
  lastInspectionRawError = null;
  const report = await controller.syncBeforeExit();
  if (lastSyncRawError !== null) {
    const err = lastSyncRawError;
    lastSyncRawError = null;
    throw err instanceof Error ? err : new Error(formatSyncLifecycleError(err));
  }
  if (report.totals.inspectionErrors > 0 && lastInspectionRawError !== null) {
    const err = lastInspectionRawError;
    lastInspectionRawError = null;
    throw err instanceof Error ? err : new Error(formatSyncLifecycleError(err));
  }
  return report;
}

export async function exportWebSessionExitBackup(options?: {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}): Promise<SessionExitBackupReceipt> {
  const controller = ensureWebSessionController();
  try {
    return await controller.exportVerifiedBackup({
      ...(options?.download !== undefined ? { deliver: options.download } : {}),
      ...(options?.filename !== undefined ? { filename: options.filename } : {}),
    });
  } catch (error) {
    if (error instanceof SessionExitExportError) throw error;
    throw new SessionExitExportError("backup export failed before verification", { cause: error });
  }
}

export async function completeWebVoluntaryExit(
  authorization: VoluntaryExitAuthorization,
): Promise<{
  readonly localCleared: boolean;
  readonly retryRequired: boolean;
  readonly localError?: string | undefined;
}> {
  const controller = ensureWebSessionController();
  const result = await controller.completeVoluntaryExit(authorization);
  if (!result.localCleared || result.retryRequired) {
    sessionConnectivityStore.setSyncPurgeError(
      result.localError ?? "Local sync storage cleanup failed",
    );
  } else {
    sessionConnectivityStore.setSyncPurgeError(null);
  }
  return result;
}

export async function purgeWebSessionsFenced(
  reason: SessionExitAuditReason = "token_revoked",
  explicitIdentity?: SessionIdentity,
  expectedGeneration?: number,
): Promise<AuthEventOutcome> {
  reconcileActiveWindowScope();
  let controller = ensureWebSessionController();
  const currentIdentity = controller.getSnapshot().identity;
  const shouldAdoptColdIdentity =
    activeIdentitySnapshot === null &&
    (!currentIdentity || currentIdentity.accountId === "local-session");
  const identity = explicitIdentity ?? activeIdentitySnapshot ?? resolveCurrentWebSessionIdentity();
  if (shouldAdoptColdIdentity) {
    controller = syncWebSessionIdentity(identity);
  }
  const generation = expectedGeneration ?? controller.getGeneration();
  const activeIdentityAfterAdopt = controller.getSnapshot().identity;
  const identityMatchesActive =
    !activeIdentityAfterAdopt || isSameCoreIdentity(activeIdentityAfterAdopt, identity);
  const generationMatches = generation === controller.getGeneration();

  if (testPurgerOverride && generationMatches && identityMatchesActive) {
    await testPurgerOverride();
  }
  await controller.reconcilePersistedFence();
  if (generationMatches && identityMatchesActive && controller.getSnapshot().phase === "cleanup_failed") {
    const retry = await controller.retryPendingRevocationWipe();
    const errorMsg = retry.localError;
    if (errorMsg) sessionConnectivityStore.setSyncPurgeError(errorMsg);
    return {
      handled: true,
      action: retry.localCleared ? "token_revoked" : "token_revoked_cleanup_failed",
      generation: controller.getGeneration(),
      localCleared: retry.localCleared,
      preservedLocalWork: false,
      retryRequired: retry.retryRequired,
      failedNamespaces: retry.failedNamespaces,
      isolatedDraftCount: 0,
      isolatedDraftsVerified: true,
      isolatedDraftIds: [],
      rejectedCandidateCount: 0,
      ...(errorMsg ? { localError: errorMsg } : {}),
    };
  }
  const outcome = await controller.handleAuthEvent({
    kind: "token_revoked",
    status: 401,
    code: "TOKEN_REVOKED",
    reason,
    generation,
    identity,
  });
  if (!outcome.handled) {
    return outcome;
  }
  if (outcome.retryRequired || !outcome.localCleared) {
    sessionConnectivityStore.setSyncPurgeError(
      outcome.localError ?? "Failed to physically delete local session storage",
    );
  } else {
    sessionConnectivityStore.setSyncPurgeError(null);
  }
  return outcome;
}


/**
 * Clears every Service Worker attachment cache before switching identities or mutating the
 * active namespace, including caches owned by namespaces no longer tracked by the registry.
 */
export async function purgeWebIdentitySwitchAttachmentCaches(): Promise<void> {
  const namespaces = new Set<string>(collectSessionPurgeTargets().namespaces);
  for (const handle of activeWebSyncRuntimes) namespaces.add(handle.namespace);
  await Promise.all(
    [...namespaces].map((namespace) =>
      purgeSwAttachmentCache(namespace, { strict: false }).catch((error: unknown) => {
        console.warn(`[web-session-lifecycle] failed purging SW attachment cache for ${namespace}`, error);
      }),
    ),
  );
  if (typeof caches !== "undefined" && typeof caches.keys === "function") {
    const cacheNames = await caches.keys();
    await Promise.all(
      cacheNames
        .filter((name) => name.startsWith("inkade-att-"))
        .map((name) => caches.delete(name)),
    );
  }
}

export async function purgeWebSessionsForIdentitySwitch(
  explicitIdentity?: SessionIdentity,
): Promise<void> {
  reconcileActiveWindowScope();
  if (testPurgerOverride) {
    await testPurgerOverride();
  }
  const controller = ensureWebSessionController();
  const prevIdentity =
    explicitIdentity ??
    activeIdentitySnapshot ??
    controller.getSnapshot().identity ??
    resolveCurrentWebSessionIdentity();
  if (!controller.getSnapshot().identity || explicitIdentity) {
    controller.setActiveIdentity(prevIdentity);
  }
  if (explicitIdentity) {
    activeIdentitySnapshot = explicitIdentity;
  }
  const nextPendingIdentity: SessionIdentity = {
    endpoint: prevIdentity.endpoint,
    accountId: prevIdentity.accountId === "pending-session" ? "pending-session-next" : "pending-session",
    sessionId: `switch:${controller.getGeneration() + 1}`,
    ownerKey: "pending-session",
  };
  const switchResult = await controller.switchAccount({
    nextIdentity: nextPendingIdentity,
    purgePreviousNamespaces: true,
    onActivateAccount: () => {
      activeIdentitySnapshot = null;
    },
  });
  if (!switchResult.switched) {
    if (switchResult.reason === "revoked") {
      throw new SharedFenceWriteBlockedError(
        switchResult.error ?? "Cannot switch account while session is revoked",
      );
    }
    throw new Error(switchResult.error ?? `Identity switch failed: ${switchResult.reason}`);
  }
  activeIdentitySnapshot = null;
  controller.setActiveIdentity(null);
  if (switchResult.previousPurgeStatus === "purge_failed" || switchResult.error) {
    sessionConnectivityStore.setSyncPurgeError(
      switchResult.error ?? "Failed to physically delete local sync storage",
    );
  } else {
    sessionConnectivityStore.setSyncPurgeError(null);
  }
}

export async function handleWebAuthLifecycleEvent(
  event: AuthLifecycleEvent,
): Promise<AuthEventOutcome> {
  const initialController = ensureWebSessionController();
  const currentIdentity = initialController.getSnapshot().identity;
  const shouldAdoptColdIdentity =
    activeIdentitySnapshot === null &&
    (!currentIdentity || currentIdentity.accountId === "local-session");
  if (
    shouldAdoptColdIdentity &&
    event.identity &&
    event.identity.endpoint &&
    event.identity.accountId &&
    event.identity.sessionId
  ) {
    const workspaceId =
      "workspaceId" in event.identity && typeof event.identity.workspaceId === "string"
        ? event.identity.workspaceId
        : undefined;
    const ownerKey =
      "ownerKey" in event.identity && typeof event.identity.ownerKey === "string"
        ? event.identity.ownerKey
        : event.identity.accountId;
    syncWebSessionIdentity({
      endpoint: event.identity.endpoint,
      accountId: event.identity.accountId,
      sessionId: event.identity.sessionId,
      ...(workspaceId ? { workspaceId } : {}),
      ownerKey,
    });
  }
  const controller = ensureWebSessionController();
  const outcome = await controller.handleAuthEvent(event);
  if (outcome.action === "token_revoked_cleanup_failed") {
    sessionConnectivityStore.setSyncPurgeError(
      outcome.localError ?? "Failed to physically delete local session storage",
    );
  } else if (outcome.action === "token_revoked") {
    sessionConnectivityStore.setSyncPurgeError(null);
  }
  return outcome;
}

export async function reconcileWebPersistedFenceOnBoot(): Promise<void> {
  reconcileActiveWindowScope();
  if (pendingBootFenceReconcile) {
    return pendingBootFenceReconcile;
  }
  const run = (async () => {
    const controller = ensureWebSessionController();
    const res = await controller.reconcilePersistedFence();
    if (res.fenced && res.retryPending) {
      const retry = await controller.retryPendingRevocationWipe();
      if (!retry.localCleared && retry.localError) {
        sessionConnectivityStore.setSyncPurgeError(retry.localError);
      } else if (retry.localCleared) {
        sessionConnectivityStore.setSyncPurgeError(null);
      }
    }
  })();
  pendingBootFenceReconcile = run;
  try {
    await run;
  } finally {
    if (pendingBootFenceReconcile === run) {
      pendingBootFenceReconcile = null;
    }
  }
}

export function assertWebRuntimeWriteAllowed(args: {
  readonly writerGeneration: number;
  readonly namespace: string;
  readonly embed: boolean;
  readonly storage?: Parameters<typeof assertWebFenceAllowsWrite>[0]["storage"];
}): void {
  const controller = ensureWebSessionController();
  assertWebFenceAllowsWrite({
    writerGeneration: args.writerGeneration,
    namespace: args.namespace,
    embed: args.embed,
    storage: args.storage,
    assertControllerAllowed: (writerGen, ns) => {
      const snap = controller.getSnapshot();
      if (snap.sharedWritesBlocked && !args.embed) {
        throw new SharedFenceWriteBlockedError("Shared storage writes blocked: fence unavailable");
      }
      if (snap.phase === "revoked" || snap.phase === "cleanup_failed") {
        controller.assertWriteAllowed(writerGen, ns);
      }
      if (writerGen < snap.generation || snap.quarantinedNamespaces.includes(ns)) {
        controller.assertWriteAllowed(writerGen, ns);
      }
    },
  });
}

export async function listIsolatedPersonalDraftsForOwner(
  ownerKey: string,
): Promise<readonly IsolatedOwnerDraft[]> {
  return ensureWebSessionController().listIsolatedPersonalDrafts(ownerKey);
}

export async function exportIsolatedPersonalDraftsZipForOwner(
  ownerKey: string,
  options?: { readonly filename?: string | undefined; readonly deliver?: boolean | undefined },
): Promise<IsolatedDraftBackupReceipt> {
  return ensureWebSessionController().exportIsolatedPersonalDraftsZip(ownerKey, options);
}

export { SessionExitBlockedError, SessionExitExportError };
