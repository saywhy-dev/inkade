import {
  asWorkflowStateId,
  type ProjectId,
  type ProjectRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  StatusDot,
} from "@inkade/ui";
import type React from "react";
import { ProjectPicker } from "../../shell/pickers/ProjectPicker.tsx";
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

      <ProjectPicker
        ariaLabel={t("tasks.projectLabel")}
        className="h-7 w-auto min-w-28 max-w-full text-xs"
        clearLabel={t("tasks.noProjectOption")}
        disabled={readonly}
        onChange={onSelectProjectId}
        placeholder={t("tasks.projectLabel")}
        projects={spaceProjects}
        size="xs"
        testId="task-detail-project-select"
        value={projectIdDraft}
      />
    </>
  );
}
