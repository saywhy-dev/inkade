import {
  useMutation,
  useQueryClient,
  type UseMutationOptions,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  AiSettingsRecord,
  AuditBatchId,
  BatchRollbackInput,
  BatchRollbackResult,
  BriefingJobId,
  CalendarSubId,
  CalendarSubscription,
  ContextPack,
  ContextPackId,
  CreateBriefingJobInput,
  CreateCalendarSubscriptionInput,
  CreateContextPackInput,
  CreateHighlightCommentInput,
  CreatePublicSiteInput,
  CreateShareLinkInput,
  DocumentHighlight,
  DocumentId,
  DocumentRecord,
  HighlightComment,
  HighlightId,
  PublicSite,
  PublicSiteId,
  ReindexSearchResult,
  RunBriefingJobInput,
  SavedViewId,
  SendHighlightToAgentInput,
  SendHighlightToAgentResult,
  ShareLink,
  ShareLinkId,
  Space,
  SpaceId,
  SpacePropertySchema,
  TestEmbeddingInput,
  TestEmbeddingResult,
  UpdateAiSettingsInput,
  UpdateBriefingJobInput,
  UpdateCalendarSubscriptionInput,
  UpdateContextPackInput,
  UpdatePublicSiteInput,
  UpsertSpacePropertySchemaInput,
} from "@inkade/core";
import type {
  LinkDocumentTargetResponse,
  SyncCalendarSubscriptionResponse,
} from "../client.ts";
import { inkadeInvalidations, inkadeQueryKeys } from "../query-keys.ts";
import { useInkadeClient } from "./provider.tsx";

export interface DeleteDocumentMutationVariables {
  readonly documentId: DocumentId;
  readonly hard?: boolean | undefined;
}

export interface UpdateCalendarSubscriptionVariables {
  readonly subscriptionId: CalendarSubId;
  readonly input: UpdateCalendarSubscriptionInput;
}

export interface UpdateContextPackVariables {
  readonly packId: ContextPackId;
  readonly input: UpdateContextPackInput;
}

export function useRestoreDocumentMutation(
  options?: Omit<UseMutationOptions<DocumentRecord, Error, DocumentId>, "mutationFn">,
): UseMutationResult<DocumentRecord, Error, DocumentId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (documentId) => client.documents.restore(documentId),
    onSuccess: async (data, documentId, onMutateResult, context) => {
      await Promise.all(
        inkadeInvalidations.documentChanged(queryClient, { documentId }),
      );
      await options?.onSuccess?.(data, documentId, onMutateResult, context);
    },
  });
}

export function useDeleteDocumentMutation(
  options?: Omit<
    UseMutationOptions<
      { readonly deleted: boolean; readonly id: DocumentId } | { readonly document: DocumentRecord },
      Error,
      DeleteDocumentMutationVariables
    >,
    "mutationFn"
  >,
): UseMutationResult<
  { readonly deleted: boolean; readonly id: DocumentId } | { readonly document: DocumentRecord },
  Error,
  DeleteDocumentMutationVariables
> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ documentId, hard }) => client.documents.delete(documentId, { hard }),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(
        inkadeInvalidations.documentChanged(queryClient, {
          documentId: variables.documentId,
        }),
      );
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export interface RollbackAuditBatchVariables {
  readonly batchId: AuditBatchId;
  readonly input?: BatchRollbackInput | undefined;
}

export function useRollbackAuditBatchMutation(
  options?: Omit<UseMutationOptions<BatchRollbackResult, Error, RollbackAuditBatchVariables>, "mutationFn">,
): UseMutationResult<BatchRollbackResult, Error, RollbackAuditBatchVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ batchId, input }) => client.auditLogs.rollbackBatch(batchId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all([
        ...inkadeInvalidations.auditChanged(queryClient),
        ...inkadeInvalidations.briefingChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient),
        ...inkadeInvalidations.outlineChanged(queryClient),
      ]);
      for (const item of data.items) {
        queryClient.setQueryData(inkadeQueryKeys.document(item.documentId), item.document);
        await Promise.all([
          ...inkadeInvalidations.documentChanged(queryClient, {
            documentId: item.documentId,
          }),
          ...inkadeInvalidations.outlineChanged(queryClient, item.documentId),
        ]);
      }
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useArchiveSpaceMutation(
  options?: Omit<UseMutationOptions<Space, Error, SpaceId>, "mutationFn">,
): UseMutationResult<Space, Error, SpaceId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (spaceId) => client.spaces.archive(spaceId),
    onSuccess: async (data, spaceId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.spaceChanged(queryClient, spaceId));
      await options?.onSuccess?.(data, spaceId, onMutateResult, context);
    },
  });
}

export function useDeleteSavedViewMutation(
  options?: Omit<UseMutationOptions<void, Error, SavedViewId>, "mutationFn">,
): UseMutationResult<void, Error, SavedViewId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (viewId) => client.savedViews.delete(viewId),
    onSuccess: async (data, viewId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.savedViewChanged(queryClient));
      await options?.onSuccess?.(data, viewId, onMutateResult, context);
    },
  });
}

export function useCreateShareLinkMutation(
  options?: Omit<UseMutationOptions<ShareLink, Error, CreateShareLinkInput>, "mutationFn">,
): UseMutationResult<ShareLink, Error, CreateShareLinkInput> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.shareLinks.create(input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.shareLinkChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useRevokeShareLinkMutation(
  options?: Omit<UseMutationOptions<ShareLink, Error, ShareLinkId>, "mutationFn">,
): UseMutationResult<ShareLink, Error, ShareLinkId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (shareLinkId) => client.shareLinks.revoke(shareLinkId),
    onSuccess: async (data, shareLinkId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.shareLinkChanged(queryClient));
      await options?.onSuccess?.(data, shareLinkId, onMutateResult, context);
    },
  });
}

export interface UpsertSpaceSchemaVariables {
  readonly spaceId: SpaceId;
  readonly input: UpsertSpacePropertySchemaInput;
}

export function useUpsertSpaceSchemaMutation(
  options?: Omit<
    UseMutationOptions<SpacePropertySchema, Error, UpsertSpaceSchemaVariables>,
    "mutationFn"
  >,
): UseMutationResult<SpacePropertySchema, Error, UpsertSpaceSchemaVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ spaceId, input }) => client.spaces.upsertSchema(spaceId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.spaceSchemaChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useReindexSearchMutation(
  options?: Omit<UseMutationOptions<ReindexSearchResult, Error, void>, "mutationFn">,
): UseMutationResult<ReindexSearchResult, Error, void> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: () => client.search.reindex(),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all([
        ...inkadeInvalidations.workspaceCounters(queryClient),
        ...inkadeInvalidations.searchIndex(queryClient),
      ]);
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useUpdateAiSettingsMutation(
  options?: Omit<UseMutationOptions<AiSettingsRecord, Error, UpdateAiSettingsInput>, "mutationFn">,
): UseMutationResult<AiSettingsRecord, Error, UpdateAiSettingsInput> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.ai.updateSettings(input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      queryClient.setQueryData(inkadeQueryKeys.aiSettings(), data);
      await Promise.all(inkadeInvalidations.searchIndex(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useTestEmbeddingMutation(
  options?: Omit<
    UseMutationOptions<TestEmbeddingResult, Error, TestEmbeddingInput | undefined>,
    "mutationFn"
  >,
): UseMutationResult<TestEmbeddingResult, Error, TestEmbeddingInput | undefined> {
  const client = useInkadeClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.ai.testEmbedding(input ?? {}),
  });
}

export function useCreateContextPackMutation(
  options?: Omit<UseMutationOptions<ContextPack, Error, CreateContextPackInput>, "mutationFn">,
): UseMutationResult<ContextPack, Error, CreateContextPackInput> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.contextPacks.create(input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.contextPackChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useUpdateContextPackMutation(
  options?: Omit<UseMutationOptions<ContextPack, Error, UpdateContextPackVariables>, "mutationFn">,
): UseMutationResult<ContextPack, Error, UpdateContextPackVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ packId, input }) => client.contextPacks.update(packId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.contextPackChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useDeleteContextPackMutation(
  options?: Omit<UseMutationOptions<void, Error, ContextPackId>, "mutationFn">,
): UseMutationResult<void, Error, ContextPackId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (packId) => client.contextPacks.delete(packId),
    onSuccess: async (data, packId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.contextPackChanged(queryClient));
      await options?.onSuccess?.(data, packId, onMutateResult, context);
    },
  });
}

export function useCreateCalendarSubscriptionMutation(
  options?: Omit<
    UseMutationOptions<SyncCalendarSubscriptionResponse, Error, CreateCalendarSubscriptionInput>,
    "mutationFn"
  >,
): UseMutationResult<SyncCalendarSubscriptionResponse, Error, CreateCalendarSubscriptionInput> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.calendar.createSubscription(input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.calendarChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useUpdateCalendarSubscriptionMutation(
  options?: Omit<
    UseMutationOptions<CalendarSubscription, Error, UpdateCalendarSubscriptionVariables>,
    "mutationFn"
  >,
): UseMutationResult<CalendarSubscription, Error, UpdateCalendarSubscriptionVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ subscriptionId, input }) =>
      client.calendar.updateSubscription(subscriptionId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.calendarChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useDeleteCalendarSubscriptionMutation(
  options?: Omit<UseMutationOptions<void, Error, CalendarSubId>, "mutationFn">,
): UseMutationResult<void, Error, CalendarSubId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (subscriptionId) => client.calendar.deleteSubscription(subscriptionId),
    onSuccess: async (data, subscriptionId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.calendarChanged(queryClient));
      await options?.onSuccess?.(data, subscriptionId, onMutateResult, context);
    },
  });
}

export function useRefreshCalendarSubscriptionMutation(
  options?: Omit<
    UseMutationOptions<SyncCalendarSubscriptionResponse, Error, CalendarSubId>,
    "mutationFn"
  >,
): UseMutationResult<SyncCalendarSubscriptionResponse, Error, CalendarSubId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (subscriptionId) => client.calendar.refreshSubscription(subscriptionId),
    onSuccess: async (data, subscriptionId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.calendarChanged(queryClient));
      await options?.onSuccess?.(data, subscriptionId, onMutateResult, context);
    },
  });
}

export interface LinkDocumentTargetVariables {
  readonly documentId: DocumentId;
  readonly targetDocumentId: DocumentId;
}

export function useLinkDocumentTargetMutation(
  options?: Omit<
    UseMutationOptions<LinkDocumentTargetResponse, Error, LinkDocumentTargetVariables>,
    "mutationFn"
  >,
): UseMutationResult<LinkDocumentTargetResponse, Error, LinkDocumentTargetVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ documentId, targetDocumentId }) =>
      client.documents.linkTarget(documentId, targetDocumentId),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all([
        ...inkadeInvalidations.graph(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient, {
          documentId: variables.documentId,
        }),
        ...inkadeInvalidations.documentChanged(queryClient, {
          documentId: variables.targetDocumentId,
        }),
        ...inkadeInvalidations.outlineChanged(queryClient, variables.documentId),
      ]);
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export interface UpdatePublicSiteVariables {
  readonly siteId: PublicSiteId;
  readonly input: UpdatePublicSiteInput;
}

export function useCreatePublicSiteMutation(
  options?: Omit<UseMutationOptions<PublicSite, Error, CreatePublicSiteInput>, "mutationFn">,
): UseMutationResult<PublicSite, Error, CreatePublicSiteInput> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.publicSites.create(input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.publicSiteChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useUpdatePublicSiteMutation(
  options?: Omit<UseMutationOptions<PublicSite, Error, UpdatePublicSiteVariables>, "mutationFn">,
): UseMutationResult<PublicSite, Error, UpdatePublicSiteVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ siteId, input }) => client.publicSites.update(siteId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.publicSiteChanged(queryClient, data.slug));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export interface UpdateBriefingJobVariables {
  readonly jobId: BriefingJobId;
  readonly input: UpdateBriefingJobInput;
}

export interface RunBriefingJobVariables {
  readonly jobId: BriefingJobId;
  readonly input?: RunBriefingJobInput | undefined;
}

export function useCreateBriefingJobMutation(
  options?: Omit<
    UseMutationOptions<AgentBriefingJobRecord, Error, CreateBriefingJobInput>,
    "mutationFn"
  >,
): UseMutationResult<AgentBriefingJobRecord, Error, CreateBriefingJobInput> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input) => client.briefings.createJob(input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.briefingChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useUpdateBriefingJobMutation(
  options?: Omit<
    UseMutationOptions<AgentBriefingJobRecord, Error, UpdateBriefingJobVariables>,
    "mutationFn"
  >,
): UseMutationResult<AgentBriefingJobRecord, Error, UpdateBriefingJobVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ jobId, input }) => client.briefings.updateJob(jobId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.briefingChanged(queryClient));
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useDeleteBriefingJobMutation(
  options?: Omit<
    UseMutationOptions<{ readonly deleted: true; readonly id: BriefingJobId }, Error, BriefingJobId>,
    "mutationFn"
  >,
): UseMutationResult<{ readonly deleted: true; readonly id: BriefingJobId }, Error, BriefingJobId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (jobId) => client.briefings.deleteJob(jobId),
    onSuccess: async (data, jobId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.briefingChanged(queryClient));
      await options?.onSuccess?.(data, jobId, onMutateResult, context);
    },
  });
}

export function useRunBriefingJobNowMutation(
  options?: Omit<
    UseMutationOptions<AgentBriefingRunRecord, Error, RunBriefingJobVariables>,
    "mutationFn"
  >,
): UseMutationResult<AgentBriefingRunRecord, Error, RunBriefingJobVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ jobId, input }) => client.briefings.runJobNow(jobId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      await Promise.all([
        ...inkadeInvalidations.briefingChanged(queryClient),
        ...inkadeInvalidations.auditChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient, {
          ...(data.documentId ? { documentId: data.documentId } : {}),
        }),
        ...inkadeInvalidations.outlineChanged(queryClient, data.documentId ?? undefined),
      ]);
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useDeletePublicSiteMutation(
  options?: Omit<UseMutationOptions<void, Error, PublicSiteId>, "mutationFn">,
): UseMutationResult<void, Error, PublicSiteId> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (siteId) => client.publicSites.delete(siteId),
    onSuccess: async (data, siteId, onMutateResult, context) => {
      await Promise.all(inkadeInvalidations.publicSiteChanged(queryClient));
      await options?.onSuccess?.(data, siteId, onMutateResult, context);
    },
  });
}

export interface AddHighlightCommentVariables {
  readonly highlightId: HighlightId;
  readonly documentId?: DocumentId | undefined;
  readonly input: CreateHighlightCommentInput;
}

export function useAddHighlightCommentMutation(
  options?: Omit<
    UseMutationOptions<
      { readonly highlight: DocumentHighlight; readonly comment: HighlightComment },
      Error,
      AddHighlightCommentVariables
    >,
    "mutationFn"
  >,
): UseMutationResult<
  { readonly highlight: DocumentHighlight; readonly comment: HighlightComment },
  Error,
  AddHighlightCommentVariables
> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ highlightId, input }) => client.highlights.addComment(highlightId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      const docId = variables.documentId ?? data.highlight.documentId;
      await Promise.all(
        inkadeInvalidations.highlightChanged(queryClient, {
          documentId: docId,
          highlightId: variables.highlightId,
        }),
      );
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export interface SendHighlightToAgentVariables {
  readonly highlightId: HighlightId;
  readonly documentId?: DocumentId | undefined;
  readonly input?: SendHighlightToAgentInput | undefined;
}

export function useSendHighlightToAgentMutation(
  options?: Omit<
    UseMutationOptions<SendHighlightToAgentResult, Error, SendHighlightToAgentVariables>,
    "mutationFn"
  >,
): UseMutationResult<SendHighlightToAgentResult, Error, SendHighlightToAgentVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ highlightId, input }) => client.highlights.sendToAgent(highlightId, input),
    onSuccess: async (data, variables, onMutateResult, context) => {
      const docId = variables.documentId ?? data.highlight.documentId;
      await Promise.all([
        ...inkadeInvalidations.highlightChanged(queryClient, {
          documentId: docId,
          highlightId: variables.highlightId,
        }),
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...inkadeInvalidations.wakeChanged(queryClient),
      ]);
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export interface HighlightResolutionVariables {
  readonly highlightId: HighlightId;
  readonly documentId?: DocumentId | undefined;
}

export function useResolveHighlightMutation(
  options?: Omit<UseMutationOptions<DocumentHighlight, Error, HighlightResolutionVariables>, "mutationFn">,
): UseMutationResult<DocumentHighlight, Error, HighlightResolutionVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ highlightId }) => client.highlights.resolve(highlightId),
    onSuccess: async (data, variables, onMutateResult, context) => {
      const docId = variables.documentId ?? data.documentId;
      await Promise.all(
        inkadeInvalidations.highlightChanged(queryClient, {
          documentId: docId,
          highlightId: variables.highlightId,
        }),
      );
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}

export function useReopenHighlightMutation(
  options?: Omit<UseMutationOptions<DocumentHighlight, Error, HighlightResolutionVariables>, "mutationFn">,
): UseMutationResult<DocumentHighlight, Error, HighlightResolutionVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ highlightId }) => client.highlights.reopen(highlightId),
    onSuccess: async (data, variables, onMutateResult, context) => {
      const docId = variables.documentId ?? data.documentId;
      await Promise.all(
        inkadeInvalidations.highlightChanged(queryClient, {
          documentId: docId,
          highlightId: variables.highlightId,
        }),
      );
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}
