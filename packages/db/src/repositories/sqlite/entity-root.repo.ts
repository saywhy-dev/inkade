import { and, eq } from "drizzle-orm";
import type { EntityType, SpaceId, WorkspaceId } from "@inkade/core";
import type { InkadeSqliteDb } from "../../client.ts";
import { entityRoots } from "../../schema/sqlite.ts";
import type {
  EntityRootRecord,
  EntityRootRepo,
  RegisterEntityRootInput,
} from "../ports/entity.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";

export function registerEntityRootSync(
  db: InkadeSqliteDb,
  input: RegisterEntityRootInput,
): void {
  db.insert(entityRoots)
    .values({
      entityType: input.entityType,
      entityId: input.entityId,
      workspaceId: input.workspaceId,
      spaceId: input.spaceId,
      trashedAt: input.trashedAt ?? null,
    })
    .onConflictDoUpdate({
      target: [entityRoots.entityType, entityRoots.entityId],
      set: {
        workspaceId: input.workspaceId,
        spaceId: input.spaceId,
        trashedAt: input.trashedAt ?? null,
      },
    })
    .run();
}

export function updateEntityRootSpaceSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: EntityType,
  entityId: string,
  spaceId: SpaceId | null,
): void {
  db.update(entityRoots)
    .set({ spaceId })
    .where(
      and(
        eq(entityRoots.workspaceId, workspaceId),
        eq(entityRoots.entityType, entityType),
        eq(entityRoots.entityId, entityId),
      ),
    )
    .run();
}

export function markEntityRootTrashedSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: EntityType,
  entityId: string,
  trashedAt: string | null,
): void {
  db.update(entityRoots)
    .set({ trashedAt })
    .where(
      and(
        eq(entityRoots.workspaceId, workspaceId),
        eq(entityRoots.entityType, entityType),
        eq(entityRoots.entityId, entityId),
      ),
    )
    .run();
}

export function deleteEntityRootSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: EntityType,
  entityId: string,
): void {
  db.delete(entityRoots)
    .where(
      and(
        eq(entityRoots.workspaceId, workspaceId),
        eq(entityRoots.entityType, entityType),
        eq(entityRoots.entityId, entityId),
      ),
    )
    .run();
}

function mapRootRow(row: typeof entityRoots.$inferSelect): EntityRootRecord {
  return {
    entityType: row.entityType,
    entityId: row.entityId,
    workspaceId: row.workspaceId as WorkspaceId,
    spaceId: row.spaceId as SpaceId | null,
    trashedAt: row.trashedAt,
  };
}

export function createSqliteEntityRootRepo(ctx: SqliteRepoContext): EntityRootRepo {
  return {
    get(workspaceId, entityType, entityId) {
      return syncToPromise(() => {
        const row = ctx.db
          .select()
          .from(entityRoots)
          .where(
            and(
              eq(entityRoots.workspaceId, workspaceId),
              eq(entityRoots.entityType, entityType),
              eq(entityRoots.entityId, entityId),
            ),
          )
          .get();
        return row ? mapRootRow(row) : null;
      });
    },
    register(input) {
      return syncToPromise(() => {
        registerEntityRootSync(ctx.db, input);
      });
    },
    updateSpace(workspaceId, entityType, entityId, spaceId) {
      return syncToPromise(() => {
        updateEntityRootSpaceSync(ctx.db, workspaceId, entityType, entityId, spaceId);
      });
    },
    markTrashed(workspaceId, entityType, entityId, trashedAt) {
      return syncToPromise(() => {
        markEntityRootTrashedSync(ctx.db, workspaceId, entityType, entityId, trashedAt);
      });
    },
    delete(workspaceId, entityType, entityId) {
      return syncToPromise(() => {
        deleteEntityRootSync(ctx.db, workspaceId, entityType, entityId);
      });
    },
  };
}
