import { keepPreviousData, queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  DocumentHighlight,
  DocumentId,
  HighlightCommentThread,
  HighlightId,
  HighlightStatus,
  ListBridgeSessionsInput,
  PublicSharedDocument,
  PublicSite,
  PublicSiteDocumentPayload,
  PublicSitePayload,
  ShareLink,
} from "@inkade/core";
import type {
  HighlightCommentsResponse,
  InkadeClient,
  ListThreadBindingsParams,
} from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  executeQueryWithReplicaFallback,
  usePrimeQueryFromReplica,
} from "../replica/replica-fallback.ts";
import { readReplicaHighlights } from "../replica/replica-readers.ts";
import { applyBaseOptions, nullableIdQuery, type BaseQueryOptions } from "./query-helpers.ts";

export const collaborationQueryOptions = {
  threadBindings: (client: InkadeClient, params: ListThreadBindingsParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.threadBindings(params),
      queryFn: () => client.threadBindings.list(params),
    }),

  bridgeSessions: (client: InkadeClient, params: ListBridgeSessionsInput = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.bridgeSessions(params),
      queryFn: () => client.threadBindings.listBridgeSessions(params),
    }),

  highlights: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.highlights(documentId),
      queryFn: () => client.highlights.list(documentId),
    }),

  commentThreads: (
    client: InkadeClient,
    documentId: DocumentId,
    status: HighlightStatus | "all" = "all",
  ) =>
    queryOptions({
      queryKey: inkadeQueryKeys.commentThreads(documentId, status),
      queryFn: () => client.highlights.listCommentThreads(documentId, status),
    }),

  highlightComments: (client: InkadeClient, highlightId: HighlightId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.highlightComments(highlightId),
      queryFn: () => client.highlights.listComments(highlightId),
    }),

  shareLinks: (client: InkadeClient, documentId?: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.shareLinks(documentId),
      queryFn: () => client.shareLinks.list(documentId),
    }),

  publicShare: (client: InkadeClient, token: string) =>
    queryOptions({
      queryKey: inkadeQueryKeys.publicShare(token),
      queryFn: () => client.shareLinks.getPublic(token),
    }),

  publicSites: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.publicSites(),
      queryFn: () => client.publicSites.list(),
    }),

  publicSite: (client: InkadeClient, slug: string | undefined) => {
    const cleanSlug = slug?.trim() ?? "";
    return queryOptions<PublicSitePayload>({
      queryKey: cleanSlug
        ? inkadeQueryKeys.publicSite(cleanSlug)
        : [...inkadeQueryKeys.publicSitePrefix(), null],
      queryFn: () =>
        cleanSlug
          ? client.publicSites.getPublic(cleanSlug)
          : Promise.reject(new Error("slug is required")),
    });
  },

  publicSiteDoc: (client: InkadeClient, slug: string, docSlug: string) =>
    queryOptions({
      queryKey: inkadeQueryKeys.publicSiteDoc(slug, docSlug),
      queryFn: () => client.publicSites.getPublicDoc(slug, docSlug),
    }),
};

export function useInkadeThreadBindings(
  params: ListThreadBindingsParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly AdeThreadBinding[]> {
  const client = useInkadeClient();
  return useQuery({
    ...collaborationQueryOptions.threadBindings(client, params),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(options),
  });
}

export function useInkadeBridgeSessions(
  params: ListBridgeSessionsInput = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly BridgeSessionRecord[]> {
  const client = useInkadeClient();
  return useQuery({
    ...collaborationQueryOptions.bridgeSessions(client, params),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(options),
  });
}

export function useInkadeShareLinks(
  documentId?: DocumentId,
  options?: BaseQueryOptions,
): UseQueryResult<readonly ShareLink[]> {
  const client = useInkadeClient();
  return useQuery({
    ...collaborationQueryOptions.shareLinks(client, documentId),
    ...applyBaseOptions(options),
  });
}

export function useInkadeHighlights(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentHighlight[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    throw new Error("useInkadeHighlights must be used inside <InkadeSdkProvider>");
  }

  const queryKey = documentId
    ? inkadeQueryKeys.highlights(documentId)
    : [...inkadeQueryKeys.highlightsPrefix(), null];
  const enabled = Boolean(documentId) && (options?.enabled ?? true);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      documentId ? readReplicaHighlights(replicaStore, documentId) : Promise.resolve([]),
    shouldSeed: (items, hasBootstrap) => hasBootstrap || items.length > 0,
  });

  return useQuery<readonly DocumentHighlight[]>({
    queryKey,
    queryFn: () => {
      if (!documentId) {
        return Promise.reject(new Error("documentId is required"));
      }
      return executeQueryWithReplicaFallback<readonly DocumentHighlight[]>({
        syncCtx,
        fetchRemote: () => {
          if (!client) {
            return Promise.reject(new Error("InkadeClient is unavailable"));
          }
          return client.highlights.list(documentId);
        },
        readReplica: (replicaStore) => readReplicaHighlights(replicaStore, documentId),
      });
    },
    ...applyBaseOptions({
      ...options,
      enabled,
    }),
  });
}

export function useInkadeCommentThreads(
  documentId: DocumentId | undefined,
  status: HighlightStatus | "all" = "all",
  options?: BaseQueryOptions,
): UseQueryResult<readonly HighlightCommentThread[]> {
  const client = useInkadeClient();
  return useQuery<readonly HighlightCommentThread[]>(
    nullableIdQuery<readonly HighlightCommentThread[], DocumentId>(
      documentId,
      inkadeQueryKeys.commentThreadsPrefix(),
      "documentId is required",
      (id) => collaborationQueryOptions.commentThreads(client, id, status),
      options,
    ),
  );
}

export function useInkadeHighlightComments(
  highlightId: HighlightId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<HighlightCommentsResponse> {
  const client = useInkadeClient();
  return useQuery<HighlightCommentsResponse>(
    nullableIdQuery<HighlightCommentsResponse, HighlightId>(
      highlightId,
      inkadeQueryKeys.highlightCommentsPrefix(),
      "highlightId is required",
      (id) => collaborationQueryOptions.highlightComments(client, id),
      options,
    ),
  );
}

export function useInkadePublicShare(
  token: string,
  options?: BaseQueryOptions,
): UseQueryResult<PublicSharedDocument> {
  const client = useInkadeClient();
  return useQuery({
    ...collaborationQueryOptions.publicShare(client, token),
    ...applyBaseOptions(options, Boolean(token)),
  });
}

export function useInkadePublicSites(
  options?: BaseQueryOptions,
): UseQueryResult<readonly PublicSite[]> {
  const client = useInkadeClient();
  return useQuery({
    ...collaborationQueryOptions.publicSites(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadePublicSite(
  slug: string | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<PublicSitePayload> {
  const client = useInkadeClient();
  const cleanSlug = slug?.trim() ?? "";
  return useQuery({
    ...collaborationQueryOptions.publicSite(client, cleanSlug || undefined),
    ...applyBaseOptions(options, Boolean(cleanSlug)),
  });
}

export function useInkadePublicSiteDoc(
  slug: string | undefined,
  docSlug: string | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<PublicSiteDocumentPayload> {
  const client = useInkadeClient();
  const cleanSlug = slug?.trim() ?? "";
  const cleanDocSlug = docSlug?.trim() ?? "";
  return useQuery({
    ...collaborationQueryOptions.publicSiteDoc(client, cleanSlug, cleanDocSlug),
    ...applyBaseOptions(options, Boolean(cleanSlug && cleanDocSlug)),
  });
}
