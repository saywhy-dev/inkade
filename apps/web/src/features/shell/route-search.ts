import { z } from "zod";
import { asId, type BrandedId, ID_PREFIXES, type IdPrefix, isPrefixedId } from "@inkade/core";
import {
  commentColorSchema,
  dailyViewModeSchema,
  inboxTabSchema,
  librarySortBySchema,
  projectStatusSchema,
  tasksBoardGroupBySchema,
  tasksGroupFilterSchema,
  tasksStatusFilterSchema,
  tasksViewModeSchema,
  threadsViewModeSchema,
} from "@inkade/core";
import { taskPrioritySchema } from "@inkade/core";
import { documentKindSchema, libraryViewModeSchema, sortDirectionSchema } from "@inkade/core";

const optionalStringParam = z
  .unknown()
  .transform((val): string | undefined => (typeof val === "string" ? val : undefined));

const optionalTrimmedString = z.unknown().transform((val): string | undefined => {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
});

const optionalBooleanParam = z.unknown().transform((val): boolean | undefined => {
  if (val === true || val === "true" || val === "1") return true;
  if (val === false || val === "false" || val === "0") return false;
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

export const tasksSearchSchema = z.object({
  view: optionalEnumParam(tasksViewModeSchema).optional(),
  boardGroup: optionalEnumParam(tasksBoardGroupBySchema).optional(),
  group: optionalEnumParam(tasksGroupFilterSchema).optional(),
  status: optionalEnumParam(tasksStatusFilterSchema).optional(),
  statusId: optionalBrandedIdParam(ID_PREFIXES.workflowState).optional(),
  priority: optionalEnumParam(taskPrioritySchema).optional(),
  project: optionalBrandedIdParam(ID_PREFIXES.project).optional(),
  space: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  tag: optionalStringParam.optional(),
  q: optionalStringParam.optional(),
  filter: optionalStringParam.optional(),
  taskId: optionalBrandedIdParam(ID_PREFIXES.task).optional(),
  commentId: optionalBrandedIdParam(ID_PREFIXES.entityComment).optional(),
});
export type TasksSearchParams = z.infer<typeof tasksSearchSchema>;

const optionalInboxTabParam = optionalEnumParam(inboxTabSchema);

export const inboxSearchSchema = z.object({
  title: optionalStringParam.optional(),
  text: optionalStringParam.optional(),
  url: optionalStringParam.optional(),
  tab: optionalInboxTabParam.optional(),
  q: optionalStringParam.optional(),
  item: optionalStringParam.optional(),
  filter: optionalTrimmedString.optional(),
});
export type InboxSearchParams = z.infer<typeof inboxSearchSchema>;

const librarySurfaceSchema = z.enum(["documents", "highlights"]);
const highlightsStatusSchema = z.enum(["all", "open", "resolved"]);

export const librarySearchSchema = z.object({
  tag: optionalStringParam.optional(),
  filter: optionalStringParam.optional(),
  spaceId: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  kind: optionalEnumParam(documentKindSchema).optional(),
  pinnedOnly: optionalBooleanParam.optional(),
  unreadOnly: optionalBooleanParam.optional(),
  viewId: optionalBrandedIdParam(ID_PREFIXES.savedView).optional(),
  view: optionalEnumParam(libraryViewModeSchema).optional(),
  sort: optionalEnumParam(librarySortBySchema).optional(),
  dir: optionalEnumParam(sortDirectionSchema).optional(),
  q: optionalStringParam.optional(),
  doc: optionalBrandedIdParam(ID_PREFIXES.document).optional(),
  surface: optionalEnumParam(librarySurfaceSchema).optional(),
  hlStatus: optionalEnumParam(highlightsStatusSchema).optional(),
  hlColor: optionalEnumParam(commentColorSchema).optional(),
});
export type LibrarySearchParams = z.infer<typeof librarySearchSchema>;

const threadsAskViewSchema = z.enum(["all", "needs_me", "running", "stalled", "failed"]);

export const threadsSearchSchema = z.object({
  mode: optionalEnumParam(threadsViewModeSchema).optional(),
  host: optionalStringParam.optional(),
  q: optionalStringParam.optional(),
  selectedId: optionalBrandedIdParam(ID_PREFIXES.threadBinding).optional(),
  askView: optionalEnumParam(threadsAskViewSchema).optional(),
});
export type ThreadsSearchParams = z.infer<typeof threadsSearchSchema>;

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
});
export type DocDetailSearchParams = z.infer<typeof docDetailSearchSchema>;

export const docNewSearchSchema = z.object({
  spaceId: optionalBrandedIdParam(ID_PREFIXES.space).optional(),
  kind: optionalEnumParam(z.enum(["article", "outline"])).optional(),
  templateId: optionalBrandedIdParam(ID_PREFIXES.template).optional(),
  starterAction: optionalEnumParam(z.enum(["clip", "import"])).optional(),
  draftKey: optionalStringParam.optional(),
});
export type DocNewSearchParams = z.infer<typeof docNewSearchSchema>;
