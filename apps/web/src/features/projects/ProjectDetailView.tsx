import {
  asDocumentId,
  type DocumentSummary,
  type ProjectId,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeProject,
  useInkadeSpaces,
  useLocalFirstProjectMutations,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  DatePicker,
  Input,
  OptionalSelect,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceColorBadge,
  SpaceIcon,
  Textarea,
} from "@inkade/ui";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  PanelRightOpenIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { SpaceEntitySchemaDialog } from "../spaces/SpaceEntitySchemaDialog.tsx";
import { ProjectCustomPropertiesSection } from "./ProjectCustomPropertiesSection.tsx";
import { ProjectDiscussionSection } from "./ProjectDiscussionSection.tsx";
import { ProjectGuidancePanel } from "./ProjectGuidancePanel.tsx";
import { ProjectMilestonesSection } from "./ProjectMilestonesSection.tsx";
import { getProjectStatusLabelKey, getProjectStatusStyle, PROJECT_STATUS_ORDER } from "./project-presenters.ts";
import { ProjectTasksSection } from "./ProjectTasksSection.tsx";

export interface ProjectDetailViewProps {
  readonly projectId: ProjectId;
}

type ProjectUpdatePatch = Parameters<ReturnType<typeof useLocalFirstProjectMutations>["update"]["mutateAsync"]>[0]["patch"];

function ProjectStatusSelect({
  status,
  disabled,
  onChange,
}: {
  readonly status: ProjectRecord["status"];
  readonly disabled: boolean;
  readonly onChange: (nextStatus: ProjectRecord["status"]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Select disabled={disabled} onValueChange={(val) => { if (val && val !== status) onChange(val); }} value={status}>
      <SelectTrigger size="sm">
        <SelectValue>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", getProjectStatusStyle(status).dotClass)} />
            {t(getProjectStatusLabelKey(status))}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {PROJECT_STATUS_ORDER.map((s) => (
          <SelectItem key={s} value={s}>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-1.5 rounded-full", getProjectStatusStyle(s).dotClass)} />
              {t(getProjectStatusLabelKey(s))}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProjectOverviewCard({
  project,
  space,
  spaceArticles,
  isReadOnly,
  nameDraft,
  summaryDraft,
  onNameDraftChange,
  onSummaryDraftChange,
  onPatchProject,
  onOpenSpace,
  onOpenDocument,
}: {
  readonly project: ProjectRecord;
  readonly space: Space | undefined;
  readonly spaceArticles: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly nameDraft: string;
  readonly summaryDraft: string;
  readonly onNameDraftChange: (v: string) => void;
  readonly onSummaryDraftChange: (v: string) => void;
  readonly onPatchProject: (patch: ProjectUpdatePatch) => Promise<void>;
  readonly onOpenSpace: (spaceId: Space["id"]) => void;
  readonly onOpenDocument: (docId: DocumentSummary["id"]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          aria-label={t("projects.nameLabel")}
          className="min-w-56 flex-1 text-base font-semibold"
          disabled={isReadOnly}
          onBlur={() => {
            const trimmed = nameDraft.trim();
            if (trimmed && trimmed !== project.name) void onPatchProject({ name: trimmed });
          }}
          onChange={(e) => onNameDraftChange(e.target.value)}
          size="sm"
          value={nameDraft}
        />
        {space ? (
          <button className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-foreground hover:bg-muted" onClick={() => onOpenSpace(space.id)} type="button">
            <SpaceIcon color={space.color} icon={space.icon} size="xs" />
            <span>{space.name}</span>
          </button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("projects.statusLabel")}</span>
          <ProjectStatusSelect disabled={isReadOnly} onChange={(status) => void onPatchProject({ status })} status={project.status} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("projects.startDateLabel")}</span>
          <DatePicker ariaLabel={t("projects.startDateLabel")} disabled={isReadOnly} onChange={(nextIso) => void onPatchProject({ startDate: nextIso || null })} size="sm" value={project.startDate ?? ""} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("projects.targetDateLabel")}</span>
          <DatePicker ariaLabel={t("projects.targetDateLabel")} disabled={isReadOnly} onChange={(nextIso) => void onPatchProject({ targetDate: nextIso || null })} size="sm" value={project.targetDate ?? ""} />
        </div>
      </div>

      <Textarea
        aria-label={t("projects.summaryLabel")}
        disabled={isReadOnly}
        onBlur={() => {
          const trimmed = summaryDraft.trim();
          if (trimmed !== project.summary) void onPatchProject({ summary: trimmed });
        }}
        onChange={(e) => onSummaryDraftChange(e.target.value)}
        placeholder={t("projects.summaryPlaceholder")}
        rows={2}
        value={summaryDraft}
      />

      <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
        <span className="text-xs font-medium text-muted-foreground">{t("projects.prdSectionTitle")}</span>
        <OptionalSelect
          className="min-w-52 flex-1"
          disabled={isReadOnly}
          emptyLabel={t("projects.prdClear")}
          onValueChange={(next) => void onPatchProject({ descriptionDocId: next ? asDocumentId(next) : null })}
          options={spaceArticles.filter((d) => d.trashedAt === null).map((d) => ({ value: d.id, label: d.title || t("common.untitled") }))}
          placeholder={t("projects.prdSelectPlaceholder")}
          size="sm"
          value={project.descriptionDocId}
        />
        {project.descriptionDocId ? (
          <>
            <Button onClick={() => useWorkspaceShellStore.getState().openSidePeek(project.descriptionDocId!)} size="xs" type="button" variant="ghost">
              <PanelRightOpenIcon className="size-3.5" />
              <span>{t("document.openInSidePeek")}</span>
            </Button>
            <Button onClick={() => onOpenDocument(project.descriptionDocId!)} size="xs" type="button" variant="outline">
              <span>{t("common.contextOpen")}</span>
              <ArrowUpRightIcon className="size-3" />
            </Button>
          </>
        ) : null}
      </div>
    </section>
  );
}

function ProjectDetailHeader({
  project,
  isReadOnly,
  confirmDelete,
  onBack,
  onToggleArchive,
  onDelete,
}: {
  readonly project: ProjectWithTaskStats;
  readonly isReadOnly: boolean;
  readonly confirmDelete: boolean;
  readonly onBack: () => void;
  readonly onToggleArchive: () => void;
  readonly onDelete: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusStyle = getProjectStatusStyle(project.status);
  return (
    <ViewHeaderBar
      actions={
        !isReadOnly ? (
          <div className="flex items-center gap-1.5">
            <Button onClick={onToggleArchive} size="xs" type="button" variant="ghost">
              {project.archivedAt ? <ArchiveRestoreIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />}
              <span>{project.archivedAt ? t("projects.unarchiveAction") : t("projects.archiveAction")}</span>
            </Button>
            <Button data-testid="project-delete-btn" onClick={onDelete} size="xs" type="button" variant={confirmDelete ? "destructive" : "ghost"}>
              <TrashIcon className="size-3.5" />
              <span>{confirmDelete ? t("projects.deleteConfirm") : t("projects.deleteAction")}</span>
            </Button>
          </div>
        ) : null
      }
      testId="project-detail-header"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <Button aria-label={t("projects.backToProjects")} onClick={onBack} size="icon-xs" type="button" variant="ghost">
            <ArrowLeftIcon className="size-3.5" />
          </Button>
          <SpaceColorBadge color={project.color} size="sm" />
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">{project.keyPrefix}</span>
          <h1 className="truncate text-sm font-semibold text-foreground">{project.name}</h1>
          <Badge className={statusStyle.badgeClass} size="sm">{t(getProjectStatusLabelKey(project.status))}</Badge>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums" data-testid="project-detail-authoritative-count">
            {t("projects.tasksCount", {
              completed: project.taskStats.completedTaskCount,
              total: project.taskStats.totalTaskCount,
            })}
          </span>
        </div>
      }
    />
  );
}

export function ProjectDetailView({ projectId }: ProjectDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode();
  const projectQuery = useInkadeProject(projectId);
  const spacesQuery = useInkadeSpaces();
  const projectMutations = useLocalFirstProjectMutations();

  const project = projectQuery.data;
  const docsQuery = useInkadeDocuments({ spaceId: project?.spaceId, kind: "article", limit: 100 }, { enabled: Boolean(project?.spaceId) });
  const spaceArticles = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const space = useMemo(() => (spacesQuery.data ?? []).find((s) => s.id === project?.spaceId), [project?.spaceId, spacesQuery.data]);

  const [nameDraft, setNameDraft] = useState("");
  const [summaryDraft, setSummaryDraft] = useState("");
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!project) return;
    setNameDraft(project.name);
    setSummaryDraft(project.summary);
  }, [project]);

  if (projectQuery.isError && !project) {
    return (
      <WorkspaceLayout paneManaged>
        <ViewLoadErrorCard description={t("projects.notFoundDesc")} detail={projectId} kind="not-found" primaryAction={{ label: t("projects.backToProjects"), onClick: () => navigation.openProjects() }} testId="project-not-found" title={t("projects.notFoundTitle")} />
      </WorkspaceLayout>
    );
  }
  if (!project) {
    return <WorkspaceLayout paneManaged><div className="p-6 text-xs text-muted-foreground">{t("common.loading")}</div></WorkspaceLayout>;
  }

  const patchProject = async (patch: ProjectUpdatePatch): Promise<void> => {
    try {
      await projectMutations.update.mutateAsync({ projectId: project.id, patch, baseVersion: project.version });
      inkadeNotifier.success(t("projects.updatedToast"));
    } catch (err) {
      inkadeNotifier.error(t("projects.updateFailed"), err);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try {
      await projectMutations.remove.mutateAsync(project.id);
      inkadeNotifier.success(t("projects.deletedToast"));
      navigation.openProjects();
    } catch (err) {
      inkadeNotifier.error(t("projects.deleteFailed"), err);
    }
  };

  return (
    <WorkspaceLayout
      header={<ProjectDetailHeader confirmDelete={confirmDelete} isReadOnly={isReadOnly} onBack={() => navigation.openProjects()} onDelete={() => void handleDelete()} onToggleArchive={() => void patchProject({ archived: project.archivedAt === null })} project={project} />}
      paneManaged
    >
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 lg:p-6" data-testid="project-detail-view">
          <ProjectOverviewCard isReadOnly={isReadOnly} nameDraft={nameDraft} onNameDraftChange={setNameDraft} onOpenDocument={(id) => navigation.openDocument(id)} onOpenSpace={(id) => navigation.openSpace(id)} onPatchProject={patchProject} onSummaryDraftChange={setSummaryDraft} project={project} space={space} spaceArticles={spaceArticles} summaryDraft={summaryDraft} />
          <ProjectGuidancePanel project={project} readonly={isReadOnly} spaceArticles={spaceArticles} />
          <ProjectMilestonesSection projectId={project.id} readonly={isReadOnly} />
          <ProjectTasksSection project={project} readonly={isReadOnly} />
          <ProjectCustomPropertiesSection onOpenSchemaDialog={() => setSchemaDialogOpen(true)} onUpdateProperties={(nextProperties) => patchProject({ properties: nextProperties })} project={project} readonly={isReadOnly} />
          <ProjectDiscussionSection project={project} readonly={isReadOnly} />
        </div>
      </ScrollArea>

      {!isReadOnly && space ? (
        <SpaceEntitySchemaDialog defaultEntityType="project" lockEntityType onOpenChange={setSchemaDialogOpen} open={schemaDialogOpen} projectId={project.id} spaceId={space.id} spaceName={space.name} />
      ) : null}
    </WorkspaceLayout>
  );
}
