import { registerDefaultWebSyncSessionPurger } from "../sync-session-purge.ts";
import { purgeWebSessionsFenced } from "./web-session-lifecycle.ts";

/**
 * Destroys every known sync namespace via `SessionLifecycleController` fenced physical deletion
 * (OPFS SQLite + external blobs, IDB VFS/blobs, SW attachment caches, sidecars, and
 * `SyncNamespaceRegistry` entries only after verified removal). Throws with a durable retry
 * marker preserved when deletion fails.
 */
export async function purgeActiveWebSyncSessions(): Promise<void> {
  const outcome = await purgeWebSessionsFenced("token_revoked");
  if (!outcome.localCleared || outcome.retryRequired) {
    throw new Error(outcome.localError ?? "Physical sync session purge failed");
  }
}

registerDefaultWebSyncSessionPurger(purgeActiveWebSyncSessions);
