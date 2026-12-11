import type { DefaultHomeView, SendMessageKey, WeekStartDay } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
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
    "mod-enter": t("settings.generalSendKeyModEnter"),
    enter: t("settings.generalSendKeyEnter"),
  };

  const weekStartLabels: Readonly<Record<WeekStartDay, string>> = {
    monday: t("settings.generalWeekStartMonday"),
    sunday: t("settings.generalWeekStartSunday"),
  };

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
          description={t("settings.generalDefaultHomeDesc")}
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
          description={t("settings.generalWeekStartDesc")}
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
          description={t("settings.generalSendKeyDesc")}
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
