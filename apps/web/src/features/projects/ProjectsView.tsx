import type { ProjectRecord, ProjectStatus, Space, SpaceId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeSpaces, useInkadeTasks } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  SpaceColorBadge,
  SpaceIcon,
} from "@inkade/ui";
import { FolderKanbanIcon, PlusIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { CreateProjectDialog } from "./CreateProjectDialog.tsx";
import {
  computeProjectTaskStats,
  getProjectStatusLabelKey,
  getProjectStatusStyle,
  sortProjects,
} from "./project-presenters.ts";
import { EmbeddedProjectsHeader, ProjectsFilterToolbar } from "./ProjectsToolbar.tsx";

export interface ProjectsViewProps {
  readonly spaceId?: SpaceId | undefined;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly readonly?: boolean | undefined;
}

function ProjectListCard({
  project,
  space,
  tasks,
  onOpen,
}: {
  readonly project: ProjectRecord;
  readonly space: Space | undefined;
  readonly tasks: readonly TaskRecord[];
  readonly onOpen: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusStyle = getProjectStatusStyle(project.status);
  const stats = computeProjectTaskStats(tasks);

  return (
    <button
      className="flex cursor-pointer flex-col gap-2.5 rounded-xl border border-border/70 bg-card p-4 text-left transition-colors hover:border-border hover:bg-accent/30"
      data-testid={`project-card-${project.id}`}
      onClick={onOpen}
      type="button"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SpaceColorBadge color={project.color} size="sm" />
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
            {project.keyPrefix}
          </span>
          <span className="truncate text-sm font-semibold text-foreground">{project.name}</span>
        </div>
        <Badge className={cn("shrink-0", statusStyle.badgeClass)} size="sm">
          <span aria-hidden="true" className={cn("mr-1 size-1.5 rounded-full", statusStyle.dotClass)} />
          {t(getProjectStatusLabelKey(project.status))}
        </Badge>
      </div>

      {project.summary ? (
        <p className="line-clamp-2 text-xs text-muted-foreground">{project.summary}</p>
      ) : null}

      <div className="mt-auto flex flex-col gap-1.5 pt-1">
        {stats.total > 0 ? (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${stats.progressPercent}%` }} />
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
            {project.guidanceDocId ? (
              <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                <ShieldCheckIcon className="size-3" />
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span>{t("projects.tasksCount", { completed: stats.completed, total: stats.total })}</span>
            {project.targetDate ? <span>· {project.targetDate}</span> : null}
          </div>
        </div>
      </div>
    </button>
  );
}

function ProjectsBodyGrid({
  isError,
  hasData,
  onRetry,
  projects,
  spaceById,
  tasksByProjectId,
  isReadOnly,
  onOpenProject,
  onOpenCreate,
}: {
  readonly isError: boolean;
  readonly hasData: boolean;
  readonly onRetry: () => void;
  readonly projects: readonly ProjectRecord[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly tasksByProjectId: ReadonlyMap<string, readonly TaskRecord[]>;
  readonly isReadOnly: boolean;
  readonly onOpenProject: (id: ProjectRecord["id"]) => void;
  readonly onOpenCreate: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isError && !hasData) {
    return <ViewLoadErrorCard description={t("projects.loadFailedDesc")} onRetry={onRetry} testId="projects-error" title={t("projects.loadFailedTitle")} />;
  }
  if (projects.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Empty className="w-full max-w-md rounded-xl border border-dashed py-12" data-testid="projects-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon"><FolderKanbanIcon /></EmptyMedia>
            <EmptyTitle>{t("projects.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("projects.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
          {!isReadOnly ? (
            <EmptyContent>
              <Button onClick={onOpenCreate} size="sm" type="button">
                <PlusIcon className="size-3.5" />
                <span>{t("projects.newProject")}</span>
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 lg:grid-cols-3 lg:p-6" data-testid="projects-grid">
        {projects.map((project) => (
          <ProjectListCard key={project.id} onOpen={() => onOpenProject(project.id)} project={project} space={spaceById.get(project.spaceId)} tasks={tasksByProjectId.get(project.id) ?? []} />
        ))}
      </div>
    </ScrollArea>
  );
}

export function ProjectsView(props: ProjectsViewProps = {}): React.ReactElement {
  const { spaceId: scopedSpaceId, embeddedInSpaceHub = false, readonly: readonlyProp } = props;
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode(readonlyProp);

  const [statusFilter, setStatusFilter] = useState<ProjectStatus | "all">("all");
  const [spaceFilter, setSpaceFilter] = useState<string | null>(scopedSpaceId ?? null);
  const [searchQuery, setSearchQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const effectiveSpaceId = scopedSpaceId ?? (spaceFilter ? (spaceFilter as SpaceId) : undefined);
  const spacesQuery = useInkadeSpaces();
  const projectsQuery = useInkadeProjects({ ...(effectiveSpaceId ? { spaceId: effectiveSpaceId } : {}), includeArchived });
  const tasksQuery = useInkadeTasks({ ...(effectiveSpaceId ? { spaceId: effectiveSpaceId } : {}), includeCompleted: true, limit: 200 });

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const tasksByProjectId = useMemo(() => {
    const map = new Map<string, TaskRecord[]>();
    for (const task of tasksQuery.data ?? []) {
      if (!task.projectId) continue;
      const list = map.get(task.projectId) ?? [];
      list.push(task);
      map.set(task.projectId, list);
    }
    return map;
  }, [tasksQuery.data]);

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
        <ProjectsBodyGrid hasData={Boolean(projectsQuery.data)} isError={projectsQuery.isError} isReadOnly={isReadOnly} onOpenCreate={() => setCreateOpen(true)} onOpenProject={(id) => navigation.openProject(id)} onRetry={() => void projectsQuery.refetch()} projects={filteredProjects} spaceById={spaceById} tasksByProjectId={tasksByProjectId} />
        {!isReadOnly ? (
          <CreateProjectDialog defaultSpaceId={effectiveSpaceId} onCreated={(created) => navigation.openProject(created.id)} onOpenChange={setCreateOpen} open={createOpen} spaces={spaces} />
        ) : null}
      </div>
    </WorkspaceLayout>
  );
}
