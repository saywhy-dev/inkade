import type {
  CreateSavedViewInput,
  EntityType,
  SavedView,
  SavedViewId,
  UpdateSavedViewInput,
  WorkspaceId,
} from "@inkade/core";

export interface ListSavedViewsOptions {
  readonly targetEntityType?: EntityType | undefined;
}

export interface SavedViewRepo {
  listSavedViews(
    workspaceId: WorkspaceId,
    options?: ListSavedViewsOptions,
  ): Promise<readonly SavedView[]>;
  getSavedViewById(workspaceId: WorkspaceId, viewId: SavedViewId | string): Promise<SavedView | null>;
  createSavedView(
    workspaceId: WorkspaceId,
    input: CreateSavedViewInput,
    options?: { readonly id?: SavedViewId | string | undefined },
  ): Promise<SavedView>;
  updateSavedView(
    workspaceId: WorkspaceId,
    viewId: SavedViewId | string,
    input: UpdateSavedViewInput,
  ): Promise<SavedView>;
  deleteSavedView(workspaceId: WorkspaceId, viewId: SavedViewId | string): Promise<void>;
}
