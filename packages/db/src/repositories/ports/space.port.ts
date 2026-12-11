import type {
  CreateSpaceInput,
  Space,
  SpaceId,
  SpaceSummaryResponse,
  UpdateSpaceInput,
  WorkspaceId,
} from "@inkade/core";
import type { EntityScopePushdownFilter } from "../sqlite/scope-pushdown.ts";

export interface ListSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

export interface SpaceRepo {
  listSpaces(workspaceId: WorkspaceId, options?: ListSpacesOptions): Promise<readonly Space[]>;
  getSpaceById(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space | null>;
  createSpace(
    workspaceId: WorkspaceId,
    input: CreateSpaceInput,
    options?: { readonly id?: SpaceId | undefined },
  ): Promise<Space>;
  updateSpace(workspaceId: WorkspaceId, spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space>;
  archiveSpace(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space>;
  /**
   * Deletes a leaf space only: returns `false` when the space still has documents, projects, tasks,
   * or child spaces so callers delete or re-parent those first.
   */
  deleteSpaceIfEmpty(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<boolean>;
  getSpaceSummary(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    scope?: EntityScopePushdownFilter,
  ): Promise<SpaceSummaryResponse>;
}
