import { z } from "zod";
import {
  documentIdSchema,
  outlineNodeIdSchema,
  threadBindingIdSchema,
  type ApiTokenId,
  type DocumentId,
  type OutlineNodeId,
  type ThreadBindingId,
  type UserId,
} from "../ids.ts";
import { isValidOrderKey } from "../ordering.ts";
import {
  HUMAN_AGENT_ACTOR_TYPES,
  entityRefSchema,
  type EntityRef,
} from "./common.ts";

/**
 * Upper bound for a single outline node's inline Markdown. Outline nodes are rendered inline
 * (`tokenizeInlineMarkdown`), shipped in every sync payload, and re-read on every list render, so an
 * unbounded value lets one agent-created bullet turn into a multi-MB node.
 */
export const OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH = 200_000;
/** Upper bound for a single outline node's inline note Markdown. */
export const OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH = OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH;

export interface OutlineNode {
  readonly id: OutlineNodeId;
  readonly documentId: DocumentId;
  readonly parentNodeId: OutlineNodeId | null;
  readonly orderKey: string;
  readonly contentMarkdown: string;
  readonly contentText: string;
  readonly noteMarkdown?: string | undefined;
  readonly noteText?: string | undefined;
  readonly checked: boolean | null;
  readonly collapsed: boolean;
  readonly authorType: "human" | "agent";
  readonly authorId: UserId | ApiTokenId | null;
  readonly sourceBindingId: ThreadBindingId | null;
  readonly mirrorOfNodeId?: OutlineNodeId | null | undefined;
  readonly mirrorCount?: number | undefined;
  readonly rolledOverToDocId?: DocumentId | null | undefined;
  readonly embeddedEntity?: EntityRef | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface UpdateOutlineNodeResult {
  readonly node: OutlineNode;
}

export const OUTLINE_CONCURRENT_FIELDS = [
  "contentMarkdown",
  "noteMarkdown",
  "checked",
  "collapsed",
  "embeddedEntity",
  "mirrorOfNodeId",
  "rolledOverToDocId",
] as const;
export type OutlineConcurrentField = (typeof OUTLINE_CONCURRENT_FIELDS)[number];

/**
 * Per-field values observed by the client immediately before its own edit. The server compares
 * every provided field against the authoritative node inside the same transaction: a field may be
 * written only when the server still matches the baseline (or already matches the new value).
 */
export const outlineNodeBaselineFieldsSchema = z.object({
  contentMarkdown: z.string().max(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
  noteMarkdown: z.string().max(OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH).nullable().optional(),
  checked: z.boolean().nullable().optional(),
  collapsed: z.boolean().optional(),
  embeddedEntity: entityRefSchema.nullable().optional(),
  mirrorOfNodeId: z.string().trim().min(1).nullable().optional(),
  rolledOverToDocId: documentIdSchema.nullable().optional(),
});
export type OutlineNodeBaselineFields = Omit<
  z.infer<typeof outlineNodeBaselineFieldsSchema>,
  "embeddedEntity"
> & {
  readonly embeddedEntity?: EntityRef | null | undefined;
};

const outlineBaselineEnvelope = {
  baseFields: outlineNodeBaselineFieldsSchema.optional(),
  baseUpdatedAt: z.string().optional(),
  baseDeletedAt: z.string().nullable().optional(),
};

export interface OutlineBatchConflict {
  readonly documentId: DocumentId;
  readonly nodeId: OutlineNodeId;
  readonly kind: "field_diverged" | "edit_after_delete" | "delete_after_edit";
  readonly fields: readonly {
    readonly field: OutlineConcurrentField | "deletedAt";
    readonly baseValue: unknown;
    readonly serverValue: unknown;
    readonly localValue: unknown;
  }[];
  readonly baseVersion: number;
  readonly serverVersion: number;
  readonly serverUpdatedAt?: string | undefined;
  readonly serverNode: OutlineNode;
  readonly baseContentMarkdown: string;
  readonly serverContentMarkdown: string;
  readonly localContentMarkdown: string;
}

const batchOutlineNodeRefSchema = z.string().trim().min(1);
export const outlineOrderKeySchema = z
  .string()
  .min(2)
  .max(256)
  .refine(isValidOrderKey, { message: "Invalid fractional-indexing orderKey" });

export const createOutlineNodeInputSchema = z.object({
  documentId: documentIdSchema,
  parentNodeId: outlineNodeIdSchema.nullable().default(null),
  afterNodeId: outlineNodeIdSchema.nullable().optional(),
  beforeNodeId: outlineNodeIdSchema.nullable().optional(),
  orderKey: outlineOrderKeySchema.optional(),
  contentMarkdown: z.string().max(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
  noteMarkdown: z.string().max(OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH).optional(),
  checked: z.boolean().nullable().default(null),
  collapsed: z.boolean().default(false),
  authorType: z.enum(HUMAN_AGENT_ACTOR_TYPES.values).default("human"),
  authorId: z.string().min(1).nullable().optional(),
  sourceBindingId: threadBindingIdSchema.nullable().optional(),
  mirrorOfNodeId: outlineNodeIdSchema.nullable().optional(),
  embeddedEntity: entityRefSchema.nullable().optional(),
});
export type CreateOutlineNodeInput = z.input<typeof createOutlineNodeInputSchema>;
export type ParsedCreateOutlineNodeInput = z.infer<typeof createOutlineNodeInputSchema>;

export const updateOutlineNodeInputSchema = z.object({
  contentMarkdown: z.string().max(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
  noteMarkdown: z.string().max(OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH).optional(),
  checked: z.boolean().nullable().optional(),
  collapsed: z.boolean().optional(),
  sourceBindingId: threadBindingIdSchema.nullable().optional(),
  mirrorOfNodeId: outlineNodeIdSchema.nullable().optional(),
  rolledOverToDocId: documentIdSchema.nullable().optional(),
  embeddedEntity: entityRefSchema.nullable().optional(),
});
export type UpdateOutlineNodeInput = z.infer<typeof updateOutlineNodeInputSchema>;

export const moveOutlineNodeInputSchema = z.object({
  parentNodeId: outlineNodeIdSchema.nullable(),
  afterNodeId: outlineNodeIdSchema.nullable().optional(),
  beforeNodeId: outlineNodeIdSchema.nullable().optional(),
  orderKey: outlineOrderKeySchema.optional(),
});
export type MoveOutlineNodeInput = z.infer<typeof moveOutlineNodeInputSchema>;

export const outlineBatchCreateOpSchema = createOutlineNodeInputSchema
  .omit({
    documentId: true,
    parentNodeId: true,
    afterNodeId: true,
    beforeNodeId: true,
    authorType: true,
    mirrorOfNodeId: true,
  })
  .extend({
    op: z.literal("create"),
    tempId: z.string().min(1).optional(),
    documentId: documentIdSchema.optional(),
    parentNodeId: batchOutlineNodeRefSchema.nullable().default(null),
    afterNodeId: batchOutlineNodeRefSchema.nullable().optional(),
    beforeNodeId: batchOutlineNodeRefSchema.nullable().optional(),
    authorType: z.enum(HUMAN_AGENT_ACTOR_TYPES.values).optional(),
    mirrorOfNodeId: batchOutlineNodeRefSchema.nullable().optional(),
  });

export const outlineBatchUpdateOpSchema = updateOutlineNodeInputSchema
  .omit({ mirrorOfNodeId: true })
  .extend({
    op: z.literal("update"),
    nodeId: outlineNodeIdSchema,
    documentId: documentIdSchema.optional(),
    mirrorOfNodeId: batchOutlineNodeRefSchema.nullable().optional(),
    ...outlineBaselineEnvelope,
  });

export const outlineBatchMoveOpSchema = moveOutlineNodeInputSchema
  .omit({
    parentNodeId: true,
    afterNodeId: true,
    beforeNodeId: true,
  })
  .extend({
    op: z.literal("move"),
    nodeId: outlineNodeIdSchema,
    documentId: documentIdSchema.optional(),
    parentNodeId: batchOutlineNodeRefSchema.nullable(),
    afterNodeId: batchOutlineNodeRefSchema.nullable().optional(),
    beforeNodeId: batchOutlineNodeRefSchema.nullable().optional(),
  });

export const outlineBatchDeleteOpSchema = z.object({
  op: z.literal("delete"),
  nodeId: outlineNodeIdSchema,
  documentId: documentIdSchema.optional(),
  ...outlineBaselineEnvelope,
});

export const outlineBatchOperationSchema = z.discriminatedUnion("op", [
  outlineBatchCreateOpSchema,
  outlineBatchUpdateOpSchema,
  outlineBatchMoveOpSchema,
  outlineBatchDeleteOpSchema,
]);
export type OutlineBatchOperation = z.input<typeof outlineBatchOperationSchema>;
export type ParsedOutlineBatchOperation = z.infer<typeof outlineBatchOperationSchema>;

import { OUTLINE_BATCH_MAX_OPS } from "../sync/budgets.ts";

export { OUTLINE_BATCH_MAX_OPS };

export const batchOutlineNodesInputSchema = z.object({
  documentId: documentIdSchema.optional(),
  operations: z.array(outlineBatchOperationSchema).min(1).max(OUTLINE_BATCH_MAX_OPS),
});
export type BatchOutlineNodesRequestInput = z.input<typeof batchOutlineNodesInputSchema>;
export type BatchOutlineNodesInput = z.infer<typeof batchOutlineNodesInputSchema>;

export interface BatchOutlineNodesResult {
  readonly documentId: DocumentId;
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
  readonly created: readonly OutlineNode[];
  readonly updated: readonly OutlineNode[];
  readonly moved: readonly OutlineNode[];
  readonly deletedIds: readonly OutlineNodeId[];
  readonly nodes: readonly OutlineNode[];
}
