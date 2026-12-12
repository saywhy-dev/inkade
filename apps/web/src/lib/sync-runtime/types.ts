import type { AttachmentId, WorkspaceId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import type {
  ActiveEditorRebaseBridge,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxEscapeBundle,
  SyncAuthAction,
  SyncEngine,
  SyncEngineState,
  SyncSearchIndex,
} from "@inkade/sync-engine";
import type {
  DexieStoreOptions,
  KeyValueStorageLike,
  OutboxMigrationResult,
  PersistentStorageStatus,
  WebLockManagerLike,
} from "@inkade/sync-engine/idb";

export interface DomainMigrationCandidate {
  readonly previousNamespace: string;
  readonly previousOrigin: string;
  readonly nextOrigin: string;
  readonly serverInstanceId: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly needsOutboxTransfer: boolean;
}

export interface WebSyncRuntimeSnapshot {
  readonly syncState: SyncEngineState;
  readonly authAction: SyncAuthAction | null;
  readonly domainMigration: DomainMigrationCandidate | null;
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
  readonly safariItpRisk: boolean;
  readonly persistentStorage: PersistentStorageStatus | null;
}

export interface SafariItpDetectEnv {
  readonly userAgent?: string | undefined;
  readonly navigatorStandalone?: boolean | undefined;
  readonly displayModeStandalone?: boolean | undefined;
  readonly isTauri?: boolean | undefined;
}

export interface CreateWebSyncRuntimeOptions {
  readonly client: InkadeClient;
  readonly embed: boolean;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly principalId?: string | undefined;
  readonly serverInstanceId?: string | null | undefined;
  readonly serverOrigin?: string | undefined;
  readonly rebaseBridge?: ActiveEditorRebaseBridge | undefined;
  readonly onAuthAction?: ((action: SyncAuthAction) => void | Promise<void>) | undefined;
  readonly onQuotaDegraded?:
    | ((level: 0 | 1 | 2 | 3, error: unknown) => void | Promise<void>)
    | undefined;
  readonly initialOnline?: boolean | undefined;
  readonly localDebounceMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly fallbackPullIntervalMs?: number | undefined;
  readonly dexieOptions?: DexieStoreOptions | undefined;
  readonly webLocks?: WebLockManagerLike | null | undefined;
  readonly searchIndex?: SyncSearchIndex | undefined;
  readonly storeFactory?:
    | ((ns: string) => {
        readonly replicaStore: LocalReplicaStore;
        readonly outboxStore: LocalOutboxStore;
      })
    | undefined;
  readonly outboxFactory?: ((ns: string) => LocalOutboxStore) | undefined;
  readonly storage?: KeyValueStorageLike | undefined;
  readonly isAttachmentInUndoStack?: ((id: AttachmentId) => boolean) | undefined;
}

export interface ExportEscapeOptions {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}

export interface WebSyncRuntime {
  readonly namespace: string;
  readonly embed: boolean;
  readonly engine: SyncEngine;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly domainMigrationCandidate: DomainMigrationCandidate | null;
  start(): Promise<void>;
  dispose(): Promise<void>;
  getSnapshot(): WebSyncRuntimeSnapshot;
  subscribe(listener: (snapshot: WebSyncRuntimeSnapshot) => void): () => void;
  clearAuthAction(): void;
  resumeAfterRelogin(): Promise<void>;
  migrateFromPreviousNamespace(): Promise<OutboxMigrationResult>;
  flushAndCloseForUpdate(): Promise<void>;
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  exportEscapeZip(options?: ExportEscapeOptions): Promise<Uint8Array>;
  exportEscapeMarkdown(options?: ExportEscapeOptions): Promise<string>;
  detectSafariItpRisk(): boolean;
  getPersistentStorageStatus(): Promise<PersistentStorageStatus>;
  requestPersistentStorage(): Promise<PersistentStorageStatus>;
}

export interface ActiveWebSyncRuntimeHandle {
  readonly namespace: string;
  readonly embed: boolean;
  /** Durable outbox store of this namespace, inspected by the session-exit guard before any wipe. */
  readonly outboxStore: LocalOutboxStore;
  /** Stops timers/network and drains drafts: the exit decision window has no background writers. */
  freezeForSessionExit(): Promise<void>;
  /** Restarts the engine after a cancelled guard or before an explicit sync attempt. */
  resumeAfterSessionExitGuard(): Promise<void>;
  /** Drains buffered editor drafts into the durable outbox before inspection. */
  flushLocalDraftsNow(): Promise<void>;
  /** Runs a full push/pull cycle so pending work can reach the server before an exit. */
  syncNow(): Promise<void>;
  /** Structured export of every unsynced record of this namespace. */
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  purgeAndDispose: () => Promise<void>;
}

/** Per-namespace risk bucket inspected before a session purge. */
export interface SessionExitNamespaceRisk {
  readonly namespace: string;
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  readonly total: number;
}

export interface SessionExitRiskTotals {
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  /** Unsynced drafts and queued items held in `localStorage` for the active identity. */
  readonly localDrafts: number;
  readonly all: number;
}

/**
 * Immutable snapshot of everything a session purge would destroy. `blocked` is true whenever any
 * bucket is non-zero, so callers must never wipe local stores from a blocked report.
 */
export interface SessionExitRiskReport {
  readonly checkedAt: string;
  readonly namespaces: readonly SessionExitNamespaceRisk[];
  readonly totals: SessionExitRiskTotals;
  readonly blocked: boolean;
}
