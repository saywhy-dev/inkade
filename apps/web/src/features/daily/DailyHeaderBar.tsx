import { Button, ListTreeIcon, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import {
  CheckSquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DocumentTextIcon,
  MicrophoneAltIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { shiftDailyDate } from "../shell/dates.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { DailyDateNavPopover } from "./DailyDateNavPopover.tsx";
import { DailyHeaderMenu } from "./DailyHeaderMenu.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyHeaderBar({ state }: { readonly state: DailyWorkspaceState }): React.ReactElement {
  const {
    t,
    activeDate,
    todayStr,
    isToday,
    isReadOnly,
    dailyDoc,
    viewMode,
    setViewMode,
    goDate,
    voiceOpen,
    setVoiceOpen,
  } = state;

  const viewModes = [
    { key: "outline", label: t("daily.viewModeOutline"), icon: <ListTreeIcon /> },
    { key: "document", label: t("daily.viewModeDocument"), icon: <DocumentTextIcon /> },
    { key: "tasks", label: t("daily.viewModeTasks"), icon: <CheckSquareIcon /> },
  ] as const;

  return (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-0.5 @[27rem]/header:gap-1">
          <div className="flex items-center gap-0.5">
            <Button aria-label={t("daily.prevDay")} onClick={() => goDate(shiftDailyDate(activeDate, -1))} size="icon-sm" variant="ghost">
              <ChevronLeftIcon />
            </Button>
            <Button className="hidden @[27rem]/header:inline-flex" onClick={() => goDate(todayStr)} size="sm" variant={isToday ? "secondary" : "ghost"}>
              {t("daily.todayButton")}
            </Button>
            <Button aria-label={t("daily.nextDay")} onClick={() => goDate(shiftDailyDate(activeDate, 1))} size="icon-sm" variant="ghost">
              <ChevronRightIcon />
            </Button>
          </div>
          <SegmentedControl size="sm">
            {viewModes.map((mode) => (
              <SegmentedControlItem aria-label={mode.label} key={mode.key} onClick={() => setViewMode(mode.key)} pressed={viewMode === mode.key} title={mode.label}>
                {mode.icon}
                <span className="hidden @[52rem]/header:inline">{mode.label}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {!isReadOnly && dailyDoc && setVoiceOpen ? (
            <Button
              aria-expanded={Boolean(voiceOpen)}
              aria-label={t("voice.quickCaptureVoiceBtn")}
              data-testid="daily-voice-toggle"
              onClick={() => setVoiceOpen((prev) => !prev)}
              size="icon-sm"
              title={t("voice.quickCaptureVoiceBtn")}
              type="button"
              variant={voiceOpen ? "secondary" : "ghost"}
            >
              <MicrophoneAltIcon />
            </Button>
          ) : null}
          <DailyHeaderMenu state={state} />
        </div>
      }
      className="flex-nowrap gap-1.5 sm:gap-2"
      testId="daily-header"
      title={<DailyDateNavPopover state={state} />}
    />
  );
}
