import {
  intersectEntityTypePatterns,
  type SearchHit,
  type SearchQueryInput,
} from "@inkade/core";
import type { SearchFtsRepo, SpaceRepo } from "@inkade/db";
import type { Principal } from "../types.ts";
import { assertScope, buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";

export class SearchService {
  constructor(
    private readonly searchFtsRepo: SearchFtsRepo,
    private readonly spaceRepo: SpaceRepo,
  ) {}

  async search(principal: Principal, input: SearchQueryInput): Promise<readonly SearchHit[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );

    if (input.spaceId) {
      assertScope(
        principal.scope,
        "read",
        { entityType: "space", spaceId: input.spaceId },
        allSpaces,
      );
    }

    const scopeFilter = buildScopeFilter(principal, allSpaces);
    if (scopeFilter.isEmpty) {
      return [];
    }

    if (input.entityType && scopeFilter.allowedEntityTypes) {
      const intersection = intersectEntityTypePatterns(
        [input.entityType],
        scopeFilter.allowedEntityTypes,
      );
      if (intersection.length === 0) {
        return [];
      }
    }

    const searchSpaceIds = input.spaceId ? [input.spaceId] : scopeFilter.spaceIds;
    if (searchSpaceIds && searchSpaceIds.length === 0) {
      return [];
    }

    return this.searchFtsRepo.searchFts(principal.workspaceId, input.q, {
      spaceIds: searchSpaceIds,
      projectId: input.projectId,
      entityType: input.entityType,
      allowedEntityTypes: scopeFilter.allowedEntityTypes,
      entitySubtype: input.kind,
      tag: input.tag,
      tagAllowlist: scopeFilter.tagAllowlist,
      limit: input.limit ?? 25,
    });
  }
}
