import type { SessionIdentity } from "@inkade/client-runtime/controllers";
import {
  cancelWebSessionExitGuard,
  purgeWebSessionsFenced,
  purgeWebSessionsForIdentitySwitch,
  registerCustomWebSyncPurgerOverride,
} from "./sync-runtime/web-session-lifecycle.ts";

type WebSyncSessionPurger = () => Promise<void>;

let registeredCustomPurger: WebSyncSessionPurger | null = null;
let defaultPurger: WebSyncSessionPurger | null = null;

/**
 * Registers the active web sync session purge handler from `session-registry.ts`, or a test spy
 * override (passing `null` restores the default controller-fenced `SyncNamespaceRegistry` purge).
 */
export function registerWebSyncSessionPurger(purger: WebSyncSessionPurger | null): void {
  registeredCustomPurger = purger;
  registerCustomWebSyncPurgerOverride(purger);
}

/**
 * Registers the built-in runtime/registry purger without marking it as a custom test override.
 */
export function registerDefaultWebSyncSessionPurger(purger: WebSyncSessionPurger): void {
  defaultPurger = purger;
}

/**
 * Executes fenced session purge. Even on cold start before `WebSyncProvider` or `sync-runtime`
 * mounts, this never returns silently — it falls back directly to `SessionLifecycleController`
 * and `SyncNamespaceRegistry` to physically wipe replicas, outboxes, caches, and sidecars.
 */
export async function invokeRegisteredWebSyncSessionPurge(
  explicitIdentity?: SessionIdentity,
): Promise<void> {
  if (registeredCustomPurger) {
    await registeredCustomPurger();
    return;
  }
  if (defaultPurger && !explicitIdentity) {
    await defaultPurger();
    return;
  }
  const outcome = await purgeWebSessionsFenced("token_revoked", explicitIdentity);
  if (!outcome.localCleared || outcome.retryRequired) {
    throw new Error(outcome.localError ?? "Failed to physically purge local sync storage");
  }
}

export async function invokeRegisteredWebIdentitySwitchPurge(
  explicitIdentity?: SessionIdentity,
): Promise<void> {
  if (registeredCustomPurger) {
    await cancelWebSessionExitGuard().catch((error: unknown) => {
      console.warn("[sync-session-purge] failed cancelling guard around custom switch purger", error);
    });
    await registeredCustomPurger();
    return;
  }
  await purgeWebSessionsForIdentitySwitch(explicitIdentity);
}
