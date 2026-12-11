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
  CheckCircleIcon,
  CircleDashedIcon,
  MoreHorizontalIcon,
  SendIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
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
        <MoreHorizontalIcon />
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
                target: { entityType: "document", entityId: dailyDoc.id },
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
        <MenuSeparator />
        <MenuItem onClick={() => setDatePickerOpen(true)}>
          <CalendarIcon />
          <span>{t("daily.jumpToDate")}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
