import {
  DexieOutboxStore,
  DexieReplicaStore,
  SyncNamespaceRegistry,
} from "@inkade/sync-engine/idb";
import { purgeSwAttachmentCache } from "../pwa-update.ts";
import { registerWebSyncSessionPurger } from "../sync-session-purge.ts";
import { createWebNamespaceStorage } from "./env-and-namespace.ts";
import type { ActiveWebSyncRuntimeHandle } from "./types.ts";

const activeWebSyncRuntimes = new Set<ActiveWebSyncRuntimeHandle>();

export function trackActiveWebSyncRuntime(handle: ActiveWebSyncRuntimeHandle): void {
  activeWebSyncRuntimes.add(handle);
}

export function untrackActiveWebSyncRuntime(handle: ActiveWebSyncRuntimeHandle): void {
  activeWebSyncRuntimes.delete(handle);
}

/**
 * Stops and wipes every active web sync runtime (IndexedDB replica, outbox, search index,
 * SW attachment cache, and namespace registry) on explicit sign-out so a subsequent account
 * on the same browser never inherits prior data or pending mutations.
 */
export async function purgeActiveWebSyncSessions(): Promise<void> {
  const runtimes = [...activeWebSyncRuntimes];
  activeWebSyncRuntimes.clear();
  const purgedNamespaces = new Set<string>();

  for (const handle of runtimes) {
    purgedNamespaces.add(handle.namespace);
    try {
      await handle.purgeAndDispose();
    } catch {
      // Best-effort local store wipe during sign-out.
    }
  }

  try {
    const storage = createWebNamespaceStorage();
    const registry = new SyncNamespaceRegistry({ storage });
    for (const meta of registry.listKnownNamespaces()) {
      purgedNamespaces.add(meta.namespace);
      registry.removeNamespace(meta.namespace);
    }
    const lastActive = registry.getLastActiveNamespace();
    if (lastActive) {
      purgedNamespaces.add(lastActive.namespace);
      registry.removeNamespace(lastActive.namespace);
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }

  for (const ns of purgedNamespaces) {
    try {
      await purgeSwAttachmentCache(ns);
    } catch {
      // Best-effort SW attachment cache purge.
    }
    if (typeof globalThis.indexedDB !== "undefined") {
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
