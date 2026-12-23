import { describe, expect, test } from "bun:test";
import {
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  manageCommentStrictSchema,
  manageEntityLinkStrictSchema,
  manageObjectStrictSchema,
  manageObjectTypeStrictSchema,
  manageProjectStrictSchema,
  manageTaskStrictSchema,
  manageThreadBindingStrictSchema,
  upsertDocumentArtifactStrictSchema,
} from "./tools/index.ts";

describe("MCP action strict discriminated union schemas", () => {
  test("manage_task enforces action-specific required fields", () => {
    expect(manageTaskStrictSchema.safeParse({ action: "get", taskId: "tsk_1" }).success).toBe(true);
    expect(
      manageTaskStrictSchema.safeParse({ action: "create", spaceId: "research", title: "Ship B2" })
        .success,
    ).toBe(true);
    expect(manageTaskStrictSchema.safeParse({ action: "update", taskId: "tsk_1", title: "Next" }).success).toBe(true);
    expect(manageTaskStrictSchema.safeParse({ action: "delete", taskId: "tsk_1" }).success).toBe(true);
    expect(manageTaskStrictSchema.safeParse({ action: "complete", taskId: "tsk_1" }).success).toBe(true);
    expect(manageTaskStrictSchema.safeParse({ action: "reorder", taskId: "tsk_1", parentTaskId: null }).success).toBe(true);

    expect(manageTaskStrictSchema.safeParse({ action: "create", title: "Missing space" }).success).toBe(false);
    expect(manageTaskStrictSchema.safeParse({ action: "create", spaceId: "research" }).success).toBe(false);
    for (const action of ["get", "update", "delete", "complete", "reorder"] as const) {
      expect(manageTaskStrictSchema.safeParse({ action }).success).toBe(false);
    }
    expect(manageTaskStrictSchema.safeParse({ action: "bogus", taskId: "tsk_1" }).success).toBe(false);
  });

  test("manage_entity_link enforces action-specific required fields", () => {
    expect(manageEntityLinkStrictSchema.safeParse({ action: "list" }).success).toBe(true);
    expect(
      manageEntityLinkStrictSchema.safeParse({
        action: "create",
        srcType: "document",
        srcId: "doc_1",
        dstType: "task",
        dstId: "tsk_1",
      }).success,
    ).toBe(true);
    expect(
      manageEntityLinkStrictSchema.safeParse({
        action: "create",
        srcType: "document",
        srcId: "doc_1",
        dstType: "document",
        dstUnresolvedKey: "future-note",
      }).success,
    ).toBe(true);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "update", linkId: "lnk_1" }).success).toBe(true);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "delete", linkId: "lnk_1" }).success).toBe(true);

    expect(
      manageEntityLinkStrictSchema.safeParse({
        action: "create",
        srcType: "document",
        srcId: "doc_1",
        dstType: "task",
      }).success,
    ).toBe(false);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "create", srcType: "document" }).success).toBe(false);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "update" }).success).toBe(false);
    expect(manageEntityLinkStrictSchema.safeParse({ action: "delete" }).success).toBe(false);
  });

  test("manage_object_type and manage_object enforce action-specific required fields", () => {
    expect(manageObjectTypeStrictSchema.safeParse({ action: "list" }).success).toBe(true);
    expect(manageObjectTypeStrictSchema.safeParse({ action: "get", typeId: "custom:book" }).success).toBe(true);
    expect(
      manageObjectTypeStrictSchema.safeParse({
        action: "create",
        typeId: "custom:book",
        name: "Book",
        pluralName: "Books",
      }).success,
    ).toBe(true);
    expect(manageObjectTypeStrictSchema.safeParse({ action: "update", typeId: "custom:book", name: "Novel" }).success).toBe(true);
    expect(manageObjectTypeStrictSchema.safeParse({ action: "delete", typeId: "custom:book" }).success).toBe(true);

    expect(manageObjectTypeStrictSchema.safeParse({ action: "create", typeId: "custom:book" }).success).toBe(false);
    for (const action of ["get", "update", "delete"] as const) {
      expect(manageObjectTypeStrictSchema.safeParse({ action }).success).toBe(false);
    }

    expect(manageObjectStrictSchema.safeParse({ action: "list" }).success).toBe(true);
    expect(manageObjectStrictSchema.safeParse({ action: "create", typeId: "custom:book", title: "Dune" }).success).toBe(true);
    for (const action of ["get", "update", "trash", "restore", "hard_delete"] as const) {
      expect(manageObjectStrictSchema.safeParse({ action, objectId: "obj_1" }).success).toBe(true);
      expect(manageObjectStrictSchema.safeParse({ action }).success).toBe(false);
    }
    expect(manageObjectStrictSchema.safeParse({ action: "create", typeId: "custom:book" }).success).toBe(false);
    expect(manageObjectStrictSchema.safeParse({ action: "create", title: "Missing type" }).success).toBe(false);
  });

  test("manage_comment enforces action and anchorKind constraints", () => {
    expect(manageCommentStrictSchema.safeParse({ action: "list" }).success).toBe(true);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "create",
        targetType: "document",
        targetId: "doc_1",
        bodyMarkdown: "Body",
      }).success,
    ).toBe(true);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "create",
        targetType: "document",
        targetId: "doc_1",
        anchorKind: "text_quote",
        anchor: { quote: "Exact quote" },
      }).success,
    ).toBe(true);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "create",
        targetType: "document",
        targetId: "doc_1",
        anchorKind: "pdf_region",
        anchor: { page: 2, rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }] },
      }).success,
    ).toBe(true);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "reply",
        parentId: "cmt_1",
        bodyMarkdown: "Reply text",
      }).success,
    ).toBe(true);

    expect(
      manageCommentStrictSchema.safeParse({
        action: "create",
        targetType: "document",
        targetId: "doc_1",
        anchorKind: "text_quote",
      }).success,
    ).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "create",
        targetType: "document",
        targetId: "doc_1",
        anchorKind: "pdf_region",
        anchor: { page: 1 },
      }).success,
    ).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "create",
        targetType: "document",
        targetId: "doc_1",
      }).success,
    ).toBe(false);
    expect(manageCommentStrictSchema.safeParse({ action: "reply", commentId: "cmt_1" }).success).toBe(false);
    expect(manageCommentStrictSchema.safeParse({ action: "reply", bodyMarkdown: "No root" }).success).toBe(false);
    for (const action of ["update", "resolve", "delete"] as const) {
      expect(manageCommentStrictSchema.safeParse({ action }).success).toBe(false);
    }
  });

  test("manage_project enforces action and milestone constraints", () => {
    expect(manageProjectStrictSchema.safeParse({ action: "get", projectId: "prj_1" }).success).toBe(true);
    expect(manageProjectStrictSchema.safeParse({ action: "create", spaceId: "research", name: "Proj" }).success).toBe(true);
    expect(manageProjectStrictSchema.safeParse({ action: "update", projectId: "prj_1" }).success).toBe(true);
    expect(manageProjectStrictSchema.safeParse({ action: "archive", projectId: "prj_1" }).success).toBe(true);
    expect(
      manageProjectStrictSchema.safeParse({ action: "upsert_milestone", projectId: "prj_1", name: "M1" }).success,
    ).toBe(true);
    expect(
      manageProjectStrictSchema.safeParse({ action: "upsert_milestone", projectId: "prj_1", milestoneId: "mls_1" })
        .success,
    ).toBe(true);
    expect(manageProjectStrictSchema.safeParse({ action: "delete_milestone", milestoneId: "mls_1" }).success).toBe(true);

    expect(manageProjectStrictSchema.safeParse({ action: "create", spaceId: "research" }).success).toBe(false);
    expect(manageProjectStrictSchema.safeParse({ action: "create", name: "Proj" }).success).toBe(false);
    expect(manageProjectStrictSchema.safeParse({ action: "upsert_milestone", projectId: "prj_1" }).success).toBe(false);
    expect(manageProjectStrictSchema.safeParse({ action: "delete_milestone" }).success).toBe(false);
    for (const action of ["get", "update", "archive", "upsert_milestone"] as const) {
      expect(manageProjectStrictSchema.safeParse({ action }).success).toBe(false);
    }
  });

  test("manage_task inputSchema refineInput enforces action-specific required fields", () => {
    const schema = INKADE_TOOL_DEFINITIONS_BY_NAME.manage_task.inputSchema;

    expect(schema.safeParse({ action: "create", spaceId: "research", title: "Ship B2" }).success).toBe(true);
    const missingSpace = schema.safeParse({ action: "create", title: "Missing space" });
    expect(missingSpace.success).toBe(false);
    expect(missingSpace.error?.issues.map((i) => i.path.join("."))).toContain("spaceId");

    const missingTitle = schema.safeParse({ action: "create", spaceId: "research" });
    expect(missingTitle.success).toBe(false);
    expect(missingTitle.error?.issues.map((i) => i.path.join("."))).toContain("title");

    const missingBoth = schema.safeParse({ action: "create" });
    expect(missingBoth.success).toBe(false);
    const missingBothPaths = missingBoth.error?.issues.map((i) => i.path.join(".")) ?? [];
    expect(missingBothPaths).toContain("spaceId");
    expect(missingBothPaths).toContain("title");

    for (const action of ["get", "update", "delete", "complete", "reorder"] as const) {
      expect(schema.safeParse({ action, taskId: "tsk_1" }).success).toBe(true);
      const missingId = schema.safeParse({ action });
      expect(missingId.success).toBe(false);
      expect(missingId.error?.issues.map((i) => i.path.join("."))).toContain("taskId");
    }
  });

  test("manage_project inputSchema refineInput enforces action and milestone constraints", () => {
    const schema = INKADE_TOOL_DEFINITIONS_BY_NAME.manage_project.inputSchema;

    expect(schema.safeParse({ action: "create", spaceId: "research", name: "Proj" }).success).toBe(true);
    const missingSpace = schema.safeParse({ action: "create", name: "Proj" });
    expect(missingSpace.success).toBe(false);
    expect(missingSpace.error?.issues.map((i) => i.path.join("."))).toContain("spaceId");

    const missingName = schema.safeParse({ action: "create", spaceId: "research" });
    expect(missingName.success).toBe(false);
    expect(missingName.error?.issues.map((i) => i.path.join("."))).toContain("spaceId");

    expect(schema.safeParse({ action: "delete_milestone", milestoneId: "mls_1" }).success).toBe(true);
    const missingMilestoneId = schema.safeParse({ action: "delete_milestone" });
    expect(missingMilestoneId.success).toBe(false);
    expect(missingMilestoneId.error?.issues.map((i) => i.path.join("."))).toContain("milestoneId");

    for (const action of ["get", "update", "archive", "upsert_milestone"] as const) {
      const missingProjectId = schema.safeParse({ action });
      expect(missingProjectId.success).toBe(false);
      expect(missingProjectId.error?.issues.map((i) => i.path.join("."))).toContain("projectId");
    }
    expect(schema.safeParse({ action: "update", projectId: "prj_1" }).success).toBe(true);
    expect(schema.safeParse({ action: "upsert_milestone", projectId: "prj_1", milestoneId: "mls_1" }).success).toBe(true);
    expect(schema.safeParse({ action: "upsert_milestone", projectId: "prj_1", name: "M1" }).success).toBe(true);

    const missingNewMilestoneName = schema.safeParse({ action: "upsert_milestone", projectId: "prj_1" });
    expect(missingNewMilestoneName.success).toBe(false);
    expect(missingNewMilestoneName.error?.issues.map((i) => i.path.join("."))).toContain("name");
  });

  test("manage_thread_binding and upsert_document_artifact strict schemas reject drift", () => {
    expect(INKADE_TOOL_DEFINITIONS_BY_NAME.get_thread_binding.requiredPermission).toBe("read");
    expect(INKADE_TOOL_DEFINITIONS_BY_NAME.get_thread_binding.mutating).toBe(false);
    expect("consumeSteering" in INKADE_TOOL_DEFINITIONS_BY_NAME.get_thread_binding.inputShape).toBe(
      false,
    );
    expect(
      manageThreadBindingStrictSchema.safeParse({
        action: "consume_steering",
        bindingId: "bnd_1",
      }).success,
    ).toBe(true);
    expect(
      manageThreadBindingStrictSchema.safeParse({
        action: "consume_steering",
      }).success,
    ).toBe(false);
    expect(
      manageThreadBindingStrictSchema.safeParse({
        action: "bind",
        targetType: "document",
        targetId: "doc_1",
        externalThreadId: "ext_1",
        title: "Thread",
        activities: [
          {
            id: "act_1",
            kind: "action",
            summary: "did work",
            createdAt: "not-an-iso-timestamp",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      manageThreadBindingStrictSchema.safeParse({
        action: "update",
        bindingId: "bnd_1",
        cancelRequestedAt: "not-an-iso-timestamp",
      }).success,
    ).toBe(false);
    expect(
      upsertDocumentArtifactStrictSchema.safeParse({
        artifactId: "art_1",
      }).success,
    ).toBe(false);
    expect(
      upsertDocumentArtifactStrictSchema.safeParse({
        documentId: "doc_1",
        title: "Widget",
      }).success,
    ).toBe(false);
  });

  test("patch_document_section requires either targetPendingId or headingPath", () => {
    const schema = INKADE_TOOL_DEFINITIONS_BY_NAME.patch_document_section.inputSchema;
    expect(schema.safeParse({ documentId: "doc_1", markdown: "body" }).success).toBe(false);
    expect(
      schema.safeParse({ documentId: "doc_1", markdown: "body", targetPendingId: "pend_1" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ documentId: "doc_1", markdown: "body", headingPath: "Intro" }).success,
    ).toBe(true);
  });
});
