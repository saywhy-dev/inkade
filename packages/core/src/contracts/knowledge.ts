// Domain Slice A (Knowledge & Open Objects) endpoint descriptors & client input types.
import type {
  AttachmentId,
  AuditBatchId,
  DocumentArtifactId,
  DocumentId,
  EntityPropertySchemaId,
  ObjectId,
  OutlineNodeId,
  ProjectId,
  SpaceId,
} from "../ids.ts";
import type { ClipLookupResult } from "../clipper/templates.ts";
import type { EntityModuleDescriptor } from "../entity-registry.ts";
import type { ResolvedHierarchicalGuidance } from "../guidance.ts";
import type {
  CreateObjectInput,
  CreateObjectTypeInput,
  ObjectRecord,
  ObjectTypeRecord,
  ObjectVisibility,
  OpenEntityType,
  UpdateObjectInput,
  UpdateObjectTypeInput,
} from "../open-objects/types.ts";
import type {
  AdeThreadBinding,
  ArtifactHtmlValidationResult,
  ArtifactSandboxTicket,
  AttachEntityTagInput,
  BatchOutlineNodesRequestInput,
  BatchOutlineNodesResult,
  BatchTriageDocumentsInput,
  BatchTriageDocumentsResponse,
  ContentTrustTier,
  CreateDocumentArtifactInput,
  CreateDocumentInput,
  CreateEntityLinkInput,
  CreateMirrorNodeInput,
  CreateOutlineNodeInput,
  CreateShareLinkInput,
  DetachEntityTagInput,
  DocumentArtifact,
  DocumentArtifactSummary,
  DocumentGraph,
  DocumentKind,
  DocumentRecord,
  DocumentRevision,
  EntityAttachmentRecord,
  EntityCommentRecord,
  EntityLinkRecord,
  EntityLinkRelationKind,
  EntityPropertySchema,
  EntityTagRecord,
  ImportConflictPolicy,
  IngestClipUrlInput,
  LinkDocumentTargetInput,
  MoveOutlineNodeInput,
  OutlineNode,
  PaginatedDocumentListResponse,
  PatchDocumentSectionInput,
  PropertyFieldDefinition,
  PropertySchemaScopeType,
  PropertySchemaValidationResult,
  RelatedDocumentHit,
  RevisionDiffResult,
  SandboxRuntimeConfigStatus,
  ScaffoldDocumentInput,
  ShareLink,
  Space,
  SubmitArtifactCommentInput,
  UnlinkedMentionItem,
  UpdateDocumentArtifactInput,
  UpdateDocumentInput,
  UpdateEntityLinkInput,
  UpdateOutlineNodeInput,
  UpsertEntityPropertySchemaInput,
  UpsertWorkspaceTagInput,
  ValidateDocumentArtifactInput,
  WorkflowStateRecord,
  WorkspaceTagEntry,
} from "../types/index.ts";
import type { WakeEnvelope } from "../wake.ts";
import type {
  CaptureOriginGroup,
  CaptureSource,
} from "./capture-source.ts";
import {
  defineEndpointDescriptor,
  type ExtractPathParams,
  type RouteContractManifestEntry,
} from "./endpoint.ts";

type Empty = Record<never, never>;
type P<Path extends string> = ExtractPathParams<Path>;

/** Query/body shapes consumed by `ListDocumentsParams` and `POST /api/v1/documents`. */
export interface ListDocumentsQueryInput {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly captureSource?: CaptureSource | undefined;
  readonly captureOriginGroup?: CaptureOriginGroup | undefined;
  readonly q?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ListRevisionsQueryInput {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface DeleteDocumentQueryInput {
  readonly hard?: boolean | undefined;
}

interface DocumentGraphQueryInput {
  readonly depth?: number | undefined;
}

interface RelatedDocumentsQueryInput {
  readonly limit?: number | undefined;
}

interface RevisionDiffQueryInput {
  readonly from: number;
  readonly to: number;
}

interface ExportDocumentQueryInput {
  readonly format?: "markdown" | "md" | "docx" | undefined;
}

export interface AttestDocumentInput {
  readonly expectedVersion?: number | undefined;
  readonly expectedContentHash?: string | undefined;
}

export interface RestoreDocumentRevisionInput {
  readonly expectedVersion?: number | undefined;
}

export interface CreateDocumentRequestOptions {
  readonly keepalive?: boolean | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface UpdateDocumentRequestOptions {
  readonly keepalive?: boolean | undefined;
}

export type ImportDocxInput = {
  readonly filename?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly conflictPolicy?: ImportConflictPolicy | undefined;
} & ({ readonly file: Blob } | { readonly contentBase64: string });

interface ImportDocxJsonBodyInput {
  readonly filename?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly conflictPolicy?: ImportConflictPolicy | undefined;
  readonly contentBase64: string;
}

export interface DailyOutlineResponse {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly created: boolean;
}

export interface RevisionDiffResponse {
  readonly documentId: DocumentId;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly diff: RevisionDiffResult;
}

export interface LinkDocumentTargetResponse {
  readonly document: DocumentRecord;
  readonly linked: boolean;
  readonly alreadyLinked: boolean;
  readonly createdNodeId: OutlineNodeId | null;
}

export interface ImportDocxResponse {
  readonly document: DocumentRecord;
  readonly attachmentIds: readonly AttachmentId[];
  readonly batchId: AuditBatchId;
  readonly warnings: readonly string[];
}

export interface PromoteOutlineNodeInput {
  readonly documentId?: DocumentId | undefined;
  readonly targetSpaceId: SpaceId;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly keepLinkInNode?: boolean | undefined;
}

export interface PromoteOutlineNodeResponse {
  readonly article: DocumentRecord;
  readonly updatedNode: OutlineNode | null;
}

export interface CreateMirrorNodeResponse {
  readonly node: OutlineNode;
  readonly canonicalSourceNodeId: OutlineNodeId;
  readonly sourceDocumentId: DocumentId;
}

export interface WorkspaceOutlineNodeMatchDto {
  readonly node: OutlineNode;
  readonly documentId: DocumentId;
  readonly documentTitle: string;
  readonly spaceId: SpaceId;
  readonly documentKind: DocumentKind;
}

export interface OutlineBatchRequestOptions {
  readonly keepalive?: boolean | undefined;
}

interface OutlineNodeSearchQueryInput {
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ListObjectsResponse {
  readonly objects: readonly ObjectRecord[];
  readonly nextCursor: string | null;
}

export interface ObjectsListQuery {
  readonly typeId?: OpenEntityType | null | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly parentId?: ObjectId | null | undefined;
  readonly includeTrashed?: boolean | null | undefined;
  readonly visibility?: ObjectVisibility | null | undefined;
  readonly trustTier?: ContentTrustTier | null | undefined;
  readonly tags?: readonly string[] | null | undefined;
  readonly q?: string | null | undefined;
  readonly cursor?: string | null | undefined;
  readonly limit?: number | null | undefined;
}

interface DeleteObjectTypeQueryInput {
  readonly expectedVersion?: number | undefined;
}

export interface QueryEntitiesInput {
  readonly entityTypes?: readonly OpenEntityType[] | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly statusId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly q?: string | undefined;
  readonly propertyFilters?: Readonly<Record<string, unknown>> | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface QueryEntitiesResponse {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly trustTier?: string | undefined;
  readonly untrustedDataNotice?: string | undefined;
}

export interface DiscoverSchemaInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly includeGuidanceMeta?: boolean | undefined;
  readonly includeWorkflowStates?: boolean | undefined;
  readonly includePropertySchemas?: boolean | undefined;
}

export interface DiscoverGuidanceMetaItem {
  readonly scopeType: "space" | "project";
  readonly scopeId: string;
  readonly guidanceDocId: string;
  readonly title: string;
  readonly trustTier: string;
  readonly ownerAttested: boolean;
  readonly tokenEstimate: number;
}

interface CustomObjectTypeDescriptorWire {
  readonly entityType: OpenEntityType;
  readonly name: string;
  readonly pluralName: string;
  readonly icon: string | null;
  readonly description: string;
  readonly capabilities: readonly string[];
  readonly defaultLayout: "table" | "cards" | "board";
  readonly builtIn: false;
  readonly allowAgentWrite: boolean;
  readonly fields: readonly PropertyFieldDefinition[];
  readonly jsonSchema: Record<string, unknown>;
}

export interface DiscoverSchemaResponse {
  readonly spaces: readonly Space[];
  readonly entityTypes: readonly (EntityModuleDescriptor | CustomObjectTypeDescriptorWire)[];
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly propertySchemas?: readonly EntityPropertySchema[] | undefined;
  readonly guidanceDocs?: readonly DiscoverGuidanceMetaItem[] | undefined;
}

export interface ResolveGuidanceInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly maxTokensPerLayer?: number | undefined;
  readonly maxTotalTokens?: number | undefined;
}

interface ReplaceEntityTagsBody {
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly tags: readonly string[];
}

interface ListEntityTagsQueryInput {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tagKey?: string | undefined;
}

export interface ListEntityAttachmentsQueryInput {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly attachmentId?: AttachmentId | undefined;
}

export interface ListPropertySchemasQueryInput {
  readonly entityType?: OpenEntityType | undefined;
  readonly scopeType?: PropertySchemaScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export interface ListEntityLinksQueryInput {
  readonly srcType?: OpenEntityType | undefined;
  readonly srcId?: string | undefined;
  readonly dstType?: OpenEntityType | undefined;
  readonly dstId?: string | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly includeUnresolved?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface UpdateWorkspaceTagResponse {
  readonly tag: WorkspaceTagEntry;
  readonly renamedFrom?: string | undefined;
  readonly affectedDocumentCount?: number | undefined;
}

export interface DeleteWorkspaceTagResponse {
  readonly deleted: boolean;
  readonly tag: string;
  readonly affectedDocumentCount: number;
}

export interface IngestClipUrlResponse {
  readonly document: DocumentRecord;
  readonly mirroredImages: number;
}

export interface SubmitArtifactCommentResponse {
  readonly comment: EntityCommentRecord;
  readonly binding?: AdeThreadBinding | null | undefined;
  readonly wakeEvent?: WakeEnvelope | null | undefined;
}

export interface CreateDocumentArtifactResponse {
  readonly artifact: DocumentArtifact;
  readonly validation: ArtifactHtmlValidationResult;
  readonly fenceMarkdown: string;
  readonly document?: DocumentRecord | undefined;
}

export interface UpdateDocumentArtifactResponse {
  readonly artifact: DocumentArtifact;
  readonly validation: ArtifactHtmlValidationResult;
}

export interface DeleteDocumentArtifactResponse {
  readonly deleted: boolean;
  readonly id: DocumentArtifactId;
}

interface ListShareLinksQueryInput {
  readonly documentId?: DocumentId | undefined;
}

interface DocumentCreateResponseWire {
  readonly document: DocumentRecord;
  readonly schemaValidation?: PropertySchemaValidationResult | undefined;
}

interface DocumentDetailResponseWire {
  readonly document: DocumentRecord;
  readonly nodes?: readonly OutlineNode[] | undefined;
  readonly trustTier: ContentTrustTier;
  readonly untrustedDataNotice?: string | undefined;
}

interface DocumentRevisionsResponseWire {
  readonly revisions: readonly DocumentRevision[];
}

interface DocumentMutationResponseWire {
  readonly document: DocumentRecord;
}

type DocumentDeleteResponseWire =
  | { readonly deleted: boolean; readonly id: DocumentId }
  | { readonly document: DocumentRecord };

interface DocumentNodesResponseWire {
  readonly nodes: readonly OutlineNode[];
}

interface DocumentBacklinksResponseWire {
  readonly backlinks: readonly EntityLinkRecord[];
}

interface DocumentUnlinkedMentionsResponseWire {
  readonly mentions: readonly UnlinkedMentionItem[];
}

interface DocumentRelatedResponseWire {
  readonly related: readonly RelatedDocumentHit[];
}

interface OutlineNodeResponseWire {
  readonly node: OutlineNode;
}

interface OutlineDeleteResponseWire {
  readonly deleted: readonly OutlineNode[];
}

interface OutlineRolloverResponseWire {
  readonly nodes: readonly OutlineNode[];
}

interface OutlineSearchResponseWire {
  readonly matches: readonly WorkspaceOutlineNodeMatchDto[];
}

interface ObjectTypeListResponseWire {
  readonly objectTypes: readonly ObjectTypeRecord[];
}

interface ObjectTypeResponseWire {
  readonly objectType: ObjectTypeRecord;
}

interface ObjectDeletedResponseWire {
  readonly deleted: boolean;
}

interface ObjectResponseWire {
  readonly object: ObjectRecord;
}

interface EntityTagListResponseWire {
  readonly tags: readonly EntityTagRecord[];
}

interface EntityTagAttachResponseWire {
  readonly tag: EntityTagRecord;
}

interface EntityTagDetachResponseWire {
  readonly deleted: true;
  readonly detached: true;
}

interface EntityTagReplaceResponseWire {
  readonly tags: readonly EntityTagRecord[];
}

interface PropertySchemaListResponseWire {
  readonly schemas: readonly EntityPropertySchema[];
}

interface PropertySchemaResponseWire {
  readonly schema: EntityPropertySchema;
}

interface PropertySchemaDeleteResponseWire {
  readonly deleted: true;
  readonly id: EntityPropertySchemaId;
}

interface EntityAttachmentListResponseWire {
  readonly attachments: readonly EntityAttachmentRecord[];
}

interface EntityLinkListResponseWire {
  readonly links: readonly EntityLinkRecord[];
}

interface EntityLinkResponseWire {
  readonly link: EntityLinkRecord;
}

interface EntityLinkDeleteResponseWire {
  readonly deleted: boolean;
}

interface TagListResponseWire {
  readonly tags: readonly WorkspaceTagEntry[];
}

interface DocumentArtifactListResponseWire {
  readonly artifacts: readonly DocumentArtifactSummary[];
}

interface DocumentArtifactResponseWire {
  readonly artifact: DocumentArtifact;
}

interface ShareLinksListResponseWire {
  readonly shareLinks: readonly ShareLink[];
}

interface ShareLinkResponseWire {
  readonly shareLink: ShareLink;
}

export const listDocumentsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents", Empty, ListDocumentsQueryInput, undefined, PaginatedDocumentListResponse, readonly [200]>({ method: "GET", path: "/api/v1/documents", statuses: [200] });

export const getDailyDocumentEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/daily/:date", P<"/api/v1/documents/daily/:date">, Empty, undefined, DailyOutlineResponse, readonly [200]>({ method: "GET", path: "/api/v1/documents/daily/:date", statuses: [200] });

export const getDocumentEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id", P<"/api/v1/documents/:id">, Empty, undefined, DocumentDetailResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id", statuses: [200] });

export const listDocumentRevisionsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/revisions", P<"/api/v1/documents/:id/revisions">, ListRevisionsQueryInput, undefined, DocumentRevisionsResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/revisions", statuses: [200] });

export const getDocumentRevisionDiffEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/revisions/diff", P<"/api/v1/documents/:id/revisions/diff">, RevisionDiffQueryInput, undefined, RevisionDiffResponse, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/revisions/diff", statuses: [200] });

export const createDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents", Empty, Empty, CreateDocumentInput, DocumentCreateResponseWire, readonly [200, 201]>({ method: "POST", path: "/api/v1/documents", statuses: [200, 201] });

export const scaffoldDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/scaffold", Empty, Empty, ScaffoldDocumentInput, DocumentCreateResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/documents/scaffold", statuses: [201] });

export const batchTriageDocumentsEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/batch-triage", Empty, Empty, BatchTriageDocumentsInput, BatchTriageDocumentsResponse, readonly [200]>({ method: "POST", path: "/api/v1/documents/batch-triage", statuses: [200] });

export const ensureDailyDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/daily/:date", P<"/api/v1/documents/daily/:date">, Empty, undefined, DailyOutlineResponse, readonly [200, 201]>({ method: "POST", path: "/api/v1/documents/daily/:date", statuses: [200, 201] });

export const updateDocumentEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/documents/:id", P<"/api/v1/documents/:id">, Empty, UpdateDocumentInput, DocumentCreateResponseWire, readonly [200]>({ method: "PATCH", path: "/api/v1/documents/:id", statuses: [200] });

export const deleteDocumentEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/documents/:id", P<"/api/v1/documents/:id">, DeleteDocumentQueryInput, undefined, DocumentDeleteResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/documents/:id", statuses: [200] });

export const patchDocumentSectionEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/patch-section", P<"/api/v1/documents/:id/patch-section">, Empty, PatchDocumentSectionInput, DocumentMutationResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/patch-section", statuses: [200] });

export const restoreDocumentRevisionEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/revisions/:version/restore", P<"/api/v1/documents/:id/revisions/:version/restore">, Empty, RestoreDocumentRevisionInput | undefined, DocumentMutationResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/revisions/:version/restore", statuses: [200] });

export const trashDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/trash", P<"/api/v1/documents/:id/trash">, Empty, undefined, DocumentMutationResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/trash", statuses: [200] });

export const restoreDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/restore", P<"/api/v1/documents/:id/restore">, Empty, undefined, DocumentMutationResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/restore", statuses: [200] });

export const attestDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/attest", P<"/api/v1/documents/:id/attest">, Empty, AttestDocumentInput, DocumentMutationResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/attest", statuses: [200] });

export const readAgentUpdateDocumentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/read-agent-update", P<"/api/v1/documents/:id/read-agent-update">, Empty, undefined, DocumentMutationResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/read-agent-update", statuses: [200] });

export const listDocumentNodesEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/nodes", P<"/api/v1/documents/:id/nodes">, Empty, undefined, DocumentNodesResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/nodes", statuses: [200] });

export const listDocumentBacklinksEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/backlinks", P<"/api/v1/documents/:id/backlinks">, Empty, undefined, DocumentBacklinksResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/backlinks", statuses: [200] });

export const listDocumentUnlinkedMentionsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/unlinked-mentions", P<"/api/v1/documents/:id/unlinked-mentions">, Empty, undefined, DocumentUnlinkedMentionsResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/unlinked-mentions", statuses: [200] });

export const getDocumentGraphEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/graph", P<"/api/v1/documents/:id/graph">, DocumentGraphQueryInput, undefined, DocumentGraph, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/graph", statuses: [200] });

export const linkDocumentTargetEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/link-target", P<"/api/v1/documents/:id/link-target">, Empty, LinkDocumentTargetInput, LinkDocumentTargetResponse, readonly [200]>({ method: "POST", path: "/api/v1/documents/:id/link-target", statuses: [200] });

export const getRelatedDocumentsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/related", P<"/api/v1/documents/:id/related">, RelatedDocumentsQueryInput, undefined, DocumentRelatedResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/related", statuses: [200] });

export const exportDocumentEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/export", P<"/api/v1/documents/:id/export">, ExportDocumentQueryInput, undefined, string | Uint8Array, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/export", statuses: [200] });

export const importDocxEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/import-docx", Empty, Empty, ImportDocxJsonBodyInput, ImportDocxResponse, readonly [201]>({ method: "POST", path: "/api/v1/documents/import-docx", statuses: [201] });

export const exportWorkspaceZipEndpoint = defineEndpointDescriptor<"GET", "/api/v1/export/zip", Empty, Empty, undefined, Uint8Array, readonly [200]>({ method: "GET", path: "/api/v1/export/zip", statuses: [200] });

export const createOutlineNodeEndpoint = defineEndpointDescriptor<"POST", "/api/v1/outline-nodes", Empty, Empty, CreateOutlineNodeInput, OutlineNodeResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/outline-nodes", statuses: [201] });

export const batchOutlineNodesEndpoint = defineEndpointDescriptor<"POST", "/api/v1/outline-nodes/batch", Empty, Empty, BatchOutlineNodesRequestInput, BatchOutlineNodesResult, readonly [200]>({ method: "POST", path: "/api/v1/outline-nodes/batch", statuses: [200] });

export const rolloverOutlineNodesEndpoint = defineEndpointDescriptor<"POST", "/api/v1/outline-nodes/rollover", Empty, Empty, { readonly fromDocumentId: DocumentId; readonly toDocumentId: DocumentId }, OutlineRolloverResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/outline-nodes/rollover", statuses: [200] });

export const searchOutlineNodesEndpoint = defineEndpointDescriptor<"GET", "/api/v1/outline-nodes/search", Empty, OutlineNodeSearchQueryInput, undefined, OutlineSearchResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/outline-nodes/search", statuses: [200] });

export const mirrorOutlineNodeEndpoint = defineEndpointDescriptor<"POST", "/api/v1/outline-nodes/:id/mirror", P<"/api/v1/outline-nodes/:id/mirror">, Empty, CreateMirrorNodeInput, CreateMirrorNodeResponse, readonly [201]>({ method: "POST", path: "/api/v1/outline-nodes/:id/mirror", statuses: [201] });

export const updateOutlineNodeEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/outline-nodes/:id", P<"/api/v1/outline-nodes/:id">, Empty, UpdateOutlineNodeInput, OutlineNodeResponseWire, readonly [200]>({ method: "PATCH", path: "/api/v1/outline-nodes/:id", statuses: [200] });

export const deleteOutlineNodeEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/outline-nodes/:id", P<"/api/v1/outline-nodes/:id">, Empty, undefined, OutlineDeleteResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/outline-nodes/:id", statuses: [200] });

export const moveOutlineNodeEndpoint = defineEndpointDescriptor<"POST", "/api/v1/outline-nodes/:id/move", P<"/api/v1/outline-nodes/:id/move">, Empty, MoveOutlineNodeInput, OutlineNodeResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/outline-nodes/:id/move", statuses: [200] });

export const promoteOutlineNodeEndpoint = defineEndpointDescriptor<"POST", "/api/v1/outline-nodes/:id/promote", P<"/api/v1/outline-nodes/:id/promote">, Empty, PromoteOutlineNodeInput, PromoteOutlineNodeResponse, readonly [201]>({ method: "POST", path: "/api/v1/outline-nodes/:id/promote", statuses: [201] });

export const listObjectTypesEndpoint = defineEndpointDescriptor<"GET", "/api/v1/object-types", Empty, Empty, undefined, ObjectTypeListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/object-types", statuses: [200] });

export const getObjectTypeEndpoint = defineEndpointDescriptor<"GET", "/api/v1/object-types/:typeId", P<"/api/v1/object-types/:typeId">, Empty, undefined, ObjectTypeResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/object-types/:typeId", statuses: [200] });

export const createObjectTypeEndpoint = defineEndpointDescriptor<"POST", "/api/v1/object-types", Empty, Empty, CreateObjectTypeInput, ObjectTypeResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/object-types", statuses: [201] });

export const updateObjectTypeEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/object-types/:typeId", P<"/api/v1/object-types/:typeId">, Empty, UpdateObjectTypeInput, ObjectTypeResponseWire, readonly [200]>({ method: "PATCH", path: "/api/v1/object-types/:typeId", statuses: [200] });

export const deleteObjectTypeEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/object-types/:typeId", P<"/api/v1/object-types/:typeId">, DeleteObjectTypeQueryInput, undefined, ObjectDeletedResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/object-types/:typeId", statuses: [200] });

export const listObjectsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/objects", Empty, ObjectsListQuery, undefined, ListObjectsResponse, readonly [200]>({ method: "GET", path: "/api/v1/objects", statuses: [200] });

export const getObjectEndpoint = defineEndpointDescriptor<"GET", "/api/v1/objects/:id", P<"/api/v1/objects/:id">, Empty, undefined, ObjectResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/objects/:id", statuses: [200] });

export const createObjectEndpoint = defineEndpointDescriptor<"POST", "/api/v1/objects", Empty, Empty, CreateObjectInput, ObjectResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/objects", statuses: [201] });

export const updateObjectEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/objects/:id", P<"/api/v1/objects/:id">, Empty, UpdateObjectInput, ObjectResponseWire, readonly [200]>({ method: "PATCH", path: "/api/v1/objects/:id", statuses: [200] });

export const trashObjectEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/objects/:id", P<"/api/v1/objects/:id">, Empty, undefined, ObjectResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/objects/:id", statuses: [200] });

export const restoreObjectEndpoint = defineEndpointDescriptor<"POST", "/api/v1/objects/:id/restore", P<"/api/v1/objects/:id/restore">, Empty, undefined, ObjectResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/objects/:id/restore", statuses: [200] });

export const hardDeleteObjectEndpoint = defineEndpointDescriptor<"POST", "/api/v1/objects/:id/hard-delete", P<"/api/v1/objects/:id/hard-delete">, Empty, undefined, ObjectDeletedResponseWire, readonly [200]>({ method: "POST", path: "/api/v1/objects/:id/hard-delete", statuses: [200] });

export const listEntityTagsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/entity-tags", Empty, ListEntityTagsQueryInput, undefined, EntityTagListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/entity-tags", statuses: [200] });

export const attachEntityTagEndpoint = defineEndpointDescriptor<"POST", "/api/v1/entity-tags", Empty, Empty, AttachEntityTagInput, EntityTagAttachResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/entity-tags", statuses: [201] });

export const detachEntityTagEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/entity-tags", Empty, Empty, DetachEntityTagInput, EntityTagDetachResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/entity-tags", statuses: [200] });

export const replaceEntityTagsEndpoint = defineEndpointDescriptor<"PUT", "/api/v1/entity-tags/replace", Empty, Empty, ReplaceEntityTagsBody, EntityTagReplaceResponseWire, readonly [200]>({ method: "PUT", path: "/api/v1/entity-tags/replace", statuses: [200] });

export const listPropertySchemasEndpoint = defineEndpointDescriptor<"GET", "/api/v1/property-schemas", Empty, ListPropertySchemasQueryInput, undefined, PropertySchemaListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/property-schemas", statuses: [200] });

export const putPropertySchemaEndpoint = defineEndpointDescriptor<"PUT", "/api/v1/property-schemas", Empty, Empty, UpsertEntityPropertySchemaInput, PropertySchemaResponseWire, readonly [200]>({ method: "PUT", path: "/api/v1/property-schemas", statuses: [200] });

export const postPropertySchemaEndpoint = defineEndpointDescriptor<"POST", "/api/v1/property-schemas", Empty, Empty, UpsertEntityPropertySchemaInput, PropertySchemaResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/property-schemas", statuses: [201] });

export const deletePropertySchemaEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/property-schemas/:id", P<"/api/v1/property-schemas/:id">, Empty, undefined, PropertySchemaDeleteResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/property-schemas/:id", statuses: [200] });

export const listEntityAttachmentsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/entity-attachments", Empty, ListEntityAttachmentsQueryInput, undefined, EntityAttachmentListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/entity-attachments", statuses: [200] });

export const queryEntitiesEndpoint = defineEndpointDescriptor<"POST", "/api/v1/entities/query", Empty, Empty, QueryEntitiesInput, QueryEntitiesResponse, readonly [200]>({ method: "POST", path: "/api/v1/entities/query", statuses: [200] });

export const discoverSchemaEndpoint = defineEndpointDescriptor<"GET", "/api/v1/schema/discover", Empty, DiscoverSchemaInput, undefined, DiscoverSchemaResponse, readonly [200]>({ method: "GET", path: "/api/v1/schema/discover", statuses: [200] });

export const resolveGuidanceEndpoint = defineEndpointDescriptor<"GET", "/api/v1/guidance/resolve", Empty, ResolveGuidanceInput, undefined, ResolvedHierarchicalGuidance, readonly [200]>({ method: "GET", path: "/api/v1/guidance/resolve", statuses: [200] });

export const listEntityLinksEndpoint = defineEndpointDescriptor<"GET", "/api/v1/entity-links", Empty, ListEntityLinksQueryInput, undefined, EntityLinkListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/entity-links", statuses: [200] });

export const createEntityLinkEndpoint = defineEndpointDescriptor<"POST", "/api/v1/entity-links", Empty, Empty, CreateEntityLinkInput, EntityLinkResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/entity-links", statuses: [201] });

export const updateEntityLinkEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/entity-links/:id", P<"/api/v1/entity-links/:id">, Empty, UpdateEntityLinkInput, EntityLinkResponseWire, readonly [200]>({ method: "PATCH", path: "/api/v1/entity-links/:id", statuses: [200] });

export const deleteEntityLinkEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/entity-links/:id", P<"/api/v1/entity-links/:id">, Empty, undefined, EntityLinkDeleteResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/entity-links/:id", statuses: [200] });

export const listTagsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/tags", Empty, Empty, undefined, TagListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/tags", statuses: [200] });

export const updateTagEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/tags/:tag", P<"/api/v1/tags/:tag">, Empty, UpsertWorkspaceTagInput, UpdateWorkspaceTagResponse, readonly [200]>({ method: "PATCH", path: "/api/v1/tags/:tag", statuses: [200] });

export const deleteTagEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/tags/:tag", P<"/api/v1/tags/:tag">, Empty, undefined, DeleteWorkspaceTagResponse, readonly [200]>({ method: "DELETE", path: "/api/v1/tags/:tag", statuses: [200] });

export const lookupClipEndpoint = defineEndpointDescriptor<"GET", "/api/v1/clips/lookup", Empty, { readonly url: string }, undefined, ClipLookupResult, readonly [200]>({ method: "GET", path: "/api/v1/clips/lookup", statuses: [200] });

export const ingestClipUrlEndpoint = defineEndpointDescriptor<"POST", "/api/v1/clips/ingest-url", Empty, Empty, IngestClipUrlInput, IngestClipUrlResponse, readonly [201]>({ method: "POST", path: "/api/v1/clips/ingest-url", statuses: [201] });

export const listDocumentArtifactsEndpoint = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/artifacts", P<"/api/v1/documents/:id/artifacts">, Empty, undefined, DocumentArtifactListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/documents/:id/artifacts", statuses: [200] });

export const createDocumentArtifactEndpoint = defineEndpointDescriptor<"POST", "/api/v1/documents/:id/artifacts", P<"/api/v1/documents/:id/artifacts">, Empty, CreateDocumentArtifactInput, CreateDocumentArtifactResponse, readonly [201]>({ method: "POST", path: "/api/v1/documents/:id/artifacts", statuses: [201] });

export const getArtifactRuntimeConfigEndpoint = defineEndpointDescriptor<"GET", "/api/v1/artifacts/runtime-config", Empty, Empty, undefined, SandboxRuntimeConfigStatus, readonly [200]>({ method: "GET", path: "/api/v1/artifacts/runtime-config", statuses: [200] });

export const validateArtifactEndpoint = defineEndpointDescriptor<"POST", "/api/v1/artifacts/validate", Empty, Empty, ValidateDocumentArtifactInput, ArtifactHtmlValidationResult, readonly [200]>({ method: "POST", path: "/api/v1/artifacts/validate", statuses: [200] });

export const getArtifactEndpoint = defineEndpointDescriptor<"GET", "/api/v1/artifacts/:id", P<"/api/v1/artifacts/:id">, Empty, undefined, DocumentArtifactResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/artifacts/:id", statuses: [200] });

export const updateArtifactEndpoint = defineEndpointDescriptor<"PATCH", "/api/v1/artifacts/:id", P<"/api/v1/artifacts/:id">, Empty, UpdateDocumentArtifactInput, UpdateDocumentArtifactResponse, readonly [200]>({ method: "PATCH", path: "/api/v1/artifacts/:id", statuses: [200] });

export const deleteArtifactEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/artifacts/:id", P<"/api/v1/artifacts/:id">, Empty, undefined, DeleteDocumentArtifactResponse, readonly [200]>({ method: "DELETE", path: "/api/v1/artifacts/:id", statuses: [200] });

export const issueArtifactSandboxTicketEndpoint = defineEndpointDescriptor<"POST", "/api/v1/artifacts/:id/sandbox-ticket", P<"/api/v1/artifacts/:id/sandbox-ticket">, Empty, undefined, ArtifactSandboxTicket, readonly [201]>({ method: "POST", path: "/api/v1/artifacts/:id/sandbox-ticket", statuses: [201] });

export const submitArtifactCommentEndpoint = defineEndpointDescriptor<"POST", "/api/v1/artifacts/:id/comments", P<"/api/v1/artifacts/:id/comments">, Empty, SubmitArtifactCommentInput, SubmitArtifactCommentResponse, readonly [201]>({ method: "POST", path: "/api/v1/artifacts/:id/comments", statuses: [201] });

export const listShareLinksEndpoint = defineEndpointDescriptor<"GET", "/api/v1/share-links", Empty, ListShareLinksQueryInput, undefined, ShareLinksListResponseWire, readonly [200]>({ method: "GET", path: "/api/v1/share-links", statuses: [200] });

export const createShareLinkEndpoint = defineEndpointDescriptor<"POST", "/api/v1/share-links", Empty, Empty, CreateShareLinkInput, ShareLinkResponseWire, readonly [201]>({ method: "POST", path: "/api/v1/share-links", statuses: [201] });

export const deleteShareLinkEndpoint = defineEndpointDescriptor<"DELETE", "/api/v1/share-links/:id", P<"/api/v1/share-links/:id">, Empty, undefined, ShareLinkResponseWire, readonly [200]>({ method: "DELETE", path: "/api/v1/share-links/:id", statuses: [200] });

/** Exhaustive four-category classification for every route mounted by Domain Slice A. */
export const KNOWLEDGE_ROUTE_CONTRACT_MANIFEST: readonly RouteContractManifestEntry[] = [
  { method: "GET", path: "/api/v1/documents", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/daily/:date", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/revisions", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/revisions/diff", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/scaffold", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/batch-triage", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/handoff", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/daily/:date", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/documents/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/documents/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/patch-section", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/revisions/:version/restore", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/trash", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/restore", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/attest", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/read-agent-update", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/nodes", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/backlinks", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/unlinked-mentions", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/graph", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/link-target", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/related", category: "json_contract" },
  {
    method: "GET",
    path: "/api/v1/documents/:id/export",
    category: "stream_with_json_input",
    reason: "Streams Markdown/HTML/DOCX export output while validating query parameters via contract schema",
  },
  {
    method: "POST",
    path: "/api/v1/documents/import-docx",
    category: "multipart_or_binary",
    reason: "Accepts multipart DOCX upload or JSON base64 payload for document import",
  },
  {
    method: "GET",
    path: "/api/v1/export/zip",
    category: "multipart_or_binary",
    reason: "Streams binary workspace ZIP archive",
  },
  { method: "POST", path: "/api/v1/outline-nodes", category: "json_contract" },
  { method: "POST", path: "/api/v1/outline-nodes/batch", category: "json_contract" },
  { method: "POST", path: "/api/v1/outline-nodes/rollover", category: "json_contract" },
  { method: "GET", path: "/api/v1/outline-nodes/search", category: "json_contract" },
  { method: "POST", path: "/api/v1/outline-nodes/:id/mirror", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/outline-nodes/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/outline-nodes/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/outline-nodes/:id/move", category: "json_contract" },
  { method: "POST", path: "/api/v1/outline-nodes/:id/promote", category: "json_contract" },
  { method: "GET", path: "/api/v1/object-types", category: "json_contract" },
  { method: "GET", path: "/api/v1/object-types/:typeId", category: "json_contract" },
  { method: "POST", path: "/api/v1/object-types", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/object-types/:typeId", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/object-types/:typeId", category: "json_contract" },
  { method: "GET", path: "/api/v1/objects", category: "json_contract" },
  { method: "GET", path: "/api/v1/objects/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/objects", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/objects/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/objects/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/objects/:id/restore", category: "json_contract" },
  { method: "POST", path: "/api/v1/objects/:id/hard-delete", category: "json_contract" },
  { method: "GET", path: "/api/v1/entity-tags", category: "json_contract" },
  { method: "POST", path: "/api/v1/entity-tags", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/entity-tags", category: "json_contract" },
  { method: "PUT", path: "/api/v1/entity-tags/replace", category: "json_contract" },
  { method: "GET", path: "/api/v1/property-schemas", category: "json_contract" },
  { method: "PUT", path: "/api/v1/property-schemas", category: "json_contract" },
  { method: "POST", path: "/api/v1/property-schemas", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/property-schemas/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/entity-attachments", category: "json_contract" },
  { method: "POST", path: "/api/v1/entities/query", category: "json_contract" },
  { method: "GET", path: "/api/v1/schema/discover", category: "json_contract" },
  { method: "GET", path: "/api/v1/guidance/resolve", category: "json_contract" },
  { method: "GET", path: "/api/v1/entity-links", category: "json_contract" },
  { method: "POST", path: "/api/v1/entity-links", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/entity-links/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/entity-links/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/tags", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/tags/:tag", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/tags/:tag", category: "json_contract" },
  { method: "GET", path: "/api/v1/clips/lookup", category: "json_contract" },
  { method: "POST", path: "/api/v1/clips/ingest-url", category: "json_contract" },
  { method: "GET", path: "/api/v1/documents/:id/artifacts", category: "json_contract" },
  { method: "POST", path: "/api/v1/documents/:id/artifacts", category: "json_contract" },
  { method: "GET", path: "/api/v1/artifacts/runtime-config", category: "json_contract" },
  { method: "POST", path: "/api/v1/artifacts/validate", category: "json_contract" },
  { method: "GET", path: "/api/v1/artifacts/:id", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/artifacts/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/artifacts/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/artifacts/:id/sandbox-ticket", category: "json_contract" },
  { method: "POST", path: "/api/v1/artifacts/:id/comments", category: "json_contract" },
  { method: "GET", path: "/api/v1/share-links", category: "json_contract" },
  { method: "POST", path: "/api/v1/share-links", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/share-links/:id", category: "json_contract" },
];
