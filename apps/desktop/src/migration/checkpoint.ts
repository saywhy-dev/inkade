import type {
  MigrationCheckpoint,
  MigrationCheckpointStore,
  MigrationWrittenRange,
} from "./types.ts";
import type { OpenEntityType } from "@inkade/core";

/** Stable key for a durable checkpoint when the caller does not supply an explicit run id. */
export function resolveCheckpointKey(input: {
  readonly checkpointKey?: string | undefined;
  readonly clientId?: string | undefined;
  readonly checkpoint?: Partial<MigrationCheckpoint> | undefined;
}): string {
  return (
    input.checkpointKey ??
    input.clientId ??
    input.checkpoint?.clientId ??
    "default"
  );
}

/** Converts the exact set of applied entity ids into a compact, persistable range report. */
export function buildWrittenRanges(
  byType: ReadonlyMap<OpenEntityType, ReadonlySet<string>>,
): MigrationWrittenRange[] {
  const ranges: MigrationWrittenRange[] = [];
  for (const [entityType, ids] of byType.entries()) {
    if (ids.size === 0) continue;
    const sorted = [...ids].sort();
    ranges.push({
      entityType,
      count: sorted.length,
      firstId: sorted[0] ?? null,
      lastId: sorted.at(-1) ?? null,
      ids: sorted,
    });
  }
  return ranges.sort((a, b) => a.entityType.localeCompare(b.entityType));
}

export function recordWrittenEntityId(
  byType: Map<OpenEntityType, Set<string>>,
  entityType: OpenEntityType,
  entityId: string,
): void {
  let ids = byType.get(entityType);
  if (!ids) {
    ids = new Set<string>();
    byType.set(entityType, ids);
  }
  ids.add(entityId);
}

/** In-process store for tests and thin hosts that hand the checkpoint back to the caller. */
export class InMemoryMigrationCheckpointStore implements MigrationCheckpointStore {
  private readonly rows = new Map<string, MigrationCheckpoint>();

  load(key: string): Promise<Partial<MigrationCheckpoint> | null> {
    return Promise.resolve(this.rows.get(key) ?? null);
  }

  save(key: string, checkpoint: MigrationCheckpoint): Promise<void> {
    this.rows.set(key, checkpoint);
    return Promise.resolve();
  }
}
