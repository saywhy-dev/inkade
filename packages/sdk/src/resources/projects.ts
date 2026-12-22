import type {
  CreateMilestoneInput,
  CreateProjectInput,
  ProjectId,
  ProjectMilestoneId,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectWithTaskStats,
  ResolvedHierarchicalGuidance,
  UpdateMilestoneInput,
  UpdateProjectInput,
} from "@inkade/core";
import {
  DELETE_MILESTONE_ENDPOINT,
  DELETE_PROJECT_ENDPOINT,
  GET_PROJECTS_ENDPOINT,
  GET_PROJECT_ENDPOINT,
  GET_PROJECT_GUIDANCE_ENDPOINT,
  GET_PROJECT_MILESTONES_ENDPOINT,
  PATCH_MILESTONE_ENDPOINT,
  PATCH_PROJECT_ENDPOINT,
  POST_PROJECTS_ENDPOINT,
  POST_PROJECT_ARCHIVE_ENDPOINT,
  POST_PROJECT_MILESTONES_ENDPOINT,
  type ProjectsListQuery,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type ListProjectsParams = ProjectsListQuery;

export interface ProjectsResource {
  list(params?: ListProjectsParams): Promise<readonly ProjectWithTaskStats[]>;
  get(projectId: ProjectId): Promise<ProjectWithTaskStats>;
  create(
    input: CreateProjectInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<ProjectRecord>;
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
      const res = await transport.requestContract(GET_PROJECTS_ENDPOINT, {
        query: params,
      });
      return res.projects;
    },

    async get(projectId) {
      const res = await transport.requestContract(GET_PROJECT_ENDPOINT, {
        params: { id: projectId },
      });
      return res.project;
    },

    async create(input, options) {
      const res = await transport.requestContract(
        POST_PROJECTS_ENDPOINT,
        { body: input },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return res.project;
    },

    async update(projectId, input) {
      const res = await transport.requestContract(PATCH_PROJECT_ENDPOINT, {
        params: { id: projectId },
        body: input,
      });
      return res.project;
    },

    async archive(projectId) {
      const res = await transport.requestContract(POST_PROJECT_ARCHIVE_ENDPOINT, {
        params: { id: projectId },
      });
      return res.project;
    },

    delete(projectId) {
      return transport.requestContract(DELETE_PROJECT_ENDPOINT, {
        params: { id: projectId },
      });
    },

    async listMilestones(projectId) {
      const res = await transport.requestContract(GET_PROJECT_MILESTONES_ENDPOINT, {
        params: { id: projectId },
      });
      return res.milestones;
    },

    async createMilestone(projectId, input) {
      const res = await transport.requestContract(POST_PROJECT_MILESTONES_ENDPOINT, {
        params: { id: projectId },
        body: { ...input, projectId },
      });
      return res.milestone;
    },

    async updateMilestone(milestoneId, input) {
      const res = await transport.requestContract(PATCH_MILESTONE_ENDPOINT, {
        params: { id: milestoneId },
        body: input,
      });
      return res.milestone;
    },

    async deleteMilestone(milestoneId) {
      await transport.requestContract(DELETE_MILESTONE_ENDPOINT, {
        params: { id: milestoneId },
      });
    },

    getGuidance(projectId) {
      return transport.requestContract(GET_PROJECT_GUIDANCE_ENDPOINT, {
        params: { id: projectId },
      });
    },
  };
}
