import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export interface DailyToggleActionDescriptor {
  readonly key: "focusRail" | "streamMode";
  readonly popoverLabel: string;
  readonly menuLabel: string;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly onToggle: () => void;
  readonly icon: React.ReactElement;
}

export function DailyHeaderMenu({
  state,
  dailyToggleActions,
}: {
  readonly state: DailyWorkspaceState;
  readonly dailyToggleActions: readonly DailyToggleActionDescriptor[];
}): React.ReactElement {
  const {
    t,
    todayStr,
    isToday,
    reviewedAt,
    composerOpen,
    setComposerOpen,
    setDatePickerOpen,
    dailyDoc,
    activeNodes,
    goDate,
    openDispatch,
    toggleReviewedMutation,
  } = state;

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button aria-label={t("daily.moreActionsAria")} size="icon-sm" variant="ghost" />
        }
      >
        <MenuDotsIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {!isToday && (
          <MenuItem onClick={() => goDate(todayStr)}>
            <CalendarIcon />
            <span>{t("daily.todayButton")}</span>
          </MenuItem>
        )}
        {dailyDoc && (
          <MenuItem onClick={() => toggleReviewedMutation.mutate(!reviewedAt)}>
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
        {dailyToggleActions.map((item) => (
          <MenuItem key={item.key} onClick={item.onToggle}>
            {item.icon}
            <span>{item.menuLabel}</span>
          </MenuItem>
        ))}
        {dailyDoc && (
          <MenuItem onClick={() => setComposerOpen((prev) => !prev)}>
            <SparklesIcon />
            <span>
              {composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
            </span>
          </MenuItem>
        )}
        {dailyDoc && (
          <MenuItem
            onClick={() =>
              openDispatch({
                documentId: dailyDoc.id,
                documentTitle: dailyDoc.title,
                excerpt: activeNodes
                  .slice(0, 6)
                  .map((n) => `- ${n.contentText}`)
                  .join("\n"),
              })
            }
          >
            <PlaneIcon />
            <span>{t("daily.dispatchAde")}</span>
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem onClick={() => setDatePickerOpen(true)}>
          <CalendarIcon />
          <span>{t("daily.jumpToDate")}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
