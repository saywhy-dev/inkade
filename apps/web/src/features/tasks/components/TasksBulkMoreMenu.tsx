import {
  type ProjectId,
  type ProjectRecord,
  type TaskPriority,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  SpaceColorBadge,
  StatusDot,
} from "@inkade/ui";
import {
  CheckIcon,
  FlagIcon,
  FolderKanbanIcon,
  MoreHorizontalIcon,
  PulseIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { TASK_PRIORITY_META } from "../../shared/task-presenters.ts";
import { buildWorkflowStatusOptions } from "../../shell/pickers/workflow-status-options.ts";

export interface TasksBulkMoreMenuProps {
  readonly isPending: boolean;
  readonly canSelectAll: boolean;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly onSetPriority: (priority: TaskPriority) => void;
  readonly onSetStatusId?: ((statusId: WorkflowStateId) => void) | undefined;
  readonly onSetProjectId?: ((projectId: ProjectId | null) => void) | undefined;
  readonly onSelectAllVisible: () => void;
}

export function TasksBulkMoreMenu({
  isPending,
  canSelectAll,
  workflowStates = [],
  projects = [],
  onSetPriority,
  onSetStatusId,
  onSetProjectId,
  onSelectAllVisible,
}: TasksBulkMoreMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("common.moreActions")}
            disabled={isPending}
            size="xs"
            title={t("common.moreActions")}
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon className="size-3.5" />
        <span className="hidden sm:inline">{t("common.moreActions")}</span>
      </MenuTrigger>
      <MenuPopup align="end">
        {workflowStates.length > 0 && onSetStatusId ? (
          <MenuSub>
            <MenuSubTrigger>
              <PulseIcon className="size-3.5" />
              <span>{t("tasks.batchStatus")}</span>
            </MenuSubTrigger>
            <MenuSubPopup>
              {buildWorkflowStatusOptions(workflowStates).map((wf) => (
                <MenuItem disabled={isPending} key={wf.id} onClick={() => onSetStatusId(wf.id)}>
                  <StatusDot className={wf.dotClass} size="sm" />
                  <span>{wf.name}</span>
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}

        {projects.length > 0 && onSetProjectId ? (
          <MenuSub>
            <MenuSubTrigger>
              <FolderKanbanIcon className="size-3.5" />
              <span>{t("tasks.batchProject")}</span>
            </MenuSubTrigger>
            <MenuSubPopup>
              <MenuItem disabled={isPending} onClick={() => onSetProjectId(null)}>
                <span>{t("tasks.noProjectOption")}</span>
              </MenuItem>
              {projects
                .filter((p) => p.archivedAt === null)
                .map((p) => (
                  <MenuItem disabled={isPending} key={p.id} onClick={() => onSetProjectId(p.id)}>
                    <SpaceColorBadge color={p.color} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <Badge className="shrink-0 font-mono text-[10px] text-muted-foreground" size="sm" variant="secondary">
                      {p.keyPrefix}
                    </Badge>
                  </MenuItem>
                ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}

        <MenuSub>
          <MenuSubTrigger>
            <FlagIcon className="size-3.5" />
            <span>{t("tasks.batchPriority")}</span>
          </MenuSubTrigger>
          <MenuSubPopup>
            {TASK_PRIORITY_META.map((meta) => (
              <MenuItem
                disabled={isPending}
                key={meta.priority}
                onClick={() => onSetPriority(meta.priority)}
              >
                <StatusDot className={meta.dotClass} size="sm" />
                <span>{t(meta.labelKey)}</span>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>

        {canSelectAll ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={onSelectAllVisible}>
              <CheckIcon className="size-3.5" />
              <span>{t("tasks.selectAllVisible")}</span>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
