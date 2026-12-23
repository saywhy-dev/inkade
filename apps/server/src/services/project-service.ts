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
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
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

/** Project list filters, derived from the kernel store so no legacy port type leaks out. */
type ListProjectsOptions = NonNullable<
  Parameters<InkadeDbKernel["work"]["listProjects"]>[1]
>;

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
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    if (options?.spaceId) {
      if (!allSpaces.some((s) => s.id === options.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${options.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: options.spaceId },
        allSpaces,
      );
    }
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "project");
    if (pushdown.isEmpty) {
      return [];
    }
    const projects = await this.deps.kernel.work.listProjects(principal.workspaceId, {
      ...options,
      scope: pushdown.filter,
    });
    return attachProjectTaskStats(this.deps.kernel, principal, allSpaces, projects);
  }

  async getProject(principal: Principal, projectId: ProjectId): Promise<ProjectWithTaskStats> {
    const { project, allSpaces } = await loadAuthorizedProject(
      this.deps.kernel,
      principal,
      projectId,
      "read",
    );
    const [enriched] = await attachProjectTaskStats(this.deps.kernel, principal, allSpaces, [project]);
    return enriched ?? { ...project, taskStats: { totalTaskCount: 0, completedTaskCount: 0 } };
  }

  async createProject(
    principal: Principal,
    rawInput: CreateProjectInput,
    ctx?: ExecutionContext,
  ): Promise<ProjectRecord> {
    assertNonEmptyWritePrincipal(principal, "create project");
    const parsed = createProjectInputSchema.parse(rawInput);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    if (!allSpaces.some((s) => s.id === parsed.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: parsed.spaceId },
      allSpaces,
    );

    await assertValidProjectDescriptionDoc(this.deps.kernel, principal, parsed.descriptionDocId);
    await assertValidProjectGuidanceDoc(this.deps.kernel, principal, "new", parsed.guidanceDocId);

    const created = await this.deps.kernel.withTx(async () => {
      const slug = await resolveUniqueProjectSlug(
        this.deps.kernel,
        principal,
        parsed.name,
        parsed.slug,
      );
      const keyPrefix = await resolveUniqueProjectKeyPrefix(
        this.deps.kernel,
        principal,
        parsed.name,
        parsed.keyPrefix,
      );
      return this.deps.kernel.work.createProject(principal.workspaceId, {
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
      this.deps.kernel,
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
        { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: parsed.spaceId },
        allSpaces,
      );
    }

    if (parsed.descriptionDocId !== undefined) {
      await assertValidProjectDescriptionDoc(this.deps.kernel, principal, parsed.descriptionDocId);
    }
    if (parsed.guidanceDocId !== undefined) {
      await assertValidProjectGuidanceDoc(this.deps.kernel, principal, projectId, parsed.guidanceDocId);
    }

    const updated = await this.deps.kernel.withTx(async () => {
      if (parsed.slug && parsed.slug !== existing.slug) {
        const collision = await this.deps.kernel.work.getProjectBySlug(
          principal.workspaceId,
          parsed.slug,
        );
        if (collision && collision.id !== projectId) {
          throw new InkadeError("CONFLICT", `Project slug "${parsed.slug}" already exists`);
        }
      }
      return this.deps.kernel.work.updateProject(principal.workspaceId, projectId, parsed);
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
      this.deps.kernel,
      principal,
      projectId,
      "soft_delete",
    );
    const archived = await this.deps.kernel.withTx(() =>
      this.deps.kernel.work.archiveProject(principal.workspaceId, projectId),
    );
    publishProjectEvent(this.deps.sseHub, principal, "archived", archived, ctx);
    return archived;
  }

  async deleteProject(
    principal: Principal,
    projectId: ProjectId,
    ctx?: ExecutionContext,
  ): Promise<DeleteProjectResult> {
    const { project } = await loadAuthorizedProject(
      this.deps.kernel,
      principal,
      projectId,
      "hard_delete",
    );
    await this.deps.kernel.withTx(() =>
      this.deps.kernel.work.deleteProject(principal.workspaceId, projectId),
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
      this.deps.kernel,
      principal,
      projectId,
      "read",
    );
    return this.deps.kernel.work.listMilestones(principal.workspaceId, projectId);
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
      this.deps.kernel,
      principal,
      projectId,
      "write",
    );
    const milestone = await this.deps.kernel.withTx(() =>
      this.deps.kernel.work.createMilestone(principal.workspaceId, projectId, parsed),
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
    const existing = await this.deps.kernel.work.getMilestoneById(
      principal.workspaceId,
      milestoneId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Milestone "${milestoneId}" not found`);
    }
    const { project } = await loadAuthorizedProject(
      this.deps.kernel,
      principal,
      existing.projectId,
      "write",
    );
    const updated = await this.deps.kernel.withTx(() =>
      this.deps.kernel.work.updateMilestone(principal.workspaceId, milestoneId, parsed),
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
    const existing = await this.deps.kernel.work.getMilestoneById(
      principal.workspaceId,
      milestoneId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Milestone "${milestoneId}" not found`);
    }
    const { project } = await loadAuthorizedProject(
      this.deps.kernel,
      principal,
      existing.projectId,
      "soft_delete",
    );
    await this.deps.kernel.withTx(() =>
      this.deps.kernel.work.deleteMilestone(principal.workspaceId, milestoneId),
    );
    publishProjectEvent(this.deps.sseHub, principal, "updated", project, ctx);
    return { deleted: true, id: milestoneId };
  }
}
