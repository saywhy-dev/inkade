import type {
  EntityRef,
  EntityTypePattern,
  SavedViewId,
  UpsertWorkspaceTagInput,
  WorkspaceId,
  WorkspaceTagEntry,
  WorkspaceTagMeta,
} from "@inkade/core";
import type { EntityScopePushdownFilter } from "../sqlite/scope-pushdown.ts";

export interface WorkspaceTagMutationResult {
  readonly tag: WorkspaceTagEntry;
  readonly affectedEntities: readonly EntityRef[];
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export interface WorkspaceTagDeleteResult {
  readonly deleted: boolean;
  readonly affectedEntities: readonly EntityRef[];
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export type WorkspaceTagMetaPatchInput = Omit<UpsertWorkspaceTagInput, "renameTo" | "mergeInto">;

export interface TagRepo {
  listTags(
    workspaceId: WorkspaceId,
    entityTypes?: readonly EntityTypePattern[],
    filter?: EntityScopePushdownFilter,
  ): Promise<readonly WorkspaceTagEntry[]>;
  getTagMeta(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagMeta | null>;
  upsertTagMeta(
    workspaceId: WorkspaceId,
    tagKey: string,
    input: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMeta>;
  countOutOfScopeTaggedEntities(
    workspaceId: WorkspaceId,
    tagKey: string,
    entityTypes: readonly EntityTypePattern[],
    filter: EntityScopePushdownFilter,
  ): Promise<number>;
  renameOrMergeTag(
    workspaceId: WorkspaceId,
    sourceTag: string,
    targetTag: string,
    metaPatch?: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMutationResult>;
  deleteTag(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagDeleteResult>;
}
