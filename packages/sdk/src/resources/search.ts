import type {
  ContextualRelatedInput,
  ContextualRelatedResponse,
  ReindexSearchResult,
  SearchIndexStatus,
  SearchQueryInput,
  SemanticSearchRequestInput,
  SemanticSearchResult,
} from "@inkade/core";
import {
  GET_SEARCH_ENDPOINT,
  GET_SEARCH_INDEX_STATUS_ENDPOINT,
  POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT,
  POST_SEARCH_REINDEX_ENDPOINT,
  POST_SEARCH_SEMANTIC_ENDPOINT,
  type DescriptorWireResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";
import { CONTENT_TRUST_TIERS } from "@inkade/core/pure";

export type SearchPageResponse = DescriptorWireResponse<typeof GET_SEARCH_ENDPOINT>;

interface SearchRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface SearchResource {
  query(input: SearchQueryInput, options?: SearchRequestOptions): Promise<SearchPageResponse>;
  semantic(
    input: SemanticSearchRequestInput,
    options?: SearchRequestOptions,
  ): Promise<SemanticSearchResult>;
  contextualRelated(input: ContextualRelatedInput): Promise<ContextualRelatedResponse>;
  indexStatus(): Promise<SearchIndexStatus>;
  reindex(): Promise<ReindexSearchResult>;
}

export function createSearchResource(transport: InkadeHttpTransport): SearchResource {
  return {
    async query(input, options) {
      if (input.allowedTrustTiers !== undefined && input.allowedTrustTiers.length === 0) {
        return {
          hits: [],
          nextCursor: null,
          hasMore: false,
          trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
        };
      }
      const res = await transport.requestContract(
        GET_SEARCH_ENDPOINT,
        {
          query: {
            q: input.q,
            spaceId: input.spaceId,
            projectId: input.projectId,
            entityType: input.entityType,
            kind: input.kind,
            tag: input.tag,
            allowedTrustTiers: input.allowedTrustTiers,
            cursor: input.cursor,
            limit: input.limit,
          },
        },
        options?.signal ? { signal: options.signal } : undefined,
      );
      return {
        hits: res.hits,
        nextCursor: res.nextCursor ?? null,
        hasMore: Boolean(res.hasMore),
        trustTier: res.trustTier,
        ...(res.untrustedDataNotice !== undefined
          ? { untrustedDataNotice: res.untrustedDataNotice }
          : {}),
      };
    },

    semantic(input, options) {
      return transport.requestContract(
        POST_SEARCH_SEMANTIC_ENDPOINT,
        { body: input },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },

    contextualRelated(input) {
      return transport.requestContract(POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT, {
        body: input,
      });
    },

    async indexStatus() {
      const res = await transport.requestContract(GET_SEARCH_INDEX_STATUS_ENDPOINT, {});
      return res.status;
    },

    reindex() {
      return transport.requestContract(POST_SEARCH_REINDEX_ENDPOINT, {});
    },
  };
}
