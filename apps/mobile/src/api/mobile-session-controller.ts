import {
  SessionLifecycleController,
  type FenceReconciliationResult,
  type SessionIdentity,
} from "@inkade/client-runtime/controllers";
import { getMobileDraftSafetyController } from "../storage/draft-safety-store.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES } from "../storage/keys.ts";
import { listKvKeys, readKvString, removeKvKey } from "../storage/kv.ts";
import {
  inspectSingleMobileSyncNamespace,
  resolveMobileSyncDbName,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createMobilePlatformSessionAdapter,
  listTargetMobileDbNames,
  mobileLifecycleFenceState,
  resolveCurrentIdentityFromStore,
} from "./mobile-session-adapter.ts";
import { inspectPersistedFenceSync } from "./mobile-session-storage.ts";

function blockControllerIfFenceCorrupt(controller: SessionLifecycleController): boolean {
  const inspection = inspectPersistedFenceSync();
  if (inspection.status !== "corrupt") return false;
  controller.blockSharedWrites(
    `Shared writes blocked: persisted mobile generation fence is corrupt (${inspection.reason}): ${inspection.detail}`,
  );
  return true;
}

let activeController: SessionLifecycleController = new SessionLifecycleController({
  adapter: createMobilePlatformSessionAdapter(() => activeController.getGeneration()),
  initialIdentity: resolveCurrentIdentityFromStore(),
  initialGeneration: mobileLifecycleFenceState.lastKnownMaxGeneration,
});
blockControllerIfFenceCorrupt(activeController);

function createNextGenerationController(identity: SessionIdentity | null): SessionLifecycleController {
  const inspection = inspectPersistedFenceSync();
  if (inspection.status === "corrupt") {
    blockControllerIfFenceCorrupt(activeController);
    return activeController;
  }
  const persistedGen = inspection.status === "ok" ? inspection.fence.generation : 0;
  mobileLifecycleFenceState.lastKnownMaxGeneration = Math.max(
    mobileLifecycleFenceState.lastKnownMaxGeneration + 1,
    activeController.getGeneration() + 1,
    persistedGen + 1,
  );
  mobileLifecycleFenceState.frozenGeneration = null;
  activeController = new SessionLifecycleController({
    adapter: createMobilePlatformSessionAdapter(() => activeController.getGeneration()),
    initialIdentity: identity,
    initialGeneration: mobileLifecycleFenceState.lastKnownMaxGeneration,
  });
  return activeController;
}

function getIdentityKey(identity: SessionIdentity | null): string {
  if (!identity) return "";
  return `${identity.endpoint}|${identity.accountId}|${identity.sessionId}`;
}

function syncLifecycleControllerWithStore(): void {
  if (mobileLifecycleFenceState.controlledTransitionDepth > 0) return;
  if (blockControllerIfFenceCorrupt(activeController)) return;
  const nextIdentity = resolveCurrentIdentityFromStore();
  const snap = activeController.getSnapshot();
  if (snap.sharedWritesBlocked) return;
  const nextKey = getIdentityKey(nextIdentity);
  const currentKey = getIdentityKey(snap.identity);

  if (!nextIdentity) {
    if (snap.identity !== null && snap.phase === "active") {
      createNextGenerationController(null);
    }
    return;
  }

  if (snap.phase === "revoked" || snap.phase === "signed_out" || snap.phase === "cleanup_failed") {
    if (!snap.retryRequired) {
      createNextGenerationController(nextIdentity);
    }
    return;
  }

  if (snap.identity === null || currentKey !== nextKey) {
    createNextGenerationController(nextIdentity);
    return;
  }

  if (snap.identity.workspaceId !== nextIdentity.workspaceId) {
    activeController.setActiveIdentity(nextIdentity);
  }
}

useAppStore.subscribe(() => {
  syncLifecycleControllerWithStore();
});

export async function runControlledTransition<T>(task: () => Promise<T>): Promise<T> {
  mobileLifecycleFenceState.controlledTransitionDepth += 1;
  try {
    return await task();
  } finally {
    mobileLifecycleFenceState.controlledTransitionDepth = Math.max(
      0,
      mobileLifecycleFenceState.controlledTransitionDepth - 1,
    );
  }
}

export function getMobileSessionLifecycleController(): SessionLifecycleController {
  syncLifecycleControllerWithStore();
  return activeController;
}

export function getMobileLifecycleGeneration(): number {
  return getMobileSessionLifecycleController().getGeneration();
}

export function isMobileLifecycleWriteAllowed(namespace?: string): boolean {
  if (inspectPersistedFenceSync().status === "corrupt") {
    blockControllerIfFenceCorrupt(activeController);
    return false;
  }
  const controller = getMobileSessionLifecycleController();
  const gen = controller.getGeneration();
  if (
    mobileLifecycleFenceState.frozenGeneration !== null &&
    mobileLifecycleFenceState.frozenGeneration === gen
  ) {
    return false;
  }
  if (namespace !== undefined) {
    const normalizedDbName = resolveMobileSyncDbName(namespace);
    if (!controller.canWrite(gen, normalizedDbName)) {
      return false;
    }
  }
  return controller.canWrite(gen, namespace);
}

export async function reconcileMobileSessionFenceOnStartup(): Promise<FenceReconciliationResult> {
  const controller = getMobileSessionLifecycleController();
  const res = await controller.reconcilePersistedFence();
  mobileLifecycleFenceState.lastKnownMaxGeneration = Math.max(
    mobileLifecycleFenceState.lastKnownMaxGeneration,
    res.generation,
  );
  if (res.retryPending && res.quarantinedNamespaces.length > 0) {
    await controller.retryPendingRevocationWipe();
  }
  return res;
}

/**
 * Checks whether the current mobile session has unsynced SQLite mutations, conflicts, dead
 * letters, or local crash drafts (used to guard principal switches while `sessionExpired`).
 */
export async function hasMobileUnsyncedLocalWork(): Promise<boolean> {
  const snap = getMobileDraftSafetyController().getSnapshot();
  if (Object.values(snap.entities).some((entry) => entry.dirty)) {
    return true;
  }
  if (listKvKeys().some((key) => key.startsWith(MOBILE_KV_PREFIXES.crashDraft) && readKvString(key) !== null)) {
    return true;
  }
  const dbNames = await listTargetMobileDbNames();
  for (const dbName of dbNames) {
    try {
      const counts = await inspectSingleMobileSyncNamespace(dbName);
      if (
        counts.pending > 0 ||
        counts.conflicts > 0 ||
        counts.deadLetters > 0 ||
        counts.attachments > 0 ||
        counts.mergeReviews > 0
      ) {
        return true;
      }
    } catch {
      // intentional-fallback: treat unreadable namespace database as blocking unsynced work.
      return true;
    }
  }
  return false;
}

export function resetMobileSessionLifecycleForTesting(options?: {
  readonly preservePersistedFence?: boolean | undefined;
}): void {
  mobileLifecycleFenceState.frozenGeneration = null;
  mobileLifecycleFenceState.controlledTransitionDepth = 0;
  if (!options?.preservePersistedFence) {
    removeKvKey(MOBILE_KV_KEYS.sessionGenerationFence);
  }
  const inspection = options?.preservePersistedFence ? inspectPersistedFenceSync() : null;
  const initialGen = Math.max(1, inspection?.status === "ok" ? inspection.fence.generation : 1);
  mobileLifecycleFenceState.lastKnownMaxGeneration = initialGen;
  activeController = new SessionLifecycleController({
    adapter: createMobilePlatformSessionAdapter(() => activeController.getGeneration()),
    initialIdentity: resolveCurrentIdentityFromStore(),
    initialGeneration: initialGen,
  });
  if (inspection?.status === "corrupt") {
    activeController.blockSharedWrites(
      `Shared writes blocked: persisted mobile generation fence is corrupt (${inspection.reason}): ${inspection.detail}`,
    );
  }
}
