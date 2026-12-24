import type { ProjectRecord, ProjectStatus, ProjectWithTaskStats, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeProjects,
  useInkadeSpaces,
  useLocalFirstProjectMutations,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Card,
  cn,
  ConfirmActionDialog,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  SpaceColorBadge,
  SpaceIcon,
  StatusDot,
} from "@inkade/ui";
import { FolderKanbanIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { projectListParams } from "../../lib/projects-query.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { EntityContextMenu } from "../shell/EntityContextMenu.tsx";
import { buildProjectContextMenuEntries } from "../shell/EntityContextMenus.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { ProjectsSearchParams } from "../shell/route-search.ts";
import { ProjectsListSkeleton } from "../shell/skeletons/ProjectsSkeleton.tsx";
import {
  buildCurrentRouteRestoreKey,
  recordWorkspaceListSnapshot,
  useWorkspaceListReturnRestore,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { CreateProjectDialog } from "./CreateProjectDialog.tsx";
import {
  getProjectStatusLabelKey,
  getProjectStatusStyle,
  sortProjects,
} from "./project-presenters.ts";
import { EmbeddedProjectsHeader, ProjectsFilterToolbar } from "./ProjectsToolbar.tsx";

export type ProjectsViewUrlState = ProjectsSearchParams;

export interface ProjectsViewProps {
  readonly spaceId?: SpaceId | undefined;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly readonly?: boolean | undefined;
  readonly urlState?: ProjectsSearchParams | undefined;
  readonly onUrlStateChange?: ((patch: Partial<ProjectsSearchParams>) => void) | undefined;
}

function ProjectListCard({
  project,
  space,
  isReadOnly,
  cardRef,
  onOpen,
  onToggleArchive,
  onRequestDelete,
}: {
  readonly project: ProjectWithTaskStats;
  readonly space: Space | undefined;
  readonly isReadOnly: boolean;
  readonly cardRef?: ((el: HTMLButtonElement | null) => void) | undefined;
  readonly onOpen: () => void;
  readonly onToggleArchive: () => void;
  readonly onRequestDelete: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusStyle = getProjectStatusStyle(project.status);
  const total = project.taskStats.totalTaskCount;
  const completed = project.taskStats.completedTaskCount;
  const progressPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
  const menuItems = buildProjectContextMenuEntries(
    {
      project,
      isReadOnly,
      onOpen,
      onToggleArchive,
      onDelete: onRequestDelete,
    },
    t,
  );

  return (
    <EntityContextMenu items={menuItems}>
      <Card className="p-0 transition-colors hover:border-foreground/15 hover:bg-accent/30 has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-ring">
        <button
          className="flex h-full w-full cursor-pointer flex-col gap-2.5 p-4 text-left focus-visible:outline-none"
          data-testid={`project-card-${project.id}`}
          onClick={onOpen}
          ref={cardRef}
          type="button"
        >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SpaceColorBadge color={project.color} size="sm" />
          <Badge className="shrink-0 font-mono text-muted-foreground" size="sm" variant="secondary">
            {project.keyPrefix}
          </Badge>
          <span className="truncate text-sm font-semibold text-foreground">{project.name}</span>
        </div>
        <Badge className={cn("shrink-0 gap-1", statusStyle.badgeClass)} size="sm" variant="outline">
          <StatusDot className={statusStyle.dotClass} size="xs" />
          {t(getProjectStatusLabelKey(project.status))}
        </Badge>
      </div>

      {project.summary ? (
        <p className="line-clamp-2 text-xs text-muted-foreground">{project.summary}</p>
      ) : null}

      <div className="mt-auto flex flex-col gap-1.5 pt-1">
        {total > 0 ? (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progressPercent}%` }} />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-2">
            {space ? (
              <span className="inline-flex items-center gap-1">
                <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                <span className="truncate">{space.name}</span>
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span>{t("projects.tasksCount", { completed, total })}</span>
            {project.targetDate ? <span>· {project.targetDate}</span> : null}
          </div>
        </div>
        </div>
        </button>
      </Card>
    </EntityContextMenu>
  );
}

function ProjectsBodyGrid({
  isError,
  isPending,
  hasData,
  onRetry,
  projects,
  spaceById,
  isReadOnly,
  hasActiveFilters,
  onClearFilters,
  scrollViewportRef,
  cardRefs,
  onOpenProject,
  onToggleArchiveProject,
  onRequestDeleteProject,
  onOpenCreate,
}: {
  readonly isError: boolean;
  readonly isPending: boolean;
  readonly hasData: boolean;
  readonly onRetry: () => void;
  readonly projects: readonly ProjectWithTaskStats[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly isReadOnly: boolean;
  readonly hasActiveFilters: boolean;
  readonly onClearFilters: () => void;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly cardRefs: React.MutableRefObject<Map<string, HTMLButtonElement>>;
  readonly onOpenProject: (id: ProjectRecord["id"]) => void;
  readonly onToggleArchiveProject: (project: ProjectWithTaskStats) => void;
  readonly onRequestDeleteProject: (project: ProjectWithTaskStats) => void;
  readonly onOpenCreate: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending && !hasData) {
    return <ProjectsListSkeleton />;
  }
  if (isError && !hasData) {
    return (
      <ViewLoadErrorCard
        description={t("projects.loadFailedDesc")}
        primaryAction={{
          label: t("common.retry"),
          onClick: onRetry,
          testId: "projects-retry",
        }}
        testId="projects-error"
        title={t("projects.loadFailedTitle")}
      />
    );
  }
  if (projects.length === 0) {
    let action: React.ReactElement | null = null;
    if (hasActiveFilters) {
      action = (
        <Button data-testid="projects-clear-filters-btn" onClick={onClearFilters} size="sm" type="button" variant="outline">
          {t("entities.projectsClearFilters")}
        </Button>
      );
    } else if (!isReadOnly) {
      action = (
        <Button onClick={onOpenCreate} size="sm" type="button" variant="default">
          <PlusIcon className="size-3.5" />
          <span>{t("projects.newProject")}</span>
        </Button>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Empty className="w-full max-w-md py-12" data-testid="projects-empty" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon"><FolderKanbanIcon /></EmptyMedia>
            <EmptyTitle>
              {hasActiveFilters ? t("projects.filterEmptyTitle") : t("projects.emptyTitle")}
            </EmptyTitle>
            <EmptyDescription>
              {hasActiveFilters ? t("projects.filterEmptyDesc") : t("projects.emptyDesc")}
            </EmptyDescription>
          </EmptyHeader>
          {action ? <EmptyContent>{action}</EmptyContent> : null}
        </Empty>
      </div>
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade viewportRef={scrollViewportRef}>
      <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 lg:grid-cols-3 lg:p-6" data-testid="projects-grid">
        {projects.map((project) => (
          <ProjectListCard
            cardRef={(el) => {
              if (el) cardRefs.current.set(project.id, el);
              else cardRefs.current.delete(project.id);
            }}
            isReadOnly={isReadOnly}
            key={project.id}
            onOpen={() => onOpenProject(project.id)}
            onRequestDelete={() => onRequestDeleteProject(project)}
            onToggleArchive={() => onToggleArchiveProject(project)}
            project={project}
            space={spaceById.get(project.spaceId)}
          />
        ))}
      </div>
    </ScrollArea>
  );
}

export function ProjectsView(props: ProjectsViewProps = {}): React.ReactElement {
  const {
    spaceId: scopedSpaceId,
    embeddedInSpaceHub = false,
    readonly: readonlyProp,
    urlState,
    onUrlStateChange,
  } = props;
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [localStatusFilter, setLocalStatusFilter] = useState<ProjectStatus | "all">(
    () => urlState?.status ?? "all",
  );
  const [localSpaceFilter, setLocalSpaceFilter] = useState<string | null>(
    () => scopedSpaceId ?? urlState?.space ?? null,
  );
  const [searchQuery, setSearchQueryState] = useState(() => urlState?.q ?? "");
  const [localIncludeArchived, setLocalIncludeArchived] = useState(
    () => urlState?.archived ?? false,
  );
  const prevUrlQRef = useRef(urlState?.q);
  useEffect(() => {
    if (urlState?.q === prevUrlQRef.current) return;
    prevUrlQRef.current = urlState?.q;
    setSearchQueryState(urlState?.q ?? "");
  }, [urlState?.q]);

  const statusFilter = urlState?.status ?? localStatusFilter;
  const spaceFilter = scopedSpaceId ?? urlState?.space ?? localSpaceFilter;
  const includeArchived = urlState?.archived ?? localIncludeArchived;

  const setStatusFilter = useCallback(
    (next: ProjectStatus | "all") => {
      setLocalStatusFilter(next);
      onUrlStateChange?.({ status: next === "all" ? undefined : next });
    },
    [onUrlStateChange],
  );
  const setSpaceFilter = useCallback(
    (next: string | null) => {
      setLocalSpaceFilter(next);
      onUrlStateChange?.({ space: next ? (next as SpaceId) : undefined });
    },
    [onUrlStateChange],
  );
  const setSearchQuery = useCallback(
    (next: string) => {
      setSearchQueryState(next);
      onUrlStateChange?.({ q: next.trim() ? next : undefined });
    },
    [onUrlStateChange],
  );
  const setIncludeArchived = useCallback(
    (next: boolean) => {
      setLocalIncludeArchived(next);
      onUrlStateChange?.({ archived: next ? true : undefined });
    },
    [onUrlStateChange],
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectWithTaskStats | null>(null);
  const projectMutations = useLocalFirstProjectMutations();

  const handleToggleArchiveProject = useCallback(
    async (project: ProjectWithTaskStats): Promise<void> => {
      const archiving = project.archivedAt === null;
      try {
        const res = await projectMutations.update.mutateAsync({
          projectId: project.id,
          baseVersion: project.version,
          patch: { archived: archiving },
        });
        if (!archiving) {
          inkadeNotifier.success(t("projects.unarchivedToast"), project.name);
          return;
        }
        const nextVersion =
          res?.project?.version !== undefined && res.project.version !== project.version
            ? res.project.version
            : undefined;
        inkadeNotifier.withUndo({
          title: t("projects.archivedToast"),
          description: project.name,
          undoLabel: t("common.undo"),
          undoErrorTitle: t("projects.updateFailed"),
          onUndo: async () => {
            await projectMutations.update.mutateAsync({
              projectId: project.id,
              ...(nextVersion !== undefined ? { baseVersion: nextVersion } : {}),
              patch: { archived: false },
            });
          },
        });
      } catch (err) {
        inkadeNotifier.error(t("projects.updateFailed"), err);
      }
    },
    [projectMutations.update, t],
  );

  const handleConfirmDeleteProject = useCallback(async (): Promise<void> => {
    if (!deleteTarget) return;
    try {
      await projectMutations.remove.mutateAsync(deleteTarget.id);
      inkadeNotifier.success(t("projects.deletedToast"));
      setDeleteTarget(null);
    } catch (err) {
      inkadeNotifier.error(t("projects.deleteFailed"), err);
    }
  }, [deleteTarget, projectMutations.remove, t]);

  const effectiveSpaceId = scopedSpaceId ?? (spaceFilter ? (spaceFilter as SpaceId) : undefined);
  const spacesQuery = useInkadeSpaces();
  const projectsQuery = useInkadeProjects(projectListParams(effectiveSpaceId, includeArchived));

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortProjects(
      (projectsQuery.data ?? []).filter((p) => {
        if (!includeArchived && p.archivedAt !== null) return false;
        if (effectiveSpaceId && p.spaceId !== effectiveSpaceId) return false;
        if (statusFilter !== "all" && p.status !== statusFilter) return false;
        if (!q) return true;
        return p.name.toLowerCase().includes(q) || p.keyPrefix.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q);
      }),
    );
  }, [effectiveSpaceId, includeArchived, projectsQuery.data, searchQuery, statusFilter]);

  const restoreKey = buildCurrentRouteRestoreKey();
  useWorkspaceListReturnRestore({
    restoreKey,
    isReady: !projectsQuery.isPending && filteredProjects.length > 0,
    getScrollContainer: () => scrollViewportRef.current,
    getItemElement: (id) => cardRefs.current.get(id) ?? null,
  });

  const handleOpenProject = useCallback(
    (id: ProjectRecord["id"]) => {
      recordWorkspaceListSnapshot(restoreKey, {
        scrollTop: scrollViewportRef.current?.scrollTop ?? 0,
        anchorId: id,
      });
      navigation.openProject(id);
    },
    [navigation, restoreKey],
  );

  const toolbarProps = {
    searchQuery, onSearchQueryChange: setSearchQuery, statusFilter, onStatusFilterChange: setStatusFilter,
    includeArchived, onIncludeArchivedChange: setIncludeArchived, isReadOnly, onOpenCreate: () => setCreateOpen(true),
  };
  const header = embeddedInSpaceHub ? (
    <EmbeddedProjectsHeader {...toolbarProps} />
  ) : (
    <ViewHeaderBar
      testId="projects-header"
      title={
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold text-foreground">{t("projects.title")}</h1>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">{filteredProjects.length}</span>
        </div>
      }
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" data-testid="projects-view">
        {!embeddedInSpaceHub ? (
          <ProjectsFilterToolbar {...toolbarProps} onSpaceFilterChange={setSpaceFilter} scopedSpaceId={scopedSpaceId} spaceFilter={spaceFilter} spaces={spaces} />
        ) : null}
        <ProjectsBodyGrid
          cardRefs={cardRefs}
          hasActiveFilters={
            statusFilter !== "all" ||
            searchQuery.trim().length > 0 ||
            (!scopedSpaceId && spaceFilter !== null) ||
            includeArchived
          }
          hasData={projectsQuery.data !== undefined}
          isError={projectsQuery.isError}
          isPending={projectsQuery.isPending}
          isReadOnly={isReadOnly}
          onClearFilters={() => {
            setSearchQuery("");
            setStatusFilter("all");
            if (!scopedSpaceId) setSpaceFilter(null);
            setIncludeArchived(false);
          }}
          onOpenCreate={() => setCreateOpen(true)}
          onOpenProject={handleOpenProject}
          onRequestDeleteProject={setDeleteTarget}
          onRetry={() => void projectsQuery.refetch()}
          onToggleArchiveProject={(project) => void handleToggleArchiveProject(project)}
          projects={filteredProjects}
          scrollViewportRef={scrollViewportRef}
          spaceById={spaceById}
        />
        {!isReadOnly ? (
          <>
            <CreateProjectDialog
              defaultSpaceId={effectiveSpaceId}
              onCreated={(created) => handleOpenProject(created.id)}
              onOpenChange={setCreateOpen}
              open={createOpen}
              spaceLocked={Boolean(scopedSpaceId)}
              spaces={spaces}
            />
            {deleteTarget ? (
              <ConfirmActionDialog
                confirmLabel={t("projects.deleteAction")}
                description={t("projects.deleteConfirmDesc", { name: deleteTarget.name })}
                destructive
                onConfirm={() => void handleConfirmDeleteProject()}
                onOpenChange={(nextOpen) => {
                  if (!nextOpen && !projectMutations.remove.isPending) setDeleteTarget(null);
                }}
                open
                pending={projectMutations.remove.isPending}
                testId="project-delete-confirm"
                title={t("projects.deleteConfirmTitle")}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </WorkspaceLayout>
  );
}
