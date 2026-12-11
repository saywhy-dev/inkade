import type {
  CanonicalFilterRule,
  LegacyScalarFilterParams,
  SavedViewId,
  SpaceId,
  TaskPriority,
  TaskSourceEngine,
} from "@inkade/core";
import { useCallback, useMemo } from "react";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  removeCanonicalFilterRule,
  toActiveFilterRules,
  toCanonicalFilterRules,
  upsertCanonicalFilterRule,
  useViewFilterController,
  type FilterRuleInput,
  type ViewFilterController,
  type ViewFilterControllerCommit,
} from "../shell/use-view-filter-controller.ts";
import type { TaskFilterState } from "./task-filters.ts";
import {
  deriveTaskRuleScalars,
  normalizeCanonicalTaskRules,
  normalizeTaskRules,
  serializeTaskFilterUrlParam,
  TASK_RULE_ENGINE,
  TASK_RULE_PRIORITY,
  TASK_RULE_SPACE,
  TASK_RULE_STATUS,
  TASK_RULE_TAG,
  type TaskRuleScalars,
} from "./tasks-filter-rules.ts";
import type { TaskStatusFilter, TasksViewUrlState } from "./types.ts";

/** URL spelling is the persisted one (`done`), while the rule layer uses `completed`. */
function toUrlStatus(status: TaskStatusFilter): TasksViewUrlState["status"] {
  if (status === "completed") return "done";
  if (status === "all") return "all";
  return undefined;
}

function fromUrlStatus(status: TasksViewUrlState["status"]): TaskStatusFilter {
  if (status === "done") return "completed";
  if (status === "all") return "all";
  return "open";
}

function buildTaskRulesUrlPatch(rules: readonly ActiveFilterRule[]): Partial<TasksViewUrlState> {
  const scalars = deriveTaskRuleScalars(rules);
  return {
    status: toUrlStatus(scalars.statusFilter),
    priority: scalars.priorityFilter ?? undefined,
    engine: scalars.sourceEngineFilter ?? undefined,
    space: scalars.spaceFilter ?? undefined,
    tag: scalars.tagFilter ? scalars.tagFilter : undefined,
    filter: serializeTaskFilterUrlParam(rules),
  };
}

function encodeTaskCanonicalParam(rules: readonly CanonicalFilterRule[]): string {
  return serializeTaskFilterUrlParam(toActiveFilterRules(rules)) ?? "";
}

export interface UseTaskFilterRulesOptions {
  readonly filterState: TaskFilterState;
  readonly activeSavedViewId: SavedViewId | null;
  readonly isUrlControlled: boolean;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
  readonly scalarSetters: {
    readonly setStatusFilter: (next: TaskStatusFilter) => void;
    readonly setPriorityFilter: (next: TaskPriority | null) => void;
    readonly setSourceEngineFilter: (next: TaskSourceEngine | null) => void;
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

  const updateScalarRule = useCallback(
    (dimId: string, value: string | null): void => {
      const nextRules = value
        ? upsertCanonicalFilterRule(controller.rules, { dimId, operator: "is", values: [value] })
        : removeCanonicalFilterRule(controller.rules, dimId);
      controller.replaceRules(nextRules, { syncUrl: isUrlControlled });
    },
    [controller, isUrlControlled],
  );

  const setPriorityFilter = useCallback(
    (next: TaskPriority | null) => {
      if (!isUrlControlled) scalarSetters.setPriorityFilter(next);
      updateScalarRule(TASK_RULE_PRIORITY, next);
    },
    [isUrlControlled, scalarSetters, updateScalarRule],
  );

  const setSourceEngineFilter = useCallback(
    (next: TaskSourceEngine | null) => {
      if (!isUrlControlled) scalarSetters.setSourceEngineFilter(next);
      updateScalarRule(TASK_RULE_ENGINE, next);
    },
    [isUrlControlled, scalarSetters, updateScalarRule],
  );

  const setSpaceFilter = useCallback(
    (next: SpaceId | null) => {
      if (!isUrlControlled) scalarSetters.setSpaceFilter(next);
      updateScalarRule(TASK_RULE_SPACE, next);
    },
    [isUrlControlled, scalarSetters, updateScalarRule],
  );

  const setTagFilter = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const resolved = typeof updater === "function" ? updater(scalars.tagFilter) : updater;
      const nextTag = resolved.trim().length > 0 ? resolved.trim().replace(/^#/u, "") : null;
      if (!isUrlControlled) scalarSetters.setTagFilter(resolved);
      updateScalarRule(TASK_RULE_TAG, nextTag);
    },
    [isUrlControlled, scalarSetters, scalars.tagFilter, updateScalarRule],
  );

  return { setPriorityFilter, setSourceEngineFilter, setSpaceFilter, setTagFilter };
}

/**
 * Canonical Tasks filter-rule layer delegating state & URL sync to `useViewFilterController`.
 * Multi-select (`is_any_of`) and exclusion (`is_not`) coexist cleanly with legacy scalars,
 * saved views, and `?filter=` with zero `sessionStorage` or ref-echo workarounds.
 */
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
        ? {
            priority: urlState?.priority,
            space: urlState?.space,
            tag: urlState?.tag,
          }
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
    if (status !== "open") {
      extras.push({ dimId: TASK_RULE_STATUS, operator: "is", values: [status] });
    }
    const engine = isUrlControlled ? urlState?.engine : filterState.sourceEngine;
    if (engine) {
      extras.push({ dimId: TASK_RULE_ENGINE, operator: "is", values: [engine] });
    }
    return extras;
  }, [
    filterState.sourceEngine,
    filterState.status,
    isUrlControlled,
    urlState?.engine,
    urlState?.status,
  ]);

  const handleSyncUrl = useCallback(
    (commit: ViewFilterControllerCommit) => {
      if (isUrlControlled && onUrlStateChange) {
        onUrlStateChange(buildTaskRulesUrlPatch(toActiveFilterRules(commit.rules)));
      }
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
    encodeParam: encodeTaskCanonicalParam,
    onSyncUrl: handleSyncUrl,
  });

  const filterRules = useMemo(() => toActiveFilterRules(controller.rules), [controller.rules]);
  const scalars: TaskRuleScalars = useMemo(() => deriveTaskRuleScalars(filterRules), [filterRules]);

  const resetTaskRules = useCallback(() => {
    controller.clearRules({ syncUrl: false });
  }, [controller]);

  const applySavedRuleSet = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      controller.replaceRules(toCanonicalFilterRules(next), { syncUrl: false });
    },
    [controller],
  );

  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      const normalized = normalizeTaskRules(next);
      controller.replaceRules(normalized);
      if (!isUrlControlled) {
        scalarSetters.setStatusFilter(deriveTaskRuleScalars(normalized).statusFilter);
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
    filterRules,
    setFilterRules,
    applySavedRuleSet,
    resetTaskRules,
    scalars,
    ...ruleScalarSetters,
  };
}
