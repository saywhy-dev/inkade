import type { CreateSpaceInput, Space, UpdateSpaceInput } from "@inkade/core";

export interface ListSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

export interface SpaceRepo {
  listSpaces(workspaceId: string, options?: ListSpacesOptions): Promise<readonly Space[]>;
  getSpaceById(workspaceId: string, spaceId: string): Promise<Space | null>;
  createSpace(
    workspaceId: string,
    input: CreateSpaceInput,
    options?: { readonly id?: string | undefined },
  ): Promise<Space>;
  updateSpace(workspaceId: string, spaceId: string, input: UpdateSpaceInput): Promise<Space>;
  archiveSpace(workspaceId: string, spaceId: string): Promise<Space>;
  /**
   * Deletes a leaf space only: returns `false` when the space still has documents or child spaces,
   * so callers must delete or re-parent those first.
   */
  deleteSpaceIfEmpty(workspaceId: string, spaceId: string): Promise<boolean>;
}
