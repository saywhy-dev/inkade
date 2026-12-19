import {
  asEntityCommentId,
  getTaskActionsForSurface,
  isTaskOverdue,
  type AdeThreadBinding,
  type EntityCommentId,
  type ProjectRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
} from "@inkade/sdk/react";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ConfirmActionSheet,
  MOBILE_NATIVE_I18N_KEYS,
  MobileBadge,
  MobileButton,
  MobileHeader,
  MobileScreen,
  MobileTaskCheckbox,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { navigateBackOrFallback, navigateToTab } from "../../navigation/mobile-navigation.ts";
import { buildMobileProjectRoutePath } from "../../shell/deep-link-mapper.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  isTaskRecordDone,
  resolveTaskBinding,
  resolveTaskProject,
} from "./task-helpers.ts";
import { TaskDetailCommentsSection } from "./TaskDetailCommentsSection.tsx";
import {
  TaskDetailEditableNotes,
  TaskDetailEditableTitle,
} from "./TaskDetailEditableSections.tsx";
import { TaskDetailMetaSection } from "./TaskDetailMetaSection.tsx";
import { TaskDetailStateContent } from "./TaskDetailStateSheet.tsx";
import { TaskDetailSubtasksSection } from "./TaskDetailSubtasksSection.tsx";
import { WorkflowStateBadge } from "./TaskMetaBadges.tsx";
import { useMobileTaskActions } from "./useMobileTaskActions.ts";
import { useMobileTaskDetail } from "./useMobileTaskDetail.ts";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

export interface MobileTaskDetailScreenProps {
  readonly taskId: string | undefined;
  readonly commentId?: string | undefined;
  readonly projectId?: string | undefined;
}

/**
 * Full-screen native detail page for cross-stack task drill-down (`/task/[taskId]`)
 * launched from Space Hub, Project Detail, Inbox, Library Highlights, or Search without
 * unmounting or mutating the primary `/(tabs)/tasks` filter state.
 */
export function MobileTaskDetailScreen({
  taskId,
  commentId,
  projectId,
}: MobileTaskDetailScreenProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connection.status === "connected";
  const workspaceId =
    activeWorkspaceId ?? (connection.status === "connected" ? connection.whoami.workspaceId : null);

  const taskDetail = useMobileTaskDetail(taskId, {
    enabled: isConnected,
    isOnline,
  });
  const workflowQuery = useInkadeWorkflowStates({}, { enabled: isConnected });
  const projectsQuery = useInkadeProjects({ includeArchived: false }, { enabled: isConnected });
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const bindingsQuery = useInkadeThreadBindings({}, { enabled: isConnected });
  const membersQuery = useInkadeWorkspaceMembers(workspaceId ?? undefined, {
    enabled: isConnected && isOnline,
  });
  const actions = useMobileTaskActions();
  const todayIso = useTodayLocalIso();

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);

  const task = taskDetail.task;
  const writeAccess = useMobileWriteAccess({
    spaceId: task?.spaceId,
    entityType: "task",
  });
  const canWrite = task ? writeAccess.canWriteInSpace(task.spaceId) : false;

  const fallbackRoute: `/${string}` = projectId
    ? `/project/${encodeURIComponent(projectId)}`
    : "/(tabs)/tasks";

  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const workflowStates = useMemo(() => workflowQuery.data ?? [], [workflowQuery.data]);
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const bindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);

  const projectsById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );
  const workflowStatesById = useMemo(
    () => new Map(workflowStates.map((s) => [s.id, s])),
    [workflowStates],
  );
  const bindingsById = useMemo(
    () => new Map(bindings.map((b) => [b.id, b])),
    [bindings],
  );
  const memberNameById = useMemo(
    () => new Map((membersQuery.data?.members ?? []).map((m) => [m.userId, m.name || m.email])),
    [membersQuery.data],
  );

  const handleBack = (): void => {
    navigateBackOrFallback(router, fallbackRoute);
  };

  if (!taskId) {
    return (
      <MobileScreen surface="groupedCanvas" testID="task-detail-screen">
        <MobileHeader variant="detail" title={t("mobile.library.taskDetailTitle")} onBack={handleBack} />
        <View style={styles.stateCenter}>
          <TaskDetailStateContent status="not_found" onClose={handleBack} onRetry={taskDetail.refetch} />
        </View>
      </MobileScreen>
    );
  }

  if (taskDetail.status !== "ready") {
    const resolvedStatus = taskDetail.status === "idle" ? "loading" : taskDetail.status;
    return (
      <MobileScreen surface="groupedCanvas" testID="task-detail-screen">
        <MobileHeader variant="detail" title={t("mobile.library.taskDetailTitle")} onBack={handleBack} />
        <View style={styles.stateCenter}>
          <TaskDetailStateContent
            status={resolvedStatus}
            onClose={handleBack}
            onRetry={taskDetail.refetch}
          />
        </View>
      </MobileScreen>
    );
  }

  if (!task) {
    return (
      <MobileScreen surface="groupedCanvas" testID="task-detail-screen">
        <MobileHeader variant="detail" title={t("mobile.library.taskDetailTitle")} onBack={handleBack} />
        <View style={styles.stateCenter}>
          <TaskDetailStateContent status="loading" onClose={handleBack} onRetry={taskDetail.refetch} />
        </View>
      </MobileScreen>
    );
  }

  const workflowState = workflowStatesById.get(task.statusId) ?? null;
  const project = resolveTaskProject(task, projectsById);
  const delegatedBinding = resolveTaskBinding(task, bindingsById);
  const assigneeName = task.assigneeId
    ? (memberNameById.get(task.assigneeId) ?? task.assigneeId)
    : null;
  const isCompleted = isTaskRecordDone(task, workflowState);
  const overdue = isTaskOverdue(
    { ...task, ...(workflowState ? { statusCategory: workflowState.category } : {}) },
    todayIso,
  );
  const detailActionIds = new Set(
    getTaskActionsForSurface("detail_sheet").map((contract) => contract.id),
  );
  const canEditTitle = canWrite && detailActionIds.has("edit_title");
  const canEditNotes = canWrite && detailActionIds.has("edit_notes");
  const canDelete = canWrite && detailActionIds.has("delete_task");
  const focusedCommentId: EntityCommentId | null = commentId
    ? asEntityCommentId(commentId)
    : null;

  const handleConfirmDelete = async (): Promise<void> => {
    if (isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const ok = await actions.deleteTask(task);
      if (ok) {
        setConfirmDeleteOpen(false);
        handleBack();
      } else {
        setDeleteError(t("tasks.deleteFailedToast"));
      }
    } catch (error) {
      setDeleteError(formatErrorMessage(error, t));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <MobileScreen surface="groupedCanvas" testID="task-detail-screen">
      <MobileHeader
        variant="detail"
        title={task.taskKey ?? project?.name ?? t("mobile.library.taskDetailTitle")}
        onBack={handleBack}
        bordered={scrolled}
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          testID="task-detail-screen-scroll"
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingHorizontal: theme.spacing.screenX,
              paddingBottom: Math.max(insets.bottom, 16) + 32,
            },
          ]}
          keyboardShouldPersistTaps="handled"
          onScroll={(event) => setScrolled(event.nativeEvent.contentOffset.y > 4)}
          scrollEventThrottle={16}
        >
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
                onPress={() => void actions.toggleTaskDone(task, isCompleted)}
              />
            </View>
            <View style={styles.titleWrap}>
              <TaskDetailEditableTitle
                task={task}
                isCompleted={isCompleted}
                onSaveTitle={
                  canEditTitle
                    ? async (nextTitle) => (await actions.updateTaskDetails(task, { title: nextTitle })) !== false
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
            canWrite={canWrite}
            todayIso={todayIso}
            isCompleted={isCompleted}
            project={project}
            spaces={spaces}
            projects={projects}
            workflowStates={workflowStates}
            assigneeName={assigneeName}
            delegatedBinding={delegatedBinding}
            onDeferTomorrow={(target) => void actions.deferTaskToTomorrow(target)}
            onUpdateDueDate={(target, dueDate) => void actions.updateTaskDueDate(target, dueDate)}
            onUpdateScheduledDate={(target, scheduledDate) =>
              void actions.updateTaskScheduledDate(target, scheduledDate)
            }
            onChangePriority={(target, priority) => void actions.updateTaskPriority(target, priority)}
            onChangeStatus={(target, statusId) => void actions.updateTaskStatus(target, statusId)}
            onChangeProject={(target, nextProjectId) =>
              void actions.updateTaskProject(target, nextProjectId)
            }
            onChangeSpace={(target, nextSpaceId) =>
              void actions.updateTaskSpace(target, nextSpaceId)
            }
            onOpenDelegate={(binding: AdeThreadBinding) => {
              navigateToTab(router, "inbox", { threadId: binding.id });
            }}
            onFilterByProject={(selectedProject: ProjectRecord) => {
              router.push(buildMobileProjectRoutePath(selectedProject.id));
            }}
          />

          <TaskDetailEditableNotes
            noteMarkdown={task.descriptionMarkdown.trim()}
            onSaveNotes={
              canEditNotes
                ? async (nextNotes) =>
                    (await actions.updateTaskDetails(task, { descriptionMarkdown: nextNotes })) !==
                    false
                : undefined
            }
          />

          <TaskDetailSubtasksSection key={`subtasks-${task.id}`} task={task} visible />

          <TaskDetailCommentsSection
            taskId={task.id}
            spaceId={task.spaceId}
            visible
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
                  setConfirmDeleteOpen(true);
                }}
              />
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <ConfirmActionSheet
        visible={confirmDeleteOpen}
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
            setConfirmDeleteOpen(false);
          }
        }}
      />
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  stateCenter: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  scrollContent: {
    paddingTop: 12,
    gap: 16,
  },
  titleSection: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  checkboxHit: {
    paddingTop: 3,
  },
  titleWrap: {
    flex: 1,
    gap: 6,
  },
  stateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dangerZone: {
    paddingTop: 8,
  },
});
