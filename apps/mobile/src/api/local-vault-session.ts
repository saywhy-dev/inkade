import { asSpaceId } from "@inkade/core";
import {
  createSyncRuntimeCoordinator,
  type ObjectReplicaController,
  type SyncRuntimeCoordinator,
} from "@inkade/client-runtime/controllers";
import type { InvalidationSink } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  LocalVaultBlobStore,
  type LocalVaultFileSystem,
} from "../storage/local-vault-blobs.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";
import {
  LocalVaultWriter,
  openLocalVaultStore,
  type LocalVaultStoreHandle,
} from "../storage/local-vault-store.ts";
import type { MobileSharedSyncStores } from "../storage/sync-sqlite-store.ts";

/**
 * First-class mobile session modes (Stage 4 · K08).
 * Never collapses offline/expired/blocked states into a fake `"connected"` session.
 */
export type MobileSessionMode =
  | "local_only"
  | "bound_online"
  | "bound_offline"
  | "auth_expired"
  | "protocol_blocked";

export interface DeriveMobileSessionModeInput {
  readonly hasRemoteCredentials: boolean;
  readonly hasActiveLocalVault: boolean;
  readonly isOnline: boolean;
  readonly sessionExpired: boolean;
  readonly protocolMismatchBlocked: boolean;
  readonly remoteBootSucceeded: boolean;
  readonly hasOfflineCachedWhoami: boolean;
}

/**
 * Pure session mode state-machine derivation matching G1 §1.2.
 * Returns `null` only on fresh unconfigured cold start (no credentials and no local vault).
 */
export function deriveMobileSessionMode(
  input: DeriveMobileSessionModeInput,
): MobileSessionMode | null {
  if (input.protocolMismatchBlocked) {
    return "protocol_blocked";
  }
  if (input.hasRemoteCredentials) {
    if (input.sessionExpired) {
      return "auth_expired";
    }
    if (input.remoteBootSucceeded && input.isOnline) {
      return "bound_online";
    }
    return "bound_offline";
  }
  if (input.hasActiveLocalVault) {
    return "local_only";
  }
  return null;
}

/**
 * In-memory principal descriptor for standalone local vaults.
 * Deliberately distinct from `WhoAmIScopeResponse` so local vaults never rely
 * on fake tokens, fake `local-auto` auth, or `createOfflineFallbackWhoami()`.
 */
export interface LocalVaultPrincipal {
  readonly kind: "local_vault";
  readonly vaultId: LocalVaultId;
  readonly canWrite: boolean;
}

export interface LocalVaultSession {
  readonly mode: "local_only";
  readonly vaultId: LocalVaultId;
  readonly dbName: string;
  readonly principal: LocalVaultPrincipal;
  readonly stores: MobileSharedSyncStores;
  readonly writer: LocalVaultWriter;
  readonly blobs: LocalVaultBlobStore;
  readonly coordinator: SyncRuntimeCoordinator;
  readonly observedReplicaStore: LocalReplicaStore;
  readonly replicaController: ObjectReplicaController;
  readonly handle: LocalVaultStoreHandle;
  dispose(): Promise<void>;
}

export interface CreateLocalVaultSessionInput {
  readonly vaultId: LocalVaultId;
  readonly invalidationSink?: InvalidationSink | undefined;
  readonly isWriteAllowed?: (() => boolean) | undefined;
  readonly storeHandle?: LocalVaultStoreHandle | undefined;
  readonly blobFs?: LocalVaultFileSystem | undefined;
}

/**
 * Creates a standalone `local_only` mobile runtime backed by `SyncRuntimeCoordinator`
 * with zero remote `SyncEngine`, zero HTTP/SSE transport, and zero credential access.
 */
export async function createLocalVaultSession(
  input: CreateLocalVaultSessionInput,
): Promise<LocalVaultSession> {
  const handle = input.storeHandle ?? (await openLocalVaultStore(input.vaultId));
  let disposed = false;

  const isWriteAllowed = (): boolean => {
    if (disposed || handle.readOnlyDueToSchemaMismatch || handle.isFrozen()) {
      return false;
    }
    if (!input.isWriteAllowed) {
      return true;
    }
    try {
      return input.isWriteAllowed() === true;
    } catch (err) {
      console.warn("[local-vault-session] isWriteAllowed threw; failing closed:", err);
      return false;
    }
  };

  const coordinator = createSyncRuntimeCoordinator({
    replicaStore: handle.stores.replicaStore,
    outboxStore: handle.stores.outboxStore,
    isWriteAllowed,
    ...(input.invalidationSink !== undefined
      ? { invalidationSink: input.invalidationSink }
      : {}),
  });

  const writer = new LocalVaultWriter({
    handle,
    isWriteAllowed,
    onReplicaChange: (event) => {
      if (!disposed) {
        coordinator.replicaController.handleReplicaChange({
          ...(event.upserts
            ? {
                upserts: event.upserts.map((u) => ({
                  entityType: u.entityType,
                  entityId: u.entityId,
                  ...(u.spaceId ? { spaceId: asSpaceId(u.spaceId) } : {}),
                  ...(u.scopeRootId ? { scopeRootId: u.scopeRootId } : {}),
                })),
              }
            : {}),
          ...(event.deletes ? { deletes: event.deletes } : {}),
          reason: event.reason,
        });
      }
    },
  });

  const blobs = new LocalVaultBlobStore({
    handle,
    isWriteAllowed,
    ...(input.blobFs ? { fs: input.blobFs } : {}),
  });

  const principal: LocalVaultPrincipal = {
    kind: "local_vault",
    vaultId: input.vaultId,
    get canWrite(): boolean {
      return !disposed && !handle.readOnlyDueToSchemaMismatch && !handle.isFrozen();
    },
  };

  return {
    mode: "local_only",
    vaultId: input.vaultId,
    dbName: handle.dbName,
    principal,
    stores: handle.stores,
    writer,
    blobs,
    coordinator,
    observedReplicaStore: coordinator.observedReplicaStore,
    replicaController: coordinator.replicaController,
    handle,
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      writer.markClosed();
      blobs.markClosed();
      coordinator.dispose();
      await handle.close();
    },
  };
}
