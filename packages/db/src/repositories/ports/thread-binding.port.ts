import type {
  AdeThreadBinding,
  ClaimThreadBindingInput,
  CreateThreadBindingInput,
  DocumentId,
  OutlineNodeId,
  ThreadBindingId,
  UpdateThreadBindingInput,
  WorkspaceId,
} from "@inkade/core";

export interface ListThreadBindingsOptions {
  readonly documentId?: DocumentId | undefined;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly status?: AdeThreadBinding["status"] | undefined;
}

export interface ThreadBindingRepo {
  listThreadBindings(
    workspaceId: WorkspaceId,
    options?: ListThreadBindingsOptions,
  ): Promise<readonly AdeThreadBinding[]>;
  getThreadBindingById(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
  ): Promise<AdeThreadBinding | null>;
  getThreadBindingByExternal(
    workspaceId: WorkspaceId,
    adeKind: string,
    externalThreadId: string,
  ): Promise<AdeThreadBinding | null>;
  upsertThreadBinding(
    workspaceId: WorkspaceId,
    input: CreateThreadBindingInput,
    options?: { readonly id?: string | undefined },
  ): Promise<AdeThreadBinding>;
  updateThreadBinding(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
    input: UpdateThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  claimThreadBinding(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
    input: ClaimThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  deleteThreadBinding(workspaceId: WorkspaceId, bindingId: ThreadBindingId): Promise<void>;
}
