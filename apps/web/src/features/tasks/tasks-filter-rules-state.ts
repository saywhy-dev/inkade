import {
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASKS_STATUS_FILTERS,
  type LegacyScalarFilterParams,
  type ProjectId,
  type SavedViewId,
  type SpaceId,
  type TaskPriority,
  type WorkflowStateId,
  FILTER_RULE_OPERATORS,
} from "@inkade/core";
import { useCallback, useMemo } from "react";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  replaceSingleCanonicalRule,
  useViewFilterController,
  type FilterRuleInput,
  type ViewFilterController,
  type ViewFilterControllerCommit,
} from "../shell/use-view-filter-controller.ts";
import type { TaskFilterState } from "./task-filters.ts";
import {
  deriveTaskRuleScalars,
  normalizeCanonicalTaskRules,
  TASK_RULE_PRIORITY,
  TASK_RULE_PROJECT,
  TASK_RULE_SPACE,
  TASK_RULE_STATUS,
  TASK_RULE_TAG,
  TASK_RULE_WORKFLOW_STATE,
  type TaskRuleScalars,
} from "./tasks-filter-rules.ts";
import type { TaskStatusFilter, TasksViewUrlState } from "./types.ts";

/** URL spelling is the persisted one (`done`), while the rule layer uses `completed`. */
const URL_STATUS_MAP: Record<TaskStatusFilter, TasksViewUrlState["status"]> = {
  open: undefined,
  completed: TASKS_STATUS_FILTERS.byKey.Done,
  all: TASKS_STATUS_FILTERS.byKey.All,
};

function fromUrlStatus(status: TasksViewUrlState["status"]): TaskStatusFilter {
  if (status === TASKS_STATUS_FILTERS.byKey.Done) return SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed;
  return status === TASKS_STATUS_FILTERS.byKey.All
    ? SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All
    : SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open;
}

function buildTaskRulesUrlPatch(commit: ViewFilterControllerCommit): Partial<TasksViewUrlState> {
  const scalars = deriveTaskRuleScalars(commit.rules);
  return {
    status: URL_STATUS_MAP[scalars.statusFilter],
    statusId: scalars.statusIdFilter ?? undefined,
    priority: scalars.priorityFilter ?? undefined,
    project: scalars.projectFilter ?? undefined,
    space: scalars.spaceFilter ?? undefined,
    tag: scalars.tagFilter || undefined,
    filter: commit.encodedFilterParam || undefined,
  };
}

export interface UseTaskFilterRulesOptions {
  readonly filterState: TaskFilterState;
  readonly activeSavedViewId: SavedViewId | null;
  readonly isUrlControlled: boolean;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
  readonly lockedProjectId?: ProjectId | undefined;
  readonly lockedSpaceId?: SpaceId | undefined;
  readonly scalarSetters: {
    readonly setStatusFilter: (next: TaskStatusFilter) => void;
    readonly setStatusIdFilter: (next: WorkflowStateId | null) => void;
    readonly setPriorityFilter: (next: TaskPriority | null) => void;
    readonly setProjectFilter: (next: ProjectId | null) => void;
    readonly setSpaceFilter: (next: SpaceId | null) => void;
    readonly setTagFilter: (updater: string | ((prev: string) => string)) => void;
  };
}

function useTaskRuleScalarSetters(params: {
  readonly controller: ViewFilterController;
  readonly scalars: TaskRuleScalars;
  readonly isUrlControlled: boolean;
  readonly scalarSetters: UseTaskFilterRulesOptions["scalarSetters"];
}) {
  const { controller, isUrlControlled, scalars, scalarSetters } = params;

  const applyScalar = useCallback(
    <T extends string>(dimId: string, localSetter: (next: T | null) => void, next: T | null): void => {
      if (!isUrlControlled) localSetter(next);
      controller.replaceRules(replaceSingleCanonicalRule(controller.rules, dimId, next), {
        syncUrl: isUrlControlled,
      });
    },
    [controller, isUrlControlled],
  );

  const setStatusIdFilter = useCallback(
    (next: WorkflowStateId | null) => applyScalar(TASK_RULE_WORKFLOW_STATE, scalarSetters.setStatusIdFilter, next),
    [applyScalar, scalarSetters],
  );
  const setPriorityFilter = useCallback(
    (next: TaskPriority | null) => applyScalar(TASK_RULE_PRIORITY, scalarSetters.setPriorityFilter, next),
    [applyScalar, scalarSetters],
  );
  const setProjectFilter = useCallback(
    (next: ProjectId | null) => applyScalar(TASK_RULE_PROJECT, scalarSetters.setProjectFilter, next),
    [applyScalar, scalarSetters],
  );
  const setSpaceFilter = useCallback(
    (next: SpaceId | null) => applyScalar(TASK_RULE_SPACE, scalarSetters.setSpaceFilter, next),
    [applyScalar, scalarSetters],
  );
  const setTagFilter = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const resolved = typeof updater === "function" ? updater(scalars.tagFilter) : updater;
      const nextTag = resolved.trim().length > 0 ? resolved.trim().replace(/^#/u, "") : null;
      if (!isUrlControlled) scalarSetters.setTagFilter(resolved);
      controller.replaceRules(replaceSingleCanonicalRule(controller.rules, TASK_RULE_TAG, nextTag), {
        syncUrl: isUrlControlled,
      });
    },
    [controller, isUrlControlled, scalarSetters, scalars.tagFilter],
  );

  return { setStatusIdFilter, setPriorityFilter, setProjectFilter, setSpaceFilter, setTagFilter };
}

function computeLegacyTaskFilterScalars({
  filterState,
  isUrlControlled,
  lockedSpaceId,
  urlState,
}: Pick<
  UseTaskFilterRulesOptions,
  "filterState" | "isUrlControlled" | "lockedSpaceId" | "urlState"
>): LegacyScalarFilterParams {
  return isUrlControlled
    ? { priority: urlState?.priority, space: lockedSpaceId ?? urlState?.space, tag: urlState?.tag }
    : {
        priority: filterState.priority ?? undefined,
        space: lockedSpaceId ?? filterState.spaceId ?? undefined,
        tag: filterState.tag || undefined,
      };
}

function computeExtraTaskSeedRules({
  filterState,
  isUrlControlled,
  lockedProjectId,
  lockedSpaceId,
  urlState,
}: Pick<
  UseTaskFilterRulesOptions,
  "filterState" | "isUrlControlled" | "lockedProjectId" | "lockedSpaceId" | "urlState"
>): readonly FilterRuleInput[] {
  const extras: FilterRuleInput[] = [];
  const status = isUrlControlled ? fromUrlStatus(urlState?.status) : filterState.status;
  if (status !== SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open) extras.push({ dimId: TASK_RULE_STATUS, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [status] });
  const statusId = isUrlControlled ? urlState?.statusId : filterState.statusId;
  if (statusId) extras.push({ dimId: TASK_RULE_WORKFLOW_STATE, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [statusId] });
  const projectId = lockedProjectId ?? (isUrlControlled ? urlState?.project : filterState.projectId);
  if (projectId) extras.push({ dimId: TASK_RULE_PROJECT, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [projectId] });
  const spaceId = lockedSpaceId ?? (isUrlControlled ? urlState?.space : undefined);
  if (spaceId) extras.push({ dimId: TASK_RULE_SPACE, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [spaceId] });
  return extras;
}

export function useTaskFilterRules({
  filterState,
  activeSavedViewId,
  isUrlControlled,
  urlState,
  onUrlStateChange,
  scalarSetters,
  lockedProjectId,
  lockedSpaceId,
}: UseTaskFilterRulesOptions) {
  const legacyScalars = useMemo<LegacyScalarFilterParams>(
    () => computeLegacyTaskFilterScalars({ filterState, isUrlControlled, lockedSpaceId, urlState }),
    [filterState, isUrlControlled, lockedSpaceId, urlState],
  );

  const extraSeedRules = useMemo<readonly FilterRuleInput[]>(
    () => computeExtraTaskSeedRules({ filterState, isUrlControlled, lockedProjectId, lockedSpaceId, urlState }),
    [filterState, isUrlControlled, lockedProjectId, lockedSpaceId, urlState],
  );

  const handleSyncUrl = useCallback(
    (commit: ViewFilterControllerCommit) => {
      if (isUrlControlled && onUrlStateChange) onUrlStateChange(buildTaskRulesUrlPatch(commit));
    },
    [isUrlControlled, onUrlStateChange],
  );

  const controller = useViewFilterController({
    isUrlControlled,
    filterParam: urlState?.filter,
    legacyScalars,
    extraSeedRules,
    seedKey: isUrlControlled ? "" : (activeSavedViewId ?? ""),
    normalize: normalizeCanonicalTaskRules,
    onSyncUrl: handleSyncUrl,
  });

  const scalars: TaskRuleScalars = useMemo(() => {
    const derived = deriveTaskRuleScalars(controller.rules);
    return {
      ...derived,
      ...(lockedProjectId ? { projectFilter: lockedProjectId } : {}),
      ...(lockedSpaceId ? { spaceFilter: lockedSpaceId } : {}),
    };
  }, [controller.rules, lockedProjectId, lockedSpaceId]);

  const resetTaskRules = useCallback(() => {
    controller.clearRules({ syncUrl: false });
  }, [controller]);

  const applySavedRuleSet = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      controller.replaceRules(next, { syncUrl: false });
    },
    [controller],
  );

  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      controller.replaceRules(next);
      if (!isUrlControlled) {
        scalarSetters.setStatusFilter(deriveTaskRuleScalars(next).statusFilter);
      }
    },
    [controller, isUrlControlled, scalarSetters],
  );

  const ruleScalarSetters = useTaskRuleScalarSetters({
    controller,
    scalars,
    isUrlControlled,
    scalarSetters,
  });

  const filterRules = useMemo(() => {
    if (!lockedProjectId && !lockedSpaceId) return controller.activeRules;
    const kept = controller.activeRules.filter(
      (rule) => rule.dimensionId !== TASK_RULE_PROJECT && rule.dimensionId !== TASK_RULE_SPACE,
    );
    return [
      ...kept,
      ...(lockedProjectId ? [{ dimensionId: TASK_RULE_PROJECT, operator: "is" as const, values: [lockedProjectId] }] : []),
      ...(lockedSpaceId ? [{ dimensionId: TASK_RULE_SPACE, operator: "is" as const, values: [lockedSpaceId] }] : []),
    ];
  }, [controller.activeRules, lockedProjectId, lockedSpaceId]);

  return {
    filterRules,
    setFilterRules,
    applySavedRuleSet,
    resetTaskRules,
    scalars,
    ...ruleScalarSetters,
    setProjectFilter: lockedProjectId ? () => undefined : ruleScalarSetters.setProjectFilter,
    setSpaceFilter: lockedSpaceId ? () => undefined : ruleScalarSetters.setSpaceFilter,
  };
}
