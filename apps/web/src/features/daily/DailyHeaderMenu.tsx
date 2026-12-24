import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@inkade/ui";
import {
  CalendarIcon,
  CalendarMarkIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  MoreHorizontalIcon,
  PanelRightOpenIcon,
  SendIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

export function DailyHeaderMenu({ state }: { readonly state: DailyWorkspaceState }): React.ReactElement {
  const {
    t,
    isReadOnly,
    todayStr,
    isToday,
    reviewedAt,
    setDatePickerOpen,
    dailyDoc,
    activeNodes,
    setFocusRailOpen,
    goDate,
    openDispatch,
    toggleReviewedMutation,
  } = state;
  const setBriefingsDialogOpen = useWorkspaceShellStore((s) => s.setBriefingsDialogOpen);

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button aria-label={t("daily.moreActionsAria")} size="icon-sm" variant="ghost" />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {!isToday && (
          <MenuItem onClick={() => goDate(todayStr)}>
            <CalendarIcon />
            <span>{t("daily.todayButton")}</span>
          </MenuItem>
        )}
        {!isReadOnly && dailyDoc && (
          <MenuItem
            disabled={toggleReviewedMutation.isPending}
            onClick={() => {
              if (!toggleReviewedMutation.isPending) toggleReviewedMutation.mutate(!reviewedAt);
            }}
          >
            {reviewedAt ? (
              <CheckCircleIcon className="text-success-text" />
            ) : (
              <CircleDashedIcon />
            )}
            <span>
              {reviewedAt ? t("daily.headerReviewedButton") : t("daily.headerMarkReviewedButton")}
            </span>
          </MenuItem>
        )}
        <MenuItem onClick={() => setFocusRailOpen((prev) => !prev)}>
          <PanelRightOpenIcon />
          <span>{t("daily.focusRailToggleAria")}</span>
        </MenuItem>
        {!isReadOnly && dailyDoc && (
          <MenuItem
            onClick={() =>
              openDispatch({
                target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: dailyDoc.id },
                spaceId: dailyDoc.spaceId,
                title: dailyDoc.title,
                excerpt: activeNodes
                  .slice(0, 6)
                  .map((n) => `- ${n.contentText}`)
                  .join("\n"),
              })
            }
          >
            <SendIcon />
            <span>{t("daily.dispatchAde")}</span>
          </MenuItem>
        )}
        <MenuItem onClick={() => setBriefingsDialogOpen(true)}>
          <CalendarMarkIcon />
          <span>{t("briefings.dailyMenuAction")}</span>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => setDatePickerOpen(true)}>
          <CalendarIcon />
          <span>{t("daily.jumpToDate")}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
