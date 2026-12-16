import {
  getTaskActionsForSurface,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileChip } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { TaskStatusChipsRow } from "./TaskStatusChipsRow.tsx";

export function TaskQuickSheetSection({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={styles.section}>
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
      >
        {label}
      </Text>
      <View style={styles.chipWrap}>{children}</View>
    </View>
  );
}

export interface TaskSharedQuickActionsProps {
  readonly completed: boolean;
  readonly completeDotColor?: string | undefined;
  readonly completeTestID: string;
  readonly unscheduleTestID: string;
  readonly unscheduleLabel: string;
  readonly unscheduleSelected?: boolean | undefined;
  readonly unscheduleTone?: "default" | "destructive" | undefined;
  readonly onToggleDone: () => void;
  readonly onUnschedule: () => void;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly statusId: WorkflowStateId | null | undefined;
  readonly statusTestIDPrefix: string;
  readonly onChangeStatus?: ((statusId: WorkflowStateId) => void) | undefined;
  readonly todayLabel: string;
  readonly scheduledDate: string | null;
  readonly todayIso: string;
  readonly tomorrowIso: string;
  readonly nextWeekIso: string;
  readonly scheduleTestIDPrefix: string;
  readonly onSelectDate: (dateIso: string) => void;
}

/**
 * Shared quick-action controls shared by `MobileTaskQuickSheet` and
 * `MobileAgendaQuickSheet`, driven by `@inkade/core`'s `quick_sheet` contract.
 */
export function TaskSharedQuickActions({
  completed,
  completeDotColor,
  completeTestID,
  unscheduleTestID,
  unscheduleLabel,
  unscheduleSelected,
  unscheduleTone = "default",
  onToggleDone,
  onUnschedule,
  workflowStates,
  statusId,
  statusTestIDPrefix,
  onChangeStatus,
  todayLabel,
  scheduledDate,
  todayIso,
  tomorrowIso,
  nextWeekIso,
  scheduleTestIDPrefix,
  onSelectDate,
}: TaskSharedQuickActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const allowedActionIds = new Set(
    getTaskActionsForSurface("quick_sheet").map((contract) => contract.id),
  );

  return (
    <>
      <View style={styles.primaryRow}>
        {allowedActionIds.has("toggle_done") ? (
          <MobileChip
            testID={completeTestID}
            label={
              completed ? t("mobile.agenda.markIncomplete") : t("mobile.agenda.markComplete")
            }
            tone={completed ? "default" : "accent"}
            dotColor={completeDotColor}
            onPress={onToggleDone}
          />
        ) : null}
        {allowedActionIds.has("reschedule") ? (
          <MobileChip
            testID={unscheduleTestID}
            label={unscheduleLabel}
            selected={unscheduleSelected}
            tone={unscheduleTone}
            onPress={onUnschedule}
          />
        ) : null}
      </View>

      {allowedActionIds.has("change_status") && onChangeStatus && workflowStates.length > 0 ? (
        <View style={styles.section}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
          >
            {t("tasks.workflowStatusLabel")}
          </Text>
          <TaskStatusChipsRow
            statusId={statusId}
            workflowStates={workflowStates}
            onChangeStatus={onChangeStatus}
            testIDPrefix={statusTestIDPrefix}
          />
        </View>
      ) : null}

      {allowedActionIds.has("reschedule") ? (
        <TaskQuickSheetSection label={t("mobile.tasks.scheduleLabel")}>
          <MobileChip
            testID={`${scheduleTestIDPrefix}today`}
            label={todayLabel}
            selected={scheduledDate === todayIso}
            onPress={() => onSelectDate(todayIso)}
          />
          <MobileChip
            testID={`${scheduleTestIDPrefix}tomorrow`}
            label={t("mobile.daily.tomorrow")}
            selected={scheduledDate === tomorrowIso}
            onPress={() => onSelectDate(tomorrowIso)}
          />
          <MobileChip
            testID={`${scheduleTestIDPrefix}next-week`}
            label={t("mobile.tasks.scheduleNextWeek")}
            selected={scheduledDate === nextWeekIso}
            onPress={() => onSelectDate(nextWeekIso)}
          />
        </TaskQuickSheetSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  primaryRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  section: { gap: 8 },
  sectionLabel: { fontSize: 12.5, lineHeight: 16, fontWeight: "600" },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
});
