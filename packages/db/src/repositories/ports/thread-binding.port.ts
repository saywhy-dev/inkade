import type {
  AdeThreadBinding,
  ClaimThreadBindingInput,
  CreateThreadBindingInput,
  DocumentId,
  OutlineNodeId,
  UpdateThreadBindingInput,
} from "@inkade/core";

export interface ListThreadBindingsOptions {
  readonly documentId?: DocumentId | undefined;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly status?: AdeThreadBinding["status"] | undefined;
}

export interface ThreadBindingRepo {
  listThreadBindings(
    workspaceId: string,
    options?: ListThreadBindingsOptions,
  ): Promise<readonly AdeThreadBinding[]>;
  getThreadBindingById(
    workspaceId: string,
    bindingId: string,
  ): Promise<AdeThreadBinding | null>;
  getThreadBindingByExternal(
    workspaceId: string,
    adeKind: string,
    externalThreadId: string,
  ): Promise<AdeThreadBinding | null>;
  upsertThreadBinding(
    workspaceId: string,
    input: CreateThreadBindingInput,
    options?: { readonly id?: string | undefined },
  ): Promise<AdeThreadBinding>;
  updateThreadBinding(
    workspaceId: string,
    bindingId: string,
    input: UpdateThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  claimThreadBinding(
    workspaceId: string,
    bindingId: string,
    input: ClaimThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  deleteThreadBinding(workspaceId: string, bindingId: string): Promise<void>;
}
