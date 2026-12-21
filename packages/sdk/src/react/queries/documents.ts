import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  DocumentGraph,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  DocumentSummary,
  EntityLinkRecord,
  GetViewerContextResult,
  RelatedDocumentHit,
  UnlinkedMentionItem,
} from "@inkade/core";
import type {
  InkadeClient,
  ListDocumentsParams,
  RevisionDiffResponse,
} from "../../client.ts";
import type { ListRevisionsParams } from "../../resources/documents.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import { readReplicaDocument, readReplicaDocuments } from "../replica/replica-readers.ts";
import { DOCUMENT_DETAIL_GC_TIME_MS } from "../query-cache-bounds.ts";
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

  revisions: (client: InkadeClient, documentId: DocumentId, params?: ListRevisionsParams) =>
    queryOptions({
      queryKey: inkadeQueryKeys.revisions(documentId, params),
      queryFn: () => client.documents.listRevisions(documentId, params),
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
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const normalizedParams = pickDefinedDocumentFilter(params);
  const queryKey = inkadeQueryKeys.documents(normalizedParams);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaDocuments(replicaStore, params),
    shouldSeed: (docs, hasBootstrap) => hasBootstrap || docs.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<readonly DocumentSummary[]>({
        syncCtx,
        entityType: "document",
        fetchRemote: () => requireInkadeClient(client).documents.list(params),
        readReplica: (replicaStore) => readReplicaDocuments(replicaStore, params),
      }),
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "document"),
    ),
  });
}

export function useInkadeDocument(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<DocumentRecord> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = documentId
    ? inkadeQueryKeys.document(documentId)
    : [...inkadeQueryKeys.documentPrefix(), null];
  const enabled = Boolean(documentId) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      documentId ? readReplicaDocument(replicaStore, documentId) : Promise.resolve(null),
  });

  return useQuery<DocumentRecord>({
    queryKey,
    queryFn: () => {
      if (!documentId) {
        return Promise.reject(new Error("documentId is required"));
      }
      return executeReplicaFirstQuery<DocumentRecord>({
        syncCtx,
        entityType: "document",
        fetchRemote: () => requireInkadeClient(client).documents.get(documentId),
        readReplica: (replicaStore) => readReplicaDocument(replicaStore, documentId),
        emptyErrorMessage: `Document ${documentId} is not available offline`,
      });
    },
    gcTime: DOCUMENT_DETAIL_GC_TIME_MS,
    ...applyBaseOptions(
      options,
      Boolean(documentId),
      resolveReplicaFirstStaleTime(isReplicaFresh, "document"),
    ),
  });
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
  options?: BaseQueryOptions & ListRevisionsParams,
): UseQueryResult<readonly DocumentRevision[]> {
  const client = useInkadeClient();
  const params: ListRevisionsParams | undefined =
    options?.limit !== undefined || options?.cursor !== undefined
      ? {
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        }
      : undefined;
  return useQuery<readonly DocumentRevision[]>(
    nullableIdQuery<readonly DocumentRevision[], DocumentId>(
      documentId,
      inkadeQueryKeys.revisionsPrefix(),
      "documentId is required",
      (id) => documentQueryOptions.revisions(client, id, params),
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
): UseQueryResult<readonly EntityLinkRecord[]> {
  const client = useInkadeClient();
  return useQuery<readonly EntityLinkRecord[]>(
    nullableIdQuery<readonly EntityLinkRecord[], DocumentId>(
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
