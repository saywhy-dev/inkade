import { describe, expect, test } from "bun:test";
import {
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
  asThreadBindingId,
  asWorkflowStateId,
  type SyncMutationOp,
} from "@inkade/core";
import {
  rewriteCollabOrTagOp,
  rewriteOtherRootOp,
  rewriteWorkItemOp,
  type CollabOrTagOp,
  type WorkItemOp,
} from "./alias-rewriter-ops.ts";

const aliases = new Map<string, string>([
  ["tsk_local", "tsk_canonical"],
  ["tsk_parent_local", "tsk_parent_canonical"],
  ["spc_local", "spc_canonical"],
  ["prj_local", "prj_canonical"],
  ["mls_local", "mls_canonical"],
  ["wst_local", "wst_canonical"],
  ["wst_fallback_local", "wst_fallback_canonical"],
  ["doc_local", "doc_canonical"],
  ["nod_local", "nod_canonical"],
  ["cmt_local", "cmt_canonical"],
  ["cmt_parent_local", "cmt_parent_canonical"],
  ["lnk_local", "lnk_canonical"],
  ["eatt_local", "eat_canonical"],
  ["att_local", "att_canonical"],
  ["etg_local", "etg_canonical"],
  ["bnd_local", "bnd_canonical"],
  ["obj_local", "obj_canonical"],
  ["obj_parent_local", "obj_parent_canonical"],
  ["eps_local", "eps_canonical"],
  ["view_local", "view_canonical"],
  ["tpl_local", "tpl_canonical"],
  ["tbd_local", "tbd_canonical"],
]);

function entityIdOf(op: SyncMutationOp): string {
  if (op.op === "prose.patch") return String(op.documentId);
  if ("entityId" in op) return String(op.entityId);
  return "";
}

describe("alias-rewriter-ops", () => {
  test("rewrites task, project, milestone, and workflow-state upserts with all nested aliases", () => {
    const taskOp: WorkItemOp = {
      op: "object.upsert",
      entityType: "task",
      entityId: asTaskId("tsk_local"),
      payload: {
        spaceId: asSpaceId("spc_local"),
        projectId: asProjectId("prj_local"),
        milestoneId: asProjectMilestoneId("mls_local"),
        parentTaskId: asTaskId("tsk_parent_local"),
        statusId: asWorkflowStateId("wst_local"),
        title: "Task",
      },
    };
    const task = rewriteWorkItemOp(taskOp, aliases);
    if (task.op !== "object.upsert" || task.entityType !== "task") {
      throw new Error("Expected task upsert");
    }
    expect(String(task.entityId)).toBe("tsk_canonical");
    expect(String(task.payload.spaceId)).toBe("spc_canonical");
    expect(String(task.payload.projectId)).toBe("prj_canonical");
    expect(String(task.payload.milestoneId)).toBe("mls_canonical");
    expect(String(task.payload.parentTaskId)).toBe("tsk_parent_canonical");
    expect(String(task.payload.statusId)).toBe("wst_canonical");

    const projectOp: WorkItemOp = {
      op: "object.upsert",
      entityType: "project",
      entityId: asProjectId("prj_local"),
      payload: {
        spaceId: asSpaceId("spc_local"),
        name: "Project",
        descriptionDocId: asDocumentId("doc_local"),
        guidanceDocId: asDocumentId("doc_local"),
      },
    };
    const project = rewriteWorkItemOp(projectOp, aliases);
    if (project.op !== "object.upsert" || project.entityType !== "project") {
      throw new Error("Expected project upsert");
    }
    expect(String(project.entityId)).toBe("prj_canonical");
    expect(String(project.payload.spaceId)).toBe("spc_canonical");
    expect(String(project.payload.descriptionDocId)).toBe("doc_canonical");
    expect(String(project.payload.guidanceDocId)).toBe("doc_canonical");

    const milestoneOp: WorkItemOp = {
      op: "object.upsert",
      entityType: "project_milestone",
      entityId: asProjectMilestoneId("mls_local"),
      payload: { projectId: asProjectId("prj_local"), name: "Milestone" },
    };
    const milestone = rewriteWorkItemOp(milestoneOp, aliases);
    if (milestone.op !== "object.upsert" || milestone.entityType !== "project_milestone") {
      throw new Error("Expected milestone upsert");
    }
    expect(String(milestone.entityId)).toBe("mls_canonical");
    expect(String(milestone.payload.projectId)).toBe("prj_canonical");

    const workflowOp: WorkItemOp = {
      op: "object.upsert",
      entityType: "workflow_state",
      entityId: asWorkflowStateId("wst_local"),
      payload: {
        scopeType: "space",
        scopeId: asSpaceId("spc_local"),
        name: "Started",
        category: "started",
      },
    };
    const workflow = rewriteWorkItemOp(workflowOp, aliases);
    if (workflow.op !== "object.upsert" || workflow.entityType !== "workflow_state") {
      throw new Error("Expected workflow state upsert");
    }
    expect(String(workflow.entityId)).toBe("wst_canonical");
    expect(String("scopeId" in workflow.payload ? workflow.payload.scopeId : "missing")).toBe(
      "spc_canonical",
    );

    const workflowNullScope: WorkItemOp = {
      op: "object.upsert",
      entityType: "workflow_state",
      entityId: asWorkflowStateId("wst_local"),
      payload: { scopeType: "workspace", scopeId: null, name: "Global", category: "started" },
    };
    const workflowNull = rewriteWorkItemOp(workflowNullScope, aliases);
    if (workflowNull.op !== "object.upsert" || workflowNull.entityType !== "workflow_state") {
      throw new Error("Expected workflow state upsert");
    }
    expect("scopeId" in workflowNull.payload ? workflowNull.payload.scopeId : "missing").toBeNull();
  });

  test("rewrites task/project patches and lifecycle transition params", () => {
    const taskPatch: WorkItemOp = {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_local"),
      patch: {
        spaceId: asSpaceId("spc_local"),
        projectId: asProjectId("prj_local"),
        milestoneId: asProjectMilestoneId("mls_local"),
        parentTaskId: asTaskId("tsk_parent_local"),
        statusId: asWorkflowStateId("wst_local"),
        title: "Renamed",
      },
    };
    const rewrittenTaskPatch = rewriteWorkItemOp(taskPatch, aliases);
    if (rewrittenTaskPatch.op !== "object.patch" || rewrittenTaskPatch.entityType !== "task") {
      throw new Error("Expected task patch");
    }
    expect(String(rewrittenTaskPatch.entityId)).toBe("tsk_canonical");
    expect(String(rewrittenTaskPatch.patch.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenTaskPatch.patch.projectId)).toBe("prj_canonical");
    expect(String(rewrittenTaskPatch.patch.milestoneId)).toBe("mls_canonical");
    expect(String(rewrittenTaskPatch.patch.parentTaskId)).toBe("tsk_parent_canonical");
    expect(String(rewrittenTaskPatch.patch.statusId)).toBe("wst_canonical");

    const projectPatch: WorkItemOp = {
      op: "object.patch",
      entityType: "project",
      entityId: asProjectId("prj_local"),
      patch: {
        spaceId: asSpaceId("spc_local"),
        descriptionDocId: asDocumentId("doc_local"),
        guidanceDocId: asDocumentId("doc_local"),
      },
    };
    const rewrittenProjectPatch = rewriteWorkItemOp(projectPatch, aliases);
    if (rewrittenProjectPatch.op !== "object.patch" || rewrittenProjectPatch.entityType !== "project") {
      throw new Error("Expected project patch");
    }
    expect(String(rewrittenProjectPatch.patch.descriptionDocId)).toBe("doc_canonical");
    expect(String(rewrittenProjectPatch.patch.guidanceDocId)).toBe("doc_canonical");

    const milestoneLifecycle: WorkItemOp = {
      op: "object.lifecycle",
      entityType: "project_milestone",
      entityId: asProjectMilestoneId("mls_local"),
      transition: "delete",
      transitionParams: { projectId: asProjectId("prj_local") },
    };
    const rewrittenMilestoneLifecycle = rewriteWorkItemOp(milestoneLifecycle, aliases);
    if (rewrittenMilestoneLifecycle.op !== "object.lifecycle") {
      throw new Error("Expected milestone lifecycle");
    }
    expect(String(rewrittenMilestoneLifecycle.entityId)).toBe("mls_canonical");
    expect(String(rewrittenMilestoneLifecycle.transitionParams?.projectId)).toBe("prj_canonical");

    const workflowLifecycle: WorkItemOp = {
      op: "object.lifecycle",
      entityType: "workflow_state",
      entityId: asWorkflowStateId("wst_local"),
      transition: "delete",
      transitionParams: { fallbackStateId: asWorkflowStateId("wst_fallback_local") },
    };
    const rewrittenWorkflowLifecycle = rewriteWorkItemOp(workflowLifecycle, aliases);
    if (rewrittenWorkflowLifecycle.op !== "object.lifecycle") {
      throw new Error("Expected workflow lifecycle");
    }
    expect(String(rewrittenWorkflowLifecycle.entityId)).toBe("wst_canonical");
    expect(String(rewrittenWorkflowLifecycle.transitionParams?.fallbackStateId)).toBe("wst_fallback_canonical");

    const taskLifecycle: WorkItemOp = {
      op: "object.lifecycle",
      entityType: "task",
      entityId: asTaskId("tsk_local"),
      transition: "trash",
    };
    expect(String(entityIdOf(rewriteWorkItemOp(taskLifecycle, aliases)))).toBe("tsk_canonical");
  });

  test("rewrites comment, link, tag, blob, and thread-binding relation mutations", () => {
    const commentCreate: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: asEntityCommentId("cmt_local"),
      targetType: "document",
      targetId: "doc_local",
      spaceId: asSpaceId("spc_local"),
      input: {
        targetType: "document",
        targetId: "doc_local",
        parentId: asEntityCommentId("cmt_parent_local"),
        anchorKind: "text_quote",
        color: "amber",
        anchor: { quote: "quote", nodeId: asOutlineNodeId("nod_local") },
        bodyMarkdown: "comment",
      },
    };
    const rewrittenCommentCreate = rewriteCollabOrTagOp(commentCreate, aliases);
    if (rewrittenCommentCreate.op !== "relation.mutate" || rewrittenCommentCreate.relation !== "entity_comment" || rewrittenCommentCreate.action !== "create") {
      throw new Error("Expected comment create");
    }
    expect(String(rewrittenCommentCreate.entityId)).toBe("cmt_canonical");
    expect(String(rewrittenCommentCreate.targetId)).toBe("doc_canonical");
    expect(String(rewrittenCommentCreate.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenCommentCreate.input.targetId)).toBe("doc_canonical");
    expect(String(rewrittenCommentCreate.input.parentId)).toBe("cmt_parent_canonical");
    expect(String(rewrittenCommentCreate.input.anchor?.nodeId)).toBe("nod_canonical");

    const commentUpdate: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: asEntityCommentId("cmt_local"),
      patch: { bodyMarkdown: "edited", anchor: { nodeId: asOutlineNodeId("nod_local") } },
    };
    const rewrittenCommentUpdate = rewriteCollabOrTagOp(commentUpdate, aliases);
    if (rewrittenCommentUpdate.op !== "relation.mutate" || rewrittenCommentUpdate.relation !== "entity_comment" || rewrittenCommentUpdate.action !== "update") {
      throw new Error("Expected comment update");
    }
    expect(String(rewrittenCommentUpdate.entityId)).toBe("cmt_canonical");
    expect(String(rewrittenCommentUpdate.patch.anchor?.nodeId)).toBe("nod_canonical");

    const commentDelete: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "delete",
      entityId: asEntityCommentId("cmt_local"),
    };
    expect(String(entityIdOf(rewriteCollabOrTagOp(commentDelete, aliases)))).toBe("cmt_canonical");

    const linkCreate: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: asLinkId("lnk_local"),
      input: {
        srcType: "document",
        srcId: "doc_local",
        dstType: "document",
        dstId: "doc_local",
        relationKind: "relates_to",
        anchor: { nodeId: asOutlineNodeId("nod_local") },
      },
    };
    const rewrittenLinkCreate = rewriteCollabOrTagOp(linkCreate, aliases);
    if (rewrittenLinkCreate.op !== "relation.mutate" || rewrittenLinkCreate.relation !== "entity_link" || rewrittenLinkCreate.action !== "create") {
      throw new Error("Expected link create");
    }
    expect(String(rewrittenLinkCreate.entityId)).toBe("lnk_canonical");
    expect(String(rewrittenLinkCreate.input.srcId)).toBe("doc_canonical");
    expect(String(rewrittenLinkCreate.input.dstId)).toBe("doc_canonical");
    expect(String(rewrittenLinkCreate.input.anchor?.nodeId)).toBe("nod_canonical");

    const linkCreateNullDst: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: asLinkId("lnk_local"),
      input: {
        srcType: "document",
        srcId: "doc_local",
        dstType: "document",
        dstId: null,
        dstUnresolvedKey: "missing-doc",
        relationKind: "relates_to",
      },
    };
    const rewrittenLinkNullDst = rewriteCollabOrTagOp(linkCreateNullDst, aliases);
    if (rewrittenLinkNullDst.op !== "relation.mutate" || rewrittenLinkNullDst.relation !== "entity_link" || rewrittenLinkNullDst.action !== "create") {
      throw new Error("Expected link create");
    }
    expect(rewrittenLinkNullDst.input.dstId).toBeNull();

    const linkUpdate: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: asLinkId("lnk_local"),
      patch: { dstId: "doc_local", anchor: { nodeId: asOutlineNodeId("nod_local") } },
    };
    const rewrittenLinkUpdate = rewriteCollabOrTagOp(linkUpdate, aliases);
    if (rewrittenLinkUpdate.op !== "relation.mutate" || rewrittenLinkUpdate.relation !== "entity_link" || rewrittenLinkUpdate.action !== "update") {
      throw new Error("Expected link update");
    }
    expect(String(rewrittenLinkUpdate.patch.dstId)).toBe("doc_canonical");
    expect(String(rewrittenLinkUpdate.patch.anchor?.nodeId)).toBe("nod_canonical");

    const linkDelete: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_link",
      action: "delete",
      entityId: asLinkId("lnk_local"),
    };
    expect(String(entityIdOf(rewriteCollabOrTagOp(linkDelete, aliases)))).toBe("lnk_canonical");

    const tagAttach: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "attach",
      entityId: asEntityTagId("etg_local"),
      spaceId: asSpaceId("spc_local"),
      targetType: "document",
      targetId: "doc_local",
      tagKey: "priority",
    };
    const rewrittenTagAttach = rewriteCollabOrTagOp(tagAttach, aliases);
    if (rewrittenTagAttach.op !== "relation.mutate" || rewrittenTagAttach.relation !== "entity_tag" || rewrittenTagAttach.action !== "attach") {
      throw new Error("Expected tag attach");
    }
    expect(String(rewrittenTagAttach.entityId)).toBe("etg_canonical");
    expect(String(rewrittenTagAttach.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenTagAttach.targetId)).toBe("doc_canonical");

    const blobBind: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: asEntityAttachmentId("eatt_local"),
      blobId: asAttachmentId("att_local"),
      targetType: "document",
      targetId: "doc_local",
      role: "inline",
    };
    const rewrittenBlobBind = rewriteCollabOrTagOp(blobBind, aliases);
    if (rewrittenBlobBind.op !== "relation.mutate" || rewrittenBlobBind.relation !== "object_blob" || rewrittenBlobBind.action !== "bind") {
      throw new Error("Expected blob bind");
    }
    expect(String(rewrittenBlobBind.entityId)).toBe("eat_canonical");
    expect(String(rewrittenBlobBind.blobId)).toBe("att_canonical");
    expect(String(rewrittenBlobBind.targetId)).toBe("doc_canonical");

    const threadUpsert: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: asThreadBindingId("bnd_local"),
      targetType: "document",
      targetId: "doc_local",
      spaceId: asSpaceId("spc_local"),
      input: { title: "Thread" },
    };
    const rewrittenThreadUpsert = rewriteCollabOrTagOp(threadUpsert, aliases);
    if (rewrittenThreadUpsert.op !== "relation.mutate" || rewrittenThreadUpsert.relation !== "thread_binding" || rewrittenThreadUpsert.action !== "upsert") {
      throw new Error("Expected thread upsert");
    }
    expect(String(rewrittenThreadUpsert.entityId)).toBe("bnd_canonical");
    expect(String(rewrittenThreadUpsert.targetId)).toBe("doc_canonical");
    expect(String(rewrittenThreadUpsert.spaceId)).toBe("spc_canonical");

    const threadDelete: CollabOrTagOp = {
      op: "relation.mutate",
      relation: "thread_binding",
      action: "delete",
      entityId: asThreadBindingId("bnd_local"),
      targetType: "document",
      targetId: "doc_local",
    };
    const rewrittenThreadDelete = rewriteCollabOrTagOp(threadDelete, aliases);
    if (rewrittenThreadDelete.op !== "relation.mutate" || rewrittenThreadDelete.relation !== "thread_binding" || rewrittenThreadDelete.action !== "delete") {
      throw new Error("Expected thread delete");
    }
    expect(String(rewrittenThreadDelete.entityId)).toBe("bnd_canonical");
    expect(String(rewrittenThreadDelete.targetId)).toBe("doc_canonical");
  });

  test("rewrites saved views, custom objects, property schemas, spaces, and templates", () => {
    const savedViewUpsert: SyncMutationOp = {
      op: "object.upsert",
      entityType: "saved_view",
      entityId: asSavedViewId("view_local"),
      payload: {
        name: "View",
        targetEntityType: "document",
        filter: {
          spaceId: asSpaceId("spc_local"),
          projectId: asProjectId("prj_local"),
          taskFilter: {
            spaceId: asSpaceId("spc_local"),
            projectId: asProjectId("prj_local"),
            statusId: asWorkflowStateId("wst_local"),
          },
        },
      },
    };
    const rewrittenSavedView = rewriteOtherRootOp(savedViewUpsert, aliases);
    if (rewrittenSavedView.op !== "object.upsert" || rewrittenSavedView.entityType !== "saved_view") {
      throw new Error("Expected saved view upsert");
    }
    expect(String(rewrittenSavedView.entityId)).toBe("view_canonical");
    expect(String(rewrittenSavedView.payload.filter?.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenSavedView.payload.filter?.projectId)).toBe("prj_canonical");
    expect(String(rewrittenSavedView.payload.filter?.taskFilter?.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenSavedView.payload.filter?.taskFilter?.projectId)).toBe("prj_canonical");
    expect(String(rewrittenSavedView.payload.filter?.taskFilter?.statusId)).toBe("wst_canonical");

    const savedViewLifecycle: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "saved_view",
      entityId: asSavedViewId("view_local"),
      transition: "delete",
    };
    expect(String(entityIdOf(rewriteOtherRootOp(savedViewLifecycle, aliases)))).toBe("view_canonical");

    const customUpsert: SyncMutationOp = {
      op: "object.upsert",
      entityType: "custom:asset",
      entityId: asObjectId("obj_local"),
      payload: {
        spaceId: asSpaceId("spc_local"),
        parentId: asObjectId("obj_parent_local"),
        title: "Asset",
        coverBlobId: asAttachmentId("att_local"),
      },
    };
    const rewrittenCustomUpsert = rewriteOtherRootOp(customUpsert, aliases);
    if (rewrittenCustomUpsert.op !== "object.upsert" || rewrittenCustomUpsert.entityType !== "custom:asset") {
      throw new Error("Expected custom upsert");
    }
    expect(String(rewrittenCustomUpsert.entityId)).toBe("obj_canonical");
    expect(String(rewrittenCustomUpsert.payload.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenCustomUpsert.payload.parentId)).toBe("obj_parent_canonical");
    expect(String(rewrittenCustomUpsert.payload.coverBlobId)).toBe("att_canonical");

    const customPatch: SyncMutationOp = {
      op: "object.patch",
      entityType: "custom:asset",
      entityId: asObjectId("obj_local"),
      patch: {
        spaceId: asSpaceId("spc_local"),
        parentId: asObjectId("obj_parent_local"),
        coverBlobId: asAttachmentId("att_local"),
        title: "Patched",
      },
    };
    const rewrittenCustomPatch = rewriteOtherRootOp(customPatch, aliases);
    if (rewrittenCustomPatch.op !== "object.patch" || rewrittenCustomPatch.entityType !== "custom:asset") {
      throw new Error("Expected custom patch");
    }
    expect(String(rewrittenCustomPatch.entityId)).toBe("obj_canonical");
    expect(String(rewrittenCustomPatch.patch.spaceId)).toBe("spc_canonical");
    expect(String(rewrittenCustomPatch.patch.parentId)).toBe("obj_parent_canonical");
    expect(String(rewrittenCustomPatch.patch.coverBlobId)).toBe("att_canonical");

    const customLifecycle: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "custom:asset",
      entityId: asObjectId("obj_local"),
      transition: "delete",
    };
    expect(String(entityIdOf(rewriteOtherRootOp(customLifecycle, aliases)))).toBe("obj_canonical");

    const schemaUpsert: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: asEntityPropertySchemaId("eps_local"),
      entityType: "custom:asset",
      scopeType: "space",
      scopeId: "spc_local",
      fields: [{ key: "stage", label: "Stage", type: "text" }],
    };
    const rewrittenSchemaUpsert = rewriteOtherRootOp(schemaUpsert, aliases);
    if (
      rewrittenSchemaUpsert.op !== "relation.mutate" ||
      rewrittenSchemaUpsert.relation !== "entity_property_schema" ||
      rewrittenSchemaUpsert.action !== "upsert"
    ) {
      throw new Error("Expected schema upsert");
    }
    expect(String(rewrittenSchemaUpsert.entityId)).toBe("eps_canonical");
    expect(String(rewrittenSchemaUpsert.scopeId)).toBe("spc_canonical");

    const schemaDelete: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "delete",
      entityId: asEntityPropertySchemaId("eps_local"),
    };
    expect(String(entityIdOf(rewriteOtherRootOp(schemaDelete, aliases)))).toBe("eps_canonical");

    const spaceUpsert: SyncMutationOp = {
      op: "object.upsert",
      entityType: "space",
      entityId: asSpaceId("spc_local"),
      payload: {
        name: "Space",
        parentId: asSpaceId("spc_local"),
        guidanceDocId: asDocumentId("doc_local"),
      },
    };
    const rewrittenSpaceUpsert = rewriteOtherRootOp(spaceUpsert, aliases);
    if (rewrittenSpaceUpsert.op !== "object.upsert" || rewrittenSpaceUpsert.entityType !== "space") {
      throw new Error("Expected space upsert");
    }
    expect(String(rewrittenSpaceUpsert.entityId)).toBe("spc_canonical");
    expect(String(rewrittenSpaceUpsert.payload.parentId)).toBe("spc_canonical");
    expect(String(rewrittenSpaceUpsert.payload.guidanceDocId)).toBe("doc_canonical");

    const templateLifecycle: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "document_template",
      entityId: asTemplateId("tpl_local"),
      transition: "delete",
    };
    expect(String(entityIdOf(rewriteOtherRootOp(templateLifecycle, aliases)))).toBe("tpl_canonical");

    const workspaceTag: SyncMutationOp = {
      op: "object.upsert",
      entityType: "workspace_tag",
      entityId: "tag_local",
      payload: { color: "#fff" },
    };
    expect(rewriteOtherRootOp(workspaceTag, aliases)).toEqual(workspaceTag);
  });
});
