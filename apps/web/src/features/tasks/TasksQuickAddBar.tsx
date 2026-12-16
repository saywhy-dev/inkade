import {
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Card,
  OptionalSelect,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  TASK_COMPOSER_SELECT_SIZE,
  type TaskComposerSubmitPayload,
} from "./composer/useTaskComposerState.ts";
import { TaskComposer } from "./composer/TaskComposer.tsx";
import {
  filterProjectsForSpace,
  resolveProjectSelectionAfterSpaceChange,
  resolveSpaceAfterProjectSelection,
} from "./tasks-quick-add-scope.ts";
import type { QuickAddPreset } from "./types.ts";

export interface TasksQuickAddBarProps {
  readonly referenceDate: string;
  readonly inputRef: React.MutableRefObject<HTMLInputElement | null>;
  readonly isPending: boolean;
  readonly onPresetChange: (preset: QuickAddPreset) => void;
  readonly onSubmit: (payload: TaskComposerSubmitPayload) => Promise<void> | void;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaces?: readonly Space[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly selectedSpaceId?: SpaceId | null | undefined;
  readonly onSelectSpaceId?: ((spaceId: SpaceId | null) => void) | undefined;
  readonly selectedProjectId?: ProjectId | null | undefined;
  readonly onSelectProjectId?: ((projectId: ProjectId | null) => void) | undefined;
  readonly selectedStatusId?: WorkflowStateId | null | undefined;
  readonly onSelectStatusId?: ((statusId: WorkflowStateId | null) => void) | undefined;
}

const QUICK_ADD_PRESETS: readonly {
  readonly value: QuickAddPreset;
  readonly labelKey: "tasks.whenToday" | "tasks.whenTonight" | "tasks.whenTomorrow" | "tasks.whenAnytime";
}[] = [
  { value: "today", labelKey: "tasks.whenToday" },
  { value: "tonight", labelKey: "tasks.whenTonight" },
  { value: "tomorrow", labelKey: "tasks.whenTomorrow" },
  { value: "anytime", labelKey: "tasks.whenAnytime" },
];

/** Inline task composer for the Tasks workspace quick-add row (list + board entry point). */
export function TasksQuickAddBar(props: TasksQuickAddBarProps): React.ReactElement {
  const {
    referenceDate, inputRef, isPending, onPresetChange, onSubmit, quickAddPreset,
    spaces = [], projects = [], workflowStates = [],
    selectedSpaceId = null, onSelectSpaceId, selectedProjectId = null, onSelectProjectId,
    selectedStatusId = null, onSelectStatusId,
  } = props;
  const { t } = useInkadeTranslation();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const activeSpaces = spaces.filter((space) => space.archivedAt === null);
  const activeProjects = projects.filter((project) => project.archivedAt === null);
  const resolvedSpaceId = selectedSpaceId ?? activeSpaces[0]?.id ?? "";
  const spaceProjects = filterProjectsForSpace(activeProjects, resolvedSpaceId);

  const handleSpaceChange = (nextSpaceId: SpaceId): void => {
    const nextProjectId = resolveProjectSelectionAfterSpaceChange(
      activeProjects,
      selectedProjectId,
      nextSpaceId,
    );
    if (nextProjectId !== selectedProjectId) onSelectProjectId?.(nextProjectId);
    onSelectSpaceId?.(nextSpaceId);
  };

  const handleProjectChange = (nextProjectId: ProjectId | null): void => {
    onSelectProjectId?.(nextProjectId);
    const nextSpaceId = resolveSpaceAfterProjectSelection(activeProjects, nextProjectId);
    if (nextSpaceId) onSelectSpaceId?.(nextSpaceId);
  };

  const scopeChips = (
    <div className="contents" data-testid="tasks-quick-add-scope">
      {QUICK_ADD_PRESETS.map((preset) => (
        <Button
          aria-pressed={quickAddPreset === preset.value}
          key={preset.value}
          onClick={() => onPresetChange(preset.value)}
          size="sm"
          type="button"
          variant={quickAddPreset === preset.value ? "secondary" : "ghost"}
        >
          {t(preset.labelKey)}
        </Button>
      ))}
      {onSelectSpaceId && activeSpaces.length > 0 && resolvedSpaceId ? (
        <Select onValueChange={(value) => value && handleSpaceChange(asSpaceId(value))} value={resolvedSpaceId}>
          <SelectTrigger
            aria-label={t("projects.spaceLabel")}
            className="w-28 text-xs"
            size={TASK_COMPOSER_SELECT_SIZE}
          >
            <SelectValue>{activeSpaces.find((space) => space.id === resolvedSpaceId)?.name ?? ""}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {activeSpaces.map((space) => (
              <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {onSelectProjectId && activeProjects.length > 0 ? (
        <OptionalSelect
          ariaLabel={t("tasks.projectLabel")}
          className="w-32 text-xs"
          emptyLabel={t("tasks.noProjectOption")}
          onValueChange={(next) => handleProjectChange(next ? asProjectId(next) : null)}
          options={spaceProjects.map((project) => ({ value: project.id, label: `${project.keyPrefix} · ${project.name}` }))}
          placeholder={t("tasks.projectLabel")}
          size={TASK_COMPOSER_SELECT_SIZE}
          value={selectedProjectId}
        />
      ) : null}
      <div className="contents" data-testid="tasks-quick-add-advanced">
        {advancedOpen && onSelectStatusId && workflowStates.length > 0 ? (
          <OptionalSelect
            ariaLabel={t("tasks.workflowStatusLabel")}
            className="w-28 text-xs"
            emptyLabel={t("common.none")}
            onValueChange={(next) => onSelectStatusId(next ? asWorkflowStateId(next) : null)}
            options={workflowStates.map((workflowState) => ({ value: workflowState.id, label: workflowState.name }))}
            placeholder={t("tasks.workflowStatusLabel")}
            size={TASK_COMPOSER_SELECT_SIZE}
            value={selectedStatusId}
          />
        ) : null}
      </div>
      <Button
        aria-expanded={advancedOpen}
        aria-label={t("tasks.quickAddMoreOptions")}
        data-testid="tasks-quick-add-more"
        onClick={() => setAdvancedOpen((prev) => !prev)}
        size="sm"
        title={t("tasks.quickAddMoreOptions")}
        type="button"
        variant={advancedOpen ? "secondary" : "outline"}
      >
        <SlidersHorizontalIcon className="size-3.5" />
      </Button>
    </div>
  );

  return (
    <Card className="gap-0 px-3 py-2">
      <TaskComposer
        autoFocus
        contextChips={scopeChips}
        formTestId="tasks-quick-add-form"
        inputRef={inputRef}
        isPending={isPending}
        onSubmit={onSubmit}
        placeholder={t("tasks.quickAddPlaceholder")}
        referenceDate={referenceDate}
        variant="inline"
      />
    </Card>
  );
}
