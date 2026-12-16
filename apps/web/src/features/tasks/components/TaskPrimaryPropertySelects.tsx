import {
  asProjectId,
  asWorkflowStateId,
  type ProjectId,
  type ProjectRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  OptionalSelect,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  StatusDot,
} from "@inkade/ui";
import { FolderKanbanIcon } from "@inkade/ui/icons";
import type React from "react";
import { getWorkflowStateCategoryStyle } from "../../shared/task-presenters.ts";

export function TaskPrimaryPropertySelects({
  projectIdDraft,
  readonly,
  spaceProjects,
  statusIdDraft,
  workflowStates,
  onSelectProjectId,
  onSelectStatusId,
}: {
  readonly projectIdDraft: ProjectId | null;
  readonly readonly: boolean;
  readonly spaceProjects: readonly ProjectRecord[];
  readonly statusIdDraft: WorkflowStateRecord["id"];
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly onSelectProjectId: (projectId: ProjectId | null) => void;
  readonly onSelectStatusId: (statusId: WorkflowStateRecord["id"]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activeState = workflowStates.find((workflow) => workflow.id === statusIdDraft);
  return (
    <>
      {workflowStates.length > 0 ? (
        <Select
          disabled={readonly}
          onValueChange={(next) => {
            if (next) onSelectStatusId(asWorkflowStateId(next));
          }}
          value={statusIdDraft}
        >
          <SelectTrigger aria-label={t("tasks.workflowStatusLabel")} className="h-7 w-auto max-w-full gap-1.5 px-2 text-xs" data-testid="task-detail-workflow-select" size="sm">
            {activeState ? (
              <StatusDot className={getWorkflowStateCategoryStyle(activeState.category).dotClass} size="sm" />
            ) : null}
            <SelectValue>{activeState?.name ?? t("tasks.workflowStatusLabel")}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {workflowStates.map((workflow) => (
              <SelectItem key={workflow.id} value={workflow.id}>
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot className={getWorkflowStateCategoryStyle(workflow.category).dotClass} size="sm" />
                  <span>{workflow.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <OptionalSelect
        ariaLabel={t("tasks.projectLabel")}
        className="h-7 w-auto min-w-28 max-w-full text-xs"
        disabled={readonly}
        emptyLabel={t("tasks.noProjectOption")}
        onValueChange={(next) => onSelectProjectId(next ? asProjectId(next) : null)}
        options={spaceProjects.map((project) => ({
          value: project.id,
          label: (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              <FolderKanbanIcon className="size-3 shrink-0" />
              <span className="min-w-0 truncate">{project.keyPrefix} · {project.name}</span>
            </span>
          ),
        }))}
        placeholder={t("tasks.projectLabel")}
        size="sm"
        testId="task-detail-project-select"
        value={projectIdDraft}
      />
    </>
  );
}
