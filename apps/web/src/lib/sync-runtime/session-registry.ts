import {
  DexieOutboxStore,
  DexieReplicaStore,
  SyncNamespaceRegistry,
} from "@inkade/sync-engine/idb";
import { checkAccountSwitchGuard } from "@inkade/sync-engine";
import { purgeSwAttachmentCache } from "../pwa-update.ts";
import { registerWebSyncSessionPurger } from "../sync-session-purge.ts";
import { inspectLocalDraftRisk } from "../user-scoped-storage.ts";
import { createWebNamespaceStorage } from "./env-and-namespace.ts";
import type {
  ActiveWebSyncRuntimeHandle,
  SessionExitNamespaceRisk,
  SessionExitRiskReport,
} from "./types.ts";

const activeWebSyncRuntimes = new Set<ActiveWebSyncRuntimeHandle>();

export function trackActiveWebSyncRuntime(handle: ActiveWebSyncRuntimeHandle): void {
  activeWebSyncRuntimes.add(handle);
}

export function untrackActiveWebSyncRuntime(handle: ActiveWebSyncRuntimeHandle): void {
  activeWebSyncRuntimes.delete(handle);
}

export interface SessionPurgeTargets {
  /** Mounted runtimes, in creation order. */
  readonly runtimes: readonly ActiveWebSyncRuntimeHandle[];
  /** Every namespace a purge would clear (mounted runtimes + registry-known + last active). */
  readonly namespaces: readonly string[];
}

/**
 * Computes the exact set of namespaces a sign-out purge would clear, without mutating anything.
 * The guard inspects this same set, so "inspected" and "destroyed" can never drift apart.
 */
export function collectSessionPurgeTargets(): SessionPurgeTargets {
  const runtimes = [...activeWebSyncRuntimes];
  const namespaces = new Set<string>();
  for (const handle of runtimes) namespaces.add(handle.namespace);
  try {
    const storage = createWebNamespaceStorage();
    const registry = new SyncNamespaceRegistry({ storage });
    for (const meta of registry.listKnownNamespaces()) namespaces.add(meta.namespace);
    const lastActive = registry.getLastActiveNamespace();
    if (lastActive) namespaces.add(lastActive.namespace);
  } catch {
    // Storage access can be denied in restricted contexts; mounted runtimes stay inspectable.
  }
  return { runtimes, namespaces: [...namespaces] };
}

function isIndexedDbAvailable(): boolean {
  return typeof globalThis.indexedDB !== "undefined";
}

async function readNamespaceRisk(
  namespace: string,
  handle: ActiveWebSyncRuntimeHandle | undefined,
): Promise<SessionExitNamespaceRisk> {
  const empty: SessionExitNamespaceRisk = {
    namespace,
    pending: 0,
    conflicts: 0,
    deadLetters: 0,
    attachments: 0,
    mergeReviews: 0,
    total: 0,
  };
  let guard = null;
  if (handle) {
    guard = await checkAccountSwitchGuard(handle.outboxStore);
  } else if (isIndexedDbAvailable()) {
    const outbox = new DexieOutboxStore(namespace);
    try {
      await outbox.open();
      guard = await checkAccountSwitchGuard(outbox);
    } finally {
      await outbox.close().catch(() => undefined);
    }
  }
  if (!guard) return empty;
  const total =
    guard.pendingCount +
    guard.conflictCount +
    guard.deadLetterCount +
    guard.pendingBlobCount +
    guard.mergeReviewCount;
  return {
    namespace,
    pending: guard.pendingCount,
    conflicts: guard.conflictCount,
    deadLetters: guard.deadLetterCount,
    attachments: guard.pendingBlobCount,
    mergeReviews: guard.mergeReviewCount,
    total,
  };
}

/**
 * Scans every namespace and local draft slot that a session purge would destroy. Read-only: it
 * never clears, flushes or disposes anything, so it is safe to call while a guard dialog is open.
 */
export async function inspectSessionExitRisk(): Promise<SessionExitRiskReport> {
  const { runtimes, namespaces } = collectSessionPurgeTargets();
  const handleByNamespace = new Map(runtimes.map((handle) => [handle.namespace, handle]));
  const risks = await Promise.all(
    namespaces.map((namespace) => readNamespaceRisk(namespace, handleByNamespace.get(namespace))),
  );
  const localDrafts = inspectLocalDraftRisk().total;
  const totals = risks.reduce(
    (acc, risk) => ({
      pending: acc.pending + risk.pending,
      conflicts: acc.conflicts + risk.conflicts,
      deadLetters: acc.deadLetters + risk.deadLetters,
      attachments: acc.attachments + risk.attachments,
      mergeReviews: acc.mergeReviews + risk.mergeReviews,
    }),
    {
      pending: 0,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    },
  );
  const all =
    totals.pending +
    totals.conflicts +
    totals.deadLetters +
    totals.attachments +
    totals.mergeReviews +
    localDrafts;
  return {
    checkedAt: new Date().toISOString(),
    namespaces: risks,
    totals: { ...totals, localDrafts, all },
    blocked: all > 0,
  };
}

/**
 * Stops every active engine (timers, leadership and in-flight sync requests) for the exit decision
 * window. `stop()` also drains buffered drafts into the durable outbox, where the scan can see them.
 */
export async function freezeSessionExitWrites(): Promise<void> {
  await Promise.all(
    [...activeWebSyncRuntimes].map((handle) =>
      handle.freezeForSessionExit().catch(() => undefined),
    ),
  );
}

/** Restarts the engines so the user can keep syncing after cancelling the exit. */
export async function releaseSessionExitWrites(): Promise<void> {
  await Promise.all(
    [...activeWebSyncRuntimes].map((handle) =>
      handle.resumeAfterSessionExitGuard().catch(() => undefined),
    ),
  );
}

/**
 * Destroys every known sync namespace (IndexedDB replica + outbox, search index, service-worker
 * attachment cache) and the namespace registry. Only call this after the session-exit guard
 * reported a clear risk set or the user explicitly discarded, or from the forced-revocation path.
 */
export async function purgeActiveWebSyncSessions(): Promise<void> {
  const { runtimes, namespaces } = collectSessionPurgeTargets();
  activeWebSyncRuntimes.clear();

  for (const handle of runtimes) {
    try {
      await handle.purgeAndDispose();
    } catch {
      // Best-effort local store wipe during sign-out.
    }
  }

  try {
    const storage = createWebNamespaceStorage();
    const registry = new SyncNamespaceRegistry({ storage });
    for (const namespace of namespaces) {
      registry.removeNamespace(namespace);
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }

  for (const ns of namespaces) {
    try {
      await purgeSwAttachmentCache(ns);
    } catch {
      // Best-effort SW attachment cache purge.
    }
    if (isIndexedDbAvailable()) {
      try {
        const replica = new DexieReplicaStore(ns);
        await replica.clearAll();
        await replica.close();
      } catch {
        // Best-effort replica IDB wipe.
      }
      try {
        const outbox = new DexieOutboxStore(ns);
        await outbox.clearAll();
        await outbox.close();
      } catch {
        // Best-effort outbox IDB wipe.
      }
    }
  }
}

registerWebSyncSessionPurger(purgeActiveWebSyncSessions);
