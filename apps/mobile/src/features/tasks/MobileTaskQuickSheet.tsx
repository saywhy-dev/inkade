import type {
  ProjectRecord,
  TaskRecord,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, MobileButton, MobileChip } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildQuickSchedulePatch,
  computeNextWeekIsoDate,
  computeTomorrowIsoDate,
  filterWorkflowStatesForTaskScope,
  isTaskRecordDone,
} from "./task-helpers.ts";
import { TaskQuickSheetSection, TaskSharedQuickActions } from "./TaskSharedQuickActions.tsx";
import type { AgendaSchedulePatch } from "./agenda/agenda-geometry.ts";

export interface MobileTaskQuickSheetProps {
  readonly visible: boolean;
  readonly task: TaskRecord | null;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly project?: ProjectRecord | null | undefined;
  readonly todayIso: string;
  readonly errorMessage?: string | null | undefined;
  readonly onClose: () => void;
  readonly onToggleDone: (task: TaskRecord, isCompleted: boolean) => void;
  readonly onChangeStatus: (task: TaskRecord, statusId: WorkflowStateId) => void;
  readonly onReschedule: (task: TaskRecord, patch: AgendaSchedulePatch) => void;
  readonly onUpdateDueDate: (task: TaskRecord, dueDate: string | null) => void;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}

/**
 * Single-layer bottom quick-action sheet for task rows: one-tap workflow status, completion,
 * common schedule shifts (today / tomorrow / next week / unscheduled), and due-date chips
 * (today / tomorrow / next week / clear). Scheduling patches never include `dueDate` and
 * due-date patches never include `scheduledDate`; the sheet renders exactly one `MobileBottomSheet`.
 */
export function MobileTaskQuickSheet({
  visible,
  task,
  workflowStates,
  project,
  todayIso,
  errorMessage,
  onClose,
  onToggleDone,
  onChangeStatus,
  onReschedule,
  onUpdateDueDate,
  onOpenDetail,
}: MobileTaskQuickSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const tomorrowIso = useMemo(() => computeTomorrowIsoDate(todayIso), [todayIso]);
  const nextWeekIso = useMemo(() => computeNextWeekIsoDate(todayIso), [todayIso]);
  const scopedWorkflowStates = useMemo(
    () =>
      task
        ? filterWorkflowStatesForTaskScope(workflowStates, task.spaceId, task.projectId)
        : [],
    [task, workflowStates],
  );
  const workflowState = task
    ? (scopedWorkflowStates.find((state) => state.id === task.statusId) ??
      workflowStates.find((state) => state.id === task.statusId) ??
      null)
    : null;
  const isCompleted = task ? isTaskRecordDone(task, workflowState) : false;
  const subtitle = project?.name ?? undefined;

  const schedule = (target: TaskRecord, date: string | null): void => {
    onReschedule(target, buildQuickSchedulePatch(target, date));
  };

  return (
    <MobileBottomSheet
      visible={visible && task !== null}
      onClose={onClose}
      detent="half"
      testID="task-quick-sheet"
      title={task?.title ?? t("mobile.tasks.quickActionsTitle")}
      subtitle={subtitle}
    >
      {task ? (
        <View style={styles.body}>
          {errorMessage ? (
            <View
              testID="task-quick-error"
              style={[
                styles.errorBanner,
                {
                  backgroundColor: theme.colors.destructiveSubtle,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.errorText, { color: theme.colors.destructive }]}
              >
                {errorMessage}
              </Text>
            </View>
          ) : null}

          <TaskSharedQuickActions
            completed={isCompleted}
            completeTestID="task-quick-done"
            unscheduleTestID="task-quick-unscheduled"
            unscheduleLabel={t("mobile.tasks.scheduleUnscheduled")}
            unscheduleSelected={task.scheduledDate === null}
            onToggleDone={() => onToggleDone(task, isCompleted)}
            onUnschedule={() => schedule(task, null)}
            workflowStates={scopedWorkflowStates}
            statusId={task.statusId}
            statusTestIDPrefix="task-quick-status-"
            onChangeStatus={(statusId) => onChangeStatus(task, statusId)}
            todayLabel={t("mobile.daily.today")}
            scheduledDate={task.scheduledDate}
            todayIso={todayIso}
            tomorrowIso={tomorrowIso}
            nextWeekIso={nextWeekIso}
            scheduleTestIDPrefix="task-quick-"
            onSelectDate={(dateIso) => schedule(task, dateIso)}
          />

          <TaskQuickSheetSection label={t("mobile.library.taskDueDate")}>
            <MobileChip
              testID="task-quick-due-today"
              label={t("mobile.tasks.dueDateToday")}
              selected={task.dueDate === todayIso}
              onPress={() => onUpdateDueDate(task, todayIso)}
            />
            <MobileChip
              testID="task-quick-due-tomorrow"
              label={t("mobile.tasks.dueDateTomorrow")}
              selected={task.dueDate === tomorrowIso}
              onPress={() => onUpdateDueDate(task, tomorrowIso)}
            />
            <MobileChip
              testID="task-quick-due-next-week"
              label={t("mobile.tasks.dueDateNextWeek")}
              selected={task.dueDate === nextWeekIso}
              onPress={() => onUpdateDueDate(task, nextWeekIso)}
            />
            {task.dueDate !== null ? (
              <MobileChip
                testID="task-quick-due-clear"
                label={t("mobile.tasks.dueDateClear")}
                onPress={() => onUpdateDueDate(task, null)}
              />
            ) : null}
          </TaskQuickSheetSection>

          {onOpenDetail ? (
            <MobileButton
              testID="task-quick-open-detail"
              variant="secondary"
              minHeight={44}
              label={t("mobile.agenda.openDetails")}
              onPress={() => onOpenDetail(task)}
            />
          ) : null}
        </View>
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16, paddingBottom: 24 },
  errorBanner: { paddingHorizontal: 12, paddingVertical: 10 },
  errorText: { fontSize: 13.5, lineHeight: 18, fontWeight: "500" },
});
