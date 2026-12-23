import {
  computeBoundCursorScopeHash,
  computeSearchFtsFingerprint,
  decodeBoundCursor,
  dedupeSearchHits,
  InkadeError,
  intersectEntityTypePatterns,
  sortSearchHitsExactTitleFirst,
  type ContentTrustTier,
  type SearchHit,
  type SearchQueryInput,
  BOUND_CURSOR_DOMAINS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel, SearchFtsPageResult } from "@inkade/db";
import type { Principal } from "../types.ts";
import { assertScope, buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";

const SEARCH_FTS_SORT = [
  { field: "rank", dir: "asc" as const },
  { field: "entity_key", dir: "asc" as const },
] as const;

export class SearchService {
  constructor(
    private readonly kernel: Pick<InkadeDbKernel, "searchRag" | "getCachedWorkspaceSpaces">,
  ) {}

  async search(principal: Principal, input: SearchQueryInput): Promise<readonly SearchHit[]> {
    const page = await this.searchPage(principal, input);
    return page.hits;
  }

  async searchPage(
    principal: Principal,
    input: SearchQueryInput,
  ): Promise<SearchFtsPageResult> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );

    if (input.spaceId) {
      assertScope(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: input.spaceId },
        allSpaces,
      );
    }

    const scopeFilter = buildScopeFilter(principal, allSpaces);
    const searchSpaceIds = input.spaceId ? [input.spaceId] : scopeFilter.spaceIds;
    const effectiveTrustTiers = this.intersectTrustTiers(
      scopeFilter.allowedTrustTiers,
      input.allowedTrustTiers,
    );
    const scopeHash = computeBoundCursorScopeHash({
      workspaceId: principal.workspaceId,
      spaceIds: scopeFilter.spaceIds,
      allowedEntityTypes: scopeFilter.allowedEntityTypes,
      tagAllowlist: scopeFilter.tagAllowlist,
      allowedTrustTiers: scopeFilter.allowedTrustTiers,
    });

    if (input.cursor !== undefined) {
      const fingerprint = computeSearchFtsFingerprint({
        query: input.q,
        scopeHash,
        spaceId: input.spaceId,
        projectId: input.projectId,
        entityType: input.entityType,
        entitySubtype: input.kind,
        tag: input.tag,
        allowedTrustTiers: effectiveTrustTiers,
      });
      const payload = decodeBoundCursor(input.cursor, {
        domain: BOUND_CURSOR_DOMAINS.byKey.SearchFts,
        fingerprint,
        sort: SEARCH_FTS_SORT,
        keyLength: 2,
      });
      const rank = payload.key[0];
      const entityKey = payload.key[1];
      if (
        typeof rank !== "number" ||
        !Number.isFinite(rank) ||
        typeof entityKey !== "string" ||
        entityKey.length === 0
      ) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid search cursor key");
      }
    }

    if (scopeFilter.isEmpty) {
      return { hits: [], nextCursor: null, hasMore: false };
    }

    if (input.entityType && scopeFilter.allowedEntityTypes) {
      const intersection = intersectEntityTypePatterns(
        [input.entityType],
        scopeFilter.allowedEntityTypes,
      );
      if (intersection.length === 0) {
        return { hits: [], nextCursor: null, hasMore: false };
      }
    }

    if (searchSpaceIds && searchSpaceIds.length === 0) {
      return { hits: [], nextCursor: null, hasMore: false };
    }

    if (effectiveTrustTiers !== undefined && effectiveTrustTiers.length === 0) {
      return { hits: [], nextCursor: null, hasMore: false };
    }

    const page = await this.kernel.searchRag.searchFtsPaginated(principal.workspaceId, input.q, {
      spaceId: input.spaceId,
      spaceIds: searchSpaceIds,
      projectId: input.projectId,
      entityType: input.entityType,
      allowedEntityTypes: scopeFilter.allowedEntityTypes,
      entitySubtype: input.kind,
      tag: input.tag,
      tagAllowlist: scopeFilter.tagAllowlist,
      ...(effectiveTrustTiers !== undefined ? { allowedTrustTiers: effectiveTrustTiers } : {}),
      scopeHash,
      cursor: input.cursor,
      limit: input.limit ?? 25,
    });
    return {
      ...page,
      hits: sortSearchHitsExactTitleFirst(dedupeSearchHits(page.hits), input.q),
    };
  }

  private intersectTrustTiers(
    scopeTiers: readonly ContentTrustTier[] | undefined,
    inputTiers: readonly ContentTrustTier[] | undefined,
  ): ContentTrustTier[] | undefined {
    if (scopeTiers === undefined) return inputTiers ? [...inputTiers] : undefined;
    if (inputTiers === undefined) return [...scopeTiers];
    const inputSet = new Set(inputTiers);
    return scopeTiers.filter((tier) => inputSet.has(tier));
  }
}
