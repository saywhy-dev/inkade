import type { TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeTaskSubtasks, useLocalFirstTaskMutations } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { PenNewSquareIcon } from "@solar-icons/react-native/linear/pen-new-square";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileInput,
  MobileRow,
  MobileTaskCheckbox,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { isTaskRecordDone, resolveDeviceTimeZone } from "./task-helpers.ts";

export interface TaskDetailSubtasksSectionProps {
  readonly task: TaskRecord;
  readonly visible: boolean;
}

function SubtaskRowItem({
  subtask,
  showDivider,
  canWrite,
  isEditing,
  isConfirmingDelete,
  editDraft,
  isMutating,
  onChangeEditDraft,
  onToggle,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onStartDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  readonly subtask: TaskRecord;
  readonly showDivider: boolean;
  readonly canWrite: boolean;
  readonly isEditing: boolean;
  readonly isConfirmingDelete: boolean;
  readonly editDraft: string;
  readonly isMutating: boolean;
  readonly onChangeEditDraft: (value: string) => void;
  readonly onToggle: () => void;
  readonly onStartEdit: () => void;
  readonly onCancelEdit: () => void;
  readonly onSaveEdit: () => void;
  readonly onStartDelete: () => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const minTouch = resolveMobileTouchTarget(theme);
  const iconHitSlop = resolveCompactHitSlop(32, minTouch, 6);
  const done = isTaskRecordDone(subtask);

  if (isEditing) {
    return (
      <View testID={`task-detail-subtask-edit-wrap-${subtask.id}`} style={styles.inlineActionBox}>
        <MobileInput
          testID={`task-detail-subtask-edit-input-${subtask.id}`}
          value={editDraft}
          onChangeText={onChangeEditDraft}
          placeholder={t("mobile.tasks.subtaskPlaceholder")}
          returnKeyType="done"
          onSubmitEditing={onSaveEdit}
        />
        <View style={styles.inlineActionsRow}>
          <MobileButton
            testID={`task-detail-subtask-edit-cancel-${subtask.id}`}
            variant="ghost"
            size="sm"
            disabled={isMutating}
            label={t(MOBILE_NATIVE_I18N_KEYS.common.cancel)}
            onPress={onCancelEdit}
          />
          <MobileButton
            testID={`task-detail-subtask-edit-save-${subtask.id}`}
            variant="primary"
            size="sm"
            loading={isMutating}
            disabled={editDraft.trim().length === 0 || isMutating}
            label={t(MOBILE_NATIVE_I18N_KEYS.common.save)}
            onPress={onSaveEdit}
          />
        </View>
      </View>
    );
  }

  if (isConfirmingDelete) {
    return (
      <View
        testID={`task-detail-subtask-delete-confirm-wrap-${subtask.id}`}
        style={[
          styles.inlineActionBox,
          { backgroundColor: theme.colors.destructiveSubtle, borderRadius: theme.radii.control },
        ]}
      >
        <Text maxFontSizeMultiplier={1.2} style={[styles.confirmText, { color: theme.colors.foreground }]}>
          {t("tasks.subtaskDeleteConfirmDesc")}
        </Text>
        <View style={styles.inlineActionsRow}>
          <MobileButton
            testID={`task-detail-subtask-delete-cancel-${subtask.id}`}
            variant="ghost"
            size="sm"
            disabled={isMutating}
            label={t(MOBILE_NATIVE_I18N_KEYS.common.cancel)}
            onPress={onCancelDelete}
          />
          <MobileButton
            testID={`task-detail-subtask-delete-confirm-${subtask.id}`}
            variant="destructive"
            size="sm"
            loading={isMutating}
            label={t(MOBILE_NATIVE_I18N_KEYS.common.delete)}
            onPress={onConfirmDelete}
          />
        </View>
      </View>
    );
  }

  return (
    <MobileRow
      testID={`task-detail-subtask-row-${subtask.id}`}
      surface="elevated"
      inset="none"
      showDivider={showDivider}
      title={subtask.title}
      leading={
        <MobileTaskCheckbox
          testID={`task-detail-subtask-check-${subtask.id}`}
          checked={done}
          disabled={!canWrite}
          accessibilityLabel={t("tasks.toggleTaskAria", { title: subtask.title })}
          onPress={onToggle}
        />
      }
      trailing={
        canWrite ? (
          <View style={styles.rowTrailing}>
            <Pressable
              testID={`task-detail-subtask-edit-btn-${subtask.id}`}
              accessibilityRole="button"
              accessibilityLabel={t("tasks.subtaskRename")}
              hitSlop={iconHitSlop}
              onPress={onStartEdit}
              style={({ pressed }) => [styles.iconActionBtn, { opacity: pressed ? 0.65 : 1 }]}
            >
              <PenNewSquareIcon size={16} color={theme.colors.statusIconForeground} />
            </Pressable>
            <Pressable
              testID={`task-detail-subtask-delete-btn-${subtask.id}`}
              accessibilityRole="button"
              accessibilityLabel={t("tasks.subtaskDelete")}
              hitSlop={iconHitSlop}
              onPress={onStartDelete}
              style={({ pressed }) => [styles.iconActionBtn, { opacity: pressed ? 0.65 : 1 }]}
            >
              <TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />
            </Pressable>
          </View>
        ) : undefined
      }
    />
  );
}

/**
 * Subtask list, completion toggles, inline creation, rename, and delete inside
 * `MobileTaskDetailScreen`, powered by `useInkadeTaskSubtasks` and `useLocalFirstTaskMutations`.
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
  const taskAccess = useMobileWriteAccess({ spaceId: task.spaceId, entityType: "task" });
  const canWriteSubtask = taskAccess.canWrite && taskAccess.canWriteInSpace(task.spaceId);

  const [draftTitle, setDraftTitle] = useState("");
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const subtasksQuery = useInkadeTaskSubtasks(task.id, { enabled: visible && isConnected });
  const taskMutations = useLocalFirstTaskMutations();
  const subtasks = (subtasksQuery.data ?? []).filter((item) => item.trashedAt === null);

  useEffect(() => {
    setDraftTitle("");
    setEditingSubtaskId(null);
    setEditDraft("");
    setConfirmingDeleteId(null);
  }, [task.id]);

  const refreshTaskCache = async (targetTaskId: TaskRecord["id"]): Promise<void> => {
    try {
      await Promise.all(inkadeInvalidations.taskChanged(queryClient, targetTaskId));
    } catch (error) {
      console.warn("[mobile-subtasks] cache invalidation failed", error);
    }
  };

  const handleToggleSubtask = async (subtask: TaskRecord): Promise<void> => {
    if (!canWriteSubtask) return;
    const isDone = isTaskRecordDone(subtask);
    try {
      await taskMutations.complete.mutateAsync({
        taskId: subtask.id,
        completed: !isDone,
        baseVersion: subtask.version,
      });
      await refreshTaskCache(subtask.id);
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const handleCreateSubtask = async (): Promise<void> => {
    const clean = draftTitle.trim();
    if (!clean || !canWriteSubtask || taskMutations.create.isPending) return;
    try {
      await taskMutations.create.mutateAsync({
        input: {
          spaceId: task.spaceId,
          projectId: task.projectId,
          parentTaskId: task.id,
          title: clean,
          timezone: task.timezone || resolveDeviceTimeZone(),
          parseQuickSyntax: false,
        },
      });
      setDraftTitle("");
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      await refreshTaskCache(task.id);
      showToast({ message: t("mobile.tasks.subtaskCreated"), tone: "success" });
    } catch (error) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const handleSaveRename = async (subtask: TaskRecord): Promise<void> => {
    const trimmed = editDraft.trim();
    if (!trimmed || !canWriteSubtask || taskMutations.update.isPending) return;
    if (trimmed === subtask.title) {
      setEditingSubtaskId(null);
      return;
    }
    try {
      await taskMutations.update.mutateAsync({
        taskId: subtask.id,
        patch: { title: trimmed },
        baseVersion: subtask.version,
      });
      setEditingSubtaskId(null);
      setEditDraft("");
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      await refreshTaskCache(task.id);
      showToast({ message: t(MOBILE_NATIVE_I18N_KEYS.tasks.subtaskUpdated), tone: "success" });
    } catch (error) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const handleDeleteSubtask = async (subtask: TaskRecord): Promise<void> => {
    if (!canWriteSubtask || taskMutations.remove.isPending) return;
    try {
      await taskMutations.remove.mutateAsync({ taskId: subtask.id });
      setConfirmingDeleteId(null);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      await refreshTaskCache(task.id);
      showToast({ message: t(MOBILE_NATIVE_I18N_KEYS.tasks.subtaskDeleted), tone: "warning" });
    } catch (error) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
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
          {subtasks.map((sub, idx) => (
            <SubtaskRowItem
              key={sub.id}
              subtask={sub}
              showDivider={idx < subtasks.length - 1}
              canWrite={canWriteSubtask}
              isEditing={editingSubtaskId === sub.id}
              isConfirmingDelete={confirmingDeleteId === sub.id}
              editDraft={editDraft}
              isMutating={taskMutations.update.isPending || taskMutations.remove.isPending}
              onChangeEditDraft={setEditDraft}
              onToggle={() => void handleToggleSubtask(sub)}
              onStartEdit={() => {
                setConfirmingDeleteId(null);
                setEditingSubtaskId(sub.id);
                setEditDraft(sub.title);
              }}
              onCancelEdit={() => {
                setEditingSubtaskId(null);
                setEditDraft("");
              }}
              onSaveEdit={() => void handleSaveRename(sub)}
              onStartDelete={() => {
                setEditingSubtaskId(null);
                setConfirmingDeleteId(sub.id);
              }}
              onCancelDelete={() => setConfirmingDeleteId(null)}
              onConfirmDelete={() => void handleDeleteSubtask(sub)}
            />
          ))}
        </View>
      )}

      {canWriteSubtask ? (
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
      ) : null}
    </MobileCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  emptyText: { fontSize: 13.5, lineHeight: 19 },
  list: { gap: 0 },
  inlineActionBox: { paddingVertical: 8, paddingHorizontal: 8, gap: 8 },
  inlineActionsRow: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  confirmText: { fontSize: 13, lineHeight: 18 },
  rowTrailing: { flexDirection: "row", alignItems: "center", gap: 6 },
  iconActionBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  composerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  composerInput: { flex: 1, minWidth: 0 },
});
