import {
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  formatContextPackEntityKey,
  resolveDocumentDisplayTitle,
  type ContentTrustTier,
  type DocumentId,
  type DocumentSummary,
  type EntityRef,
  type EntityType,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, FilterChip } from "@inkade/ui";
import { CheckCircleIcon, CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import {
  EntityPickerPopover,
  type EntityPickerOption,
} from "../../features/shell/EntityPickerPopover.tsx";
import { PickerSelectTrigger } from "../../features/shell/pickers/picker-shared.tsx";
import { DocumentPicker } from "../../features/shell/pickers/DocumentPicker.tsx";
import { ProjectPicker } from "../../features/shell/pickers/ProjectPicker.tsx";

const PACK_SELECTABLE_ENTITY_TYPES: readonly EntityType[] = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.OutlineNode,
  CORE_ENTITY_TYPES.byKey.EntityComment,
];

function ScopeChipToggleGroup<T extends string>({
  label,
  items,
  selectedValues,
  onToggle,
  variant = "pill",
}: {
  readonly label: string;
  readonly items: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly selectedValues: readonly T[];
  readonly onToggle: (value: T) => void;
  readonly variant?: "pill" | "rect" | undefined;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => {
          const picked = selectedValues.includes(item.value);
          return (
            <FilterChip
              active={picked}
              key={item.value}
              onClick={() => onToggle(item.value)}
              shape={variant === "pill" ? "pill" : "rounded"}
              size="sm"
              variant={variant === "pill" ? "primary" : "solid"}
            >
              {item.label}
            </FilterChip>
          );
        })}
      </div>
    </div>
  );
}

export function ContextPackScopeFilters({
  spaces,
  projects,
  packSpaceIds,
  packProjectIds,
  packEntityTypes,
  packAllowedTrustTiers,
  onToggleSpace,
  onToggleProject,
  onToggleEntityType,
  onToggleTrustTier,
}: {
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly packSpaceIds: readonly SpaceId[];
  readonly packProjectIds: readonly ProjectId[];
  readonly packEntityTypes: readonly EntityType[];
  readonly packAllowedTrustTiers: readonly ContentTrustTier[];
  readonly onToggleSpace: (spaceId: SpaceId) => void;
  readonly onToggleProject: (projectId: ProjectId) => void;
  readonly onToggleEntityType: (entityType: EntityType) => void;
  readonly onToggleTrustTier: (tier: ContentTrustTier) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      <ScopeChipToggleGroup
        items={spaces.map((space) => ({ value: space.id, label: space.name }))}
        label={t("connect.packSpacesLabel")}
        onToggle={onToggleSpace}
        selectedValues={packSpaceIds}
      />

      {projects.length > 0 ? (
        <ScopeChipToggleGroup
          items={projects.map((project) => ({ value: project.id, label: project.name }))}
          label={t("connect.packProjectsLabel")}
          onToggle={onToggleProject}
          selectedValues={packProjectIds}
        />
      ) : null}

      <ScopeChipToggleGroup
        items={PACK_SELECTABLE_ENTITY_TYPES.map((entityType) => ({
          value: entityType,
          label: t(`entities.${entityType}`),
        }))}
        label={t("connect.packEntityTypesLabel")}
        onToggle={onToggleEntityType}
        selectedValues={packEntityTypes}
        variant="rect"
      />

      <ScopeChipToggleGroup
        items={CONTENT_TRUST_TIERS.values.map((tier) => ({
          value: tier,
          label: t(`connect.trustTiers.${tier}`),
        }))}
        label={t("connect.packTrustTiersLabel")}
        onToggle={onToggleTrustTier}
        selectedValues={packAllowedTrustTiers}
      />
    </>
  );
}

export function ContextPackPinnedEntitiesSelector({
  docs,
  tasks,
  projects,
  packPinnedEntities,
  onTogglePinnedEntity,
}: {
  readonly docs: readonly DocumentSummary[];
  readonly tasks: readonly TaskRecord[];
  readonly projects: readonly ProjectRecord[];
  readonly packPinnedEntities: readonly EntityRef[];
  readonly onTogglePinnedEntity: (ref: EntityRef) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  const docsById = useMemo(() => new Map(docs.map((doc) => [doc.id, doc])), [docs]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  const pinnedDocIds = useMemo(
    () =>
      packPinnedEntities
        .filter((ref) => ref.entityType === CORE_ENTITY_TYPES.byKey.Document)
        .map((ref) => ref.entityId as DocumentId),
    [packPinnedEntities],
  );
  const pinnedProjectIdSet = useMemo(
    () =>
      new Set(
        packPinnedEntities
          .filter((ref) => ref.entityType === CORE_ENTITY_TYPES.byKey.Project)
          .map((ref) => ref.entityId),
      ),
    [packPinnedEntities],
  );
  const pinnedTaskIdSet = useMemo(
    () =>
      new Set(
        packPinnedEntities
          .filter((ref) => ref.entityType === CORE_ENTITY_TYPES.byKey.Task)
          .map((ref) => ref.entityId),
      ),
    [packPinnedEntities],
  );

  const unpinnedProjects = useMemo(
    () => projects.filter((p) => !pinnedProjectIdSet.has(p.id)),
    [pinnedProjectIdSet, projects],
  );
  const taskOptions = useMemo<readonly EntityPickerOption<TaskId>[]>(
    () =>
      tasks
        .filter((task) => !pinnedTaskIdSet.has(task.id))
        .map((task) => ({
          value: task.id,
          label: task.title || task.taskKey || task.id,
          ...(task.taskKey ? { description: task.taskKey } : {}),
          keywords: [task.taskKey, task.title].filter(Boolean).join(" "),
          icon: <CheckCircleIcon className="size-3.5 text-muted-foreground" />,
        })),
    [pinnedTaskIdSet, tasks],
  );

  const resolvePinnedKindLabel = (entityType: EntityRef["entityType"]): string => {
    if (entityType === CORE_ENTITY_TYPES.byKey.Document) return t("entities.document");
    if (entityType === CORE_ENTITY_TYPES.byKey.Project) return t("entities.project");
    if (entityType === CORE_ENTITY_TYPES.byKey.Task) return t("entities.task");
    if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) return t("entities.outline_node");
    if (entityType === CORE_ENTITY_TYPES.byKey.EntityComment) return t("entities.entity_comment");
    return entityType;
  };

  return (
    <div className="flex flex-col gap-2">
      <span className="text-[11px] font-medium text-muted-foreground">
        {t("connect.packPinnedLabel")}
      </span>

      <div className="flex flex-wrap items-center gap-1.5">
        <DocumentPicker
          allowClear={false}
          ariaLabel={t("connect.packPinnedAddDocPlaceholder")}
          documents={docs}
          excludeDocIds={pinnedDocIds}
          onChange={(docId) => {
            if (docId) onTogglePinnedEntity({ entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId });
          }}
          placeholder={t("connect.packPinnedAddDocPlaceholder")}
          searchMode="always"
          testId="pack-pin-doc-picker"
          value={null}
        />
        <ProjectPicker
          allowClear={false}
          ariaLabel={t("connect.packPinnedAddProjectPlaceholder")}
          onChange={(projectId) => {
            if (projectId) onTogglePinnedEntity({ entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: projectId });
          }}
          placeholder={t("connect.packPinnedAddProjectPlaceholder")}
          projects={unpinnedProjects}
          searchMode="always"
          testId="pack-pin-project-picker"
          value={null}
        />
        <EntityPickerPopover<TaskId>
          emptyLabel={t("common.pickerEmpty")}
          onChange={(taskId) => {
            if (taskId) onTogglePinnedEntity({ entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: taskId });
          }}
          options={taskOptions}
          popupClassName="w-72"
          searchMode="always"
          searchPlaceholder={t("common.pickerSearchPlaceholder")}
          searchableCount={taskOptions.length}
          testId="pack-pin-task-picker-popover"
          trigger={
            <PickerSelectTrigger
              ariaLabel={t("connect.packPinnedAddTaskPlaceholder")}
              isPlaceholder
              label={t("connect.packPinnedAddTaskPlaceholder")}
              leading={<CheckCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />}
              testId="pack-pin-task-picker"
            />
          }
          value={null}
        />
      </div>

      {packPinnedEntities.length > 0 ? (
        <div
          className="flex flex-wrap gap-1.5"
          data-testid="pack-pinned-entities-list"
        >
          {packPinnedEntities.map((ref) => {
            const key = formatContextPackEntityKey(ref);
            const untitled = t("common.untitled");
            let label = ref.entityId;
            if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document) {
              const doc = docsById.get(ref.entityId as DocumentId);
              if (doc) label = resolveDocumentDisplayTitle(doc, untitled);
            } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.Project) {
              const proj = projectsById.get(ref.entityId as ProjectId);
              if (proj) label = proj.name;
            } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.Task) {
              const task = tasksById.get(ref.entityId as TaskId);
              if (task) label = task.title || task.taskKey || ref.entityId;
            }
            const kindLabel = resolvePinnedKindLabel(ref.entityType);
            return (
              <Badge
                className="max-w-64 gap-1 pr-1"
                key={key}
                size="sm"
                variant="secondary"
              >
                <span className="shrink-0 opacity-70">{kindLabel}</span>
                <span className="truncate">{label}</span>
                <Button
                  aria-label={t("common.remove")}
                  className="size-4 p-0 text-muted-foreground hover:text-foreground"
                  data-testid={`pack-unpin-${key}`}
                  onClick={() => onTogglePinnedEntity(ref)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <CloseIcon className="size-2.5" />
                </Button>
              </Badge>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
