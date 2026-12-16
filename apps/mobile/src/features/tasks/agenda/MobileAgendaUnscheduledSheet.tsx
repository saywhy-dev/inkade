/**
 * Bottom drawer for the unscheduled backlog. Mobile screens are too narrow for reliable
 * cross-grid dragging, so one tap schedules a task into the next free slot on the focused
 * date instead.
 */
import { useInkadeTranslation } from "@inkade/i18n";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileBadge,
  MobileBottomSheet,
  MobileEmptyState,
  MobileRow,
} from "../../../components/native/index.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import { AGENDA_DEFAULT_DURATION_MIN } from "./agenda-geometry.ts";
import { formatAgendaDuration } from "./agenda-format.ts";
import type { AgendaTaskInput } from "./agenda-entries.ts";
import { resolveAgendaTaskAccent } from "./agenda-palette.ts";

export interface MobileAgendaUnscheduledSheetProps {
  readonly visible: boolean;
  readonly tasks: readonly AgendaTaskInput[];
  readonly onClose: () => void;
  readonly onScheduleTask: (taskId: string) => void;
}

export function MobileAgendaUnscheduledSheet({
  visible,
  tasks,
  onClose,
  onScheduleTask,
}: MobileAgendaUnscheduledSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="half"
      testID="agenda-unscheduled-sheet"
      title={t("mobile.agenda.unscheduledTitle")}
      subtitle={t("mobile.agenda.unscheduledSubtitle")}
    >
      {tasks.length === 0 ? (
        <MobileEmptyState compact title={t("mobile.agenda.unscheduledEmpty")} />
      ) : (
        <View style={styles.list}>
          {tasks.map((task, idx) => {
            const accent = resolveAgendaTaskAccent(task.priority, task.completed, theme);
            const duration = task.durationMin ?? AGENDA_DEFAULT_DURATION_MIN;
            return (
              <MobileRow
                key={task.id}
                testID={`agenda-pool-task-${task.id}`}
                surface="popover"
                showDivider={idx < tasks.length - 1}
                accessibilityLabel={`${task.title} · ${t("mobile.agenda.scheduleChip")}`}
                title={task.title}
                subtitle={formatAgendaDuration(t, duration)}
                leading={<View style={[styles.dot, { backgroundColor: accent }]} />}
                trailing={
                  <MobileBadge
                    tone="accent"
                    size="sm"
                    icon={<ClockCircleIcon size={12} color={theme.colors.actionTint} />}
                    label={t("mobile.agenda.scheduleChip")}
                  />
                }
                onPress={() => onScheduleTask(task.id)}
              />
            );
          })}
        </View>
      )}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  list: { marginHorizontal: -16, paddingBottom: 24 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
});
