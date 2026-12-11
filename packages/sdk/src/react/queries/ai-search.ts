import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  AiSettingsRecord,
  ContextPack,
  RenderedContextPack,
  SearchHit,
  SearchIndexStatus,
  SearchQueryInput,
  SemanticSearchRequestInput,
  SemanticSearchResult,
  ViewQueryRequestInput,
  ViewQueryResponse,
  WorkspaceGraph,
  WorkspaceGraphQuery,
} from "@inkade/core";
import type { InkadeClient } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import { applyBaseOptions, nullableStringKey, type BaseQueryOptions } from "./query-helpers.ts";

export const aiSearchQueryOptions = {
  search: (client: InkadeClient, input: SearchQueryInput) =>
    queryOptions({
      queryKey: inkadeQueryKeys.search(
        input.q,
        input.spaceId,
        input.kind,
        input.tag,
        input.projectId,
        input.entityType,
      ),
      queryFn: () => client.search.query(input),
    }),

  semanticSearch: (client: InkadeClient, input: SemanticSearchRequestInput) =>
    queryOptions({
      queryKey: inkadeQueryKeys.semanticSearch(
        input.q,
        input.mode ?? "hybrid",
        input.spaceId,
        input.kind,
        input.tag,
        input.projectId,
        input.entityType,
      ),
      queryFn: () => client.search.semantic(input),
    }),

  aiSettings: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.aiSettings(),
      queryFn: () => client.ai.getSettings(),
    }),

  searchIndexStatus: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.searchIndexStatus(),
      queryFn: () => client.search.indexStatus(),
    }),

  contextPacks: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.contextPacks(),
      queryFn: () => client.contextPacks.list(),
    }),

  contextPack: (client: InkadeClient, slug: string, maxTokens?: number) =>
    queryOptions({
      queryKey: inkadeQueryKeys.contextPack(slug, maxTokens),
      queryFn: () =>
        client.contextPacks.getBySlug(slug, maxTokens !== undefined ? { maxTokens } : undefined),
    }),

  viewQuery: (client: InkadeClient, input: ViewQueryRequestInput) =>
    queryOptions({
      queryKey: inkadeQueryKeys.viewQuery(input),
      queryFn: () => client.views.query(input),
    }),

  workspaceGraph: (client: InkadeClient, filter: WorkspaceGraphQuery = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workspaceGraph(filter),
      queryFn: () => client.workspace.graph(filter),
    }),
};

export function useInkadeViewQuery(
  input: ViewQueryRequestInput,
  options?: BaseQueryOptions,
): UseQueryResult<ViewQueryResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...aiSearchQueryOptions.viewQuery(client, input),
    ...applyBaseOptions(options),
  });
}

export function useInkadeAiSettings(options?: BaseQueryOptions): UseQueryResult<AiSettingsRecord> {
  const client = useInkadeClient();
  return useQuery({
    ...aiSearchQueryOptions.aiSettings(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeSearchIndexStatus(
  options?: BaseQueryOptions,
): UseQueryResult<SearchIndexStatus> {
  const client = useInkadeClient();
  return useQuery({
    ...aiSearchQueryOptions.searchIndexStatus(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeContextPacks(
  options?: BaseQueryOptions,
): UseQueryResult<readonly ContextPack[]> {
  const client = useInkadeClient();
  return useQuery({
    ...aiSearchQueryOptions.contextPacks(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeContextPack(
  slug: string | undefined,
  maxTokens?: number,
  options?: BaseQueryOptions,
): UseQueryResult<RenderedContextPack | null> {
  const client = useInkadeClient();
  const normalizedSlug = slug?.trim() ?? "";
  return useQuery({
    queryKey: normalizedSlug
      ? inkadeQueryKeys.contextPack(normalizedSlug, maxTokens)
      : nullableStringKey(inkadeQueryKeys.contextPackPrefix(), { maxTokens }),
    queryFn: () => {
      if (!normalizedSlug) return null;
      return client.contextPacks.getBySlug(
        normalizedSlug,
        maxTokens !== undefined ? { maxTokens } : undefined,
      );
    },
    ...applyBaseOptions(options, Boolean(normalizedSlug)),
  });
}

export function useInkadeWorkspaceGraph(
  filter: WorkspaceGraphQuery = {},
  options?: BaseQueryOptions,
): UseQueryResult<WorkspaceGraph> {
  const client = useInkadeClient();
  return useQuery({
    ...aiSearchQueryOptions.workspaceGraph(client, filter),
    ...applyBaseOptions(options),
  });
}

export type { SearchHit, SemanticSearchResult };
