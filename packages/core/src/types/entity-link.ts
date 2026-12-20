import { z } from "zod";
import { outlineNodeIdSchema, type LinkId, type SpaceId, type WorkspaceId } from "../ids.ts";
import { openEntityTypeSchema, type OpenEntityType } from "../open-objects/types.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const ENTITY_LINK_RELATION_KINDS = /*#__PURE__*/ defineLiteralSet([
  "wikilink",
  "embeds",
  "derived_from",
  "blocks",
  "duplicate",
  "relates_to",
  "mirrors_block",
  "governs",
]);
export type EntityLinkRelationKind = (typeof ENTITY_LINK_RELATION_KINDS.values)[number];
export const entityLinkRelationKindSchema = z.enum(ENTITY_LINK_RELATION_KINDS.values);

export const ENTITY_LINK_REANCHOR_STATUSES = /*#__PURE__*/ defineLiteralSet(["anchored", "reanchored", "orphaned"]);
export type EntityLinkReanchorStatus = (typeof ENTITY_LINK_REANCHOR_STATUSES.values)[number];
export const entityLinkReanchorStatusSchema = z.enum(ENTITY_LINK_REANCHOR_STATUSES.values);

export const entityLinkAnchorSchema = z.object({
  anchorText: z.string().max(400).nullable().optional(),
  contextSnippet: z.string().max(1000).nullable().optional(),
  lineNumber: z.number().int().nonnegative().nullable().optional(),
  blockKey: z.string().max(200).nullable().optional(),
  nodeId: outlineNodeIdSchema.nullable().optional(),
  quote: z.string().max(4000).nullable().optional(),
});
export type EntityLinkAnchor = z.infer<typeof entityLinkAnchorSchema>;

export interface EntityLinkRecord {
  readonly id: LinkId;
  readonly workspaceId: WorkspaceId;
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: SpaceId;
  readonly dstType: OpenEntityType;
  readonly dstId: string | null;
  readonly dstSpaceId: SpaceId | null;
  readonly dstUnresolvedKey: string | null;
  readonly relationKind: EntityLinkRelationKind;
  readonly anchor: EntityLinkAnchor | null;
  readonly reanchorStatus: EntityLinkReanchorStatus;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const createEntityLinkInputSchema = z
  .object({
    srcType: openEntityTypeSchema,
    srcId: z.string().trim().min(1).max(160),
    dstType: openEntityTypeSchema,
    dstId: z.string().trim().min(1).max(160).nullable().optional(),
    dstUnresolvedKey: z.string().trim().min(1).max(300).nullable().optional(),
    relationKind: entityLinkRelationKindSchema.default("relates_to"),
    anchor: entityLinkAnchorSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.dstId && !data.dstUnresolvedKey) {
      ctx.addIssue({
        code: "custom",
        path: ["dstId"],
        message: "Either dstId or dstUnresolvedKey must be provided",
      });
    }
  });
export type CreateEntityLinkInput = z.input<typeof createEntityLinkInputSchema>;
export type ParsedCreateEntityLinkInput = z.infer<typeof createEntityLinkInputSchema>;

export const updateEntityLinkInputSchema = z.object({
  dstId: z.string().trim().min(1).max(160).nullable().optional(),
  dstUnresolvedKey: z.string().trim().min(1).max(300).nullable().optional(),
  relationKind: entityLinkRelationKindSchema.optional(),
  anchor: entityLinkAnchorSchema.nullable().optional(),
  reanchorStatus: entityLinkReanchorStatusSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type UpdateEntityLinkInput = z.infer<typeof updateEntityLinkInputSchema>;

export const listEntityLinksQuerySchema = z.object({
  srcType: openEntityTypeSchema.optional(),
  srcId: z.string().trim().min(1).max(160).optional(),
  dstType: openEntityTypeSchema.optional(),
  dstId: z.string().trim().min(1).max(160).optional(),
  relationKind: entityLinkRelationKindSchema.optional(),
  includeUnresolved: z.coerce.boolean().default(true),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type ListEntityLinksQuery = z.input<typeof listEntityLinksQuerySchema>;
export type ParsedListEntityLinksQuery = z.infer<typeof listEntityLinksQuerySchema>;
