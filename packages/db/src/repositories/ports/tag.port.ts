import type {
  DocumentId,
  SavedViewId,
  UpsertWorkspaceTagInput,
  WorkspaceId,
  WorkspaceTagEntry,
  WorkspaceTagMeta,
} from "@inkade/core";
import type { DocumentScopePushdownFilter } from "../sqlite/scope-pushdown.ts";

export interface WorkspaceTagMutationResult {
  readonly tag: WorkspaceTagEntry;
  readonly affectedDocumentIds: readonly DocumentId[];
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export interface WorkspaceTagDeleteResult {
  readonly deleted: boolean;
  readonly affectedDocumentIds: readonly DocumentId[];
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export type WorkspaceTagMetaPatchInput = Omit<UpsertWorkspaceTagInput, "renameTo" | "mergeInto">;

export interface TagRepo {
  listTags(
    workspaceId: WorkspaceId,
    filter?: DocumentScopePushdownFilter,
  ): Promise<readonly WorkspaceTagEntry[]>;
  getTagMeta(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagMeta | null>;
  upsertTagMeta(
    workspaceId: WorkspaceId,
    tagKey: string,
    input: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMeta>;
  countOutOfScopeTaggedDocuments(
    workspaceId: WorkspaceId,
    tagKey: string,
    filter: DocumentScopePushdownFilter,
  ): Promise<number>;
  renameOrMergeTag(
    workspaceId: WorkspaceId,
    sourceTag: string,
    targetTag: string,
    metaPatch?: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMutationResult>;
  deleteTag(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagDeleteResult>;
}
