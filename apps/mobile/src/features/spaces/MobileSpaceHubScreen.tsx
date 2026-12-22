import type { SpaceId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInfiniteInkadeTasks,
  useInkadeEntityComments,
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeSpaceSummary,
  useInkadeThreadBindings,
  useLocalFirstTaskMutations,
} from "@inkade/sdk/react";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { useMobileBackAction } from "../../navigation/mobile-navigation.ts";
import { StyleSheet, View } from "react-native";
import {
  MobileEmptyState,
  MobileHeader,
  MobileScreen,
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildSpaceCollaborationGroups,
  partitionSpaceTasks,
  resolveSpaceCollaborationCount,
  type SpaceHubTab,
} from "./space-hub-helpers.ts";
import {
  SpaceHubCollabTab,
  SpaceHubDocsTab,
  SpaceHubProjectsTab,
  SpaceHubTasksTab,
} from "./SpaceHubTabs.tsx";

export interface MobileSpaceHubScreenProps {
  readonly spaceId: SpaceId | undefined;
  readonly initialTab?: SpaceHubTab | undefined;
}

const SPACE_HUB_COMMENTS_LIMIT = 100;

export function MobileSpaceHubScreen({
  spaceId,
  initialTab = "docs",
}: MobileSpaceHubScreenProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [activeTab, setActiveTab] = useState<SpaceHubTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, spaceId]);

  const enabled = isConnected && Boolean(spaceId);
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const summaryQuery = useInkadeSpaceSummary(spaceId, { enabled });
  const docsQuery = useInfiniteInkadeDocuments({ spaceId }, { enabled });
  const tasksQuery = useInfiniteInkadeTasks({ spaceId, includeCompleted: true }, { enabled });
  const projectsQuery = useInkadeProjects({ spaceId, includeArchived: false }, { enabled });
  const threadsQuery = useInkadeThreadBindings({}, { enabled });
  const commentsQuery = useInkadeEntityComments(
    { spaceId, status: "open", limit: SPACE_HUB_COMMENTS_LIMIT },
    { enabled },
  );
  const taskMutations = useLocalFirstTaskMutations();
  const taskWriteAccess = useMobileWriteAccess({ spaceId, entityType: "task" });

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const currentSpace = useMemo(
    () => activeSpaces.find((space) => space.id === spaceId) ?? null,
    [activeSpaces, spaceId],
  );

  const docs = docsQuery.documents;
  const tasks = tasksQuery.tasks;
  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const summary = summaryQuery.data;
  const commentsTruncated = (commentsQuery.data?.length ?? 0) >= SPACE_HUB_COMMENTS_LIMIT;

  const collabGroups = useMemo(
    () =>
      spaceId
        ? buildSpaceCollaborationGroups({
            spaceId,
            spaceDocs: docs,
            pinnedDocuments: summary?.pinnedDocuments ?? [],
            bindings: threadsQuery.data ?? [],
            comments: commentsQuery.data ?? [],
            untitledFallback: t("document.untitledPlaceholder"),
          })
        : [],
    [commentsQuery.data, docs, spaceId, summary?.pinnedDocuments, t, threadsQuery.data],
  );

  const openTaskCount = useMemo<number | undefined>(() => {
    if (summary?.openTaskCount !== undefined) return summary.openTaskCount;
    if (!tasksQuery.hasNextPage) return partitionSpaceTasks(tasks).open.length;
    return undefined;
  }, [summary?.openTaskCount, tasks, tasksQuery.hasNextPage]);
  const docsCount = useMemo<number | undefined>(() => {
    if (summary?.documentCount !== undefined) return summary.documentCount;
    if (!docsQuery.hasNextPage) return docs.filter((d) => d.trashedAt === null).length;
    return undefined;
  }, [docs, docsQuery.hasNextPage, summary?.documentCount]);
  const collabCount = useMemo<number | undefined>(() => {
    if (summary !== undefined) return resolveSpaceCollaborationCount(summary);
    if (!commentsTruncated) {
      return collabGroups.reduce((acc, g) => acc + g.threads.length + g.comments.length, 0);
    }
    return undefined;
  }, [collabGroups, commentsTruncated, summary]);

  const showCollabTab =
    initialTab === "collab" || (collabCount ?? 0) > 0 || collabGroups.length > 0;

  const tabOptions = useMemo<readonly MobileSegmentedOption<SpaceHubTab>[]>(() => {
    const base: MobileSegmentedOption<SpaceHubTab>[] = [
      {
        value: "docs",
        label: t("mobile.spaceHub.tabsDocuments"),
        ...(docsCount !== undefined ? { count: docsCount } : {}),
        testID: "space-hub-tab-docs",
      },
      {
        value: "tasks",
        label: t("mobile.spaceHub.tabsTasks"),
        ...(openTaskCount !== undefined ? { count: openTaskCount } : {}),
        testID: "space-hub-tab-tasks",
      },
      {
        value: "projects",
        label: t("mobile.spaceHub.tabsProjects"),
        count: projects.length,
        testID: "space-hub-tab-projects",
      },
    ];
    if (showCollabTab) {
      base.push({
        value: "collab",
        label: t("mobile.spaceHub.tabsCollaboration"),
        ...(collabCount !== undefined ? { count: collabCount } : {}),
        testID: "space-hub-tab-collab",
      });
    }
    return base;
  }, [collabCount, docsCount, openTaskCount, projects.length, showCollabTab, t]);

  const handleBack = useMobileBackAction("/(tabs)/library");

  const handleToggleTask = (task: TaskRecord): void => {
    if (!taskWriteAccess.canWrite) return;
    void triggerSelectionHaptic(hapticsEnabled);
    void taskMutations.complete
      .mutateAsync({
        taskId: task.id,
        completed: task.completedAt === null,
        baseVersion: task.version,
      })
      .then(() => {
        showToast({ message: t("mobile.tasks.statusUpdatedToast"), tone: "success" });
      })
      .catch((err) => {
        showToast({ message: formatErrorMessage(err, t), tone: "error" });
      });
  };

  if (!spaceId || (!spacesQuery.isPending && spacesQuery.isSuccess && !currentSpace)) {
    return (
      <MobileScreen surface="groupedCanvas" testID="space-hub-screen">
        <MobileHeader
          variant="detail"
          title={t("mobile.spaceHub.title")}
          onBack={handleBack}
          testID="space-hub-header"
        />
        <MobileEmptyState
          testID="space-hub-not-found"
          title={t("mobile.spaceHub.notFoundTitle")}
          description={t("mobile.spaceHub.notFoundDescription")}
          actionLabel={t("mobile.spaceHub.backToLibrary")}
          onAction={() => router.replace("/(tabs)/library")}
          icon={<FolderIcon size={24} color={theme.colors.mutedForeground} />}
        />
      </MobileScreen>
    );
  }

  if (!spacesQuery.isPending && spacesQuery.isError && !currentSpace) {
    return (
      <MobileScreen surface="groupedCanvas" testID="space-hub-screen">
        <MobileHeader
          variant="detail"
          title={t("mobile.spaceHub.title")}
          onBack={handleBack}
          testID="space-hub-header"
        />
        <MobileEmptyState
          testID="space-hub-error"
          variant="error"
          title={t("mobile.spaceHub.loadFailed")}
          onAction={() => {
            void spacesQuery.refetch();
            void summaryQuery.refetch();
          }}
        />
      </MobileScreen>
    );
  }

  return (
    <MobileScreen surface="groupedCanvas" testID="space-hub-screen">
      <MobileHeader
        variant="detail"
        title={currentSpace?.name ?? t("mobile.spaceHub.title")}
        onBack={handleBack}
        testID="space-hub-header"
      />

      <View style={[styles.tabsWrap, { backgroundColor: theme.colors.canvas }]}>
        <MobileSegmentedControl
          testID="space-hub-tabs"
          variant="underline"
          options={tabOptions}
          value={activeTab}
          onChange={setActiveTab}
          accessibilityLabel={currentSpace?.name ?? t("mobile.spaceHub.title")}
        />
      </View>

      <View style={styles.body}>
        {activeTab === "docs" ? (
          <SpaceHubDocsTab
            documents={docs}
            pinnedDocuments={summary?.pinnedDocuments ?? []}
            isPending={docsQuery.isPending}
            isError={docsQuery.isError}
            onRetry={() => void docsQuery.refetch()}
            hasNextPage={docsQuery.hasNextPage}
            isFetchingNextPage={docsQuery.isFetchingNextPage}
            onLoadMore={() => {
              if (docsQuery.hasNextPage && !docsQuery.isFetchingNextPage) {
                void docsQuery.fetchNextPage();
              }
            }}
            hapticsEnabled={hapticsEnabled}
          />
        ) : null}
        {activeTab === "tasks" ? (
          <SpaceHubTasksTab
            tasks={tasks}
            isPending={tasksQuery.isPending}
            isError={tasksQuery.isError}
            onRetry={() => void tasksQuery.refetch()}
            hasNextPage={tasksQuery.hasNextPage}
            isFetchingNextPage={tasksQuery.isFetchingNextPage}
            onLoadMore={() => {
              if (tasksQuery.hasNextPage && !tasksQuery.isFetchingNextPage) {
                void tasksQuery.fetchNextPage();
              }
            }}
            canWrite={taskWriteAccess.canWrite}
            onToggleTask={handleToggleTask}
            hapticsEnabled={hapticsEnabled}
          />
        ) : null}
        {activeTab === "projects" ? (
          <SpaceHubProjectsTab
            projects={projects}
            isPending={projectsQuery.isPending}
            isError={projectsQuery.isError}
            onRetry={() => void projectsQuery.refetch()}
            hapticsEnabled={hapticsEnabled}
          />
        ) : null}
        {activeTab === "collab" ? (
          <SpaceHubCollabTab
            groups={collabGroups}
            isPending={commentsQuery.isPending && threadsQuery.isPending}
            isError={commentsQuery.isError && threadsQuery.isError}
            commentsTruncated={commentsTruncated}
            commentsLimit={SPACE_HUB_COMMENTS_LIMIT}
            onRetry={() => {
              void commentsQuery.refetch();
              void threadsQuery.refetch();
            }}
            hapticsEnabled={hapticsEnabled}
          />
        ) : null}
      </View>
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  tabsWrap: {
    width: "100%",
  },
  body: {
    flex: 1,
  },
});
