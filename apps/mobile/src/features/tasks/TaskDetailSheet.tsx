import {
  getTaskActionsForSurface,
  todayLocalDateString,
  type AdeThreadBinding,
  type EntityCommentId,
  type EntityCommentRecord,
  type ProjectRecord,
  type TaskId,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeEntityComments } from "@inkade/sdk/react";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  ConfirmActionSheet,
  MobileBottomSheet,
  MobileButton,
  MobileTaskCheckbox,
  NativeRichText,
  useSerialSheetTransition,
} from "../../components/native/index.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { isTaskOverdue, isTaskRecordDone } from "./task-helpers.ts";
import {
  TaskDetailEditableNotes,
  TaskDetailEditableTitle,
  type OnUpdateTaskDetails,
} from "./TaskDetailEditableSections.tsx";
import { TaskDetailMetaSection } from "./TaskDetailMetaSection.tsx";
import { WorkflowStateBadge } from "./TaskMetaBadges.tsx";

export interface TaskDetailSheetProps {
  readonly task: TaskRecord | null;
  readonly workflowState?: WorkflowStateRecord | null | undefined;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly project?: ProjectRecord | null | undefined;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly focusedCommentId?: EntityCommentId | null | undefined;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onToggleDone: (task: TaskRecord, isCompleted: boolean) => void;
  readonly onDeferTomorrow: (task: TaskRecord) => void;
  readonly onChangePriority: (task: TaskRecord, priority: TaskPriority) => void;
  readonly onChangeStatus?: ((task: TaskRecord, statusId: WorkflowStateId) => void) | undefined;
  readonly onOpenDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onFilterByProject?: ((project: ProjectRecord) => void) | undefined;
  readonly onUpdateDetails?: OnUpdateTaskDetails | undefined;
  readonly onDeleteTask?: ((task: TaskRecord) => Promise<boolean> | boolean | void) | undefined;
  readonly errorMessage?: string | null | undefined;
}

function TaskDetailCommentsSection({
  taskId,
  visible,
  focusedCommentId = null,
}: {
  readonly taskId: TaskId;
  readonly visible: boolean;
  readonly focusedCommentId?: EntityCommentId | null | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const commentsQuery = useInkadeEntityComments(
    { targetType: "task", targetId: taskId },
    { enabled: visible && isConnected },
  );
  const comments: readonly EntityCommentRecord[] = commentsQuery.data ?? [];
  const hasFocusedTarget = Boolean(focusedCommentId);
  const missingFocusedComment =
    hasFocusedTarget &&
    !commentsQuery.isLoading &&
    !commentsQuery.isError &&
    !comments.some((comment) => comment.id === focusedCommentId);

  if (!commentsQuery.isLoading && !commentsQuery.isError && comments.length === 0 && !hasFocusedTarget) {
    return null;
  }

  return (
    <View testID="task-detail-comments-section" style={styles.section}>
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[
          styles.sectionLabel,
          {
            fontSize: theme.typography.caption.fontSize,
            lineHeight: theme.typography.caption.lineHeight,
            color: theme.colors.mutedForeground,
          },
        ]}
      >
        {t("tasks.commentsTitle")}
      </Text>
      {missingFocusedComment ? (
        <View
          testID="task-detail-comment-missing"
          style={[
            styles.commentNoticeCard,
            {
              backgroundColor: theme.colors.warningSubtle,
              borderColor: theme.colors.warning,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={{
              fontSize: theme.typography.bodySecondary.fontSize,
              lineHeight: theme.typography.bodySecondary.lineHeight,
              color: theme.colors.foreground,
            }}
          >
            {t("tasks.commentNotFoundNotice")}
          </Text>
        </View>
      ) : null}
      {comments.map((comment) => {
        const isFocused = focusedCommentId === comment.id;
        return (
          <View
            key={comment.id}
            testID={`task-detail-comment-${comment.id}`}
            accessibilityState={isFocused ? { selected: true } : undefined}
            style={[
              styles.commentCard,
              {
                backgroundColor: isFocused
                  ? theme.colors.actionTintSubtle
                  : theme.colors.subtleSurface,
                borderColor: isFocused ? theme.colors.actionTint : theme.colors.surfaceRim,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[
                styles.commentAuthor,
                {
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                  color: isFocused ? theme.colors.actionTint : theme.colors.mutedForeground,
                },
              ]}
            >
              {comment.authorName}
            </Text>
            <NativeRichText markdown={comment.bodyMarkdown} usePaperPalette={false} />
          </View>
        );
      })}
    </View>
  );
}

export function TaskDetailSheet({
  task,
  workflowState,
  workflowStates,
  project,
  assigneeName,
  delegatedBinding,
  focusedCommentId = null,
  visible,
  onClose,
  onToggleDone,
  onDeferTomorrow,
  onChangePriority,
  onChangeStatus,
  onOpenDelegate,
  onFilterByProject,
  onUpdateDetails,
  onDeleteTask,
  errorMessage,
}: TaskDetailSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  let desiredSheet: "detail" | "confirm" | null = null;
  if (visible && task) {
    desiredSheet = confirmingDelete ? "confirm" : "detail";
  }
  const activeSheet = useSerialSheetTransition(desiredSheet);

  useEffect(() => {
    if (!visible || !task) {
      setConfirmingDelete(false);
      setDeleteError(null);
    }
  }, [task, visible]);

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
      setDeleteError(
        err instanceof Error && err.message ? err.message : t("tasks.deleteFailedToast"),
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const todayIso = todayLocalDateString();
  const isCompleted = isTaskRecordDone(task, workflowState);
  const overdue = isTaskOverdue(
    { ...task, ...(workflowState ? { statusCategory: workflowState.category } : {}) },
    todayIso,
  );
  const detailActionIds = new Set(
    getTaskActionsForSurface("detail_sheet").map((contract) => contract.id),
  );
  const canEditTitle = Boolean(onUpdateDetails && detailActionIds.has("edit_title"));
  const canEditNotes = Boolean(onUpdateDetails && detailActionIds.has("edit_notes"));
  const canDelete = Boolean(onDeleteTask && detailActionIds.has("delete_task"));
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
          <View style={styles.titleSection}>
            <View style={styles.checkboxHit}>
              <MobileTaskCheckbox
                checked={isCompleted}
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
            task={task}
            todayIso={todayIso}
            isCompleted={isCompleted}
            project={project}
            workflowStates={workflowStates}
            assigneeName={assigneeName}
            delegatedBinding={delegatedBinding}
            onDeferTomorrow={onDeferTomorrow}
            onChangePriority={onChangePriority}
            onChangeStatus={onChangeStatus}
            onOpenDelegate={onOpenDelegate}
            onFilterByProject={onFilterByProject}
          />

          <TaskDetailEditableNotes
            key={task.id}
            noteMarkdown={noteMarkdown}
            onSaveNotes={
              canEditNotes && onUpdateDetails
                ? async (nextNotes) =>
                    (await onUpdateDetails(task, { descriptionMarkdown: nextNotes })) !== false
                : undefined
            }
          />

          <TaskDetailCommentsSection
            taskId={task.id}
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
  checkboxHit: { marginLeft: -10, marginTop: -8 },
  titleWrap: { flex: 1, paddingTop: 2, gap: 6 },
  stateRow: { flexDirection: "row" },
  section: { gap: 8 },
  sectionLabel: { fontWeight: "600" },
  commentCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth, gap: 4 },
  commentNoticeCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth },
  commentAuthor: { fontWeight: "600" },
  dangerZone: { paddingTop: 4 },
});
