import { z } from "zod";
import {
  documentIdSchema,
  projectIdSchema,
  spaceIdSchema,
  type SpaceId,
} from "../ids.ts";
import { coercedBooleanSchema } from "../normalizers.ts";
import {
  documentKindSchema,
  entityTypeSchema,
  type DocumentKind,
  type OpenEntityType,
} from "./common.ts";
import {
  entityLinkRelationKindSchema,
  type EntityLinkRelationKind,
} from "./entity-link.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const WORKSPACE_GRAPH_EDGE_KINDS = /*#__PURE__*/ defineLiteralSet(["explicit", "mirror", "semantic"]);
export type WorkspaceGraphEdgeKind = (typeof WORKSPACE_GRAPH_EDGE_KINDS.values)[number];
export const workspaceGraphEdgeKindSchema = z.enum(WORKSPACE_GRAPH_EDGE_KINDS.values);

export interface WorkspaceGraphNode {
  readonly id: string;
  readonly entityType: OpenEntityType;
  readonly title: string;
  readonly slug?: string | null | undefined;
  readonly kind?: DocumentKind | null | undefined;
  readonly spaceId: SpaceId;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly degree: number;
}

export interface WorkspaceGraphEdge {
  readonly id: string;
  readonly sourceType: OpenEntityType;
  readonly source: string;
  readonly targetType: OpenEntityType;
  readonly target: string;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly kind: WorkspaceGraphEdgeKind;
  readonly weight: number;
  readonly anchorText?: string | null | undefined;
  readonly evidenceQuote?: string | null | undefined;
}

export interface WorkspaceGraph {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly edges: readonly WorkspaceGraphEdge[];
}

export const workspaceGraphQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  entityTypes: z.array(entityTypeSchema).max(20).optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().trim().min(1).optional(),
  includeSemantic: coercedBooleanSchema.optional(),
  includeIsolated: coercedBooleanSchema.optional(),
  semanticThreshold: z.coerce.number().min(0.1).max(0.99).optional(),
});
export type WorkspaceGraphQuery = z.infer<typeof workspaceGraphQuerySchema>;

export const linkDocumentTargetInputSchema = z.object({
  targetDocumentId: documentIdSchema,
  relationKind: entityLinkRelationKindSchema.optional(),
});
export type LinkDocumentTargetInput = z.infer<typeof linkDocumentTargetInputSchema>;

export const linkEntityTargetInputSchema = z.object({
  targetType: entityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  relationKind: entityLinkRelationKindSchema.default("relates_to"),
});
export type LinkEntityTargetInput = z.input<typeof linkEntityTargetInputSchema>;
