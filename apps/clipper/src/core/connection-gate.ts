import type { ClipperSettings } from "../shared/storage/types.ts";
import { formatErrorMessage } from "../shared/webext.ts";
import {
  type ClipperVerifiedIdentity,
  hasClipperWritePermission,
  isSameClipperPrincipal,
  isSameClipperWorkspace,
  loadCachedClipperIdentity,
  saveCachedClipperIdentity,
} from "../shared/storage/identity.ts";
import {
  CLIPPER_UNCONFIGURED_SCOPE_KEY,
  computeClipperConnectionScopeKey,
  isClipperConnectionConfigured,
  loadActiveClipperScopeKey,
  resolveClipperConnectionScopeKey,
} from "../shared/storage/scope.ts";
import {
  ClipperSettingsPersistError,
  loadClipperSettings,
  mergeClipperSettings,
  normalizeServerUrl,
  persistClipperSettings,
} from "../shared/storage/settings.ts";
import { createClipperSdkClient } from "./connection.ts";
import { bumpClipperQueueRevision } from "./offline-queue/snapshot.ts";
import { withOfflineQueueLock } from "./offline-queue/storage.ts";
import {
  type ClipperQuarantineSlotSummary,
  type ClipperScopeArtifactCounts,
  type ClipperScopeArtifacts,
  type ClipperScopeBackup,
  type ClipperScopeRestoreSummary,
  buildScopeBackup,
  collectScopeArtifacts,
  deleteQuarantineSlot,
  discardScopeArtifacts,
  exportQuarantineSlotBackup,
  listQuarantineSlots,
  MAX_QUARANTINE_SLOTS,
  migrateScopeArtifacts,
  quarantineForeignScopeItems,
  quarantineScopeArtifacts,
  readQuarantineSlot,
  restoreQuarantineSlot,
  restoreQuarantineSlotToScope,
} from "./scope-quarantine.ts";

export type {
  ClipperQuarantineSlotSummary,
  ClipperScopeArtifactCounts,
  ClipperScopeBackup,
  ClipperScopeRestoreSummary,
} from "./scope-quarantine.ts";

/** Identity checks must never hang a background message; `whoami` is best-effort within 4s. */
const IDENTITY_TIMEOUT_MS = 4_000;

export type ClipperConnectionDisposition =
  | "inspect"
  | "archive"
  | "discard"
  | "migrate"
  | "export"
  | "cancel";

export type ClipperMigrationBlockedReason =
  | "old-identity-unknown"
  | "new-identity-unknown"
  | "principal-mismatch"
  | "workspace-mismatch"
  | "read-only";

export interface ClipperConnectionIdentityAssessment {
  readonly oldVerified: boolean;
  readonly newVerified: boolean;
  readonly oldSource: "live" | "cached" | "none";
  readonly newSource: "live" | "none";
  readonly samePrincipal: boolean;
  readonly sameWorkspace: boolean;
  readonly newHasWritePermission: boolean;
  readonly migrationAllowed: boolean;
  readonly migrationBlockedReason: ClipperMigrationBlockedReason | null;
}

export interface ClipperConnectionConflict {
  readonly oldScopeKey: string | null;
  readonly nextScopeKey: string;
  readonly counts: ClipperScopeArtifactCounts;
  readonly identity: ClipperConnectionIdentityAssessment;
  readonly actions: readonly ClipperConnectionDisposition[];
}

export interface ClipperConnectionChangeRequest {
  readonly serverUrl: string;
  readonly webAppUrl?: string | undefined;
  readonly token: string;
  readonly disposition?: ClipperConnectionDisposition | undefined;
  /** Non-connection settings saved atomically with the connection change (e.g. pairing default). */
  readonly settingsPatch?: Partial<ClipperSettings> | undefined;
}

export interface ClipperScopeReconcileSummary {
  readonly restored: ClipperScopeRestoreSummary | null;
  readonly quarantined: number;
}

export type {
  ClipperQueueSnapshot,
  ClipperQueueSnapshotCounts,
} from "./offline-queue/snapshot.ts";
export { readClipperQueueSnapshot } from "./offline-queue/snapshot.ts";

export type ClipperConnectionChangeResult =
  | {
      readonly ok: true;
      readonly status: "unchanged";
      readonly settings: ClipperSettings;
      readonly restored: ClipperScopeRestoreSummary | null;
    }
  | {
      readonly ok: true;
      readonly status: "applied";
      readonly settings: ClipperSettings;
      readonly disposition: "none" | "archive" | "discard" | "migrate";
      /** Artifacts handled by this change, for user-facing confirmation only (never a payload). */
      readonly affected: ClipperScopeArtifactCounts | null;
      readonly restored: ClipperScopeRestoreSummary | null;
    }
  | {
      readonly ok: true;
      readonly status: "conflict";
      readonly conflict: ClipperConnectionConflict;
      readonly settings: ClipperSettings;
    }
  | {
      readonly ok: true;
      readonly status: "export";
      readonly backup: ClipperScopeBackup;
      readonly conflict: ClipperConnectionConflict;
      readonly settings: ClipperSettings;
    }
  | { readonly ok: false; readonly error: string };

/**
 * Single-writer mutex for every connection/scope mutation. All realms funnel through the
 * background message, and inside the worker this chain serializes the read-modify-write of
 * settings, the quarantine registry and the offline queue.
 */
let connectionWriteChain: Promise<unknown> = Promise.resolve();

function withClipperConnectionLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = connectionWriteChain.then(operation, operation);
  connectionWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("clipper-identity-timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function verifyLiveClipperIdentity(
  serverUrl: string,
  token: string,
): Promise<ClipperVerifiedIdentity | null> {
  if (!isClipperConnectionConfigured(serverUrl, token)) return null;
  try {
    const client = createClipperSdkClient({ serverUrl, token });
    const whoami = await withTimeout(client.auth.whoami(), IDENTITY_TIMEOUT_MS);
    return {
      scopeKey: computeClipperConnectionScopeKey(serverUrl, token),
      serverUrl,
      workspaceId: whoami.workspaceId,
      userId: whoami.userId,
      principalKind: whoami.principalKind,
      tokenId: whoami.tokenId,
      permission: whoami.effectiveSummary.permission,
      verifiedAt: new Date().toISOString(),
    };
  } catch {
    // intentional-fallback: offline or revoked credentials cannot prove identity; the gate then
    // refuses migration and only offers isolation/export/explicit discard.
    return null;
  }
}

async function assessIdentity(
  current: ClipperSettings,
  next: ClipperSettings,
  previousScope: string | null,
): Promise<ClipperConnectionIdentityAssessment> {
  // The cache read and both live `whoami` probes are independent. Run them concurrently so the
  // worst case is one 4s timeout rather than two serial ones, without changing any gate semantics.
  const [cachedOld, liveOld, liveNew] = await Promise.all([
    loadCachedClipperIdentity(previousScope),
    verifyLiveClipperIdentity(current.serverUrl, current.token),
    verifyLiveClipperIdentity(next.serverUrl, next.token),
  ]);
  // The probes stay concurrent, but the cache writes must be serialized: each write is a
  // read-modify-write of one envelope and a parallel pair would let the newer save overwrite
  // the older identity, leaving a sealed slot with no owner metadata for rotation recovery.
  if (liveOld) await saveCachedClipperIdentity(liveOld);
  if (liveNew) await saveCachedClipperIdentity(liveNew);

  const oldIdentity = liveOld ?? cachedOld;
  const newIdentity = liveNew;
  const samePrincipal =
    oldIdentity !== null && newIdentity !== null
      ? isSameClipperPrincipal(oldIdentity, newIdentity)
      : false;
  const sameWorkspace =
    oldIdentity !== null && newIdentity !== null
      ? isSameClipperWorkspace(oldIdentity, newIdentity)
      : false;
  const newHasWritePermission =
    newIdentity !== null && hasClipperWritePermission(newIdentity.permission);

  let migrationBlockedReason: ClipperMigrationBlockedReason | null = null;
  if (oldIdentity === null) migrationBlockedReason = "old-identity-unknown";
  else if (newIdentity === null) migrationBlockedReason = "new-identity-unknown";
  else if (!samePrincipal) migrationBlockedReason = "principal-mismatch";
  else if (!sameWorkspace) migrationBlockedReason = "workspace-mismatch";
  else if (!newHasWritePermission) migrationBlockedReason = "read-only";

  return {
    oldVerified: oldIdentity !== null,
    newVerified: newIdentity !== null,
    oldSource: liveOld ? "live" : cachedOld ? "cached" : "none",
    newSource: liveNew ? "live" : "none",
    samePrincipal,
    sameWorkspace,
    newHasWritePermission,
    migrationAllowed: migrationBlockedReason === null,
    migrationBlockedReason,
  };
}

function allowedActions(
  identity: ClipperConnectionIdentityAssessment,
): readonly ClipperConnectionDisposition[] {
  return identity.migrationAllowed
    ? ["migrate", "archive", "export", "discard", "cancel"]
    : ["archive", "export", "discard", "cancel"];
}

async function buildConflict(
  current: ClipperSettings,
  next: ClipperSettings,
  previousScope: string | null,
  nextScope: string,
  artifacts: ClipperScopeArtifacts,
): Promise<ClipperConnectionConflict> {
  const identity = await assessIdentity(current, next, previousScope);
  return {
    oldScopeKey: previousScope,
    nextScopeKey: nextScope,
    counts: artifacts.counts,
    identity,
    actions: allowedActions(identity),
  };
}

async function restoreSlotForSettings(
  settings: ClipperSettings,
): Promise<ClipperScopeRestoreSummary | null> {
  const scope = resolveClipperConnectionScopeKey(settings.serverUrl, settings.token);
  return restoreQuarantineSlot(scope ?? CLIPPER_UNCONFIGURED_SCOPE_KEY);
}

/**
 * Heals a partially finished connection change: restores the slot that belongs to the active
 * scope, then seals any live queue item that belongs to a different scope.
 */
async function reconcileLocked(): Promise<ClipperScopeReconcileSummary> {
  const settings = await loadClipperSettings();
  const activeScope = resolveClipperConnectionScopeKey(settings.serverUrl, settings.token);
  const restored = await restoreQuarantineSlot(activeScope ?? CLIPPER_UNCONFIGURED_SCOPE_KEY);
  const quarantined = await quarantineForeignScopeItems(activeScope);
  return { restored, quarantined };
}

/**
 * Background boot / extension reload entry point. Idempotent: a sealed slot is restored only for
 * the exact scope that sealed it, and foreign queue items are sealed under their own scope.
 */
export async function reconcileClipperScopeState(): Promise<ClipperScopeReconcileSummary> {
  return withClipperConnectionLock(() => reconcileLocked());
}

async function runConnectionChange(
  request: ClipperConnectionChangeRequest,
): Promise<ClipperConnectionChangeResult> {
  const current = await loadClipperSettings();
  const disposition = request.disposition ?? "inspect";
  if (disposition === "cancel") {
    return { ok: true, status: "unchanged", settings: current, restored: null };
  }

  const merged = await mergeClipperSettings({
    serverUrl: normalizeServerUrl(request.serverUrl),
    ...(request.webAppUrl === undefined
      ? {}
      : { webAppUrl: normalizeServerUrl(request.webAppUrl) }),
    token: request.token.trim(),
    ...(request.settingsPatch ?? {}),
  });

  const previousScope = resolveClipperConnectionScopeKey(current.serverUrl, current.token);
  const nextScope = computeClipperConnectionScopeKey(merged.serverUrl, merged.token);

  // Seal leftovers / heal a half-finished earlier attempt before deciding anything.
  const reconciled = await reconcileLocked();

  if (previousScope === nextScope) {
    await persistClipperSettings(merged);
    return { ok: true, status: "unchanged", settings: merged, restored: reconciled.restored };
  }

  const artifacts = await collectScopeArtifacts(previousScope);

  if (disposition === "export") {
    return {
      ok: true,
      status: "export",
      backup: buildScopeBackup(artifacts, current.serverUrl),
      conflict: await buildConflict(current, merged, previousScope, nextScope, artifacts),
      settings: current,
    };
  }

  if (artifacts.counts.total === 0) {
    // Nothing to protect: switch immediately. A sealed slot for the target scope (if any) is
    // restored afterwards because it belongs to the very credentials being connected.
    await persistClipperSettings(merged);
    const restored = await restoreSlotForSettings(merged);
    return {
      ok: true,
      status: "applied",
      disposition: "none",
      settings: merged,
      affected: null,
      restored,
    };
  }

  const conflict = await buildConflict(current, merged, previousScope, nextScope, artifacts);

  if (disposition === "inspect") {
    return { ok: true, status: "conflict", conflict, settings: current };
  }

  if (disposition === "migrate") {
    if (!conflict.identity.migrationAllowed) {
      // Never fall back to a destructive default when the explicit request is not authorized.
      return { ok: true, status: "conflict", conflict, settings: current };
    }
    await migrateScopeArtifacts(artifacts, nextScope);
    await persistClipperSettings(merged);
    const restored = await restoreSlotForSettings(merged);
    return {
      ok: true,
      status: "applied",
      disposition: "migrate",
      settings: merged,
      affected: artifacts.counts,
      restored,
    };
  }

  if (disposition === "discard") {
    await persistClipperSettings(merged);
    await discardScopeArtifacts(artifacts);
    const restored = await restoreSlotForSettings(merged);
    return {
      ok: true,
      status: "applied",
      disposition: "discard",
      settings: merged,
      affected: artifacts.counts,
      restored,
    };
  }

  // Default destructive-free path: seal the previous scope, then switch.
  await quarantineScopeArtifacts(artifacts);
  await persistClipperSettings(merged);
  const restored = await restoreSlotForSettings(merged);
  return {
    ok: true,
    status: "applied",
    disposition: "archive",
    settings: merged,
    affected: artifacts.counts,
    restored,
  };
}

/**
 * The one supported way to change the `(serverUrl, token)` pair.
 *
 * Ordering guarantees (see `docs/CLIPPER-ARCHITECTURE.md`):
 * 1. nothing is written before the pre-flight snapshot,
 * 2. archive writes the sealed slot *before* removing live items and before switching settings,
 * 3. a failed settings write leaves the previous connection in place and the boot reconcile
 *    restores the sealed slot, so an interrupted change can never lose captured clips.
 */
export async function applyClipperConnectionChange(
  request: ClipperConnectionChangeRequest,
): Promise<ClipperConnectionChangeResult> {
  return withClipperConnectionLock(async () => {
    try {
      const result = await runConnectionChange(request);
      // A scope switch is a queue/scope write even when the previous scope held no queued items
      // (queue writes bump the revision themselves, this covers the empty-queue switch).
      if (result.ok && result.status === "applied") {
        await withOfflineQueueLock(() => bumpClipperQueueRevision());
      }
      return result;
    } catch (error) {
      if (error instanceof ClipperSettingsPersistError) {
        return { ok: false, error: `settings-${error.reason}` };
      }
      return { ok: false, error: formatErrorMessage(error) };
    }
  });
}

export interface ClipperQuarantineSlotsResult {
  readonly slots: readonly ClipperQuarantineSlotSummary[];
  readonly maxSlots: number;
}

export interface ClipperQuarantineDeleteResult extends ClipperQuarantineSlotsResult {
  readonly deleted: boolean;
}

export type ClipperQuarantineRecoveryRejection =
  | "not-configured"
  | "slot-not-found"
  | "active-identity-unverified"
  | "read-only"
  | "slot-identity-unknown"
  | "principal-mismatch"
  | "workspace-mismatch";

export type ClipperQuarantineRecoveryResult =
  | ({ readonly ok: true; readonly restored: ClipperScopeRestoreSummary } & ClipperQuarantineSlotsResult)
  | { readonly ok: false; readonly reason: ClipperQuarantineRecoveryRejection };

/** Redacted slot inventory, serialized through the same writer as every scope mutation. */
export async function listClipperQuarantineSlots(): Promise<ClipperQuarantineSlotsResult> {
  return withClipperConnectionLock(async () => ({
    slots: await listQuarantineSlots(await loadActiveClipperScopeKey()),
    maxSlots: MAX_QUARANTINE_SLOTS,
  }));
}

export async function exportClipperQuarantineSlot(
  scopeKey: string,
): Promise<ClipperScopeBackup | null> {
  return withClipperConnectionLock(() => exportQuarantineSlotBackup(scopeKey));
}

export async function deleteClipperQuarantineSlot(
  scopeKey: string,
): Promise<ClipperQuarantineDeleteResult> {
  return withClipperConnectionLock(async () => ({
    deleted: await deleteQuarantineSlot(scopeKey),
    slots: await listQuarantineSlots(await loadActiveClipperScopeKey()),
    maxSlots: MAX_QUARANTINE_SLOTS,
  }));
}

/**
 * Recovers a sealed slot only after the active connection is re-verified live. Cross-token
 * recovery additionally requires a previously verified slot identity with the same user and
 * workspace; a missing identity is always treated as unknown, never as permission to restore.
 */
export async function recoverClipperQuarantineSlot(
  scopeKey: string,
): Promise<ClipperQuarantineRecoveryResult> {
  return withClipperConnectionLock(async () => {
    const reject = (reason: ClipperQuarantineRecoveryRejection) => ({ ok: false, reason }) as const;
    const current = await loadClipperSettings();
    const activeScopeKey = resolveClipperConnectionScopeKey(current.serverUrl, current.token);
    if (!activeScopeKey) return reject("not-configured");

    const slot = await readQuarantineSlot(scopeKey);
    if (!slot) return reject("slot-not-found");

    const activeIdentity = await verifyLiveClipperIdentity(current.serverUrl, current.token);
    if (!activeIdentity) return reject("active-identity-unverified");
    if (!hasClipperWritePermission(activeIdentity.permission)) return reject("read-only");

    if (scopeKey !== activeScopeKey) {
      if (normalizeServerUrl(slot.serverUrl) !== normalizeServerUrl(current.serverUrl)) {
        return reject("workspace-mismatch");
      }
      const slotIdentity = slot.ownerIdentity ?? (await loadCachedClipperIdentity(scopeKey));
      if (!slotIdentity?.userId || !activeIdentity.userId) return reject("slot-identity-unknown");
      if (slotIdentity.userId !== activeIdentity.userId) return reject("principal-mismatch");
      if (slotIdentity.workspaceId !== activeIdentity.workspaceId) {
        return reject("workspace-mismatch");
      }
    }

    const restored = await restoreQuarantineSlotToScope(scopeKey, activeScopeKey);
    if (!restored) return reject("slot-not-found");
    // Covers drafts-only recovery too, so every surface sees a fresher queue revision.
    await withOfflineQueueLock(() => bumpClipperQueueRevision());
    return {
      ok: true,
      restored,
      slots: await listQuarantineSlots(activeScopeKey),
      maxSlots: MAX_QUARANTINE_SLOTS,
    };
  });
}
