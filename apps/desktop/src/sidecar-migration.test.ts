import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ENTITY_REGISTRY,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_CLASS_A_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  asAttachmentId,
  asDocumentArtifactId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTaskReminderId,
  asTemplateId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  computeGuidanceContentHash,
  isClientDeterministicId,
  isCustomEntityType,
  sha256Hex,
  syncMutationOpSchema,
  type AttachmentRecord,
  type DocumentArtifact,
  type DocumentAsset,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type ObjectLifecycleOp,
  type ObjectPatchOp,
  type ObjectRecord,
  type ObjectTypeRecord,
  type ObjectUpsertOp,
  type OpenEntityType,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type RelationMutateOp,
  type SavedView,
  type Space,
  type SyncMutationOp,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  type TaskRecord,
  type TaskReminderRecord,
  type UserPreferences,
  type WorkflowStateRecord,
  type Workspace,
  type WorkspaceTagMeta,
} from "@inkade/core";
import {
  LocalToRemoteMigrationError,
  checkDataDirCloudSync,
  createNodeMirrorFileSystem,
  createScheduledMarkdownMirror,
  getLocalSidecarStatus,
  migrateLocalToRemote,
  resolveTauriRuntimeBridge,
  runMarkdownEscapeMirror,
  startLocalSidecar,
  stopLocalSidecar,
  type MarkdownMirrorDocument,
  type MigrationClientLike,
  type MigrationProgressEvent,
  type MirrorFileSystem,
  type TauriRuntimeBridge,
} from "./bridge.ts";
import { CLASS_A_MIGRATION_MANIFEST, getSortedClassATypes } from "./migration/tiers.ts";

interface SimulatedStore {
  workspace: Workspace;
  principalKey: string;
  principalKind: "user" | "token";
  userId: string | null;
  tokenId: string | null;
  objectTypes: ObjectTypeRecord[];
  spaces: Space[];
  workflowStates: WorkflowStateRecord[];
  projects: ProjectRecord[];
  projectMilestones: ProjectMilestoneRecord[];
  documents: DocumentRecord[];
  customObjects: ObjectRecord[];
  outlineNodes: OutlineNode[];
  tasks: TaskRecord[];
  entityTags: EntityTagRecord[];
  entityComments: EntityCommentRecord[];
  entityLinks: EntityLinkRecord[];
  objectBlobs: ObjectBlobRecord[];
  entityPropertySchemas: EntityPropertySchema[];
  templates: DocumentTemplate[];
  savedViews: SavedView[];
  workspaceTags: WorkspaceTagMeta[];
  preferences: UserPreferences | null;
  attachments: Array<{
    readonly meta: AttachmentRecord;
    readonly bytes: Uint8Array;
  }>;
  documentAssets: Array<{ readonly asset: DocumentAsset; readonly bytes: Uint8Array }>;
  documentArtifacts: DocumentArtifact[];
  taskReminders: TaskReminderRecord[];
  blobChunks: Map<string, Map<number, { totalChunks: number; bytes: Uint8Array }>>;
  completedBlobs: Map<string, string>;
  pushedOps: SyncMutationOp[];
  pushBatches: Array<readonly SyncMutationOp[]>;
  uploadedAttachmentIds: string[];
  attestedDocIds: string[];
  oversizeDocIds?: Set<string> | undefined;
  pullPageSize?: number | undefined;
  failOnAttachmentIndex?: number | undefined;
  redirectDailyOnCreate?: boolean | undefined;
  dropPersistedEntityTypes?: Set<OpenEntityType> | undefined;
  injectUnknownPullEntry?: boolean | undefined;
  overridePullProtocolVersion?: number | undefined;
  overridePullManifestHash?: string | undefined;
  overridePullWorkspaceSchemaVersion?: number | undefined;
}

const NOW = "2026-12-07T02:00:00.000Z";
const TEST_TEMP_DIRS: string[] = [];

afterEach(() => {
  while (TEST_TEMP_DIRS.length > 0) {
    const dir = TEST_TEMP_DIRS.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createDefaultPrefs(): UserPreferences {
  return cloneDefaultUserPreferences();
}

function createBaseStore(wsId: string, userId: string): SimulatedStore {
  return {
    workspace: {
      id: asWorkspaceId(wsId),
      slug: wsId,
      name: wsId,
      ownerUserId: asUserId(userId),
      createdAt: NOW,
      updatedAt: NOW,
    },
    principalKey: `user:${userId}`,
    principalKind: "user",
    userId,
    tokenId: null,
    objectTypes: [],
    spaces: [],
    workflowStates: [],
    projects: [],
    projectMilestones: [],
    documents: [],
    customObjects: [],
    outlineNodes: [],
    tasks: [],
    entityTags: [],
    entityComments: [],
    entityLinks: [],
    objectBlobs: [],
    entityPropertySchemas: [],
    templates: [],
    savedViews: [],
    workspaceTags: [],
    preferences: null,
    attachments: [],
    documentAssets: [],
    documentArtifacts: [],
    taskReminders: [],
    blobChunks: new Map(),
    completedBlobs: new Map(),
    pushedOps: [],
    pushBatches: [],
    uploadedAttachmentIds: [],
    attestedDocIds: [],
  };
}

function applySpaceUpsertToStore(
  store: SimulatedStore,
  op: Extract<ObjectUpsertOp, { entityType: "space" }>,
  mutationId: string,
): SyncPushMutationResult {
  const idx = store.spaces.findIndex((s) => s.id === op.entityId);
  const existing = idx >= 0 ? store.spaces[idx] : undefined;
  const next: Space = {
    id: op.entityId,
    workspaceId: store.workspace.id,
    parentId: op.payload.parentId ?? existing?.parentId ?? null,
    slug: op.payload.slug ?? existing?.slug ?? (op.payload.name ?? "space").toLowerCase(),
    name: op.payload.name ?? existing?.name ?? "Untitled Space",
    guidanceDocId: op.payload.guidanceDocId ?? existing?.guidanceDocId ?? null,
    sortOrder: op.payload.sortOrder ?? existing?.sortOrder ?? 0,
    archivedAt: existing?.archivedAt ?? null,
    createdAt: existing?.createdAt ?? NOW,
    updatedAt: NOW,
    icon: null,
    color: null,
    defaultKind: null,
  };
  if (next.guidanceDocId && !store.attestedDocIds.includes(next.guidanceDocId)) {
    return {
      mutationId,
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
      errorMessage: `Guidance document "${next.guidanceDocId}" must be owner-attested`,
    };
  }
  if (!store.dropPersistedEntityTypes?.has("space")) {
    if (idx >= 0) store.spaces[idx] = next;
    else store.spaces.push(next);
  }
  return { mutationId, status: "applied" };
}

function applyDocumentUpsertToStore(
  store: SimulatedStore,
  op: Extract<ObjectUpsertOp, { entityType: "document" }>,
  mutationId: string,
): SyncPushMutationResult {
  if (store.redirectDailyOnCreate && op.payload.dailyDate) {
    const existingDaily = store.documents.find((d) => d.dailyDate === op.payload.dailyDate);
    if (existingDaily && existingDaily.id !== op.entityId) {
      return {
        mutationId,
        status: "redirected",
        entityType: "document",
        entityId: op.entityId,
        canonicalEntityId: existingDaily.id,
      };
    }
  }
  const markdown = op.payload.contentBlobSha256
    ? (store.completedBlobs.get(op.payload.contentBlobSha256) ?? "")
    : (op.payload.contentMarkdown ?? "");
  if (!store.dropPersistedEntityTypes?.has("document")) {
    store.documents.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId,
      kind: op.payload.kind,
      visibility: "user",
      title: op.payload.title ?? "",
      slug: op.payload.slug ?? "doc",
      dailyDate: op.payload.dailyDate ?? null,
      excerpt: markdown.slice(0, 60),
      tags: op.payload.tags ?? [],
      properties: op.payload.properties ?? null,
      contentMarkdown: markdown,
      contentText: markdown,
      version: 1,
      pinned: op.payload.pinned ?? false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      trashGeneration: null,
    });
  }
  return { mutationId, status: "applied" };
}

function applyTaskUpsertToStore(
  store: SimulatedStore,
  op: Extract<ObjectUpsertOp, { entityType: "task" }>,
  mutationId: string,
  counters: { taskSeq: number },
): SyncPushMutationResult {
  counters.taskSeq += 1;
  const seqNum = counters.taskSeq;
  const proj = op.payload.projectId
    ? store.projects.find((p) => p.id === op.payload.projectId)
    : undefined;
  const taskKey = `${proj?.keyPrefix ?? "TSK"}-${seqNum}`;
  if (!store.dropPersistedEntityTypes?.has("task")) {
    store.tasks.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId,
      projectId: op.payload.projectId ?? null,
      milestoneId: op.payload.milestoneId ?? null,
      parentTaskId: op.payload.parentTaskId ?? null,
      treeDepth: op.payload.parentTaskId ? 1 : 0,
      sequenceNumber: seqNum,
      taskKey,
      orderKey: op.payload.orderKey ?? "a0",
      title: op.payload.title,
      descriptionMarkdown: op.payload.descriptionMarkdown ?? "",
      descriptionText: op.payload.descriptionMarkdown ?? "",
      statusId: op.payload.statusId ?? asWorkflowStateId("wst_default"),
      cancelRevertStatusId: null,
      priority: op.payload.priority ?? "none",
      assigneeId: op.payload.assigneeId ? asUserId(op.payload.assigneeId) : null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: op.payload.estimate ?? null,
      scheduledDate: op.payload.scheduledDate ?? null,
      scheduledSlot: op.payload.scheduledSlot ?? null,
      scheduledStartMin: op.payload.scheduledStartMin ?? null,
      durationMin: op.payload.durationMin ?? null,
      dueDate: op.payload.dueDate ?? null,
      dueTimeMin: op.payload.dueTimeMin ?? null,
      timezone: op.payload.timezone ?? "UTC",
      recurrenceRule: op.payload.recurrenceRule ?? null,
      recurrenceMode: op.payload.recurrenceMode ?? "schedule",
      spawnedNextTaskId: null,
      sourceKind: op.payload.sourceKind ?? "native",
      trustTier: "owner_authored",
      properties: op.payload.properties ?? null,
      tags: op.payload.tags ?? [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
  }
  return {
    mutationId,
    status: "applied",
    entityType: "task",
    entityId: op.entityId,
    canonicalEntityId: op.entityId,
    assignedFields: { sequenceNumber: seqNum, taskKey },
  };
}

function isCustomObjectUpsertOp(
  op: ObjectUpsertOp,
): op is Extract<ObjectUpsertOp, { entityType: `custom:${string}` }> {
  return isCustomEntityType(op.entityType);
}

function applyCustomObjectUpsertToStore(
  store: SimulatedStore,
  op: Extract<ObjectUpsertOp, { entityType: `custom:${string}` }>,
  mutationId: string,
): SyncPushMutationResult {
  if (!store.dropPersistedEntityTypes?.has(op.entityType)) {
    const idx = store.customObjects.findIndex((o) => o.id === op.entityId);
    const existing = idx >= 0 ? store.customObjects[idx] : undefined;
    const record: ObjectRecord = {
      id: op.entityId,
      typeId: op.entityType,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId ?? existing?.spaceId ?? null,
      parentId: op.payload.parentId ?? existing?.parentId ?? null,
      title: op.payload.title,
      summary: op.payload.summary ?? existing?.summary ?? "",
      icon: op.payload.icon ?? existing?.icon ?? null,
      coverBlobId: op.payload.coverBlobId ?? existing?.coverBlobId ?? null,
      trustTier: "owner_authored",
      visibility: "user",
      data: op.payload.data ?? existing?.data ?? {},
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      version: (existing?.version ?? 0) + 1,
      syncSeq: store.pushedOps.length,
      trashedAt: existing?.trashedAt ?? null,
      deletedAt: null,
      createdAt: existing?.createdAt ?? NOW,
      updatedAt: NOW,
    };
    if (idx >= 0) store.customObjects[idx] = record;
    else store.customObjects.push(record);
  }
  return { mutationId, status: "applied", canonicalEntityId: op.entityId };
}

function applyBuiltInObjectUpsert(
  store: SimulatedStore,
  op: ObjectUpsertOp,
  mutationId: string,
  counters: { taskSeq: number },
): SyncPushMutationResult {
  if (op.entityType === "object_type") {
    if (!store.dropPersistedEntityTypes?.has("object_type")) {
      const idx = store.objectTypes.findIndex((ot) => ot.typeId === op.entityId);
      const existing = idx >= 0 ? store.objectTypes[idx] : undefined;
      const next: ObjectTypeRecord = {
        workspaceId: store.workspace.id,
        typeId: op.entityId,
        name: op.payload.name ?? existing?.name ?? String(op.entityId),
        pluralName: op.payload.pluralName ?? existing?.pluralName ?? String(op.entityId),
        icon: op.payload.icon ?? existing?.icon ?? null,
        description: op.payload.description ?? existing?.description ?? "",
        capabilities: op.payload.capabilities ?? existing?.capabilities ?? ["cvrRoot"],
        defaultLayout: op.payload.defaultLayout ?? existing?.defaultLayout ?? "table",
        builtIn: false,
        allowAgentWrite: op.payload.allowAgentWrite ?? existing?.allowAgentWrite ?? false,
        version: (existing?.version ?? 0) + 1,
        createdAt: existing?.createdAt ?? NOW,
        updatedAt: NOW,
        deletedAt: null,
      };
      if (idx >= 0) store.objectTypes[idx] = next;
      else store.objectTypes.push(next);
    }
    return { mutationId, status: "applied", canonicalEntityId: op.entityId };
  }
  if (op.entityType === "space") return applySpaceUpsertToStore(store, op, mutationId);
  if (op.entityType === "document") return applyDocumentUpsertToStore(store, op, mutationId);
  if (op.entityType === "task") return applyTaskUpsertToStore(store, op, mutationId, counters);
  if (isCustomObjectUpsertOp(op)) return applyCustomObjectUpsertToStore(store, op, mutationId);
  if (
    op.entityType === "workflow_state" &&
    "scopeType" in op.payload &&
    op.payload.name &&
    op.payload.category
  ) {
    if (!store.dropPersistedEntityTypes?.has("workflow_state")) {
      store.workflowStates.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        scopeType: op.payload.scopeType ?? "workspace",
        scopeId: op.payload.scopeId ?? null,
        name: op.payload.name,
        category: op.payload.category,
        color: op.payload.color ?? "slate",
        position: op.payload.position ?? 0,
        isDefault: Boolean(op.payload.isDefault),
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  } else if (op.entityType === "project") {
    if (!store.dropPersistedEntityTypes?.has("project")) {
      store.projects.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        spaceId: op.payload.spaceId,
        slug: op.payload.slug ?? op.payload.name.toLowerCase(),
        keyPrefix: op.payload.keyPrefix ?? "PRJ",
        name: op.payload.name,
        summary: op.payload.summary ?? "",
        icon: op.payload.icon ?? null,
        color: op.payload.color ?? "indigo",
        status: op.payload.status ?? "planned",
        leadId: null,
        descriptionDocId: op.payload.descriptionDocId ?? null,
        guidanceDocId: op.payload.guidanceDocId ?? null,
        startDate: op.payload.startDate ?? null,
        targetDate: op.payload.targetDate ?? null,
        properties: op.payload.properties ?? null,
        sortOrder: op.payload.sortOrder ?? 0,
        version: 1,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  } else if (op.entityType === "project_milestone") {
    const idx = store.projectMilestones.findIndex((m) => m.id === op.entityId);
    const existingMs = idx >= 0 ? store.projectMilestones[idx] : undefined;
    if ("name" in op.payload && op.payload.name) {
      if (!store.dropPersistedEntityTypes?.has("project_milestone")) {
        store.projectMilestones.push({
          id: op.entityId,
          workspaceId: store.workspace.id,
          projectId: op.payload.projectId,
          name: op.payload.name,
          description: op.payload.description ?? "",
          targetDate: op.payload.targetDate ?? null,
          sortOrder: op.payload.sortOrder ?? 0,
          completedAt: null,
          version: 1,
          createdAt: NOW,
          updatedAt: NOW,
        });
      }
    } else if (existingMs && "completed" in op.payload && op.payload.completed) {
      store.projectMilestones[idx] = { ...existingMs, completedAt: NOW };
    }
  } else if (
    op.entityType === "document_template" &&
    "kind" in op.payload &&
    op.payload.name &&
    op.payload.kind
  ) {
    if (!store.dropPersistedEntityTypes?.has("document_template")) {
      store.templates.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        name: op.payload.name,
        kind: op.payload.kind,
        description: op.payload.description ?? "",
        contentMarkdown: op.payload.contentMarkdown ?? "",
        isDefaultDaily: Boolean(op.payload.isDefaultDaily),
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  } else if (op.entityType === "saved_view" && "name" in op.payload && op.payload.name) {
    if (!store.dropPersistedEntityTypes?.has("saved_view")) {
      store.savedViews.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        targetEntityType: op.payload.targetEntityType ?? "document",
        name: op.payload.name,
        filter: op.payload.filter ?? {},
        displayMode: op.payload.displayMode ?? "grid",
        groupByField: op.payload.groupByField ?? null,
        visibleColumns: op.payload.visibleColumns ? [...op.payload.visibleColumns] : null,
        columnWidths: op.payload.columnWidths ?? null,
        sortRules: op.payload.sortRules
          ? op.payload.sortRules.map((r) => ({ field: r.field, dir: r.dir ?? "desc" }))
          : null,
        sortOrder: op.payload.sortOrder ?? 0,
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  } else if (op.entityType === "workspace_tag") {
    if (!store.dropPersistedEntityTypes?.has("workspace_tag")) {
      store.workspaceTags.push({
        workspaceId: store.workspace.id,
        tagKey: op.entityId,
        displayName: op.payload.displayName ?? op.entityId,
        color: op.payload.color ?? null,
        icon: op.payload.icon ?? null,
        description: op.payload.description ?? "",
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  } else if (op.entityType === "document_asset" && "page" in op.payload) {
    const assetIdx = store.documentAssets.findIndex((a) => a.asset.id === op.entityId);
    const target = assetIdx >= 0 ? store.documentAssets[assetIdx] : undefined;
    if (target) {
      store.documentAssets[assetIdx] = {
        ...target,
        asset: {
          ...target.asset,
          annotations: [
            ...target.asset.annotations,
            {
              id: op.payload.annotationId,
              page: op.payload.page,
              rects: [...op.payload.rects],
              quote: op.payload.quote,
              color: op.payload.color ?? "amber",
              noteNodeId: op.payload.noteNodeId ?? null,
              createdAt: NOW,
              updatedAt: NOW,
            },
          ],
        },
      };
    }
  }
  return { mutationId, status: "applied" };
}

function applyObjectPatchToStore(
  store: SimulatedStore,
  op: ObjectPatchOp,
  mutationId: string,
): SyncPushMutationResult {
  if (op.entityType === "project") {
    const idx = store.projects.findIndex((p) => p.id === op.entityId);
    const existingProj = idx >= 0 ? store.projects[idx] : undefined;
    if (existingProj) {
      if (op.patch.guidanceDocId && !store.attestedDocIds.includes(op.patch.guidanceDocId)) {
        return {
          mutationId,
          status: "rejected",
          errorCode: "VALIDATION_ERROR",
          errorMessage: `Guidance document "${op.patch.guidanceDocId}" must be owner-attested`,
        };
      }
      store.projects[idx] = {
        ...existingProj,
        ...(op.patch.descriptionDocId !== undefined ? { descriptionDocId: op.patch.descriptionDocId } : {}),
        ...(op.patch.guidanceDocId !== undefined ? { guidanceDocId: op.patch.guidanceDocId } : {}),
      };
    }
  } else if (op.entityType === "task") {
    const idx = store.tasks.findIndex((t) => t.id === op.entityId);
    const existingTask = idx >= 0 ? store.tasks[idx] : undefined;
    if (existingTask) {
      store.tasks[idx] = {
        ...existingTask,
        ...(op.patch.completed ? { completedAt: NOW } : {}),
        ...(op.patch.canceled ? { canceledAt: NOW } : {}),
      };
    }
  } else if (op.entityType === "user_preferences") {
    if (!store.dropPersistedEntityTypes?.has("user_preferences")) {
      store.preferences = cloneDefaultUserPreferences();
    }
  }
  return { mutationId, status: "applied" };
}

function applyObjectLifecycleToStore(store: SimulatedStore, op: ObjectLifecycleOp): void {
  if (op.entityType === "space" && op.transition === "archive") {
    const idx = store.spaces.findIndex((s) => s.id === op.entityId);
    const existingSpace = idx >= 0 ? store.spaces[idx] : undefined;
    if (existingSpace) {
      const archived = op.transitionParams?.archived ?? true;
      store.spaces[idx] = { ...existingSpace, archivedAt: archived ? NOW : null };
    }
    return;
  }
  if (isCustomEntityType(op.entityType) && op.transition === "trash") {
    const idx = store.customObjects.findIndex((o) => o.id === op.entityId);
    const existingObj = idx >= 0 ? store.customObjects[idx] : undefined;
    if (existingObj) {
      store.customObjects[idx] = { ...existingObj, trashedAt: NOW };
    }
  }
}

function applyRelationMutateToStore(
  store: SimulatedStore,
  op: RelationMutateOp,
  mutationId: string,
): SyncPushMutationResult {
  if (op.relation === "entity_tag" && op.action === "attach") {
    if (!store.dropPersistedEntityTypes?.has("entity_tag")) {
      store.entityTags.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        spaceId: op.spaceId ?? asSpaceId("spc_1"),
        entityType: op.targetType,
        entityId: op.targetId,
        tagKey: op.tagKey,
        createdAt: NOW,
        deletedAt: null,
      });
    }
  } else if (op.relation === "entity_comment" && op.action === "create") {
    if (!store.dropPersistedEntityTypes?.has("entity_comment")) {
      store.entityComments.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        spaceId: op.spaceId ?? asSpaceId("spc_1"),
        targetType: op.targetType,
        targetId: op.targetId,
        parentId: op.input.parentId ?? null,
        anchorKind: op.input.anchorKind ?? "entity",
        color: op.input.color ?? "amber",
        anchor: op.input.anchor ?? null,
        bodyMarkdown: op.input.bodyMarkdown ?? "",
        status: "open",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: null,
        authorName: "Owner",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      });
    }
  } else if (op.relation === "entity_comment" && op.action === "update") {
    const idx = store.entityComments.findIndex((c) => c.id === op.entityId);
    const existingCmt = idx >= 0 ? store.entityComments[idx] : undefined;
    if (existingCmt && op.patch.status === "resolved") {
      store.entityComments[idx] = { ...existingCmt, status: "resolved", resolvedAt: NOW };
    }
  } else if (op.relation === "entity_link" && op.action === "create") {
    if (!store.dropPersistedEntityTypes?.has("entity_link")) {
      store.entityLinks.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        srcType: op.input.srcType,
        srcId: op.input.srcId,
        srcSpaceId: asSpaceId("spc_1"),
        dstType: op.input.dstType,
        dstId: op.input.dstId ?? null,
        dstSpaceId: null,
        dstUnresolvedKey: op.input.dstUnresolvedKey ?? null,
        relationKind: op.input.relationKind ?? "relates_to",
        anchor: op.input.anchor ?? null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  } else if (op.relation === "object_blob" && op.action === "bind") {
    if (!store.attachments.some((a) => a.meta.id === op.blobId)) {
      return {
        mutationId,
        status: "rejected",
        errorCode: "NOT_FOUND",
        errorMessage: `Attachment "${op.blobId}" not found on target`,
      };
    }
    const source = op.source ?? "explicit";
    const sourceRefId = op.sourceRefId ?? "";
    const dup = store.objectBlobs.find(
      (b) =>
        b.id === op.entityId ||
        (b.objectType === op.targetType &&
          b.objectId === op.targetId &&
          b.blobId === op.blobId &&
          b.role === op.role &&
          b.source === source &&
          b.sourceRefId === sourceRefId),
    );
    if (dup) {
      return { mutationId, status: "applied", canonicalEntityId: dup.id };
    }
    if (!store.dropPersistedEntityTypes?.has("object_blob")) {
      store.objectBlobs.push({
        id: op.entityId,
        workspaceId: store.workspace.id,
        spaceId: asSpaceId("spc_1"),
        objectType: op.targetType,
        objectId: asObjectId(op.targetId),
        blobId: op.blobId,
        role: op.role,
        source,
        sourceRefId,
        createdAt: NOW,
        deletedAt: null,
      });
    }
  } else if (op.relation === "entity_property_schema" && op.action === "upsert") {
    if (!store.dropPersistedEntityTypes?.has("entity_property_schema")) {
      const idx = store.entityPropertySchemas.findIndex((s) => s.id === op.entityId);
      const schema: EntityPropertySchema = {
        id: op.entityId,
        workspaceId: store.workspace.id,
        spaceId: null,
        entityType: op.entityType,
        scopeType: op.scopeType,
        scopeId: op.scopeId ?? null,
        fields: op.fields.map((f) => ({
          ...f,
          options: f.options ?? [],
          showInTable: f.showInTable ?? true,
          showInCard: f.showInCard ?? true,
          requiredByAgent: f.requiredByAgent ?? false,
        })),
        schemaVersion: 1,
        updatedAt: NOW,
      };
      if (idx >= 0) store.entityPropertySchemas[idx] = schema;
      else store.entityPropertySchemas.push(schema);
    }
  }
  return { mutationId, status: "applied" };
}

function applyPushOpToStore(
  store: SimulatedStore,
  op: SyncMutationOp,
  mutationId: string,
  counters: { taskSeq: number; assetSeq: number },
): SyncPushMutationResult {
  if (op.op === "object.upsert") {
    return applyBuiltInObjectUpsert(store, op, mutationId, counters);
  }
  if (op.op === "object.patch") {
    return applyObjectPatchToStore(store, op, mutationId);
  }
  if (op.op === "object.lifecycle") {
    applyObjectLifecycleToStore(store, op);
    return { mutationId, status: "applied" };
  }
  if (op.op === "relation.mutate") {
    return applyRelationMutateToStore(store, op, mutationId);
  }
  if (op.op === "outline.batch") {
    for (const sub of op.operations) {
      if (sub.op === "create" && sub.id && !store.dropPersistedEntityTypes?.has("outline_node")) {
        store.outlineNodes.push({
          id: sub.id,
          documentId: op.entityId,
          parentNodeId: sub.parentNodeId ? asOutlineNodeId(sub.parentNodeId) : null,
          orderKey: sub.orderKey ?? "a0",
          contentMarkdown: sub.contentMarkdown,
          contentText: sub.contentMarkdown,
          noteMarkdown: sub.noteMarkdown ?? "",
          noteText: "",
          checked: sub.checked ?? null,
          collapsed: sub.collapsed ?? false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          mirrorOfNodeId: sub.mirrorOfNodeId ? asOutlineNodeId(sub.mirrorOfNodeId) : null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: sub.embeddedEntity ?? null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        });
      } else if (sub.op === "update" && sub.rolledOverToDocId !== undefined) {
        const idx = store.outlineNodes.findIndex((n) => n.id === sub.nodeId);
        const existingNode = idx >= 0 ? store.outlineNodes[idx] : undefined;
        if (existingNode) {
          store.outlineNodes[idx] = {
            ...existingNode,
            rolledOverToDocId: sub.rolledOverToDocId,
          };
        }
      }
    }
  }
  return { mutationId, status: "applied" };
}

function createFakeSyncClient(store: SimulatedStore): MigrationClientLike {
  let uploadCalls = 0;
  const counters = { taskSeq: 0, assetSeq: 0 };

  return {
    auth: {
      whoami() {
        return Promise.resolve({
          workspaceId: store.workspace.id,
          principalKind: store.principalKind,
          tokenId: store.tokenId,
          userId: store.userId,
        });
      },
    },
    documents: {
      attestOwner(documentId) {
        const doc = store.documents.find((d) => d.id === documentId);
        if (!doc) return Promise.reject(new Error(`Document not found: ${documentId}`));
        store.attestedDocIds.push(documentId);
        const attested: DocumentRecord = {
          ...doc,
          trustTier: "owner_authored",
          ownerAttestedAt: NOW,
          ownerAttestedHash: computeGuidanceContentHash(doc.title, doc.contentMarkdown),
        };
        return Promise.resolve(attested);
      },
    },
    tasks: {
      createReminder(taskId, input) {
        const rem: TaskReminderRecord = {
          id: asTaskReminderId(`rem_srv_${store.taskReminders.length + 1}`),
          workspaceId: store.workspace.id,
          taskId,
          fireAt: input.fireAt,
          firedAt: null,
          channel: input.channel ?? "in_app",
          createdAt: NOW,
          updatedAt: NOW,
        };
        store.taskReminders.push(rem);
        return Promise.resolve(rem);
      },
    },
    artifacts: {
      create(documentId, input) {
        const art: DocumentArtifact = {
          id: asDocumentArtifactId(`art_srv_${store.documentArtifacts.length + 1}`),
          workspaceId: store.workspace.id,
          documentId,
          title: input.title,
          htmlSource: input.htmlSource,
          capabilities: input.capabilities ?? {},
          sources: input.sources ?? [],
          fallbackMarkdown: input.fallbackMarkdown,
          heightPx: input.heightPx ?? 420,
          sha256: sha256Hex(input.htmlSource),
          version: 1,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        };
        store.documentArtifacts.push(art);
        return Promise.resolve({
          artifact: art,
          fenceMarkdown: `\`\`\`inkade-artifact\nid: ${art.id}\n\`\`\``,
        });
      },
    },
    pdf: {
      async upload(input) {
        counters.assetSeq += 1;
        const bytes = new Uint8Array(await input.file.arrayBuffer());
        const attId = asAttachmentId(`att_pdf_${counters.assetSeq}`);
        const assetId = asDocumentAssetId(`ast_srv_${counters.assetSeq}`);
        const companionDoc =
          (input.documentId
            ? store.documents.find((d) => d.id === input.documentId)
            : undefined) ?? store.documents[0]!;
        const asset: DocumentAsset = {
          id: assetId,
          workspaceId: store.workspace.id,
          attachmentId: attId,
          companionDocumentId: companionDoc.id,
          assetKind: "pdf",
          pageCount: 2,
          annotations: [],
          filename: input.filename ?? "document.pdf",
          mimeType: "application/pdf",
          byteSize: bytes.byteLength,
          createdAt: NOW,
          updatedAt: NOW,
        };
        store.documentAssets.push({ asset, bytes });
        return {
          asset,
          document: companionDoc,
          nodes: [],
          downloadUrl: `/api/v1/pdf-assets/${assetId}/file`,
        };
      },
    },
    sync: {
      pull(input: SyncPullRequest) {
        const entries: SyncPullEntityRecord[] = [];
        let seq = 1;
        const pushPut = (
          entityType: SyncPullEntityRecord["entityType"],
          entityId: string,
          scopeRootType: SyncPullEntityRecord["scopeRootType"],
          scopeRootId: string,
          data: unknown,
        ) => {
          if (entityType === "document" && store.oversizeDocIds?.has(entityId)) {
            const doc = data as DocumentRecord;
            entries.push({
              entityType: "document",
              entityId,
              op: "put",
              syncSeq: seq++,
              scopeRootType: "document",
              scopeRootId: doc.id,
              spaceId: doc.spaceId,
              oversize: true,
              contentUrl: `/api/v1/sync/entities/document/${entityId}`,
              contentSha256: sha256Hex(JSON.stringify(doc)),
              byteSize: new TextEncoder().encode(doc.contentMarkdown).byteLength,
            });
            return;
          }
          entries.push({
            entityType,
            entityId,
            op: "put",
            syncSeq: seq++,
            scopeRootType,
            scopeRootId,
            data,
            spaceId: null,
          });
        };

        pushPut("workspace", store.workspace.id, "workspace", store.workspace.id, store.workspace);
        for (const ot of store.objectTypes) {
          if (!ot.builtIn && ot.deletedAt === null) {
            pushPut("object_type", ot.typeId, "object_type", ot.typeId, ot);
          }
        }
        for (const s of store.spaces) pushPut("space", s.id, "space", s.id, s);
        for (const w of store.workflowStates) pushPut("workflow_state", w.id, "workflow_state", w.id, w);
        for (const p of store.projects) pushPut("project", p.id, "project", p.id, p);
        for (const m of store.projectMilestones) pushPut("project_milestone", m.id, "project", m.projectId, m);
        for (const doc of store.documents) pushPut("document", doc.id, "document", doc.id, doc);
        for (const obj of store.customObjects) {
          if (obj.deletedAt === null && obj.visibility === "user") {
            pushPut(obj.typeId, obj.id, obj.typeId, obj.id, obj);
          }
        }
        for (const node of store.outlineNodes) pushPut("outline_node", node.id, "document", node.documentId, node);
        for (const t of store.tasks) pushPut("task", t.id, "task", t.id, t);
        for (const et of store.entityTags) pushPut("entity_tag", et.id, et.entityType, et.entityId, et);
        for (const c of store.entityComments) pushPut("entity_comment", c.id, c.targetType, c.targetId, c);
        for (const l of store.entityLinks) pushPut("entity_link", l.id, l.srcType, l.srcId, l);
        for (const ob of store.objectBlobs) pushPut("object_blob", ob.id, ob.objectType, ob.objectId, ob);
        for (const sc of store.entityPropertySchemas) pushPut("entity_property_schema", sc.id, "entity_property_schema", sc.id, sc);
        for (const tpl of store.templates) pushPut("document_template", tpl.id, "document_template", tpl.id, tpl);
        for (const view of store.savedViews) pushPut("saved_view", view.id, "saved_view", view.id, view);
        for (const wt of store.workspaceTags) pushPut("workspace_tag", wt.tagKey, "workspace_tag", wt.tagKey, wt);
        if (store.preferences) {
          pushPut("user_preferences", store.principalKey, "user_preferences", store.principalKey, {
            principalKey: store.principalKey,
            preferences: store.preferences,
            updatedAt: NOW,
          });
        }
        for (const att of store.attachments) pushPut("attachment_meta", att.meta.id, "attachment_meta", att.meta.id, att.meta);
        for (const da of store.documentAssets) pushPut("document_asset", da.asset.id, "document", da.asset.companionDocumentId ?? da.asset.id, da.asset);
        for (const art of store.documentArtifacts) pushPut("document_artifact", art.id, "document", art.documentId, art);
        for (const rem of store.taskReminders) pushPut("task_reminder", rem.id, "task", rem.taskId, rem);

        if (store.injectUnknownPullEntry) {
          entries.push({
            entityType: "legacy_unknown_widget" as OpenEntityType,
            entityId: "unk_1",
            op: "put",
            syncSeq: seq++,
            scopeRootType: "document",
            scopeRootId: "doc_1",
            data: {},
            spaceId: null,
          });
        }

        const pageSize = store.pullPageSize ?? Math.max(1, entries.length);
        const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;
        const slice = entries.slice(offset, offset + pageSize);
        const nextOffset = offset + slice.length;
        const hasMore = nextOffset < entries.length;

        return Promise.resolve({
          protocolVersion: store.overridePullProtocolVersion ?? SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: store.overridePullManifestHash ?? ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: store.overridePullWorkspaceSchemaVersion ?? 1,
          serverInstanceId: "srv_test",
          syncEpoch: "ep_test",
          serverCurrentSeq: seq,
          scopeHash: "scope_test",
          entries: slice,
          hasMore,
          nextCursor: hasMore ? String(nextOffset) : null,
          appliedSeq: seq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },

      getOversizeEntity(entityType, entityId) {
        if (entityType === "document") {
          const doc = store.documents.find((d) => d.id === entityId);
          if (doc) {
            return Promise.resolve({
              entityType,
              entityId,
              contentSha256: sha256Hex(JSON.stringify(doc)),
              data: doc,
            });
          }
        }
        return Promise.reject(new Error(`Oversize entity not found: ${entityType}:${entityId}`));
      },

      uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes) {
        let chunks = store.blobChunks.get(sha256);
        if (!chunks) {
          chunks = new Map();
          store.blobChunks.set(sha256, chunks);
        }
        chunks.set(chunkIndex, { totalChunks, bytes: new Uint8Array(bytes) });
        const complete = chunks.size === totalChunks;
        if (complete) {
          const ordered: Uint8Array[] = [];
          let totalLength = 0;
          for (let i = 0; i < totalChunks; i += 1) {
            const part = chunks.get(i);
            if (!part) return Promise.reject(new Error(`Missing chunk ${i}`));
            ordered.push(part.bytes);
            totalLength += part.bytes.byteLength;
          }
          const combined = new Uint8Array(totalLength);
          let cursor = 0;
          for (const part of ordered) {
            combined.set(part, cursor);
            cursor += part.byteLength;
          }
          store.completedBlobs.set(sha256, new TextDecoder().decode(combined));
        }
        return Promise.resolve({
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: chunks.size,
          byteSize: bytes.byteLength,
          complete,
        });
      },

      push(input: SyncPushRequest): Promise<SyncPushResponse> {
        const batchOps: SyncMutationOp[] = [];
        const results = input.mutations.map((env) => {
          batchOps.push(env.op);
          store.pushedOps.push(env.op);
          return applyPushOpToStore(store, env.op, env.mutationId, counters);
        });
        store.pushBatches.push(batchOps);
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          syncEpoch: "ep_remote",
          serverCurrentSeq: store.pushedOps.length,
          results,
        });
      },
    },
    attachments: {
      download(attachmentId) {
        const found = store.attachments.find((item) => item.meta.id === attachmentId);
        if (!found) {
          return Promise.reject(new Error(`Attachment not found on source: ${attachmentId}`));
        }
        return Promise.resolve(found.bytes);
      },
      upload(uploadInput) {
        uploadCalls += 1;
        if (store.failOnAttachmentIndex !== undefined && uploadCalls === store.failOnAttachmentIndex) {
          return Promise.reject(new Error(`Simulated upload failure at attachment #${uploadCalls}`));
        }
        const id = uploadInput.id ?? asAttachmentId(`att_uploaded_${uploadCalls}`);
        store.uploadedAttachmentIds.push(id);
        const bytes =
          uploadInput.data instanceof Uint8Array ? uploadInput.data : new Uint8Array(uploadInput.data);
        const meta: AttachmentRecord = {
          id,
          workspaceId: store.workspace.id,
          filename: uploadInput.filename,
          mimeType: uploadInput.mimeType ?? "application/octet-stream",
          byteSize: bytes.byteLength,
          sha256: uploadInput.sha256 ?? "sha_empty",
          storageKey: `key/${id}`,
          extractedText: uploadInput.extractedText ?? null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        };
        store.attachments.push({ meta, bytes });
        return Promise.resolve({
          attachment: meta,
          downloadUrl: `/api/v1/attachments/${id}/download`,
        });
      },
    },
  };
}

function createMemoryMirrorFs(): MirrorFileSystem & {
  readonly files: Map<string, string>;
  readonly writeCounts: Map<string, number>;
  readonly unlinks: string[];
} {
  const files = new Map<string, string>();
  const writeCounts = new Map<string, number>();
  const unlinks: string[] = [];

  return {
    files,
    writeCounts,
    unlinks,
    async mkdir() {},
    readFile(filePath) {
      return Promise.resolve(files.get(filePath) ?? null);
    },
    writeFile(filePath, content) {
      files.set(filePath, content);
      writeCounts.set(filePath, (writeCounts.get(filePath) ?? 0) + 1);
      return Promise.resolve();
    },
    unlink(filePath) {
      unlinks.push(filePath);
      files.delete(filePath);
      return Promise.resolve();
    },
  };
}

describe("Desktop Sidecar Bridge, Kernel V2 Registry Migration & Markdown Mirror", () => {
  it("orders all Class A ENTITY_REGISTRY types monotonically by dependencyTier", () => {
    const sorted = getSortedClassATypes();
    expect(new Set(sorted)).toEqual(new Set(SYNC_CLASS_A_ENTITY_TYPES.values));
    expect(Object.keys(CLASS_A_MIGRATION_MANIFEST).sort()).toEqual(
      [...SYNC_CLASS_A_ENTITY_TYPES.values].sort(),
    );
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      expect(ENTITY_REGISTRY[prev].dependencyTier).toBeLessThanOrEqual(
        ENTITY_REGISTRY[curr].dependencyTier,
      );
    }
  });

  it("invokes typed Tauri sidecar IPC commands and guards missing runtime", async () => {
    const calls: Array<{ command: string; args?: Record<string, unknown> | undefined }> = [];
    const bridge: TauriRuntimeBridge = {
      invoke<T = unknown>(command: string, args?: Record<string, unknown>) {
        calls.push({ command, args });
        if (command === "check_data_dir_cloud_sync") {
          return Promise.resolve({
            isCloudSynced: true,
            provider: "iCloud Drive",
            resolvedPath: "/Users/test/Library/Mobile Documents/com~apple~CloudDocs/inkade",
          } as T);
        }
        return Promise.resolve({
          running: command !== "stop_local_sidecar",
          url: command === "stop_local_sidecar" ? null : "http://127.0.0.1:4319",
          port: command === "stop_local_sidecar" ? null : 4319,
          pid: command === "stop_local_sidecar" ? null : 9912,
          secret: null,
          dataDir: "/Users/test/.inkade-data",
          serverInstanceId: "srv_local_1",
          cloudSyncWarning: null,
        } as T);
      },
    };

    expect(resolveTauriRuntimeBridge(bridge)).toBe(bridge);
    expect((await getLocalSidecarStatus(bridge)).port).toBe(4319);
    expect((await startLocalSidecar({ dataDir: "/Users/test/.inkade-data", preferredPort: 4319, allowCloudSync: false }, bridge)).url).toBe("http://127.0.0.1:4319");
    expect((await checkDataDirCloudSync("~/Library/Mobile Documents/inkade", bridge)).provider).toBe("iCloud Drive");
    expect((await stopLocalSidecar(bridge)).running).toBe(false);
    expect(calls.map((c) => c.command)).toEqual([
      "get_sidecar_status",
      "start_local_sidecar",
      "check_data_dir_cloud_sync",
      "stop_local_sidecar",
    ]);

    expect((await getLocalSidecarStatus(null)).running).toBe(false);
    const missingRuntimeErr = await startLocalSidecar({}, null).catch((err: unknown) => err);
    expect(String(missingRuntimeErr)).toMatch(/unavailable/i);
  });

  it("Mode C blank_remote migrates all V2 Class A & Class B tiers in topological order with bidirectional reconciliation", async () => {
    const oversizeContent = "A".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 24_000);
    const attBytes = new Uint8Array([1, 2, 3, 4]);
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45]);

    const spcParent = asSpaceId("spc_parent_01abcdefghijklmnop");
    const spcChild = asSpaceId("spc_child_01abcdefghijklmnopqr");
    const docGuide = asDocumentId("doc_guide_01abcdefghijklmno");
    const docBig = asDocumentId("doc_big_01abcdefghijklmnopq");
    const docOutline = asDocumentId("doc_outline_01abcdefghijklm");
    const wstTodo = asWorkflowStateId("wst_todo_01abcdefghijklmnop");
    const wstRemoteTodo = asWorkflowStateId("wst_remote_todo_01abcdefghijk");
    const wstProjReview = asWorkflowStateId("wst_prj_rev_01abcdefghijkl");
    const prjCore = asProjectId("prj_core_01abcdefghijklmnop");
    const mlsAlpha = asProjectMilestoneId("mls_alpha_01abcdefghijklmno");
    const tskParent = asTaskId("tsk_parent_01abcdefghijklmnop");
    const tskChild = asTaskId("tsk_child_01abcdefghijklmno");
    const nodRoot = asOutlineNodeId("nod_root_01abcdefghijklmno");
    const nodChild = asOutlineNodeId("nod_child_01abcdefghijklmn");
    const cmtRoot = asEntityCommentId("cmt_root_01abcdefghijklmnop");
    const cmtReply = asEntityCommentId("cmt_reply_01abcdefghijklmno");
    const attImg = asAttachmentId("att_img_01abcdefghijklmnopq");
    const attPdf = asAttachmentId("att_pdf_01abcdefghijklmnopq");
    const astPdf = asDocumentAssetId("ast_pdf_01abcdefghijklmnopq");

    const localStore = createBaseStore("ws_local", "usr_local");
    localStore.oversizeDocIds = new Set([docBig]);
    localStore.pullPageSize = 3;
    localStore.spaces = [
      {
        id: spcChild,
        workspaceId: asWorkspaceId("ws_local"),
        parentId: spcParent,
        slug: "subproject",
        name: "Subproject",
        guidanceDocId: docGuide,
        sortOrder: 2,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
      },
      {
        id: spcParent,
        workspaceId: asWorkspaceId("ws_local"),
        parentId: null,
        slug: "research",
        name: "Research",
        sortOrder: 1,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    localStore.workflowStates = [
      {
        id: wstTodo,
        workspaceId: asWorkspaceId("ws_local"),
        scopeType: "workspace",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
        color: "indigo",
        position: 20,
        isDefault: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: wstProjReview,
        workspaceId: asWorkspaceId("ws_local"),
        scopeType: "project",
        scopeId: prjCore,
        name: "QA Gate",
        category: "started",
        color: "amber",
        position: 35,
        isDefault: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.entityPropertySchemas = [
      {
        id: asEntityPropertySchemaId("eps_spc_01abcdefghijklmnop"),
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcParent,
        entityType: "document",
        scopeType: "space",
        scopeId: spcParent,
        fields: [],
        schemaVersion: 1,
        updatedAt: NOW,
      },
      {
        id: asEntityPropertySchemaId("eps_prj_01abcdefghijklmnop"),
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        entityType: "task",
        scopeType: "project",
        scopeId: prjCore,
        fields: [],
        schemaVersion: 1,
        updatedAt: NOW,
      },
    ];
    localStore.templates = [
      {
        id: asTemplateId("tpl_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        name: "Spec Template",
        kind: "article",
        description: "",
        contentMarkdown: "# Template",
        isDefaultDaily: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.projects = [
      {
        id: prjCore,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        slug: "core-v2",
        keyPrefix: "COR",
        name: "Core V2",
        summary: "Kernel migration",
        icon: "Cpu",
        color: "indigo",
        status: "in_progress",
        leadId: null,
        descriptionDocId: docBig,
        guidanceDocId: docGuide,
        startDate: null,
        targetDate: null,
        properties: null,
        sortOrder: 1,
        version: 1,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.projectMilestones = [
      {
        id: mlsAlpha,
        workspaceId: asWorkspaceId("ws_local"),
        projectId: prjCore,
        name: "Alpha",
        description: "First milestone",
        targetDate: "2026-12-24",
        sortOrder: 1,
        completedAt: NOW,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.documents = [
      {
        id: docGuide,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcParent,
        kind: "article",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: NOW,
        ownerAttestedHash: computeGuidanceContentHash("Guidance", "# Rules\nStay crisp"),
        title: "Guidance",
        slug: "guidance",
        dailyDate: null,
        excerpt: "Stay crisp",
        tags: [],
        contentMarkdown: "# Rules\nStay crisp",
        contentText: "Rules Stay crisp",
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        ownerAttestedBy: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
      {
        id: docBig,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        kind: "article",
        visibility: "user",
        title: "Large Doc",
        slug: "large-doc",
        dailyDate: null,
        excerpt: "AAA",
        tags: ["spec"],
        contentMarkdown: oversizeContent,
        contentText: oversizeContent,
        version: 2,
        pinned: true,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
      {
        id: docOutline,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcParent,
        kind: "outline",
        visibility: "user",
        title: "Outline Doc",
        slug: "outline-doc",
        dailyDate: null,
        excerpt: "",
        tags: [],
        contentMarkdown: "",
        contentText: "",
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
    ];
    localStore.tasks = [
      {
        id: tskChild,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        projectId: prjCore,
        milestoneId: mlsAlpha,
        parentTaskId: tskParent,
        treeDepth: 1,
        sequenceNumber: 2,
        taskKey: "COR-2",
        orderKey: "a1",
        title: "Subtask child",
        descriptionMarkdown: "",
        descriptionText: "",
        statusId: wstProjReview,
        cancelRevertStatusId: null,
        priority: "p2",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: [],
        version: 1,
        completedAt: NOW,
        canceledAt: null,
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: tskParent,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        projectId: prjCore,
        milestoneId: mlsAlpha,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: "COR-1",
        orderKey: "a0",
        title: "Parent task",
        descriptionMarkdown: "Fix #keep-literal",
        descriptionText: "Fix",
        statusId: wstTodo,
        cancelRevertStatusId: null,
        priority: "p1",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: 2,
        scheduledDate: "2026-12-10",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 30,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: ["spec"],
        version: 1,
        completedAt: null,
        canceledAt: null,
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.outlineNodes = [
      {
        id: nodChild,
        documentId: docOutline,
        parentNodeId: nodRoot,
        orderKey: "a1",
        contentMarkdown: "Child bullet",
        contentText: "Child bullet",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: asUserId("usr_local"),
        sourceBindingId: null,
        mirrorOfNodeId: null,
        embeddedEntity: { entityType: "task", entityId: tskParent },
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorCount: null,
        rolledOverToDocId: null,
      },
      {
        id: nodRoot,
        documentId: docOutline,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Parent bullet",
        contentText: "Parent bullet",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: asUserId("usr_local"),
        sourceBindingId: null,
        mirrorOfNodeId: null,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
    ];
    localStore.entityTags = [
      {
        id: asEntityTagId("etg_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        entityType: "project",
        entityId: prjCore,
        tagKey: "spec",
        createdAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.entityComments = [
      {
        id: cmtReply,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        targetType: "document",
        targetId: docBig,
        parentId: cmtRoot,
        anchorKind: "entity",
        color: "emerald",
        anchor: null,
        bodyMarkdown: "Reply",
        status: "resolved",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: asUserId("usr_local"),
        authorName: "Tester",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        resolvedAt: NOW,
        resolvedByType: "human",
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
      {
        id: cmtRoot,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        targetType: "document",
        targetId: docBig,
        parentId: null,
        anchorKind: "text_quote",
        color: "amber",
        anchor: { quote: "AAAA", prefixContext: "", suffixContext: "" },
        bodyMarkdown: "Root note",
        status: "open",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: asUserId("usr_local"),
        authorName: "Tester",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.entityLinks = [
      {
        id: asLinkId("lnk_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        srcType: "task",
        srcId: tskParent,
        srcSpaceId: spcChild,
        dstType: "document",
        dstId: docBig,
        dstSpaceId: spcChild,
        dstUnresolvedKey: null,
        relationKind: "blocks",
        anchor: { nodeId: nodRoot },
        reanchorStatus: "anchored",
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.objectBlobs = [
      {
        id: asEntityAttachmentId("eat_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcChild,
        objectType: "task",
        objectId: asObjectId(tskParent),
        blobId: attImg,
        role: "inline",
        source: "explicit",
        sourceRefId: "",
        createdAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.savedViews = [
      {
        id: asSavedViewId("view_01abcdefghijklmnopqrs"),
        workspaceId: asWorkspaceId("ws_local"),
        targetEntityType: "task",
        name: "Research View",
        filter: { spaceId: spcParent, projectId: prjCore },
        displayMode: "grid",
        groupByField: null,
        visibleColumns: null,
        columnWidths: null,
        sortRules: null,
        sortOrder: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.workspaceTags = [
      {
        workspaceId: asWorkspaceId("ws_local"),
        tagKey: "spec",
        displayName: "Specification",
        color: "blue",
        icon: "FileText",
        description: "Specs",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.preferences = createDefaultPrefs();
    localStore.attachments = [
      {
        meta: {
          id: attImg,
          workspaceId: asWorkspaceId("ws_local"),
          filename: "diagram.png",
          mimeType: "image/png",
          byteSize: attBytes.byteLength,
          sha256: sha256Hex(attBytes),
          storageKey: "local/att1",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: attBytes,
      },
      {
        meta: {
          id: attPdf,
          workspaceId: asWorkspaceId("ws_local"),
          filename: "paper.pdf",
          mimeType: "application/pdf",
          byteSize: pdfBytes.byteLength,
          sha256: sha256Hex(pdfBytes),
          storageKey: "local/pdf1",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: pdfBytes,
      },
    ];
    localStore.documentAssets = [
      {
        asset: {
          id: astPdf,
          workspaceId: asWorkspaceId("ws_local"),
          attachmentId: attPdf,
          companionDocumentId: docOutline,
          assetKind: "pdf",
          pageCount: 2,
          annotations: [
            {
              id: asPdfAnnotationId("ann_01abcdefghijklmnopqrst"),
              page: 1,
              rects: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.1 }],
              quote: "Key quote",
              color: "amber",
              noteNodeId: nodRoot,
              createdAt: NOW,
              updatedAt: NOW,
            },
          ],
          filename: "paper.pdf",
          mimeType: "application/pdf",
          byteSize: pdfBytes.byteLength,
          createdAt: NOW,
          updatedAt: NOW,
        },
        bytes: pdfBytes,
      },
    ];
    localStore.documentArtifacts = [
      {
        id: asDocumentArtifactId("art_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        documentId: docBig,
        title: "Summary Chart",
        htmlSource: "<div>Chart</div>",
        capabilities: { theme: true },
        sources: [],
        fallbackMarkdown: "> Summary Chart",
        heightPx: 320,
        sha256: sha256Hex("<div>Chart</div>"),
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.taskReminders = [
      {
        id: asTaskReminderId("rem_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        taskId: tskParent,
        fireAt: "2026-12-10T08:45:00.000Z",
        firedAt: null,
        channel: "in_app",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const nonEmptyRemote = createBaseStore("ws_remote", "usr_remote");
    nonEmptyRemote.documents = [
      {
        id: asDocumentId("doc_existing_remote_userdoc1"),
        workspaceId: asWorkspaceId("ws_remote"),
        spaceId: asSpaceId("spc_existing_01abcdefghijkl"),
        kind: "article",
        visibility: "user",
        title: "Existing Doc",
        slug: "existing-doc",
        dailyDate: null,
        excerpt: "",
        tags: [],
        contentMarkdown: "hi",
        contentText: "hi",
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
    ];

    const nonEmptyErr = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(nonEmptyRemote),
    }).catch((err: unknown) => err);
    expect(nonEmptyErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect(String(nonEmptyErr)).toMatch(/merge_existing/);

    const blankRemote = createBaseStore("ws_remote", "usr_remote");
    blankRemote.workflowStates = [
      {
        id: wstRemoteTodo,
        workspaceId: asWorkspaceId("ws_remote"),
        scopeType: "workspace",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
        color: "indigo",
        position: 20,
        isDefault: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const progressEvents: MigrationProgressEvent[] = [];
    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(blankRemote),
      onProgress: (ev) => progressEvents.push(ev),
    });

    expect(result.mode).toBe("blank_remote");
    expect(result.targetWorkspaceId).toBe(asWorkspaceId("ws_remote"));
    expect(result.uploadedAttachments).toBe(2);
    expect(result.skippedAttachments).toBe(0);
    expect(progressEvents.at(-1)?.phase).toBe("complete");

    // Seeded workspace workflow_state Todo matched remote's wstRemoteTodo, so parent task remapped statusId -> wstRemoteTodo
    for (const pushedOp of blankRemote.pushedOps) {
      expect("kind" in pushedOp).toBe(false);
      expect(syncMutationOpSchema.safeParse(pushedOp).success).toBe(true);
    }
    expect(result.idMap.get(wstTodo)).toBe(wstRemoteTodo);
    const parentTaskPush = blankRemote.pushedOps.find(
      (op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: "task" }> =>
        op.op === "object.upsert" && op.entityType === "task" && op.entityId === tskParent,
    );
    expect(parentTaskPush?.payload.statusId).toBe(wstRemoteTodo);
    expect(parentTaskPush?.payload.parseQuickSyntax).toBe(false);

    // Parent space precedes child space; parent task precedes child task; parent comment precedes reply; parent outline node precedes child
    const spaceUpserts = blankRemote.pushedOps.filter(
      (op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: "space" }> =>
        op.op === "object.upsert" && op.entityType === "space" && op.payload.name !== undefined,
    );
    expect(spaceUpserts.map((op) => op.entityId)).toEqual([spcParent, spcChild]);

    const taskCreates = blankRemote.pushedOps.filter(
      (op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: "task" }> =>
        op.op === "object.upsert" && op.entityType === "task",
    );
    expect(taskCreates.map((op) => op.entityId)).toEqual([tskParent, tskChild]);
    expect(result.assignedTaskFields[tskParent]).toEqual({ sequenceNumber: 1, taskKey: "COR-1" });
    expect(result.assignedTaskFields[tskChild]).toEqual({ sequenceNumber: 2, taskKey: "COR-2" });

    const commentCreates = blankRemote.pushedOps.filter(
      (op): op is Extract<
        Extract<SyncMutationOp, { op: "relation.mutate" }>,
        { relation: "entity_comment"; action: "create" }
      > => op.op === "relation.mutate" && op.relation === "entity_comment" && op.action === "create",
    );
    expect(commentCreates.map((op) => op.entityId)).toEqual([cmtRoot, cmtReply]);

    // Guidance doc attested before space & project guidanceDocId bound
    expect(blankRemote.attestedDocIds).toContain(docGuide);
    expect(blankRemote.spaces.find((s) => s.id === spcChild)?.guidanceDocId).toBe(docGuide);
    expect(blankRemote.projects.find((p) => p.id === prjCore)?.guidanceDocId).toBe(docGuide);
    expect(blankRemote.projects.find((p) => p.id === prjCore)?.descriptionDocId).toBe(docBig);

    // Oversize doc uploaded in <=384KB blob chunks & reassembled
    const expectedBlobSha = sha256Hex(new TextEncoder().encode(oversizeContent));
    expect(blankRemote.completedBlobs.get(expectedBlobSha)).toBe(oversizeContent);
    expect(blankRemote.blobChunks.get(expectedBlobSha)?.size).toBe(
      Math.ceil(new TextEncoder().encode(oversizeContent).byteLength / SYNC_BLOB_CHUNK_MAX_BYTES),
    );

    // Class B migrated cleanly
    expect(blankRemote.taskReminders).toHaveLength(1);
    expect(blankRemote.documentArtifacts).toHaveLength(1);
    expect(blankRemote.documentAssets).toHaveLength(1);
    expect(blankRemote.documentAssets[0]?.asset.annotations).toHaveLength(1);

    // Bidirectional reconciliation verified across ALL 18 Class A + migrated Class B types
    expect(result.reconciliation.verified).toBe(true);
    expect(result.reconciliation.protocolVersion).toBe(SYNC_MAX_PROTOCOL_VERSION);
    expect(result.reconciliation.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
    expect(result.reconciliation.byEntityType.object_type.matched).toBe(true);
    expect(result.reconciliation.byEntityType.space.matched).toBe(true);
    expect(result.reconciliation.byEntityType.workflow_state.matched).toBe(true);
    expect(result.reconciliation.byEntityType.workflow_state.mappedToExisting).toBe(1);
    expect(result.reconciliation.byEntityType.workflow_state.targetPushed).toBe(1);
    expect(result.reconciliation.byEntityType.project.matched).toBe(true);
    expect(result.reconciliation.byEntityType.project_milestone.matched).toBe(true);
    expect(result.reconciliation.byEntityType.document.matched).toBe(true);
    expect(result.reconciliation.byEntityType.outline_node.matched).toBe(true);
    expect(result.reconciliation.byEntityType.task.matched).toBe(true);
    expect(result.reconciliation.byEntityType.entity_tag.matched).toBe(true);
    expect(result.reconciliation.byEntityType.entity_comment.matched).toBe(true);
    expect(result.reconciliation.byEntityType.entity_link.matched).toBe(true);
    expect(result.reconciliation.byEntityType.object_blob.matched).toBe(true);
    expect(result.reconciliation.byEntityType.entity_property_schema.matched).toBe(true);
    expect(result.reconciliation.byEntityType.document_template.matched).toBe(true);
    expect(result.reconciliation.byEntityType.saved_view.matched).toBe(true);
    expect(result.reconciliation.byEntityType.workspace_tag.matched).toBe(true);
    expect(result.reconciliation.byEntityType.user_preferences.matched).toBe(true);
    expect(result.reconciliation.byEntityType.attachment_meta.matched).toBe(true);
    expect(result.reconciliation.byEntityType.task_reminder.matched).toBe(true);
    expect(result.reconciliation.byEntityType.document_asset.matched).toBe(true);
    expect(result.reconciliation.byEntityType.document_artifact.matched).toBe(true);
  });

  it("resumes interrupted attachment migration from checkpoint without duplicating completed attachments", async () => {
    const b1 = new Uint8Array([10, 20]);
    const b2 = new Uint8Array([30, 40]);
    const localStore = createBaseStore("ws_local", "usr_local");
    const spcId = asSpaceId("spc_local_01abcdefghijklmno");
    const docId = asDocumentId("doc_local_01abcdefghijklmno");
    localStore.spaces = [
      {
        id: spcId,
        workspaceId: asWorkspaceId("ws_local"),
        parentId: null,
        slug: "notes",
        name: "Notes",
        sortOrder: 0,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    localStore.documents = [
      {
        id: docId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcId,
        kind: "article",
        visibility: "user",
        title: "With Files",
        slug: "with-files",
        dailyDate: null,
        excerpt: "",
        tags: [],
        contentMarkdown: "![a](/api/v1/attachments/att_1111111111111111/download)",
        contentText: "a",
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
    ];
    localStore.attachments = [
      {
        meta: {
          id: asAttachmentId("att_1111111111111111"),
          workspaceId: asWorkspaceId("ws_local"),
          filename: "first.png",
          mimeType: "image/png",
          byteSize: b1.byteLength,
          sha256: sha256Hex(b1),
          storageKey: "k1",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: b1,
      },
      {
        meta: {
          id: asAttachmentId("att_2222222222222222"),
          workspaceId: asWorkspaceId("ws_local"),
          filename: "second.png",
          mimeType: "image/png",
          byteSize: b2.byteLength,
          sha256: sha256Hex(b2),
          storageKey: "k2",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: b2,
      },
    ];

    const remoteStore = createBaseStore("ws_remote", "usr_remote");
    remoteStore.failOnAttachmentIndex = 2;

    let caught: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        localClient: createFakeSyncClient(localStore),
        remoteClient: createFakeSyncClient(remoteStore),
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) caught = error;
    }

    expect(caught).not.toBeNull();
    expect(caught?.checkpoint.completedAttachmentIds).toEqual(["att_1111111111111111"]);
    expect(remoteStore.uploadedAttachmentIds).toEqual(["att_1111111111111111"]);

    remoteStore.failOnAttachmentIndex = undefined;
    const resumed = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(remoteStore),
      checkpoint: caught?.checkpoint,
    });

    expect(resumed.skippedAttachments).toBe(1);
    expect(resumed.uploadedAttachments).toBe(1);
    expect(resumed.reconciliation.verified).toBe(true);
    expect(remoteStore.uploadedAttachmentIds).toEqual([
      "att_1111111111111111",
      "att_2222222222222222",
    ]);
  });

  it("Mode C merge_existing remaps colliding V2 IDs, disambiguates slugs/keyPrefix, rewrites task fences & links, and merges Daily singletons", async () => {
    const attBytes = new Uint8Array([7, 8, 9]);
    const attSha = sha256Hex(attBytes);

    const collidingSpaceId = asSpaceId("spc_collide_01abcdefghijklm");
    const collidingProjId = asProjectId("prj_collide_01abcdefghijklm");
    const collidingDocId = asDocumentId("doc_collide_01abcdefghijklm");
    const localDailyId = asDocumentId("doc_local_daily_01abcdefghi");
    const remoteDailyId = asDocumentId("doc_remote_daily_01abcdefgh");
    const collidingTaskId = asTaskId("tsk_collide_01abcdefghijklm");
    const collidingNodeId = asOutlineNodeId("nod_collide_01abcdefghijklm");
    const collidingCommentId = asEntityCommentId("cmt_collide_01abcdefghijklm");
    const collidingLinkId = asLinkId("lnk_collide_01abcdefghijklm");
    const collidingTagId = asEntityTagId("etg_collide_01abcdefghijklm");
    const collidingEatId = asEntityAttachmentId("eat_collide_01abcdefghijklm");
    const collidingTemplateId = asTemplateId("tpl_collide_01abcdefghijklm");
    const collidingViewId = asSavedViewId("view_collide_01abcdefghijkl");
    const collidingSchemaId = asEntityPropertySchemaId("eps_collide_01abcdefghijklm");
    const collidingAttId = asAttachmentId("att_collide_01abcdefghijklm");

    const localStore = createBaseStore("ws_local", "usr_local");
    localStore.spaces = [
      {
        id: collidingSpaceId,
        workspaceId: asWorkspaceId("ws_local"),
        parentId: null,
        slug: "general",
        name: "General",
        sortOrder: 0,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
      {
        id: asSpaceId("spc_child_unique_01abcdefgh"),
        workspaceId: asWorkspaceId("ws_local"),
        parentId: collidingSpaceId,
        slug: "child-space",
        name: "Child Space",
        sortOrder: 1,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    localStore.projects = [
      {
        id: collidingProjId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        slug: "roadmap",
        keyPrefix: "RDM",
        name: "Local Roadmap",
        summary: "",
        icon: null,
        color: "indigo",
        status: "planned",
        leadId: null,
        descriptionDocId: null,
        guidanceDocId: null,
        startDate: null,
        targetDate: null,
        properties: null,
        sortOrder: 0,
        version: 1,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.entityPropertySchemas = [
      {
        id: collidingSchemaId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: null,
        entityType: "document",
        scopeType: "workspace",
        scopeId: null,
        fields: [
          {
            key: "localField",
            label: "Local Field",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
        schemaVersion: 1,
        updatedAt: NOW,
      },
    ];
    localStore.templates = [
      {
        id: collidingTemplateId,
        workspaceId: asWorkspaceId("ws_local"),
        name: "Meeting Note",
        kind: "article",
        description: "",
        contentMarkdown: "Img ![m](/api/v1/attachments/att_collide_01abcdefghijklm/download)",
        isDefaultDaily: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.documents = [
      {
        id: collidingDocId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        kind: "article",
        visibility: "user",
        title: "Spec With Attachment & Embedded Task",
        slug: "spec-with-attachment",
        dailyDate: null,
        excerpt: "spec",
        tags: [],
        contentMarkdown: [
          "See ![img](/api/v1/attachments/att_collide_01abcdefghijklm/download)",
          "",
          "```inkade-task",
          `id: ${collidingTaskId}`,
          "display: card",
          "```",
        ].join("\n"),
        contentText: "See",
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
      {
        id: localDailyId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        kind: "outline",
        visibility: "user",
        title: "2026-12-07",
        slug: "2026-12-07",
        dailyDate: "2026-12-07",
        excerpt: "",
        tags: [],
        contentMarkdown: "",
        contentText: "",
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
    ];
    localStore.tasks = [
      {
        id: collidingTaskId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        projectId: collidingProjId,
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: "RDM-1",
        orderKey: "a0",
        title: "Colliding task",
        descriptionMarkdown: "Ref /api/v1/attachments/att_collide_01abcdefghijklm/download",
        descriptionText: "Ref",
        statusId: asWorkflowStateId("wst_remote_default"),
        cancelRevertStatusId: null,
        priority: "p1",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: [],
        version: 1,
        completedAt: null,
        canceledAt: null,
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.outlineNodes = [
      {
        id: collidingNodeId,
        documentId: localDailyId,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Daily note",
        contentText: "Daily note",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: asUserId("usr_local"),
        sourceBindingId: null,
        mirrorOfNodeId: null,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: asOutlineNodeId("nod_mirror_unique_01abcdefg"),
        documentId: collidingDocId,
        parentNodeId: collidingNodeId,
        orderKey: "a1",
        contentMarkdown: "Mirrored ![x](/api/v1/attachments/att_collide_01abcdefghijklm/download)",
        contentText: "Mirrored",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: asUserId("usr_local"),
        sourceBindingId: null,
        mirrorOfNodeId: collidingNodeId,
        embeddedEntity: { entityType: "task", entityId: collidingTaskId },
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorCount: null,
        rolledOverToDocId: null,
      },
    ];
    localStore.entityComments = [
      {
        id: collidingCommentId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        targetType: "task",
        targetId: collidingTaskId,
        parentId: null,
        anchorKind: "entity",
        color: "amber",
        anchor: { nodeId: collidingNodeId },
        bodyMarkdown: "Ref /api/v1/attachments/att_collide_01abcdefghijklm/download",
        status: "open",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: asUserId("usr_local"),
        authorName: "Tester",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.entityLinks = [
      {
        id: collidingLinkId,
        workspaceId: asWorkspaceId("ws_local"),
        srcType: "document",
        srcId: collidingDocId,
        srcSpaceId: collidingSpaceId,
        dstType: "task",
        dstId: collidingTaskId,
        dstSpaceId: collidingSpaceId,
        dstUnresolvedKey: null,
        relationKind: "embeds",
        anchor: null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.entityTags = [
      {
        id: collidingTagId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        entityType: "task",
        entityId: collidingTaskId,
        tagKey: "urgent",
        createdAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.objectBlobs = [
      {
        id: collidingEatId,
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: collidingSpaceId,
        objectType: "document",
        objectId: asObjectId(collidingDocId),
        blobId: collidingAttId,
        role: "inline",
        source: "explicit",
        sourceRefId: "",
        createdAt: NOW,
        deletedAt: null,
      },
    ];
    localStore.savedViews = [
      {
        id: collidingViewId,
        workspaceId: asWorkspaceId("ws_local"),
        targetEntityType: "task",
        name: "Saved",
        filter: { spaceId: collidingSpaceId, taskFilter: { spaceId: collidingSpaceId } },
        displayMode: "table",
        groupByField: null,
        visibleColumns: null,
        columnWidths: null,
        sortRules: null,
        sortOrder: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.attachments = [
      {
        meta: {
          id: collidingAttId,
          workspaceId: asWorkspaceId("ws_local"),
          filename: "collide.png",
          mimeType: "image/png",
          byteSize: attBytes.byteLength,
          sha256: attSha,
          storageKey: "k_col",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: attBytes,
      },
    ];

    const remoteStore = createBaseStore("ws_remote", "usr_remote");
    remoteStore.spaces = [
      {
        id: collidingSpaceId,
        workspaceId: asWorkspaceId("ws_remote"),
        parentId: null,
        slug: "general",
        name: "Existing General",
        sortOrder: 0,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    remoteStore.workflowStates = [
      {
        id: asWorkflowStateId("wst_remote_default"),
        workspaceId: asWorkspaceId("ws_remote"),
        scopeType: "workspace",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
        color: "indigo",
        position: 20,
        isDefault: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    remoteStore.projects = [
      {
        ...localStore.projects[0]!,
        workspaceId: asWorkspaceId("ws_remote"),
      },
    ];
    remoteStore.entityPropertySchemas = [
      {
        ...localStore.entityPropertySchemas[0]!,
        workspaceId: asWorkspaceId("ws_remote"),
        fields: [
          {
            key: "remoteField",
            label: "Remote Field",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      },
    ];
    remoteStore.templates = [
      { ...localStore.templates[0]!, workspaceId: asWorkspaceId("ws_remote") },
    ];
    remoteStore.documents = [
      { ...localStore.documents[0]!, workspaceId: asWorkspaceId("ws_remote"), contentMarkdown: "remote" },
      { ...localStore.documents[1]!, id: remoteDailyId, workspaceId: asWorkspaceId("ws_remote") },
    ];
    remoteStore.tasks = [{ ...localStore.tasks[0]!, workspaceId: asWorkspaceId("ws_remote") }];
    remoteStore.outlineNodes = [{ ...localStore.outlineNodes[0]!, documentId: remoteDailyId }];
    remoteStore.entityComments = [{ ...localStore.entityComments[0]!, workspaceId: asWorkspaceId("ws_remote") }];
    remoteStore.entityLinks = [{ ...localStore.entityLinks[0]!, workspaceId: asWorkspaceId("ws_remote") }];
    remoteStore.entityTags = [{ ...localStore.entityTags[0]!, workspaceId: asWorkspaceId("ws_remote") }];
    remoteStore.objectBlobs = [{ ...localStore.objectBlobs[0]!, workspaceId: asWorkspaceId("ws_remote") }];
    remoteStore.savedViews = [{ ...localStore.savedViews[0]!, workspaceId: asWorkspaceId("ws_remote") }];
    remoteStore.attachments = [
      {
        meta: {
          ...localStore.attachments[0]!.meta,
          id: collidingAttId,
          workspaceId: asWorkspaceId("ws_remote"),
        },
        bytes: new Uint8Array([1]),
      },
    ];

    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(remoteStore),
    });

    const newSpaceId = result.idMap.get(collidingSpaceId)!;
    const newProjId = result.idMap.get(collidingProjId)!;
    const newDocId = result.idMap.get(collidingDocId)!;
    const newTaskId = result.idMap.get(collidingTaskId)!;
    const newNodeId = result.idMap.get(collidingNodeId)!;
    const newCmtId = result.idMap.get(collidingCommentId)!;
    const newLnkId = result.idMap.get(collidingLinkId)!;
    const newEtgId = result.idMap.get(collidingTagId)!;
    const newEatId = result.idMap.get(collidingEatId)!;
    const newAttId = result.idMap.get(collidingAttId)!;

    expect(isClientDeterministicId(ID_PREFIXES.space, newSpaceId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.project, newProjId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.document, newDocId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.task, newTaskId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.outlineNode, newNodeId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.entityComment, newCmtId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.link, newLnkId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.entityTag, newEtgId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.entityAttachment, newEatId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.attachment, newAttId)).toBe(true);
    expect(result.idMap.get(localDailyId)).toBe(remoteDailyId);

    // Project slug & keyPrefix disambiguated cleanly
    const projPush = remoteStore.pushedOps.find(
      (op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: "project" }> =>
        op.op === "object.upsert" &&
        op.entityType === "project" &&
        op.entityId === asProjectId(newProjId),
    );
    expect(projPush?.payload.slug).toBe("roadmap-imported-1");
    expect(projPush?.payload.keyPrefix).toBe("RDM1");

    // Document rewrote attachment URL AND inkade-task fence ID
    const docPush = remoteStore.pushedOps.find(
      (op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }> =>
        op.op === "object.upsert" &&
        op.entityType === "document" &&
        op.entityId === asDocumentId(newDocId),
    );
    expect(docPush?.payload.contentMarkdown).toContain(
      `/api/v1/attachments/${newAttId}/download`,
    );
    expect(docPush?.payload.contentMarkdown).toContain(`id: ${newTaskId}`);

    // Merged schema preserves both remoteField and localField
    const mergedSchema = remoteStore.entityPropertySchemas.find((s) => s.id === collidingSchemaId);
    expect(mergedSchema?.fields.map((f) => f.key)).toEqual(["remoteField", "localField"]);

    expect(result.reconciliation.verified).toBe(true);
  });

  it("fails closed on bidirectional reconciliation mismatch, unknown entity types, and V1/manifest drift", async () => {
    const localStore = createBaseStore("ws_local", "usr_local");
    const spcId = asSpaceId("spc_01abcdefghijklmnopqrst");
    localStore.spaces = [
      {
        id: spcId,
        workspaceId: asWorkspaceId("ws_local"),
        parentId: null,
        slug: "work",
        name: "Work",
        sortOrder: 0,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    localStore.tasks = [
      {
        id: asTaskId("tsk_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        spaceId: spcId,
        projectId: null,
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: "TSK-1",
        orderKey: "a0",
        title: "Must not drop silently",
        descriptionMarkdown: "",
        descriptionText: "",
        statusId: asWorkflowStateId("wst_01abcdefghijklmnopqrst"),
        cancelRevertStatusId: null,
        priority: "none",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: [],
        version: 1,
        completedAt: null,
        canceledAt: null,
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    localStore.workflowStates = [
      {
        id: asWorkflowStateId("wst_01abcdefghijklmnopqrst"),
        workspaceId: asWorkspaceId("ws_local"),
        scopeType: "workspace",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
        color: "indigo",
        position: 20,
        isDefault: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    // 1. Target silently drops task on remote -> RECONCILIATION_MISMATCH
    const droppingRemote = createBaseStore("ws_remote", "usr_remote");
    droppingRemote.dropPersistedEntityTypes = new Set(["task"]);
    const dropErr = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(droppingRemote),
    }).catch((err: unknown) => err);
    expect(dropErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((dropErr as LocalToRemoteMigrationError).code).toBe("RECONCILIATION_MISMATCH");

    // 2. Unknown entityType pulled from source -> UNKNOWN_ENTITY_TYPE
    const unknownSource = createBaseStore("ws_local", "usr_local");
    unknownSource.injectUnknownPullEntry = true;
    const unknownErr = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(unknownSource),
      remoteClient: createFakeSyncClient(createBaseStore("ws_remote", "usr_remote")),
    }).catch((err: unknown) => err);
    expect(unknownErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((unknownErr as LocalToRemoteMigrationError).code).toBe("UNKNOWN_ENTITY_TYPE");

    // 3. Protocol version 1 or manifest hash mismatch -> SYNC_PROTOCOL_MISMATCH
    const v1Source = createBaseStore("ws_local", "usr_local");
    v1Source.overridePullProtocolVersion = 1;
    const v1Err = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(v1Source),
      remoteClient: createFakeSyncClient(createBaseStore("ws_remote", "usr_remote")),
    }).catch((err: unknown) => err);
    expect(v1Err).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((v1Err as LocalToRemoteMigrationError).code).toBe("SYNC_PROTOCOL_MISMATCH");

    const badHashSource = createBaseStore("ws_local", "usr_local");
    badHashSource.overridePullManifestHash = "bad_hash";
    const hashErr = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(badHashSource),
      remoteClient: createFakeSyncClient(createBaseStore("ws_remote", "usr_remote")),
    }).catch((err: unknown) => err);
    expect(hashErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((hashErr as LocalToRemoteMigrationError).code).toBe("SYNC_PROTOCOL_MISMATCH");
  });

  it("Markdown escape mirror exports frontmatter + pure outline bullets incrementally, removes deleted docs, and supports Node FS + scheduler", async () => {
    const fs = createMemoryMirrorFs();
    const spaces = [{ id: "spc_1", slug: "notes", name: "Notes" }];
    let currentDocs: MarkdownMirrorDocument[] = [
      {
        id: "doc_art_12345678",
        title: "Architecture Spec",
        kind: "article" as const,
        spaceId: "spc_1",
        tags: ["arch"],
        contentMarkdown: "# Heading\nBody text",
        updatedAt: "2026-12-07T01:00:00.000Z",
        version: 2,
      },
      {
        id: "doc_out_abcdefgh",
        title: "Daily Checklist",
        kind: "outline" as const,
        spaceId: "spc_1",
        tags: ["tasks"],
        outlineNodes: [
          {
            id: asOutlineNodeId("nod_1"),
            documentId: asDocumentId("doc_out_abcdefgh"),
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Top item",
            contentText: "Top item",
            checked: false,
            collapsed: false,
            authorType: "human" as const,
            authorId: null,
            sourceBindingId: null,
            mirrorOfNodeId: null,
            createdAt: NOW,
            updatedAt: NOW,
            deletedAt: null,
            noteMarkdown: "",
            noteText: "",
            mirrorCount: null,
            rolledOverToDocId: null,
            embeddedEntity: null,
          },
          {
            id: asOutlineNodeId("nod_2"),
            documentId: asDocumentId("doc_out_abcdefgh"),
            parentNodeId: asOutlineNodeId("nod_1"),
            orderKey: "a1",
            contentMarkdown: "Nested child",
            contentText: "Nested child",
            checked: true,
            collapsed: false,
            authorType: "human" as const,
            authorId: null,
            sourceBindingId: null,
            mirrorOfNodeId: null,
            createdAt: NOW,
            updatedAt: NOW,
            deletedAt: null,
            noteMarkdown: "",
            noteText: "",
            mirrorCount: null,
            rolledOverToDocId: null,
            embeddedEntity: null,
          },
        ],
        updatedAt: "2026-12-07T01:00:00.000Z",
        version: 1,
      },
      {
        id: "doc_trashed_99999999",
        title: "Deleted",
        kind: "article" as const,
        spaceId: "spc_1",
        status: "trashed",
        contentMarkdown: "Should not export",
        updatedAt: NOW,
        version: 1,
      },
    ];

    const run1 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(currentDocs),
      spaces,
      fs,
      targetDir: "/mirror-root",
      nowIso: () => "2026-12-07T02:00:00.000Z",
    });

    expect(run1.documentCount).toBe(2);
    expect(run1.writtenFiles.length).toBe(2);
    expect(fs.files.get("/mirror-root/_inkade-mirror-manifest.json")).toContain("doc_art_12345678");
    const outlineMirror = fs.files.get("/mirror-root/notes/Daily-Checklist-abcdefgh.md") ?? "";
    expect(outlineMirror).toContain("id: doc_out_abcdefgh");
    expect(outlineMirror).toContain("kind: outline");
    expect(outlineMirror).toContain("space: notes");
    expect(outlineMirror).toContain("version: 1");
    expect(outlineMirror).toContain("- [ ] Top item");
    expect(outlineMirror).toContain("  - [x] Nested child");

    currentDocs = [currentDocs[0]!];
    const run2 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(currentDocs),
      spaces,
      fs,
      targetDir: "/mirror-root",
      nowIso: () => "2026-12-07T02:05:00.000Z",
    });
    expect(run2.skippedFiles).toEqual(["notes/Architecture-Spec-12345678.md"]);
    expect(run2.writtenFiles).toEqual([]);
    expect(run2.removedFiles).toEqual(["notes/Daily-Checklist-abcdefgh.md"]);
    expect(fs.writeCounts.get("/mirror-root/notes/Architecture-Spec-12345678.md")).toBe(1);

    const tempMirrorDir = mkdtempSync(join(tmpdir(), "inkade-mirror-"));
    TEST_TEMP_DIRS.push(tempMirrorDir);
    const nodeFs = createNodeMirrorFileSystem();
    const realRun = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(currentDocs),
      spaces,
      fs: nodeFs,
      targetDir: tempMirrorDir,
    });
    expect(realRun.documentCount).toBe(1);
    expect(await nodeFs.readFile(join(tempMirrorDir, realRun.writtenFiles[0]!))).toContain("# Heading");

    const traversalParent = mkdtempSync(join(tmpdir(), "inkade-mirror-sec-"));
    TEST_TEMP_DIRS.push(traversalParent);
    const confinedMirrorDir = join(traversalParent, "mirror");
    const outsideVictimPath = join(traversalParent, "outside-victim.txt");
    await nodeFs.mkdir(confinedMirrorDir, { recursive: true });
    await nodeFs.writeFile(outsideVictimPath, "MUST-SURVIVE");
    await nodeFs.writeFile(
      join(confinedMirrorDir, "_inkade-mirror-manifest.json"),
      JSON.stringify({
        mirroredAt: "2026-12-07T00:00:00.000Z",
        documentCount: 4,
        sha256ByDocId: {},
        relativePathByDocId: {
          doc_escape_dotdot: "../outside-victim.txt",
          doc_escape_abs: outsideVictimPath,
          doc_escape_backslash: "..\\outside-victim.txt",
          doc_escape_manifest: "_inkade-mirror-manifest.json",
        },
      }),
    );
    const traversalRun = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([]),
      spaces: [],
      fs: nodeFs,
      targetDir: confinedMirrorDir,
    });
    expect(traversalRun.removedFiles).toEqual([]);
    expect(await nodeFs.readFile(outsideVictimPath)).toBe("MUST-SURVIVE");

    let runsStarted = 0;
    let releaseRun!: () => void;
    const scheduler = createScheduledMarkdownMirror({
      intervalMs: 10,
      runMirror: () => {
        runsStarted += 1;
        return new Promise<string>((resolve) => {
          releaseRun = () => resolve("ok");
        });
      },
    });
    const p1 = scheduler.runNow();
    const p2 = scheduler.runNow();
    expect(scheduler.isRunning()).toBe(true);
    expect(runsStarted).toBe(1);
    scheduler.start();
    expect(scheduler.isScheduled()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(runsStarted).toBe(1);
    releaseRun();
    expect(await p1).toBe("ok");
    expect(await p2).toBe("ok");
    scheduler.stop();
    expect(scheduler.isScheduled()).toBe(false);
  });
});
