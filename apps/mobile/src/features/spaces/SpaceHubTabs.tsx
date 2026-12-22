import {
  asProjectId,
  COMMENT_ANCHOR_KINDS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  formatRelativeTime,
  PROJECT_STATUSES,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type ProjectWithTaskStats,
  type SpaceCollabGroup,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { PinIcon } from "@solar-icons/react-native/linear/pin";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { useRouter } from "expo-router";
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  InsetGroup,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileEmptyState,
  MobileProgressBar,
  MobileRow,
  MobileSectionHeader,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveProjectStatusBadgeTone,
  resolveProjectStatusLabelKey,
} from "../projects/project-helpers.ts";
import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  isTaskOverdue,
} from "../tasks/task-helpers.ts";
import { useTodayLocalIso } from "../tasks/useTodayLocalIso.ts";
import {
  computeSpaceProjectStatsRatio,
  partitionSpaceHubDocuments,
  partitionSpaceTasks,
} from "./space-hub-helpers.ts";

function resolveDocKindLabelKey(kind: DocumentKind):
  | "mobile.library.kindArticle"
  | "mobile.library.kindOutline"
  | "mobile.library.kindClip" {
  if (kind === DOCUMENT_KINDS.byKey.Outline) return "mobile.library.kindOutline";
  if (kind === DOCUMENT_KINDS.byKey.Clip) return "mobile.library.kindClip";
  return "mobile.library.kindArticle";
}

export function SpaceHubDocsTab({
  documents,
  pinnedDocuments,
  isPending,
  isError,
  onRetry,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  hapticsEnabled,
}: {
  readonly documents: readonly DocumentSummary[];
  readonly pinnedDocuments: readonly DocumentSummary[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const router = useRouter();
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { pinnedDocs, regularDocs: visibleDocs } = partitionSpaceHubDocuments(
    documents,
    pinnedDocuments,
  );

  if (isPending && visibleDocs.length === 0 && pinnedDocs.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (isError && visibleDocs.length === 0 && pinnedDocs.length === 0) {
    return <MobileEmptyState variant="error" onAction={onRetry} />;
  }
  if (visibleDocs.length === 0 && pinnedDocs.length === 0) {
    return (
      <MobileEmptyState
        testID="space-hub-docs-empty"
        title={t("mobile.spaceHub.emptyTitle")}
        description={t("mobile.spaceHub.emptyDescription")}
        icon={<DocumentTextIcon size={24} color={theme.colors.mutedForeground} />}
      />
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} testID="space-hub-docs-list">
      {pinnedDocs.length > 0 ? (
        <View style={styles.section}>
          <View style={{ paddingHorizontal: theme.spacing.screenX }}>
            <MobileSectionHeader
              title={t("spaceHub.pinnedDocsTitle")}
              count={pinnedDocs.length}
              icon={<PinIcon size={14} color={theme.colors.statusIconForeground} />}
            />
          </View>
          <InsetGroup surface="canvas" inset="screen" testID="space-hub-pinned-group">
            {pinnedDocs.map((doc, idx) => (
              <MobileRow
                key={doc.id}
                testID={`space-hub-pinned-doc-${doc.id}`}
                inset="none"
                surface="canvas"
                title={resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
                subtitle={doc.excerpt || undefined}
                meta={[
                  { key: "kind", label: t(resolveDocKindLabelKey(doc.kind)) },
                  {
                    key: "time",
                    label: formatRelativeTime(doc.updatedAt, { locale: i18n.language }),
                  },
                ]}
                showDivider={idx < pinnedDocs.length - 1}
                trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  router.push(buildMobileDocumentRoutePath(doc.id));
                }}
              />
            ))}
          </InsetGroup>
        </View>
      ) : null}

      {visibleDocs.length > 0 ? (
        <View style={styles.section}>
          <View style={{ paddingHorizontal: theme.spacing.screenX }}>
            <MobileSectionHeader
              title={t("mobile.spaceHub.tabsDocuments")}
              {...(!hasNextPage ? { count: visibleDocs.length } : {})}
              icon={<DocumentTextIcon size={14} color={theme.colors.statusIconForeground} />}
            />
          </View>
          <InsetGroup surface="canvas" inset="screen" testID="space-hub-docs-group">
            {visibleDocs.map((doc, idx) => (
              <MobileRow
                key={doc.id}
                testID={`space-hub-doc-${doc.id}`}
                inset="none"
                surface="canvas"
                title={resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
                subtitle={doc.excerpt || undefined}
                meta={[
                  { key: "kind", label: t(resolveDocKindLabelKey(doc.kind)) },
                  {
                    key: "time",
                    label: formatRelativeTime(doc.updatedAt, { locale: i18n.language }),
                  },
                ]}
                showDivider={idx < visibleDocs.length - 1}
                trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  router.push(buildMobileDocumentRoutePath(doc.id));
                }}
              />
            ))}
          </InsetGroup>
        </View>
      ) : null}

      {hasNextPage && onLoadMore ? (
        <View style={styles.loadMoreWrap}>
          <Text
            testID="space-hub-docs-loaded-count"
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              theme.typography.tabularNums,
              {
                color: theme.colors.mutedForeground,
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
              },
            ]}
          >
            {t("mobile.spaceHub.loadedDocsCount", { count: visibleDocs.length })}
          </Text>
          <MobileButton
            testID="space-hub-docs-load-more"
            variant="outline"
            size="compact"
            label={t("mobile.spaceHub.loadMoreDocuments")}
            loading={isFetchingNextPage}
            onPress={onLoadMore}
          />
        </View>
      ) : null}
    </ScrollView>
  );
}

export function SpaceHubTasksTab({
  tasks,
  isPending,
  isError,
  onRetry,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  canWrite = true,
  onToggleTask,
  hapticsEnabled,
}: {
  readonly tasks: readonly TaskRecord[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly canWrite?: boolean | undefined;
  readonly onToggleTask: (task: TaskRecord) => void;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const router = useRouter();
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const todayIso = useTodayLocalIso();
  const { open, completed } = partitionSpaceTasks(tasks);
  const combined = [...open, ...completed];

  if (isPending && combined.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (isError && combined.length === 0) {
    return <MobileEmptyState variant="error" onAction={onRetry} />;
  }
  if (combined.length === 0) {
    return (
      <MobileEmptyState
        testID="space-hub-tasks-empty"
        title={t("spaceHub.emptyTasksTitle")}
        icon={<CheckSquareIcon size={24} color={theme.colors.mutedForeground} />}
      />
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} testID="space-hub-tasks-list">
      <InsetGroup surface="canvas" inset="screen" testID="space-hub-tasks-group">
        {combined.map((task, idx) => {
          const isCompleted = task.completedAt !== null;
          const overdue = isTaskOverdue(task, todayIso);
          const effectiveDate = getTaskEffectiveDate(task);
          const dateTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
          const dateColor =
            !isCompleted && (dateTone === "overdue" || dateTone === "today")
              ? theme.colors.todayFlag
              : theme.colors.mutedForeground;
          const dateLabel =
            effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate;
          const meta = dateLabel
            ? [
                {
                  key: "date",
                  label: dateLabel,
                  icon: <CalendarMinimalisticIcon size={12} color={dateColor} />,
                },
              ]
            : [
                {
                  key: "time",
                  label: formatRelativeTime(task.updatedAt, { locale: i18n.language }),
                },
              ];
          return (
            <MobileRow
              key={task.id}
              testID={`space-hub-task-${task.id}`}
              inset="none"
              surface="canvas"
              title={
                <NativeInlineMarkdown
                  text={task.title}
                  variant="row"
                  numberOfLines={2}
                  muted={isCompleted}
                  color={isCompleted ? theme.colors.mutedForeground : theme.colors.foreground}
                  style={isCompleted ? styles.completedTitle : undefined}
                />
              }
              meta={meta}
              showDivider={idx < combined.length - 1}
              leading={
                <MobileTaskCheckbox
                  checked={isCompleted}
                  disabled={!canWrite}
                  overdue={overdue}
                  accessibilityLabel={
                    !canWrite
                      ? `${t("tasks.toggleTaskAria", { title: task.title })} (${t("mobile.tasks.readOnlyCheckboxHint")})`
                      : t("tasks.toggleTaskAria", { title: task.title })
                  }
                  onPress={() => onToggleTask(task)}
                />
              }
              trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                router.push(buildMobileTaskRoutePath(task.id));
              }}
            />
          );
        })}
      </InsetGroup>

      {hasNextPage && onLoadMore ? (
        <View style={styles.loadMoreWrap}>
          <Text
            testID="space-hub-tasks-loaded-count"
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              theme.typography.tabularNums,
              {
                color: theme.colors.mutedForeground,
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
              },
            ]}
          >
            {t("mobile.spaceHub.loadedTasksCount", { count: combined.length })}
          </Text>
          <MobileButton
            testID="space-hub-tasks-load-more"
            variant="outline"
            size="compact"
            label={t("mobile.spaceHub.loadMoreTasks")}
            loading={isFetchingNextPage}
            onPress={onLoadMore}
          />
        </View>
      ) : null}
    </ScrollView>
  );
}

export function SpaceHubProjectsTab({
  projects,
  isPending,
  isError,
  onRetry,
  hapticsEnabled,
}: {
  readonly projects: readonly ProjectWithTaskStats[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (isPending && projects.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (isError && projects.length === 0) {
    return <MobileEmptyState variant="error" onAction={onRetry} />;
  }
  if (projects.length === 0) {
    return (
      <MobileEmptyState
        testID="space-hub-projects-empty"
        title={t("projects.emptyTitle")}
        description={t("projects.emptyDesc")}
        icon={<FolderIcon size={24} color={theme.colors.mutedForeground} />}
      />
    );
  }

  return (
    <ScrollView
      contentContainerStyle={[
        styles.scrollContent,
        { paddingHorizontal: theme.spacing.screenX },
      ]}
      testID="space-hub-projects-list"
    >
      {projects.map((project) => {
        const ratio = computeSpaceProjectStatsRatio(project);
        const completed = project.taskStats.completedTaskCount;
        const total = project.taskStats.totalTaskCount;
        return (
          <MobileCard
            key={project.id}
            testID={`space-hub-project-${project.id}`}
            surface="canvas"
            padding={14}
            accessibilityLabel={`${project.keyPrefix} ${project.name}`}
            style={styles.cardGap}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              router.push(buildMobileProjectRoutePath(project.id));
            }}
          >
            <View style={styles.projectTopRow}>
              <MobileBadge label={project.keyPrefix} size="sm" rounded="control" />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
                style={[styles.projectTitle, { color: theme.colors.foreground }]}
              >
                {project.name}
              </Text>
              <MobileBadge
                label={t(resolveProjectStatusLabelKey(project.status))}
                tone={resolveProjectStatusBadgeTone(project.status)}
                size="sm"
              />
            </View>
            {project.summary.trim().length > 0 ? (
              <Text
                numberOfLines={2}
                maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
                style={{
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                }}
              >
                {project.summary.trim()}
              </Text>
            ) : null}
            <MobileProgressBar
              value={ratio}
              tone={project.status === PROJECT_STATUSES.byKey.Completed ? "success" : "accent"}
              height={4}
            />
            <View style={styles.projectMetaRow}>
              <Text
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[
                  theme.typography.tabularNums,
                  {
                    color: theme.colors.mutedForeground,
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                  },
                ]}
              >
                {t("projects.tasksCount", { completed, total })}
              </Text>
              {project.targetDate ? (
                <Text
                  maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                  style={{
                    color: theme.colors.mutedForeground,
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                  }}
                >
                  {project.targetDate}
                </Text>
              ) : null}
            </View>
          </MobileCard>
        );
      })}
    </ScrollView>
  );
}

export function SpaceHubCollabTab({
  groups,
  isPending,
  isError,
  commentsTruncated = false,
  commentsLimit = 100,
  onRetry,
  hapticsEnabled,
}: {
  readonly groups: readonly SpaceCollabGroup[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly commentsTruncated?: boolean | undefined;
  readonly commentsLimit?: number | undefined;
  readonly onRetry: () => void;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (isPending && groups.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (isError && groups.length === 0) {
    return <MobileEmptyState variant="error" onAction={onRetry} />;
  }
  if (groups.length === 0) {
    return (
      <MobileEmptyState
        testID="space-hub-collab-empty"
        title={t("spaceHub.emptyCollabTitle")}
        description={t("spaceHub.emptyCollabDesc")}
        actionLabel={t("spaceHub.viewSpaceAiActivity")}
        onAction={() => navigateToTab(router, "inbox")}
        icon={<StarsMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
      />
    );
  }

  return (
    <ScrollView
      contentContainerStyle={[
        styles.scrollContent,
        { paddingHorizontal: theme.spacing.screenX },
      ]}
      testID="space-hub-collab-list"
    >
      <View style={styles.collabHeaderAction}>
        <MobileButton
          testID="space-hub-collab-threads-btn"
          variant="outline"
          size="compact"
          label={t("spaceHub.viewSpaceAiActivity")}
          icon={<StarsMinimalisticIcon size={15} color={theme.colors.actionTint} />}
          onPress={() => navigateToTab(router, "inbox")}
        />
      </View>

      {commentsTruncated ? (
        <Text
          testID="space-hub-comments-truncated-notice"
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[
            styles.truncationNotice,
            {
              color: theme.colors.mutedForeground,
              fontSize: theme.typography.caption.fontSize,
              lineHeight: theme.typography.caption.lineHeight,
            },
          ]}
        >
          {t("mobile.spaceHub.commentsTruncatedNotice", { count: commentsLimit })}
        </Text>
      ) : null}

      {groups.map((group) => (
        <MobileCard
          key={group.entityKey}
          testID={`space-hub-collab-group-${group.entityId}`}
          surface="canvas"
          padding={14}
          style={styles.cardGap}
        >
          <MobileRow
            inset="none"
            surface="canvas"
            title={group.title}
            showDivider={group.threads.length > 0 || group.comments.length > 0}
            trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              if (group.documentId) {
                router.push(buildMobileDocumentRoutePath(group.documentId));
                return;
              }
              if (group.entityType === CORE_ENTITY_TYPES.byKey.Project) {
                router.push(buildMobileProjectRoutePath(asProjectId(group.entityId)));
                return;
              }
              router.push(buildMobileTaskRoutePath(group.entityId));
            }}
          />

          {group.threads.map((thread) => (
            <MobileRow
              key={thread.id}
              testID={`space-hub-collab-thread-${thread.id}`}
              inset="none"
              surface="canvas"
              title={thread.title}
              subtitle={thread.lastSummary || undefined}
              leading={<StarsMinimalisticIcon size={16} color={theme.colors.actionTint} />}
              showDivider={false}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                navigateToTab(router, "inbox", { threadId: thread.id });
              }}
            />
          ))}

          {group.comments.map((comment) => {
            const quote = comment.anchor?.quote?.trim();
            const primaryText =
              comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && quote ? quote : comment.bodyMarkdown;
            return (
              <MobileRow
                key={comment.id}
                testID={`space-hub-collab-comment-${comment.id}`}
                inset="none"
                surface="canvas"
                title={primaryText}
                leading={<ChatRoundDotsIcon size={15} color={theme.colors.statusIconForeground} />}
                showDivider={false}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  if (group.documentId) {
                    router.push(
                      buildMobileDocumentRoutePath(group.documentId, { commentId: comment.id }),
                    );
                    return;
                  }
                  if (group.entityType === CORE_ENTITY_TYPES.byKey.Project) {
                    router.push(buildMobileProjectRoutePath(asProjectId(group.entityId)));
                    return;
                  }
                  router.push(
                    buildMobileTaskRoutePath(group.entityId, {
                      commentId: comment.id,
                    }),
                  );
                }}
              />
            );
          })}
        </MobileCard>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 40,
    gap: 16,
  },
  section: {
    gap: 10,
  },
  cardGap: {
    gap: 8,
  },
  projectTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  projectTitle: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 21,
    fontWeight: "600",
  },
  projectMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  collabHeaderAction: {
    alignItems: "flex-start",
  },
  loadMoreWrap: {
    alignItems: "center",
    gap: 8,
    paddingTop: 4,
  },
  completedTitle: {
    textDecorationLine: "line-through",
  },
  truncationNotice: {
    paddingHorizontal: 2,
  },
});
