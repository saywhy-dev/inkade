import type {
  AdeThreadBinding,
  AdeThreadStatus,
  AgentActivityItem,
  ClaimThreadBindingInput,
  CreateThreadBindingInput,
  EntityType,
  SpaceId,
  ThreadBindingId,
  UpdateThreadBindingInput,
  WorkspaceId,
} from "@inkade/core";

export interface ListThreadBindingsOptions {
  readonly targetType?: EntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly status?: AdeThreadStatus | undefined;
  readonly includeReleased?: boolean | undefined;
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
    options?: { readonly id?: ThreadBindingId | undefined },
  ): Promise<AdeThreadBinding>;
  updateThreadBinding(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
    input: UpdateThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  appendThreadActivity(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
    activity: AgentActivityItem,
  ): Promise<AdeThreadBinding>;
  claimThreadBinding(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
    input: ClaimThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  releaseThreadBinding(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId,
    releasedAt?: string,
  ): Promise<AdeThreadBinding>;
  listExpiredLeaseBindings(
    workspaceId: WorkspaceId,
    asOfIso: string,
  ): Promise<readonly AdeThreadBinding[]>;
  listCancelTimedOutBindings(
    workspaceId: WorkspaceId,
    beforeCancelRequestedAtIso: string,
  ): Promise<readonly AdeThreadBinding[]>;
  deleteThreadBinding(workspaceId: WorkspaceId, bindingId: ThreadBindingId): Promise<void>;
}
