type WebSyncSessionPurger = () => Promise<void>;

let registeredPurger: WebSyncSessionPurger | null = null;

/**
 * Registers the active web sync session purge handler from `sync-runtime.ts` without
 * introducing a circular module dependency back from `api.ts`.
 */
export function registerWebSyncSessionPurger(purger: WebSyncSessionPurger): void {
  registeredPurger = purger;
}

/**
 * Invokes the registered web sync session purge handler if the sync runtime module has loaded.
 */
export async function invokeRegisteredWebSyncSessionPurge(): Promise<void> {
  if (!registeredPurger) return;
  await registeredPurger();
}
