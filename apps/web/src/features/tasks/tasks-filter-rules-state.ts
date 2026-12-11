import type {
  LegacyScalarFilterParams,
  ProjectId,
  SavedViewId,
  SpaceId,
  TaskPriority,
  WorkflowStateId,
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
  completed: "done",
  all: "all",
};

function fromUrlStatus(status: TasksViewUrlState["status"]): TaskStatusFilter {
  if (status === "done") return "completed";
  return status === "all" ? "all" : "open";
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

export function useTaskFilterRules({
  filterState,
  activeSavedViewId,
  isUrlControlled,
  urlState,
  onUrlStateChange,
  scalarSetters,
}: UseTaskFilterRulesOptions) {
  const legacyScalars = useMemo<LegacyScalarFilterParams>(
    () =>
      isUrlControlled
        ? { priority: urlState?.priority, space: urlState?.space, tag: urlState?.tag }
        : {
            priority: filterState.priority ?? undefined,
            space: filterState.spaceId ?? undefined,
            tag: filterState.tag || undefined,
          },
    [
      filterState.priority,
      filterState.spaceId,
      filterState.tag,
      isUrlControlled,
      urlState?.priority,
      urlState?.space,
      urlState?.tag,
    ],
  );

  const extraSeedRules = useMemo<readonly FilterRuleInput[]>(() => {
    const extras: FilterRuleInput[] = [];
    const status = isUrlControlled ? fromUrlStatus(urlState?.status) : filterState.status;
    if (status !== "open") extras.push({ dimId: TASK_RULE_STATUS, operator: "is", values: [status] });
    const statusId = isUrlControlled ? urlState?.statusId : filterState.statusId;
    if (statusId) extras.push({ dimId: TASK_RULE_WORKFLOW_STATE, operator: "is", values: [statusId] });
    const projectId = isUrlControlled ? urlState?.project : filterState.projectId;
    if (projectId) extras.push({ dimId: TASK_RULE_PROJECT, operator: "is", values: [projectId] });
    return extras;
  }, [
    filterState.projectId,
    filterState.status,
    filterState.statusId,
    isUrlControlled,
    urlState?.project,
    urlState?.status,
    urlState?.statusId,
  ]);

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

  const scalars: TaskRuleScalars = useMemo(
    () => deriveTaskRuleScalars(controller.rules),
    [controller.rules],
  );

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

  return {
    filterRules: controller.activeRules,
    setFilterRules,
    applySavedRuleSet,
    resetTaskRules,
    scalars,
    ...ruleScalarSetters,
  };
}
