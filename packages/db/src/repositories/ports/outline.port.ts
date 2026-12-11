import type {
  ActorType,
  AuditBatchId,
  CreateOutlineNodeInput,
  DocumentId,
  DocumentKind,
  DocumentRecord,
  DocumentRevision,
  EntityTypePattern,
  ExecutionMode,
  MoveOutlineNodeInput,
  OutlineNode,
  OutlineNodeId,
  SpaceId,
  UpdateOutlineNodeInput,
  WorkspaceId,
} from "@inkade/core";

export interface ListOutlineNodesOptions {
  readonly includeDeleted?: boolean | undefined;
}

export interface OutlineRevisionRestoreResult {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly beforeRevision: DocumentRevision | null;
  readonly afterRevision: DocumentRevision;
}

export interface OutlineNodeMutationOptions {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly recordRevision?: boolean | undefined;
  readonly timestamp?: string | undefined;
  readonly preserveBindingNodeIds?: ReadonlySet<string> | undefined;
}

export interface OutlineCreateNodeOptions extends OutlineNodeMutationOptions {
  readonly id?: string | undefined;
}

export interface WorkspaceOutlineNodeMatch {
  readonly node: OutlineNode;
  readonly documentId: DocumentId;
  readonly documentTitle: string;
  readonly spaceId: SpaceId;
  readonly documentKind: DocumentKind;
}

export interface SearchOutlineNodesOptions {
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly entitySubtypes?: readonly DocumentKind[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface WorkspaceMirrorNodePair {
  readonly mirrorDocumentId: DocumentId;
  readonly targetDocumentId: DocumentId;
  readonly mirrorOfNodeId: OutlineNodeId;
}

export interface OutlineRepo {
  listOutlineNodes(
    documentId: DocumentId,
    options?: ListOutlineNodesOptions,
  ): Promise<readonly OutlineNode[]>;
  getOutlineNodeById(documentId: DocumentId, nodeId: OutlineNodeId): Promise<OutlineNode | null>;
  findDocumentIdByNodeId(workspaceId: WorkspaceId, nodeId: OutlineNodeId): Promise<DocumentId | null>;
  createOutlineNode(
    workspaceId: WorkspaceId,
    input: CreateOutlineNodeInput,
    options?: OutlineCreateNodeOptions,
  ): Promise<OutlineNode>;
  updateOutlineNode(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    options?: OutlineNodeMutationOptions,
  ): Promise<OutlineNode>;
  moveOutlineNode(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    nodeId: OutlineNodeId,
    input: MoveOutlineNodeInput,
    options?: OutlineNodeMutationOptions,
  ): Promise<OutlineNode>;
  softDeleteOutlineNode(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    nodeId: OutlineNodeId,
    options?: OutlineNodeMutationOptions,
  ): Promise<readonly OutlineNode[]>;
  markNodesRolledOver(
    nodeIds: readonly OutlineNodeId[],
    toDocumentId: DocumentId,
    updatedAt: string,
  ): Promise<void>;
  upsertOutlineNodeFromSnapshot(
    documentId: DocumentId,
    snapshotNode: OutlineNode,
    computed: {
      readonly contentText: string;
      readonly noteMarkdown: string;
      readonly noteText: string;
      readonly updatedAt: string;
    },
  ): Promise<void>;
  findOutlineNodeByIdInWorkspace(
    workspaceId: WorkspaceId,
    nodeId: OutlineNodeId,
  ): Promise<WorkspaceOutlineNodeMatch | null>;
  listMirrorNodesOf(
    workspaceId: WorkspaceId,
    sourceNodeId: OutlineNodeId,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]>;
  searchOutlineNodes(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchOutlineNodesOptions,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]>;
  listWorkspaceMirrorNodePairs(workspaceId: WorkspaceId): Promise<readonly WorkspaceMirrorNodePair[]>;
}
