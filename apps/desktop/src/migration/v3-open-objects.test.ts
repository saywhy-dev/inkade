import { describe, expect, test } from "bun:test";
import {
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  SYNC_MAX_PROTOCOL_VERSION,
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  isClientDeterministicId,
  isCustomEntityType,
  sha256Hex,
  syncMutationOpSchema,
  type AttachmentId,
  type AttachmentRecord,
  type CustomEntityType,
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
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  type TaskRecord,
  type UserPreferences,
  type WorkflowStateRecord,
  type Workspace,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { migrateLocalToRemote } from "../migration-engine.ts";
import { reconcileMigrationCounts } from "./reconcile.ts";
import { asMutableState, createMigrationContext } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type PulledWorkspaceBundle,
} from "./types.ts";

const NOW = "2026-12-15T01:00:00.000Z";

interface V3Store {
  workspace: Workspace;
  principalKey: string;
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
  attachments: Array<{ readonly meta: AttachmentRecord; readonly bytes: Uint8Array }>;
  blobChunks: Map<string, string>;
  pushedOps: SyncMutationOp[];
  enforceCausalOrder?: boolean | undefined;
  pullPageSize?: number | undefined;
  injectIllegalPullEntryOnNthPull?: { readonly nthPull: number; readonly entityType: string; readonly op?: "put" | "del" } | undefined;
  workspaceSchemaVersion?: number | undefined;
}

function makeV3Store(wsId: string): V3Store {
  return {
    workspace: {
      id: asWorkspaceId(wsId),
      slug: wsId,
      name: wsId,
      ownerUserId: asUserId("usr_owner"),
      createdAt: NOW,
      updatedAt: NOW,
    },
    principalKey: "user:usr_owner",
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
    blobChunks: new Map(),
    pushedOps: [],
    workspaceSchemaVersion: 1,
  };
}

function isCustomUpsert(
  op: ObjectUpsertOp,
): op is Extract<ObjectUpsertOp, { entityType: CustomEntityType }> {
  return isCustomEntityType(op.entityType);
}

function isCustomLifecycle(
  op: ObjectLifecycleOp,
): op is Extract<ObjectLifecycleOp, { entityType: CustomEntityType }> {
  return isCustomEntityType(op.entityType);
}

function rejected(mutationId: string, code: string, msg: string): SyncPushMutationResult {
  return { mutationId, status: "rejected", errorCode: code, errorMessage: msg };
}

function applyUpsert(store: V3Store, op: ObjectUpsertOp, mutationId: string): SyncPushMutationResult {
  if (op.entityType === "object_type") {
    store.objectTypes.push({
      workspaceId: store.workspace.id,
      typeId: op.entityId,
      name: op.payload.name ?? String(op.entityId),
      pluralName: op.payload.pluralName ?? String(op.entityId),
      icon: op.payload.icon ?? null,
      description: op.payload.description ?? "",
      capabilities: op.payload.capabilities ?? ["cvrRoot", "spaceScoped", "attachments"],
      defaultLayout: op.payload.defaultLayout ?? "table",
      builtIn: false,
      allowAgentWrite: op.payload.allowAgentWrite ?? false,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    });
    return { mutationId, status: "applied", canonicalEntityId: op.entityId };
  }
  if (isCustomUpsert(op)) {
    if (store.enforceCausalOrder) {
      const hasType = store.objectTypes.some(
        (ot) => ot.typeId === op.entityType && ot.deletedAt === null,
      );
      if (!hasType) {
        return rejected(mutationId, "NOT_FOUND", `Object type ${op.entityType} not yet registered`);
      }
      if (op.payload.parentId && !store.customObjects.some((o) => o.id === op.payload.parentId)) {
        return rejected(mutationId, "NOT_FOUND", `Parent object ${op.payload.parentId} missing`);
      }
    }
    store.customObjects.push({
      id: op.entityId,
      typeId: op.entityType,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId ?? null,
      parentId: op.payload.parentId ?? null,
      title: op.payload.title,
      summary: op.payload.summary ?? "",
      icon: op.payload.icon ?? null,
      coverBlobId: op.payload.coverBlobId ?? null,
      trustTier: "owner_authored",
      visibility: "user",
      data: op.payload.data ?? {},
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      version: 1,
      syncSeq: store.pushedOps.length,
      trashedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return { mutationId, status: "applied", canonicalEntityId: op.entityId };
  }
  if (op.entityType === "space") {
    const idx = store.spaces.findIndex((s) => s.id === op.entityId);
    const prev = idx >= 0 ? store.spaces[idx] : undefined;
    const next: Space = {
      id: op.entityId,
      workspaceId: store.workspace.id,
      parentId: op.payload.parentId ?? prev?.parentId ?? null,
      slug: op.payload.slug ?? prev?.slug ?? "space",
      name: op.payload.name ?? prev?.name ?? "Space",
      guidanceDocId: op.payload.guidanceDocId ?? prev?.guidanceDocId ?? null,
      sortOrder: op.payload.sortOrder ?? prev?.sortOrder ?? 0,
      archivedAt: prev?.archivedAt ?? null,
      createdAt: prev?.createdAt ?? NOW,
      updatedAt: NOW,
      icon: null,
      color: null,
      defaultKind: null,
    };
    if (idx >= 0) store.spaces[idx] = next;
    else store.spaces.push(next);
  } else if (op.entityType === "workflow_state" && "scopeType" in op.payload && op.payload.name && op.payload.category) {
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
  } else if (op.entityType === "project") {
    store.projects.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId,
      slug: op.payload.slug ?? "proj",
      keyPrefix: op.payload.keyPrefix ?? "PRJ",
      name: op.payload.name,
      summary: op.payload.summary ?? "",
      icon: op.payload.icon ?? null,
      color: op.payload.color ?? "indigo",
      status: op.payload.status ?? "planned",
      leadId: null,
      descriptionDocId: op.payload.descriptionDocId ?? null,
      guidanceDocId: op.payload.guidanceDocId ?? null,
      startDate: null,
      targetDate: null,
      properties: op.payload.properties ?? null,
      sortOrder: op.payload.sortOrder ?? 0,
      version: 1,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
  } else if (op.entityType === "project_milestone" && "name" in op.payload && op.payload.name) {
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
  } else if (op.entityType === "document") {
    const md = op.payload.contentBlobSha256
      ? (store.blobChunks.get(op.payload.contentBlobSha256) ?? "")
      : (op.payload.contentMarkdown ?? "");
    store.documents.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId,
      kind: op.payload.kind,
      visibility: "user",
      title: op.payload.title ?? "",
      slug: op.payload.slug ?? "doc",
      dailyDate: op.payload.dailyDate ?? null,
      excerpt: "",
      tags: op.payload.tags ?? [],
      contentMarkdown: md,
      contentText: md,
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
      properties: null,
      trashGeneration: null,
    });
  } else if (op.entityType === "task") {
    store.tasks.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      spaceId: op.payload.spaceId,
      projectId: op.payload.projectId ?? null,
      milestoneId: op.payload.milestoneId ?? null,
      parentTaskId: op.payload.parentTaskId ?? null,
      treeDepth: 0,
      sequenceNumber: store.tasks.length + 1,
      taskKey: `TSK-${store.tasks.length + 1}`,
      orderKey: op.payload.orderKey ?? "a0",
      title: op.payload.title,
      descriptionMarkdown: op.payload.descriptionMarkdown ?? "",
      descriptionText: op.payload.descriptionMarkdown ?? "",
      statusId: op.payload.statusId ?? asWorkflowStateId("wst_default"),
      cancelRevertStatusId: null,
      priority: op.payload.priority ?? "none",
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
      properties: op.payload.properties ?? null,
      tags: op.payload.tags ?? [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return {
      mutationId,
      status: "applied",
      entityType: "task",
      entityId: op.entityId,
      canonicalEntityId: op.entityId,
      assignedFields: { sequenceNumber: store.tasks.length, taskKey: `TSK-${store.tasks.length}` },
    };
  } else if (op.entityType === "document_template" && "kind" in op.payload && op.payload.name && op.payload.kind) {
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
  } else if (op.entityType === "saved_view" && "name" in op.payload && op.payload.name) {
    store.savedViews.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      targetEntityType: op.payload.targetEntityType ?? "document",
      name: op.payload.name,
      filter: op.payload.filter ?? {},
      displayMode: op.payload.displayMode ?? "grid",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
  } else if (op.entityType === "workspace_tag") {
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
  return { mutationId, status: "applied" };
}

function applyRelation(store: V3Store, op: RelationMutateOp, mutationId: string): SyncPushMutationResult {
  if (op.relation === "entity_property_schema" && op.action === "upsert") {
    if (
      store.enforceCausalOrder &&
      isCustomEntityType(op.entityType) &&
      !store.objectTypes.some((ot) => ot.typeId === op.entityType)
    ) {
      return rejected(mutationId, "NOT_FOUND", `Schema target object_type ${op.entityType} missing`);
    }
    store.entityPropertySchemas.push({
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
    });
  } else if (op.relation === "object_blob" && op.action === "bind") {
    if (store.enforceCausalOrder && isCustomEntityType(op.targetType)) {
      const targetExists = store.customObjects.some((o) => o.id === op.targetId);
      if (!targetExists) {
        return rejected(mutationId, "NOT_FOUND", `Custom target object ${op.targetId} not pushed yet`);
      }
    }
    if (!store.attachments.some((a) => a.meta.id === op.blobId)) {
      return rejected(mutationId, "NOT_FOUND", `Blob ${op.blobId} missing`);
    }
    store.objectBlobs.push({
      id: op.entityId,
      workspaceId: store.workspace.id,
      spaceId: asSpaceId("spc_1"),
      objectType: op.targetType,
      objectId: asObjectId(op.targetId),
      blobId: op.blobId,
      role: op.role,
      source: op.source ?? "explicit",
      sourceRefId: op.sourceRefId ?? "",
      createdAt: NOW,
      deletedAt: null,
    });
  } else if (op.relation === "entity_tag" && op.action === "attach") {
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
  } else if (op.relation === "entity_comment" && op.action === "create") {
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
  } else if (op.relation === "entity_link" && op.action === "create") {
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
  return { mutationId, status: "applied" };
}

function applyLifecycle(store: V3Store, op: ObjectLifecycleOp): void {
  if (op.entityType === "space" && op.transition === "archive") {
    const idx = store.spaces.findIndex((s) => s.id === op.entityId);
    const prev = idx >= 0 ? store.spaces[idx] : undefined;
    if (prev) store.spaces[idx] = { ...prev, archivedAt: NOW };
  } else if (isCustomLifecycle(op) && op.transition === "trash") {
    const idx = store.customObjects.findIndex((o) => o.id === op.entityId);
    const prev = idx >= 0 ? store.customObjects[idx] : undefined;
    if (prev) store.customObjects[idx] = { ...prev, trashedAt: NOW };
  }
}

function applyPatch(store: V3Store, op: ObjectPatchOp): void {
  if (op.entityType === "user_preferences") {
    store.preferences = cloneDefaultUserPreferences();
  }
}

function applyEnv(store: V3Store, env: SyncMutationEnvelope): SyncPushMutationResult {
  const op = env.op;
  store.pushedOps.push(op);
  if (op.op === "object.upsert") return applyUpsert(store, op, env.mutationId);
  if (op.op === "relation.mutate") return applyRelation(store, op, env.mutationId);
  if (op.op === "object.lifecycle") {
    applyLifecycle(store, op);
    return { mutationId: env.mutationId, status: "applied" };
  }
  if (op.op === "object.patch") {
    applyPatch(store, op);
    return { mutationId: env.mutationId, status: "applied" };
  }
  if (op.op === "outline.batch") {
    for (const sub of op.operations) {
      if (sub.op === "create" && sub.id) {
        store.outlineNodes.push({
          id: sub.id,
          documentId: op.entityId,
          parentNodeId: sub.parentNodeId ? asOutlineNodeId(sub.parentNodeId) : null,
          orderKey: sub.orderKey ?? "a0",
          contentMarkdown: sub.contentMarkdown,
          contentText: sub.contentMarkdown,
          checked: sub.checked ?? null,
          collapsed: sub.collapsed ?? false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          mirrorOfNodeId: null,
          embeddedEntity: sub.embeddedEntity ?? null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
          noteMarkdown: "",
          noteText: "",
          mirrorCount: null,
          rolledOverToDocId: null,
        });
      }
    }
  }
  return { mutationId: env.mutationId, status: "applied" };
}

function createV3Client(store: V3Store): MigrationClientLike {
  let pullCount = 0;
  return {
    auth: {
      whoami: () =>
        Promise.resolve({
          workspaceId: store.workspace.id,
          principalKind: "user",
          tokenId: null,
          userId: asUserId("usr_owner"),
        }),
    },
    sync: {
      pull(input: SyncPullRequest) {
        pullCount += 1;
        const entries: SyncPullEntityRecord[] = [];
        let seq = 1;
        const put = (
          entityType: SyncPullEntityRecord["entityType"],
          entityId: string,
          scopeRootType: SyncPullEntityRecord["scopeRootType"],
          scopeRootId: string,
          data: unknown,
        ) => {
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
        put("workspace", store.workspace.id, "workspace", store.workspace.id, store.workspace);
        for (const ot of store.objectTypes) put("object_type", ot.typeId, "object_type", ot.typeId, ot);
        for (const s of store.spaces) put("space", s.id, "space", s.id, s);
        for (const w of store.workflowStates) put("workflow_state", w.id, "workflow_state", w.id, w);
        for (const p of store.projects) put("project", p.id, "project", p.id, p);
        for (const m of store.projectMilestones) put("project_milestone", m.id, "project", m.projectId, m);
        for (const d of store.documents) put("document", d.id, "document", d.id, d);
        for (const o of store.customObjects) put(o.typeId, o.id, o.typeId, o.id, o);
        for (const n of store.outlineNodes) put("outline_node", n.id, "document", n.documentId, n);
        for (const t of store.tasks) put("task", t.id, "task", t.id, t);
        for (const et of store.entityTags) put("entity_tag", et.id, et.entityType, et.entityId, et);
        for (const c of store.entityComments) put("entity_comment", c.id, c.targetType, c.targetId, c);
        for (const l of store.entityLinks) put("entity_link", l.id, l.srcType, l.srcId, l);
        for (const ob of store.objectBlobs) put("object_blob", ob.id, ob.objectType, ob.objectId, ob);
        for (const sc of store.entityPropertySchemas) put("entity_property_schema", sc.id, "entity_property_schema", sc.id, sc);
        for (const tpl of store.templates) put("document_template", tpl.id, "document_template", tpl.id, tpl);
        for (const view of store.savedViews) put("saved_view", view.id, "saved_view", view.id, view);
        for (const wt of store.workspaceTags) put("workspace_tag", wt.tagKey, "workspace_tag", wt.tagKey, wt);
        if (store.preferences) {
          put("user_preferences", store.principalKey, "user_preferences", store.principalKey, {
            principalKey: store.principalKey,
            preferences: store.preferences,
            updatedAt: NOW,
          });
        }
        for (const att of store.attachments) put("attachment_meta", att.meta.id, "attachment_meta", att.meta.id, att.meta);

        const inject = store.injectIllegalPullEntryOnNthPull;
        if (inject && inject.nthPull === pullCount) {
          if (inject.op === "del") {
            entries.push({
              // @ts-expect-error -- intentionally injecting illegal wire entityType for fail-closed test
              entityType: inject.entityType,
              entityId: "bad_ent_1",
              op: "del",
              syncSeq: seq++,
              scopeRootType: "document",
              scopeRootId: "doc_1",
            });
          } else {
            entries.push({
              // @ts-expect-error -- intentionally injecting illegal wire entityType for fail-closed test
              entityType: inject.entityType,
              entityId: "bad_ent_1",
              op: "put",
              syncSeq: seq++,
              scopeRootType: "document",
              scopeRootId: "doc_1",
              data: {},
            });
          }
        }

        const pageSize = store.pullPageSize ?? Math.max(1, entries.length);
        const offset = input.cursor
          ? Number.parseInt(input.cursor.split(":").at(-1) ?? "0", 10)
          : 0;
        const slice = entries.slice(offset, offset + pageSize);
        const nextOffset = offset + slice.length;
        const hasMore = nextOffset < entries.length;
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: store.workspaceSchemaVersion ?? 1,
          serverInstanceId: "srv_v3",
          syncEpoch: "ep_v3",
          serverCurrentSeq: seq,
          scopeHash: "scope_v3",
          entries: slice,
          hasMore,
          nextCursor: hasMore ? `afterTier:1:offset:${nextOffset}` : null,
          appliedSeq: seq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      push(input: SyncPushRequest): Promise<SyncPushResponse> {
        const results = input.mutations.map((env) => applyEnv(store, env));
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: (store.workspaceSchemaVersion ?? 1) + 1,
          syncEpoch: "ep_v3",
          serverCurrentSeq: store.pushedOps.length,
          results,
        });
      },
      uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes) {
        if (chunkIndex + 1 === totalChunks) {
          store.blobChunks.set(sha256, new TextDecoder().decode(bytes));
        }
        return Promise.resolve({
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: chunkIndex + 1,
          complete: chunkIndex + 1 === totalChunks,
          byteSize: bytes.byteLength,
        });
      },
      getOversizeEntity: () => Promise.reject(new Error("unexpected oversize fetch")),
    },
    attachments: {
      download(attachmentId) {
        const found = store.attachments.find((a) => a.meta.id === attachmentId);
        return found ? Promise.resolve(found.bytes) : Promise.reject(new Error("missing attachment"));
      },
      upload(input) {
        const id: AttachmentId = input.id ?? asAttachmentId(`att_srv_${store.attachments.length + 1}`);
        const meta: AttachmentRecord = {
          id,
          workspaceId: store.workspace.id,
          filename: input.filename,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: input.data.byteLength,
          sha256: input.sha256 ?? sha256Hex(input.data),
          storageKey: `blobs/${id}`,
          extractedText: input.extractedText ?? null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        };
        store.attachments.push({ meta, bytes: input.data });
        return Promise.resolve({ attachment: meta, downloadUrl: `/api/v1/attachments/${id}/download` });
      },
    },
  };
}

describe("Desktop Sync V3 open-objects, object_blob, and negative boundaries", () => {
  test("1. full migration with object_type + entity_property_schema + custom:* + object_blob pushes Tier 1 object_type strictly before Tier 4 custom:* and reconciles with zero drift", async () => {
    const mediaType: CustomEntityType = "custom:media_item";
    const spcId = asSpaceId("spc_v3_01abcdefghijklmno");
    const attCoverId = asAttachmentId("att_v3_cover_01abcdefghij");
    const objParentId = asObjectId("obj_v3_parent_01abcdefghi");
    const objChildId = asObjectId("obj_v3_child_01abcdefghij");
    const coverBytes = new Uint8Array([1, 2, 3, 4]);

    const local = makeV3Store("ws_v3_local");
    local.workspaceSchemaVersion = 4;
    local.pullPageSize = 2; // Exercises afterTier cursor pagination across pull pages.
    local.objectTypes = [
      {
        workspaceId: local.workspace.id,
        typeId: mediaType,
        name: "Media Item",
        pluralName: "Media Items",
        icon: "image",
        description: "Cataloged media asset",
        capabilities: ["cvrRoot", "spaceScoped", "scope", "attachments", "customProperties"],
        defaultLayout: "cards",
        builtIn: false,
        allowAgentWrite: false,
        version: 2,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    local.spaces = [
      {
        id: spcId,
        workspaceId: local.workspace.id,
        parentId: null,
        slug: "media",
        name: "Media",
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
    local.entityPropertySchemas = [
      {
        id: asEntityPropertySchemaId("eps_media_01abcdefghijklm"),
        workspaceId: local.workspace.id,
        spaceId: spcId,
        entityType: mediaType,
        scopeType: "space",
        scopeId: spcId,
        fields: [
          {
            key: "rating",
            label: "Rating",
            type: "number",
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
    local.attachments = [
      {
        meta: {
          id: attCoverId,
          workspaceId: local.workspace.id,
          filename: "cover.png",
          mimeType: "image/png",
          byteSize: coverBytes.byteLength,
          sha256: sha256Hex(coverBytes),
          storageKey: "local/cover.png",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: coverBytes,
      },
    ];
    local.customObjects = [
      {
        id: objChildId, // Deliberately listed before parentId to verify topological sort.
        typeId: mediaType,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        parentId: objParentId,
        title: "Child Clip",
        summary: `Uses attachment:${attCoverId}`,
        icon: "video",
        coverBlobId: attCoverId,
        trustTier: "owner_authored",
        visibility: "user",
        data: { rating: 5 },
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        syncSeq: 2,
        trashedAt: null,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: objParentId,
        typeId: mediaType,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        parentId: null,
        title: "Parent Album",
        summary: "",
        icon: "folder",
        coverBlobId: null,
        trustTier: "owner_authored",
        visibility: "user",
        data: { rating: 4 },
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        syncSeq: 1,
        trashedAt: null,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.objectBlobs = [
      {
        id: asEntityAttachmentId("eat_v3_cover_01abcdefghij"),
        workspaceId: local.workspace.id,
        spaceId: spcId,
        objectType: mediaType,
        objectId: objChildId,
        blobId: attCoverId,
        role: "cover",
        source: "explicit",
        sourceRefId: "",
        createdAt: NOW,
        deletedAt: null,
      },
    ];

    const remote = makeV3Store("ws_v3_remote");
    remote.enforceCausalOrder = true;
    remote.pullPageSize = 2;

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createV3Client(local),
      remoteClient: createV3Client(remote),
    });

    const typeUpsertIdx = remote.pushedOps.findIndex(
      (op) => op.op === "object.upsert" && op.entityType === "object_type" && op.entityId === mediaType,
    );
    const schemaUpsertIdx = remote.pushedOps.findIndex(
      (op) => op.op === "relation.mutate" && op.relation === "entity_property_schema",
    );
    const parentObjIdx = remote.pushedOps.findIndex(
      (op) => op.op === "object.upsert" && op.entityType === mediaType && op.entityId === objParentId,
    );
    const childObjIdx = remote.pushedOps.findIndex(
      (op) => op.op === "object.upsert" && op.entityType === mediaType && op.entityId === objChildId,
    );
    const blobBindIdx = remote.pushedOps.findIndex(
      (op) => op.op === "relation.mutate" && op.relation === "object_blob" && op.action === "bind",
    );

    expect(typeUpsertIdx).toBeGreaterThanOrEqual(0);
    expect(schemaUpsertIdx).toBeGreaterThan(typeUpsertIdx);
    expect(parentObjIdx).toBeGreaterThan(schemaUpsertIdx);
    expect(childObjIdx).toBeGreaterThan(parentObjIdx);
    expect(blobBindIdx).toBeGreaterThan(childObjIdx);

    const blobOp = remote.pushedOps[blobBindIdx];
    expect(blobOp?.op === "relation.mutate" && blobOp.relation === "object_blob").toBe(true);
    if (blobOp?.op === "relation.mutate" && blobOp.relation === "object_blob") {
      expect(blobOp.blobId).toBe(attCoverId);
      expect(blobOp.targetType).toBe(mediaType);
      expect(blobOp.targetId).toBe(objChildId);
      expect("attachmentId" in blobOp).toBe(false);
    }

    expect(result.migratedEntitiesByType.objectTypes).toBe(1);
    expect(result.migratedEntitiesByType.customObjects).toBe(2);
    expect(result.migratedEntitiesByType.objectBlobs).toBe(1);
    expect(result.reconciliation.verified).toBe(true);
    expect(result.reconciliation.byEntityType.object_type.matched).toBe(true);
    expect(result.reconciliation.byEntityType.object_blob.matched).toBe(true);
    expect(result.reconciliation.byEntityType[mediaType]?.matched).toBe(true);
    expect(result.reconciliation.byEntityType[mediaType]?.targetVerified).toBe(2);
  });

  test("2. collision remapping rewrites custom:* (coverBlobId, summary, data, parentId) and object_blob (blobId, targetType, targetId) with zero dangling refs", async () => {
    const customType: CustomEntityType = "custom:design_spec";
    const colSpace = asSpaceId("spc_col_01abcdefghijklmno");
    const colParentObj = asObjectId("obj_col_parent_01abcdefgh");
    const colChildObj = asObjectId("obj_col_child_01abcdefghi");
    const colCoverAtt = asAttachmentId("att_col_cover_01abcdefghi");
    const colInlineAtt = asAttachmentId("att_col_inline_01abcdefgh");
    const colBlobBind = asEntityAttachmentId("eat_col_bind_01abcdefghij");
    const bytes1 = new Uint8Array([5, 6]);
    const bytes2 = new Uint8Array([7, 8]);

    const local = makeV3Store("ws_col_local");
    local.objectTypes = [
      {
        workspaceId: local.workspace.id,
        typeId: customType,
        name: "Design Spec",
        pluralName: "Design Specs",
        icon: "layers",
        description: "Spec",
        capabilities: ["cvrRoot", "spaceScoped", "attachments"],
        defaultLayout: "cards",
        builtIn: false,
        allowAgentWrite: false,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    local.spaces = [
      {
        id: colSpace,
        workspaceId: local.workspace.id,
        parentId: null,
        slug: "design",
        name: "Design",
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
    local.attachments = [
      {
        meta: {
          id: colCoverAtt,
          workspaceId: local.workspace.id,
          filename: "cover.png",
          mimeType: "image/png",
          byteSize: bytes1.byteLength,
          sha256: sha256Hex(bytes1),
          storageKey: "k1",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: bytes1,
      },
      {
        meta: {
          id: colInlineAtt,
          workspaceId: local.workspace.id,
          filename: "inline.png",
          mimeType: "image/png",
          byteSize: bytes2.byteLength,
          sha256: sha256Hex(bytes2),
          storageKey: "k2",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes: bytes2,
      },
    ];
    local.customObjects = [
      {
        id: colParentObj,
        typeId: customType,
        workspaceId: local.workspace.id,
        spaceId: colSpace,
        parentId: null,
        title: "Root Spec",
        summary: "",
        icon: null,
        coverBlobId: null,
        trustTier: "owner_authored",
        visibility: "user",
        data: {},
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        syncSeq: 1,
        trashedAt: null,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: colChildObj,
        typeId: customType,
        workspaceId: local.workspace.id,
        spaceId: colSpace,
        parentId: colParentObj,
        title: "Child Spec",
        summary: `Token attachment:${colInlineAtt}`,
        icon: null,
        coverBlobId: colCoverAtt,
        trustTier: "owner_authored",
        visibility: "user",
        data: {
          parentRef: colParentObj,
          heroBlob: colCoverAtt,
          embeds: [{ downloadUrl: `/api/v1/attachments/${colInlineAtt}/download` }],
        },
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        syncSeq: 2,
        trashedAt: null,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.objectBlobs = [
      {
        id: colBlobBind,
        workspaceId: local.workspace.id,
        spaceId: colSpace,
        objectType: customType,
        objectId: colChildObj,
        blobId: colInlineAtt,
        role: "inline",
        source: "explicit",
        sourceRefId: colParentObj,
        createdAt: NOW,
        deletedAt: null,
      },
    ];

    const remote = makeV3Store("ws_col_remote");
    remote.objectTypes = [...local.objectTypes];
    remote.spaces = [{ ...local.spaces[0]!, workspaceId: remote.workspace.id }];
    remote.customObjects = [
      { ...local.customObjects[0]!, workspaceId: remote.workspace.id, title: "Existing Remote Parent" },
      { ...local.customObjects[1]!, workspaceId: remote.workspace.id, title: "Existing Remote Child" },
    ];
    remote.attachments = [
      { meta: { ...local.attachments[0]!.meta, workspaceId: remote.workspace.id }, bytes: bytes1 },
      { meta: { ...local.attachments[1]!.meta, workspaceId: remote.workspace.id }, bytes: bytes2 },
    ];
    remote.objectBlobs = [{ ...local.objectBlobs[0]!, workspaceId: remote.workspace.id }];

    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: createV3Client(local),
      remoteClient: createV3Client(remote),
    });

    const newSpaceId = result.idMap.get(colSpace)!;
    const newParentId = result.idMap.get(colParentObj)!;
    const newChildId = result.idMap.get(colChildObj)!;
    const newCoverAttId = result.idMap.get(colCoverAtt)!;
    const newInlineAttId = result.idMap.get(colInlineAtt)!;
    const newBlobBindId = result.idMap.get(colBlobBind)!;

    expect(isClientDeterministicId(ID_PREFIXES.object, newParentId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.object, newChildId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.entityAttachment, newBlobBindId)).toBe(true);
    expect(newParentId).not.toBe(colParentObj);
    expect(newChildId).not.toBe(colChildObj);
    expect(newCoverAttId).not.toBe(colCoverAtt);
    expect(newInlineAttId).not.toBe(colInlineAtt);
    expect(newBlobBindId).not.toBe(colBlobBind);

    const childPush = remote.pushedOps.find(
      (op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: CustomEntityType }> =>
        op.op === "object.upsert" && op.entityType === customType && op.entityId === newChildId,
    );
    expect(childPush).toBeDefined();
    expect(childPush?.payload.spaceId).toBe(asSpaceId(newSpaceId));
    expect(childPush?.payload.parentId).toBe(asObjectId(newParentId));
    expect(childPush?.payload.coverBlobId).toBe(asAttachmentId(newCoverAttId));
    expect(childPush?.payload.summary).toBe(`Token attachment:${newInlineAttId}`);
    expect(childPush?.payload.data).toEqual({
      parentRef: newParentId,
      heroBlob: newCoverAttId,
      embeds: [{ downloadUrl: `/api/v1/attachments/${newInlineAttId}/download` }],
    });

    const blobPush = remote.pushedOps.find(
      (op): op is Extract<
        Extract<SyncMutationOp, { op: "relation.mutate" }>,
        { relation: "object_blob"; action: "bind" }
      > => op.op === "relation.mutate" && op.relation === "object_blob" && op.action === "bind",
    );
    expect(blobPush?.entityId).toBe(asEntityAttachmentId(newBlobBindId));
    expect(blobPush?.blobId).toBe(asAttachmentId(newInlineAttId));
    expect(blobPush?.targetType).toBe(customType);
    expect(blobPush?.targetId).toBe(newChildId);
    expect(blobPush?.sourceRefId).toBe(newParentId);
    expect(remote.customObjects.find((o) => o.id === colParentObj)?.title).toBe("Existing Remote Parent");
    expect(result.reconciliation.verified).toBe(true);
  });

  test("3. illegal or retired non-custom:* entity types fail closed in pull and reconcile", async () => {
    for (const illegalType of [
      "entity_attachment",
      "entity_property_index",
      "custom:InvalidCaps",
      "mystery_entity",
    ]) {
      for (const pullOp of ["put", "del"] as const) {
        const badSource = makeV3Store("ws_bad_src");
        badSource.injectIllegalPullEntryOnNthPull = { nthPull: 1, entityType: illegalType, op: pullOp };
        const err = await migrateLocalToRemote({
          mode: "blank_remote",
          localClient: createV3Client(badSource),
          remoteClient: createV3Client(makeV3Store("ws_bad_dst")),
        }).catch((caught: unknown) => caught);
        expect(err).toBeInstanceOf(LocalToRemoteMigrationError);
        expect((err as LocalToRemoteMigrationError).code).toBe("UNKNOWN_ENTITY_TYPE");
      }

      const goodSource = makeV3Store("ws_good_src");
      const poisonedRemote = makeV3Store("ws_poisoned_dst");
      // First pull inspects empty remote cleanly; third pull (post-push reconcile) injects illegal type.
      poisonedRemote.injectIllegalPullEntryOnNthPull = { nthPull: 2, entityType: illegalType, op: "put" };
      const recErr = await migrateLocalToRemote({
        mode: "blank_remote",
        localClient: createV3Client(goodSource),
        remoteClient: createV3Client(poisonedRemote),
      }).catch((caught: unknown) => caught);
      expect(recErr).toBeInstanceOf(LocalToRemoteMigrationError);
      expect((recErr as LocalToRemoteMigrationError).code).toBe("UNKNOWN_ENTITY_TYPE");
    }

    // Direct call to reconcileMigrationCounts with an illegal key in expectedRemoteIdsByType must also fail closed.
    const cleanRemote = makeV3Store("ws_clean_rec");
    const state = asMutableState({
      mode: "blank_remote",
      clientId: "cli_rec_check",
      targetWorkspaceId: cleanRemote.workspace.id,
      localClient: createV3Client(makeV3Store("ws_local_rec")),
      remoteClient: createV3Client(cleanRemote),
    });
    // @ts-expect-error -- intentionally injecting illegal non-custom:* key directly into state for fail-closed reconcile test
    state.expectedRemoteIdsByType.set("entity_attachment", new Set(["eat_1"]));
    const emptyIds = new Map<OpenEntityType, ReadonlySet<string>>();
    const emptyBundle: PulledWorkspaceBundle = {
      workspaceSchemaVersion: 1,
      workspace: cleanRemote.workspace,
      objectTypes: [],
      spaces: [],
      workflowStates: [],
      projects: [],
      projectMilestones: [],
      documents: [],
      customObjects: [],
      customObjectsByType: new Map(),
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
      preferences: [],
      attachments: [],
      documentAssets: [],
      documentArtifacts: [],
      threadBindings: [],
      calendarEvents: [],
      contextPacks: [],
      taskReminders: [],
      focusSessions: [],
      idsByType: emptyIds,
    };
    const ctx = createMigrationContext(
      {
        mode: "blank_remote",
        localClient: createV3Client(makeV3Store("ws_local_rec")),
        remoteClient: createV3Client(cleanRemote),
      },
      state,
      emptyBundle,
      emptyBundle,
      cleanRemote.workspace.id,
      NOW,
      [],
      false,
      {
        spaceSlugByLocalId: new Map(),
        projectSlugByLocalId: new Map(),
        projectKeyPrefixByLocalId: new Map(),
        workflowStateNameByLocalId: new Map(),
        workflowStatePositionByLocalId: new Map(),
        workflowStateIsDefaultByLocalId: new Map(),
        mergedSchemaFieldsByLocalId: new Map(),
        skipSpaceIds: new Set(),
        skipCreateDocumentIds: new Set(),
        skipWorkflowStateIds: new Set(),
      },
    );
    const directErr = await reconcileMigrationCounts(ctx, {
      workspaces: 1,
      objectTypes: 0,
      spaces: 0,
      workflowStates: 0,
      projects: 0,
      projectMilestones: 0,
      documents: 0,
      customObjects: 0,
      outlineNodes: 0,
      tasks: 0,
      entityTags: 0,
      entityComments: 0,
      entityLinks: 0,
      objectBlobs: 0,
      entityPropertySchemas: 0,
      documentTemplates: 0,
      savedViews: 0,
      workspaceTags: 0,
      userPreferences: 0,
    }).catch((caught: unknown) => caught);
    expect(directErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((directErr as LocalToRemoteMigrationError).code).toBe("UNKNOWN_ENTITY_TYPE");
  });

  test("4. full migration payload emits zero legacy V2 op.kind and every op passes Sync V3 schema validation", async () => {
    const customType: CustomEntityType = "custom:work_brief";
    const spcId = asSpaceId("spc_v3_all_01abcdefghijkl");
    const wstId = asWorkflowStateId("wst_v3_all_01abcdefghijkl");
    const prjId = asProjectId("prj_v3_all_01abcdefghijkl");
    const mlsId = asProjectMilestoneId("mls_v3_all_01abcdefghijkl");
    const docId = asDocumentId("doc_v3_all_01abcdefghijkl");
    const bigDocId = asDocumentId("doc_v3_big_01abcdefghijkl");
    const tskId = asTaskId("tsk_v3_all_01abcdefghijkl");
    const nodId = asOutlineNodeId("nod_v3_all_01abcdefghijkl");
    const objActiveId = asObjectId("obj_v3_act_01abcdefghijkl");
    const objTrashedId = asObjectId("obj_v3_trs_01abcdefghijkl");
    const attId = asAttachmentId("att_v3_all_01abcdefghijkl");
    const bytes = new Uint8Array([9, 8, 7]);

    const local = makeV3Store("ws_v3_payload");
    local.objectTypes = [
      {
        workspaceId: local.workspace.id,
        typeId: customType,
        name: "Work Brief",
        pluralName: "Work Briefs",
        icon: "clipboard",
        description: "Brief",
        capabilities: ["cvrRoot", "spaceScoped"],
        defaultLayout: "table",
        builtIn: false,
        allowAgentWrite: false,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    local.spaces = [
      {
        id: spcId,
        workspaceId: local.workspace.id,
        parentId: null,
        slug: "work",
        name: "Work",
        sortOrder: 0,
        archivedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    local.workflowStates = [
      {
        id: wstId,
        workspaceId: local.workspace.id,
        scopeType: "workspace",
        scopeId: null,
        name: "Doing",
        category: "started",
        color: "blue",
        position: 10,
        isDefault: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.projects = [
      {
        id: prjId,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        slug: "v3",
        keyPrefix: "V3",
        name: "V3",
        summary: "",
        icon: null,
        color: "indigo",
        status: "in_progress",
        leadId: null,
        descriptionDocId: docId,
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
    local.projectMilestones = [
      {
        id: mlsId,
        workspaceId: local.workspace.id,
        projectId: prjId,
        name: "Cutover",
        description: "",
        targetDate: null,
        sortOrder: 0,
        completedAt: NOW,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.documents = [
      {
        id: docId,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        kind: "outline",
        visibility: "user",
        title: "Outline",
        slug: "outline",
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
        triage: { archived: true, markedUnread: false, snoozedUntil: null , noteMarkdown: null },
        createdAt: NOW,
        updatedAt: NOW,
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        trashGeneration: null,
      },
      {
        id: bigDocId,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        kind: "article",
        visibility: "user",
        title: "Oversize",
        slug: "oversize",
        dailyDate: null,
        excerpt: "",
        tags: [],
        contentMarkdown: "x".repeat(420 * 1024),
        contentText: "x".repeat(100),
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
    local.customObjects = [
      {
        id: objActiveId,
        typeId: customType,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        parentId: null,
        title: "Active Brief",
        summary: "",
        icon: null,
        coverBlobId: null,
        trustTier: "owner_authored",
        visibility: "user",
        data: {},
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        syncSeq: 1,
        trashedAt: null,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: objTrashedId,
        typeId: customType,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        parentId: null,
        title: "Trashed Brief",
        summary: "",
        icon: null,
        coverBlobId: null,
        trustTier: "owner_authored",
        visibility: "user",
        data: {},
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        syncSeq: 2,
        trashedAt: NOW,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.tasks = [
      {
        id: tskId,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        projectId: prjId,
        milestoneId: mlsId,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: "V3-1",
        orderKey: "a0",
        title: "Ship",
        descriptionMarkdown: "",
        descriptionText: "",
        statusId: wstId,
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
        completedAt: NOW,
        canceledAt: null,
        trashedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.outlineNodes = [
      {
        id: nodId,
        documentId: docId,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Item",
        contentText: "Item",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        mirrorOfNodeId: null,
        embeddedEntity: null,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorCount: null,
        rolledOverToDocId: null,
      },
    ];
    local.templates = [
      {
        id: asTemplateId("tpl_v3_all_01abcdefghijkl"),
        workspaceId: local.workspace.id,
        name: "Tpl",
        kind: "article",
        description: "",
        contentMarkdown: "body",
        isDefaultDaily: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.savedViews = [
      {
        id: asSavedViewId("view_v3_all_01abcdefghijk"),
        workspaceId: local.workspace.id,
        targetEntityType: customType,
        name: "Briefs View",
        filter: {},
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
    local.workspaceTags = [
      {
        workspaceId: local.workspace.id,
        tagKey: "v3",
        displayName: "V3",
        color: "blue",
        icon: null,
        description: "",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.entityTags = [
      {
        id: asEntityTagId("etg_v3_all_01abcdefghijkl"),
        workspaceId: local.workspace.id,
        spaceId: spcId,
        entityType: customType,
        entityId: objActiveId,
        tagKey: "v3",
        createdAt: NOW,
        deletedAt: null,
      },
    ];
    local.entityComments = [
      {
        id: asEntityCommentId("cmt_v3_all_01abcdefghijkl"),
        workspaceId: local.workspace.id,
        spaceId: spcId,
        targetType: customType,
        targetId: objActiveId,
        parentId: null,
        anchorKind: "entity",
        color: "amber",
        anchor: null,
        bodyMarkdown: "Reviewed",
        status: "resolved",
        trustTier: "owner_authored",
        authorType: "human",
        authorId: asUserId("usr_owner"),
        authorName: "Owner",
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
    ];
    local.entityLinks = [
      {
        id: asLinkId("lnk_v3_all_01abcdefghijkl"),
        workspaceId: local.workspace.id,
        srcType: customType,
        srcId: objActiveId,
        srcSpaceId: spcId,
        dstType: "document",
        dstId: docId,
        dstSpaceId: spcId,
        dstUnresolvedKey: null,
        relationKind: "relates_to",
        anchor: null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.attachments = [
      {
        meta: {
          id: attId,
          workspaceId: local.workspace.id,
          filename: "spec.bin",
          mimeType: "application/octet-stream",
          byteSize: bytes.byteLength,
          sha256: sha256Hex(bytes),
          storageKey: "local/spec.bin",
          extractedText: null,
          createdAt: NOW,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        bytes,
      },
    ];
    local.objectBlobs = [
      {
        id: asEntityAttachmentId("eat_v3_all_01abcdefghijkl"),
        workspaceId: local.workspace.id,
        spaceId: spcId,
        objectType: customType,
        objectId: objActiveId,
        blobId: attId,
        role: "attachment",
        source: "explicit",
        sourceRefId: "",
        createdAt: NOW,
        deletedAt: null,
      },
    ];
    local.entityPropertySchemas = [
      {
        id: asEntityPropertySchemaId("eps_v3_all_01abcdefghijkl"),
        workspaceId: local.workspace.id,
        spaceId: spcId,
        entityType: customType,
        scopeType: "space",
        scopeId: spcId,
        fields: [],
        schemaVersion: 1,
        updatedAt: NOW,
      },
    ];
    local.preferences = cloneDefaultUserPreferences();

    const remote = makeV3Store("ws_v3_payload_remote");
    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createV3Client(local),
      remoteClient: createV3Client(remote),
    });

    expect(remote.pushedOps.length).toBeGreaterThanOrEqual(20);
    const seenOpFamilies = new Set<string>();
    for (const op of remote.pushedOps) {
      expect("kind" in op).toBe(false);
      const parsed = syncMutationOpSchema.safeParse(op);
      expect(parsed.success).toBe(true);
      seenOpFamilies.add(op.op);
      if (op.op === "relation.mutate" && op.relation === "object_blob") {
        expect("attachmentId" in op).toBe(false);
      }
    }
    expect(seenOpFamilies).toEqual(
      new Set([
        "object.upsert",
        "object.patch",
        "object.lifecycle",
        "relation.mutate",
        "outline.batch",
      ]),
    );
    expect(result.reconciliation.verified).toBe(true);
  });

  test("C-P1-41: Mode C migration tolerates server-derived inline object_blob rows created from PDF/attachment markdown", async () => {
    const spcId = asSpaceId("spc_pdf_01abcdefghijklmno");
    const docId = asDocumentId("doc_pdf_01abcdefghijklmno");
    const attId = asAttachmentId("att_pdf_01abcdefghijklmno");

    const local = makeV3Store("ws_pdf_local");
    local.spaces = [
      {
        id: spcId,
        workspaceId: local.workspace.id,
        parentId: null,
        slug: "research",
        name: "Research",
        defaultKind: "article",
        sortOrder: 0,
        icon: null,
        color: null,
        guidanceDocId: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    local.documents = [
      {
        id: docId,
        workspaceId: local.workspace.id,
        spaceId: spcId,
        kind: "article",
        visibility: "user",
        trustTier: "owner_authored",
        title: "PDF Doc",
        slug: "pdf-doc",
        dailyDate: null,
        icon: null,
        docStatus: null,
        excerpt: "",
        contentMarkdown: `See [pdf](/api/v1/attachments/${attId}/download)`,
        contentText: "See pdf",
        sourceUrl: null,
        sourceMeta: null,
        properties: {},
        triage: null,
        tags: [],
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: 1,
        trashedAt: null,
        trashGeneration: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const pdfBytes = new Uint8Array([37, 80, 68, 70]);
    local.attachments = [
      {
        meta: {
          id: attId,
          workspaceId: local.workspace.id,
          filename: "sample.pdf",
          mimeType: "application/pdf",
          byteSize: pdfBytes.byteLength,
          sha256: sha256Hex(pdfBytes),
          storageKey: "local/sample.pdf",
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
    local.objectBlobs = [];

    const remote = makeV3Store("ws_pdf_remote");
    const baseRemoteClient = createV3Client(remote);
    const wrappedRemoteClient = {
      ...baseRemoteClient,
      sync: {
        ...baseRemoteClient.sync,
        async push(req: Parameters<typeof baseRemoteClient.sync.push>[0]) {
          const res = await baseRemoteClient.sync.push(req);
          // Simulate server-side inline attachment ref derivation adding an extra object_blob row.
          if (
            req.mutations.some(
              (m) => m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === docId,
            ) &&
            !remote.objectBlobs.some((b) => b.blobId === attId)
          ) {
            remote.objectBlobs.push({
              id: asEntityAttachmentId("eat_srv_inline_pdf_01abcd"),
              workspaceId: remote.workspace.id,
              spaceId: spcId,
              objectType: "document",
              objectId: asObjectId(docId),
              blobId: attId,
              role: "inline",
              source: "inline_ref",
              sourceRefId: "",
              createdAt: NOW,
              deletedAt: null,
            });
          }
          return res;
        },
      },
    };

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createV3Client(local),
      remoteClient: wrappedRemoteClient,
    });
    expect(result.reconciliation.verified).toBe(true);
    expect(result.reconciliation.byEntityType.object_blob.matched).toBe(true);
    expect(remote.objectBlobs).toHaveLength(1);
  });
});
