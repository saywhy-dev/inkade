import {
  getTaskActionsForSurface,
  type AdeThreadBinding,
  type EntityCommentId,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  ConfirmActionSheet,
  MOBILE_NATIVE_I18N_KEYS,
  MobileBadge,
  MobileBottomSheet,
  MobileButton,
  MobileTaskCheckbox,
  useSerialSheetTransition,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { isTaskOverdue, isTaskRecordDone } from "./task-helpers.ts";
import { TaskDetailCommentsSection } from "./TaskDetailCommentsSection.tsx";
import {
  TaskDetailEditableNotes,
  TaskDetailEditableTitle,
  type OnUpdateTaskDetails,
} from "./TaskDetailEditableSections.tsx";
import { TaskDetailMetaSection } from "./TaskDetailMetaSection.tsx";
import { TaskDetailSubtasksSection } from "./TaskDetailSubtasksSection.tsx";
import { WorkflowStateBadge } from "./TaskMetaBadges.tsx";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

export interface TaskDetailSheetProps {
  readonly task: TaskRecord | null;
  readonly canWrite?: boolean | undefined;
  readonly workflowState?: WorkflowStateRecord | null | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly project?: ProjectRecord | null | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly focusedCommentId?: EntityCommentId | null | undefined;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onToggleDone: (task: TaskRecord, isCompleted: boolean) => void;
  readonly onDeferTomorrow: (task: TaskRecord) => void;
  readonly onUpdateDueDate?: ((task: TaskRecord, dueDate: string | null) => void) | undefined;
  readonly onUpdateScheduledDate?: ((task: TaskRecord, scheduledDate: string | null) => void) | undefined;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onChangeProject?: ((task: TaskRecord, projectId: ProjectId | null) => void) | undefined;
  readonly onChangeSpace?: ((task: TaskRecord, spaceId: SpaceId) => void) | undefined;
  readonly onOpenDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
  readonly onUpdateDetails?: OnUpdateTaskDetails | undefined;
  readonly onDeleteTask?: ((task: TaskRecord) => Promise<boolean> | boolean | void) | undefined;
  readonly errorMessage?: string | null | undefined;
}

export function TaskDetailSheet({
  task,
  canWrite: canWriteProp,
  workflowState,
  workflowStates = [],
  project,
  spaces,
  projects,
  assigneeName,
  delegatedBinding,
  focusedCommentId = null,
  visible,
  onClose,
  onToggleDone,
  onDeferTomorrow,
  onUpdateDueDate,
  onUpdateScheduledDate,
  onChangePriority,
  onChangeStatus,
  onChangeProject,
  onChangeSpace,
  onOpenDelegate,
  onFilterByProject,
  onUpdateDetails,
  onDeleteTask,
  errorMessage,
}: TaskDetailSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const todayIso = useTodayLocalIso();
  const writeAccess = useMobileWriteAccess({
    spaceId: task?.spaceId,
    entityType: "task",
  });
  const canWrite = (canWriteProp ?? true) && writeAccess.canWrite;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const taskId = task?.id ?? null;
  let desiredSheet: "detail" | "confirm" | null = null;
  if (visible && task) {
    desiredSheet = confirmingDelete ? "confirm" : "detail";
  }
  const activeSheet = useSerialSheetTransition(desiredSheet);

  useEffect(() => {
    setConfirmingDelete(false);
    setDeleteError(null);
  }, [taskId]);

  useEffect(() => {
    if (!visible || !taskId) {
      setConfirmingDelete(false);
      setDeleteError(null);
    }
  }, [taskId, visible]);

  const handleClose = (): void => {
    if (isDeleting) return;
    setConfirmingDelete(false);
    setDeleteError(null);
    onClose();
  };

  if (!task) {
    return (
      <MobileBottomSheet visible={false} onClose={handleClose} detent="tall" title={t("mobile.library.taskDetailTitle")}>
        <View />
      </MobileBottomSheet>
    );
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (!onDeleteTask || isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const ok = await onDeleteTask(task);
      if (ok === false) {
        setDeleteError(t("tasks.deleteFailedToast"));
        return;
      }
      setConfirmingDelete(false);
      onClose();
    } catch (err) {
      setDeleteError(formatErrorMessage(err, t));
    } finally {
      setIsDeleting(false);
    }
  };

  const isCompleted = isTaskRecordDone(task, workflowState);
  const overdue = isTaskOverdue(
    { ...task, ...(workflowState ? { statusCategory: workflowState.category } : {}) },
    todayIso,
  );
  const detailActionIds = new Set(
    getTaskActionsForSurface("detail_sheet").map((contract) => contract.id),
  );
  const canEditTitle = canWrite && Boolean(onUpdateDetails && detailActionIds.has("edit_title"));
  const canEditNotes = canWrite && Boolean(onUpdateDetails && detailActionIds.has("edit_notes"));
  const canDelete = canWrite && Boolean(onDeleteTask && detailActionIds.has("delete_task"));
  const noteMarkdown = task.descriptionMarkdown.trim();

  return (
    <>
      <MobileBottomSheet
        visible={activeSheet === "detail"}
        onClose={handleClose}
        detent="tall"
        title={t("mobile.library.taskDetailTitle")}
        subtitle={task.taskKey ?? project?.name ?? undefined}
        testID="task-detail-sheet"
      >
        <View style={styles.body}>
          {errorMessage ? (
            <View
              testID="task-detail-error"
              style={[
                styles.errorBanner,
                {
                  backgroundColor: theme.colors.destructiveSubtle,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text style={[styles.errorBannerText, { color: theme.colors.destructive }]}>
                {errorMessage}
              </Text>
            </View>
          ) : null}
          {!canWrite ? (
            <View testID="task-detail-readonly-hint" style={styles.stateRow}>
              <MobileBadge label={t(MOBILE_NATIVE_I18N_KEYS.common.scopeReadOnlyHint)} size="sm" />
            </View>
          ) : null}
          <View style={styles.titleSection}>
            <View style={styles.checkboxHit}>
              <MobileTaskCheckbox
                checked={isCompleted}
                disabled={!canWrite}
                overdue={overdue}
                accessibilityLabel={t("tasks.toggleTaskAria", { title: task.title })}
                onPress={() => onToggleDone(task, isCompleted)}
              />
            </View>
            <View style={styles.titleWrap}>
              <TaskDetailEditableTitle
                key={task.id}
                task={task}
                isCompleted={isCompleted}
                onSaveTitle={
                  canEditTitle && onUpdateDetails
                    ? async (nextTitle) => (await onUpdateDetails(task, { title: nextTitle })) !== false
                    : undefined
                }
              />
              {workflowState ? (
                <View style={styles.stateRow}>
                  <WorkflowStateBadge state={workflowState} />
                </View>
              ) : null}
            </View>
          </View>

          <TaskDetailMetaSection
            key={`meta-${task.id}`}
            task={task}
            canWrite={canWrite}
            todayIso={todayIso}
            isCompleted={isCompleted}
            project={project}
            spaces={spaces}
            projects={projects}
            workflowStates={workflowStates}
            assigneeName={assigneeName}
            delegatedBinding={delegatedBinding}
            onDeferTomorrow={onDeferTomorrow}
            onUpdateDueDate={onUpdateDueDate}
            onUpdateScheduledDate={onUpdateScheduledDate}
            onChangePriority={onChangePriority}
            onChangeStatus={onChangeStatus}
            onChangeProject={onChangeProject}
            onChangeSpace={onChangeSpace}
            onOpenDelegate={onOpenDelegate}
            onFilterByProject={onFilterByProject}
          />

          <TaskDetailEditableNotes
            key={`notes-${task.id}`}
            noteMarkdown={noteMarkdown}
            onSaveNotes={
              canEditNotes && onUpdateDetails
                ? async (nextNotes) =>
                    (await onUpdateDetails(task, { descriptionMarkdown: nextNotes })) !== false
                : undefined
            }
          />

          <TaskDetailSubtasksSection key={`subtasks-${task.id}`} task={task} visible={visible} />

          <TaskDetailCommentsSection
            key={`comments-${task.id}`}
            taskId={task.id}
            spaceId={task.spaceId}
            visible={visible}
            focusedCommentId={focusedCommentId}
          />

          {canDelete ? (
            <View style={styles.dangerZone}>
              <MobileButton
                testID="task-detail-delete-btn"
                variant="destructive"
                size="md"
                fullWidth
                label={t("tasks.deleteTask")}
                icon={<TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />}
                onPress={() => {
                  setDeleteError(null);
                  setConfirmingDelete(true);
                }}
              />
            </View>
          ) : null}
        </View>
      </MobileBottomSheet>

      {onDeleteTask ? (
        <ConfirmActionSheet
          visible={activeSheet === "confirm"}
          policyId="task.delete"
          title={t("tasks.deleteTask")}
          description={t("tasks.deleteTaskConfirmDesc")}
          confirmLabel={t("tasks.deleteTaskConfirm")}
          loading={isDeleting}
          errorMessage={deleteError}
          testID="task-detail-delete-confirm-sheet"
          confirmTestID="task-detail-delete-confirm-btn"
          cancelTestID="task-detail-delete-cancel-btn"
          onConfirm={handleConfirmDelete}
          onClose={() => {
            if (!isDeleting) {
              setDeleteError(null);
              setConfirmingDelete(false);
            }
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: 18, paddingBottom: 20 },
  errorBanner: { paddingHorizontal: 12, paddingVertical: 10 },
  errorBannerText: { fontSize: 13.5, lineHeight: 18, fontWeight: "500" },
  titleSection: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  checkboxHit: {},
  titleWrap: { flex: 1, paddingTop: 2, gap: 6 },
  stateRow: { flexDirection: "row" },
  dangerZone: { paddingTop: 4 },
});
