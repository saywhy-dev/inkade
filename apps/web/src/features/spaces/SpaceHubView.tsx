import {
  CORE_ENTITY_TYPES,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  SPACE_HUB_TABS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeSpaces, useInkadeSpaceSummary } from "@inkade/client-runtime";
import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@inkade/ui";
import { CheckSquareIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { Suspense, useCallback, useMemo, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { spaceProjectListParams } from "../../lib/projects-query.ts";
import { lazyNamed } from "../../router/lazy-named.ts";
import { SpaceHubEmbedProvider } from "../library/space-hub-embed-context.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { LibraryListSkeleton, TasksListSkeleton } from "../shell/ViewSkeletons.tsx";
import {
  useWorkspaceShellStore,
  type SpaceSchemaDialogEntityType,
} from "../shell/workspace-shell-store.ts";
import type { TasksViewUrlState } from "../tasks/types.ts";
import { SpaceCollaborationTab } from "./SpaceCollaborationTab.tsx";
import { SpaceHubHeader } from "./SpaceHubHeader.tsx";
import { SpaceOverviewDrawer } from "./SpaceOverviewDrawer.tsx";
import { SpaceProjectsTab } from "./SpaceProjectsTab.tsx";
import type { SpaceHubTab, SpaceHubViewProps } from "./types.ts";

const LazyDocumentListView = lazyNamed(
  () => import("../library/DocumentListView.tsx"),
  "DocumentListView",
);
const LazyTasksView = lazyNamed(
  () => import("../tasks/TasksView.tsx"),
  "TasksView",
);

function SpaceEmptyTasksState({
  isReadOnly,
  onCreateTask,
}: {
  readonly isReadOnly: boolean;
  readonly onCreateTask: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <WorkspaceLayout paneManaged>
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Empty
          className="w-full max-w-md py-12"
          data-testid="space-hub-tasks-empty"
          surface="dashed"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>{t("spaceHub.emptyTasksTitle")}</EmptyTitle>
            <EmptyDescription>{t("spaceHub.emptyTasksDesc")}</EmptyDescription>
          </EmptyHeader>
          {!isReadOnly ? (
            <EmptyContent>
              <Button
                data-testid="space-hub-empty-tasks-cta"
                onClick={onCreateTask}
                size="sm"
                type="button"
              >
                <PlusIcon className="size-3.5" />
                <span>{t("spaceHub.emptyTasksCta")}</span>
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    </WorkspaceLayout>
  );
}

function SpaceCollabHeader({
  summary,
}: {
  readonly summary: ReturnType<typeof useInkadeSpaceSummary>["data"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewHeaderBar
      testId="space-collab-header"
      title={
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate font-medium text-foreground">
            {t("spaceHub.tabCollaboration")}
          </span>
          {summary ? (
            <span className="shrink-0 font-mono text-[11px] tabular-nums">
              {`${t("spaceHub.statActiveThreads")}: ${summary.activeThreadCount} · ${t("spaceHub.statOpenAnnotations")}: ${summary.openCommentCount}`}
            </span>
          ) : null}
        </div>
      }
    />
  );
}

function SpaceHubBody({
  activeTab,
  spaceId,
  activeViewId,
  urlState,
  isReadOnly,
  showEmptyTasksState,
  effectiveTaskUrlState,
  summary,
  projectsQuery,
  onTaskUrlStateChange,
  onSelectTab,
  renderDocsTab,
  renderTasksTab,
}: Pick<
  SpaceHubViewProps,
  "spaceId" | "activeViewId" | "urlState" | "renderDocsTab" | "renderTasksTab"
> & {
  readonly activeTab: SpaceHubTab;
  readonly isReadOnly: boolean;
  readonly showEmptyTasksState: boolean;
  readonly effectiveTaskUrlState: TasksViewUrlState;
  readonly summary: ReturnType<typeof useInkadeSpaceSummary>["data"];
  readonly projectsQuery: ReturnType<typeof useInkadeProjects>;
  readonly onTaskUrlStateChange: (patch: Partial<TasksViewUrlState>) => void;
  readonly onSelectTab: (tab: SpaceHubTab) => void;
}): React.ReactElement {
  if (activeTab === SPACE_HUB_TABS.byKey.Docs) {
    if (renderDocsTab) return <>{renderDocsTab()}</>;
    return (
      <Suspense fallback={<LibraryListSkeleton />}>
        <LazyDocumentListView
          activeViewId={activeViewId}
          embeddedInSpaceHub
          spaceId={spaceId}
          urlState={urlState}
        />
      </Suspense>
    );
  }

  if (activeTab === SPACE_HUB_TABS.byKey.Tasks) {
    if (showEmptyTasksState) {
      return (
        <SpaceEmptyTasksState
          isReadOnly={isReadOnly}
          onCreateTask={() =>
            useWorkspaceShellStore.getState().openQuickCapture({
              intent: QUICK_CAPTURE_INTENTS.byKey.Task,
              destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
              spaceId,
            })
          }
        />
      );
    }
    if (renderTasksTab) {
      return <>{renderTasksTab(effectiveTaskUrlState, onTaskUrlStateChange)}</>;
    }
    return (
      <Suspense fallback={<TasksListSkeleton className="px-4 pt-3 lg:px-6" />}>
        <LazyTasksView
          embeddedInSpaceHub
          onUrlStateChange={onTaskUrlStateChange}
          urlState={effectiveTaskUrlState}
        />
      </Suspense>
    );
  }

  if (activeTab === SPACE_HUB_TABS.byKey.Projects) {
    return (
      <SpaceProjectsTab
        isReadOnly={isReadOnly}
        projectsQuery={projectsQuery}
        spaceId={spaceId}
      />
    );
  }

  return (
    <WorkspaceLayout header={<SpaceCollabHeader summary={summary} />} paneManaged>
      <SpaceCollaborationTab
        onBrowseDocs={() => onSelectTab(SPACE_HUB_TABS.byKey.Docs)}
        pinnedDocuments={summary?.pinnedDocuments}
        spaceId={spaceId}
      />
    </WorkspaceLayout>
  );
}

function SpaceHubStatusShell({
  status,
  spaceId,
  onBackToLibrary,
  onRetry,
}: {
  readonly status: "not-found" | "error";
  readonly spaceId: SpaceHubViewProps["spaceId"];
  readonly onBackToLibrary: () => void;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <WorkspaceLayout paneManaged>
      <div
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
        data-testid="space-hub-view"
      >
        {status === "not-found" ? (
          <ViewLoadErrorCard
            description={t("spaceHub.notFoundDesc")}
            detail={spaceId}
            kind="not-found"
            primaryAction={{
              label: t("spaceHub.backToLibrary"),
              onClick: onBackToLibrary,
              testId: "space-hub-not-found-back",
            }}
            testId="space-hub-not-found"
            title={t("spaceHub.notFoundTitle")}
          />
        ) : (
          <ViewLoadErrorCard
            description={t("spaceHub.loadFailedDesc")}
            onRetry={onRetry}
            testId="space-hub-error"
            title={t("spaceHub.loadFailedTitle")}
          />
        )}
      </div>
    </WorkspaceLayout>
  );
}

function useSpaceHubTaskFilters(spaceId: SpaceHubViewProps["spaceId"]) {
  const [taskFilters, setTaskFilters] = useState<Omit<TasksViewUrlState, "space">>({});
  const effectiveTaskUrlState = useMemo<TasksViewUrlState>(
    () => ({ ...taskFilters, space: spaceId }),
    [spaceId, taskFilters],
  );
  const handleTaskUrlStateChange = useCallback((patch: Partial<TasksViewUrlState>) => {
    setTaskFilters((prev) => {
      const { space: _ignored, ...rest } = { ...prev, ...patch };
      return rest;
    });
  }, []);
  return { effectiveTaskUrlState, handleTaskUrlStateChange };
}

/**
 * Domain-centric Space Hub (`/spaces/$spaceId`) uniting Documents, Space-scoped Tasks,
 * Projects, Collaboration (active ADE threads & open entity comments), and an Overview drawer.
 */
export function SpaceHubView({
  spaceId,
  tab,
  activeViewId,
  urlState,
  onTabChange,
  renderDocsTab,
  renderTasksTab,
}: SpaceHubViewProps): React.ReactElement {
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode();
  const spacesQuery = useInkadeSpaces();
  const summaryQuery = useInkadeSpaceSummary(spaceId);
  const projectsQuery = useInkadeProjects(spaceProjectListParams(spaceId));
  const [localTab, setLocalTab] = useState<SpaceHubTab>("docs");
  const [overviewOpen, setOverviewOpen] = useState(false);
  const openSpaceSchemaDialog = useWorkspaceShellStore((s) => s.openSpaceSchemaDialog);
  const { effectiveTaskUrlState, handleTaskUrlStateChange } = useSpaceHubTaskFilters(spaceId);

  const activeTab: SpaceHubTab = tab ?? localTab;
  const currentSpace = useMemo(
    () => (spacesQuery.data ?? []).find((s) => s.id === spaceId) ?? null,
    [spaceId, spacesQuery.data],
  );
  const summary = summaryQuery.data;
  const projectsCount = projectsQuery.data?.length;

  const handleTabChange = useCallback(
    (nextTab: SpaceHubTab) => {
      if (onTabChange) {
        onTabChange(nextTab);
        return;
      }
      setLocalTab(nextTab);
    },
    [onTabChange],
  );

  const showEmptyTasksState = Boolean(
    summary && summary.openTaskCount + summary.completedTaskCount === 0,
  );

  if (!spacesQuery.isPending && spacesQuery.isSuccess && !currentSpace) {
    return <SpaceHubStatusShell onBackToLibrary={() => navigation.openLibrary()} onRetry={() => void spacesQuery.refetch()} spaceId={spaceId} status="not-found" />;
  }
  if (!spacesQuery.isPending && spacesQuery.isError && !currentSpace) {
    return (
      <SpaceHubStatusShell
        onBackToLibrary={() => navigation.openLibrary()}
        onRetry={() => { void spacesQuery.refetch(); void summaryQuery.refetch(); }}
        spaceId={spaceId}
        status="error"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" data-testid="space-hub-view">
      <SpaceHubHeader
        activeTab={activeTab}
        onOpenOverview={() => setOverviewOpen(true)}
        onSelectSpace={(ancestorId) => navigation.openSpace(ancestorId)}
        onTabChange={handleTabChange}
        projectsCount={projectsCount}
        space={currentSpace}
        spaces={spacesQuery.data}
        summary={summary}
      />

      <SpaceHubEmbedProvider value>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <SpaceHubBody
            activeTab={activeTab}
            activeViewId={activeViewId}
            effectiveTaskUrlState={effectiveTaskUrlState}
            isReadOnly={isReadOnly}
            onSelectTab={handleTabChange}
            onTaskUrlStateChange={handleTaskUrlStateChange}
            projectsQuery={projectsQuery}
            renderDocsTab={renderDocsTab}
            renderTasksTab={renderTasksTab}
            showEmptyTasksState={showEmptyTasksState}
            spaceId={spaceId}
            summary={summary}
            urlState={urlState}
          />
        </div>
      </SpaceHubEmbedProvider>

      <SpaceOverviewDrawer
        isReadOnly={isReadOnly}
        onOpenChange={setOverviewOpen}
        onOpenSchemaDialog={() => {
          if (!currentSpace) return;
          let defaultEntityType: SpaceSchemaDialogEntityType = CORE_ENTITY_TYPES.byKey.Document;
          if (activeTab === SPACE_HUB_TABS.byKey.Projects) {
            defaultEntityType = CORE_ENTITY_TYPES.byKey.Project;
          } else if (activeTab === SPACE_HUB_TABS.byKey.Tasks) {
            defaultEntityType = CORE_ENTITY_TYPES.byKey.Task;
          }
          openSpaceSchemaDialog(currentSpace.id, { defaultEntityType });
        }}
        onSelectTab={handleTabChange}
        open={overviewOpen}
        projectsCount={projectsCount}
        space={currentSpace}
        summary={summary}
      />
    </div>
  );
}
