import { z } from "zod";
import { asDocumentId, asId, type BrandedId, type DocumentId, ID_PREFIXES, type IdPrefix, isPrefixedId, isValidDailyDate } from "@inkade/core";
import {
  COMMENT_STATUS_FILTERS,
  commentColorSchema,
  dailyViewModeSchema,
  INBOX_TABS,
  librarySortBySchema,
  projectStatusSchema,
  SAVED_VIEW_BOARD_GROUPS,
  tasksGroupFilterSchema,
  tasksStatusFilterSchema,
  tasksViewModeSchema,
} from "@inkade/core";
import { taskPrioritySchema } from "@inkade/core";
import { DOCUMENT_KINDS, documentKindSchema, libraryViewModeSchema, sortDirectionSchema } from "@inkade/core";

const optionalStringParam = z
  .unknown()
  .transform((val): string | undefined => (typeof val === "string" ? val : undefined));

const optionalTrimmedString = z.unknown().transform((val): string | undefined => {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
});

const optionalBooleanParam = z.unknown().transform((val): boolean | undefined => {
  if (val === true || val === "true" || val === "1" || val === 1) return true;
  if (val === false || val === "false" || val === "0" || val === 0) return false;
  return undefined;
});

function optionalEnumParam<T extends string>(schema: z.ZodType<T>) {
  return z.unknown().transform((val): T | undefined => {
    if (typeof val !== "string") return undefined;
    const res = schema.safeParse(val);
    return res.success ? res.data : undefined;
  });
}

function optionalBrandedIdParam<P extends IdPrefix>(prefix: P) {
  return z.unknown().transform((val): BrandedId<P> | undefined => {
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim();
    if (!trimmed || !isPrefixedId(prefix, trimmed)) return undefined;
    return asId(prefix, trimmed);
  });
}

const optionalDailyDateParam = z.unknown().transform((val): string | undefined => {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return isValidDailyDate(trimmed) ? trimmed : undefined;
});

export const graphSearchSchema = z.object({
  /** Optional focus from the Library / space the user opened the graph from. */
  spaceId: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  q: optionalStringParam.optional(),
  kind: optionalEnumParam(documentKindSchema).optional(),
  tag: optionalTrimmedString.optional(),
  semantic: optionalBooleanParam.optional(),
  isolated: optionalBooleanParam.optional(),
  selectedNodeId: optionalTrimmedString.optional(),
});
export type GraphSearchParams = z.infer<typeof graphSearchSchema>;

export const projectsSearchSchema = z.object({
  q: optionalStringParam.optional(),
  space: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  status: optionalEnumParam(projectStatusSchema).optional(),
  archived: optionalBooleanParam.optional(),
});
export type ProjectsSearchParams = z.infer<typeof projectsSearchSchema>;

export const dailySearchSchema = z.object({
  nodeId: optionalBrandedIdParam(ID_PREFIXES.outlineNode).optional(),
  view: optionalEnumParam(dailyViewModeSchema).optional(),
});
export type DailySearchParams = z.infer<typeof dailySearchSchema>;

const savedViewBoardGroupSchema = z.enum(SAVED_VIEW_BOARD_GROUPS.values);

export const tasksSearchSchema = z.object({
  view: optionalEnumParam(tasksViewModeSchema).optional(),
  boardGroup: optionalEnumParam(savedViewBoardGroupSchema).optional(),
  group: optionalEnumParam(tasksGroupFilterSchema).optional(),
  status: optionalEnumParam(tasksStatusFilterSchema).optional(),
  statusId: optionalBrandedIdParam(ID_PREFIXES.workflowState).optional(),
  priority: optionalEnumParam(taskPrioritySchema).optional(),
  project: optionalBrandedIdParam(ID_PREFIXES.project).optional(),
  space: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  tag: optionalStringParam.optional(),
  q: optionalStringParam.optional(),
  filter: optionalStringParam.optional(),
  viewId: optionalBrandedIdParam(ID_PREFIXES.savedView).optional(),
  agendaDate: optionalDailyDateParam.optional(),
  taskId: optionalBrandedIdParam(ID_PREFIXES.task).optional(),
  commentId: optionalBrandedIdParam(ID_PREFIXES.entityComment).optional(),
});
export type TasksSearchParams = z.infer<typeof tasksSearchSchema>;

const projectDetailTabSchema = z.enum(["tasks", "overview"]);
export type ProjectDetailTab = z.infer<typeof projectDetailTabSchema>;

export const projectDetailSearchSchema = tasksSearchSchema.extend({
  tab: optionalEnumParam(projectDetailTabSchema).optional(),
});
export type ProjectDetailSearchParams = z.infer<typeof projectDetailSearchSchema>;

export const inboxUrlTabSchema = z.enum([...INBOX_TABS.values, "system"]);
const optionalInboxTabParam = optionalEnumParam(inboxUrlTabSchema);

export const inboxSearchSchema = z.object({
  title: optionalStringParam.optional(),
  text: optionalStringParam.optional(),
  url: optionalStringParam.optional(),
  tab: optionalInboxTabParam.optional(),
  q: optionalStringParam.optional(),
  item: optionalStringParam.optional(),
  filter: optionalTrimmedString.optional(),
  unreadOnly: optionalBooleanParam.optional(),
});
export type InboxSearchParams = z.infer<typeof inboxSearchSchema>;

const librarySurfaceSchema = z.enum(["documents", "highlights"]);
const highlightsStatusSchema = z.enum(COMMENT_STATUS_FILTERS.values);

export const librarySearchSchema = z.object({
  tag: optionalStringParam.optional(),
  filter: optionalStringParam.optional(),
  spaceId: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  kind: optionalEnumParam(documentKindSchema).optional(),
  pinnedOnly: optionalBooleanParam.optional(),
  unreadOnly: optionalBooleanParam.optional(),
  viewId: optionalBrandedIdParam(ID_PREFIXES.savedView).optional(),
  view: optionalEnumParam(libraryViewModeSchema).optional(),
  boardGroup: optionalTrimmedString.optional(),
  sort: optionalEnumParam(librarySortBySchema).optional(),
  dir: optionalEnumParam(sortDirectionSchema).optional(),
  q: optionalStringParam.optional(),
  doc: optionalBrandedIdParam(ID_PREFIXES.document).optional(),
  surface: optionalEnumParam(librarySurfaceSchema).optional(),
  hlStatus: optionalEnumParam(highlightsStatusSchema).optional(),
  hlColor: optionalEnumParam(commentColorSchema).optional(),
});
export type LibrarySearchParams = z.infer<typeof librarySearchSchema>;

export const settingsSearchSchema = z.object({
  section: optionalStringParam.optional(),
  q: optionalStringParam.optional(),
});
export type SettingsSearchParams = z.infer<typeof settingsSearchSchema>;

export const clipperPairSearchSchema = z.object({
  nonce: optionalStringParam.optional(),
  serverUrl: optionalStringParam.optional(),
});
export type ClipperPairSearchParams = z.infer<typeof clipperPairSearchSchema>;

export const quickCaptureSearchSchema = z.object({
  chromeless: optionalBooleanParam.optional(),
});
export type QuickCaptureSearchParams = z.infer<typeof quickCaptureSearchSchema>;

const optionalPositiveIntParam = z.unknown().transform((val): number | undefined => {
  if (typeof val === "number" && Number.isInteger(val) && val > 0) return val;
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    const parsed = Number.parseInt(val.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
});

export const docDetailSearchSchema = z.object({
  nodeId: optionalBrandedIdParam(ID_PREFIXES.outlineNode).optional(),
  heading: optionalStringParam.optional(),
  comment: optionalBrandedIdParam(ID_PREFIXES.entityComment).optional(),
  page: optionalPositiveIntParam.optional(),
  annotation: optionalStringParam.optional(),
  reviewDiff: optionalBooleanParam.optional(),
});
export type DocDetailSearchParams = z.infer<typeof docDetailSearchSchema>;

export const docNewSearchSchema = z.object({
  spaceId: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  kind: optionalEnumParam(z.enum([DOCUMENT_KINDS.byKey.Article, DOCUMENT_KINDS.byKey.Outline])).optional(),
  templateId: optionalBrandedIdParam(ID_PREFIXES.template).optional(),
  starterAction: optionalEnumParam(z.enum(["clip", "import"])).optional(),
  draftKey: optionalStringParam.optional(),
});
export type DocNewSearchParams = z.infer<typeof docNewSearchSchema>;

export const workspaceOverlaySearchSchema = z.object({
  peek: optionalTrimmedString.optional(),
});
export type WorkspaceOverlaySearchParams = z.infer<typeof workspaceOverlaySearchSchema>;

export const searchRedirectSchema = z.object({
  q: optionalTrimmedString.optional(),
});
export type SearchRedirectParams = z.infer<typeof searchRedirectSchema>;

/** Extend an authenticated route search schema with the shared `?peek=doc:<id>` overlay param. */
export function withWorkspaceOverlaySearch<TShape extends z.ZodRawShape>(
  schema: z.ZodObject<TShape>,
) {
  return schema.extend({
    peek: optionalTrimmedString.optional(),
  });
}

/** Preserve an existing `?peek=` overlay param across same-route search updates unless explicitly overwritten. */
export function preserveWorkspaceOverlaySearch<T extends Record<string, unknown>>(
  prev: { readonly peek?: string | undefined } | undefined,
  next: T,
): T & WorkspaceOverlaySearchParams {
  if (Object.prototype.hasOwnProperty.call(next, "peek")) {
    return next;
  }
  const peek =
    typeof prev?.peek === "string" && prev.peek.trim().length > 0 ? prev.peek.trim() : undefined;
  return peek ? { ...next, peek } : next;
}

const SIDE_PEEK_DOC_PREFIX = "doc:";

export type ParsedSidePeekParam =
  | { readonly status: "none" }
  | { readonly status: "valid"; readonly docId: DocumentId; readonly raw: string }
  | { readonly status: "malformed"; readonly raw: string };

export function formatSidePeekDocParam(docId: DocumentId): string {
  return `${SIDE_PEEK_DOC_PREFIX}${docId}`;
}

export function parseSidePeekDocParam(peek: unknown): ParsedSidePeekParam {
  if (typeof peek !== "string") return { status: "none" };
  const trimmed = peek.trim();
  if (!trimmed) return { status: "none" };
  if (!trimmed.startsWith(SIDE_PEEK_DOC_PREFIX)) {
    return { status: "malformed", raw: trimmed };
  }
  const rawDocId = trimmed.slice(SIDE_PEEK_DOC_PREFIX.length).trim();
  if (!rawDocId || /\s/.test(rawDocId)) {
    return { status: "malformed", raw: trimmed };
  }
  return {
    status: "valid",
    docId: asDocumentId(rawDocId),
    raw: trimmed,
  };
}

export function stripSidePeekFromSearch<T extends Record<string, unknown>>(
  prev: T | undefined,
): Omit<T, "peek"> {
  if (!prev || typeof prev !== "object") return {} as Omit<T, "peek">;
  const next = { ...prev } as Record<string, unknown>;
  delete next.peek;
  return next as Omit<T, "peek">;
}
