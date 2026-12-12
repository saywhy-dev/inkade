import { sha256Hex } from "@inkade/core/clipper-lite";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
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
  saveCachedWorkspaceTags,
} from "../shared/storage/tag-cache.ts";
import type { CachedWorkspaceTags, ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import {
  assertSavedOfflineQueue,
  capClipperQueueItems,
  getOfflineQueueBadgeCount,
  updateOfflineBadge,
} from "./offline-queue-policy.ts";
import { withOfflineQueueLock } from "./offline-queue/storage.ts";

const QUARANTINE_VERSION = 1;

export type ClipperScopeQuarantineReason = "connection-change" | "boot-reconcile";

/** Per-bucket counts of everything that belongs to one connection scope. */
export interface ClipperScopeArtifactCounts {
  readonly pending: number;
  readonly retryWait: number;
  readonly deadLetter: number;
  readonly evicted: number;
  readonly drafts: number;
  readonly total: number;
}

export interface ClipperScopeRestoreSummary {
  readonly queue: number;
  readonly drafts: number;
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
  readonly checksum: string;
}

interface QuarantineRegistry {
  readonly version: number;
  readonly slots: Record<string, ClipperScopeQuarantineSlot>;
}

function emptyCounts(): ClipperScopeArtifactCounts {
  return { pending: 0, retryWait: 0, deadLetter: 0, evicted: 0, drafts: 0, total: 0 };
}

export function summarizeScopeArtifacts(
  queue: readonly ClipperOfflineQueueItem[],
  draftCount: number,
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
  return { ...counts, drafts: draftCount, total: queue.length + draftCount };
}

function scopeServerUrl(scopeKey: string): string {
  const separator = scopeKey.lastIndexOf("::");
  return separator > 0 ? scopeKey.slice(0, separator) : "";
}

function normalizeQueueItem(raw: unknown): ClipperOfflineQueueItem | null {
  const record = asRecord<ClipperOfflineQueueItem>(raw);
  if (!record || typeof record.id !== "string" || typeof record.kind !== "string") return null;
  return record;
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

function normalizeSlot(raw: unknown, scopeKey: string): ClipperScopeQuarantineSlot | null {
  const record = asRecord<Partial<ClipperScopeQuarantineSlot>>(raw);
  if (!record || record.scopeKey !== scopeKey) return null;
  const queue = Array.isArray(record.queue)
    ? record.queue.map(normalizeQueueItem).filter((item): item is ClipperOfflineQueueItem => item !== null)
    : [];
  return {
    scopeKey,
    serverUrl: typeof record.serverUrl === "string" ? record.serverUrl : scopeServerUrl(scopeKey),
    archivedAt: typeof record.archivedAt === "string" ? record.archivedAt : new Date(0).toISOString(),
    reason: record.reason === "boot-reconcile" ? "boot-reconcile" : "connection-change",
    queue,
    drafts: normalizeDraftEntries(record.drafts),
    adeDrafts: normalizeAdeDraftEntries(record.adeDrafts),
    tagCache: record.tagCache && typeof record.tagCache === "object" ? record.tagCache : null,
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
): Promise<ClipperScopeQuarantineSlot> {
  const registry = await loadQuarantineRegistry();
  const existing = registry.slots[slot.scopeKey];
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
  };
  await writeQuarantineRegistry({
    version: QUARANTINE_VERSION,
    slots: { ...registry.slots, [slot.scopeKey]: merged },
  });
  return merged;
}

async function removeQuarantineSlot(scopeKey: string): Promise<void> {
  const registry = await loadQuarantineRegistry();
  if (!(scopeKey in registry.slots)) return;
  const slots = { ...registry.slots };
  delete slots[scopeKey];
  await writeQuarantineRegistry({ version: QUARANTINE_VERSION, slots });
}

async function persistQueueItems(next: readonly ClipperOfflineQueueItem[]): Promise<void> {
  assertSavedOfflineQueue(await saveOfflineQueueItems(next));
  await updateOfflineBadge(getOfflineQueueBadgeCount(next));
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
  return {
    scopeKey,
    queue,
    drafts,
    adeDrafts,
    tagCache: await loadCachedWorkspaceTags(),
    counts: summarizeScopeArtifacts(queue, drafts.length + adeDrafts.length),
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

/** Explicit, user-confirmed give-up: deletes the live artifacts of the previous scope. */
export async function discardScopeArtifacts(artifacts: ClipperScopeArtifacts): Promise<void> {
  const discardedIds = new Set(artifacts.queue.map((item) => item.id));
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
}

/**
 * Re-stamps every live artifact onto the verified target scope. Only called after the gate proved
 * the new connection is the same principal in the same workspace with write permission.
 */
export async function migrateScopeArtifacts(
  artifacts: ClipperScopeArtifacts,
  toScopeKey: string,
): Promise<void> {
  const migratedIds = new Set(artifacts.queue.map((item) => item.id));
  if (migratedIds.size === 0) return;
  await withOfflineQueueLock(async () => {
    const next = (await loadOfflineQueueItems()).map((item) =>
      migratedIds.has(item.id) ? { ...item, targetScope: toScopeKey } : item,
    );
    await persistQueueItems(next);
  });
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

  if (slot.queue.length > 0) {
    await withOfflineQueueLock(async () => {
      const live = await loadOfflineQueueItems();
      const byId = new Map<string, ClipperOfflineQueueItem>();
      for (const item of live) byId.set(item.id, item);
      for (const item of slot.queue) {
        if (byId.has(item.id)) continue;
        byId.set(
          item.id,
          scopeKey === CLIPPER_UNCONFIGURED_SCOPE_KEY
            ? { ...item }
            : { ...item, targetScope: scopeKey },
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
    await saveCachedWorkspaceTags(slot.tagCache.tags);
  }

  await removeQuarantineSlot(scopeKey);
  return { queue: slot.queue.length, drafts: slot.drafts.length + slot.adeDrafts.length };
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
  const foreign = items.filter((item) => {
    if (item.targetScope === undefined) return false;
    if (item.targetScope === CLIPPER_UNCONFIGURED_SCOPE_KEY) return activeScopeKey !== null;
    return item.targetScope !== activeScopeKey;
  });
  if (foreign.length === 0) return 0;

  const groups = new Map<string, ClipperOfflineQueueItem[]>();
  for (const item of foreign) {
    const scopeKey = item.targetScope as string;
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
    checksum: sha256Hex(JSON.stringify(payload)),
  };
}
