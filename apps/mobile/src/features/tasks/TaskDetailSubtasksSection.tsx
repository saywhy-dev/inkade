import type { TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeTaskSubtasks, useLocalFirstTaskMutations } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileInput,
  MobileRow,
  MobileTaskCheckbox,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { isTaskRecordDone } from "./task-helpers.ts";

export interface TaskDetailSubtasksSectionProps {
  readonly task: TaskRecord;
  readonly visible: boolean;
}

/**
 * Subtask list, completion toggles, and inline creation inside `TaskDetailSheet`,
 * powered by `useInkadeTaskSubtasks` and `useLocalFirstTaskMutations`.
 */
export function TaskDetailSubtasksSection({
  task,
  visible,
}: TaskDetailSubtasksSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [draftTitle, setDraftTitle] = useState("");
  const subtasksQuery = useInkadeTaskSubtasks(task.id, { enabled: visible && isConnected });
  const taskMutations = useLocalFirstTaskMutations();
  const subtasks = (subtasksQuery.data ?? []).filter((item) => item.trashedAt === null);

  const handleToggleSubtask = async (subtask: TaskRecord): Promise<void> => {
    const isDone = isTaskRecordDone(subtask);
    try {
      await taskMutations.complete.mutateAsync({
        taskId: subtask.id,
        completed: !isDone,
        baseVersion: subtask.version,
      });
      await Promise.all(inkadeInvalidations.taskChanged(queryClient, subtask.id)).catch(
        () => undefined,
      );
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const handleCreateSubtask = async (): Promise<void> => {
    const clean = draftTitle.trim();
    if (!clean || taskMutations.create.isPending) return;
    try {
      await taskMutations.create.mutateAsync({
        input: {
          spaceId: task.spaceId,
          projectId: task.projectId,
          parentTaskId: task.id,
          title: clean,
          parseQuickSyntax: false,
        },
      });
      setDraftTitle("");
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      await Promise.all(inkadeInvalidations.taskChanged(queryClient, task.id)).catch(
        () => undefined,
      );
      showToast({ message: t("mobile.tasks.subtaskCreated"), tone: "success" });
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.tasks.subtaskFailed"), tone: "error" });
    }
  };

  return (
    <MobileCard testID="task-detail-subtasks-section" surface="elevated" padding={14} style={styles.card}>
      <View style={styles.headerRow}>
        <Text
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.tasks.subtasksTitle")}
        </Text>
        <MobileBadge label={String(subtasks.length)} size="sm" />
      </View>

      {subtasks.length === 0 ? (
        <Text
          testID="task-detail-subtasks-empty"
          maxFontSizeMultiplier={1.25}
          style={[styles.emptyText, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.tasks.subtasksEmpty")}
        </Text>
      ) : (
        <View style={styles.list}>
          {subtasks.map((sub, idx) => {
            const done = isTaskRecordDone(sub);
            return (
              <MobileRow
                key={sub.id}
                testID={`task-detail-subtask-row-${sub.id}`}
                surface="elevated"
                inset="none"
                showDivider={idx < subtasks.length - 1}
                title={sub.title}
                leading={
                  <MobileTaskCheckbox
                    testID={`task-detail-subtask-check-${sub.id}`}
                    checked={done}
                    accessibilityLabel={t("tasks.toggleTaskAria", { title: sub.title })}
                    onPress={() => void handleToggleSubtask(sub)}
                  />
                }
              />
            );
          })}
        </View>
      )}

      <View style={styles.composerRow}>
        <MobileInput
          testID="task-detail-subtask-input"
          value={draftTitle}
          onChangeText={setDraftTitle}
          placeholder={t("mobile.tasks.subtaskPlaceholder")}
          returnKeyType="done"
          onSubmitEditing={() => void handleCreateSubtask()}
          style={styles.composerInput}
        />
        <MobileButton
          testID="task-detail-subtask-add-btn"
          variant="primary"
          size="compact"
          loading={taskMutations.create.isPending}
          disabled={draftTitle.trim().length === 0 || taskMutations.create.isPending}
          label={t("mobile.tasks.subtaskAdd")}
          onPress={() => void handleCreateSubtask()}
        />
      </View>
    </MobileCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  emptyText: { fontSize: 13.5, lineHeight: 19 },
  list: { gap: 0 },
  composerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  composerInput: { flex: 1, minWidth: 0 },
});
