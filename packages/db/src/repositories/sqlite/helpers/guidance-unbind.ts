import { and, eq } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, CORE_ENTITY_TYPES } from "@inkade/core";
import { projects, spaces } from "../../../schema/sqlite.ts";
import { recordSyncChangeSync } from "../sync-tracker.ts";
import type { SqliteRepoContext } from "./common.ts";
import { syncObjectRootTitleTrustSync } from "./objects-root.ts";

/** Unbinds any Space/Project `guidanceDocId` pointing at `documentId` and records sync changes. */
export function unbindGuidanceRefsForDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  ts: string,
): void {
  const affectedSpaces = ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.guidanceDocId, documentId)))
    .all();
  if (affectedSpaces.length > 0) {
    ctx.db
      .update(spaces)
      .set({ guidanceDocId: null, updatedAt: ts })
      .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.guidanceDocId, documentId)))
      .run();
    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      affectedSpaces.map((s) => ({
        entityType: "space" as const,
        entityId: s.id,
        op: "put" as const,
        scopeRootType: "space" as const,
        scopeRootId: s.id,
        spaceId: asSpaceId(s.id),
        occurredAt: ts,
      })),
    );
  }
  const affectedProjects = ctx.db
    .select({ id: projects.id, spaceId: projects.spaceId, version: projects.version })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.guidanceDocId, documentId)))
    .all();
  if (affectedProjects.length > 0) {
    const wsId = asWorkspaceId(workspaceId);
    for (const p of affectedProjects) {
      const nextVersion = p.version + 1;
      ctx.db
        .update(projects)
        .set({ guidanceDocId: null, version: nextVersion, updatedAt: ts })
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, p.id)))
        .run();
      syncObjectRootTitleTrustSync(
        ctx.db,
        wsId,
        CORE_ENTITY_TYPES.byKey.Project,
        p.id,
        { version: nextVersion },
        ts,
      );
    }
    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      affectedProjects.map((p) => ({
        entityType: "project" as const,
        entityId: p.id,
        op: "put" as const,
        scopeRootType: "project" as const,
        scopeRootId: p.id,
        spaceId: asSpaceId(p.spaceId),
        occurredAt: ts,
      })),
    );
  }
}
