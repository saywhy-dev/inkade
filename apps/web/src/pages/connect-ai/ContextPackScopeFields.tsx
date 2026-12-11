import {
  CONTENT_TRUST_TIERS,
  formatContextPackEntityKey,
  type ContentTrustTier,
  type DocumentSummary,
  type EntityRef,
  type EntityType,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";

const PACK_SELECTABLE_ENTITY_TYPES: readonly EntityType[] = [
  "document",
  "task",
  "project",
  "outline_node",
  "entity_comment",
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
  const selectedClass =
    variant === "pill"
      ? "border-primary bg-primary text-primary-foreground"
      : "border-foreground bg-foreground text-background";
  const roundedClass = variant === "pill" ? "rounded-full px-2.5" : "rounded-md px-2";

  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => {
          const picked = selectedValues.includes(item.value);
          return (
            <button
              className={cn(
                "cursor-pointer border py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                roundedClass,
                picked
                  ? selectedClass
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
              key={item.value}
              onClick={() => onToggle(item.value)}
              type="button"
            >
              {item.label}
            </button>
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
          items={projects.slice(0, 24).map((project) => ({ value: project.id, label: project.name }))}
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
        items={CONTENT_TRUST_TIERS.map((tier) => ({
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
  const pinnedKeys = new Set(packPinnedEntities.map((ref) => formatContextPackEntityKey(ref)));
  const candidates: Array<{ readonly ref: EntityRef; readonly label: string; readonly kindLabel: string }> = [
    ...docs.slice(0, 20).map((doc) => ({
      ref: { entityType: "document" as const, entityId: doc.id },
      label: doc.title,
      kindLabel: t("entities.document"),
    })),
    ...projects.slice(0, 10).map((proj) => ({
      ref: { entityType: "project" as const, entityId: proj.id },
      label: proj.name,
      kindLabel: t("entities.project"),
    })),
    ...tasks.slice(0, 15).map((task) => ({
      ref: { entityType: "task" as const, entityId: task.id },
      label: task.title,
      kindLabel: t("entities.task"),
    })),
  ];

  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">
        {t("connect.packPinnedLabel")}
      </span>
      <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
        {candidates.map(({ ref, label, kindLabel }) => {
          const key = formatContextPackEntityKey(ref);
          const picked = pinnedKeys.has(key);
          return (
            <button
              className={cn(
                "inline-flex max-w-52 cursor-pointer items-center gap-1 truncate rounded-md border px-2 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                picked
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
              key={key}
              onClick={() => onTogglePinnedEntity(ref)}
              title={`${kindLabel}: ${label}`}
              type="button"
            >
              <span className="shrink-0 opacity-65">{kindLabel}</span>
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
