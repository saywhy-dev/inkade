import { asSpaceId, PROJECT_STATUSES, type ProjectStatus, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, FilterSelect, Switch, type SelectOption } from "@inkade/ui";
import {
  CalendarIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  CloseCircleIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  type InkadeIconComponent,
} from "@inkade/ui/icons";
import type React from "react";
import { SpacePicker } from "../shell/pickers/SpacePicker.tsx";
import { WorkspaceSearchInput } from "../shell/WorkspaceSearchInput.tsx";
import { getProjectStatusLabelKey, PROJECT_STATUS_ORDER } from "./project-presenters.ts";

const PROJECT_STATUS_ICON_META: Readonly<
  Record<ProjectStatus, { readonly iconName: string; readonly Icon: InkadeIconComponent; readonly iconClass: string }>
> = {
  [PROJECT_STATUSES.byKey.Backlog]: { iconName: "circle-dashed", Icon: CircleDashedIcon, iconClass: "text-muted-foreground" },
  [PROJECT_STATUSES.byKey.Planned]: { iconName: "calendar", Icon: CalendarIcon, iconClass: "text-info-text" },
  [PROJECT_STATUSES.byKey.InProgress]: { iconName: "play", Icon: PlayIcon, iconClass: "text-primary" },
  [PROJECT_STATUSES.byKey.Paused]: { iconName: "pause", Icon: PauseIcon, iconClass: "text-warning-text" },
  [PROJECT_STATUSES.byKey.Completed]: { iconName: "check-circle", Icon: CheckCircleIcon, iconClass: "text-success-text" },
  [PROJECT_STATUSES.byKey.Canceled]: { iconName: "close-circle", Icon: CloseCircleIcon, iconClass: "text-destructive-text" },
};

function buildProjectStatusOptions(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): readonly SelectOption<ProjectStatus>[] {
  return PROJECT_STATUS_ORDER.map((status) => {
    const { iconName, Icon, iconClass } = PROJECT_STATUS_ICON_META[status];
    return {
      value: status,
      label: (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClass)} data-project-status-icon={iconName} />
          <span className="truncate">{t(getProjectStatusLabelKey(status))}</span>
        </span>
      ),
    };
  });
}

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
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5 lg:px-6">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <WorkspaceSearchInput
          ariaLabel={t("projects.searchPlaceholder")}
          className="w-full min-w-0 sm:w-64 lg:w-72"
          clearTestId="projects-search-clear"
          onChange={onSearchQueryChange}
          placeholder={t("projects.searchPlaceholder")}
          size="sm"
          testId="projects-search-input"
          value={searchQuery}
        />
        {!scopedSpaceId ? (
          <SpacePicker
            allowClear
            ariaLabel={t("projects.allSpaces")}
            className="w-full min-w-0 sm:w-40 lg:w-44"
            clearLabel={t("projects.allSpaces")}
            onChange={(next) => onSpaceFilterChange(next)}
            placeholder={t("projects.allSpaces")}
            size="sm"
            spaces={spaces}
            testId="projects-space-filter"
            value={spaceFilter ? asSpaceId(spaceFilter) : null}
          />
        ) : null}
        <FilterSelect
          allLabel={t("projects.statusAll")}
          className="w-full min-w-0 sm:w-32 lg:w-36"
          onValueChange={(next) => onStatusFilterChange(next ?? "all")}
          options={buildProjectStatusOptions(t)}
          placeholder={t("projects.statusAll")}
          size="sm"
          value={statusFilter === "all" ? null : statusFilter}
        />
        <label className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <Switch
            checked={includeArchived}
            onCheckedChange={(checked) => onIncludeArchivedChange(Boolean(checked))}
          />
          <span>{t("projects.includeArchived")}</span>
        </label>
      </div>
      {!isReadOnly ? (
        <Button className="shrink-0" data-testid="projects-create-btn" onClick={onOpenCreate} size="sm" type="button">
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
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2 lg:px-6"
      data-testid="projects-header"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 xl:flex-nowrap">
        <WorkspaceSearchInput
          ariaLabel={t("projects.searchPlaceholder")}
          className="w-full min-w-0 sm:w-44 xl:w-56"
          clearTestId="projects-search-clear"
          onChange={onSearchQueryChange}
          placeholder={t("projects.searchPlaceholder")}
          size="sm"
          testId="projects-search-input"
          value={searchQuery}
        />
        <FilterSelect
          allLabel={t("projects.statusAll")}
          className="w-full min-w-0 sm:w-32 xl:w-36"
          onValueChange={(next) => onStatusFilterChange(next ?? "all")}
          options={buildProjectStatusOptions(t)}
          placeholder={t("projects.statusAll")}
          size="sm"
          value={statusFilter === "all" ? null : statusFilter}
        />
        <label className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <Switch
            checked={includeArchived}
            onCheckedChange={(checked) => onIncludeArchivedChange(Boolean(checked))}
          />
          <span>{t("projects.includeArchived")}</span>
        </label>
      </div>
      {!isReadOnly ? (
        <Button className="shrink-0" data-testid="projects-create-btn" onClick={onOpenCreate} size="sm" type="button">
          <PlusIcon className="size-3.5" />
          <span>{t("projects.newProject")}</span>
        </Button>
      ) : null}
    </div>
  );
}
