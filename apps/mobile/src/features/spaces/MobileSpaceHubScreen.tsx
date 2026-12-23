import {
  COMMENT_STATUS_FILTERS,
  SPACE_HUB_TABS,
  type AdeThreadBinding,
  type DocumentSummary,
  type EntityCommentListItem,
  type PaginatedDocumentListResponse,
  type PaginatedTaskListResponse,
  type ProjectWithTaskStats,
  type SpaceId,
  type SpaceHubTab,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeEntityComments,
  useInkadeSpaceSummary,
  useInkadeThreadBindings,
} from "@inkade/client-runtime";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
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
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../providers/workspace-data-adapter-context.ts";
import { getWorkspaceAdapterEpoch, useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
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
const SPACE_HUB_DOCS_PAGE_SIZE = 50;
const SPACE_HUB_TASKS_PAGE_SIZE = 100;
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];
const EMPTY_COMMENTS: readonly EntityCommentListItem[] = [];
const EMPTY_PROJECTS: readonly ProjectWithTaskStats[] = [];

function useSpaceHubData(spaceId: SpaceId | undefined) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);

  const hubEnabled = isQueryEnabled && Boolean(spaceId) && adapter !== null;
  const remoteCollabEnabled = !isLocalVaultMode && isConnected && Boolean(spaceId);
  const spaceKey = spaceId ? spaceId : "none";
  const adapterMode = adapter ? adapter.mode : "none";
  const adapterEpoch = getWorkspaceAdapterEpoch(adapter);

  const spaceQuery = useWorkspaceAdapterValue(
    adapter,
    hubEnabled,
    (activeAdapter) => (spaceId ? activeAdapter.spaces.get(spaceId) : Promise.resolve(null)),
    null,
    `space-hub-space:${spaceKey}`,
  );
  const docsQueryKey = useMemo(
    () => ["workspace-adapter-space-hub-docs", adapterMode, adapterEpoch, spaceKey] as const,
    [adapterEpoch, adapterMode, spaceKey],
  );
  const docsQuery = useInfiniteQuery<PaginatedDocumentListResponse, Error>({
    queryKey: docsQueryKey,
    enabled: hubEnabled,
    initialPageParam: null as string | null,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ pageParam }) => {
      if (!adapter || !spaceId) {
        return Promise.resolve({ documents: [], total: 0, hasMore: false, nextCursor: null });
      }
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : null;
      return adapter.documents.listPage({ spaceId, trashedOnly: false }, cursor, SPACE_HUB_DOCS_PAGE_SIZE);
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
  const tasksQueryKey = useMemo(
    () => ["workspace-adapter-space-hub-tasks", adapterMode, adapterEpoch, spaceKey] as const,
    [adapterEpoch, adapterMode, spaceKey],
  );
  const tasksQuery = useInfiniteQuery<PaginatedTaskListResponse, Error>({
    queryKey: tasksQueryKey,
    enabled: hubEnabled,
    initialPageParam: null as string | null,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ pageParam }) => {
      if (!adapter || !spaceId) {
        return Promise.resolve({ tasks: [], total: 0, hasMore: false, nextCursor: null });
      }
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return adapter.tasks.listPage({
        spaceId,
        includeCompleted: true,
        limit: SPACE_HUB_TASKS_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
  useEffect(() => {
    if (!hubEnabled || !adapter) return;
    return adapter.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey: docsQueryKey });
      void queryClient.invalidateQueries({ queryKey: tasksQueryKey });
    });
  }, [adapter, docsQueryKey, hubEnabled, queryClient, tasksQueryKey]);
  const projectsQuery = useWorkspaceAdapterValue(
    adapter,
    hubEnabled,
    (activeAdapter) =>
      spaceId
        ? activeAdapter.projects.list({ spaceId, includeArchived: false })
        : Promise.resolve(EMPTY_PROJECTS),
    EMPTY_PROJECTS,
    `space-hub-projects:${spaceKey}`,
  );
  const summaryQuery = useInkadeSpaceSummary(spaceId, { enabled: remoteCollabEnabled });
  const threadsQuery = useInkadeThreadBindings({}, { enabled: remoteCollabEnabled });
  const commentsQuery = useInkadeEntityComments(
    { spaceId, status: COMMENT_STATUS_FILTERS.byKey.Open, limit: SPACE_HUB_COMMENTS_LIMIT },
    { enabled: remoteCollabEnabled },
  );

  const currentSpace = spaceQuery.data;
  const docs = useMemo(() => {
    const out: DocumentSummary[] = [];
    for (const page of docsQuery.data?.pages ?? []) out.push(...page.documents);
    return out;
  }, [docsQuery.data]);
  const tasks = useMemo(() => {
    const out: TaskRecord[] = [];
    for (const page of tasksQuery.data?.pages ?? []) out.push(...page.tasks);
    return out;
  }, [tasksQuery.data]);
  const projects = projectsQuery.data;
  const pinnedDocs = useMemo(
    () =>
      !isLocalVaultMode && summaryQuery.data?.pinnedDocuments
        ? summaryQuery.data.pinnedDocuments
        : docs.filter((doc) => doc.pinned && doc.trashedAt === null),
    [docs, isLocalVaultMode, summaryQuery.data?.pinnedDocuments],
  );
  const summary = isLocalVaultMode ? undefined : summaryQuery.data;
  const commentsTruncated =
    !isLocalVaultMode && (commentsQuery.data?.length ?? 0) >= SPACE_HUB_COMMENTS_LIMIT;
  const collabGroups = useMemo(
    () =>
      !isLocalVaultMode && spaceId
        ? buildSpaceCollaborationGroups({
            spaceId,
            spaceDocs: docs,
            pinnedDocuments: pinnedDocs,
            bindings: threadsQuery.data ?? EMPTY_BINDINGS,
            comments: commentsQuery.data ?? EMPTY_COMMENTS,
            untitledFallback: t("document.untitledPlaceholder"),
          })
        : [],
    [commentsQuery.data, docs, isLocalVaultMode, pinnedDocs, spaceId, t, threadsQuery.data],
  );

  return {
    adapter,
    isLocalVaultMode,
    spaceQuery,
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
    spacePending: spaceQuery.isPending,
    spaceSuccess: !spaceQuery.isPending && spaceQuery.error === null,
    spaceError: spaceQuery.error !== null,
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
  const { isLocalVaultMode, docsQuery, tasksQuery, projectsQuery, commentsQuery, threadsQuery } = hub;
  if (activeTab === SPACE_HUB_TABS.byKey.Docs) {
    return (
      <SpaceHubDocsTab
        documents={hub.docs}
        pinnedDocuments={hub.pinnedDocs}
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
    );
  }
  if (activeTab === SPACE_HUB_TABS.byKey.Tasks) {
    return (
      <SpaceHubTasksTab
        tasks={hub.tasks}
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
        isPending={projectsQuery.isPending}
        isError={projectsQuery.error !== null}
        onRetry={() => void projectsQuery.refetch()}
        hapticsEnabled={hapticsEnabled}
      />
    );
  }
  return (
    <SpaceHubCollabTab
      groups={hub.collabGroups}
      isPending={!isLocalVaultMode && commentsQuery.isPending && threadsQuery.isPending}
      isError={!isLocalVaultMode && commentsQuery.isError && threadsQuery.isError}
      commentsTruncated={hub.commentsTruncated}
      commentsLimit={SPACE_HUB_COMMENTS_LIMIT}
      onRetry={() => {
        if (isLocalVaultMode) return;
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
  const { adapter, isLocalVaultMode, spaceQuery, summaryQuery, docsQuery, tasksQuery, currentSpace, docs, tasks, projects, summary, commentsTruncated, collabGroups } = hub;
  const taskWriteAccess = useMobileWriteAccess({ spaceId, entityType: "task" });

  const openTaskCount = useMemo<number | undefined>(() => {
    if (!tasksQuery.hasNextPage) return partitionSpaceTasks(tasks).open.length;
    return summary?.openTaskCount;
  }, [summary?.openTaskCount, tasks, tasksQuery.hasNextPage]);
  const docsCount = useMemo<number | undefined>(() => {
    if (!docsQuery.hasNextPage) return docs.filter((d) => d.trashedAt === null).length;
    return summary?.documentCount;
  }, [docs, docsQuery.hasNextPage, summary?.documentCount]);
  const collabCount = useMemo<number | undefined>(() => {
    if (isLocalVaultMode) return 0;
    if (summary !== undefined) return resolveSpaceCollaborationCount(summary);
    if (!commentsTruncated) {
      return collabGroups.reduce((acc, g) => acc + g.threads.length + g.comments.length, 0);
    }
    return undefined;
  }, [collabGroups, commentsTruncated, isLocalVaultMode, summary]);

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
    if (!taskWriteAccess.canWrite || !adapter) return;
    void triggerSelectionHaptic(hapticsEnabled);
    void adapter.tasks
      .complete(task.id, task.completedAt === null)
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
            void spaceQuery.refetch();
            if (!isLocalVaultMode) void summaryQuery.refetch();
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
