import type {
  AttachmentId,
  DocumentAssetId,
  DocumentId,
  EntityAttachmentId,
  EntityCommentId,
  EntityPropertySchemaId,
  EntityTagId,
  LinkId,
  ObjectId,
  OutlineNodeId,
  PdfAnnotationId,
  ProjectId,
  ProjectMilestoneId,
  SavedViewId,
  SpaceId,
  TaskId,
  TemplateId,
  ThreadBindingId,
  WorkflowStateId,
} from "../ids.ts";
import type {
  CustomEntityType,
  ObjectBlobRole,
  ObjectBlobSource,
  ObjectCapability,
  ObjectDefaultLayout,
  ObjectTypeIcon,
  OpenEntityType,
} from "../open-objects/types.ts";
import type { UserPreferencesPatch } from "../preferences.ts";
import { CORE_ENTITY_TYPES, type EntityRef } from "./common.ts";
import type { CreateDocumentInput, DocumentStatus, DocumentTriagePatch } from "./document.ts";
import type { CreateEntityCommentInput, UpdateEntityCommentInput } from "./entity-comment.ts";
import type { CreateEntityLinkInput, UpdateEntityLinkInput } from "./entity-link.ts";
import type { OutlineBatchOperation } from "./outline.ts";
import type { CreatePdfAnnotationInput, UpdatePdfAnnotationInput } from "./pdf.ts";
import type {
  CreateMilestoneInput,
  CreateProjectInput,
  UpdateMilestoneInput,
  UpdateProjectInput,
} from "./project.ts";
import type {
  PropertyFieldDefinitionInput,
  PropertySchemaScopeType,
} from "./property-schema.ts";
import type { CreateSavedViewInput, UpdateSavedViewInput } from "./saved-view.ts";
import type { CreateSpaceInput, UpdateSpaceInput } from "./space.ts";
import type { UpsertWorkspaceTagInput } from "./tag.ts";
import type { CreateTaskInput, UpdateTaskInput } from "./task.ts";
import type { CreateDocumentTemplateInput, UpdateDocumentTemplateInput } from "./template.ts";
import type { CreateThreadBindingInput, UpdateThreadBindingInput } from "./thread.ts";
import type { CreateWorkflowStateInput, UpdateWorkflowStateInput } from "./workflow.ts";
import { defineLiteralSet, defineLiteralSubset } from "../domain-literals.ts";

export type SyncOutlineBatchOperation =
  | (Extract<OutlineBatchOperation, { readonly op: "create" }> & {
      readonly id?: OutlineNodeId | undefined;
      readonly explicitOrderKey?: string | undefined;
    })
  | Extract<OutlineBatchOperation, { readonly op: "update" }>
  | (Extract<OutlineBatchOperation, { readonly op: "move" }> & {
      readonly explicitOrderKey?: string | undefined;
    })
  | Extract<OutlineBatchOperation, { readonly op: "delete" }>;

export interface SyncDailyAppendInput {
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
  readonly parentNodeId?: OutlineNodeId | null | undefined;
  readonly orderKey?: string | undefined;
  readonly embeddedEntity?: EntityRef | null | undefined;
}

export type SyncUpsertSpaceInput = CreateSpaceInput | UpdateSpaceInput;
export type SyncUpsertTemplateInput = CreateDocumentTemplateInput | UpdateDocumentTemplateInput;
export type SyncUpsertSavedViewInput = CreateSavedViewInput | UpdateSavedViewInput;
export type SyncPdfAnnotationUpsertInput = CreatePdfAnnotationInput | UpdatePdfAnnotationInput;
export type SyncUpsertMilestoneInput = CreateMilestoneInput | UpdateMilestoneInput;
export type SyncUpsertWorkflowStateInput = CreateWorkflowStateInput | UpdateWorkflowStateInput;

/** Read-only or server-derived built-in entity types forbidden from client `object.upsert`. */
export const SYNC_READONLY_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSubset(CORE_ENTITY_TYPES, [
  "workspace",
  "outline_node",
  "attachment_meta",
  "document_artifact",
  "calendar_event",
  "context_pack",
  "task_reminder",
  "focus_session",
  "entity_property_index",
]);
export type SyncReadonlyEntityType = (typeof SYNC_READONLY_ENTITY_TYPES.values)[number];

/** Writable built-in entity types accepted by Sync V3 `object.upsert`. */
export const SYNC_WRITABLE_UPSERT_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSubset(
  CORE_ENTITY_TYPES,
  [
    "object_type",
    "space",
    "workflow_state",
    "project",
    "project_milestone",
    "document",
    "task",
    "document_template",
    "saved_view",
    "workspace_tag",
    "document_asset",
  ],
);
export type SyncWritableUpsertEntityType =
  (typeof SYNC_WRITABLE_UPSERT_ENTITY_TYPES.values)[number];

/** Built-in entity types accepted by Sync V3 `object.patch`. */
export const SYNC_PATCHABLE_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSubset(CORE_ENTITY_TYPES, [
  "document",
  "task",
  "project",
  "user_preferences",
  "object_type",
]);
export type SyncPatchableEntityType = (typeof SYNC_PATCHABLE_ENTITY_TYPES.values)[number];

/** Built-in entity types accepted by Sync V3 `object.lifecycle`. */
export const SYNC_LIFECYCLE_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSubset(CORE_ENTITY_TYPES, [
  "object_type",
  "space",
  "workflow_state",
  "project",
  "project_milestone",
  "document",
  "task",
  "document_template",
  "saved_view",
  "document_asset",
]);
export type SyncLifecycleEntityType = (typeof SYNC_LIFECYCLE_ENTITY_TYPES.values)[number];

export const SYNC_LIFECYCLE_TRANSITIONS = /*#__PURE__*/ defineLiteralSet([
  "trash",
  "restore",
  "archive",
  "delete",
  "hard_delete",
]);
export type SyncLifecycleTransition = (typeof SYNC_LIFECYCLE_TRANSITIONS.values)[number];

export interface SyncEntityIdMap {
  readonly object_type: OpenEntityType;
  readonly space: SpaceId;
  readonly workflow_state: WorkflowStateId;
  readonly project: ProjectId;
  readonly project_milestone: ProjectMilestoneId;
  readonly document: DocumentId;
  readonly task: TaskId;
  readonly document_template: TemplateId;
  readonly saved_view: SavedViewId;
  readonly workspace_tag: string;
  readonly document_asset: DocumentAssetId;
  readonly user_preferences: string;
}

export interface SyncObjectTypeUpsertPayload {
  readonly name?: string | undefined;
  readonly pluralName?: string | undefined;
  readonly icon?: ObjectTypeIcon | null | undefined;
  readonly description?: string | undefined;
  readonly capabilities?: readonly ObjectCapability[] | undefined;
  readonly defaultLayout?: ObjectDefaultLayout | undefined;
  readonly allowAgentWrite?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

export type SyncObjectTypePatchPayload = SyncObjectTypeUpsertPayload;

export type SyncDocumentCreateMeta = Omit<CreateDocumentInput, "contentMarkdown">;

/** Mutually exclusive prose body wire choice: inline markdown OR pre-uploaded blob SHA-256. */
export type SyncProseBodyChoice =
  | {
      readonly contentMarkdown: string;
      readonly contentBlobSha256?: never;
    }
  | {
      readonly contentMarkdown?: never;
      readonly contentBlobSha256: string;
    };

export type SyncDocumentUpsertPayload = SyncDocumentCreateMeta &
  SyncProseBodyChoice & {
    readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
  };

export type SyncProjectMilestoneUpsertPayload = SyncUpsertMilestoneInput & {
  readonly projectId: ProjectId;
};

export type SyncDocumentAssetUpsertPayload = SyncPdfAnnotationUpsertInput & {
  readonly annotationId: PdfAnnotationId;
  readonly documentId: DocumentId;
  readonly noteNodeId?: OutlineNodeId | null | undefined;
};

export interface SyncDocumentMetaPatch {
  readonly title?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
  readonly slug?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly pinned?: boolean | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly addTags?: readonly string[] | undefined;
  readonly removeTags?: readonly string[] | undefined;
  readonly propertiesPatch?: Readonly<Record<string, unknown>> | undefined;
  readonly triagePatch?: DocumentTriagePatch | undefined;
  readonly syncBacklinks?: boolean | undefined;
}

/** Validated open-object creation/upsert payload excluding server-owned trust/visibility fields. */
export interface OpenObjectUpsertPayload {
  readonly spaceId?: SpaceId | null | undefined;
  readonly parentId?: ObjectId | null | undefined;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly coverBlobId?: AttachmentId | null | undefined;
  readonly data?: Record<string, unknown> | undefined;
}

/** Validated open-object patch payload excluding server-owned trust/visibility fields. */
export interface OpenObjectPatchPayload {
  readonly spaceId?: SpaceId | null | undefined;
  readonly parentId?: ObjectId | null | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly coverBlobId?: AttachmentId | null | undefined;
  readonly data?: Record<string, unknown> | undefined;
  readonly expectedVersion?: number | undefined;
}

/** Exhaustive built-in upsert payload map for Sync V3 `object.upsert`. */
export interface SyncUpsertPayloadMap {
  readonly object_type: SyncObjectTypeUpsertPayload;
  readonly space: SyncUpsertSpaceInput;
  readonly workflow_state: SyncUpsertWorkflowStateInput;
  readonly project: CreateProjectInput;
  readonly project_milestone: SyncProjectMilestoneUpsertPayload;
  readonly document: SyncDocumentUpsertPayload;
  readonly task: CreateTaskInput;
  readonly document_template: SyncUpsertTemplateInput;
  readonly saved_view: SyncUpsertSavedViewInput;
  readonly workspace_tag: UpsertWorkspaceTagInput;
  readonly document_asset: SyncDocumentAssetUpsertPayload;
}

/** Exhaustive built-in patch payload map for Sync V3 `object.patch`. */
export interface SyncPatchPayloadMap {
  readonly document: SyncDocumentMetaPatch;
  readonly task: UpdateTaskInput;
  readonly project: UpdateProjectInput;
  readonly user_preferences: UserPreferencesPatch;
  readonly object_type: SyncObjectTypePatchPayload;
}

export type AssertSyncUpsertPayloadMapComplete<
  TMap extends { readonly [K in SyncWritableUpsertEntityType]: unknown },
> = TMap;

export type AssertSyncPatchPayloadMapComplete<
  TMap extends { readonly [K in SyncPatchableEntityType]: unknown },
> = TMap;

type _AssertUpsertMapExact = Exclude<
  SyncWritableUpsertEntityType,
  keyof SyncUpsertPayloadMap
> extends never
  ? Exclude<keyof SyncUpsertPayloadMap, SyncWritableUpsertEntityType> extends never
    ? true
    : never
  : never;
const _assertUpsertMapExact: _AssertUpsertMapExact = true;
void _assertUpsertMapExact;

type _AssertPatchMapExact = Exclude<
  SyncPatchableEntityType,
  keyof SyncPatchPayloadMap
> extends never
  ? Exclude<keyof SyncPatchPayloadMap, SyncPatchableEntityType> extends never
    ? true
    : never
  : never;
const _assertPatchMapExact: _AssertPatchMapExact = true;
void _assertPatchMapExact;

export type SyncObjectUpsertEntityType = SyncWritableUpsertEntityType | CustomEntityType;
export type SyncObjectPatchEntityType = SyncPatchableEntityType | CustomEntityType;
export type SyncObjectLifecycleEntityType = SyncLifecycleEntityType | CustomEntityType;

export type SyncUpsertPayloadFor<T extends SyncObjectUpsertEntityType> =
  T extends SyncWritableUpsertEntityType
    ? SyncUpsertPayloadMap[T]
    : OpenObjectUpsertPayload;

export type SyncPatchPayloadFor<T extends SyncObjectPatchEntityType> =
  T extends SyncPatchableEntityType
    ? SyncPatchPayloadMap[T]
    : OpenObjectPatchPayload;

export type BuiltInObjectUpsertOp = {
  readonly [K in SyncWritableUpsertEntityType]: {
    readonly op: "object.upsert";
    readonly entityType: K;
    readonly entityId: SyncEntityIdMap[K];
    readonly payload: SyncUpsertPayloadMap[K];
  };
}[SyncWritableUpsertEntityType];

export interface CustomObjectUpsertOp {
  readonly op: "object.upsert";
  readonly entityType: CustomEntityType;
  readonly entityId: ObjectId;
  readonly payload: OpenObjectUpsertPayload;
}

export type ObjectUpsertOp = BuiltInObjectUpsertOp | CustomObjectUpsertOp;

export type BuiltInObjectPatchOp = {
  readonly [K in SyncPatchableEntityType]: {
    readonly op: "object.patch";
    readonly entityType: K;
    readonly entityId: SyncEntityIdMap[K];
    readonly expectedVersion?: number | undefined;
    readonly patch: SyncPatchPayloadMap[K];
  };
}[SyncPatchableEntityType];

export interface CustomObjectPatchOp {
  readonly op: "object.patch";
  readonly entityType: CustomEntityType;
  readonly entityId: ObjectId;
  readonly expectedVersion?: number | undefined;
  readonly patch: OpenObjectPatchPayload;
}

export type ObjectPatchOp = BuiltInObjectPatchOp | CustomObjectPatchOp;

export interface SyncLifecycleTransitionParams {
  readonly fallbackStateId?: WorkflowStateId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly annotationId?: PdfAnnotationId | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly archived?: boolean | undefined;
  readonly expectedTrashGeneration?: string | undefined;
}

export type BuiltInObjectLifecycleOp = {
  readonly [K in SyncLifecycleEntityType]: {
    readonly op: "object.lifecycle";
    readonly entityType: K;
    readonly entityId: SyncEntityIdMap[K];
    readonly transition: SyncLifecycleTransition;
    readonly expectedVersion?: number | undefined;
    readonly transitionParams?: SyncLifecycleTransitionParams | undefined;
  };
}[SyncLifecycleEntityType];

export interface CustomObjectLifecycleOp {
  readonly op: "object.lifecycle";
  readonly entityType: CustomEntityType;
  readonly entityId: ObjectId;
  readonly transition: SyncLifecycleTransition;
  readonly expectedVersion?: number | undefined;
  readonly transitionParams?: SyncLifecycleTransitionParams | undefined;
}

export type ObjectLifecycleOp = BuiltInObjectLifecycleOp | CustomObjectLifecycleOp;

export type SyncCreateEntityCommentInput = Omit<
  CreateEntityCommentInput,
  "authorType" | "authorName"
>;

export type SyncThreadBindingUpsertInput =
  | Omit<CreateThreadBindingInput, "target" | "spaceId">
  | UpdateThreadBindingInput;

export type RelationMutateOp =
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_tag";
      readonly action: "attach";
      readonly entityId: EntityTagId;
      readonly spaceId?: SpaceId | undefined;
      readonly targetType: OpenEntityType;
      readonly targetId: string;
      readonly tagKey: string;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_tag";
      readonly action: "detach";
      readonly entityId: EntityTagId;
      readonly targetType: OpenEntityType;
      readonly targetId: string;
      readonly tagKey: string;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_link";
      readonly action: "create";
      readonly entityId: LinkId;
      readonly input: CreateEntityLinkInput;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_link";
      readonly action: "update";
      readonly entityId: LinkId;
      readonly expectedVersion?: number | undefined;
      readonly patch: UpdateEntityLinkInput;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_link";
      readonly action: "delete";
      readonly entityId: LinkId;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_comment";
      readonly action: "create";
      readonly entityId: EntityCommentId;
      readonly targetType: OpenEntityType;
      readonly targetId: string;
      readonly spaceId?: SpaceId | undefined;
      readonly input: SyncCreateEntityCommentInput;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_comment";
      readonly action: "update";
      readonly entityId: EntityCommentId;
      readonly expectedVersion?: number | undefined;
      readonly patch: UpdateEntityCommentInput;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_comment";
      readonly action: "delete";
      readonly entityId: EntityCommentId;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "object_blob";
      readonly action: "bind";
      readonly entityId: EntityAttachmentId;
      readonly blobId: AttachmentId;
      readonly targetType: OpenEntityType;
      readonly targetId: string;
      readonly role: ObjectBlobRole;
      readonly source?: ObjectBlobSource | undefined;
      readonly sourceRefId?: string | undefined;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "object_blob";
      readonly action: "unbind";
      readonly entityId: EntityAttachmentId;
      readonly blobId: AttachmentId;
      readonly targetType: OpenEntityType;
      readonly targetId: string;
      readonly role?: ObjectBlobRole | undefined;
      readonly sourceRefId?: string | undefined;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_property_schema";
      readonly action: "upsert";
      readonly entityId: EntityPropertySchemaId;
      readonly entityType: OpenEntityType;
      readonly scopeType: PropertySchemaScopeType;
      readonly scopeId?: string | null | undefined;
      readonly fields: readonly PropertyFieldDefinitionInput[];
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "entity_property_schema";
      readonly action: "delete";
      readonly entityId: EntityPropertySchemaId;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "thread_binding";
      readonly action: "upsert";
      readonly entityId: ThreadBindingId;
      readonly targetType: OpenEntityType;
      readonly targetId: string;
      readonly spaceId?: SpaceId | undefined;
      readonly input: SyncThreadBindingUpsertInput;
    }
  | {
      readonly op: "relation.mutate";
      readonly relation: "thread_binding";
      readonly action: "delete";
      readonly entityId: ThreadBindingId;
      readonly targetType?: OpenEntityType | undefined;
      readonly targetId?: string | undefined;
    };

export type ProsePatchOp = {
  readonly op: "prose.patch";
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly baseContentSha256: string;
  readonly contentSha256?: string | undefined;
  readonly referencedAttachmentIds: readonly AttachmentId[];
} & SyncProseBodyChoice;

export interface OutlineBatchOp {
  readonly op: "outline.batch";
  readonly entityId: DocumentId;
  readonly dailyDate?: string | undefined;
  readonly baseVersion?: number | undefined;
  readonly operations: readonly SyncOutlineBatchOperation[];
}

export interface DailyAppendOp {
  readonly op: "daily.append";
  readonly entityId: string;
  readonly date: string;
  readonly nodeId: OutlineNodeId;
  readonly input: SyncDailyAppendInput;
}

export type SyncMutationOp =
  | ObjectUpsertOp
  | ObjectPatchOp
  | ObjectLifecycleOp
  | RelationMutateOp
  | ProsePatchOp
  | OutlineBatchOp
  | DailyAppendOp;
