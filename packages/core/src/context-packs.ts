import { z } from "zod";
import { slugifyTitle } from "./markdown/ast.ts";
import { encodeUtf8 } from "./sync/utf8.ts";
import {
  projectIdSchema,
  savedViewIdSchema,
  spaceIdSchema,
  type ContextPackId,
  type LinkId,
  type SpaceId,
  type WorkspaceId,
} from "./ids.ts";
import {
  CONTENT_TRUST_TIERS,
  contentTrustTierSchema,
  entityRefSchema,
  entityTypeSchema,
  type ContentTrustTier,
  type DocumentKind,
  type EntityRef,
  type TokenScope,
} from "./types/index.ts";
import { defineLiteralSet } from "./domain-literals.ts";
import { TOKEN_PERMISSIONS } from "./domain-constants-pure.ts";
import type { TokenCountingMode } from "./token-counting.ts";

export const DEFAULT_CONTEXT_PACK_MAX_TOKENS = 12_000;
export const DEFAULT_ADHOC_CONTEXT_MAX_TOKENS = 16_000;
export const MAX_ADHOC_CONTEXT_TOKENS = 200_000;
export const MIN_ADHOC_CONTEXT_TOKENS = 100;

export const DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS = [
  CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
  CONTENT_TRUST_TIERS.byKey.AgentAuthored,
] as const;

export const contextPackSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9-_]*$/i, {
    message: "Slug must start with alphanumeric and contain only letters, digits, '-' or '_'",
  });

export const contextPackRulesSchema = z.object({
  spaceIds: z.array(spaceIdSchema).max(50).optional(),
  projectIds: z.array(projectIdSchema).max(50).optional(),
  entityTypes: z.array(entityTypeSchema).max(30).optional(),
  savedViewId: savedViewIdSchema.nullable().optional(),
  recentDays: z.number().int().min(1).max(3650).nullable().optional(),
  pinnedEntities: z.array(entityRefSchema).max(100).default([]),
  summaryOnlyEntities: z.array(entityRefSchema).max(100).default([]),
  excludedEntities: z.array(entityRefSchema).max(100).default([]),
  tags: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  includeLinkHops: z.union([z.literal(0), z.literal(1)]).default(0),
  allowedTrustTiers: z
    .array(contentTrustTierSchema)
    .max(5)
    .default([...DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS]),
  includeOpenTasks: z.boolean().default(false),
  includeRecentComments: z.boolean().default(false),
  excludeSystem: z.boolean().default(true),
});
export type ContextPackRules = z.infer<typeof contextPackRulesSchema>;
export type ContextPackRulesInput = z.input<typeof contextPackRulesSchema>;

export interface ContextPack {
  readonly id: ContextPackId;
  readonly workspaceId: WorkspaceId;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly rules: ContextPackRules;
  readonly maxTokens: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const createContextPackInputSchema = z.object({
  slug: contextPackSlugSchema.optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  rules: contextPackRulesSchema.default(() => contextPackRulesSchema.parse({})),
  maxTokens: z.number().int().min(500).max(200_000).default(DEFAULT_CONTEXT_PACK_MAX_TOKENS),
});
export type CreateContextPackInput = z.input<typeof createContextPackInputSchema>;
export type ParsedCreateContextPackInput = z.infer<typeof createContextPackInputSchema>;

export const CONTEXT_PACK_ADHOC_PROMPT_PRESETS = /*#__PURE__*/ defineLiteralSet([
  "none",
  "compare_matrix",
  "consensus_gaps",
  "deep_synthesis",
  "action_plan",
]);
export type ContextPackAdhocPromptPreset = (typeof CONTEXT_PACK_ADHOC_PROMPT_PRESETS.values)[number];

/**
 * Ephemeral export contract: never persisted as a `ContextPack`, never grants write scope,
 * and always goes through the same server-side scope/trust gates as a saved pack render.
 */
export const renderAdhocContextPackInputSchema = z.object({
  entityIds: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  documentIds: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  entityRefs: z.array(entityRefSchema).max(100).optional(),
  spaceIds: z.array(spaceIdSchema).max(50).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  projectIds: z.array(projectIdSchema).max(50).optional(),
  includeTasks: z.boolean().default(false),
  includeHighlights: z.boolean().default(false),
  maxTokens: z
    .number()
    .int()
    .transform((value) =>
      Math.min(MAX_ADHOC_CONTEXT_TOKENS, Math.max(MIN_ADHOC_CONTEXT_TOKENS, value)),
    )
    .default(DEFAULT_ADHOC_CONTEXT_MAX_TOKENS),
  promptPreset: z.enum(CONTEXT_PACK_ADHOC_PROMPT_PRESETS.values).default("none"),
});
export type RenderAdhocContextPackInput = z.input<typeof renderAdhocContextPackInputSchema>;
export type ParsedRenderAdhocContextPackInput = z.infer<typeof renderAdhocContextPackInputSchema>;

export interface AdhocContextPackScopeSummary {
  readonly spaceCount: number;
  readonly documentCount: number;
  readonly taskCount: number;
  readonly highlightCount: number;
}

export interface AdhocContextPackRender {
  readonly markdown: string;
  readonly totalTokens: number;
  readonly budgetTokens: number;
  readonly tokenCountingMode: TokenCountingMode;
  readonly truncated: boolean;
  readonly includedCount: number;
  readonly omittedCount: number;
  readonly promptPreset: ContextPackAdhocPromptPreset;
  readonly scopeSummary: AdhocContextPackScopeSummary;
}

export const updateContextPackInputSchema = z.object({
  slug: contextPackSlugSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  rules: contextPackRulesSchema.optional(),
  maxTokens: z.number().int().min(500).max(200_000).optional(),
});
export type UpdateContextPackInput = z.infer<typeof updateContextPackInputSchema>;

export interface ContextPackItem {
  readonly target: EntityRef;
  readonly title: string;
  readonly kind?: DocumentKind | null | undefined;
  readonly spaceId: SpaceId;
  readonly updatedAt: string;
  readonly pinned: boolean;
  readonly truncated: boolean;
  readonly tokens: number;
  readonly content: string;
  readonly trustTier: ContentTrustTier;
  readonly hop: 0 | 1;
  readonly viaLinkId?: LinkId | null | undefined;
}

export type ContextPackBreakdownStatus =
  | "included"
  | "summary_only"
  | "truncated"
  | "excluded"
  | "excluded_by_trust"
  | "excluded_by_scope";

export type ContextPackInclusionReason =
  | "pinned"
  | "rule"
  | "link_hop"
  | "summary_only"
  | "excluded"
  | "excluded_by_trust"
  | "excluded_by_scope"
  | "truncated_budget";

export interface ContextPackBreakdownItem {
  readonly target: EntityRef;
  readonly title: string;
  readonly kind?: DocumentKind | null | undefined;
  readonly spaceId: SpaceId;
  readonly tokens: number;
  readonly trustTier: ContentTrustTier;
  readonly hop: 0 | 1;
  readonly viaLinkId?: LinkId | null | undefined;
  readonly inclusionReason: ContextPackInclusionReason;
  readonly status: ContextPackBreakdownStatus;
}

export interface RenderedContextPack {
  readonly pack: ContextPack;
  readonly uri: string;
  readonly totalTokens: number;
  readonly budgetTokens: number;
  readonly truncated: boolean;
  readonly omittedCount: number;
  readonly truncatedCount: number;
  readonly breakdown: readonly ContextPackBreakdownItem[];
  readonly items: readonly ContextPackItem[];
  readonly renderedMarkdown: string;
}

/**
 * Checks whether a candidate entity's `trustTier` is allowed under `ContextPackRules`,
 * defaulting strictly to `DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS`.
 */
export function isContextPackTrustAllowed(
  trustTier: ContentTrustTier,
  rules: Pick<ContextPackRules, "allowedTrustTiers">,
): boolean {
  const allowlist = rules.allowedTrustTiers ?? DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS;
  return allowlist.includes(trustTier);
}

/** Canonical lookup key for `EntityRef` sets inside Context Pack assembly. */
export function formatContextPackEntityKey(target: EntityRef): string {
  return `${target.entityType}:${target.entityId}`;
}

function fnv1a32Hex(input: string): string {
  const bytes = encodeUtf8(input);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function slugifyContextPackName(name: string): string {
  const candidate = slugifyTitle(name)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  if (candidate.length >= 2 && /^[a-z0-9]/.test(candidate)) {
    return candidate.slice(0, 80);
  }
  const normalized = name.trim();
  return `pack-${fnv1a32Hex(normalized || "untitled")}`;
}

export const CONNECT_PRESET_IDS = /*#__PURE__*/ defineLiteralSet([
  "daily_partner",
  "research_assistant",
  "silent_triage",
  "readonly_oracle",
]);
export type ConnectPresetId = (typeof CONNECT_PRESET_IDS.values)[number];

export const CONNECT_BOUNDARY_BULLET_KEYS = [
  "quiet_autonomy",
  "outline_only",
  "daily_inbox_spaces",
  "deny_hard_delete",
  "scoped_space_descendants",
  "all_kinds_in_space",
  "append_only",
  "clips_and_articles",
  "read_only_oracle",
  "all_spaces_read",
  "context_packs_rag",
] as const;
export type ConnectBoundaryBulletKey = (typeof CONNECT_BOUNDARY_BULLET_KEYS)[number];

export interface ConnectPresetTemplate {
  readonly id: ConnectPresetId;
  readonly defaultTokenName: string;
  readonly defaultSpaceSlugs: readonly string[] | "*";
  readonly scopeTemplate: Omit<TokenScope, "spaceIds"> & {
    readonly spaceIds: "*" | readonly SpaceId[];
  };
  readonly requiresSpaceSelection?: boolean | undefined;
  readonly quietAutonomy: true;
  readonly boundaryBullets: readonly ConnectBoundaryBulletKey[];
}

export const CONNECT_PRESET_TEMPLATES: readonly ConnectPresetTemplate[] = [
  {
    id: CONNECT_PRESET_IDS.byKey.DailyPartner,
    defaultTokenName: "Daily & Tasks Partner",
    defaultSpaceSlugs: ["daily", "inbox"],
    scopeTemplate: {
      permission: TOKEN_PERMISSIONS.byKey.Write,
      spaceIds: [],
      includeDescendants: true,
      allowedEntityTypes: ["document", "outline_node", "task"],
      denyHardDelete: true,
    },
    requiresSpaceSelection: true,
    quietAutonomy: true,
    boundaryBullets: [
      "quiet_autonomy",
      "outline_only",
      "daily_inbox_spaces",
      "deny_hard_delete",
    ],
  },
  {
    id: CONNECT_PRESET_IDS.byKey.ResearchAssistant,
    defaultTokenName: "Space Research Assistant",
    defaultSpaceSlugs: ["research"],
    scopeTemplate: {
      permission: TOKEN_PERMISSIONS.byKey.Write,
      spaceIds: [],
      includeDescendants: true,
      denyHardDelete: true,
    },
    requiresSpaceSelection: true,
    quietAutonomy: true,
    boundaryBullets: [
      "quiet_autonomy",
      "scoped_space_descendants",
      "all_kinds_in_space",
      "deny_hard_delete",
    ],
  },
  {
    id: CONNECT_PRESET_IDS.byKey.SilentTriage,
    defaultTokenName: "Silent Inbox & Tag Triage",
    defaultSpaceSlugs: ["inbox"],
    scopeTemplate: {
      permission: TOKEN_PERMISSIONS.byKey.Append,
      spaceIds: [],
      includeDescendants: true,
      allowedEntityTypes: ["document", "entity_tag", "entity_comment"],
      denyHardDelete: true,
    },
    requiresSpaceSelection: true,
    quietAutonomy: true,
    boundaryBullets: [
      "quiet_autonomy",
      "append_only",
      "clips_and_articles",
      "deny_hard_delete",
    ],
  },
  {
    id: CONNECT_PRESET_IDS.byKey.ReadonlyOracle,
    defaultTokenName: "Read-Only Workspace Oracle",
    defaultSpaceSlugs: "*",
    scopeTemplate: {
      permission: TOKEN_PERMISSIONS.byKey.Read,
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    quietAutonomy: true,
    boundaryBullets: [
      "read_only_oracle",
      "all_spaces_read",
      "context_packs_rag",
      "deny_hard_delete",
    ],
  },
];
