import type {
  ActorType,
  AttachmentId,
  AttachmentRecord,
  CommentAnchor,
  CommentAnchorKind,
  CommentAuthorType,
  CommentColor,
  CommentStatus,
  ContentTrustTier,
  CreateEntityLinkInput,
  EntityAttachmentId,
  EntityAttachmentRecord,
  EntityAttachmentRole,
  EntityCommentId,
  EntityCommentRecord,
  EntityCommentThread,
  EntityLinkReanchorStatus,
  EntityLinkRecord,
  EntityLinkRelationKind,
  EntityPropertyIndexRow,
  EntityPropertySchema,
  EntityPropertySchemaId,
  EntityRef,
  EntityTagId,
  EntityTagRecord,
  EntityType,
  EntityTypePattern,
  InboxFeedCommentReplyItem,
  LinkId,
  PaginatedEntityCommentsResponse,
  PropertyFieldDefinition,
  PropertySchemaScopeType,
  SpaceId,
  ThreadBindingId,
  UpdateEntityCommentInput,
  UpdateEntityLinkInput,
  WakeEventId,
  WorkspaceId,
} from "@inkade/core";
import type { EntityScopePushdownFilter } from "../sqlite/scope-pushdown.ts";

export interface EntityRootRecord {
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly trashedAt: string | null;
}

export interface RegisterEntityRootInput {
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly trashedAt?: string | null | undefined;
}

export interface EntityRootRepo {
  get(
    workspaceId: WorkspaceId,
    entityType: EntityType,
    entityId: string,
  ): Promise<EntityRootRecord | null>;
  register(input: RegisterEntityRootInput): Promise<void>;
  updateSpace(
    workspaceId: WorkspaceId,
    entityType: EntityType,
    entityId: string,
    spaceId: SpaceId | null,
  ): Promise<void>;
  markTrashed(
    workspaceId: WorkspaceId,
    entityType: EntityType,
    entityId: string,
    trashedAt: string | null,
  ): Promise<void>;
  delete(workspaceId: WorkspaceId, entityType: EntityType, entityId: string): Promise<void>;
}

export interface ListEntityTagsOptions {
  readonly entityType?: EntityType | undefined;
  readonly entityId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tagKey?: string | undefined;
  readonly includeDeleted?: boolean | undefined;
}

export interface EntityTagRepo {
  listTagsForEntity(
    workspaceId: WorkspaceId,
    entityType: EntityType,
    entityId: string,
  ): Promise<readonly string[]>;
  listEntityTags(
    workspaceId: WorkspaceId,
    options?: ListEntityTagsOptions,
  ): Promise<readonly EntityTagRecord[]>;
  replaceTagsForEntity(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    tags: readonly string[],
  ): Promise<readonly string[]>;
  attachTag(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    tagKey: string,
    options?: { readonly id?: EntityTagId | undefined },
  ): Promise<EntityTagRecord>;
  detachTag(
    workspaceId: WorkspaceId,
    target: EntityRef,
    tagKey: string,
  ): Promise<EntityTagRecord | null>;
}

export interface EntityLinkEdge {
  readonly srcType: EntityType;
  readonly srcId: string;
  readonly srcSpaceId: SpaceId;
  readonly dstType: EntityType;
  readonly dstId: string;
  readonly dstSpaceId: SpaceId;
  readonly relationKind: EntityLinkRelationKind;
}

export interface ListEntityLinksOptions {
  readonly srcType?: EntityType | undefined;
  readonly srcId?: string | undefined;
  readonly dstType?: EntityType | undefined;
  readonly dstId?: string | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly includeUnresolved?: boolean | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
  readonly limit?: number | undefined;
}

export interface CreateEntityLinkRepoInput extends CreateEntityLinkInput {
  readonly id?: LinkId | undefined;
  readonly srcSpaceId: SpaceId;
  readonly dstSpaceId?: SpaceId | null | undefined;
}

export interface UpdateEntityLinkRepoInput extends UpdateEntityLinkInput {
  readonly dstSpaceId?: SpaceId | null | undefined;
}

export interface EntityLinkRepo {
  listLinks(
    workspaceId: WorkspaceId,
    options?: ListEntityLinksOptions,
  ): Promise<readonly EntityLinkRecord[]>;
  listBacklinks(
    workspaceId: WorkspaceId,
    dstType: EntityType,
    dstId: string,
    scope?: EntityScopePushdownFilter,
  ): Promise<readonly EntityLinkRecord[]>;
  listOutgoingLinks(
    workspaceId: WorkspaceId,
    srcType: EntityType,
    srcId: string,
  ): Promise<readonly EntityLinkRecord[]>;
  listWorkspaceEdges(
    workspaceId: WorkspaceId,
    scope?: EntityScopePushdownFilter,
  ): Promise<readonly EntityLinkEdge[]>;
  getLinkById(workspaceId: WorkspaceId, linkId: LinkId): Promise<EntityLinkRecord | null>;
  createLink(workspaceId: WorkspaceId, input: CreateEntityLinkRepoInput): Promise<EntityLinkRecord>;
  updateLink(
    workspaceId: WorkspaceId,
    linkId: LinkId,
    input: UpdateEntityLinkRepoInput,
  ): Promise<EntityLinkRecord>;
  deleteLink(workspaceId: WorkspaceId, linkId: LinkId): Promise<void>;
  syncOutgoingEntityLinks(
    workspaceId: WorkspaceId,
    src: EntityRef,
    srcSpaceId: SpaceId,
    markdown: string,
    options?: { readonly allowCrossSpace?: boolean | undefined },
  ): Promise<void>;
  resolveSameSpacePendingLinks(
    workspaceId: WorkspaceId,
    targetDoc: {
      readonly id: string;
      readonly spaceId: SpaceId;
      readonly slug: string;
      readonly title: string;
    },
  ): Promise<readonly EntityLinkRecord[]>;
  updateReanchorStatus(
    workspaceId: WorkspaceId,
    linkId: LinkId,
    status: EntityLinkReanchorStatus,
  ): Promise<EntityLinkRecord | null>;
}

export interface BindEntityAttachmentInput {
  readonly id?: EntityAttachmentId | undefined;
  readonly spaceId: SpaceId;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly attachmentId: AttachmentId;
  readonly role: EntityAttachmentRole;
}

export interface EntityAttachmentRepo {
  bindEntityAttachment(
    workspaceId: WorkspaceId,
    input: BindEntityAttachmentInput,
  ): Promise<EntityAttachmentRecord>;
  unbindEntityAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    target: EntityRef,
    role?: EntityAttachmentRole,
  ): Promise<readonly EntityAttachmentRecord[]>;
  listBindingsForEntity(
    workspaceId: WorkspaceId,
    target: EntityRef,
  ): Promise<readonly EntityAttachmentRecord[]>;
  listBindingsForAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly EntityAttachmentRecord[]>;
  listAttachmentsByEntity(
    workspaceId: WorkspaceId,
    target: EntityRef,
  ): Promise<readonly AttachmentRecord[]>;
}

export interface ListEntityCommentsOptions {
  readonly targetType?: EntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly tag?: string | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly color?: CommentColor | undefined;
  readonly status?: CommentStatus | "all" | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly query?: string | undefined;
  readonly includeDeleted?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ListInboxCommentRepliesOptions extends EntityScopePushdownFilter {
  readonly includeRead?: boolean | undefined;
  readonly before?: { readonly updatedAt: string; readonly id: string } | undefined;
  readonly limit?: number | undefined;
}

export interface CreateEntityCommentRepoInput {
  readonly id?: EntityCommentId | undefined;
  readonly spaceId: SpaceId;
  readonly targetType: EntityType;
  readonly targetId: string;
  readonly parentId?: EntityCommentId | null | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly color?: CommentColor | undefined;
  readonly anchor?: CommentAnchor | null | undefined;
  readonly bodyMarkdown: string;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly authorType: CommentAuthorType;
  readonly authorId?: string | null | undefined;
  readonly authorName: string;
  readonly bindingId?: ThreadBindingId | null | undefined;
}

export interface EntityCommentRepo {
  listComments(
    workspaceId: WorkspaceId,
    options?: ListEntityCommentsOptions,
  ): Promise<PaginatedEntityCommentsResponse>;
  listCommentsByTarget(
    workspaceId: WorkspaceId,
    target: EntityRef,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly EntityCommentRecord[]>;
  listCommentThreads(
    workspaceId: WorkspaceId,
    target: EntityRef,
  ): Promise<readonly EntityCommentThread[]>;
  getCommentById(
    workspaceId: WorkspaceId,
    commentId: EntityCommentId,
  ): Promise<EntityCommentRecord | null>;
  createComment(
    workspaceId: WorkspaceId,
    input: CreateEntityCommentRepoInput,
  ): Promise<EntityCommentRecord>;
  updateComment(
    workspaceId: WorkspaceId,
    commentId: EntityCommentId,
    input: UpdateEntityCommentInput,
    options?: { readonly resolvedByType?: ActorType | null | undefined },
  ): Promise<EntityCommentRecord>;
  deleteComment(workspaceId: WorkspaceId, commentId: EntityCommentId): Promise<void>;
  markCommentsSentToAgent(
    workspaceId: WorkspaceId,
    commentIds: readonly EntityCommentId[],
    wakeEventId: WakeEventId,
    sentAt: string,
  ): Promise<readonly EntityCommentRecord[]>;
  updateCommentStatus(
    workspaceId: WorkspaceId,
    commentId: EntityCommentId,
    input: {
      readonly status: CommentStatus;
      readonly resolvedAt: string | null;
      readonly resolvedByType: ActorType | null;
      readonly expectedVersion?: number | undefined;
    },
  ): Promise<EntityCommentRecord>;
  listInboxCommentReplies(
    workspaceId: WorkspaceId,
    options?: ListInboxCommentRepliesOptions,
  ): Promise<readonly InboxFeedCommentReplyItem[]>;
  countInboxCommentReplies(
    workspaceId: WorkspaceId,
    options?: Omit<ListInboxCommentRepliesOptions, "limit" | "before">,
  ): Promise<{ readonly total: number; readonly unread: number }>;
}

export interface UpsertEntityPropertySchemaRepoInput {
  readonly id?: EntityPropertySchemaId | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly entityType: EntityType;
  readonly scopeType: PropertySchemaScopeType;
  readonly scopeId?: string | null | undefined;
  readonly fields: readonly PropertyFieldDefinition[];
}

export interface QueryEntityPropertyFilter {
  readonly entityType: EntityType;
  readonly fieldKey: string;
  readonly valueText?: string | undefined;
  readonly valueNumIntMin?: number | undefined;
  readonly valueNumIntMax?: number | undefined;
  readonly valueDateFrom?: string | undefined;
  readonly valueDateTo?: string | undefined;
  readonly valueBool?: boolean | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
}

export interface EntityPropertyRepo {
  listPropertySchemas(
    workspaceId: WorkspaceId,
    entityType?: EntityType,
  ): Promise<readonly EntityPropertySchema[]>;
  getPropertySchema(
    workspaceId: WorkspaceId,
    target: {
      readonly entityType: EntityType;
      readonly scopeType: PropertySchemaScopeType;
      readonly scopeId?: string | null | undefined;
    },
  ): Promise<EntityPropertySchema | null>;
  upsertPropertySchema(
    workspaceId: WorkspaceId,
    input: UpsertEntityPropertySchemaRepoInput,
  ): Promise<EntityPropertySchema>;
  replaceEntityProperties(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    rows: readonly EntityPropertyIndexRow[],
  ): Promise<void>;
  queryPropertyIndex(
    workspaceId: WorkspaceId,
    filter: QueryEntityPropertyFilter,
  ): Promise<readonly EntityPropertyIndexRow[]>;
  reindexAllProperties(workspaceId?: WorkspaceId): Promise<number>;
}
