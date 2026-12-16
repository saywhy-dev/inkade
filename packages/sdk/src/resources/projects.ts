import type {
  CreateMilestoneInput,
  CreateProjectInput,
  ProjectId,
  ProjectMilestoneId,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectStatus,
  ProjectWithTaskStats,
  ResolvedHierarchicalGuidance,
  SpaceId,
  UpdateMilestoneInput,
  UpdateProjectInput,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface ListProjectsParams {
  readonly spaceId?: SpaceId | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly includeArchived?: boolean | undefined;
}

export interface ProjectsResource {
  list(params?: ListProjectsParams): Promise<readonly ProjectWithTaskStats[]>;
  get(projectId: ProjectId): Promise<ProjectWithTaskStats>;
  create(input: CreateProjectInput): Promise<ProjectRecord>;
  update(projectId: ProjectId, input: UpdateProjectInput): Promise<ProjectRecord>;
  archive(projectId: ProjectId): Promise<ProjectRecord>;
  delete(projectId: ProjectId): Promise<{ readonly deleted: boolean; readonly id: ProjectId }>;
  listMilestones(projectId: ProjectId): Promise<readonly ProjectMilestoneRecord[]>;
  createMilestone(
    projectId: ProjectId,
    input: CreateMilestoneInput,
  ): Promise<ProjectMilestoneRecord>;
  updateMilestone(
    milestoneId: ProjectMilestoneId,
    input: UpdateMilestoneInput,
  ): Promise<ProjectMilestoneRecord>;
  deleteMilestone(milestoneId: ProjectMilestoneId): Promise<void>;
  getGuidance(projectId: ProjectId): Promise<ResolvedHierarchicalGuidance>;
}

export function createProjectsResource(transport: InkadeHttpTransport): ProjectsResource {
  return {
    async list(params = {}) {
      const query = buildQuery({
        spaceId: params.spaceId,
        status: params.status,
        includeArchived: params.includeArchived,
      });
      const res = await transport.requestJson<{ readonly projects: readonly ProjectWithTaskStats[] }>(
        `/api/v1/projects${query}`,
      );
      return res.projects;
    },

    async get(projectId) {
      const res = await transport.requestJson<{ readonly project: ProjectWithTaskStats }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
      );
      return res.project;
    },

    async create(input) {
      const res = await transport.requestJson<{ readonly project: ProjectRecord }>(
        "/api/v1/projects",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.project;
    },

    async update(projectId, input) {
      const res = await transport.requestJson<{ readonly project: ProjectRecord }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.project;
    },

    async archive(projectId) {
      const res = await transport.requestJson<{ readonly project: ProjectRecord }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/archive`,
        { method: "POST" },
      );
      return res.project;
    },

    delete(projectId) {
      return transport.requestJson<{ readonly deleted: boolean; readonly id: ProjectId }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
        { method: "DELETE" },
      );
    },

    async listMilestones(projectId) {
      const res = await transport.requestJson<{
        readonly milestones: readonly ProjectMilestoneRecord[];
      }>(`/api/v1/projects/${encodeURIComponent(projectId)}/milestones`);
      return res.milestones;
    },

    async createMilestone(projectId, input) {
      const res = await transport.requestJson<{ readonly milestone: ProjectMilestoneRecord }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/milestones`,
        { method: "POST", body: JSON.stringify({ ...input, projectId }) },
      );
      return res.milestone;
    },

    async updateMilestone(milestoneId, input) {
      const res = await transport.requestJson<{ readonly milestone: ProjectMilestoneRecord }>(
        `/api/v1/milestones/${encodeURIComponent(milestoneId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.milestone;
    },

    async deleteMilestone(milestoneId) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/milestones/${encodeURIComponent(milestoneId)}`,
        { method: "DELETE" },
      );
    },

    getGuidance(projectId) {
      return transport.requestJson<ResolvedHierarchicalGuidance>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/guidance`,
      );
    },
  };
}
