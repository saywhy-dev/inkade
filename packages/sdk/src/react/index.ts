export * from "./provider.tsx";
export {
  SyncEngineProvider,
  useOptionalSyncEngine,
  useRegisterActiveEditorRebase,
  useSyncEngine,
  useSyncEngineState,
  type SyncEngineContextValue,
  type SyncEngineProviderProps,
} from "./sync-provider.tsx";
export * from "./sync/index.ts";
export {
  executeQueryWithReplicaFallback,
  isOfflineOrNetworkFailure,
  type SyncReplicaQueryContext,
} from "./replica/replica-fallback.ts";
export {
  hydrateQueryClientFromReplica,
  type HydrateQueryClientFromReplicaOptions,
} from "./replica/replica-hydrate.ts";
export {
  readReplicaDocuments,
  readReplicaHighlights,
  type ReadReplicaDocumentsParams,
  type ReadReplicaSpacesOptions,
} from "./replica/replica-readers.ts";
export { readReplicaTasks } from "./replica/replica-tasks.ts";
export {
  applyLocalPreferencesPatch,
  createDefaultPreferencesLocalSnapshot,
  mergePreferencesPatches,
  reconcileRemotePreferences,
  shouldApplyRemotePreferences,
  type PreferencesLocalSnapshot,
  type PreferencesStorageAdapter,
} from "./preferences-sync-core.ts";
export {
  usePreferencesBidirectionalSync,
  type UsePreferencesBidirectionalSyncOptions,
  type UsePreferencesBidirectionalSyncResult,
} from "./preferences-sync.ts";
export * from "./queries/index.ts";
export * from "./mutations/index.ts";
export * from "./realtime.ts";
