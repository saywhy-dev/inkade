import type { UseMutationResult } from "@tanstack/react-query";
import type {
  AttachEntityTagInput,
  AttachmentId,
  BindEntityAttachmentInput,
  CreateEntityLinkInput,
  DetachEntityTagInput,
  DocumentId,
  EntityAttachmentRecord,
  EntityCommentId,
  EntityCommentRecord,
  EntityLinkRecord,
  EntityPropertySchema,
  EntityPropertySchemaId,
  EntityTagRecord,
  OpenEntityType,
  LinkId,
  UnbindEntityAttachmentInput,
  UpdateEntityLinkInput,
  UpsertEntityPropertySchemaInput,
} from "@inkade/core";
import type {
  CreateEntityCommentBodyInput,
  DispatchEntityCommentBodyInput,
  DispatchEntityCommentResponse,
  ReplyEntityCommentBodyInput,
  UpdateEntityCommentBodyInput,
} from "@inkade/core/contracts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core/pure";

export interface ReplyEntityCommentVariables {
  readonly commentId: EntityCommentId;
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly input: ReplyEntityCommentBodyInput;
}

export interface UpdateEntityCommentVariables {
  readonly commentId: EntityCommentId;
  readonly input: UpdateEntityCommentBodyInput;
}

export interface EntityCommentActionVariables {
  readonly commentId: EntityCommentId;
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
}

export interface DeleteEntityCommentVariables {
  readonly commentId: EntityCommentId;
  readonly targetType: OpenEntityType | null;
  readonly targetId: string | null;
}

export interface DispatchEntityCommentVariables extends EntityCommentActionVariables {
  readonly input?: DispatchEntityCommentBodyInput | undefined;
}

export interface UpdateEntityLinkVariables {
  readonly linkId: LinkId;
  readonly targetDocumentId?: DocumentId | undefined;
  readonly input: UpdateEntityLinkInput;
}

export interface DeleteEntityLinkVariables {
  readonly linkId: LinkId;
  readonly targetDocumentId: DocumentId | null;
}

export interface ReplaceEntityTagsVariables {
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly tags: readonly string[];
}

export interface BindEntityAttachmentVariables {
  readonly attachmentId: AttachmentId;
  readonly input: BindEntityAttachmentInput;
}

export interface UnbindEntityAttachmentVariables {
  readonly attachmentId: AttachmentId;
  readonly input: UnbindEntityAttachmentInput;
}

export function useCreateEntityCommentMutation(
  options?: InkadeMutationOptions<EntityCommentRecord, CreateEntityCommentBodyInput>,
): UseMutationResult<EntityCommentRecord, Error, CreateEntityCommentBodyInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.comments.create(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.entityComment(data.id), data);
        return inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: data.targetType,
          targetId: data.targetId,
          commentId: data.id,
        });
      },
    },
    options,
  );
}

export function useReplyEntityCommentMutation(
  options?: InkadeMutationOptions<EntityCommentRecord, ReplyEntityCommentVariables>,
): UseMutationResult<EntityCommentRecord, Error, ReplyEntityCommentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { commentId, input }) => client.comments.reply(commentId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: variables.targetType ?? data.targetType,
          targetId: variables.targetId ?? data.targetId,
          commentId: variables.commentId,
        }),
    },
    options,
  );
}

export function useUpdateEntityCommentMutation(
  options?: InkadeMutationOptions<EntityCommentRecord, UpdateEntityCommentVariables>,
): UseMutationResult<EntityCommentRecord, Error, UpdateEntityCommentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { commentId, input }) => client.comments.update(commentId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.entityComment(data.id), data);
        return inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: data.targetType,
          targetId: data.targetId,
          commentId: data.id,
        });
      },
    },
    options,
  );
}

export function useResolveEntityCommentMutation(
  options?: InkadeMutationOptions<EntityCommentRecord, EntityCommentActionVariables>,
): UseMutationResult<EntityCommentRecord, Error, EntityCommentActionVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { commentId }) => client.comments.resolve(commentId),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: variables.targetType ?? data.targetType,
          targetId: variables.targetId ?? data.targetId,
          commentId: data.id,
        }),
    },
    options,
  );
}

export function useReopenEntityCommentMutation(
  options?: InkadeMutationOptions<EntityCommentRecord, EntityCommentActionVariables>,
): UseMutationResult<EntityCommentRecord, Error, EntityCommentActionVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { commentId }) => client.comments.reopen(commentId),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: variables.targetType ?? data.targetType,
          targetId: variables.targetId ?? data.targetId,
          commentId: data.id,
        }),
    },
    options,
  );
}

export function useDeleteEntityCommentMutation(
  options?: InkadeMutationOptions<
    { readonly deleted: boolean; readonly id: EntityCommentId },
    DeleteEntityCommentVariables
  >,
): UseMutationResult<
  { readonly deleted: boolean; readonly id: EntityCommentId },
  Error,
  DeleteEntityCommentVariables
> {
  return useInkadeMutation(
    {
      mutationFn: (client, { commentId }) => client.comments.delete(commentId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: variables.targetType ?? undefined,
          targetId: variables.targetId ?? undefined,
          commentId: variables.commentId,
        }),
    },
    options,
  );
}

export function useDispatchEntityCommentMutation(
  options?: InkadeMutationOptions<DispatchEntityCommentResponse, DispatchEntityCommentVariables>,
): UseMutationResult<DispatchEntityCommentResponse, Error, DispatchEntityCommentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { commentId, input }) => client.comments.dispatch(commentId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) => [
        ...inkadeInvalidations.entityCommentChanged(queryClient, {
          targetType: variables.targetType ?? data.comment.targetType,
          targetId: variables.targetId ?? data.comment.targetId,
          commentId: data.comment.id,
        }),
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...inkadeInvalidations.wakeChanged(queryClient),
      ],
    },
    options,
  );
}

export function useCreateEntityLinkMutation(
  options?: InkadeMutationOptions<EntityLinkRecord, CreateEntityLinkInput>,
): UseMutationResult<EntityLinkRecord, Error, CreateEntityLinkInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.links.create(input),
      onSuccessInvalidate: ({ data, queryClient }) =>
        inkadeInvalidations.entityLinkChanged(
          queryClient,
          data.dstType === CORE_ENTITY_TYPES.byKey.Document && data.dstId ? (data.dstId as DocumentId) : undefined,
        ),
    },
    options,
  );
}

export function useUpdateEntityLinkMutation(
  options?: InkadeMutationOptions<EntityLinkRecord, UpdateEntityLinkVariables>,
): UseMutationResult<EntityLinkRecord, Error, UpdateEntityLinkVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { linkId, input }) => client.links.update(linkId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.entityLinkChanged(
          queryClient,
          variables.targetDocumentId ??
            (data.dstType === CORE_ENTITY_TYPES.byKey.Document && data.dstId ? (data.dstId as DocumentId) : undefined),
        ),
    },
    options,
  );
}

export function useDeleteEntityLinkMutation(
  options?: InkadeMutationOptions<void, DeleteEntityLinkVariables>,
): UseMutationResult<void, Error, DeleteEntityLinkVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { linkId }) => client.links.delete(linkId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.entityLinkChanged(
          queryClient,
          variables.targetDocumentId ?? undefined,
        ),
    },
    options,
  );
}

export function useAttachEntityTagMutation(
  options?: InkadeMutationOptions<EntityTagRecord, AttachEntityTagInput>,
): UseMutationResult<EntityTagRecord, Error, AttachEntityTagInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.entityTags.attach(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tagsChanged(queryClient),
    },
    options,
  );
}

export function useDetachEntityTagMutation(
  options?: InkadeMutationOptions<void, DetachEntityTagInput>,
): UseMutationResult<void, Error, DetachEntityTagInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.entityTags.detach(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tagsChanged(queryClient),
    },
    options,
  );
}

export function useReplaceEntityTagsMutation(
  options?: InkadeMutationOptions<readonly EntityTagRecord[], ReplaceEntityTagsVariables>,
): UseMutationResult<readonly EntityTagRecord[], Error, ReplaceEntityTagsVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { targetType, targetId, tags }) =>
        client.entityTags.replace(targetType, targetId, tags),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tagsChanged(queryClient),
    },
    options,
  );
}

export function useBindEntityAttachmentMutation(
  options?: InkadeMutationOptions<EntityAttachmentRecord, BindEntityAttachmentVariables>,
): UseMutationResult<EntityAttachmentRecord, Error, BindEntityAttachmentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { attachmentId, input }) =>
        client.entityAttachments.bind(attachmentId, input),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.attachmentBound(queryClient, {
          entityType: variables.input.entityType,
          entityId: variables.input.entityId,
        }),
    },
    options,
  );
}

export function useUnbindEntityAttachmentMutation(
  options?: InkadeMutationOptions<void, UnbindEntityAttachmentVariables>,
): UseMutationResult<void, Error, UnbindEntityAttachmentVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { attachmentId, input }) =>
        client.entityAttachments.unbind(attachmentId, input),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.attachmentBound(queryClient, {
          entityType: variables.input.entityType,
          entityId: variables.input.entityId,
        }),
    },
    options,
  );
}

export function useUpsertPropertySchemaMutation(
  options?: InkadeMutationOptions<EntityPropertySchema, UpsertEntityPropertySchemaInput>,
): UseMutationResult<EntityPropertySchema, Error, UpsertEntityPropertySchemaInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.propertySchemas.upsert(input),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.propertySchemaChanged(queryClient),
    },
    options,
  );
}

export function useDeletePropertySchemaMutation(
  options?: InkadeMutationOptions<void, EntityPropertySchemaId>,
): UseMutationResult<void, Error, EntityPropertySchemaId> {
  return useInkadeMutation(
    {
      mutationFn: (client, schemaId) => client.propertySchemas.delete(schemaId),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.propertySchemaChanged(queryClient),
    },
    options,
  );
}
