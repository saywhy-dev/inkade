import type { UseMutationResult } from "@tanstack/react-query";
import type {
  CreateHighlightCommentInput,
  DocumentHighlight,
  DocumentId,
  HighlightComment,
  HighlightId,
  SendHighlightToAgentInput,
  SendHighlightToAgentResult,
} from "@inkade/core";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface AddHighlightCommentVariables {
  readonly highlightId: HighlightId;
  readonly documentId?: DocumentId | undefined;
  readonly input: CreateHighlightCommentInput;
}

export interface SendHighlightToAgentVariables {
  readonly highlightId: HighlightId;
  readonly documentId?: DocumentId | undefined;
  readonly input?: SendHighlightToAgentInput | undefined;
}

export interface HighlightResolutionVariables {
  readonly highlightId: HighlightId;
  readonly documentId?: DocumentId | undefined;
}

export function useAddHighlightCommentMutation(
  options?: InkadeMutationOptions<
    { readonly highlight: DocumentHighlight; readonly comment: HighlightComment },
    AddHighlightCommentVariables
  >,
): UseMutationResult<
  { readonly highlight: DocumentHighlight; readonly comment: HighlightComment },
  Error,
  AddHighlightCommentVariables
> {
  return useInkadeMutation(
    {
      mutationFn: (client, { highlightId, input }) =>
        client.highlights.addComment(highlightId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.highlightChanged(queryClient, {
          documentId: variables.documentId ?? data.highlight.documentId,
          highlightId: variables.highlightId,
        }),
    },
    options,
  );
}

export function useSendHighlightToAgentMutation(
  options?: InkadeMutationOptions<SendHighlightToAgentResult, SendHighlightToAgentVariables>,
): UseMutationResult<SendHighlightToAgentResult, Error, SendHighlightToAgentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { highlightId, input }) =>
        client.highlights.sendToAgent(highlightId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) => [
        ...inkadeInvalidations.highlightChanged(queryClient, {
          documentId: variables.documentId ?? data.highlight.documentId,
          highlightId: variables.highlightId,
        }),
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...inkadeInvalidations.wakeChanged(queryClient),
      ],
    },
    options,
  );
}

export function useResolveHighlightMutation(
  options?: InkadeMutationOptions<DocumentHighlight, HighlightResolutionVariables>,
): UseMutationResult<DocumentHighlight, Error, HighlightResolutionVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { highlightId }) => client.highlights.resolve(highlightId),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.highlightChanged(queryClient, {
          documentId: variables.documentId ?? data.documentId,
          highlightId: variables.highlightId,
        }),
    },
    options,
  );
}

export function useReopenHighlightMutation(
  options?: InkadeMutationOptions<DocumentHighlight, HighlightResolutionVariables>,
): UseMutationResult<DocumentHighlight, Error, HighlightResolutionVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { highlightId }) => client.highlights.reopen(highlightId),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.highlightChanged(queryClient, {
          documentId: variables.documentId ?? data.documentId,
          highlightId: variables.highlightId,
        }),
    },
    options,
  );
}
