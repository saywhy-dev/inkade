import {
  asDocumentId,
  asEntityCommentId,
  asTaskId,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  getTaskActionsForSurface,
  isTaskOverdue,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type DocumentId,
  type EntityCommentId,
  type EntityLinkRecord,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError, isLikelyNetworkError } from "@inkade/sdk";
import {
  useInkadeThreadBindings,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
} from "@inkade/client-runtime";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ConfirmActionSheet,
  MOBILE_NATIVE_I18N_KEYS,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileHeader,
  MobileRow,
  MobileScreen,
  MobileTaskCheckbox,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { navigateToTab, useMobileBackAction } from "../../navigation/mobile-navigation.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../providers/workspace-data-adapter-context.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
} from "../../shell/deep-link-mapper.ts";
import { useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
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
import type { MobileTaskDetailStatus } from "./useMobileTaskDetail.ts";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

export interface MobileTaskDetailScreenProps {
  readonly taskId: string | undefined;
  readonly commentId?: string | undefined;
  readonly projectId?: string | undefined;
}

function SourceDocumentLinkRow({
  documentId,
  showDivider,
  onOpen,
}: {
  readonly documentId: DocumentId;
  readonly showDivider: boolean;
  readonly onOpen: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const adapter = useMobileWorkspaceDataAdapter();
  const docQuery = useWorkspaceAdapterValue(
    adapter,
    true,
    (activeAdapter) => activeAdapter.documents.get(documentId),
    null,
    `task-source-doc:${documentId}`,
  );
  const title = docQuery.data
    ? resolveDocumentDisplayTitle(docQuery.data, t("document.untitledPlaceholder"))
    : t("document.untitledPlaceholder");

  return (
    <MobileRow
      testID={`task-detail-source-doc-${documentId}`}
      surface="elevated"
      inset="none"
      showDivider={showDivider}
      title={title}
      leading={<DocumentTextIcon size={16} color={theme.colors.statusIconForeground} />}
      trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
      onPress={() => onOpen(documentId)}
    />
  );
}

function resolveWorkspaceIdFromState(
  activeWorkspaceId: ReturnType<typeof useAppStore.getState>["activeWorkspaceId"],
  connection: ReturnType<typeof useAppStore.getState>["connection"],
) {
  if (activeWorkspaceId) return activeWorkspaceId;
  if (connection.status === "connected") return connection.whoami.workspaceId;
  return null;
}

function collectTaskSourceDocIds(
  rawLinks: readonly { readonly dstType: string; readonly dstId: string | null }[] | undefined,
): readonly DocumentId[] {
  if (!rawLinks) return [];
  const seen = new Set<DocumentId>();
  const list: DocumentId[] = [];
  for (const link of rawLinks) {
    if (link.dstType !== CORE_ENTITY_TYPES.byKey.Document || !link.dstId) continue;
    const docId = asDocumentId(link.dstId);
    if (seen.has(docId)) continue;
    seen.add(docId);
    list.push(docId);
  }
  return list;
}

const EMPTY_PROJECTS: readonly ProjectWithTaskStats[] = [];
const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_LINKS: readonly EntityLinkRecord[] = [];

function resolveAdapterTaskDetailStatus(input: {
  readonly taskId: string | undefined;
  readonly task: TaskRecord | null;
  readonly isPending: boolean;
  readonly error: unknown;
  readonly isOnline: boolean;
}): MobileTaskDetailStatus {
  if (!input.taskId) return "idle";
  if (isInkadeApiError(input.error)) {
    if (input.error.status === 403) return "forbidden";
    if (input.error.status === 404) return "not_found";
  }
  if (input.task) {
    return input.task.trashedAt === null ? "ready" : "trashed";
  }
  if (input.isPending) return "loading";
  if (input.error !== null && input.error !== undefined) {
    return !input.isOnline || isLikelyNetworkError(input.error) ? "offline_not_cached" : "error";
  }
  return input.isOnline ? "not_found" : "offline_not_cached";
}

function useTaskDetailScreenData(taskId: string | undefined) {
  const connection = useAppStore((s) => s.connection);
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const remoteCollabEnabled = !isLocalVaultMode && connection.status === "connected";
  const workspaceId = resolveWorkspaceIdFromState(activeWorkspaceId, connection);
  const normalizedTaskId = taskId ? asTaskId(taskId) : undefined;

  const taskQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled && Boolean(normalizedTaskId),
    (activeAdapter) =>
      normalizedTaskId ? activeAdapter.tasks.get(normalizedTaskId) : Promise.resolve(null),
    null,
    `task-detail:${normalizedTaskId ?? "none"}`,
  );
  const taskDetail = useMemo(() => {
    const status = resolveAdapterTaskDetailStatus({
      taskId: normalizedTaskId,
      task: taskQuery.data,
      isPending: taskQuery.isPending,
      error: taskQuery.error,
      isOnline,
    });
    return {
      status,
      task: status === "ready" ? taskQuery.data : null,
      refetch: () => {
        void taskQuery.refetch();
      },
    };
  }, [isOnline, normalizedTaskId, taskQuery]);

  const workflowQuery = useInkadeWorkflowStates({}, { enabled: remoteCollabEnabled });
  const projectsQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.projects.list({ includeArchived: false }),
    EMPTY_PROJECTS,
    "task-detail-projects",
  );
  const spacesQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.spaces.list({ includeArchived: false }),
    EMPTY_SPACES,
    "task-detail-spaces",
  );
  const bindingsQuery = useInkadeThreadBindings({}, { enabled: remoteCollabEnabled });
  const membersQuery = useInkadeWorkspaceMembers(workspaceId ?? undefined, {
    enabled:
      remoteCollabEnabled &&
      isOnline &&
      connection.status === "connected" &&
      connection.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User,
  });
  const sourceLinksQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled && Boolean(taskId),
    (activeAdapter) =>
      taskId
        ? activeAdapter.links.list({
            srcType: CORE_ENTITY_TYPES.byKey.Task,
            srcId: taskId,
            dstType: CORE_ENTITY_TYPES.byKey.Document,
          })
        : Promise.resolve(EMPTY_LINKS),
    EMPTY_LINKS,
    `task-detail-links:${taskId ?? "none"}`,
  );

  const projects = projectsQuery.data;
  const workflowStates = useMemo(() => workflowQuery.data ?? [], [workflowQuery.data]);
  const spaces = spacesQuery.data;
  const bindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);
  const sourceDocIds = useMemo(
    () => collectTaskSourceDocIds(sourceLinksQuery.data),
    [sourceLinksQuery.data],
  );
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const workflowStatesById = useMemo(
    () => new Map(workflowStates.map((s) => [s.id, s])),
    [workflowStates],
  );
  const bindingsById = useMemo(() => new Map(bindings.map((b) => [b.id, b])), [bindings]);
  const memberNameById = useMemo(
    () => new Map((membersQuery.data?.members ?? []).map((m) => [m.userId, m.name || m.email])),
    [membersQuery.data],
  );
  return {
    taskDetail,
    projects,
    workflowStates,
    spaces,
    sourceDocIds,
    projectsById,
    workflowStatesById,
    bindingsById,
    memberNameById,
  };
}

/**
 * Full-screen native detail page for cross-stack task drill-down (`/task/[taskId]`)
 * launched from Tasks List, Agenda, Space Hub, Project Detail, Inbox, Library Highlights,
 * or Search without unmounting or mutating the primary `/(tabs)/tasks` filter or scroll state.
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
  const {
    taskDetail,
    projects,
    workflowStates,
    spaces,
    sourceDocIds,
    projectsById,
    workflowStatesById,
    bindingsById,
    memberNameById,
  } = useTaskDetailScreenData(taskId);
  const actions = useMobileTaskActions();
  const todayIso = useTodayLocalIso();

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const scrollViewRef = useRef<ScrollViewInstance | null>(null);
  const commentsSectionYRef = useRef<number | null>(null);
  const focusedCommentYRef = useRef<number | null>(null);
  const didScrollCommentRef = useRef<string | null>(null);

  const scrollToFocusedComment = useCallback(() => {
    if (!taskId || !commentId) return;
    const sig = `${taskId}:${commentId}`;
    if (didScrollCommentRef.current === sig) return;
    const sectionY = commentsSectionYRef.current;
    const rowY = focusedCommentYRef.current;
    if (sectionY === null || rowY === null) return;
    didScrollCommentRef.current = sig;
    scrollViewRef.current?.scrollTo({
      y: Math.max(0, sectionY + rowY - 24),
      animated: true,
    });
  }, [commentId, taskId]);

  useEffect(() => {
    setConfirmDeleteOpen(false);
    setDeleteError(null);
    commentsSectionYRef.current = null;
    focusedCommentYRef.current = null;
    didScrollCommentRef.current = null;
  }, [commentId, taskId]);

  const task = taskDetail.task;
  const writeAccess = useMobileWriteAccess({
    spaceId: task?.spaceId,
    entityType: "task",
  });
  const canWrite = task ? writeAccess.canWriteInSpace(task.spaceId) : false;

  const fallbackRoute = projectId ? buildMobileProjectRoutePath(projectId) : "/(tabs)/tasks";
  const handleBack = useMobileBackAction(fallbackRoute);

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
    ? (memberNameById.get(task.assigneeId) ?? t("mobile.tasks.assigneeFallback"))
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
        title={project?.name ?? t("mobile.library.taskDetailTitle")}
        subtitle={task.taskKey ?? undefined}
        onBack={handleBack}
        bordered={scrolled}
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          ref={scrollViewRef}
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
                accessibilityLabel={
                  !canWrite
                    ? `${t("tasks.toggleTaskAria", { title: task.title })} (${t("mobile.tasks.readOnlyCheckboxHint")})`
                    : t("tasks.toggleTaskAria", { title: task.title })
                }
                onPress={() => void actions.toggleTaskDone(task, isCompleted)}
              />
            </View>
            <View style={styles.titleWrap}>
              <TaskDetailEditableTitle
                key={task.id}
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
            onChangeMilestone={(target, nextMilestoneId) =>
              void actions.updateTaskMilestone(target, nextMilestoneId)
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
            key={`notes-${task.id}`}
            noteMarkdown={task.descriptionMarkdown.trim()}
            onSaveNotes={
              canEditNotes
                ? async (nextNotes) =>
                    (await actions.updateTaskDetails(task, { descriptionMarkdown: nextNotes })) !==
                    false
                : undefined
            }
          />

          {sourceDocIds.length > 0 ? (
            <MobileCard
              testID="task-detail-source-docs-section"
              surface="elevated"
              padding={14}
              style={styles.sectionCard}
            >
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
                {t("mobile.tasks.sourceDocumentsTitle")}
              </Text>
              {sourceDocIds.map((docId, idx) => (
                <SourceDocumentLinkRow
                  key={docId}
                  documentId={docId}
                  showDivider={idx < sourceDocIds.length - 1}
                  onOpen={(targetDocId) => router.push(buildMobileDocumentRoutePath(targetDocId))}
                />
              ))}
            </MobileCard>
          ) : null}

          <TaskDetailSubtasksSection key={`subtasks-${task.id}`} task={task} visible />

          <View
            onLayout={(event) => {
              commentsSectionYRef.current = event.nativeEvent.layout.y;
              scrollToFocusedComment();
            }}
          >
            <TaskDetailCommentsSection
              key={`comments-${task.id}`}
              taskId={task.id}
              spaceId={task.spaceId}
              visible
              focusedCommentId={focusedCommentId}
              onFocusedCommentLayout={(y) => {
                focusedCommentYRef.current = y;
                scrollToFocusedComment();
              }}
            />
          </View>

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
  sectionCard: {
    gap: 6,
  },
  sectionLabel: {
    fontWeight: "600",
  },
  dangerZone: {
    paddingTop: 8,
  },
});
