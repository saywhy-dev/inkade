import type {
  AskContextMode,
  DocumentId,
  DocumentSummary,
  EntityCommentId,
  ProjectId,
  ProjectRecord,
  SavedView,
  Space,
  TaskId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  cn,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";

export function AskLockedEntitiesBar({
  commentIds,
  selectedTaskIds,
  selectedProjectIds,
  onClearComments,
  onClearTasks,
  onClearProjects,
}: {
  readonly commentIds: readonly EntityCommentId[];
  readonly selectedTaskIds: readonly TaskId[];
  readonly selectedProjectIds: readonly ProjectId[];
  readonly onClearComments: () => void;
  readonly onClearTasks: () => void;
  readonly onClearProjects: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (commentIds.length === 0 && selectedTaskIds.length === 0 && selectedProjectIds.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {commentIds.length > 0 ? (
        <Badge className="gap-1" data-testid="ask-comment-scope-badge" size="sm" variant="info">
          <span>{t("ask.lockedCommentsCount", { count: commentIds.length })}</span>
          <button
            aria-label={t("ask.clearCommentScopeAria")}
            className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
            onClick={onClearComments}
            type="button"
          >
            <CloseIcon className="size-2.5" />
          </button>
        </Badge>
      ) : null}
      {selectedTaskIds.length > 0 ? (
        <Badge className="gap-1" data-testid="ask-task-scope-badge" size="sm" variant="secondary">
          <span>{t("ask.lockedTasksCount", { count: selectedTaskIds.length })}</span>
          <button
            aria-label={t("common.clear")}
            className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
            onClick={onClearTasks}
            type="button"
          >
            <CloseIcon className="size-2.5" />
          </button>
        </Badge>
      ) : null}
      {selectedProjectIds.length > 0 ? (
        <Badge className="gap-1" data-testid="ask-project-scope-badge" size="sm" variant="secondary">
          <span>{t("ask.lockedProjectsCount", { count: selectedProjectIds.length })}</span>
          <button
            aria-label={t("common.clear")}
            className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
            onClick={onClearProjects}
            type="button"
          >
            <CloseIcon className="size-2.5" />
          </button>
        </Badge>
      ) : null}
    </div>
  );
}

function AskDocumentPicker({
  docSearchQuery,
  selectedDocIds,
  filteredPickDocs,
  onChangeDocSearch,
  onToggleDoc,
}: {
  readonly docSearchQuery: string;
  readonly selectedDocIds: readonly DocumentId[];
  readonly filteredPickDocs: readonly DocumentSummary[];
  readonly onChangeDocSearch: (query: string) => void;
  readonly onToggleDoc: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("ask.pickDocsPlaceholder")}
          className="flex-1"
          onChange={(e) => onChangeDocSearch(e.target.value)}
          placeholder={t("ask.pickDocsPlaceholder")}
          size="sm"
          value={docSearchQuery}
        />
        <Badge size="sm" variant="secondary">
          {t("ask.selectedDocsCount", { count: selectedDocIds.length })}
        </Badge>
      </div>
      <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pt-0.5">
        {filteredPickDocs.map((doc) => {
          const picked = selectedDocIds.includes(doc.id);
          return (
            <button
              aria-pressed={picked}
              className={cn(
                "inline-flex max-w-48 cursor-pointer items-center truncate rounded-md border px-2 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                picked
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background text-foreground hover:bg-muted",
              )}
              key={doc.id}
              onClick={() => onToggleDoc(doc.id)}
              type="button"
            >
              <span className="truncate">{doc.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AskContextModeTargetPicker({
  contextMode,
  selectedSpaceId,
  selectedProjectId,
  selectedViewId,
  selectedTag,
  docSearchQuery,
  selectedDocIds,
  spaces,
  projects,
  savedViews,
  filteredPickDocs,
  onSelectSpace,
  onSelectProject,
  onSelectView,
  onChangeTag,
  onChangeDocSearch,
  onToggleDoc,
}: {
  readonly contextMode: AskContextMode;
  readonly selectedSpaceId: string;
  readonly selectedProjectId: string;
  readonly selectedViewId: string;
  readonly selectedTag: string;
  readonly docSearchQuery: string;
  readonly selectedDocIds: readonly DocumentId[];
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly savedViews: readonly SavedView[];
  readonly filteredPickDocs: readonly DocumentSummary[];
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onSelectProject: (projectId: string) => void;
  readonly onSelectView: (viewId: string) => void;
  readonly onChangeTag: (tag: string) => void;
  readonly onChangeDocSearch: (query: string) => void;
  readonly onToggleDoc: (docId: DocumentId) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (contextMode === "space") {
    return (
      <Select onValueChange={(v) => onSelectSpace(v ?? "")} value={selectedSpaceId}>
        <SelectTrigger aria-label={t("ask.pickSpacePlaceholder")} size="sm">
          <SelectValue placeholder={t("ask.pickSpacePlaceholder")} />
        </SelectTrigger>
        <SelectPopup>
          {spaces.map((space) => <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>)}
        </SelectPopup>
      </Select>
    );
  }
  if (contextMode === "project") {
    return (
      <Select onValueChange={(v) => onSelectProject(v ?? "")} value={selectedProjectId}>
        <SelectTrigger aria-label={t("ask.pickProjectPlaceholder")} size="sm">
          <SelectValue placeholder={t("ask.pickProjectPlaceholder")} />
        </SelectTrigger>
        <SelectPopup>
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );
  }
  if (contextMode === "savedView") {
    return (
      <Select onValueChange={(v) => onSelectView(v ?? "")} value={selectedViewId}>
        <SelectTrigger aria-label={t("ask.pickSavedViewPlaceholder")} size="sm">
          <SelectValue placeholder={t("ask.pickSavedViewPlaceholder")} />
        </SelectTrigger>
        <SelectPopup>
          {savedViews.map((view) => <SelectItem key={view.id} value={view.id}>{view.name}</SelectItem>)}
        </SelectPopup>
      </Select>
    );
  }
  if (contextMode === "tag") {
    return (
      <Input
        aria-label={t("ask.modeTag")}
        onChange={(e) => onChangeTag(e.target.value)}
        placeholder={t("ask.tagPlaceholder")}
        size="sm"
        value={selectedTag}
      />
    );
  }
  if (contextMode === "entities") {
    return (
      <AskDocumentPicker
        docSearchQuery={docSearchQuery}
        filteredPickDocs={filteredPickDocs}
        onChangeDocSearch={onChangeDocSearch}
        onToggleDoc={onToggleDoc}
        selectedDocIds={selectedDocIds}
      />
    );
  }
  return null;
}
