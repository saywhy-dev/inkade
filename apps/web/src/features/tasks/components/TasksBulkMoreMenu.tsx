import { TASK_PRIORITIES, type TaskPriority } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@inkade/ui";
import { CheckIcon, FlagIcon, MoreHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import { getTaskPriorityLabelKey, TASK_PRIORITY_STYLES } from "../../shared/task-presenters.ts";

export interface TasksBulkMoreMenuProps {
  readonly isPending: boolean;
  readonly canSelectAll: boolean;
  readonly onSetPriority: (priority: TaskPriority) => void;
  readonly onSelectAllVisible: () => void;
}

/**
 * The `More` overflow absorbs every batch action that is not `Complete/Reopen` or `Schedule`
 * (priority, select-all-visible) so the bar keeps exactly three affordances.
 */
export function TasksBulkMoreMenu({
  isPending,
  canSelectAll,
  onSetPriority,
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
        <MenuItem onClick={() => onSetPriority("p1")} disabled={isPending}>
          <FlagIcon className="size-3.5" />
          <span>{t("tasks.batchPriority")}</span>
        </MenuItem>
        <MenuSeparator />
        {TASK_PRIORITIES.map((priority) => (
          <MenuItem
            key={priority}
            onClick={() => onSetPriority(priority)}
            disabled={isPending}
          >
            <span
              className={cn("size-2 shrink-0 rounded-full", TASK_PRIORITY_STYLES[priority].dotClass)}
            />
            <span>{t(getTaskPriorityLabelKey(priority, false))}</span>
          </MenuItem>
        ))}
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
