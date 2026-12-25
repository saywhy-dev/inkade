import {
  CORE_ENTITY_TYPES,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  TASKS_VIEW_MODES,
  type DocumentId,
  type DocumentSummary,
  type TaskRecord,
  type ProjectId,
  type ProjectWithTaskStats,
  type Space,
  type TasksGroupFilter,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeProject,
  useInkadeSpaces,
  useInkadeTasks,
  useLocalFirstCreateDocument,
  useLocalFirstEntityLinkMutations,
  useLocalFirstProjectMutations,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  PaneHeader,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  SpaceColorBadge,
  SpaceIcon,
} from "@inkade/ui";
import { ArrowLeftIcon, SettingsIcon } from "@inkade/ui/icons";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import {
  type AppHistoryRouter,
  getAppHistoryService,
} from "../shell/app-history.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import type { ProjectDetailTab } from "../shell/route-search.ts";
import {
  buildCurrentRouteRestoreKey,
  hasSameOriginInAppHistory,
  navigateBackOrFallback,
  recordWorkspaceListSnapshot,
  useRegisterRouteSnapshotCapturer,
  useWorkspaceListReturnRestore,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { ProjectDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { TasksViewBody } from "../tasks/TasksView.tsx";
import type { TasksViewUrlState } from "../tasks/types.ts";
import { ProjectMainDocumentSection } from "./ProjectMainDocumentSection.tsx";
import { ProjectMilestonesSection } from "./ProjectMilestonesSection.tsx";
import { ProjectRelatedDocumentsSection } from "./ProjectRelatedDocumentsSection.tsx";
import { ProjectSettingsDrawer, type ProjectUpdatePatch } from "./ProjectSettingsDrawer.tsx";
import {
  buildProjectRelatedDocumentLink,
  createAndBindProjectMainDocument,
} from "./project-documents.ts";
import { getProjectStatusLabelKey, getProjectStatusStyle } from "./project-presenters.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface ProjectDetailViewProps {
  readonly projectId: ProjectId;
  readonly tab?: ProjectDetailTab | undefined;
  readonly onTabChange?: ((tab: ProjectDetailTab) => void) | undefined;
  readonly taskUrlState?: TasksViewUrlState | undefined;
  readonly onTaskUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
}

function ProjectCampaignHeader({
  project,
  isReadOnly,
  backLabel,
  onBack,
  onOpenSettings,
  onOpenSpace,
  space,
}: {
  readonly project: ProjectWithTaskStats;
  readonly isReadOnly: boolean;
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenSpace: (spaceId: Space["id"]) => void;
  readonly space: Space | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusStyle = getProjectStatusStyle(project.status);
  const total = project.taskStats.totalTaskCount;
  const completed = project.taskStats.completedTaskCount;
  const progressPercent = total > 0 ? Math.round((completed / total) * 100) : 0;

  return (
    <PaneHeader
      actions={
        !isReadOnly ? (
          <Button data-testid="project-settings-btn" onClick={onOpenSettings} size="xs" type="button" variant="outline">
            <SettingsIcon className="size-3.5" />
            <span className="hidden lg:inline">{t("projects.settingsTitle")}</span>
          </Button>
        ) : null
      }
      className="gap-2 px-3 lg:px-4"
      data-testid="project-detail-header"
      seamGroup="project"
    >
      <Button
        aria-label={backLabel}
        onClick={onBack}
        size="icon-xs"
        title={backLabel}
        type="button"
        variant="ghost"
      >
        <ArrowLeftIcon className="size-3.5" />
      </Button>
      <SpaceColorBadge color={project.color} size="sm" />
      <Badge className="font-mono text-muted-foreground" size="sm" variant="secondary">{project.keyPrefix}</Badge>
      <h1 className="min-w-0 max-w-64 truncate text-sm font-semibold text-foreground">{project.name}</h1>
      <Badge className={statusStyle.badgeClass} size="sm" variant="outline">{t(getProjectStatusLabelKey(project.status))}</Badge>
      <div className="flex min-w-32 flex-1 items-center gap-2" data-testid="project-progress">
        <div className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progressPercent}%` }} />
        </div>
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums" data-testid="project-detail-authoritative-count">
          {t("projects.tasksCount", { completed, total })}
        </span>
      </div>
      {project.targetDate ? <span className="hidden shrink-0 text-[11px] text-muted-foreground tabular-nums xl:inline">{project.targetDate}</span> : null}
      {space ? (
        <button
          className="hidden cursor-pointer items-center gap-1.5 rounded-md bg-muted/40 px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground xl:inline-flex"
          onClick={() => onOpenSpace(space.id)}
          type="button"
        >
          <SpaceIcon color={space.color} icon={space.icon} size="xs" />
          <span className="max-w-24 truncate">{space.name}</span>
        </button>
      ) : null}
    </PaneHeader>
  );
}

function useCreateProjectMainDocument({
  createDocumentMutation,
  linkMutations,
  navigation,
  projectMutations,
  t,
}: {
  readonly createDocumentMutation: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly linkMutations: ReturnType<typeof useLocalFirstEntityLinkMutations>;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly projectMutations: ReturnType<typeof useLocalFirstProjectMutations>;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}) {
  const [creatingMainDoc, setCreatingMainDoc] = useState(false);
  const createMainDocument = async (project: ProjectWithTaskStats): Promise<void> => {
    setCreatingMainDoc(true);
    try {
      const documentId = await createAndBindProjectMainDocument(project, t("common.untitled"), {
        createDocument: async (input) => (await createDocumentMutation.mutateAsync(input)).document,
        updateProject: (patch) =>
          projectMutations.update.mutateAsync({ projectId: project.id, patch, baseVersion: project.version }),
        linkDocument: (createdId) =>
          linkMutations.create.mutateAsync({ input: buildProjectRelatedDocumentLink(project.id, createdId) }),
      });
      navigation.openDocument(documentId);
    } catch (err) {
      inkadeNotifier.error(t("projects.mainDocumentCreateFailed"), err);
    } finally {
      setCreatingMainDoc(false);
    }
  };
  return { createMainDocument, creatingMainDoc };
}

function useProjectCampaignData(projectId: ProjectId) {
  const projectQuery = useInkadeProject(projectId);
  const spacesQuery = useInkadeSpaces();
  const project = projectQuery.data;
  const docsQuery = useInkadeDocuments(
    { spaceId: project?.spaceId, kind: DOCUMENT_KINDS.byKey.Article, limit: 100 },
    { enabled: Boolean(project?.spaceId) },
  );
  const spaceArticles = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const space = useMemo(
    () => (spacesQuery.data ?? []).find((s) => s.id === project?.spaceId),
    [project?.spaceId, spacesQuery.data],
  );
  return { project, projectQuery, space, spaceArticles };
}


function ProjectDetailTabs({
  activeTab,
  onChange,
}: {
  readonly activeTab: ProjectDetailTab;
  readonly onChange: (tab: ProjectDetailTab) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex shrink-0 items-center border-b border-border/60 px-4 py-1.5 lg:px-6">
      <SegmentedControl aria-label={t("projects.title")} size="sm">
        <SegmentedControlItem
          data-testid="project-detail-tab-tasks"
          id="project-detail-tab-tasks"
          onClick={() => onChange("tasks")}
          pressed={activeTab === "tasks"}
        >
          {t("projects.tasksSectionTitle")}
        </SegmentedControlItem>
        <SegmentedControlItem
          data-testid="project-detail-tab-overview"
          id="project-detail-tab-overview"
          onClick={() => onChange("overview")}
          pressed={activeTab === "overview"}
        >
          {t("projects.overviewTabLabel")}
        </SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

const LAST_PROJECT_TAB_MEMORY = new Map<ProjectId, ProjectDetailTab>();

function ProjectOverviewCanvas({
  creatingMainDoc,
  flushMainDocRef,
  isReadOnly,
  onBindDocument,
  onCreateMainDocument,
  project,
  scrollViewportRef,
  spaceArticles,
  tasks,
}: {
  readonly creatingMainDoc: boolean;
  readonly flushMainDocRef: React.MutableRefObject<(() => Promise<void>) | null>;
  readonly isReadOnly: boolean;
  readonly onBindDocument: (documentId: DocumentId) => void;
  readonly onCreateMainDocument: () => void;
  readonly project: ProjectWithTaskStats;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly spaceArticles: readonly DocumentSummary[];
  readonly tasks: readonly TaskRecord[];
}): React.ReactElement {
  return (
    <ScrollArea className="min-h-0 flex-1" lockAxis="x" viewportRef={scrollViewportRef}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5 lg:px-6">
        <ProjectMainDocumentSection
          creating={creatingMainDoc}
          flushRef={flushMainDocRef}
          onCreateMainDocument={onCreateMainDocument}
          onBindDocument={onBindDocument}
          project={project}
          readonly={isReadOnly}
        />
        <div className="border-t border-border/60" />
        <ProjectRelatedDocumentsSection project={project} readonly={isReadOnly} spaceArticles={spaceArticles} />
        <div className="border-t border-border/60" />
        <ProjectMilestonesSection projectId={project.id} readonly={isReadOnly} tasks={tasks} />
      </div>
    </ScrollArea>
  );
}

export function ProjectDetailView({
  projectId,
  tab,
  onTabChange,
  taskUrlState,
  onTaskUrlStateChange,
}: ProjectDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode();
  const createDocumentMutation = useLocalFirstCreateDocument();
  const projectMutations = useLocalFirstProjectMutations();
  const linkMutations = useLocalFirstEntityLinkMutations();
  const { project, projectQuery, space, spaceArticles } = useProjectCampaignData(projectId);
  const tasksQuery = useInkadeTasks(
    { includeCompleted: true, limit: 200, ...(project ? { projectId: project.id } : {}) },
    { enabled: Boolean(project) },
  );
  const [localTab, setLocalTab] = useState<ProjectDetailTab>(
    () => tab ?? LAST_PROJECT_TAB_MEMORY.get(projectId) ?? "tasks",
  );
  const activeTab: ProjectDetailTab = onTabChange ? (tab ?? "tasks") : localTab;
  const overviewScrollRef = useRef<HTMLDivElement | null>(null);
  const flushMainDocRef = useRef<(() => Promise<void>) | null>(null);
  const restoreKey = buildCurrentRouteRestoreKey();
  useRegisterRouteSnapshotCapturer(restoreKey, () => {
    if (activeTab !== "overview") return null;
    return {
      kind: "list",
      scrollTop: overviewScrollRef.current?.scrollTop ?? 0,
      anchorId: null,
    };
  });
  useWorkspaceListReturnRestore({
    restoreKey,
    isReady: Boolean(project) && activeTab === "overview",
    getScrollContainer: () => overviewScrollRef.current,
  });
  const handleSelectTab = (nextTab: ProjectDetailTab): void => {
    LAST_PROJECT_TAB_MEMORY.set(projectId, nextTab);
    if (activeTab === "overview" && nextTab !== "overview") {
      void flushMainDocRef.current?.();
      recordWorkspaceListSnapshot(restoreKey, {
        scrollTop: overviewScrollRef.current?.scrollTop ?? 0,
        anchorId: null,
      });
    }
    if (!onTabChange) setLocalTab(nextTab);
    onTabChange?.(nextTab);
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSpaceSchemaDialog = useWorkspaceShellStore((s) => s.openSpaceSchemaDialog);
  const { createMainDocument, creatingMainDoc } = useCreateProjectMainDocument({
    createDocumentMutation,
    linkMutations,
    navigation,
    projectMutations,
    t,
  });

  useEffect(() => {
    if (!project) return;
    if (project.archivedAt !== null) setSettingsOpen(false);
  }, [project]);

  const router = useRouter({ warn: false }) as AppHistoryRouter | undefined;
  const canGoBackInHistory = hasSameOriginInAppHistory(router ?? null);
  const backLabel = canGoBackInHistory
    ? t("nav.backToPrevious")
    : t("projects.backToProjects");
  const handleBackToProjects = (): void => {
    navigateBackOrFallback(router ?? null, () => navigation.openProjects());
  };

  useEffect(() => {
    if (!project?.name) return;
    getAppHistoryService(router)?.setCurrentLabel(project.name);
  }, [project?.name, router]);

  if (projectQuery.isError && !project) {
    return (
      <WorkspaceLayout paneManaged>
        <ViewLoadErrorCard description={t("projects.notFoundDesc")} detail={projectId} kind="not-found" primaryAction={{ label: backLabel, onClick: handleBackToProjects }} testId="project-not-found" title={t("projects.notFoundTitle")} />
      </WorkspaceLayout>
    );
  }
  if (!project) {
    return (
      <WorkspaceLayout paneManaged>
        <ProjectDetailSkeleton />
      </WorkspaceLayout>
    );
  }

  const patchProject = async (
    patch: ProjectUpdatePatch,
    options?: { readonly baseVersion?: number | undefined },
  ) => {
    const baseVersion = options && "baseVersion" in options ? options.baseVersion : project.version;
    try {
      const res = await projectMutations.update.mutateAsync({
        projectId: project.id,
        patch,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
      });
      inkadeNotifier.success(t("projects.updatedToast"));
      return res;
    } catch (err) {
      inkadeNotifier.error(t("projects.updateFailed"), err);
      throw err;
    }
  };

  const lockedTaskUrlState: TasksViewUrlState = {
    ...taskUrlState,
    project: project.id,
    space: project.spaceId,
  };
  const taskGroupFilter: TasksGroupFilter = lockedTaskUrlState.group ?? "all";

  return (
    <WorkspaceLayout paneManaged>
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden" data-testid="project-detail-view">
        <ProjectCampaignHeader
          backLabel={backLabel}
          isReadOnly={isReadOnly}
          onBack={handleBackToProjects}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenSpace={(spaceId) => navigation.openSpace(spaceId)}
          project={project}
          space={space}
        />
        <ProjectDetailTabs activeTab={activeTab} onChange={handleSelectTab} />
        {project.taskStats.totalTaskCount === 0 && !project.descriptionDocId && !isReadOnly ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-4 py-2 text-xs text-muted-foreground lg:px-6" data-testid="project-empty-guide">
            <span>{t("entities.projectEmptyGuideDesc")}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                data-testid="project-empty-guide-new-task"
                onClick={() =>
                  useWorkspaceShellStore.getState().openQuickCapture({
                    intent: QUICK_CAPTURE_INTENTS.byKey.Task,
                    destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
                    spaceId: project.spaceId,
                    projectId: project.id,
                  })
                }
                size="xs"
                type="button"
                variant="default"
              >
                {t("projects.newTaskCta")}
              </Button>
              <Button disabled={creatingMainDoc} loading={creatingMainDoc} onClick={() => void createMainDocument(project)} size="xs" type="button" variant="outline">
                {t("projects.mainDocumentCreate")}
              </Button>
            </div>
          </div>
        ) : null}
        {activeTab === "tasks" ? (
          <div
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            data-testid="project-embedded-tasks"
          >
            <TasksViewBody
              initialViewMode={TASKS_VIEW_MODES.byKey.List}
              lockedProjectId={project.id}
              lockedSpaceId={project.spaceId}
              onUrlStateChange={onTaskUrlStateChange}
              readonly={isReadOnly}
              urlState={{ ...lockedTaskUrlState, group: taskGroupFilter }}
              widthScope={{ kind: "split-pane" }}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ProjectOverviewCanvas
              creatingMainDoc={creatingMainDoc}
              flushMainDocRef={flushMainDocRef}
              isReadOnly={isReadOnly}
              onBindDocument={(documentId) =>
                void patchProject({ descriptionDocId: documentId }).catch(() => undefined)
              }
              onCreateMainDocument={() => void createMainDocument(project)}
              project={project}
              scrollViewportRef={overviewScrollRef}
              spaceArticles={spaceArticles}
              tasks={tasksQuery.data ?? []}
            />
          </div>
        )}
        {!isReadOnly ? (
          <ProjectSettingsDrawer
            onDeleted={() => navigation.openProjects()}
            onOpenChange={setSettingsOpen}
            onOpenSchemaDialog={() => {
              if (!space) return;
              openSpaceSchemaDialog(space.id, {
                defaultEntityType: CORE_ENTITY_TYPES.byKey.Project,
                lockEntityType: true,
                projectId: project.id,
              });
            }}
            onPatchProject={patchProject}
            open={settingsOpen}
            project={project}
            readonly={isReadOnly}
            space={space}
            spaceArticles={spaceArticles}
          />
        ) : null}
      </div>
    </WorkspaceLayout>
  );
}
