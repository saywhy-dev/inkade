/**
 * Facade for the Mode C local -> remote migration engine.
 * The implementation is split into cohesive stages under `./migration/`;
 * this module preserves the public import path and exports cleanly.
 */
/** Stable facade identifier used by diagnostics and tooling. */
export const MIGRATION_ENGINE_FACADE = "migration-engine" as const;

export { migrateLocalToRemote } from "./migration/migrate.ts";
export { LocalToRemoteMigrationError } from "./migration/types.ts";
export type {
  BlankRemoteSeedPolicy,
  AssignedTaskFieldsEntry,
  EntityTypeReconciliationEntry,
  LocalToRemoteMigrationMode,
  MigrationProgressPhase,
  MigrationProgressEvent,
  MigrationClientLike,
  MigrationCheckpoint,
  MigratedEntitiesBreakdown,
  MigrationReconciliationReport,
  MigrateLocalToRemoteInput,
  MigrateLocalToRemoteResult,
  MigrationErrorCode,
  MigrationTargetPreflight,
} from "./migration/types.ts";
