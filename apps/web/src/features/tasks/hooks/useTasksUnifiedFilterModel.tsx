import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon, StatusDot } from "@inkade/ui";
import { CheckCircleIcon, FlagIcon, FolderKanbanIcon, HashtagIcon, LayersIcon, PulseIcon } from "@inkade/ui/icons";
import { useMemo } from "react";
import { getWorkflowStateCategoryStyle } from "../../shared/task-presenters.ts";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
} from "../../shell/UnifiedFilterBuilder.tsx";
import {
  computeTaskFilterOptionCounts,
  TASK_PRIORITY_NONE_VALUE,
  TASK_RULE_PRIORITY,
  TASK_RULE_PROJECT,
  TASK_RULE_SPACE,
  TASK_RULE_STATUS,
  TASK_RULE_TAG,
  TASK_RULE_WORKFLOW_STATE,
} from "../tasks-filter-rules.ts";
import type { TasksWorkspaceState } from "../useTasksWorkspace.ts";


function buildTaskFilterDimensions({
  optionCounts,
  state,
  t,
}: {
  readonly optionCounts: ReturnType<typeof computeTaskFilterOptionCounts>;
  readonly state: TasksWorkspaceState;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): readonly FilterDimensionDefinition[] {
  return [
      {
        id: TASK_RULE_STATUS,
        label: t("tasks.dimensionStatus"),
        icon: <CheckCircleIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: [
          { value: "open", label: t("tasks.statusOpen"), count: optionCounts.status.open },
          {
            value: "completed",
            label: t("tasks.statusCompleted"),
            count: optionCounts.status.completed,
          },
          { value: "all", label: t("tasks.statusAll"), count: optionCounts.status.all },
        ],
      },
      {
        id: TASK_RULE_WORKFLOW_STATE,
        label: t("tasks.dimensionWorkflowState"),
        icon: <PulseIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.workflowStates.map((wf) => ({
          value: wf.id,
          label: wf.name,
          count: optionCounts.statusId[wf.id] ?? 0,
          icon: <StatusDot className={getWorkflowStateCategoryStyle(wf.category).dotClass} size="sm" />,
        })),
      },
      {
        id: TASK_RULE_PRIORITY,
        label: t("common.contextPriority"),
        icon: <FlagIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: [
          { value: "p1", label: t("tasks.priorityP1"), count: optionCounts.priority.p1 },
          { value: "p2", label: t("tasks.priorityP2"), count: optionCounts.priority.p2 },
          { value: "p3", label: t("tasks.priorityP3"), count: optionCounts.priority.p3 },
          { value: "p4", label: t("tasks.priorityP4"), count: optionCounts.priority.p4 },
          {
            value: TASK_PRIORITY_NONE_VALUE,
            label: t("tasks.priorityNone"),
            count: optionCounts.priority.none,
          },
        ],
      },
      {
        id: TASK_RULE_PROJECT,
        label: t("tasks.dimensionProject"),
        icon: <FolderKanbanIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.projects
          .filter((p) => p.archivedAt === null)
          .map((p) => ({
            value: p.id,
            label: `${p.keyPrefix} · ${p.name}`,
            count: optionCounts.project[p.id] ?? 0,
          })),
      },
      {
        id: TASK_RULE_SPACE,
        label: t("library.dimensionSpace"),
        icon: <LayersIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.spaces
          .filter((space) => space.archivedAt === null)
          .map((space) => ({
            value: space.id,
            label: space.name,
            count: optionCounts.space[space.id] ?? 0,
            icon: <SpaceIcon color={space.color} icon={space.icon} size="xs" />,
          })),
      },
      {
        id: TASK_RULE_TAG,
        label: t("common.contextTags"),
        icon: <HashtagIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.availableTags.map(([tag, count]) => ({
          value: tag,
          label: `#${tag}`,
          count,
        })),
      },
    ];
}

export function useTasksUnifiedFilterModel(state: TasksWorkspaceState): {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
} {
  const { t } = useInkadeTranslation();
  const optionCounts = useMemo(
    () => computeTaskFilterOptionCounts(state.topLevelTasks),
    [state.topLevelTasks],
  );

  const dimensions = useMemo<readonly FilterDimensionDefinition[]>(
    () => buildTaskFilterDimensions({ optionCounts, state, t }),
    [optionCounts, state, t],
  );

  const visibleDimensions = useMemo(
    () =>
      dimensions.filter(
        (dimension) =>
          !(state.lockedProjectId && dimension.id === TASK_RULE_PROJECT) &&
          !(state.lockedSpaceId && dimension.id === TASK_RULE_SPACE),
      ),
    [dimensions, state.lockedProjectId, state.lockedSpaceId],
  );

  return {
    dimensions: visibleDimensions,
    rules: state.filterRules,
    onChangeRules: state.setFilterRules,
  };
}

