import { describe, expect, test } from "bun:test";
import {
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SavedView,
  type Space,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPushRequest,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { migrateLocalToRemote } from "../migration-engine.ts";
import type { MigrationClientLike, PulledWorkspaceBundle } from "./types.ts";

const NOW = "2026-12-10T09:00:00.000Z";

function createMutableV2Bundle(seed: Partial<PulledWorkspaceBundle> & {
  readonly workspace: NonNullable<PulledWorkspaceBundle["workspace"]>;
}): {
  workspace: NonNullable<PulledWorkspaceBundle["workspace"]>;
  spaces: Space[];
  workflowStates: WorkflowStateRecord[];
  projects: ProjectRecord[];
  projectMilestones: ProjectMilestoneRecord[];
  documents: DocumentRecord[];
  outlineNodes: OutlineNode[];
  tasks: TaskRecord[];
  entityTags: EntityTagRecord[];
  entityComments: EntityCommentRecord[];
  entityLinks: EntityLinkRecord[];
  entityPropertySchemas: EntityPropertySchema[];
  savedViews: SavedView[];
  workspaceTags: WorkspaceTagMeta[];
  preferences: Array<PulledWorkspaceBundle["preferences"][number]>;
} {
  return {
    workspace: seed.workspace,
    spaces: [...(seed.spaces ?? [])],
    workflowStates: [...(seed.workflowStates ?? [])],
    projects: [...(seed.projects ?? [])],
    projectMilestones: [...(seed.projectMilestones ?? [])],
    documents: [...(seed.documents ?? [])],
    outlineNodes: [...(seed.outlineNodes ?? [])],
    tasks: [...(seed.tasks ?? [])],
    entityTags: [...(seed.entityTags ?? [])],
    entityComments: [...(seed.entityComments ?? [])],
    entityLinks: [...(seed.entityLinks ?? [])],
    entityPropertySchemas: [...(seed.entityPropertySchemas ?? [])],
    savedViews: [...(seed.savedViews ?? [])],
    workspaceTags: [...(seed.workspaceTags ?? [])],
    preferences: [...(seed.preferences ?? [])],
  };
}

function createTestClient(
  bundle: ReturnType<typeof createMutableV2Bundle>,
  pushedOps: SyncMutationOp[],
): MigrationClientLike {
  let taskSeq = 10;
  return {
    auth: {
      whoami() {
        return Promise.resolve({
          workspaceId: bundle.workspace.id,
          principalKind: "user",
          tokenId: null,
          userId: asUserId("usr_remote"),
        });
      },
    },
    sync: {
      pull(_input: SyncPullRequest) {
        const entries: SyncPullEntityRecord[] = [];
        let seq = 1;
        const add = (
          entityType: SyncEntityType,
          entityId: string,
          scopeRootType: SyncEntityType,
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
          });
        };
        add("workspace", bundle.workspace.id, "workspace", bundle.workspace.id, bundle.workspace);
        for (const s of bundle.spaces) add("space", s.id, "space", s.id, s);
        for (const w of bundle.workflowStates) add("workflow_state", w.id, "workflow_state", w.id, w);
        for (const p of bundle.projects) add("project", p.id, "project", p.id, p);
        for (const m of bundle.projectMilestones) add("project_milestone", m.id, "project", m.projectId, m);
        for (const d of bundle.documents) add("document", d.id, "document", d.id, d);
        for (const n of bundle.outlineNodes) add("outline_node", n.id, "document", n.documentId, n);
        for (const t of bundle.tasks) add("task", t.id, "task", t.id, t);
        for (const et of bundle.entityTags) add("entity_tag", et.id, et.entityType as SyncEntityType, et.entityId, et);
        for (const c of bundle.entityComments) add("entity_comment", c.id, c.targetType as SyncEntityType, c.targetId, c);
        for (const l of bundle.entityLinks) add("entity_link", l.id, l.srcType as SyncEntityType, l.srcId, l);
        for (const sc of bundle.entityPropertySchemas) add("entity_property_schema", sc.id, "entity_property_schema", sc.id, sc);
        for (const v of bundle.savedViews) add("saved_view", v.id, "saved_view", v.id, v);
        for (const tag of bundle.workspaceTags) add("workspace_tag", tag.tagKey, "workspace_tag", tag.tagKey, tag);
        for (const p of bundle.preferences) add("user_preferences", p.principalKey, "user_preferences", p.principalKey, p);
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_mig",
          syncEpoch: "ep_mig",
          serverCurrentSeq: seq,
          scopeHash: "scope_mig",
          entries,
          hasMore: false,
          nextCursor: null,
          appliedSeq: seq,
        });
      },
      push(input: SyncPushRequest) {
        const results = input.mutations.map((env) => {
          const op = env.op;
          pushedOps.push(op);

          if (op.kind === "space.upsert") {
            const idx = bundle.spaces.findIndex((s) => s.id === op.entityId);
            const nextSpace: Space = {
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              parentId: op.input.parentId ?? null,
              slug: op.input.slug ?? "space",
              name: op.input.name ?? "Space",
              sortOrder: op.input.sortOrder ?? 0,
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            };
            if (idx >= 0) bundle.spaces[idx] = nextSpace;
            else bundle.spaces.push(nextSpace);
          } else if (op.kind === "workflow_state.upsert" && "scopeType" in op.input && op.input.name && op.input.category) {
            bundle.workflowStates.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              scopeType: op.input.scopeType ?? "workspace",
              scopeId: op.input.scopeId ?? null,
              name: op.input.name,
              category: op.input.category,
              color: op.input.color ?? "slate",
              position: op.input.position ?? 0,
              isDefault: Boolean(op.input.isDefault),
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "project.create") {
            bundle.projects.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              spaceId: op.input.spaceId,
              slug: op.input.slug ?? "proj",
              keyPrefix: op.input.keyPrefix ?? "PRJ",
              name: op.input.name,
              summary: op.input.summary ?? "",
              icon: op.input.icon ?? null,
              color: op.input.color ?? "indigo",
              status: op.input.status ?? "planned",
              leadId: null,
              descriptionDocId: op.input.descriptionDocId ?? null,
              guidanceDocId: op.input.guidanceDocId ?? null,
              startDate: null,
              targetDate: null,
              properties: op.input.properties ?? null,
              sortOrder: op.input.sortOrder ?? 0,
              version: 1,
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "project_milestone.upsert" && op.input.name) {
            bundle.projectMilestones.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              projectId: op.projectId,
              name: op.input.name,
              description: op.input.description ?? "",
              targetDate: op.input.targetDate ?? null,
              sortOrder: op.input.sortOrder ?? 0,
              completedAt: null,
              version: 1,
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "document.create") {
            bundle.documents.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              spaceId: op.input.spaceId,
              kind: op.input.kind,
              visibility: "user",
              title: op.input.title ?? "",
              icon: op.input.icon ?? null,
              docStatus: op.input.docStatus ?? null,
              slug: op.input.slug ?? "doc",
              dailyDate: op.dailyDate ?? null,
              excerpt: "",
              tags: op.input.tags ?? [],
              contentMarkdown: op.input.contentMarkdown ?? "",
              contentText: op.input.contentMarkdown ?? "",
              version: 1,
              pinned: op.input.pinned ?? false,
              unreadAgentUpdate: false,
              lastEditedByType: "human",
              trashedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "task.create") {
            taskSeq += 1;
            const taskKey = `PRJ-${taskSeq}`;
            bundle.tasks.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              spaceId: op.input.spaceId,
              projectId: op.input.projectId ?? null,
              milestoneId: op.input.milestoneId ?? null,
              parentTaskId: op.input.parentTaskId ?? null,
              treeDepth: 0,
              sequenceNumber: taskSeq,
              taskKey,
              orderKey: op.input.orderKey ?? "a0",
              title: op.input.title,
              descriptionMarkdown: op.input.descriptionMarkdown ?? "",
              descriptionText: op.input.descriptionMarkdown ?? "",
              statusId: op.input.statusId ?? asWorkflowStateId("wst_default"),
              cancelRevertStatusId: null,
              priority: op.input.priority ?? "none",
              assigneeId: null,
              delegatedBindingId: null,
              reporterId: null,
              estimate: null,
              scheduledDate: op.input.scheduledDate ?? null,
              scheduledSlot: op.input.scheduledSlot ?? null,
              scheduledStartMin: null,
              durationMin: null,
              dueDate: op.input.dueDate ?? null,
              dueTimeMin: null,
              timezone: op.input.timezone ?? "UTC",
              recurrenceRule: null,
              recurrenceMode: "schedule",
              spawnedNextTaskId: null,
              sourceKind: op.input.sourceKind ?? "native",
              trustTier: "owner_authored",
              properties: op.input.properties ?? null,
              tags: op.input.tags ?? [],
              version: 1,
              completedAt: null,
              canceledAt: null,
              trashedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
            return {
              mutationId: env.mutationId,
              status: "applied" as const,
              entityType: "task" as const,
              entityId: op.entityId,
              canonicalEntityId: op.entityId,
              assignedFields: { sequenceNumber: taskSeq, taskKey },
            };
          } else if (op.kind === "outline.batch") {
            for (const sub of op.operations) {
              if (sub.op === "create" && sub.id) {
                bundle.outlineNodes.push({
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
                });
              }
            }
          } else if (op.kind === "entity_comment.create") {
            bundle.entityComments.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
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
          } else if (op.kind === "entity_link.create") {
            bundle.entityLinks.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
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
          } else if (op.kind === "tag.attach") {
            bundle.entityTags.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              spaceId: op.spaceId ?? asSpaceId("spc_1"),
              entityType: op.targetType,
              entityId: op.targetId,
              tagKey: op.tagKey,
              createdAt: NOW,
              deletedAt: null,
            });
          } else if (op.kind === "entity_property_schema.upsert") {
            bundle.entityPropertySchemas.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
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
          } else if (op.kind === "saved_view.upsert" && op.input.name) {
            bundle.savedViews.push({
              id: op.entityId,
              workspaceId: bundle.workspace.id,
              targetEntityType: op.input.targetEntityType ?? "document",
              name: op.input.name,
              filter: op.input.filter ?? {},
              displayMode: op.input.displayMode ?? "grid",
              groupByField: null,
              visibleColumns: null,
              columnWidths: null,
              sortRules: null,
              sortOrder: 0,
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "tag.upsert_meta") {
            bundle.workspaceTags.push({
              workspaceId: bundle.workspace.id,
              tagKey: op.entityId,
              displayName: op.input.displayName ?? op.entityId,
              color: op.input.color ?? null,
              icon: op.input.icon ?? null,
              description: op.input.description ?? "",
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "preferences.patch") {
            bundle.preferences.push({
              principalKey: op.entityId,
              preferences: cloneDefaultUserPreferences(),
              updatedAt: NOW,
            });
          }

          return { mutationId: env.mutationId, status: "applied" as const };
        });
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_mig",
          serverCurrentSeq: pushedOps.length,
          results,
        });
      },
      uploadBlobChunk() {
        return Promise.reject(new Error("unexpected chunk upload"));
      },
      getOversizeEntity() {
        return Promise.reject(new Error("unexpected oversize pull"));
      },
    },
    attachments: {
      download() {
        return Promise.reject(new Error("unexpected attachment download"));
      },
      upload() {
        return Promise.reject(new Error("unexpected attachment upload"));
      },
    },
  };
}

describe("Kernel V2 desktop migration fidelity & reconciliation", () => {
  test("preserves doc.{icon,docStatus}, entity_comment polymorphic targets, embeddedEntity task refs, entity_link, entity_tag, entity_property_schema, workspace_tag, and CanonicalFilterRule spaces", async () => {
    const wsLocal = asWorkspaceId("ws_local_v2");
    const wsRemote = asWorkspaceId("ws_remote_v2");
    const spcCollide = asSpaceId("spc_collide_01abcdefghijklm");
    const wstLocal = asWorkflowStateId("wst_collide_01abcdefghijklm");
    const prjCollide = asProjectId("prj_collide_01abcdefghijklm");
    const mlsLocal = asProjectMilestoneId("mls_01abcdefghijklmnopqrst");
    const docCollide = asDocumentId("doc_clip_01abcdefghijklmnop");
    const docOutline = asDocumentId("doc_outline_01abcdefghijklm");
    const tskCollide = asTaskId("tsk_collide_01abcdefghijklm");
    const cmtDoc = asEntityCommentId("cmt_doc_01abcdefghijklmno");
    const lnkTaskDoc = asLinkId("lnk_td_01abcdefghijklmnop");
    const etgTask = asEntityTagId("etg_tsk_01abcdefghijklmno");
    const epsTask = asEntityPropertySchemaId("eps_prj_01abcdefghijklmno");
    const nodeEmbed = asOutlineNodeId("nod_embed_01abcdefghijklm");
    const viewRule = asSavedViewId("view_rule_01abcdefghijklmno");

    const space: Space = {
      id: spcCollide,
      workspaceId: wsLocal,
      parentId: null,
      slug: "research",
      name: "Research",
      sortOrder: 0,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const wfState: WorkflowStateRecord = {
      id: wstLocal,
      workspaceId: wsLocal,
      scopeType: "space",
      scopeId: spcCollide,
      name: "In Review",
      category: "started",
      color: "amber",
      position: 25,
      isDefault: false,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const project: ProjectRecord = {
      id: prjCollide,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      slug: "kernel-v2",
      keyPrefix: "KRN",
      name: "Kernel V2",
      summary: "Enterprise kernel",
      icon: "Cpu",
      color: "indigo",
      status: "in_progress",
      leadId: null,
      descriptionDocId: null,
      guidanceDocId: null,
      startDate: null,
      targetDate: null,
      properties: null,
      sortOrder: 1,
      version: 1,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const milestone: ProjectMilestoneRecord = {
      id: mlsLocal,
      workspaceId: wsLocal,
      projectId: prjCollide,
      name: "M7 Convergence",
      description: "",
      targetDate: "2026-12-20",
      sortOrder: 1,
      completedAt: null,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const clipDoc: DocumentRecord = {
      id: docCollide,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      kind: "clip",
      visibility: "user",
      title: "Architecture Source",
      slug: "architecture-source",
      icon: "📚",
      docStatus: "evergreen",
      dailyDate: null,
      excerpt: "Reference excerpt",
      tags: ["architecture"],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      contentMarkdown: "# Architecture Source",
      contentText: "Architecture Source",
    };

    const outlineDoc: DocumentRecord = {
      ...clipDoc,
      id: docOutline,
      kind: "outline",
      title: "Sprint Plan",
      slug: "sprint-plan",
      icon: "Rocket",
      docStatus: "active",
      contentMarkdown: "",
      contentText: "",
    };

    const task: TaskRecord = {
      id: tskCollide,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      projectId: prjCollide,
      milestoneId: mlsLocal,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "KRN-1",
      orderKey: "a0",
      title: "Verify bidirectional reconciliation",
      descriptionMarkdown: "Check entity counts",
      descriptionText: "Check entity counts",
      statusId: wstLocal,
      cancelRevertStatusId: null,
      priority: "p1",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: 3,
      scheduledDate: "2026-12-12",
      scheduledSlot: "morning",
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
      properties: { relatedDoc: docCollide },
      tags: ["architecture"],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const embedNode: OutlineNode = {
      id: nodeEmbed,
      documentId: docOutline,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Embedded task item",
      contentText: "Embedded task item",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      mirrorOfNodeId: null,
      embeddedEntity: { entityType: "task", entityId: tskCollide },
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };

    const docDiscussion: EntityCommentRecord = {
      id: cmtDoc,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      targetType: "document",
      targetId: docCollide,
      parentId: null,
      anchorKind: "entity",
      color: "sky",
      anchor: { nodeId: nodeEmbed },
      bodyMarkdown: "Whole-document synthesis note",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: asUserId("usr_local"),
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
    };

    const entityLink: EntityLinkRecord = {
      id: lnkTaskDoc,
      workspaceId: wsLocal,
      srcType: "task",
      srcId: tskCollide,
      srcSpaceId: spcCollide,
      dstType: "document",
      dstId: docCollide,
      dstSpaceId: spcCollide,
      dstUnresolvedKey: null,
      relationKind: "derived_from",
      anchor: { nodeId: nodeEmbed },
      reanchorStatus: "anchored",
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const taskTag: EntityTagRecord = {
      id: etgTask,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      entityType: "task",
      entityId: tskCollide,
      tagKey: "architecture",
      createdAt: NOW,
      deletedAt: null,
    };

    const propSchema: EntityPropertySchema = {
      id: epsTask,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      entityType: "task",
      scopeType: "project",
      scopeId: prjCollide,
      fields: [],
      schemaVersion: 1,
      updatedAt: NOW,
    };

    const savedView: SavedView = {
      id: viewRule,
      workspaceId: wsLocal,
      targetEntityType: "task",
      name: "Space & Project Filter View",
      filter: {
        targetEntityType: "task",
        rules: [
          { dimId: "space", operator: "is", values: [spcCollide] },
          { dimId: "project", operator: "is", values: [prjCollide] },
        ],
        taskFilter: {
          spaceId: spcCollide,
          projectId: prjCollide,
          statusId: wstLocal,
          rules: [{ dimId: "space", operator: "is_any_of", values: [spcCollide, "spc_other"] }],
        },
      },
      displayMode: "table",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const tagMeta: WorkspaceTagMeta = {
      workspaceId: wsLocal,
      tagKey: "architecture",
      displayName: "Architecture",
      color: "indigo",
      icon: "Layers",
      description: "Core system design notes",
      createdAt: NOW,
      updatedAt: NOW,
    };

    const localBundle = createMutableV2Bundle({
      workspace: {
        id: wsLocal,
        slug: "local",
        name: "Local",
        ownerUserId: asUserId("usr_local"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      spaces: [space],
      workflowStates: [wfState],
      projects: [project],
      projectMilestones: [milestone],
      documents: [clipDoc, outlineDoc],
      outlineNodes: [embedNode],
      tasks: [task],
      entityTags: [taskTag],
      entityComments: [docDiscussion],
      entityLinks: [entityLink],
      entityPropertySchemas: [propSchema],
      savedViews: [savedView],
      workspaceTags: [tagMeta],
      preferences: [
        {
          principalKey: "user:usr_local",
          preferences: cloneDefaultUserPreferences(),
          updatedAt: NOW,
        },
      ],
    });

    const remoteBundle = createMutableV2Bundle({
      workspace: {
        id: wsRemote,
        slug: "remote",
        name: "Remote",
        ownerUserId: asUserId("usr_remote"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      spaces: [{ ...space, workspaceId: wsRemote, slug: "research" }],
      projects: [{ ...project, workspaceId: wsRemote }],
      documents: [{ ...clipDoc, workspaceId: wsRemote }],
      tasks: [{ ...task, workspaceId: wsRemote }],
      entityComments: [{ ...docDiscussion, workspaceId: wsRemote }],
    });

    const pushedOps: SyncMutationOp[] = [];
    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: createTestClient(localBundle, []),
      remoteClient: createTestClient(remoteBundle, pushedOps),
    });

    const mappedSpaceId = result.idMap.get(spcCollide)!;
    const mappedProjectId = result.idMap.get(prjCollide)!;
    const mappedClipDocId = result.idMap.get(docCollide)!;
    const mappedTaskId = result.idMap.get(tskCollide)!;
    const mappedCommentId = result.idMap.get(cmtDoc)!;
    expect(mappedSpaceId).toBeDefined();
    expect(mappedSpaceId).not.toBe(spcCollide);
    expect(mappedProjectId).not.toBe(prjCollide);
    expect(mappedClipDocId).not.toBe(docCollide);
    expect(mappedTaskId).not.toBe(tskCollide);
    expect(mappedCommentId).not.toBe(cmtDoc);

    const docCreates = pushedOps.filter((op) => op.kind === "document.create");
    const clipCreate = docCreates.find((op) => op.input.kind === "clip");
    const outlineCreate = docCreates.find((op) => op.input.kind === "outline");
    expect(clipCreate?.input.icon).toBe("📚");
    expect(clipCreate?.input.docStatus).toBe("evergreen");
    expect(outlineCreate?.input.icon).toBe("Rocket");
    expect(outlineCreate?.input.docStatus).toBe("active");

    const taskCreate = pushedOps.find((op) => op.kind === "task.create");
    expect(taskCreate?.kind === "task.create").toBe(true);
    if (taskCreate?.kind === "task.create") {
      expect(taskCreate.entityId).toBe(asTaskId(mappedTaskId));
      expect(taskCreate.input.projectId).toBe(asProjectId(mappedProjectId));
      expect(taskCreate.input.milestoneId).toBe(mlsLocal);
      expect(taskCreate.input.statusId).toBe(wstLocal);
      expect(taskCreate.input.properties).toEqual({ relatedDoc: mappedClipDocId });
    }
    expect(result.assignedTaskFields[mappedTaskId]).toEqual({
      sequenceNumber: 11,
      taskKey: "PRJ-11",
    });

    const outlineBatch = pushedOps.find((op) => op.kind === "outline.batch");
    const firstCreateOp = outlineBatch?.operations[0];
    expect(firstCreateOp?.op).toBe("create");
    if (firstCreateOp?.op === "create") {
      expect(firstCreateOp.embeddedEntity).toEqual({
        entityType: "task",
        entityId: mappedTaskId,
      });
    }

    const commentCreate = pushedOps.find((op) => op.kind === "entity_comment.create");
    expect(commentCreate?.kind === "entity_comment.create").toBe(true);
    if (commentCreate?.kind === "entity_comment.create") {
      expect(commentCreate.targetType).toBe("document");
      expect(commentCreate.targetId).toBe(mappedClipDocId);
      expect(commentCreate.input.color).toBe("sky");
      expect(commentCreate.input.anchor?.nodeId).toBe(nodeEmbed);
    }

    const linkCreate = pushedOps.find((op) => op.kind === "entity_link.create");
    expect(linkCreate?.kind === "entity_link.create").toBe(true);
    if (linkCreate?.kind === "entity_link.create") {
      expect(linkCreate.input.srcType).toBe("task");
      expect(linkCreate.input.srcId).toBe(mappedTaskId);
      expect(linkCreate.input.dstType).toBe("document");
      expect(linkCreate.input.dstId).toBe(mappedClipDocId);
      expect(linkCreate.input.relationKind).toBe("derived_from");
    }

    const tagAttach = pushedOps.find((op) => op.kind === "tag.attach");
    expect(tagAttach?.kind === "tag.attach" && tagAttach.targetId).toBe(mappedTaskId);

    const viewUpsert = pushedOps.find((op) => op.kind === "saved_view.upsert");
    expect(viewUpsert?.kind === "saved_view.upsert").toBe(true);
    if (viewUpsert?.kind === "saved_view.upsert") {
      expect(viewUpsert.input.filter?.rules?.[0]?.values).toEqual([mappedSpaceId]);
      expect(viewUpsert.input.filter?.rules?.[1]?.values).toEqual([mappedProjectId]);
      expect(viewUpsert.input.filter?.taskFilter?.spaceId).toBe(asSpaceId(mappedSpaceId));
      expect(viewUpsert.input.filter?.taskFilter?.projectId).toBe(asProjectId(mappedProjectId));
      expect(viewUpsert.input.filter?.taskFilter?.statusId).toBe(wstLocal);
    }

    expect(result.migratedEntitiesByType.workspaceTags).toBe(1);
    expect(result.migratedEntitiesByType.tasks).toBe(1);
    expect(result.migratedEntitiesByType.projects).toBe(1);
    expect(result.migratedEntitiesByType.entityComments).toBe(1);
    expect(result.migratedEntitiesByType.entityLinks).toBe(1);
    expect(result.migratedEntitiesByType.entityTags).toBe(1);
    expect(result.reconciliation.verified).toBe(true);
    expect(result.reconciliation.byEntityType.task.matched).toBe(true);
    expect(result.reconciliation.byEntityType.entity_comment.matched).toBe(true);
    expect(result.reconciliation.byEntityType.entity_link.matched).toBe(true);
  });
});
