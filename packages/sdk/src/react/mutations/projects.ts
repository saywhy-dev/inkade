import type { UseMutationResult } from "@tanstack/react-query";
import {
  EMPTY_PROJECT_TASK_STATS,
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
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateProjectVariables {
  readonly projectId: ProjectId;
  readonly input: UpdateProjectInput;
}

export interface CreateProjectMilestoneVariables {
  readonly projectId: ProjectId;
  readonly input: CreateMilestoneInput;
}

export interface UpdateProjectMilestoneVariables {
  readonly milestoneId: ProjectMilestoneId;
  readonly projectId?: ProjectId | undefined;
  readonly input: UpdateMilestoneInput;
}

export interface DeleteProjectMilestoneVariables {
  readonly milestoneId: ProjectMilestoneId;
  readonly projectId: ProjectId | null;
}

export function useCreateProjectMutation(
  options?: InkadeMutationOptions<ProjectRecord, CreateProjectInput>,
): UseMutationResult<ProjectRecord, Error, CreateProjectInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.projects.create(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData<ProjectWithTaskStats>(inkadeQueryKeys.project(data.id), {
          ...data,
          taskStats: EMPTY_PROJECT_TASK_STATS,
        });
        return inkadeInvalidations.projectChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useUpdateProjectMutation(
  options?: InkadeMutationOptions<ProjectRecord, UpdateProjectVariables>,
): UseMutationResult<ProjectRecord, Error, UpdateProjectVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { projectId, input }) => client.projects.update(projectId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData<ProjectWithTaskStats>(inkadeQueryKeys.project(data.id), (prev) => ({
          ...data,
          taskStats: prev?.taskStats ?? EMPTY_PROJECT_TASK_STATS,
        }));
        return inkadeInvalidations.projectChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useArchiveProjectMutation(
  options?: InkadeMutationOptions<ProjectRecord, ProjectId>,
): UseMutationResult<ProjectRecord, Error, ProjectId> {
  return useInkadeMutation(
    {
      mutationFn: (client, projectId) => client.projects.archive(projectId),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData<ProjectWithTaskStats>(inkadeQueryKeys.project(data.id), (prev) => ({
          ...data,
          taskStats: prev?.taskStats ?? EMPTY_PROJECT_TASK_STATS,
        }));
        return inkadeInvalidations.projectChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useDeleteProjectMutation(
  options?: InkadeMutationOptions<{ readonly deleted: boolean; readonly id: ProjectId }, ProjectId>,
): UseMutationResult<{ readonly deleted: boolean; readonly id: ProjectId }, Error, ProjectId> {
  return useInkadeMutation(
    {
      mutationFn: (client, projectId) => client.projects.delete(projectId),
      onSuccessInvalidate: ({ variables: projectId, queryClient }) =>
        inkadeInvalidations.projectChanged(queryClient, projectId),
    },
    options,
  );
}

export function useCreateProjectMilestoneMutation(
  options?: InkadeMutationOptions<ProjectMilestoneRecord, CreateProjectMilestoneVariables>,
): UseMutationResult<ProjectMilestoneRecord, Error, CreateProjectMilestoneVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { projectId, input }) =>
        client.projects.createMilestone(projectId, input),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.projectChanged(queryClient, variables.projectId),
    },
    options,
  );
}

export function useUpdateProjectMilestoneMutation(
  options?: InkadeMutationOptions<ProjectMilestoneRecord, UpdateProjectMilestoneVariables>,
): UseMutationResult<ProjectMilestoneRecord, Error, UpdateProjectMilestoneVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { milestoneId, input }) =>
        client.projects.updateMilestone(milestoneId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.projectChanged(queryClient, variables.projectId ?? data.projectId),
    },
    options,
  );
}

export function useDeleteProjectMilestoneMutation(
  options?: InkadeMutationOptions<void, DeleteProjectMilestoneVariables>,
): UseMutationResult<void, Error, DeleteProjectMilestoneVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { milestoneId }) => client.projects.deleteMilestone(milestoneId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.projectChanged(queryClient, variables.projectId ?? undefined),
    },
    options,
  );
}
