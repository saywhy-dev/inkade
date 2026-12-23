import { and, asc, desc, eq, isNull } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  SYNC_CHANGELOG_OPS,
  type CreateMilestoneInput,
  type CreateProjectInput,
  type ProjectId,
  type ProjectMilestoneId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SyncChangelogOp,
  type UpdateMilestoneInput,
  type UpdateProjectInput,
  type WorkspaceId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { documents, projectMilestones, projects, spaces, tasks, workflowStates } from "../../../../schema/sqlite.ts";
import type { ListProjectsOptions } from "../work.store.ts";
import { assertValidGuidanceDocumentSync } from "../prose-tree/document-helpers.ts";
import {
  deleteObjectRootSync, syncObjectRootTitleTrustSync, syncObjectRootTrashStateSync, upsertObjectRootSync,
} from "../../helpers/objects-root.ts";
import {
  deleteEntitySearchIndexSync, migrateEntitySpaceSync, migrateProjectScopedMetadataSpaceSync,
  nowIso, syncToPromise, upsertSearchIndexAndFtsSync, type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapProjectMilestoneRow, mapProjectRow } from "../../mappers/work-items.ts";
import {
  listProjectTaskStats,
  type ListProjectTaskStatsOptions,
  type ProjectTaskStatsRow,
} from "../../project-stats.ts";
import { buildEntityScopeConditions } from "../../scope-pushdown.ts";
import {
  deleteScopeRootChildChecksumsSync, recordSyncChangeSync,
} from "../../sync-tracker.ts";
import { moveSpaceForProjectTasksSync } from "../../task-tree.ts";

function assertSpaceExistsSync(ctx: SqliteRepoContext, workspaceId: string, spaceId: string): void {
  const row = ctx.db.select({ id: spaces.id }).from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
  if (!row) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
}

function assertDocRefSync(
  ctx: SqliteRepoContext, workspaceId: string, docId: string | null | undefined, requireAttestedGuidance: boolean,
): void {
  if (!docId) return;
  if (requireAttestedGuidance) {
    assertValidGuidanceDocumentSync(ctx, workspaceId, docId);
    return;
  }
  const doc = ctx.db
    .select({ id: documents.id })
    .from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId))).get();
  if (!doc) throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
}

function assertUniqueSlugAndPrefixSync(
  ctx: SqliteRepoContext, workspaceId: string, slug: string, keyPrefix: string | null, excludeId?: string,
): void {
  const bySlug = ctx.db.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.slug, slug))).get();
  if (bySlug && bySlug.id !== excludeId) throw new InkadeError("CONFLICT", `Project slug "${slug}" already exists`);
  if (keyPrefix !== null) {
    const byPrefix = ctx.db.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.keyPrefix, keyPrefix))).get();
    if (byPrefix && byPrefix.id !== excludeId) throw new InkadeError("CONFLICT", `Project keyPrefix "${keyPrefix}" already exists`);
  }
}

function serializeOptionalJson(val: Record<string, unknown> | null | undefined, fallback: string | null): string | null {
  if (val === undefined) return fallback;
  return val ? JSON.stringify(val) : null;
}

function syncProjectIndexAndChangeSync(
  ctx: SqliteRepoContext, row: typeof projects.$inferSelect, op: SyncChangelogOp, ts: string,
): void {
  if (op === SYNC_CHANGELOG_OPS.byKey.Del) {
    deleteEntitySearchIndexSync(ctx.sqlite, "project", row.id);
  } else {
    upsertSearchIndexAndFtsSync(ctx.sqlite, {
      entityKey: `prj:${row.id}`, workspaceId: row.workspaceId, entityType: CORE_ENTITY_TYPES.byKey.Project,
      entitySubtype: row.status, entityId: row.id, scopeRootId: row.id,
      projectId: row.id, spaceId: row.spaceId, trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      trashedAt: row.archivedAt, updatedAt: row.updatedAt,
      title: `${row.keyPrefix} ${row.name}`, body: row.summary,
    });
  }
  recordSyncChangeSync(ctx.sqlite, row.workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: row.id, op, scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: row.id,
    spaceId: asSpaceId(row.spaceId), entitySubtype: row.status, occurredAt: ts,
  }], ts);
}

function emitMilestoneSync(
  ctx: SqliteRepoContext, workspaceId: string, milestoneId: string,
  projectId: string, spaceId: string, op: SyncChangelogOp, ts: string,
): void {
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.ProjectMilestone, entityId: milestoneId, op,
    scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: projectId, spaceId: asSpaceId(spaceId), occurredAt: ts,
  }], ts);
}

function requireProjectRowSync(ctx: SqliteRepoContext, workspaceId: string, projectId: string): typeof projects.$inferSelect {
  const row = ctx.db.select().from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).get();
  if (!row) throw new InkadeError("NOT_FOUND", `Project "${projectId}" not found`);
  return row;
}

export class ProjectOps {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listProjects(workspaceId: WorkspaceId, options?: ListProjectsOptions): Promise<readonly ProjectRecord[]> {
    return syncToPromise(() => {
      const conds = buildEntityScopeConditions(
        workspaceId, ["project"],
        { ...options?.scope, ...(options?.spaceId ? { spaceId: options.spaceId } : {}) },
        { workspaceCol: projects.workspaceId, spaceIdCol: projects.spaceId, entityIdCol: projects.id, fixedEntityType: CORE_ENTITY_TYPES.byKey.Project },
      );
      if (!conds) return [];
      if (options?.status) conds.push(eq(projects.status, options.status));
      if (!options?.includeArchived) conds.push(isNull(projects.archivedAt));
      return this.ctx.db.select().from(projects).where(and(...conds))
        .orderBy(asc(projects.sortOrder), desc(projects.updatedAt), asc(projects.id)).all().map(mapProjectRow);
    });
  }

  getProjectById(workspaceId: WorkspaceId, projectId: ProjectId): Promise<ProjectRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).get();
      return row ? mapProjectRow(row) : null;
    });
  }

  listProjectTaskStats(
    workspaceId: WorkspaceId,
    options?: ListProjectTaskStatsOptions,
  ): Promise<readonly ProjectTaskStatsRow[]> {
    return listProjectTaskStats(this.ctx, workspaceId, options);
  }

  getProjectBySlug(workspaceId: WorkspaceId, slug: string): Promise<ProjectRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.slug, slug.trim().toLowerCase()))).get();
      return row ? mapProjectRow(row) : null;
    });
  }

  getProjectByKeyPrefix(workspaceId: WorkspaceId, keyPrefix: string): Promise<ProjectRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.keyPrefix, keyPrefix.trim().toUpperCase()))).get();
      return row ? mapProjectRow(row) : null;
    });
  }

  createProject(
    workspaceId: WorkspaceId,
    input: CreateProjectInput & { readonly slug: string; readonly keyPrefix: string },
    options?: { readonly id?: ProjectId | undefined },
  ): Promise<ProjectRecord> {
    return this.ctx.tx.runAtomic(() => {
      assertSpaceExistsSync(this.ctx, workspaceId, input.spaceId);
      assertDocRefSync(this.ctx, workspaceId, input.descriptionDocId, false);
      assertDocRefSync(this.ctx, workspaceId, input.guidanceDocId, true);
      const slug = input.slug.trim().toLowerCase();
      const keyPrefix = input.keyPrefix.trim().toUpperCase();
      assertUniqueSlugAndPrefixSync(this.ctx, workspaceId, slug, keyPrefix);

      const ts = nowIso();
      const row: typeof projects.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.project), workspaceId, spaceId: input.spaceId,
        slug, keyPrefix, name: input.name.trim(), summary: input.summary ?? "",
        icon: input.icon ?? null, color: input.color ?? "indigo", status: input.status ?? "planned",
        leadId: input.leadId ?? null, descriptionDocId: input.descriptionDocId ?? null,
        guidanceDocId: input.guidanceDocId ?? null, startDate: input.startDate ?? null,
        targetDate: input.targetDate ?? null, propertiesJson: serializeOptionalJson(input.properties, null),
        sortOrder: input.sortOrder ?? 0, version: 1, archivedAt: null, createdAt: ts, updatedAt: ts,
      };
      upsertObjectRootSync(this.ctx.db, {
        entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: row.id, workspaceId, spaceId: asSpaceId(row.spaceId),
        trashedAt: null, title: row.name, summary: row.summary, icon: row.icon, version: row.version,
        createdAt: ts, updatedAt: ts,
      });
      this.ctx.db.insert(projects).values(row).run();
      syncProjectIndexAndChangeSync(this.ctx, row, "put", ts);
      return mapProjectRow(row);
    });
  }

  updateProject(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    input: UpdateProjectInput,
    options?: { readonly archivedAt?: string | undefined },
  ): Promise<ProjectRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireProjectRowSync(this.ctx, workspaceId, projectId);
      if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
        throw new InkadeError("VERSION_CONFLICT", `Version mismatch for project "${projectId}"`, { expectedVersion: input.expectedVersion, actualVersion: current.version });
      }
      const nextSpaceId = input.spaceId ?? current.spaceId;
      if (nextSpaceId !== current.spaceId) assertSpaceExistsSync(this.ctx, workspaceId, nextSpaceId);
      const nextSlug = input.slug !== undefined ? input.slug.trim().toLowerCase() : current.slug;
      if (nextSlug !== current.slug) assertUniqueSlugAndPrefixSync(this.ctx, workspaceId, nextSlug, null, projectId);
      if (input.descriptionDocId !== undefined) assertDocRefSync(this.ctx, workspaceId, input.descriptionDocId, false);
      if (input.guidanceDocId !== undefined) assertDocRefSync(this.ctx, workspaceId, input.guidanceDocId, true);

      const ts = nowIso();
      let nextArchivedAt = current.archivedAt;
      if (input.archived === true) nextArchivedAt = options?.archivedAt ?? current.archivedAt ?? ts;
      else if (input.archived === false) nextArchivedAt = null;

      const nextRow: typeof projects.$inferSelect = {
        ...current,
        spaceId: nextSpaceId, slug: nextSlug,
        name: input.name !== undefined ? input.name.trim() : current.name,
        summary: input.summary ?? current.summary,
        icon: input.icon !== undefined ? input.icon : current.icon,
        color: input.color ?? current.color, status: input.status ?? current.status,
        leadId: input.leadId !== undefined ? input.leadId : current.leadId,
        descriptionDocId: input.descriptionDocId !== undefined ? input.descriptionDocId : current.descriptionDocId,
        guidanceDocId: input.guidanceDocId !== undefined ? input.guidanceDocId : current.guidanceDocId,
        startDate: input.startDate !== undefined ? input.startDate : current.startDate,
        targetDate: input.targetDate !== undefined ? input.targetDate : current.targetDate,
        propertiesJson: serializeOptionalJson(input.properties, current.propertiesJson),
        sortOrder: input.sortOrder ?? current.sortOrder,
        archivedAt: nextArchivedAt, version: current.version + 1, updatedAt: ts,
      };
      this.ctx.db.update(projects).set({
        spaceId: nextRow.spaceId, slug: nextRow.slug, name: nextRow.name, summary: nextRow.summary,
        icon: nextRow.icon, color: nextRow.color, status: nextRow.status, leadId: nextRow.leadId,
        descriptionDocId: nextRow.descriptionDocId, guidanceDocId: nextRow.guidanceDocId,
        startDate: nextRow.startDate, targetDate: nextRow.targetDate,
        propertiesJson: nextRow.propertiesJson, sortOrder: nextRow.sortOrder,
        archivedAt: nextRow.archivedAt, version: nextRow.version, updatedAt: ts,
      }).where(eq(projects.id, projectId)).run();
      syncObjectRootTitleTrustSync(
        this.ctx.db,
        workspaceId,
        CORE_ENTITY_TYPES.byKey.Project,
        projectId,
        {
          title: nextRow.name,
          summary: nextRow.summary,
          icon: nextRow.icon,
          version: nextRow.version,
        },
        ts,
      );

      if (nextSpaceId !== current.spaceId) {
        const targetSpaceId = asSpaceId(nextSpaceId);
        migrateEntitySpaceSync(this.ctx, workspaceId, "project", [projectId], targetSpaceId, ts);
        moveSpaceForProjectTasksSync(this.ctx, workspaceId, projectId, targetSpaceId);
        migrateProjectScopedMetadataSpaceSync(
          this.ctx,
          workspaceId,
          projectId,
          targetSpaceId,
          nextRow.archivedAt !== null,
          ts,
        );
      }
      if (nextArchivedAt !== current.archivedAt) {
        syncObjectRootTrashStateSync(
          this.ctx.db,
          workspaceId,
          "project",
          projectId,
          nextArchivedAt,
          undefined,
          { updatedAt: ts, version: nextRow.version },
        );
      }
      syncProjectIndexAndChangeSync(this.ctx, nextRow, "put", ts);
      return mapProjectRow(nextRow);
    });
  }

  archiveProject(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    archivedAt?: string,
  ): Promise<ProjectRecord> {
    return this.updateProject(
      workspaceId,
      projectId,
      { archived: true },
      archivedAt !== undefined ? { archivedAt } : undefined,
    );
  }

  deleteProject(workspaceId: WorkspaceId, projectId: ProjectId): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireProjectRowSync(this.ctx, workspaceId, projectId);
      const refTask = this.ctx.db.select({ id: tasks.id }).from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.projectId, projectId))).get();
      if (refTask) throw new InkadeError("CONFLICT", `Cannot delete project "${projectId}" while tasks still reference it`);

      const milestoneRows = this.ctx.db.select({ id: projectMilestones.id }).from(projectMilestones)
        .where(and(eq(projectMilestones.workspaceId, workspaceId), eq(projectMilestones.projectId, projectId))).all();
      const stateConds = and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.scopeType, "project"), eq(workflowStates.scopeId, projectId));
      const stateRows = this.ctx.db.select({ id: workflowStates.id }).from(workflowStates).where(stateConds).all();

      const ts = nowIso();
      deleteScopeRootChildChecksumsSync(this.ctx.sqlite, workspaceId, "project", projectId);
      this.ctx.db.delete(workflowStates).where(stateConds).run();
      this.ctx.db.delete(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).run();
      deleteObjectRootSync(this.ctx.db, workspaceId, "project", projectId);

      const spaceId = asSpaceId(current.spaceId);
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        ...milestoneRows.map((m) => ({ entityType: "project_milestone" as const, entityId: m.id, op: "del" as const, scopeRootType: "project" as const, scopeRootId: projectId, spaceId, occurredAt: ts })),
        ...stateRows.map((s) => ({ entityType: "workflow_state" as const, entityId: s.id, op: "del" as const, scopeRootType: "workflow_state" as const, scopeRootId: s.id, spaceId, occurredAt: ts })),
      ], ts);
      syncProjectIndexAndChangeSync(this.ctx, current, "del", ts);
    });
  }

  listMilestones(workspaceId: WorkspaceId, projectId: ProjectId): Promise<readonly ProjectMilestoneRecord[]> {
    return syncToPromise(() =>
      this.ctx.db.select().from(projectMilestones)
        .where(and(eq(projectMilestones.workspaceId, workspaceId), eq(projectMilestones.projectId, projectId)))
        .orderBy(asc(projectMilestones.sortOrder), asc(projectMilestones.targetDate), asc(projectMilestones.id))
        .all().map(mapProjectMilestoneRow),
    );
  }

  getMilestoneById(workspaceId: WorkspaceId, milestoneId: ProjectMilestoneId): Promise<ProjectMilestoneRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(projectMilestones)
        .where(and(eq(projectMilestones.workspaceId, workspaceId), eq(projectMilestones.id, milestoneId))).get();
      return row ? mapProjectMilestoneRow(row) : null;
    });
  }

  createMilestone(
    workspaceId: WorkspaceId, projectId: ProjectId, input: CreateMilestoneInput,
    options?: { readonly id?: ProjectMilestoneId | undefined },
  ): Promise<ProjectMilestoneRecord> {
    return this.ctx.tx.runAtomic(() => {
      const project = requireProjectRowSync(this.ctx, workspaceId, projectId);
      const ts = nowIso();
      const row: typeof projectMilestones.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.projectMilestone),
        workspaceId, projectId, name: input.name.trim(), description: input.description ?? "",
        targetDate: input.targetDate ?? null, sortOrder: input.sortOrder ?? 0,
        completedAt: null, version: 1, createdAt: ts, updatedAt: ts,
      };
      this.ctx.db.insert(projectMilestones).values(row).run();
      emitMilestoneSync(this.ctx, workspaceId, row.id, projectId, project.spaceId, "put", ts);
      return mapProjectMilestoneRow(row);
    });
  }

  private buildMilestoneWhere(
    workspaceId: WorkspaceId,
    milestoneId: ProjectMilestoneId,
    projectId?: ProjectId,
  ) {
    return projectId !== undefined
      ? and(
          eq(projectMilestones.workspaceId, workspaceId),
          eq(projectMilestones.id, milestoneId),
          eq(projectMilestones.projectId, projectId),
        )
      : and(
          eq(projectMilestones.workspaceId, workspaceId),
          eq(projectMilestones.id, milestoneId),
        );
  }

  updateMilestone(
    workspaceId: WorkspaceId,
    milestoneId: ProjectMilestoneId,
    input: UpdateMilestoneInput,
    options?: { readonly projectId?: ProjectId | undefined },
  ): Promise<ProjectMilestoneRecord> {
    return this.ctx.tx.runAtomic(() => {
      const whereCond = this.buildMilestoneWhere(workspaceId, milestoneId, options?.projectId);
      const current = this.ctx.db.select().from(projectMilestones).where(whereCond).get();
      if (!current) throw new InkadeError("NOT_FOUND", `Milestone "${milestoneId}" not found`);
      if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
        throw new InkadeError("VERSION_CONFLICT", `Version mismatch for milestone "${milestoneId}"`);
      }
      const project = requireProjectRowSync(this.ctx, workspaceId, current.projectId);
      const ts = nowIso();
      let completedAt = current.completedAt;
      if (input.completed === true) completedAt = current.completedAt ?? ts;
      else if (input.completed === false) completedAt = null;

      const nextRow: typeof projectMilestones.$inferSelect = {
        ...current,
        name: input.name !== undefined ? input.name.trim() : current.name,
        description: input.description ?? current.description,
        targetDate: input.targetDate !== undefined ? input.targetDate : current.targetDate,
        sortOrder: input.sortOrder ?? current.sortOrder,
        completedAt,
        version: current.version + 1,
        updatedAt: ts,
      };
      this.ctx.db
        .update(projectMilestones)
        .set({
          name: nextRow.name,
          description: nextRow.description,
          targetDate: nextRow.targetDate,
          sortOrder: nextRow.sortOrder,
          completedAt: nextRow.completedAt,
          version: nextRow.version,
          updatedAt: ts,
        })
        .where(whereCond)
        .run();
      emitMilestoneSync(this.ctx, workspaceId, milestoneId, current.projectId, project.spaceId, "put", ts);
      return mapProjectMilestoneRow(nextRow);
    });
  }

  deleteMilestone(
    workspaceId: WorkspaceId,
    milestoneId: ProjectMilestoneId,
    options?: { readonly projectId?: ProjectId | undefined },
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const whereCond = this.buildMilestoneWhere(workspaceId, milestoneId, options?.projectId);
      const existing = this.ctx.db.select().from(projectMilestones).where(whereCond).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Milestone "${milestoneId}" not found`);
      const project = requireProjectRowSync(this.ctx, workspaceId, existing.projectId);
      const ts = nowIso();
      this.ctx.db.delete(projectMilestones).where(whereCond).run();
      emitMilestoneSync(this.ctx, workspaceId, milestoneId, existing.projectId, project.spaceId, "del", ts);
    });
  }
}

