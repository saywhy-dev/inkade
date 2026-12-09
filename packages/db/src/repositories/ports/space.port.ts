import type {
  CreateSpaceInput,
  Space,
  SpaceId,
  UpdateSpaceInput,
  WorkspaceId,
} from "@inkade/core";

export interface ListSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

export interface SpaceRepo {
  listSpaces(workspaceId: string, options?: ListSpacesOptions): Promise<readonly Space[]>;
  getSpaceById(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space | null>;
  createSpace(
    workspaceId: WorkspaceId,
    input: CreateSpaceInput,
    options?: { readonly id?: string | undefined },
  ): Promise<Space>;
  updateSpace(workspaceId: WorkspaceId, spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space>;
  archiveSpace(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space>;
  /**
   * Deletes a leaf space only: returns `false` when the space still has documents or child spaces,
   * so callers must delete or re-parent those first.
   */
  deleteSpaceIfEmpty(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<boolean>;
}
