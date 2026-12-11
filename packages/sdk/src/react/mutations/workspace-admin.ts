import type { UseMutationResult } from "@tanstack/react-query";
import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  AiSettingsRecord,
  ApiTokenId,
  ApiTokenRecord,
  AttachmentId,
  AttachmentRecord,
  BriefingJobId,
  CreateApiTokenInput,
  CreateBriefingJobInput,
  CreateSpaceInput,
  DocumentId,
  ReindexSearchResult,
  RunBriefingJobInput,
  SavedViewId,
  Space,
  SpaceId,
  SpacePropertySchema,
  TestEmbeddingInput,
  TestEmbeddingResult,
  UpdateAiSettingsInput,
  UpdateBriefingJobInput,
  UpdateSpaceInput,
  UpsertSpacePropertySchemaInput,
  UpsertWorkspaceTagInput,
} from "@inkade/core";
import type {
  CreateTokenResponse,
  DeleteWorkspaceTagResponse,
  UpdateWorkspaceTagResponse,
} from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateSpaceVariables {
  readonly spaceId: SpaceId;
  readonly input: UpdateSpaceInput;
}

export interface UpsertSpaceSchemaVariables {
  readonly spaceId: SpaceId;
  readonly input: UpsertSpacePropertySchemaInput;
}

export interface UpdateBriefingJobVariables {
  readonly jobId: BriefingJobId;
  readonly input: UpdateBriefingJobInput;
}

export interface RunBriefingJobVariables {
  readonly jobId: BriefingJobId;
  readonly input?: RunBriefingJobInput | undefined;
}

export interface UpdateTagVariables {
  readonly tag: string;
  readonly input: UpsertWorkspaceTagInput;
}

export interface BindAttachmentVariables {
  readonly attachmentId: AttachmentId;
  readonly documentId: DocumentId;
}

export function useCreateSpaceMutation(
  options?: InkadeMutationOptions<Space, CreateSpaceInput>,
): UseMutationResult<Space, Error, CreateSpaceInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.spaces.create(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.space(data.id), data);
        return inkadeInvalidations.spaceChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useUpdateSpaceMutation(
  options?: InkadeMutationOptions<Space, UpdateSpaceVariables>,
): UseMutationResult<Space, Error, UpdateSpaceVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { spaceId, input }) => client.spaces.update(spaceId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.space(data.id), data);
        return inkadeInvalidations.spaceChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useArchiveSpaceMutation(
  options?: InkadeMutationOptions<Space, SpaceId>,
): UseMutationResult<Space, Error, SpaceId> {
  return useInkadeMutation(
    {
      mutationFn: (client, spaceId) => client.spaces.archive(spaceId),
      onSuccessInvalidate: ({ variables: spaceId, queryClient }) =>
        inkadeInvalidations.spaceChanged(queryClient, spaceId),
    },
    options,
  );
}

export function useCreateTokenMutation(
  options?: InkadeMutationOptions<CreateTokenResponse, CreateApiTokenInput>,
): UseMutationResult<CreateTokenResponse, Error, CreateApiTokenInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.tokens.create(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tokenChanged(queryClient),
    },
    options,
  );
}

export function useRevokeTokenMutation(
  options?: InkadeMutationOptions<ApiTokenRecord, ApiTokenId>,
): UseMutationResult<ApiTokenRecord, Error, ApiTokenId> {
  return useInkadeMutation(
    {
      mutationFn: (client, tokenId) => client.tokens.revoke(tokenId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tokenChanged(queryClient),
    },
    options,
  );
}

export function useDeleteSavedViewMutation(
  options?: InkadeMutationOptions<void, SavedViewId>,
): UseMutationResult<void, Error, SavedViewId> {
  return useInkadeMutation(
    {
      mutationFn: (client, viewId) => client.savedViews.delete(viewId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.savedViewChanged(queryClient),
    },
    options,
  );
}

export function useUpsertSpaceSchemaMutation(
  options?: InkadeMutationOptions<SpacePropertySchema, UpsertSpaceSchemaVariables>,
): UseMutationResult<SpacePropertySchema, Error, UpsertSpaceSchemaVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { spaceId, input }) => client.spaces.upsertSchema(spaceId, input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.spaceSchemaChanged(queryClient),
    },
    options,
  );
}

export function useReindexSearchMutation(
  options?: InkadeMutationOptions<ReindexSearchResult, void>,
): UseMutationResult<ReindexSearchResult, Error, void> {
  return useInkadeMutation(
    {
      mutationFn: (client) => client.search.reindex(),
      onSuccessInvalidate: ({ queryClient }) => [
        ...inkadeInvalidations.workspaceCounters(queryClient),
        ...inkadeInvalidations.searchIndex(queryClient),
      ],
    },
    options,
  );
}

export function useUpdateAiSettingsMutation(
  options?: InkadeMutationOptions<AiSettingsRecord, UpdateAiSettingsInput>,
): UseMutationResult<AiSettingsRecord, Error, UpdateAiSettingsInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.ai.updateSettings(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.aiSettings(), data);
        return inkadeInvalidations.searchIndex(queryClient);
      },
    },
    options,
  );
}

export function useTestEmbeddingMutation(
  options?: InkadeMutationOptions<TestEmbeddingResult, TestEmbeddingInput | undefined>,
): UseMutationResult<TestEmbeddingResult, Error, TestEmbeddingInput | undefined> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.ai.testEmbedding(input ?? {}),
    },
    options,
  );
}

export function useCreateBriefingJobMutation(
  options?: InkadeMutationOptions<AgentBriefingJobRecord, CreateBriefingJobInput>,
): UseMutationResult<AgentBriefingJobRecord, Error, CreateBriefingJobInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.briefings.createJob(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.briefingChanged(queryClient),
    },
    options,
  );
}

export function useUpdateBriefingJobMutation(
  options?: InkadeMutationOptions<AgentBriefingJobRecord, UpdateBriefingJobVariables>,
): UseMutationResult<AgentBriefingJobRecord, Error, UpdateBriefingJobVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { jobId, input }) => client.briefings.updateJob(jobId, input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.briefingChanged(queryClient),
    },
    options,
  );
}

export function useDeleteBriefingJobMutation(
  options?: InkadeMutationOptions<
    { readonly deleted: true; readonly id: BriefingJobId },
    BriefingJobId
  >,
): UseMutationResult<{ readonly deleted: true; readonly id: BriefingJobId }, Error, BriefingJobId> {
  return useInkadeMutation(
    {
      mutationFn: (client, jobId) => client.briefings.deleteJob(jobId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.briefingChanged(queryClient),
    },
    options,
  );
}

export function useRunBriefingJobNowMutation(
  options?: InkadeMutationOptions<AgentBriefingRunRecord, RunBriefingJobVariables>,
): UseMutationResult<AgentBriefingRunRecord, Error, RunBriefingJobVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { jobId, input }) => client.briefings.runJobNow(jobId, input),
      onSuccessInvalidate: ({ data, queryClient }) => [
        ...inkadeInvalidations.briefingChanged(queryClient),
        ...inkadeInvalidations.auditChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient, {
          ...(data.documentId ? { documentId: data.documentId } : {}),
        }),
        ...inkadeInvalidations.outlineChanged(queryClient, data.documentId ?? undefined),
      ],
    },
    options,
  );
}

export function useUpdateTagMutation(
  options?: InkadeMutationOptions<UpdateWorkspaceTagResponse, UpdateTagVariables>,
): UseMutationResult<UpdateWorkspaceTagResponse, Error, UpdateTagVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { tag, input }) => client.tags.update(tag, input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tagsChanged(queryClient),
    },
    options,
  );
}

export function useDeleteTagMutation(
  options?: InkadeMutationOptions<DeleteWorkspaceTagResponse, string>,
): UseMutationResult<DeleteWorkspaceTagResponse, Error, string> {
  return useInkadeMutation(
    {
      mutationFn: (client, tag) => client.tags.delete(tag),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tagsChanged(queryClient),
    },
    options,
  );
}

export function useBindAttachmentMutation(
  options?: InkadeMutationOptions<AttachmentRecord, BindAttachmentVariables>,
): UseMutationResult<AttachmentRecord, Error, BindAttachmentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { attachmentId, documentId }) =>
        client.attachments.bindDocument(attachmentId, documentId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.attachmentBound(queryClient, variables.documentId),
    },
    options,
  );
}
