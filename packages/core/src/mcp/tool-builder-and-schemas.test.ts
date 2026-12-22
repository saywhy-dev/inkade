import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  asBridgeSessionId,
  asEntityCommentId,
  asLinkId,
  asObjectId,
  asSpaceId,
  asThreadBindingId,
  ID_PREFIXES,
} from "../ids.ts";
import { defineToolDefinition } from "./tool-builder.ts";
import {
  COMMENTS_MCP_TOOL_DEFINITIONS,
  manageCommentStrictSchema,
} from "./tools/comments.ts";
import {
  ENTITIES_MCP_TOOL_DEFINITIONS,
  manageEntityLinkStrictSchema,
  manageObjectStrictSchema,
  manageObjectTypeStrictSchema,
} from "./tools/entities.ts";

describe("mcp/tool-builder", () => {
  test("derives readOnlyHint and default idempotentHint from mutating and respects explicit overrides", () => {
    const readTool = defineToolDefinition({
      mcpName: "read_sample",
      title: "Read Sample",
      toolset: "core",
      description: "Read",
      whenToUse: "When reading",
      requiredPermission: "read",
      actionCategory: "read",
      mutating: false,
      openWorldHint: false,
      inputShape: { id: z.string() },
      outputShape: { ok: z.boolean() },
    });
    expect(readTool.annotations.readOnlyHint).toBe(true);
    expect(readTool.annotations.idempotentHint).toBe(true);

    const writeTool = defineToolDefinition({
      mcpName: "write_sample",
      title: "Write Sample",
      toolset: "core",
      description: "Write",
      whenToUse: "When writing",
      requiredPermission: "write",
      actionCategory: "write",
      mutating: true,
      openWorldHint: false,
      inputShape: { id: z.string() },
      outputShape: { ok: z.boolean() },
    });
    expect(writeTool.annotations.readOnlyHint).toBe(false);
    expect(writeTool.annotations.idempotentHint).toBe(false);

    const explicitIdempotent = defineToolDefinition({
      mcpName: "upsert_sample",
      title: "Upsert Sample",
      toolset: "core",
      description: "Upsert",
      whenToUse: "When upserting",
      requiredPermission: "write",
      actionCategory: "write",
      mutating: true,
      idempotentHint: true,
      openWorldHint: false,
      inputShape: { id: z.string() },
      outputShape: { ok: z.boolean() },
    });
    expect(explicitIdempotent.annotations.readOnlyHint).toBe(false);
    expect(explicitIdempotent.annotations.idempotentHint).toBe(true);
  });
});

describe("mcp/tools/comments schemas", () => {
  const flatSchema = COMMENTS_MCP_TOOL_DEFINITIONS.manage_comment.inputSchema;

  test("validates create anchorKind requirements in both strict and flat schemas", () => {
    const base = { action: "create" as const, targetType: "document" as const, targetId: "doc_1" };

    expect(manageCommentStrictSchema.safeParse({ ...base, anchorKind: "text_quote" }).success).toBe(false);
    expect(flatSchema.safeParse({ ...base, anchorKind: "text_quote" }).success).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({
        ...base,
        anchorKind: "text_quote",
        anchor: { quote: "highlighted" },
      }).success,
    ).toBe(true);

    expect(manageCommentStrictSchema.safeParse({ ...base, anchorKind: "pdf_region" }).success).toBe(false);
    expect(flatSchema.safeParse({ ...base, anchorKind: "pdf_region", anchor: { page: 1 } }).success).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({
        ...base,
        anchorKind: "pdf_region",
        anchor: { page: 1, rects: [{ x: 0, y: 0, width: 1, height: 1 }] },
      }).success,
    ).toBe(true);

    expect(manageCommentStrictSchema.safeParse({ ...base, anchorKind: "entity" }).success).toBe(false);
    expect(flatSchema.safeParse({ ...base, anchorKind: "entity" }).success).toBe(false);
    expect(
      flatSchema.safeParse({
        ...base,
        anchorKind: "entity",
        bodyMarkdown: "Looks solid",
        mentionBindingId: asThreadBindingId(`${ID_PREFIXES.threadBinding}_1`),
        bridgeSessionId: asBridgeSessionId(`${ID_PREFIXES.bridgeSession}_1`),
      }).success,
    ).toBe(true);
  });

  test("validates reply, update, resolve, and delete required identifiers", () => {
    expect(manageCommentStrictSchema.safeParse({ action: "reply", bodyMarkdown: "hi" }).success).toBe(false);
    expect(flatSchema.safeParse({ action: "reply", bodyMarkdown: "hi" }).success).toBe(false);
    expect(
      manageCommentStrictSchema.safeParse({
        action: "reply",
        commentId: asEntityCommentId("cmt_1"),
        bodyMarkdown: "   ",
      }).success,
    ).toBe(false);
    expect(
      flatSchema.safeParse({
        action: "reply",
        parentId: asEntityCommentId("cmt_1"),
        bodyMarkdown: "reply text",
      }).success,
    ).toBe(true);

    for (const action of ["update", "resolve", "delete"] as const) {
      expect(flatSchema.safeParse({ action }).success).toBe(false);
      expect(flatSchema.safeParse({ action, commentId: asEntityCommentId("cmt_1") }).success).toBe(true);
    }
  });
});

describe("mcp/tools/entities schemas", () => {
  const linkFlat = ENTITIES_MCP_TOOL_DEFINITIONS.manage_entity_link.inputSchema;
  const typeFlat = ENTITIES_MCP_TOOL_DEFINITIONS.manage_object_type.inputSchema;
  const objectFlat = ENTITIES_MCP_TOOL_DEFINITIONS.manage_object.inputSchema;

  test("validates manage_entity_link action constraints in strict and flat schemas", () => {
    const createBase = {
      action: "create" as const,
      srcType: "document" as const,
      srcId: "doc_1",
      dstType: "task" as const,
    };
    expect(manageEntityLinkStrictSchema.safeParse(createBase).success).toBe(false);
    expect(linkFlat.safeParse(createBase).success).toBe(false);
    expect(linkFlat.safeParse({ action: "create", srcType: "document" }).success).toBe(false);
    expect(
      manageEntityLinkStrictSchema.safeParse({ ...createBase, dstUnresolvedKey: "target-slug" }).success,
    ).toBe(true);
    expect(linkFlat.safeParse({ action: "update" }).success).toBe(false);
    expect(linkFlat.safeParse({ action: "delete" }).success).toBe(false);
    expect(linkFlat.safeParse({ action: "delete", linkId: asLinkId("lnk_1") }).success).toBe(true);
  });

  test("validates manage_object_type and manage_object action constraints", () => {
    expect(typeFlat.safeParse({ action: "create", typeId: "custom:book" }).success).toBe(false);
    expect(
      manageObjectTypeStrictSchema.safeParse({
        action: "create",
        typeId: "custom:book",
        name: "Book",
        pluralName: "Books",
      }).success,
    ).toBe(true);
    for (const action of ["get", "update", "delete"] as const) {
      expect(typeFlat.safeParse({ action }).success).toBe(false);
      expect(typeFlat.safeParse({ action, typeId: "custom:book" }).success).toBe(true);
    }

    expect(objectFlat.safeParse({ action: "list", spaceId: asSpaceId("spc_research") }).success).toBe(true);
    expect(objectFlat.safeParse({ action: "create", typeId: "custom:book" }).success).toBe(false);
    expect(
      manageObjectStrictSchema.safeParse({
        action: "create",
        typeId: "custom:book",
        title: "Dune",
      }).success,
    ).toBe(true);
    expect(objectFlat.safeParse({ action: "get" }).success).toBe(false);
    expect(objectFlat.safeParse({ action: "get", objectId: asObjectId("obj_1") }).success).toBe(true);
  });
});
