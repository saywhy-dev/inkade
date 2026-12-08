import type { UseMutationResult } from "@tanstack/react-query";
import type {
  AuditBatchId,
  BatchRollbackInput,
  BatchRollbackResult,
  DocumentId,
  DocumentRecord,
} from "@inkade/core";
import type { LinkDocumentTargetResponse } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface DeleteDocumentMutationVariables {
  readonly documentId: DocumentId;
  readonly hard?: boolean | undefined;
}

export interface RollbackAuditBatchVariables {
  readonly batchId: AuditBatchId;
  readonly input?: BatchRollbackInput | undefined;
}

export interface LinkDocumentTargetVariables {
  readonly documentId: DocumentId;
  readonly targetDocumentId: DocumentId;
}

export function useRestoreDocumentMutation(
  options?: InkadeMutationOptions<DocumentRecord, DocumentId>,
): UseMutationResult<DocumentRecord, Error, DocumentId> {
  return useInkadeMutation(
    {
      mutationFn: (client, documentId) => client.documents.restore(documentId),
      onSuccessInvalidate: ({ variables: documentId, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId }),
    },
    options,
  );
}

export function useDeleteDocumentMutation(
  options?: InkadeMutationOptions<
    { readonly deleted: boolean; readonly id: DocumentId } | { readonly document: DocumentRecord },
    DeleteDocumentMutationVariables
  >,
): UseMutationResult<
  { readonly deleted: boolean; readonly id: DocumentId } | { readonly document: DocumentRecord },
  Error,
  DeleteDocumentMutationVariables
> {
  return useInkadeMutation(
    {
      mutationFn: (client, { documentId, hard }) => client.documents.delete(documentId, { hard }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.documentId }),
    },
    options,
  );
}

export function useRollbackAuditBatchMutation(
  options?: InkadeMutationOptions<BatchRollbackResult, RollbackAuditBatchVariables>,
): UseMutationResult<BatchRollbackResult, Error, RollbackAuditBatchVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { batchId, input }) => client.auditLogs.rollbackBatch(batchId, input),
      onSuccessInvalidate: async ({ data, queryClient }) => {
        await Promise.all([
          ...inkadeInvalidations.auditChanged(queryClient),
          ...inkadeInvalidations.briefingChanged(queryClient),
          ...inkadeInvalidations.documentChanged(queryClient),
          ...inkadeInvalidations.outlineChanged(queryClient),
        ]);
        for (const item of data.items) {
          queryClient.setQueryData(inkadeQueryKeys.document(item.documentId), item.document);
          await Promise.all([
            ...inkadeInvalidations.documentChanged(queryClient, { documentId: item.documentId }),
            ...inkadeInvalidations.outlineChanged(queryClient, item.documentId),
          ]);
        }
      },
    },
    options,
  );
}

export function useLinkDocumentTargetMutation(
  options?: InkadeMutationOptions<LinkDocumentTargetResponse, LinkDocumentTargetVariables>,
): UseMutationResult<LinkDocumentTargetResponse, Error, LinkDocumentTargetVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { documentId, targetDocumentId }) =>
        client.documents.linkTarget(documentId, targetDocumentId),
      onSuccessInvalidate: ({ variables, queryClient }) => [
        ...inkadeInvalidations.graph(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient, { documentId: variables.documentId }),
        ...inkadeInvalidations.documentChanged(queryClient, {
          documentId: variables.targetDocumentId,
        }),
        ...inkadeInvalidations.outlineChanged(queryClient, variables.documentId),
      ],
    },
    options,
  );
}
