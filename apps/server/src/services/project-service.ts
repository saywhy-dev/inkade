import {
  createMilestoneInputSchema,
  createProjectInputSchema,
  InkadeError,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
  type CreateMilestoneInput,
  type CreateProjectInput,
  type ProjectId,
  type ProjectMilestoneId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type UpdateMilestoneInput,
  type UpdateProjectInput,
} from "@inkade/core";
import type { ListProjectsOptions } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import {
  assertValidProjectDescriptionDoc,
  assertValidProjectGuidanceDoc,
  attachProjectTaskStats,
  publishProjectEvent,
  resolveUniqueProjectKeyPrefix,
  resolveUniqueProjectSlug,
  type ProjectServiceDeps,
} from "./project-helpers.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
} from "./scope-guard.ts";

export type { ProjectServiceDeps };

export interface DeleteProjectResult {
  readonly deleted: true;
  readonly id: ProjectId;
}

export interface DeleteMilestoneResult {
  readonly deleted: true;
  readonly id: ProjectMilestoneId;
}

export class ProjectService {
  constructor(private readonly deps: ProjectServiceDeps) {}

  async listProjects(
    principal: Principal,
    options?: Omit<ListProjectsOptions, "scope">,
  ): Promise<readonly ProjectWithTaskStats[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (options?.spaceId) {
      if (!allSpaces.some((s) => s.id === options.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${options.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: "project", spaceId: options.spaceId },
        allSpaces,
      );
    }
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "project");
    if (pushdown.isEmpty) {
      return [];
    }
    const projects = await this.deps.projectRepo.listProjects(principal.workspaceId, {
      ...options,
      scope: pushdown.filter,
    });
    return attachProjectTaskStats(this.deps, principal, allSpaces, projects);
  }

  async getProject(principal: Principal, projectId: ProjectId): Promise<ProjectWithTaskStats> {
    const { project, allSpaces } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      projectId,
      "read",
    );
    const [enriched] = await attachProjectTaskStats(this.deps, principal, allSpaces, [project]);
    return enriched ?? { ...project, taskStats: { totalTaskCount: 0, completedTaskCount: 0 } };
  }

  async createProject(
    principal: Principal,
    rawInput: CreateProjectInput,
    ctx?: ExecutionContext,
  ): Promise<ProjectRecord> {
    assertNonEmptyWritePrincipal(principal, "create project");
    const parsed = createProjectInputSchema.parse(rawInput);
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (!allSpaces.some((s) => s.id === parsed.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "write",
      { entityType: "project", spaceId: parsed.spaceId },
      allSpaces,
    );

    await assertValidProjectDescriptionDoc(this.deps, principal, parsed.descriptionDocId);
    await assertValidProjectGuidanceDoc(this.deps, principal, "new", parsed.guidanceDocId);

    const created = await this.deps.tx.runInTx(async () => {
      const slug = await resolveUniqueProjectSlug(
        this.deps.projectRepo,
        principal,
        parsed.name,
        parsed.slug,
      );
      const keyPrefix = await resolveUniqueProjectKeyPrefix(
        this.deps.projectRepo,
        principal,
        parsed.name,
        parsed.keyPrefix,
      );
      return this.deps.projectRepo.createProject(principal.workspaceId, {
        ...parsed,
        slug,
        keyPrefix,
      });
    });

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "project.create",
        fallbackResource: "project",
        action: "project.create",
        resource: "project",
        spaceId: created.spaceId,
        summary: `Create project ${created.keyPrefix} (${created.name})`,
        reversible: true,
      },
      ctx,
    );
    publishProjectEvent(this.deps.sseHub, principal, "created", created, ctx);
    return created;
  }

  async updateProject(
    principal: Principal,
    projectId: ProjectId,
    rawInput: UpdateProjectInput,
    ctx?: ExecutionContext,
  ): Promise<ProjectRecord> {
    assertNonEmptyWritePrincipal(principal, "update project");
    const parsed = updateProjectInputSchema.parse(rawInput);
    const { project: existing, allSpaces } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      projectId,
      "write",
    );

    if (parsed.spaceId && parsed.spaceId !== existing.spaceId) {
      if (!allSpaces.some((s) => s.id === parsed.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "write",
        { entityType: "project", spaceId: parsed.spaceId },
        allSpaces,
      );
    }

    if (parsed.descriptionDocId !== undefined) {
      await assertValidProjectDescriptionDoc(this.deps, principal, parsed.descriptionDocId);
    }
    if (parsed.guidanceDocId !== undefined) {
      await assertValidProjectGuidanceDoc(this.deps, principal, projectId, parsed.guidanceDocId);
    }

    const updated = await this.deps.tx.runInTx(async () => {
      if (parsed.slug && parsed.slug !== existing.slug) {
        const collision = await this.deps.projectRepo.getProjectBySlug(
          principal.workspaceId,
          parsed.slug,
        );
        if (collision && collision.id !== projectId) {
          throw new InkadeError("CONFLICT", `Project slug "${parsed.slug}" already exists`);
        }
      }
      return this.deps.projectRepo.updateProject(principal.workspaceId, projectId, parsed);
    });

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "project.update",
        fallbackResource: "project",
        action: "project.update",
        resource: "project",
        spaceId: updated.spaceId,
        summary: `Update project ${updated.keyPrefix}`,
        reversible: true,
      },
      ctx,
    );
    publishProjectEvent(this.deps.sseHub, principal, "updated", updated, ctx);
    return updated;
  }

  async archiveProject(
    principal: Principal,
    projectId: ProjectId,
    ctx?: ExecutionContext,
  ): Promise<ProjectRecord> {
    assertNonEmptyWritePrincipal(principal, "archive project");
    await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      projectId,
      "soft_delete",
    );
    const archived = await this.deps.tx.runInTx(() =>
      this.deps.projectRepo.archiveProject(principal.workspaceId, projectId),
    );
    publishProjectEvent(this.deps.sseHub, principal, "archived", archived, ctx);
    return archived;
  }

  async deleteProject(
    principal: Principal,
    projectId: ProjectId,
    ctx?: ExecutionContext,
  ): Promise<DeleteProjectResult> {
    assertNonEmptyWritePrincipal(principal, "delete project");
    const { project } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      projectId,
      "hard_delete",
    );
    await this.deps.tx.runInTx(() =>
      this.deps.projectRepo.deleteProject(principal.workspaceId, projectId),
    );
    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "project.delete",
        fallbackResource: "project",
        action: "project.delete",
        resource: "project",
        spaceId: project.spaceId,
        summary: `Delete project ${project.keyPrefix}`,
        reversible: false,
      },
      ctx,
    );
    publishProjectEvent(this.deps.sseHub, principal, "deleted", project, ctx);
    return { deleted: true, id: projectId };
  }

  async listMilestones(
    principal: Principal,
    projectId: ProjectId,
  ): Promise<readonly ProjectMilestoneRecord[]> {
    await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      projectId,
      "read",
    );
    return this.deps.projectRepo.listMilestones(principal.workspaceId, projectId);
  }

  async createMilestone(
    principal: Principal,
    projectId: ProjectId,
    rawInput: CreateMilestoneInput,
    ctx?: ExecutionContext,
  ): Promise<ProjectMilestoneRecord> {
    assertNonEmptyWritePrincipal(principal, "create milestone");
    const parsed = createMilestoneInputSchema.parse({ ...rawInput, projectId });
    const { project } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      projectId,
      "write",
    );
    const milestone = await this.deps.tx.runInTx(() =>
      this.deps.projectRepo.createMilestone(principal.workspaceId, projectId, parsed),
    );
    publishProjectEvent(this.deps.sseHub, principal, "updated", project, ctx);
    return milestone;
  }

  async updateMilestone(
    principal: Principal,
    milestoneId: ProjectMilestoneId,
    rawInput: UpdateMilestoneInput,
    ctx?: ExecutionContext,
  ): Promise<ProjectMilestoneRecord> {
    assertNonEmptyWritePrincipal(principal, "update milestone");
    const parsed = updateMilestoneInputSchema.parse(rawInput);
    const existing = await this.deps.projectRepo.getMilestoneById(
      principal.workspaceId,
      milestoneId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Milestone "${milestoneId}" not found`);
    }
    const { project } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      existing.projectId,
      "write",
    );
    const updated = await this.deps.tx.runInTx(() =>
      this.deps.projectRepo.updateMilestone(principal.workspaceId, milestoneId, parsed),
    );
    publishProjectEvent(this.deps.sseHub, principal, "updated", project, ctx);
    return updated;
  }

  async deleteMilestone(
    principal: Principal,
    milestoneId: ProjectMilestoneId,
    ctx?: ExecutionContext,
  ): Promise<DeleteMilestoneResult> {
    assertNonEmptyWritePrincipal(principal, "delete milestone");
    const existing = await this.deps.projectRepo.getMilestoneById(
      principal.workspaceId,
      milestoneId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Milestone "${milestoneId}" not found`);
    }
    const { project } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      existing.projectId,
      "soft_delete",
    );
    await this.deps.tx.runInTx(() =>
      this.deps.projectRepo.deleteMilestone(principal.workspaceId, milestoneId),
    );
    publishProjectEvent(this.deps.sseHub, principal, "updated", project, ctx);
    return { deleted: true, id: milestoneId };
  }
}
