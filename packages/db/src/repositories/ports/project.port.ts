import type {
  CreateMilestoneInput,
  CreateProjectInput,
  ProjectId,
  ProjectMilestoneId,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectStatus,
  SpaceId,
  UpdateMilestoneInput,
  UpdateProjectInput,
  WorkspaceId,
} from "@inkade/core";
import type { EntityScopePushdownFilter } from "../sqlite/scope-pushdown.ts";
import type {
  ListProjectTaskStatsOptions,
  ProjectTaskStatsRow,
} from "../sqlite/project-stats.ts";

export interface ListProjectsOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly includeArchived?: boolean | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
}

export interface ProjectRepo {
  listProjects(
    workspaceId: WorkspaceId,
    options?: ListProjectsOptions,
  ): Promise<readonly ProjectRecord[]>;
  listProjectTaskStats(
    workspaceId: WorkspaceId,
    options?: ListProjectTaskStatsOptions,
  ): Promise<readonly ProjectTaskStatsRow[]>;
  getProjectById(workspaceId: WorkspaceId, projectId: ProjectId): Promise<ProjectRecord | null>;
  getProjectBySlug(workspaceId: WorkspaceId, slug: string): Promise<ProjectRecord | null>;
  getProjectByKeyPrefix(
    workspaceId: WorkspaceId,
    keyPrefix: string,
  ): Promise<ProjectRecord | null>;
  createProject(
    workspaceId: WorkspaceId,
    input: CreateProjectInput & { readonly slug: string; readonly keyPrefix: string },
    options?: { readonly id?: ProjectId | undefined },
  ): Promise<ProjectRecord>;
  updateProject(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    input: UpdateProjectInput,
  ): Promise<ProjectRecord>;
  archiveProject(workspaceId: WorkspaceId, projectId: ProjectId): Promise<ProjectRecord>;
  deleteProject(workspaceId: WorkspaceId, projectId: ProjectId): Promise<void>;

  listMilestones(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
  ): Promise<readonly ProjectMilestoneRecord[]>;
  getMilestoneById(
    workspaceId: WorkspaceId,
    milestoneId: ProjectMilestoneId,
  ): Promise<ProjectMilestoneRecord | null>;
  createMilestone(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    input: CreateMilestoneInput,
    options?: { readonly id?: ProjectMilestoneId | undefined },
  ): Promise<ProjectMilestoneRecord>;
  updateMilestone(
    workspaceId: WorkspaceId,
    milestoneId: ProjectMilestoneId,
    input: UpdateMilestoneInput,
    options?: { readonly projectId?: ProjectId | undefined },
  ): Promise<ProjectMilestoneRecord>;
  deleteMilestone(
    workspaceId: WorkspaceId,
    milestoneId: ProjectMilestoneId,
    options?: { readonly projectId?: ProjectId | undefined },
  ): Promise<void>;
}
