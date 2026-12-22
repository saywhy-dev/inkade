/**
 * Bottom drawer for the unscheduled backlog. Mobile screens are too narrow for reliable
 * cross-grid dragging, so one tap schedules a task into the next free slot on the focused
 * date instead.
 */
import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileBadge,
  MobileChip,
  MobileEmptyState,
  MobileRow,
} from "../../../components/native/index.ts";
import { computeFloatingDockClearance } from "../../../shell/tab-fab-visibility.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import { TaskInlineCalendarPicker } from "../TaskInlineCalendarPicker.tsx";
import { AGENDA_DEFAULT_DURATION_MIN } from "./agenda-geometry.ts";
import { formatAgendaDuration } from "./agenda-format.ts";
import type { AgendaTaskInput } from "./agenda-entries.ts";
import { resolveAgendaTaskAccent } from "./agenda-palette.ts";

export interface MobileAgendaUnscheduledPoolProps {
  readonly tasks: readonly AgendaTaskInput[];
  readonly targetDate?: string | undefined;
  readonly todayIso?: string | undefined;
  readonly onChangeTargetDate?: ((date: string) => void) | undefined;
  readonly canWriteTask?: ((taskId: string) => boolean) | undefined;
  readonly onScheduleTask: (taskId: string) => void;
}

export function MobileAgendaUnscheduledPool({
  tasks,
  targetDate,
  todayIso,
  onChangeTargetDate,
  canWriteTask,
  onScheduleTask,
}: MobileAgendaUnscheduledPoolProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const bottomClearance = computeFloatingDockClearance(insets.bottom);
  const [datePickerOpen, setDatePickerOpen] = useState(false);

  return (
    <ScrollView
      testID="agenda-unscheduled-pool"
      style={styles.scroll}
      contentContainerStyle={[
        styles.content,
        {
          paddingHorizontal: theme.spacing.screenX,
          paddingBottom: bottomClearance,
        },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.title, { color: theme.colors.foreground }]}
          >
            {t("mobile.agenda.unscheduledTitle")}
          </Text>
          {targetDate && onChangeTargetDate ? (
            <MobileChip
              testID="agenda-pool-target-date-btn"
              label={
                targetDate === todayIso
                  ? t("mobile.agenda.today")
                  : t("mobile.agenda.scheduleOnDate", { date: targetDate })
              }
              icon={<CalendarMinimalisticIcon size={12} color={theme.colors.actionTint} />}
              tone="accent"
              selected={datePickerOpen}
              onPress={() => setDatePickerOpen((prev) => !prev)}
            />
          ) : null}
        </View>
        <Text
          maxFontSizeMultiplier={1.25}
          style={[styles.subtitle, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.agenda.unscheduledSubtitle")}
        </Text>
        {datePickerOpen && targetDate && todayIso && onChangeTargetDate ? (
          <View style={styles.pickerWrap}>
            <TaskInlineCalendarPicker
              testIDPrefix="agenda-pool-date-picker"
              title={t("mobile.agenda.changeTargetDate")}
              selectedDate={targetDate}
              todayIso={todayIso}
              onSelectDate={(nextDate) => {
                if (nextDate) onChangeTargetDate(nextDate);
              }}
              onClose={() => setDatePickerOpen(false)}
            />
          </View>
        ) : null}
      </View>

      {tasks.length === 0 ? (
        <MobileEmptyState compact title={t("mobile.agenda.unscheduledEmpty")} />
      ) : (
        <View style={styles.list}>
          {tasks.map((task, idx) => {
            const accent = resolveAgendaTaskAccent(task.priority, task.completed, theme);
            const duration = task.durationMin ?? AGENDA_DEFAULT_DURATION_MIN;
            const canSchedule = canWriteTask?.(task.id) ?? true;
            return (
              <MobileRow
                key={task.id}
                testID={`agenda-pool-task-${task.id}`}
                surface="canvas"
                inset="none"
                showDivider={idx < tasks.length - 1}
                accessibilityLabel={
                  canSchedule ? `${task.title} · ${t("mobile.agenda.scheduleChip")}` : task.title
                }
                title={task.title}
                subtitle={formatAgendaDuration(t, duration)}
                leading={<View style={[styles.dot, { backgroundColor: accent }]} />}
                trailing={
                  canSchedule ? (
                    <MobileBadge
                      tone="accent"
                      size="sm"
                      icon={<ClockCircleIcon size={12} color={theme.colors.actionTint} />}
                      label={t("mobile.agenda.scheduleChip")}
                    />
                  ) : undefined
                }
                onPress={canSchedule ? () => onScheduleTask(task.id) : undefined}
              />
            );
          })}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingTop: 12, gap: 10 },
  header: { gap: 4, paddingBottom: 4 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  subtitle: { fontSize: 13.5, lineHeight: 19 },
  pickerWrap: { paddingTop: 6 },
  list: { paddingBottom: 12 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
});
