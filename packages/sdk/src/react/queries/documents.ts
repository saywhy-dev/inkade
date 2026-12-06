import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  DocumentGraph,
  DocumentId,
  DocumentLink,
  DocumentRecord,
  DocumentRevision,
  DocumentSummary,
  GetViewerContextResult,
  RelatedDocumentHit,
  UnlinkedMentionItem,
} from "@inkade/core";
import type { InkadeClient, ListDocumentsParams, RevisionDiffResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedDocumentFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

export const documentQueryOptions = {
  documents: (client: InkadeClient, params: ListDocumentsParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.documents(pickDefinedDocumentFilter(params)),
      queryFn: () => client.documents.list(params),
    }),

  document: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.document(documentId),
      queryFn: () => client.documents.get(documentId),
    }),

  revisions: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.revisions(documentId),
      queryFn: () => client.documents.listRevisions(documentId),
    }),

  revisionDiff: (
    client: InkadeClient,
    documentId: DocumentId,
    fromVersion: number,
    toVersion: number,
  ) =>
    queryOptions({
      queryKey: inkadeQueryKeys.revisionDiff(documentId, fromVersion, toVersion),
      queryFn: () => client.documents.getRevisionDiff(documentId, fromVersion, toVersion),
    }),

  backlinks: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.backlinks(documentId),
      queryFn: () => client.documents.listBacklinks(documentId),
    }),

  unlinkedMentions: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.unlinkedMentions(documentId),
      queryFn: () => client.documents.unlinkedMentions(documentId),
    }),

  documentGraph: (client: InkadeClient, documentId: DocumentId, depth = 2) =>
    queryOptions({
      queryKey: inkadeQueryKeys.documentGraph(documentId, depth),
      queryFn: () => client.documents.graph(documentId, depth),
    }),

  relatedDocuments: (client: InkadeClient, documentId: DocumentId, limit = 10) =>
    queryOptions({
      queryKey: inkadeQueryKeys.relatedDocuments(documentId, limit),
      queryFn: () => client.documents.related(documentId, limit),
    }),

  viewerContext: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.viewerContext(),
      queryFn: () => client.documents.getViewerContext(),
    }),
};

export function useInkadeDocuments(
  params: ListDocumentsParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentSummary[]> {
  const client = useInkadeClient();
  return useQuery({
    ...documentQueryOptions.documents(client, params),
    ...applyBaseOptions(options),
  });
}

export function useInkadeDocument(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<DocumentRecord> {
  const client = useInkadeClient();
  return useQuery<DocumentRecord>(
    nullableIdQuery<DocumentRecord, DocumentId>(
      documentId,
      inkadeQueryKeys.documentPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.document(client, id),
      options,
    ),
  );
}

export function useInkadeViewerContext(
  options?: BaseQueryOptions,
): UseQueryResult<GetViewerContextResult> {
  const client = useInkadeClient();
  return useQuery({
    ...documentQueryOptions.viewerContext(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeRevisions(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentRevision[]> {
  const client = useInkadeClient();
  return useQuery<readonly DocumentRevision[]>(
    nullableIdQuery<readonly DocumentRevision[], DocumentId>(
      documentId,
      inkadeQueryKeys.revisionsPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.revisions(client, id),
      options,
    ),
  );
}

export function useInkadeRevisionDiff(
  documentId: DocumentId | undefined,
  fromVersion: number | undefined,
  toVersion: number | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<RevisionDiffResponse> {
  const client = useInkadeClient();
  const valid = Boolean(documentId) && fromVersion !== undefined && toVersion !== undefined;
  const from = fromVersion ?? 0;
  const to = toVersion ?? 0;
  return useQuery<RevisionDiffResponse>(
    nullableIdQuery<RevisionDiffResponse, DocumentId>(
      valid ? documentId : undefined,
      inkadeQueryKeys.revisionDiffPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.revisionDiff(client, id, from, to),
      options,
    ),
  );
}

export function useInkadeBacklinks(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentLink[]> {
  const client = useInkadeClient();
  return useQuery<readonly DocumentLink[]>(
    nullableIdQuery<readonly DocumentLink[], DocumentId>(
      documentId,
      inkadeQueryKeys.backlinksPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.backlinks(client, id),
      options,
    ),
  );
}

export function useInkadeUnlinkedMentions(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly UnlinkedMentionItem[]> {
  const client = useInkadeClient();
  return useQuery<readonly UnlinkedMentionItem[]>(
    nullableIdQuery<readonly UnlinkedMentionItem[], DocumentId>(
      documentId,
      inkadeQueryKeys.unlinkedMentionsPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.unlinkedMentions(client, id),
      options,
    ),
  );
}

export function useInkadeDocumentGraph(
  documentId: DocumentId | undefined,
  depth = 2,
  options?: BaseQueryOptions,
): UseQueryResult<DocumentGraph> {
  const client = useInkadeClient();
  return useQuery<DocumentGraph>(
    nullableIdQuery<DocumentGraph, DocumentId>(
      documentId,
      inkadeQueryKeys.documentGraphPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.documentGraph(client, id, depth),
      options,
    ),
  );
}

export function useInkadeRelatedDocuments(
  documentId: DocumentId | undefined,
  limit = 10,
  options?: BaseQueryOptions,
): UseQueryResult<readonly RelatedDocumentHit[]> {
  const client = useInkadeClient();
  return useQuery<readonly RelatedDocumentHit[]>(
    nullableIdQuery<readonly RelatedDocumentHit[], DocumentId>(
      documentId,
      inkadeQueryKeys.relatedDocumentsPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.relatedDocuments(client, id, limit),
      options,
    ),
  );
}
