import { openEntityTypeSchema, type OpenEntityType } from "../open-objects/types.ts";
import { z } from "zod";
import {
  canonicalFilterRuleOperatorSchema,
  canonicalFilterRuleSchema,
  type CanonicalFilterRule,
} from "../filter-rules.ts";
import {
  projectIdSchema,
  spaceIdSchema,
  workflowStateIdSchema,
  type SavedViewId,
  type WorkspaceId,
} from "../ids.ts";
import {
  documentKindSchema,
  librarySortFieldSchema,
  libraryViewModeSchema,
  sortDirectionSchema,
} from "./common.ts";
import { taskPrioritySchema } from "./task.ts";
import { SAVED_VIEW_TARGETS, type SavedViewTarget } from "../domain-constants-pure.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import {
  SAVED_VIEW_BOARD_GROUPS,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASKS_GROUP_FILTERS,
  TASKS_VIEW_MODES,
  type SavedViewBoardGroup,
  type SavedViewTaskStatusFilter,
} from "../preferences-pure.ts";

export {
  SAVED_VIEW_BOARD_GROUPS,
  SAVED_VIEW_TARGETS,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  type SavedViewBoardGroup,
  type SavedViewTarget,
  type SavedViewTaskStatusFilter,
};
export const savedViewTargetSchema = z.enum(SAVED_VIEW_TARGETS.values);

export const savedViewFilterRuleOperatorSchema = canonicalFilterRuleOperatorSchema;

export const savedViewFilterRuleSchema = canonicalFilterRuleSchema;
export type SavedViewFilterRule = CanonicalFilterRule;

export const savedViewTaskFilterSchema = z.object({
  viewMode: z.enum(TASKS_VIEW_MODES.values).optional(),
  boardGroup: z.enum(SAVED_VIEW_BOARD_GROUPS.values).optional(),
  group: z.enum(TASKS_GROUP_FILTERS.values).optional(),
  status: z.enum(SAVED_VIEW_TASK_STATUS_FILTERS.values).optional(),
  statusId: workflowStateIdSchema.optional(),
  priority: taskPrioritySchema.optional(),
  projectId: projectIdSchema.optional(),
  spaceId: spaceIdSchema.optional(),
  tag: z.string().min(1).optional(),
  query: z.string().optional(),
  rules: z.array(savedViewFilterRuleSchema).max(20).optional(),
});
export type SavedViewTaskFilter = z.infer<typeof savedViewTaskFilterSchema>;

export const SAVED_VIEW_DISPLAY_MODES = /*#__PURE__*/ defineLiteralSet(["grid", "table", "board"]);
export type SavedViewDisplayMode = (typeof SAVED_VIEW_DISPLAY_MODES.values)[number];
export const savedViewDisplayModeSchema = z.enum(SAVED_VIEW_DISPLAY_MODES.values);

export const savedViewSortRuleSchema = z.object({
  field: z.string().trim().min(1).max(64),
  dir: sortDirectionSchema.default("desc"),
});
export type SavedViewSortRule = z.infer<typeof savedViewSortRuleSchema>;

export const savedViewFilterSchema = z.object({
  target: savedViewTargetSchema.optional(),
  targetEntityType: openEntityTypeSchema.optional(),
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  pinnedOnly: z.boolean().optional(),
  unreadOnly: z.boolean().optional(),
  query: z.string().optional(),
  viewMode: libraryViewModeSchema.optional(),
  sortBy: librarySortFieldSchema.optional(),
  sortDir: sortDirectionSchema.optional(),
  propertyFilter: z.record(z.string(), z.unknown()).optional(),
  rules: z.array(savedViewFilterRuleSchema).max(20).optional(),
  taskFilter: savedViewTaskFilterSchema.optional(),
});
export type SavedViewFilter = z.infer<typeof savedViewFilterSchema>;

export interface SavedView {
  readonly id: SavedViewId;
  readonly workspaceId: WorkspaceId;
  readonly targetEntityType: OpenEntityType;
  readonly name: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly filter: SavedViewFilter;
  readonly displayMode: SavedViewDisplayMode;
  readonly groupByField: string | null;
  readonly visibleColumns: readonly string[] | null;
  readonly columnWidths: Readonly<Record<string, number>> | null;
  readonly sortRules: readonly SavedViewSortRule[] | null;
  readonly sortOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const columnWidthsSchema = z.record(
  z.string().trim().min(1).max(64),
  z.number().int().min(48).max(960),
);

export const createSavedViewInputSchema = z.object({
  targetEntityType: openEntityTypeSchema.default("document"),
  name: z.string().trim().min(1).max(120),
  icon: z.string().trim().min(1).max(64).optional(),
  color: z.string().trim().min(1).max(32).optional(),
  filter: savedViewFilterSchema.default({}),
  displayMode: savedViewDisplayModeSchema.optional(),
  groupByField: z.string().trim().min(1).max(64).nullable().optional(),
  visibleColumns: z.array(z.string().trim().min(1).max(64)).max(60).nullable().optional(),
  columnWidths: columnWidthsSchema.nullable().optional(),
  sortRules: z.array(savedViewSortRuleSchema).max(5).nullable().optional(),
  sortOrder: z.number().int().default(0),
});
export type CreateSavedViewInput = z.input<typeof createSavedViewInputSchema>;
export type ParsedCreateSavedViewInput = z.infer<typeof createSavedViewInputSchema>;

export const updateSavedViewInputSchema = z.object({
  targetEntityType: openEntityTypeSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  icon: z.string().trim().min(1).max(64).nullable().optional(),
  color: z.string().trim().min(1).max(32).nullable().optional(),
  filter: savedViewFilterSchema.optional(),
  displayMode: savedViewDisplayModeSchema.optional(),
  groupByField: z.string().trim().min(1).max(64).nullable().optional(),
  visibleColumns: z.array(z.string().trim().min(1).max(64)).max(60).nullable().optional(),
  columnWidths: columnWidthsSchema.nullable().optional(),
  sortRules: z.array(savedViewSortRuleSchema).max(5).nullable().optional(),
  sortOrder: z.number().int().optional(),
});
export type UpdateSavedViewInput = z.infer<typeof updateSavedViewInputSchema>;
