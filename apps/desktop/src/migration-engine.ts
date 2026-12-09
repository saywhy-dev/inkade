/**
 * Facade for the Mode C local -> remote migration engine.
 * The implementation is split into cohesive stages under `./migration/`;
 * this module preserves the original public import path and exports verbatim.
 */
/** Stable facade identifier used by diagnostics and tooling. */
export const MIGRATION_ENGINE_FACADE = "migration-engine" as const;

export { migrateLocalToRemote } from "./migration/migrate.ts";
export { LocalToRemoteMigrationError } from "./migration/types.ts";
export type {
  LocalToRemoteMigrationMode,
  MigrationProgressPhase,
  MigrationProgressEvent,
  MigrationClientLike,
  MigrationCheckpoint,
  MigratedEntitiesBreakdown,
  MigrateLocalToRemoteInput,
  MigrateLocalToRemoteResult,
  MigrationErrorCode,
} from "./migration/types.ts";
