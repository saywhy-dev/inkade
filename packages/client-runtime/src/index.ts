export {
  DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS,
  DEFAULT_QUERY_GC_TIME_MS,
  DOCUMENT_DETAIL_GC_TIME_MS,
  InkadeSdkProvider,
  installBoundedDocumentDetailCache,
  useInkadeClient,
  useInkadeSseDefaults,
  useOptionalInkadeSdkContext,
  type BoundedDocumentDetailCacheOptions,
  type InkadeSdkContextValue,
  type InkadeSdkProviderProps,
  type InkadeSdkSseDefaults,
} from "@inkade/sdk/react";
export {
  isRealtimeReplicaFresh,
  SyncEngineProvider,
  useOptionalSyncEngine,
  useRegisterActiveEditorRebase,
  useSyncEngine,
  useSyncEngineSelector,
  useSyncEngineState,
  useSyncProtocolMismatch,
  type HydrationScheduler,
  type SyncEngineContextValue,
  type SyncEngineProviderProps,
  type SyncProtocolMismatchController,
  type SyncRealtimeFreshnessController,
  type SyncRealtimeFreshnessState,
} from "./sync-provider.tsx";
export * from "./sync/index.ts";
export {
  DEFAULT_REPLICA_FALLBACK_STALE_TIME,
  executeReplicaFirstQuery,
  isOfflineOrNetworkFailure,
  resolveReplicaFirstStaleTime,
  useRealtimeReplicaFresh,
  type ExecuteReplicaFirstQueryOptions,
  type SyncReplicaQueryContext,
} from "./replica/replica-fallback.ts";
export { isReplicaFirstSyncedEntity } from "./replica/synced-entity-registry.ts";
export {
  hydrateQueryClientFromReplica,
  type HydrateQueryClientFromReplicaOptions,
} from "./replica/replica-hydrate.ts";
export {
  syncTaskCachesFromReplica,
  type CacheSyncSetOptions,
} from "./replica/replica-cache-sync.ts";
export {
  buildReplicaEntityRecord,
  readReplicaDailyOutline,
  readReplicaDocument,
  readReplicaDocumentPage,
  readReplicaDocuments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaOutlineNodes,
  readReplicaProjects,
  readReplicaPropertySchemas,
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
  readReplicaWorkflowStates,
  readReplicaWorkspaceTags,
  type ReadReplicaDocumentsParams,
  type ReadReplicaEntityCommentsFilter,
  type ReadReplicaEntityLinksParams,
  type ReadReplicaProjectsParams,
  type ReadReplicaPropertySchemasParams,
  type ReadReplicaSpacesOptions,
  type ReadReplicaWorkflowStatesParams,
  type ReplicaEntityWriteMeta,
} from "./replica/replica-readers.ts";
export {
  readReplicaProjectsWithTaskStats,
  readReplicaProjectWithTaskStats,
} from "./replica/replica-project-stats.ts";
export {
  readReplicaTask,
  readReplicaTaskPage,
  readReplicaTasks,
  readReplicaTaskSubtasks,
  type ReplicaTaskPage,
} from "./replica/replica-tasks.ts";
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
export * from "./session-capabilities.ts";
export * from "./realtime.ts";
export * from "./adapters/index.ts";
