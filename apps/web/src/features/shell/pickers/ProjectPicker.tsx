import type { ProjectId, ProjectRecord, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, SpaceColorBadge } from "@inkade/ui";
import { FolderKanbanIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EntityPickerPopover, type EntityPickerOption } from "../EntityPickerPopover.tsx";
import {
  PICKER_NONE_VALUE,
  PickerSelectTrigger,
  type DomainPickerBaseProps,
} from "./picker-shared.tsx";

export interface ProjectPickerProps extends DomainPickerBaseProps {
  readonly projects: readonly ProjectRecord[];
  readonly spaceId?: SpaceId | string | null | undefined;
  readonly includeArchived?: boolean | undefined;
  readonly value: ProjectId | null;
  readonly onChange: (value: ProjectId | null) => void;
  readonly onSpaceChange?: ((spaceId: SpaceId) => void) | undefined;
  readonly allowClear?: boolean | undefined;
  readonly clearLabel?: string | undefined;
}

/**
 * Domain Project picker built on `EntityPickerPopover`: renders semantic color badges (`SpaceColorBadge`),
 * `keyPrefix` chips, and automatically filters/syncs with the active Space.
 */
export function ProjectPicker({
  projects,
  spaceId,
  includeArchived = false,
  value,
  onChange,
  onSpaceChange,
  allowClear = true,
  clearLabel,
  trigger,
  placeholder,
  ariaLabel,
  testId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName,
  disabled = false,
  align = "start",
  side = "bottom",
  searchMode = "auto",
  open,
  onOpenChange,
}: ProjectPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedClearLabel = clearLabel ?? t("tasks.noProjectOption");

  const filteredProjects = useMemo(() => {
    const activePool = includeArchived ? projects : projects.filter((p) => p.archivedAt === null);
    if (!spaceId) return activePool;
    return activePool.filter((p) => p.spaceId === spaceId || (value !== null && p.id === value));
  }, [includeArchived, projects, spaceId, value]);

  const selectedProject = useMemo(
    () => (value ? (projects.find((p) => p.id === value) ?? null) : null),
    [projects, value],
  );

  const options = useMemo<readonly EntityPickerOption<string>[]>(() => {
    const items: EntityPickerOption<string>[] = filteredProjects.map((project) => ({
      value: project.id,
      label: project.name,
      keywords: project.keyPrefix,
      icon: <SpaceColorBadge color={project.color} size="sm" />,
      trailing: (
        <Badge className="shrink-0 font-mono text-[10px] text-muted-foreground" size="sm" variant="secondary">
          {project.keyPrefix}
        </Badge>
      ),
    }));
    if (allowClear) {
      items.unshift({
        value: PICKER_NONE_VALUE,
        label: resolvedClearLabel,
        skipValueMatch: true,
      });
    }
    return items;
  }, [allowClear, filteredProjects, resolvedClearLabel]);

  const resolvedTrigger = trigger ?? (
    <PickerSelectTrigger
      ariaLabel={ariaLabel ?? t("tasks.projectLabel")}
      className={className}
      disabled={disabled}
      isPlaceholder={!selectedProject}
      label={selectedProject ? `${selectedProject.keyPrefix} · ${selectedProject.name}` : (placeholder ?? resolvedClearLabel)}
      leading={
        selectedProject ? (
          <SpaceColorBadge color={selectedProject.color} size="sm" />
        ) : (
          <FolderKanbanIcon className="size-3 shrink-0 text-muted-foreground" />
        )
      }
      size={size}
      testId={testId}
      variant={variant}
    />
  );

  return (
    <EntityPickerPopover<string>
      align={align}
      disabled={disabled}
      emptyLabel={t("common.pickerEmpty")}
      onChange={(next) => {
        if (next === PICKER_NONE_VALUE) {
          onChange(null);
          return;
        }
        const nextProjectId = next as ProjectId;
        onChange(nextProjectId);
        const picked = projects.find((p) => p.id === nextProjectId);
        if (picked && onSpaceChange) onSpaceChange(picked.spaceId);
      }}
      onOpenChange={onOpenChange}
      open={open}
      options={options}
      popupClassName={popupClassName}
      searchableCount={filteredProjects.length}
      searchMode={searchMode}
      searchPlaceholder={t("common.pickerSearchPlaceholder")}
      side={side}
      testId={testId ? `${testId}-popover` : undefined}
      trigger={resolvedTrigger}
      value={allowClear ? (value ?? PICKER_NONE_VALUE) : value}
    />
  );
}
