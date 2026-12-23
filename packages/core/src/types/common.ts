import { z } from "zod";
import { DEFAULT_HOST_KIND, adeKindSchema, type AdeKind } from "../hosts.ts";
import { isValidDailyDate } from "../ids.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import {
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
  COMMENT_STATUS_FILTERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_AUTOSAVE_STATUSES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  EDITABLE_DOCUMENT_KINDS,
  HIGHLIGHT_COLORS,
  HUMAN_AGENT_ACTOR_TYPES,
  LIBRARY_SORT_FIELDS,
  LIBRARY_VIEW_MODES,
  MOBILE_CAPTURE_MORPH_MODES,
  MOBILE_TASKS_VIEW_MODES,
  PATCH_MODES,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  SEMANTIC_SEARCH_MODES,
  SORT_DIRECTIONS,
  SPACE_HUB_TABS,
  TOKEN_PERMISSIONS,
  type ActorType,
  type AdeThreadStatus,
  type CommentStatusFilter,
  type DocumentAutosaveStatus,
  type DocumentKind,
  type DocumentVisibility,
  type EditableDocumentKind,
  type EntityType,
  type HighlightColor,
  type HumanAgentActorType,
  type LibrarySortField,
  type LibraryViewMode,
  type MobileCaptureMorphMode,
  type MobileTasksViewMode,
  type QuickCaptureDestination,
  type QuickCaptureIntent,
  type SectionPatchMode,
  type SemanticSearchMode,
  type SortDirection,
  type SpaceHubTab,
  type TokenPermission,
} from "../domain-constants-pure.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import { AUDIT_PRINCIPAL_KINDS, type AuditPrincipalKind } from "./common-pure.ts";

export {
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
  AUDIT_PRINCIPAL_KINDS,
  COMMENT_STATUS_FILTERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_AUTOSAVE_STATUSES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  EDITABLE_DOCUMENT_KINDS,
  HIGHLIGHT_COLORS,
  HUMAN_AGENT_ACTOR_TYPES,
  LIBRARY_SORT_FIELDS,
  LIBRARY_VIEW_MODES,
  MOBILE_CAPTURE_MORPH_MODES,
  MOBILE_TASKS_VIEW_MODES,
  PATCH_MODES,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  SEMANTIC_SEARCH_MODES,
  SORT_DIRECTIONS,
  SPACE_HUB_TABS,
  TOKEN_PERMISSIONS,
  type ActorType,
  type AdeThreadStatus,
  type AuditPrincipalKind,
  type CommentStatusFilter,
  type DocumentAutosaveStatus,
  type DocumentKind,
  type DocumentVisibility,
  type EditableDocumentKind,
  type EntityType,
  type HighlightColor,
  type HumanAgentActorType,
  type LibrarySortField,
  type LibraryViewMode,
  type MobileCaptureMorphMode,
  type MobileTasksViewMode,
  type QuickCaptureDestination,
  type QuickCaptureIntent,
  type SectionPatchMode,
  type SemanticSearchMode,
  type SortDirection,
  type SpaceHubTab,
  type TokenPermission,
};

export { DEFAULT_HOST_KIND, adeKindSchema, type AdeKind };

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

export const documentVisibilitySchema = z.enum(DOCUMENT_VISIBILITIES.values);

export const documentKindSchema = z.enum(DOCUMENT_KINDS.values);

export const SUPPORTED_LOCALES = /*#__PURE__*/ defineLiteralSet(["zh-CN", "en-US"]);
export type SupportedLocale = (typeof SUPPORTED_LOCALES.values)[number];
export const supportedLocaleSchema = z.enum(SUPPORTED_LOCALES.values);
export const localeSchema = supportedLocaleSchema;

export const actorTypeSchema = z.enum(ACTOR_TYPES.values);

export const adeThreadStatusSchema = z.enum(ADE_THREAD_STATUSES.values);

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

export const sectionPatchModeSchema = z.enum(PATCH_MODES.values);

export const libraryViewModeSchema = z.enum(LIBRARY_VIEW_MODES.values);

export const librarySortFieldSchema = z.enum(LIBRARY_SORT_FIELDS.values);

export const sortDirectionSchema = z.enum(SORT_DIRECTIONS.values);

export const highlightColorSchema = z.enum(HIGHLIGHT_COLORS.values);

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

export const semanticSearchModeSchema = z.enum(SEMANTIC_SEARCH_MODES.values);

export const dailyDateSchema = z
  .string()
  .refine(isValidDailyDate, { message: "dailyDate must be a valid YYYY-MM-DD calendar date" });

export const isoTimestampSchema = z.iso.datetime({ offset: true });
