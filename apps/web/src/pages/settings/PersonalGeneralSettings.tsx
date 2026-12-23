import {
  DEFAULT_HOME_VIEWS,
  SEND_MESSAGE_KEYS,
  WEEK_START_DAYS,
  type DefaultHomeView,
  type SendMessageKey,
  type WeekStartDay,
} from "@inkade/core";
import { detectPlatform } from "@tanstack/react-hotkeys";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import type React from "react";
import { useUserPreferences } from "../../features/shell/preferences-store.ts";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export function PersonalGeneralSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const modKey = detectPlatform() === "mac" ? "⌘" : "Ctrl";
  const highlightedSettingId = useHighlightedSettingId();
  const { preferences, updatePreferences } = useUserPreferences();

  const homeLabels: Readonly<Record<DefaultHomeView, string>> = {
    last: t("settings.generalDefaultHomeLast"),
    daily: t("nav.dailyToday"),
    tasks: t("nav.tasks"),
    inbox: t("nav.inbox"),
    library: t("nav.library"),
  };

  const sendKeyLabels: Readonly<Record<SendMessageKey, string>> = {
    "mod-enter": t("settings.generalSendKeyModEnter", { modKey }),
    enter: t("settings.generalSendKeyEnter"),
  };

  const weekStartLabels: Readonly<Record<WeekStartDay, string>> = {
    monday: t("settings.generalWeekStartMonday"),
    sunday: t("settings.generalWeekStartSunday"),
  };

  const homePreviewText =
    preferences.layout.defaultHomeView === DEFAULT_HOME_VIEWS.byKey.Last
      ? t("settings.generalDefaultHomePreviewLast")
      : t("settings.generalDefaultHomePreview", {
          target: homeLabels[preferences.layout.defaultHomeView],
        });

  const weekOrderPreview =
    preferences.layout.weekStartDay === WEEK_START_DAYS.byKey.Monday
      ? t("settings.generalWeekStartDaysMon")
      : t("settings.generalWeekStartDaysSun");

  const sendKeyPreviewText =
    preferences.layout.sendMessageKey === SEND_MESSAGE_KEYS.byKey.ModEnter
      ? t("settings.generalSendKeyPreviewModEnter", { modKey })
      : t("settings.generalSendKeyPreviewEnter");

  return (
    <div className="flex flex-col gap-4">
      <SettingsSectionHeader
        description={t("settings.sectionGeneralDesc")}
        title={t("settings.sectionGeneralLabel")}
      />

      <SettingsGroup title={t("settings.generalWorkspaceGroupTitle")}>
        <DescriptorSettingRows group="personal-general" />
      </SettingsGroup>

      <SettingsGroup title={t("settings.generalStartupGroupTitle")}>
        <SettingRow
          description={
            <span className="flex flex-col gap-1">
              <span>{t("settings.generalDefaultHomeDesc")}</span>
              <span className="text-[11px] font-medium text-foreground/80" data-testid="general-home-preview">
                {homePreviewText}
              </span>
            </span>
          }
          highlighted={highlightedSettingId === "default-home"}
          settingId="default-home"
          title={t("settings.generalDefaultHomeTitle")}
        >
          <Select<DefaultHomeView>
            onValueChange={(next) => {
              if (next) updatePreferences({ layout: { defaultHomeView: next } });
            }}
            value={preferences.layout.defaultHomeView}
          >
            <SelectTrigger aria-label={t("settings.generalDefaultHomeTitle")} className="min-w-52 sm:min-w-60" size="sm">
              <SelectValue>{homeLabels[preferences.layout.defaultHomeView]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(["daily", "tasks", "inbox", "library", "last"] as const).map((view) => (
                <SelectItem key={view} value={view}>
                  {homeLabels[view]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </SettingRow>

        <SettingRow
          description={
            <span className="flex flex-col gap-1">
              <span>{t("settings.generalWeekStartDesc")}</span>
              <span className="font-mono text-[11px] text-foreground/80" data-testid="general-week-preview">
                {t("settings.generalWeekStartPreview", { days: weekOrderPreview })}
              </span>
            </span>
          }
          highlighted={highlightedSettingId === "week-start"}
          settingId="week-start"
          title={t("settings.generalWeekStartTitle")}
        >
          <Select<WeekStartDay>
            onValueChange={(next) => {
              if (next) updatePreferences({ layout: { weekStartDay: next } });
            }}
            value={preferences.layout.weekStartDay}
          >
            <SelectTrigger aria-label={t("settings.generalWeekStartTitle")} className="min-w-52 sm:min-w-60" size="sm">
              <SelectValue>{weekStartLabels[preferences.layout.weekStartDay]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="monday">{weekStartLabels.monday}</SelectItem>
              <SelectItem value="sunday">{weekStartLabels.sunday}</SelectItem>
            </SelectPopup>
          </Select>
        </SettingRow>

        <SettingRow
          badge={
            preferences.layout.sendMessageKey === SEND_MESSAGE_KEYS.byKey.ModEnter ? (
              <Badge size="sm" variant="secondary">
                {t("settings.generalSendKeyModEnter", { modKey })}
              </Badge>
            ) : undefined
          }
          description={
            <span className="flex flex-col gap-1">
              <span>{t("settings.generalSendKeyDesc")}</span>
              <span className="text-[11px] font-medium text-foreground/80" data-testid="general-send-key-preview">
                {sendKeyPreviewText}
              </span>
            </span>
          }
          highlighted={highlightedSettingId === "send-key"}
          settingId="send-key"
          title={t("settings.generalSendKeyTitle")}
        >
          <Select<SendMessageKey>
            onValueChange={(next) => {
              if (next) updatePreferences({ layout: { sendMessageKey: next } });
            }}
            value={preferences.layout.sendMessageKey}
          >
            <SelectTrigger aria-label={t("settings.generalSendKeyTitle")} className="min-w-52 sm:min-w-60" size="sm">
              <SelectValue>{sendKeyLabels[preferences.layout.sendMessageKey]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="mod-enter">{sendKeyLabels["mod-enter"]}</SelectItem>
              <SelectItem value="enter">{sendKeyLabels.enter}</SelectItem>
            </SelectPopup>
          </Select>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
