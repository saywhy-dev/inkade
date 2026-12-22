import type { LocalVaultId } from "../storage/local-vault-id.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import {
  readLocalVaultRegistry,
  registerLocalVault,
  writeActiveSessionModeIntent,
} from "../storage/local-vault-registry.ts";

export interface ResolveOrCreateLocalVaultOptions {
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: string | undefined;
}

/**
 * Reuses the active standalone local vault if present, or creates and registers
 * a brand-new `local_vault_<ulid>` vault. Fails closed when the registry is corrupt
 * instead of overwriting existing user data pointers.
 */
export function ensureOrCreateActiveLocalVaultId(
  options?: ResolveOrCreateLocalVaultOptions,
): LocalVaultId {
  const registry = readLocalVaultRegistry(options?.readKey);
  if (registry.status === "corrupt") {
    throw new Error(
      `Local vault registry is corrupt (${registry.detail}); refusing to create or overwrite vault metadata`,
    );
  }
  if (registry.status === "ok" && registry.value.activeVaultId) {
    const activeEntry = registry.value.vaults.find(
      (entry) => entry.vaultId === registry.value.activeVaultId,
    );
    if (activeEntry && activeEntry.status === "active") {
      writeActiveSessionModeIntent("local_only", options?.writeKey);
      return activeEntry.vaultId;
    }
  }
  const freshVaultId = createLocalVaultId();
  registerLocalVault(freshVaultId, {
    setActive: true,
    nowIso: options?.nowIso,
    readKey: options?.readKey,
    writeKey: options?.writeKey,
  });
  writeActiveSessionModeIntent("local_only", options?.writeKey);
  return freshVaultId;
}
