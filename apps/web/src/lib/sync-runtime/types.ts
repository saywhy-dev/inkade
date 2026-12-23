import type { AttachmentId, WorkspaceId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import type {
  ObjectReplicaController,
  SessionExitBackupReceipt,
  SessionExitNamespaceRisk,
  SessionExitRiskReport,
  SessionExitRiskTotals,
  SupplementalEscapeDraft,
} from "@inkade/client-runtime/controllers";
import type {
  ActiveEditorRebaseBridge,
  ExternalBlobStorage,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxEscapeBundle,
  SqliteExecutor,
  SyncAuthAction,
  SyncEngine,
  SyncEngineState,
  SyncSearchIndex,
} from "@inkade/sync-engine";
import type {
  BroadcastChannelLike,
  BrowserSqliteDiagnosticsSnapshot,
  BrowserSqliteOpenOptions,
  KeyValueStorageLike,
  OutboxMigrationResult,
  PersistentStorageStatus,
  TabMutationRpcRequest,
  WebLockManagerLike,
  WorkerRpcPortLike,
} from "@inkade/sync-engine/browser";
import type { PrewarmedSyncSqliteWorkerHandle } from "./worker-prewarm.ts";
import type { WebStorageMigrationOptions } from "./web-storage-migration.ts";

export interface DomainMigrationCandidate {
  readonly previousNamespace: string;
  readonly previousOrigin: string;
  readonly nextOrigin: string;
  readonly serverInstanceId: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly needsOutboxTransfer: boolean;
}

export type WebSyncStartupErrorKind = "opfs_locked" | "storage_init_failed";

export interface WebSyncDegradedState {
  readonly degraded: boolean;
  readonly kind: WebSyncStartupErrorKind | null;
  readonly errorName: string | null;
  readonly errorMessage: string | null;
  readonly directOnlineFallback: boolean;
}

export interface WebSyncRuntimeSnapshot {
  readonly syncState: SyncEngineState;
  readonly authAction: SyncAuthAction | null;
  readonly domainMigration: DomainMigrationCandidate | null;
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
  readonly safariItpRisk: boolean;
  readonly persistentStorage: PersistentStorageStatus | null;
  readonly degradedState: WebSyncDegradedState;
}

export interface WebSyncRuntimeDiagnostics {
  readonly namespace: string;
  readonly sessionGeneration: number;
  readonly storageBackend: "sqlite-worker" | "sqlite-in-memory" | "custom" | "memory";
  readonly sqlite: BrowserSqliteDiagnosticsSnapshot | null;
}

export interface WindowSyncDiagnosticsHandle {
  inspect(namespace?: string): Promise<WebSyncRuntimeDiagnostics | null>;
  inspectAll(): Promise<readonly WebSyncRuntimeDiagnostics[]>;
  getActiveNamespaces(): readonly string[];
}

declare global {
  interface Window {
    __INKADE_SYNC_DIAGNOSTICS__?: WindowSyncDiagnosticsHandle | undefined;
  }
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
  readonly sqliteExecutor?: SqliteExecutor | undefined;
  readonly workerPortFactory?: (() => WorkerRpcPortLike) | undefined;
  readonly consumePrewarmedWorker?: (() => PrewarmedSyncSqliteWorkerHandle | null) | undefined;
  readonly sqliteOpenOptions?: Partial<BrowserSqliteOpenOptions> | undefined;
  readonly externalBlobStorage?: ExternalBlobStorage | undefined;
  readonly tabRpcChannelFactory?: ((name: string) => BroadcastChannelLike) | undefined;
  readonly onTabRpcMutation?:
    | ((tx: SqliteExecutor, request: TabMutationRpcRequest) => unknown)
    | undefined;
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
  /** Defers global window listeners and diagnostics/runtime tracking until `start()` commits. */
  readonly deferGlobalRegistrationUntilStart?: boolean | undefined;
  /** Optional overrides for the parameterized v3->v4 atomic physical storage migration hook. */
  readonly storageMigration?:
    | Partial<Omit<WebStorageMigrationOptions, "identity">>
    | undefined;
}

export interface ExportEscapeOptions {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}

export interface WebSyncRuntime {
  readonly namespace: string;
  readonly embed: boolean;
  readonly writerGeneration: number;
  readonly engine: SyncEngine;
  readonly objectReplica: ObjectReplicaController;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly domainMigrationCandidate: DomainMigrationCandidate | null;
  assertWriteAllowed(): void;
  start(): Promise<void>;
  dispose(): Promise<void>;
  getSnapshot(): WebSyncRuntimeSnapshot;
  subscribe(listener: (snapshot: WebSyncRuntimeSnapshot) => void): () => void;
  clearAuthAction(): void;
  resumeAfterRelogin(): Promise<void>;
  migrateFromPreviousNamespace(): Promise<OutboxMigrationResult>;
  flushAndCloseForUpdate(): Promise<void>;
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  exportSupplementalEscapeDrafts(): readonly SupplementalEscapeDraft[];
  exportEscapeZip(options?: ExportEscapeOptions): Promise<Uint8Array>;
  exportEscapeMarkdown(options?: ExportEscapeOptions): Promise<string>;
  inspectDiagnostics(): Promise<WebSyncRuntimeDiagnostics>;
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
  /** Stops active sync loop, resets disposable replica zone + search index, and re-bootstraps. */
  rebuildReplicaOnly(): Promise<void>;
  /** Structured export of every unsynced record of this namespace. */
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  /** Stops the engine and closes SQLite/OPFS/IDB/BroadcastChannel handles without wiping storage. */
  closeForStaleGeneration(): Promise<void>;
  purgeAndDispose: () => Promise<void>;
}

export type {
  SessionExitBackupReceipt,
  SessionExitNamespaceRisk,
  SessionExitRiskReport,
  SessionExitRiskTotals,
};
