import type { ProjectStatus, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Checkbox, FilterSelect, Input } from "@inkade/ui";
import { PlusIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { getProjectStatusLabelKey, PROJECT_STATUS_ORDER } from "./project-presenters.ts";

interface ProjectsToolbarBaseProps {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (val: string) => void;
  readonly statusFilter: ProjectStatus | "all";
  readonly onStatusFilterChange: (val: ProjectStatus | "all") => void;
  readonly includeArchived: boolean;
  readonly onIncludeArchivedChange: (val: boolean) => void;
  readonly isReadOnly: boolean;
  readonly onOpenCreate: () => void;
}

interface ProjectsFilterToolbarProps extends ProjectsToolbarBaseProps {
  readonly scopedSpaceId: SpaceId | undefined;
  readonly spaceFilter: string | null;
  readonly onSpaceFilterChange: (val: string | null) => void;
  readonly spaces: readonly Space[];
}

export function ProjectsFilterToolbar({
  searchQuery,
  onSearchQueryChange,
  scopedSpaceId,
  spaceFilter,
  onSpaceFilterChange,
  spaces,
  statusFilter,
  onStatusFilterChange,
  includeArchived,
  onIncludeArchivedChange,
  isReadOnly,
  onOpenCreate,
}: ProjectsFilterToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5 lg:px-6">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <Input
          aria-label={t("projects.searchPlaceholder")}
          className="w-56 sm:w-72"
          data-testid="projects-search-input"
          onChange={(e) => onSearchQueryChange(e.target.value)}
          placeholder={t("projects.searchPlaceholder")}
          size="sm"
          startAddon={<SearchIcon />}
          value={searchQuery}
        />
        {!scopedSpaceId ? (
          <FilterSelect
            allLabel={t("projects.allSpaces")}
            className="w-44"
            onValueChange={onSpaceFilterChange}
            options={spaces
              .filter((s) => s.archivedAt === null)
              .map((s) => ({ value: s.id, label: s.name }))}
            placeholder={t("projects.allSpaces")}
            size="sm"
            value={spaceFilter}
          />
        ) : null}
        <FilterSelect
          allLabel={t("projects.statusAll")}
          className="w-36"
          onValueChange={(next) => onStatusFilterChange(next ?? "all")}
          options={PROJECT_STATUS_ORDER.map((s) => ({
            value: s,
            label: t(getProjectStatusLabelKey(s)),
          }))}
          placeholder={t("projects.statusAll")}
          size="sm"
          value={statusFilter === "all" ? null : statusFilter}
        />
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <Checkbox
            checked={includeArchived}
            onCheckedChange={(checked) => onIncludeArchivedChange(Boolean(checked))}
          />
          <span>{t("projects.includeArchived")}</span>
        </label>
      </div>
      {!isReadOnly ? (
        <Button data-testid="projects-create-btn" onClick={onOpenCreate} size="sm" type="button">
          <PlusIcon className="size-3.5" />
          <span>{t("projects.newProject")}</span>
        </Button>
      ) : null}
    </div>
  );
}

export function EmbeddedProjectsHeader({
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  includeArchived,
  onIncludeArchivedChange,
  isReadOnly,
  onOpenCreate,
}: ProjectsToolbarBaseProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewHeaderBar
      actions={
        !isReadOnly ? (
          <Button data-testid="projects-create-btn" onClick={onOpenCreate} size="xs" type="button">
            <PlusIcon className="size-3.5" />
            <span>{t("projects.newProject")}</span>
          </Button>
        ) : undefined
      }
      testId="projects-header"
      title={
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:flex-nowrap">
          <Input
            aria-label={t("projects.searchPlaceholder")}
            className="w-36 sm:w-44 xl:w-56"
            data-testid="projects-search-input"
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={t("projects.searchPlaceholder")}
            size="sm"
            startAddon={<SearchIcon />}
            value={searchQuery}
          />
          <FilterSelect
            allLabel={t("projects.statusAll")}
            className="w-28 xl:w-36"
            onValueChange={(next) => onStatusFilterChange(next ?? "all")}
            options={PROJECT_STATUS_ORDER.map((s) => ({
              value: s,
              label: t(getProjectStatusLabelKey(s)),
            }))}
            placeholder={t("projects.statusAll")}
            size="sm"
            value={statusFilter === "all" ? null : statusFilter}
          />
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
            <Checkbox
              checked={includeArchived}
              onCheckedChange={(checked) => onIncludeArchivedChange(Boolean(checked))}
            />
            <span>{t("projects.includeArchived")}</span>
          </label>
        </div>
      }
    />
  );
}
