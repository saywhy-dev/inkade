import {
  COMMENT_STATUS_FILTERS,
  SPACE_HUB_TABS,
  type AdeThreadBinding,
  type SpaceHubTab,
  DocumentSummary,
  EntityCommentListItem,
  ProjectWithTaskStats,
  Space,
  SpaceId,
  TaskRecord,
} from "@inkade/core";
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
} from "@inkade/client-runtime";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import {
  readLocalVaultSpaceHubData,
  useLocalVaultReplicaValue,
  type LocalVaultSpaceHubData,
} from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildSpaceCollaborationGroups,
  partitionSpaceTasks,
  resolveSpaceCollaborationCount,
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
const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_DOCS: readonly DocumentSummary[] = [];
const EMPTY_PROJECTS: readonly ProjectWithTaskStats[] = [];
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];
const EMPTY_COMMENTS: readonly EntityCommentListItem[] = [];
const EMPTY_LOCAL_SPACE_HUB: LocalVaultSpaceHubData = {
  space: null,
  childSpaces: [],
  documents: [],
  tasks: [],
  projects: [],
};

function useSpaceHubData(spaceId: SpaceId | undefined) {
  const { t } = useInkadeTranslation();
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const localVaultSession = useOptionalLocalVaultSession();

  const remoteEnabled = !isLocalOnly && isConnected && Boolean(spaceId);
  const spacesQuery = useInkadeSpaces({ enabled: !isLocalOnly && isConnected });
  const summaryQuery = useInkadeSpaceSummary(spaceId, { enabled: remoteEnabled });
  const docsQuery = useInfiniteInkadeDocuments({ spaceId }, { enabled: remoteEnabled });
  const tasksQuery = useInfiniteInkadeTasks({ spaceId, includeCompleted: true }, { enabled: remoteEnabled });
  const projectsQuery = useInkadeProjects({ spaceId, includeArchived: false }, { enabled: remoteEnabled });
  const threadsQuery = useInkadeThreadBindings({}, { enabled: remoteEnabled });
  const commentsQuery = useInkadeEntityComments(
    { spaceId, status: COMMENT_STATUS_FILTERS.byKey.Open, limit: SPACE_HUB_COMMENTS_LIMIT },
    { enabled: remoteEnabled },
  );
  const localHubReader = useCallback(
    (replica: LocalReplicaStore) =>
      spaceId ? readLocalVaultSpaceHubData(replica, spaceId) : Promise.resolve(EMPTY_LOCAL_SPACE_HUB),
    [spaceId],
  );
  const localHub = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled && Boolean(spaceId),
    localHubReader,
    EMPTY_LOCAL_SPACE_HUB,
    `space-hub:${spaceId ? spaceId : "none"}`,
  );

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? EMPTY_SPACES),
    [spacesQuery.data],
  );
  const currentSpace = useMemo(() => {
    if (isLocalOnly) return localHub.data.space;
    return activeSpaces.find((space) => space.id === spaceId) ?? null;
  }, [activeSpaces, isLocalOnly, localHub.data.space, spaceId]);
  const docs = isLocalOnly ? localHub.data.documents : docsQuery.documents;
  const tasks = isLocalOnly ? localHub.data.tasks : tasksQuery.tasks;
  const projects = useMemo(
    () => (isLocalOnly ? localHub.data.projects : (projectsQuery.data ?? EMPTY_PROJECTS)),
    [isLocalOnly, localHub.data.projects, projectsQuery.data],
  );
  const pinnedDocs = useMemo(
    () =>
      isLocalOnly
        ? docs.filter((doc) => doc.pinned && doc.trashedAt === null)
        : (summaryQuery.data?.pinnedDocuments ?? EMPTY_DOCS),
    [docs, isLocalOnly, summaryQuery.data?.pinnedDocuments],
  );
  const summary = isLocalOnly ? undefined : summaryQuery.data;
  const commentsTruncated =
    !isLocalOnly && (commentsQuery.data?.length ?? 0) >= SPACE_HUB_COMMENTS_LIMIT;
  const collabGroups = useMemo(
    () =>
      !isLocalOnly && spaceId
        ? buildSpaceCollaborationGroups({
            spaceId,
            spaceDocs: docs,
            pinnedDocuments: pinnedDocs,
            bindings: threadsQuery.data ?? EMPTY_BINDINGS,
            comments: commentsQuery.data ?? EMPTY_COMMENTS,
            untitledFallback: t("document.untitledPlaceholder"),
          })
        : [],
    [commentsQuery.data, docs, isLocalOnly, pinnedDocs, spaceId, t, threadsQuery.data],
  );

  return {
    isLocalOnly,
    localVaultSession,
    localHub,
    spacesQuery,
    summaryQuery,
    docsQuery,
    tasksQuery,
    projectsQuery,
    threadsQuery,
    commentsQuery,
    currentSpace,
    docs,
    tasks,
    projects,
    pinnedDocs,
    summary,
    commentsTruncated,
    collabGroups,
    spacePending: isLocalOnly ? localHub.isPending : spacesQuery.isPending,
    spaceSuccess: isLocalOnly
      ? !localHub.isPending && localHub.error === null
      : spacesQuery.isSuccess,
    spaceError: isLocalOnly ? localHub.error !== null : spacesQuery.isError,
  };
}

function SpaceHubTabBody({
  activeTab,
  hub,
  canWriteTasks,
  onToggleTask,
  hapticsEnabled,
}: {
  readonly activeTab: SpaceHubTab;
  readonly hub: ReturnType<typeof useSpaceHubData>;
  readonly canWriteTasks: boolean;
  readonly onToggleTask: (task: TaskRecord) => void;
  readonly hapticsEnabled: boolean;
}): React.ReactElement | null {
  const { isLocalOnly, localHub, docsQuery, tasksQuery, projectsQuery, commentsQuery, threadsQuery } =
    hub;
  if (activeTab === SPACE_HUB_TABS.byKey.Docs) {
    return (
      <SpaceHubDocsTab
        documents={hub.docs}
        pinnedDocuments={hub.pinnedDocs}
        isPending={isLocalOnly ? localHub.isPending : docsQuery.isPending}
        isError={isLocalOnly ? localHub.error !== null : docsQuery.isError}
        onRetry={() => void (isLocalOnly ? localHub.refetch() : docsQuery.refetch())}
        hasNextPage={!isLocalOnly && docsQuery.hasNextPage}
        isFetchingNextPage={!isLocalOnly && docsQuery.isFetchingNextPage}
        onLoadMore={() => {
          if (!isLocalOnly && docsQuery.hasNextPage && !docsQuery.isFetchingNextPage) {
            void docsQuery.fetchNextPage();
          }
        }}
        hapticsEnabled={hapticsEnabled}
      />
    );
  }
  if (activeTab === SPACE_HUB_TABS.byKey.Tasks) {
    return (
      <SpaceHubTasksTab
        tasks={hub.tasks}
        isPending={isLocalOnly ? localHub.isPending : tasksQuery.isPending}
        isError={isLocalOnly ? localHub.error !== null : tasksQuery.isError}
        onRetry={() => void (isLocalOnly ? localHub.refetch() : tasksQuery.refetch())}
        hasNextPage={!isLocalOnly && tasksQuery.hasNextPage}
        isFetchingNextPage={!isLocalOnly && tasksQuery.isFetchingNextPage}
        onLoadMore={() => {
          if (!isLocalOnly && tasksQuery.hasNextPage && !tasksQuery.isFetchingNextPage) {
            void tasksQuery.fetchNextPage();
          }
        }}
        canWrite={canWriteTasks}
        onToggleTask={onToggleTask}
        hapticsEnabled={hapticsEnabled}
      />
    );
  }
  if (activeTab === SPACE_HUB_TABS.byKey.Projects) {
    return (
      <SpaceHubProjectsTab
        projects={hub.projects}
        isPending={isLocalOnly ? localHub.isPending : projectsQuery.isPending}
        isError={isLocalOnly ? localHub.error !== null : projectsQuery.isError}
        onRetry={() => void (isLocalOnly ? localHub.refetch() : projectsQuery.refetch())}
        hapticsEnabled={hapticsEnabled}
      />
    );
  }
  return (
    <SpaceHubCollabTab
      groups={hub.collabGroups}
      isPending={!isLocalOnly && commentsQuery.isPending && threadsQuery.isPending}
      isError={!isLocalOnly && commentsQuery.isError && threadsQuery.isError}
      commentsTruncated={hub.commentsTruncated}
      commentsLimit={SPACE_HUB_COMMENTS_LIMIT}
      onRetry={() => {
        if (isLocalOnly) return;
        void commentsQuery.refetch();
        void threadsQuery.refetch();
      }}
      hapticsEnabled={hapticsEnabled}
    />
  );
}

export function MobileSpaceHubScreen({
  spaceId,
  initialTab = SPACE_HUB_TABS.byKey.Docs,
}: MobileSpaceHubScreenProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [activeTab, setActiveTab] = useState<SpaceHubTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, spaceId]);

  const hub = useSpaceHubData(spaceId);
  const { isLocalOnly, localVaultSession, localHub, spacesQuery, summaryQuery, docsQuery, tasksQuery, currentSpace, docs, tasks, projects, summary, commentsTruncated, collabGroups } = hub;
  const taskMutations = useLocalFirstTaskMutations();
  const taskWriteAccess = useMobileWriteAccess({ spaceId, entityType: "task" });

  const openTaskCount = useMemo<number | undefined>(() => {
    if (isLocalOnly || !tasksQuery.hasNextPage) return partitionSpaceTasks(tasks).open.length;
    return summary?.openTaskCount;
  }, [isLocalOnly, summary?.openTaskCount, tasks, tasksQuery.hasNextPage]);
  const docsCount = useMemo<number | undefined>(() => {
    if (isLocalOnly || !docsQuery.hasNextPage) return docs.filter((d) => d.trashedAt === null).length;
    return summary?.documentCount;
  }, [docs, docsQuery.hasNextPage, isLocalOnly, summary?.documentCount]);
  const collabCount = useMemo<number | undefined>(() => {
    if (isLocalOnly) return 0;
    if (summary !== undefined) return resolveSpaceCollaborationCount(summary);
    if (!commentsTruncated) {
      return collabGroups.reduce((acc, g) => acc + g.threads.length + g.comments.length, 0);
    }
    return undefined;
  }, [collabGroups, commentsTruncated, isLocalOnly, summary]);

  const showCollabTab =
    initialTab === SPACE_HUB_TABS.byKey.Collab || (collabCount ?? 0) > 0 || collabGroups.length > 0;

  const tabOptions = useMemo<readonly MobileSegmentedOption<SpaceHubTab>[]>(() => {
    const base: MobileSegmentedOption<SpaceHubTab>[] = [
      {
        value: SPACE_HUB_TABS.byKey.Docs,
        label: t("mobile.spaceHub.tabsDocuments"),
        ...(docsCount !== undefined ? { count: docsCount } : {}),
        testID: "space-hub-tab-docs",
      },
      {
        value: SPACE_HUB_TABS.byKey.Tasks,
        label: t("mobile.spaceHub.tabsTasks"),
        ...(openTaskCount !== undefined ? { count: openTaskCount } : {}),
        testID: "space-hub-tab-tasks",
      },
      {
        value: SPACE_HUB_TABS.byKey.Projects,
        label: t("mobile.spaceHub.tabsProjects"),
        count: projects.length,
        testID: "space-hub-tab-projects",
      },
    ];
    if (showCollabTab) {
      base.push({
        value: SPACE_HUB_TABS.byKey.Collab,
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
    const pending = isLocalOnly
      ? localVaultSession?.writer.toggleTaskCompleted(task.id, task.completedAt === null)
      : taskMutations.complete.mutateAsync({
          taskId: task.id,
          completed: task.completedAt === null,
          baseVersion: task.version,
        });
    if (!pending) return;
    void pending
      .then(() => {
        showToast({ message: t("mobile.tasks.statusUpdatedToast"), tone: "success" });
      })
      .catch((err) => {
        showToast({ message: formatErrorMessage(err, t), tone: "error" });
      });
  };

  if (!spaceId || (!hub.spacePending && hub.spaceSuccess && !currentSpace)) {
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

  if (!hub.spacePending && hub.spaceError && !currentSpace) {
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
            if (isLocalOnly) {
              void localHub.refetch();
              return;
            }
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
        <SpaceHubTabBody
          activeTab={activeTab}
          hub={hub}
          canWriteTasks={taskWriteAccess.canWrite}
          onToggleTask={handleToggleTask}
          hapticsEnabled={hapticsEnabled}
        />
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
