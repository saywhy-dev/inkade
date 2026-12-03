import {
  resolveAllowedSpaceIds,
  type SearchHit,
  type SearchQueryInput,
} from "@inkade/core";
import type { SearchFtsRepo, SpaceRepo } from "@inkade/db";
import type { Principal } from "../types.ts";
import { assertScope, getAllWorkspaceSpaces } from "./scope-guard.ts";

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
        { spaceId: input.spaceId, resourceType: "space" },
        allSpaces,
      );
    }

    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    const searchSpaceIds = input.spaceId
      ? [input.spaceId]
      : allowedSpaces === "*"
        ? undefined
        : [...allowedSpaces];

    if (searchSpaceIds && searchSpaceIds.length === 0) {
      return [];
    }
    if (principal.scope.allowedKinds && principal.scope.allowedKinds.length === 0) {
      return [];
    }

    return this.searchFtsRepo.searchFts(principal.workspaceId, input.q, {
      spaceIds: searchSpaceIds,
      kind: input.kind,
      allowedKinds: principal.scope.allowedKinds,
      tag: input.tag,
      tagAllowlist: principal.scope.tagAllowlist,
      limit: input.limit ?? 25,
    });
  }
}
