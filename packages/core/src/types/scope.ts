import { z } from "zod";
import {
  spaceIdSchema,
  type ApiTokenId,
  type ProjectRuleId,
  type SpaceId,
  type WorkspaceId,
} from "../ids.ts";
import {
  entityTypePatternSchema,
  isoTimestampSchema,
  projectScopeRuleMatchTypeSchema,
  tokenPermissionSchema,
  type EntityTypePattern,
  type ProjectScopeRuleMatchType,
  type TokenPermission,
} from "./common.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import { normalizeTagKey } from "../normalizers-pure.ts";
import { contentTrustTierSchema, type ContentTrustTier } from "./trust.ts";

export const SCOPE_GOVERNANCE_ENTITY_TYPES = ["object_type"] as const;
export type ScopeGovernanceEntityType = (typeof SCOPE_GOVERNANCE_ENTITY_TYPES)[number];
export type ScopeTargetEntityType = OpenEntityType | ScopeGovernanceEntityType;

const scopeTagAllowlistItemSchema = z
  .string()
  .trim()
  .transform(normalizeTagKey)
  .pipe(z.string().min(1).max(120));

const scopeTagAllowlistSchema = z
  .array(scopeTagAllowlistItemSchema)
  .transform((tags) => [...new Set(tags)]);

export const tokenScopeSchema = z.object({
  permission: tokenPermissionSchema,
  spaceIds: z.union([z.literal("*"), z.array(spaceIdSchema)]),
  includeDescendants: z.boolean().default(true),
  tagAllowlist: scopeTagAllowlistSchema.optional(),
  allowedEntityTypes: z.array(entityTypePatternSchema).optional(),
  allowedTrustTiers: z.array(contentTrustTierSchema).min(1).max(5).optional(),
  denyHardDelete: z.boolean().default(true),
  allowGovernanceMutation: z.boolean().optional(),
}).strict();
export type TokenScope = z.infer<typeof tokenScopeSchema>;
export type TokenScopeInput = z.input<typeof tokenScopeSchema>;

export const TOKEN_SCOPE_FIELDS = [
  "permission",
  "spaceIds",
  "includeDescendants",
  "tagAllowlist",
  "allowedEntityTypes",
  "allowedTrustTiers",
  "denyHardDelete",
  "allowGovernanceMutation",
] as const;
export type TokenScopeField = (typeof TOKEN_SCOPE_FIELDS)[number];

type _MissingTokenScopeField = Exclude<keyof TokenScope, TokenScopeField>;
type _ExtraTokenScopeField = Exclude<TokenScopeField, keyof TokenScope>;
const _assertTokenScopeFieldsExhaustive: [
  _MissingTokenScopeField,
  _ExtraTokenScopeField,
] extends [never, never]
  ? true
  : never = true;
void _assertTokenScopeFieldsExhaustive;

export interface ScopeTarget {
  readonly entityType: ScopeTargetEntityType;
  readonly entitySubtype?: string | null | undefined;
  readonly spaceId: SpaceId | null;
  readonly tags?: readonly string[] | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
}

export interface ScopeDecision {
  readonly allowed: boolean;
  readonly reason?: string | undefined;
}

export interface ScopeEffectiveSummary {
  readonly permission: TokenPermission;
  readonly allowedSpaceIds: readonly SpaceId[] | "*";
  readonly includeDescendants: boolean;
  readonly tagAllowlist: readonly string[] | null;
  readonly allowedEntityTypes: readonly EntityTypePattern[] | null;
  readonly allowedTrustTiers: readonly ContentTrustTier[] | null;
  readonly denyHardDelete: boolean;
  readonly allowGovernanceMutation?: boolean | undefined;
}

export interface ApiTokenRecord {
  readonly id: ApiTokenId;
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly scope: TokenScope;
  readonly issuerRef?: string | null | undefined;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectScopeRule {
  readonly id: ProjectRuleId;
  readonly workspaceId: WorkspaceId;
  readonly matchType: ProjectScopeRuleMatchType;
  readonly pattern: string;
  readonly writableSpaceIds: readonly SpaceId[];
  readonly readonlySpaceIds: readonly SpaceId[];
  readonly defaultInboxSpaceId?: SpaceId | undefined;
  readonly defaultResearchSpaceId?: SpaceId | undefined;
  readonly extraInstructions?: string | undefined;
  readonly priority: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const createApiTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scope: tokenScopeSchema,
  expiresAt: isoTimestampSchema.nullable().optional(),
}).strict();
export type CreateApiTokenInput = z.input<typeof createApiTokenInputSchema>;
export type ParsedCreateApiTokenInput = z.infer<typeof createApiTokenInputSchema>;

export const updateApiTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  scope: tokenScopeSchema.optional(),
  expiresAt: isoTimestampSchema.nullable().optional(),
}).strict();
export type UpdateApiTokenInput = z.input<typeof updateApiTokenInputSchema>;
export type ParsedUpdateApiTokenInput = z.infer<typeof updateApiTokenInputSchema>;

export const projectScopeRuleInputSchema = z.object({
  matchType: projectScopeRuleMatchTypeSchema,
  pattern: z.string().trim().min(1).max(500),
  writableSpaceIds: z.array(spaceIdSchema).default([]),
  readonlySpaceIds: z.array(spaceIdSchema).default([]),
  defaultInboxSpaceId: spaceIdSchema.optional(),
  defaultResearchSpaceId: spaceIdSchema.optional(),
  extraInstructions: z.string().max(4000).optional(),
  priority: z.number().int().default(0),
});
export type ProjectScopeRuleInput = z.input<typeof projectScopeRuleInputSchema>;
export type ParsedProjectScopeRuleInput = z.infer<typeof projectScopeRuleInputSchema>;
