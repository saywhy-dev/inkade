import { z } from "zod";
import { DEFAULT_HOST_KIND, adeKindSchema, type AdeKind } from "../hosts.ts";
import { isValidDailyDate } from "../ids.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import {
  PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
} from "../protocol-lite.ts";
import { defineLiteralSet, defineLiteralSubset } from "../domain-literals.ts";

export { DEFAULT_HOST_KIND, adeKindSchema, type AdeKind };

export const CORE_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSet([
  ...PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values,
  ...PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values,
  "entity_property_index",
]);
export type EntityType = (typeof CORE_ENTITY_TYPES.values)[number];
export type { OpenEntityType } from "../open-objects/types.ts";
export const entityTypeSchema = z.enum(CORE_ENTITY_TYPES.values);

const openEntityTypeRefSchema = z.union([
  entityTypeSchema,
  z.string().regex(/^custom:[a-z][a-z0-9_]{0,63}$/),
]) as unknown as z.ZodType<OpenEntityType, OpenEntityType>;

export const entityRefSchema = z.object({
  entityType: openEntityTypeRefSchema,
  entityId: z.string().trim().min(1).max(160),
});
export interface EntityRef {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}

export type EntityTypePattern = EntityType | "*" | "custom:*" | `custom:${string}`;
export const entityTypePatternSchema = z.union([
  entityTypeSchema,
  z.literal("*"),
  z.literal("custom:*"),
  z.templateLiteral(["custom:", z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)]),
]);

export const DOCUMENT_VISIBILITIES = /*#__PURE__*/ defineLiteralSet(["user", "system_hidden"]);
export type DocumentVisibility = (typeof DOCUMENT_VISIBILITIES.values)[number];
export const documentVisibilitySchema = z.enum(DOCUMENT_VISIBILITIES.values);

export const DOCUMENT_KINDS = /*#__PURE__*/ defineLiteralSet(["outline", "article", "clip"]);
export type DocumentKind = (typeof DOCUMENT_KINDS.values)[number];
export const documentKindSchema = z.enum(DOCUMENT_KINDS.values);

export const SUPPORTED_LOCALES = /*#__PURE__*/ defineLiteralSet(["zh-CN", "en-US"]);
export type SupportedLocale = (typeof SUPPORTED_LOCALES.values)[number];
export const supportedLocaleSchema = z.enum(SUPPORTED_LOCALES.values);
export const localeSchema = supportedLocaleSchema;

export const ACTOR_TYPES = /*#__PURE__*/ defineLiteralSet(["human", "agent", "system"]);
export type ActorType = (typeof ACTOR_TYPES.values)[number];
export const actorTypeSchema = z.enum(ACTOR_TYPES.values);

export const HUMAN_AGENT_ACTOR_TYPES = /*#__PURE__*/ defineLiteralSubset(ACTOR_TYPES, [
  "human",
  "agent",
]);

export const ADE_THREAD_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "queued",
  "running",
  "waiting_input",
  "completed",
  "failed",
  "archived",
  "canceled",
  "expired",
]);
export type AdeThreadStatus = (typeof ADE_THREAD_STATUSES.values)[number];
export const adeThreadStatusSchema = z.enum(ADE_THREAD_STATUSES.values);

export const TOKEN_PERMISSIONS = /*#__PURE__*/ defineLiteralSet(["read", "append", "write", "admin"]);
export type TokenPermission = (typeof TOKEN_PERMISSIONS.values)[number];
export const tokenPermissionSchema = z.enum(TOKEN_PERMISSIONS.values);

export const SCOPE_ACTIONS = /*#__PURE__*/ defineLiteralSet([
  "read",
  "append",
  "write",
  "soft_delete",
  "hard_delete",
  "admin",
]);
export type ScopeAction = (typeof SCOPE_ACTIONS.values)[number];

export const PROJECT_SCOPE_RULE_MATCH_TYPES = /*#__PURE__*/ defineLiteralSet([
  "git_remote",
  "repo_name",
  "path_glob",
]);
export type ProjectScopeRuleMatchType = (typeof PROJECT_SCOPE_RULE_MATCH_TYPES.values)[number];
export const projectScopeRuleMatchTypeSchema = z.enum(PROJECT_SCOPE_RULE_MATCH_TYPES.values);

export const PATCH_MODES = /*#__PURE__*/ defineLiteralSet(["replace", "append", "prepend"]);
export type SectionPatchMode = (typeof PATCH_MODES.values)[number];
export const sectionPatchModeSchema = z.enum(PATCH_MODES.values);

export const LIBRARY_VIEW_MODES = /*#__PURE__*/ defineLiteralSet(["list", "grid", "table", "board"]);
export type LibraryViewMode = (typeof LIBRARY_VIEW_MODES.values)[number];
export const libraryViewModeSchema = z.enum(LIBRARY_VIEW_MODES.values);

export const LIBRARY_SORT_FIELDS = ["updatedAt", "createdAt", "title", "kind"] as const;
export type LibrarySortField = (typeof LIBRARY_SORT_FIELDS)[number];
export const librarySortFieldSchema = z.enum(LIBRARY_SORT_FIELDS);

export const SORT_DIRECTIONS = /*#__PURE__*/ defineLiteralSet(["asc", "desc"]);
export type SortDirection = (typeof SORT_DIRECTIONS.values)[number];
export const sortDirectionSchema = z.enum(SORT_DIRECTIONS.values);

export const HIGHLIGHT_COLORS = /*#__PURE__*/ defineLiteralSet(["amber", "emerald", "blue", "rose"]);
export type HighlightColor = (typeof HIGHLIGHT_COLORS.values)[number];
export const highlightColorSchema = z.enum(HIGHLIGHT_COLORS.values);

export const AUDIT_PRINCIPAL_KINDS = /*#__PURE__*/ defineLiteralSet(["user", "token"]);
export type AuditPrincipalKind = (typeof AUDIT_PRINCIPAL_KINDS.values)[number];
export const auditPrincipalKindSchema = z.enum(AUDIT_PRINCIPAL_KINDS.values);

export const AUDIT_TRANSPORTS = /*#__PURE__*/ defineLiteralSet(["rest", "mcp", "system"]);
export type AuditTransport = (typeof AUDIT_TRANSPORTS.values)[number];
export const auditTransportSchema = z.enum(AUDIT_TRANSPORTS.values);

export const AUDIT_DECISIONS = /*#__PURE__*/ defineLiteralSet(["allowed", "denied", "failed"]);
export type AuditDecision = (typeof AUDIT_DECISIONS.values)[number];
export const auditDecisionSchema = z.enum(AUDIT_DECISIONS.values);

export const EXECUTION_MODES = /*#__PURE__*/ defineLiteralSet(["autonomous", "sandbox_only", "read_only"]);
export type ExecutionMode = (typeof EXECUTION_MODES.values)[number];
export const executionModeSchema = z.enum(EXECUTION_MODES.values);

export const SEMANTIC_SEARCH_MODES = /*#__PURE__*/ defineLiteralSet(["hybrid", "semantic", "keyword"]);
export type SemanticSearchMode = (typeof SEMANTIC_SEARCH_MODES.values)[number];
export const semanticSearchModeSchema = z.enum(SEMANTIC_SEARCH_MODES.values);

export const dailyDateSchema = z
  .string()
  .refine(isValidDailyDate, { message: "dailyDate must be a valid YYYY-MM-DD calendar date" });

export const isoTimestampSchema = z.iso.datetime({ offset: true });
