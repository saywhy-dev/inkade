import {
  AUDIT_PRINCIPAL_KINDS,
  sha256Hex,
  type AuditPrincipalKind,
} from "@inkade/core/clipper-lite";
import { loadCachedClipperIdentity } from "../shared/storage/identity.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { normalizeClipperOfflineQueueItem } from "../shared/storage/offline-queue-normalize.ts";
import {
  CLIPPER_SCOPE_QUARANTINE_KEY,
  asRecord,
  getLocalOnlyArea,
  readStored,
  writeStored,
} from "../shared/storage/area.ts";
import { CLIPPER_UNCONFIGURED_SCOPE_KEY } from "../shared/storage/scope.ts";
import {
  type AdeDraftSnapshotEntry,
  type PopupDraftSnapshotEntry,
  clearAllPopupDrafts,
  replaceAdeDrafts,
  replacePopupDrafts,
  snapshotAdeDrafts,
  snapshotPopupDrafts,
} from "../shared/storage/popup-draft.ts";
import {
  clearCachedWorkspaceTags,
  loadCachedWorkspaceTags,
  parseCachedWorkspaceTags,
  saveCachedWorkspaceTags,
} from "../shared/storage/tag-cache.ts";
import type { CachedWorkspaceTags, ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import { assertSavedOfflineQueue, capClipperQueueItems } from "./offline-queue-policy.ts";
import { commitClipperQueueItemsLocked } from "./offline-queue/snapshot.ts";
import {
  isForeignScopeQueueItem,
  withOfflineQueueLock,
} from "./offline-queue/storage.ts";

const QUARANTINE_VERSION = 1;

/** Hard cap on sealed slots. Reaching it refuses new scopes instead of evicting any data. */
export const MAX_QUARANTINE_SLOTS = 16;

/** Fail-closed signal: a new scope cannot be sealed because every slot is already occupied. */
export class ClipperQuarantineCapacityError extends Error {
  readonly code = "QUARANTINE_SLOTS_FULL" as const;
  readonly maxSlots: number;
  readonly currentSlots: number;

  constructor(maxSlots: number, currentSlots: number) {
    super(`Clipper quarantine capacity reached: ${currentSlots}/${maxSlots} slots`);
    this.name = "ClipperQuarantineCapacityError";
    this.maxSlots = maxSlots;
    this.currentSlots = currentSlots;
  }
}

export type ClipperScopeQuarantineReason = "connection-change" | "boot-reconcile";

/** Per-bucket counts of everything that belongs to one connection scope. */
export interface ClipperScopeArtifactCounts {
  readonly pending: number;
  readonly retryWait: number;
  readonly deadLetter: number;
  readonly evicted: number;
  readonly drafts: number;
  readonly tagCache: number;
  readonly total: number;
}

export interface ClipperScopeRestoreSummary {
  readonly queue: number;
  readonly drafts: number;
}

/** Server-attested principal metadata only. It deliberately omits the token and token id. */
export interface ClipperQuarantineOwnerIdentity {
  readonly userId: string | null;
  readonly workspaceId: string;
  readonly principalKind: AuditPrincipalKind;
}

/** Redacted management view of a sealed slot; it never carries queue payloads or credentials. */
export interface ClipperQuarantineSlotSummary {
  readonly scopeKey: string;
  readonly serverUrl: string;
  readonly archivedAt: string;
  readonly reason: ClipperScopeQuarantineReason;
  readonly counts: ClipperScopeArtifactCounts;
  readonly hasVerifiedOwnerIdentity: boolean;
  readonly ownerWorkspaceId: string | null;
  readonly matchesActiveScope: boolean;
}

export interface ClipperScopeArtifacts {
  readonly scopeKey: string | null;
  readonly queue: readonly ClipperOfflineQueueItem[];
  readonly drafts: readonly PopupDraftSnapshotEntry[];
  readonly adeDrafts: readonly AdeDraftSnapshotEntry[];
  readonly tagCache: CachedWorkspaceTags | null;
  readonly counts: ClipperScopeArtifactCounts;
}

/**
 * A sealed bucket of one connection scope's unsent work. The slot key is the exact
 * `(serverUrl, tokenDigest)` fingerprint, so a different identity can neither read nor flush it.
 */
export interface ClipperScopeQuarantineSlot {
  readonly scopeKey: string;
  readonly serverUrl: string;
  readonly archivedAt: string;
  readonly reason: ClipperScopeQuarantineReason;
  readonly queue: readonly ClipperOfflineQueueItem[];
  readonly drafts: readonly PopupDraftSnapshotEntry[];
  readonly adeDrafts: readonly AdeDraftSnapshotEntry[];
  readonly tagCache: CachedWorkspaceTags | null;
  readonly ownerIdentity?: ClipperQuarantineOwnerIdentity | null | undefined;
}

export interface ClipperScopeBackup {
  readonly schema: "inkade.clipper.scope-backup.v1";
  readonly exportedAt: string;
  readonly scopeKey: string | null;
  readonly serverUrl: string;
  readonly counts: ClipperScopeArtifactCounts;
  readonly queue: readonly ClipperOfflineQueueItem[];
  readonly drafts: readonly PopupDraftSnapshotEntry[];
  readonly adeDrafts: readonly AdeDraftSnapshotEntry[];
  readonly tagCache: CachedWorkspaceTags | null;
  readonly checksum: string;
}

interface QuarantineRegistry {
  readonly version: number;
  readonly slots: Record<string, ClipperScopeQuarantineSlot>;
}

function emptyCounts(): ClipperScopeArtifactCounts {
  return { pending: 0, retryWait: 0, deadLetter: 0, evicted: 0, drafts: 0, tagCache: 0, total: 0 };
}

function summarizeScopeArtifacts(
  queue: readonly ClipperOfflineQueueItem[],
  draftCount: number,
  tagCache: CachedWorkspaceTags | null,
): ClipperScopeArtifactCounts {
  const counts = queue.reduce(
    (acc, item) => {
      if (item.status === "pending") return { ...acc, pending: acc.pending + 1 };
      if (item.status === "retry_wait") return { ...acc, retryWait: acc.retryWait + 1 };
      if (item.status === "dead_letter") return { ...acc, deadLetter: acc.deadLetter + 1 };
      return { ...acc, evicted: acc.evicted + 1 };
    },
    emptyCounts(),
  );
  const tagCacheCount = tagCache ? 1 : 0;
  return {
    ...counts,
    drafts: draftCount,
    tagCache: tagCacheCount,
    total: queue.length + draftCount + tagCacheCount,
  };
}

function scopeServerUrl(scopeKey: string): string {
  const separator = scopeKey.lastIndexOf("::");
  return separator > 0 ? scopeKey.slice(0, separator) : "";
}

function normalizeDraftEntries(raw: unknown): PopupDraftSnapshotEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PopupDraftSnapshotEntry[] = [];
  for (const entry of raw) {
    const record = asRecord<PopupDraftSnapshotEntry>(entry);
    if (record && typeof record.key === "string" && record.draft && typeof record.draft === "object") {
      out.push({ key: record.key, draft: record.draft });
    }
  }
  return out;
}

function normalizeAdeDraftEntries(raw: unknown): AdeDraftSnapshotEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AdeDraftSnapshotEntry[] = [];
  for (const entry of raw) {
    const record = asRecord<AdeDraftSnapshotEntry>(entry);
    if (record && typeof record.key === "string" && typeof record.prompt === "string") {
      out.push({
        key: record.key,
        prompt: record.prompt,
        savedAt: typeof record.savedAt === "number" ? record.savedAt : 0,
      });
    }
  }
  return out;
}

function normalizeOwnerIdentity(raw: unknown): ClipperQuarantineOwnerIdentity | null {
  const record = asRecord<Partial<ClipperQuarantineOwnerIdentity>>(raw);
  if (!record || typeof record.workspaceId !== "string") return null;
  if (record.principalKind !== AUDIT_PRINCIPAL_KINDS.byKey.Token && record.principalKind !== AUDIT_PRINCIPAL_KINDS.byKey.User) return null;
  return {
    userId: typeof record.userId === "string" ? record.userId : null,
    workspaceId: record.workspaceId,
    principalKind: record.principalKind,
  };
}

function normalizeSlot(raw: unknown, scopeKey: string): ClipperScopeQuarantineSlot | null {
  const record = asRecord<Partial<ClipperScopeQuarantineSlot>>(raw);
  if (!record || record.scopeKey !== scopeKey) return null;
  const queue = Array.isArray(record.queue)
    ? record.queue
        .map((item) => normalizeClipperOfflineQueueItem(item))
        .filter((item): item is ClipperOfflineQueueItem => item !== null)
    : [];
  return {
    scopeKey,
    serverUrl: typeof record.serverUrl === "string" ? record.serverUrl : scopeServerUrl(scopeKey),
    archivedAt: typeof record.archivedAt === "string" ? record.archivedAt : new Date(0).toISOString(),
    reason: record.reason === "boot-reconcile" ? "boot-reconcile" : "connection-change",
    queue,
    drafts: normalizeDraftEntries(record.drafts),
    adeDrafts: normalizeAdeDraftEntries(record.adeDrafts),
    tagCache: parseCachedWorkspaceTags(record.tagCache),
    ownerIdentity: normalizeOwnerIdentity(record.ownerIdentity),
  };
}

export async function loadQuarantineRegistry(): Promise<QuarantineRegistry> {
  const raw = await readStored(getLocalOnlyArea(), CLIPPER_SCOPE_QUARANTINE_KEY, asRecord);
  const slots: Record<string, ClipperScopeQuarantineSlot> = {};
  const rawSlots = asRecord<Record<string, unknown>>(
    (raw as { readonly slots?: unknown } | null)?.slots,
  );
  if (rawSlots) {
    for (const [scopeKey, value] of Object.entries(rawSlots)) {
      const slot = normalizeSlot(value, scopeKey);
      if (slot) slots[scopeKey] = slot;
    }
  }
  return { version: QUARANTINE_VERSION, slots };
}

async function writeQuarantineRegistry(registry: QuarantineRegistry): Promise<void> {
  const error = await writeStored(getLocalOnlyArea(), CLIPPER_SCOPE_QUARANTINE_KEY, registry, {
    mirrorToLocalStorage: false,
  });
  if (error !== null) {
    throw new Error(`Failed to persist clipper scope quarantine: ${error}`);
  }
}

export async function readQuarantineSlot(
  scopeKey: string,
): Promise<ClipperScopeQuarantineSlot | null> {
  return (await loadQuarantineRegistry()).slots[scopeKey] ?? null;
}

/**
 * Merges a snapshot into the slot for its scope. Existing items win by id so a partially finished
 * previous attempt (or a second archive) can never drop an already sealed clip.
 */
export async function mergeQuarantineSlot(
  slot: ClipperScopeQuarantineSlot,
  options?: { readonly maxSlots?: number },
): Promise<ClipperScopeQuarantineSlot> {
  const maxSlots = options?.maxSlots ?? MAX_QUARANTINE_SLOTS;
  const registry = await loadQuarantineRegistry();
  // Fail closed: never silently drop an already sealed scope to make room for a new one. An
  // existing scope may always be re-merged (idempotent re-archive), even while at capacity.
  if (!(slot.scopeKey in registry.slots) && Object.keys(registry.slots).length >= maxSlots) {
    throw new ClipperQuarantineCapacityError(maxSlots, Object.keys(registry.slots).length);
  }
  const existing = registry.slots[slot.scopeKey];
  let ownerIdentity = existing?.ownerIdentity ?? slot.ownerIdentity ?? null;
  if (!ownerIdentity) {
    const cached = await loadCachedClipperIdentity(slot.scopeKey);
    if (cached) {
      ownerIdentity = {
        userId: cached.userId,
        workspaceId: cached.workspaceId,
        principalKind: cached.principalKind,
      };
    }
  }
  const queueById = new Map<string, ClipperOfflineQueueItem>();
  for (const item of existing?.queue ?? []) queueById.set(item.id, item);
  for (const item of slot.queue) queueById.set(item.id, item);
  const draftByKey = new Map<string, PopupDraftSnapshotEntry>();
  for (const entry of existing?.drafts ?? []) draftByKey.set(entry.key, entry);
  for (const entry of slot.drafts) draftByKey.set(entry.key, entry);
  const adeByKey = new Map<string, AdeDraftSnapshotEntry>();
  for (const entry of existing?.adeDrafts ?? []) adeByKey.set(entry.key, entry);
  for (const entry of slot.adeDrafts) adeByKey.set(entry.key, entry);

  const merged: ClipperScopeQuarantineSlot = {
    scopeKey: slot.scopeKey,
    serverUrl: slot.serverUrl || existing?.serverUrl || "",
    archivedAt: existing?.archivedAt ?? slot.archivedAt,
    reason: existing?.reason ?? slot.reason,
    queue: [...queueById.values()],
    drafts: [...draftByKey.values()],
    adeDrafts: [...adeByKey.values()],
    tagCache: existing?.tagCache ?? slot.tagCache,
    ownerIdentity,
  };
  await writeQuarantineRegistry({
    version: QUARANTINE_VERSION,
    slots: { ...registry.slots, [slot.scopeKey]: merged },
  });
  return merged;
}

/** Drops one sealed scope forever; `false` means the slot never existed. */
export async function deleteQuarantineSlot(scopeKey: string): Promise<boolean> {
  const registry = await loadQuarantineRegistry();
  if (!(scopeKey in registry.slots)) return false;
  const slots = { ...registry.slots };
  delete slots[scopeKey];
  await writeQuarantineRegistry({ version: QUARANTINE_VERSION, slots });
  return true;
}

/** Redacted management listing, ordered by archival time (newest first). */
export async function listQuarantineSlots(
  activeScopeKey?: string | null,
): Promise<readonly ClipperQuarantineSlotSummary[]> {
  const registry = await loadQuarantineRegistry();
  return Object.values(registry.slots)
    .map((slot) => ({
      scopeKey: slot.scopeKey,
      serverUrl: slot.serverUrl,
      archivedAt: slot.archivedAt,
      reason: slot.reason,
      counts: summarizeScopeArtifacts(
        slot.queue,
        slot.drafts.length + slot.adeDrafts.length,
        slot.tagCache,
      ),
      hasVerifiedOwnerIdentity: Boolean(slot.ownerIdentity?.userId),
      ownerWorkspaceId: slot.ownerIdentity?.workspaceId ?? null,
      matchesActiveScope: activeScopeKey === slot.scopeKey,
    }))
    .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || a.scopeKey.localeCompare(b.scopeKey));
}

export async function exportQuarantineSlotBackup(
  scopeKey: string,
  nowIso: string = new Date().toISOString(),
): Promise<ClipperScopeBackup | null> {
  const slot = await readQuarantineSlot(scopeKey);
  if (!slot) return null;
  const artifacts: ClipperScopeArtifacts = {
    scopeKey: slot.scopeKey,
    queue: slot.queue,
    drafts: slot.drafts,
    adeDrafts: slot.adeDrafts,
    tagCache: slot.tagCache,
    counts: summarizeScopeArtifacts(
      slot.queue,
      slot.drafts.length + slot.adeDrafts.length,
      slot.tagCache,
    ),
  };
  return buildScopeBackup(artifacts, slot.serverUrl, nowIso);
}

async function persistQueueItems(next: readonly ClipperOfflineQueueItem[]): Promise<void> {
  const { save } = await commitClipperQueueItemsLocked(next);
  assertSavedOfflineQueue(save);
}

/**
 * Collects every live artifact that belongs to `scopeKey` (unscoped items captured before pairing
 * are included: they were produced under the same connection and must never reach a new identity).
 */
export async function collectScopeArtifacts(
  scopeKey: string | null,
): Promise<ClipperScopeArtifacts> {
  const queue = (await loadOfflineQueueItems()).filter(
    (item) => item.targetScope === undefined || item.targetScope === scopeKey,
  );
  const drafts = await snapshotPopupDrafts();
  const adeDrafts = await snapshotAdeDrafts();
  const tagCache = await loadCachedWorkspaceTags();
  return {
    scopeKey,
    queue,
    drafts,
    adeDrafts,
    tagCache,
    counts: summarizeScopeArtifacts(queue, drafts.length + adeDrafts.length, tagCache),
  };
}

/**
 * Seals every live artifact of `scopeKey` in its quarantine slot, then removes it from the live
 * queue and clears the live drafts/tag cache. The slot write happens first, so an interruption can
 * never destroy the only copy: the boot reconcile restores it for the original scope.
 */
export async function quarantineScopeArtifacts(
  artifacts: ClipperScopeArtifacts,
  reason: ClipperScopeQuarantineReason = "connection-change",
  nowIso: string = new Date().toISOString(),
): Promise<ClipperScopeArtifactCounts> {
  const hasContent =
    artifacts.counts.total > 0 || artifacts.tagCache !== null;
  if (!hasContent) return artifacts.counts;

  const scopeKey = artifacts.scopeKey ?? CLIPPER_UNCONFIGURED_SCOPE_KEY;
  await mergeQuarantineSlot({
    scopeKey,
    serverUrl: artifacts.scopeKey ? scopeServerUrl(scopeKey) : "",
    archivedAt: nowIso,
    reason,
    queue: artifacts.queue,
    drafts: artifacts.drafts,
    adeDrafts: artifacts.adeDrafts,
    tagCache: artifacts.tagCache,
  });

  const archivedIds = new Set(artifacts.queue.map((item) => item.id));
  if (archivedIds.size > 0) {
    await withOfflineQueueLock(async () => {
      const remaining = (await loadOfflineQueueItems()).filter(
        (item) => !archivedIds.has(item.id),
      );
      await persistQueueItems(remaining);
    });
  }
  await clearAllPopupDrafts();
  await clearCachedWorkspaceTags();
  return artifacts.counts;
}

/**
 * Restores an in-memory artifact snapshot without re-stamping queue scopes. Used as failure
 * compensation when discarding or persisting a connection switch throws mid-flight.
 */
export async function restoreArtifactsSnapshot(artifacts: ClipperScopeArtifacts): Promise<void> {
  if (artifacts.queue.length > 0) {
    await withOfflineQueueLock(async () => {
      const live = await loadOfflineQueueItems();
      const byId = new Map<string, ClipperOfflineQueueItem>();
      for (const item of live) byId.set(item.id, item);
      for (const item of artifacts.queue) {
        if (!byId.has(item.id)) byId.set(item.id, item);
      }
      await persistQueueItems(capClipperQueueItems([...byId.values()]));
    });
  }
  if (artifacts.drafts.length > 0) {
    const liveDrafts = await snapshotPopupDrafts();
    const merged = new Map<string, PopupDraftSnapshotEntry>();
    for (const entry of liveDrafts) merged.set(entry.key, entry);
    for (const entry of artifacts.drafts) {
      if (!merged.has(entry.key)) merged.set(entry.key, entry);
    }
    await replacePopupDrafts([...merged.values()]);
  }
  if (artifacts.adeDrafts.length > 0) {
    const liveAde = await snapshotAdeDrafts();
    const merged = new Map<string, AdeDraftSnapshotEntry>();
    for (const entry of liveAde) merged.set(entry.key, entry);
    for (const entry of artifacts.adeDrafts) {
      if (!merged.has(entry.key)) merged.set(entry.key, entry);
    }
    await replaceAdeDrafts([...merged.values()]);
  }
  if (artifacts.tagCache) {
    await saveCachedWorkspaceTags(
      artifacts.tagCache.tags,
      artifacts.tagCache.scopeKey ?? artifacts.scopeKey,
    );
  }
}

/** Explicit, user-confirmed give-up: deletes the live artifacts of the previous scope with rollback on failure. */
export async function discardScopeArtifacts(artifacts: ClipperScopeArtifacts): Promise<void> {
  const discardedIds = new Set(artifacts.queue.map((item) => item.id));
  try {
    if (discardedIds.size > 0) {
      await withOfflineQueueLock(async () => {
        const remaining = (await loadOfflineQueueItems()).filter(
          (item) => !discardedIds.has(item.id),
        );
        await persistQueueItems(remaining);
      });
    }
    await clearAllPopupDrafts();
    await clearCachedWorkspaceTags();
  } catch (err) {
    await restoreArtifactsSnapshot(artifacts).catch((rollbackErr) => {
      console.warn("[Inkade Clipper] Failed to compensate aborted discard:", rollbackErr);
    });
    throw err;
  }
}

function validateArtifactsForMigration(artifacts: ClipperScopeArtifacts): void {
  for (const item of artifacts.queue) {
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new Error("Cannot migrate invalid offline queue item");
    }
  }
  for (const entry of artifacts.drafts) {
    if (typeof entry.key !== "string" || !entry.draft || typeof entry.draft !== "object") {
      throw new Error("Cannot migrate invalid popup draft entry");
    }
  }
  for (const entry of artifacts.adeDrafts) {
    if (typeof entry.key !== "string" || typeof entry.prompt !== "string") {
      throw new Error("Cannot migrate invalid ADE draft entry");
    }
  }
  if (artifacts.tagCache !== null && !parseCachedWorkspaceTags(artifacts.tagCache)) {
    throw new Error("Cannot migrate invalid workspace tag cache");
  }
}

export interface ClipperMigrationTransaction {
  readonly rollback: () => Promise<void>;
}

/**
 * Validates and re-stamps every live artifact (queue, popup/ADE drafts, and tagCache) onto the
 * verified target scope, returning a rollback closure so a failed settings commit restores the
 * exact previous state. Only called after the gate proved same principal/workspace + write access.
 */
export async function migrateScopeArtifacts(
  artifacts: ClipperScopeArtifacts,
  toScopeKey: string,
): Promise<ClipperMigrationTransaction> {
  validateArtifactsForMigration(artifacts);
  const migratedIds = new Set(artifacts.queue.map((item) => item.id));
  const previousScopes = new Map<string, string | undefined>();
  for (const item of artifacts.queue) {
    previousScopes.set(item.id, item.targetScope);
  }
  const previousDrafts = await snapshotPopupDrafts();
  const previousAdeDrafts = await snapshotAdeDrafts();
  const previousTagCache = artifacts.tagCache;

  let queueUpdated = false;
  let draftsUpdated = false;
  let adeDraftsUpdated = false;
  let tagCacheUpdated = false;

  const rollback = async (): Promise<void> => {
    if (queueUpdated && previousScopes.size > 0) {
      await withOfflineQueueLock(async () => {
        const restored = (await loadOfflineQueueItems()).map((item) => {
          if (!previousScopes.has(item.id)) return item;
          const prevScope = previousScopes.get(item.id);
          if (prevScope === undefined) {
            const { targetScope: _omitted, ...withoutScope } = item;
            return withoutScope;
          }
          return { ...item, targetScope: prevScope };
        });
        await persistQueueItems(restored);
      });
    }
    if (draftsUpdated) {
      await replacePopupDrafts(previousDrafts);
    }
    if (adeDraftsUpdated) {
      await replaceAdeDrafts(previousAdeDrafts);
    }
    if (tagCacheUpdated) {
      if (previousTagCache) {
        await saveCachedWorkspaceTags(
          previousTagCache.tags,
          previousTagCache.scopeKey ?? artifacts.scopeKey,
        );
      } else {
        await clearCachedWorkspaceTags();
      }
    }
  };

  try {
    if (migratedIds.size > 0) {
      await withOfflineQueueLock(async () => {
        const next = (await loadOfflineQueueItems()).map((item) =>
          migratedIds.has(item.id) ? { ...item, targetScope: toScopeKey } : item,
        );
        await persistQueueItems(next);
      });
      queueUpdated = true;
    }
    if (artifacts.drafts.length > 0) {
      const merged = new Map<string, PopupDraftSnapshotEntry>();
      for (const entry of previousDrafts) merged.set(entry.key, entry);
      for (const entry of artifacts.drafts) merged.set(entry.key, entry);
      await replacePopupDrafts([...merged.values()]);
      draftsUpdated = true;
    }
    if (artifacts.adeDrafts.length > 0) {
      const merged = new Map<string, AdeDraftSnapshotEntry>();
      for (const entry of previousAdeDrafts) merged.set(entry.key, entry);
      for (const entry of artifacts.adeDrafts) merged.set(entry.key, entry);
      await replaceAdeDrafts([...merged.values()]);
      adeDraftsUpdated = true;
    }
    if (previousTagCache !== null) {
      await saveCachedWorkspaceTags(previousTagCache.tags, toScopeKey);
      tagCacheUpdated = true;
    }
  } catch (err) {
    await rollback().catch((rollbackErr) => {
      console.warn("[Inkade Clipper] Failed to roll back partial scope migration:", rollbackErr);
    });
    throw err;
  }

  return { rollback };
}

async function restoreSlotIntoScope(
  slot: ClipperScopeQuarantineSlot,
  stampScope: string | null,
): Promise<ClipperScopeRestoreSummary> {
  if (slot.queue.length > 0) {
    await withOfflineQueueLock(async () => {
      const live = await loadOfflineQueueItems();
      const byId = new Map<string, ClipperOfflineQueueItem>();
      for (const item of live) byId.set(item.id, item);
      for (const item of slot.queue) {
        if (byId.has(item.id)) continue;
        byId.set(
          item.id,
          stampScope === null ? { ...item } : { ...item, targetScope: stampScope },
        );
      }
      await persistQueueItems(capClipperQueueItems([...byId.values()]));
    });
  }

  if (slot.drafts.length > 0) {
    const liveDrafts = await snapshotPopupDrafts();
    const merged = new Map<string, PopupDraftSnapshotEntry>();
    for (const entry of liveDrafts) merged.set(entry.key, entry);
    for (const entry of slot.drafts) {
      if (!merged.has(entry.key)) merged.set(entry.key, entry);
    }
    await replacePopupDrafts([...merged.values()]);
  }

  if (slot.adeDrafts.length > 0) {
    const liveAde = await snapshotAdeDrafts();
    const merged = new Map<string, AdeDraftSnapshotEntry>();
    for (const entry of liveAde) merged.set(entry.key, entry);
    for (const entry of slot.adeDrafts) {
      if (!merged.has(entry.key)) merged.set(entry.key, entry);
    }
    await replaceAdeDrafts([...merged.values()]);
  }

  if (slot.tagCache) {
    await saveCachedWorkspaceTags(slot.tagCache.tags, stampScope);
  }

  return { queue: slot.queue.length, drafts: slot.drafts.length + slot.adeDrafts.length };
}

/**
 * Restores a sealed slot into the live state. Only reachable for the exact scope that sealed it
 * (or by an explicit export), so a different identity can never surface another identity's clips.
 */
export async function restoreQuarantineSlot(
  scopeKey: string | null,
): Promise<ClipperScopeRestoreSummary | null> {
  if (!scopeKey) return null;
  const slot = await readQuarantineSlot(scopeKey);
  if (!slot) return null;

  const restored = await restoreSlotIntoScope(
    slot,
    scopeKey === CLIPPER_UNCONFIGURED_SCOPE_KEY ? null : scopeKey,
  );
  await deleteQuarantineSlot(scopeKey);
  return restored;
}

/**
 * Verified cross-token recovery: re-stamps every sealed queue item onto the active scope and
 * releases the source slot. The caller must have already proven both identities belong to the
 * same principal in the same workspace and that the active token can write.
 */
export async function restoreQuarantineSlotToScope(
  sourceScopeKey: string,
  targetScopeKey: string,
): Promise<ClipperScopeRestoreSummary | null> {
  const slot = await readQuarantineSlot(sourceScopeKey);
  if (!slot) return null;

  const restored = await restoreSlotIntoScope(slot, targetScopeKey);
  await deleteQuarantineSlot(sourceScopeKey);
  return restored;
}

/**
 * Seals live queue items that belong to another scope (left behind by an interrupted change or a
 * downgrade). Runs on every background boot so a new identity never sees or replays them.
 */
export async function quarantineForeignScopeItems(
  activeScopeKey: string | null,
  nowIso: string = new Date().toISOString(),
): Promise<number> {
  const items = await loadOfflineQueueItems();
  const foreign = items.filter((item) => isForeignScopeQueueItem(item, activeScopeKey));
  if (foreign.length === 0) return 0;

  const groups = new Map<string, ClipperOfflineQueueItem[]>();
  for (const item of foreign) {
    const scopeKey = item.targetScope ?? CLIPPER_UNCONFIGURED_SCOPE_KEY;
    const group = groups.get(scopeKey) ?? [];
    group.push(item);
    groups.set(scopeKey, group);
  }
  for (const [scopeKey, queue] of groups) {
    await mergeQuarantineSlot({
      scopeKey,
      serverUrl: scopeServerUrl(scopeKey),
      archivedAt: nowIso,
      reason: "boot-reconcile",
      queue,
      drafts: [],
      adeDrafts: [],
      tagCache: null,
    });
  }

  const foreignIds = new Set(foreign.map((item) => item.id));
  await withOfflineQueueLock(async () => {
    const remaining = (await loadOfflineQueueItems()).filter((item) => !foreignIds.has(item.id));
    await persistQueueItems(remaining);
  });
  return foreign.length;
}

/**
 * Builds a verifiable JSON backup of one scope's unsent work. The checksum covers the payload so a
 * user (or a later import tool) can prove the exported bytes were not altered.
 */
export function buildScopeBackup(
  artifacts: ClipperScopeArtifacts,
  serverUrl: string,
  nowIso: string = new Date().toISOString(),
): ClipperScopeBackup {
  const payload = {
    queue: artifacts.queue,
    drafts: artifacts.drafts,
    adeDrafts: artifacts.adeDrafts,
    tagCache: artifacts.tagCache,
  };
  return {
    schema: "inkade.clipper.scope-backup.v1",
    exportedAt: nowIso,
    scopeKey: artifacts.scopeKey,
    serverUrl,
    counts: artifacts.counts,
    queue: artifacts.queue,
    drafts: artifacts.drafts,
    adeDrafts: artifacts.adeDrafts,
    tagCache: artifacts.tagCache,
    checksum: sha256Hex(JSON.stringify(payload)),
  };
}
