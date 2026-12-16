import type {
  ContentTrustTier,
  DocumentSummary,
  EntityRef,
  EntityType,
  ProjectId,
  ProjectRecord,
  Space,
  SpaceId,
  TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DialogFooter,
  DialogPanel,
  Input,
  Switch,
} from "@inkade/ui";
import { ChevronDownIcon, SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  ContextPackPinnedEntitiesSelector,
  ContextPackScopeFilters,
} from "./ContextPackScopeFields.tsx";

export interface ContextPackEditorFormProps {
  readonly packName: string;
  readonly packSlug: string;
  readonly packDesc: string;
  readonly packMaxTokens: string;
  readonly packRecentDays: string;
  readonly packTagsText: string;
  readonly packSpaceIds: readonly SpaceId[];
  readonly packProjectIds: readonly ProjectId[];
  readonly packEntityTypes: readonly EntityType[];
  readonly packPinnedEntities: readonly EntityRef[];
  readonly packIncludeLinkHops: 0 | 1;
  readonly packAllowedTrustTiers: readonly ContentTrustTier[];
  readonly packIncludeOpenTasks: boolean;
  readonly packIncludeRecentComments: boolean;
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly tasks: readonly TaskRecord[];
  readonly docs: readonly DocumentSummary[];
  readonly saving: boolean;
  readonly onChangeName: (val: string) => void;
  readonly onChangeSlug: (val: string) => void;
  readonly onChangeDesc: (val: string) => void;
  readonly onChangeMaxTokens: (val: string) => void;
  readonly onChangeRecentDays: (val: string) => void;
  readonly onChangeTagsText: (val: string) => void;
  readonly onToggleSpace: (spaceId: SpaceId) => void;
  readonly onToggleProject: (projectId: ProjectId) => void;
  readonly onToggleEntityType: (entityType: EntityType) => void;
  readonly onTogglePinnedEntity: (ref: EntityRef) => void;
  readonly onToggleLinkHops: (hops: 0 | 1) => void;
  readonly onToggleTrustTier: (tier: ContentTrustTier) => void;
  readonly onToggleOpenTasks: (checked: boolean) => void;
  readonly onToggleRecentComments: (checked: boolean) => void;
  readonly onCancel: () => void;
  readonly onSubmit: (e: React.FormEvent) => void;
}

function ContextPackBasicFields(props: ContextPackEditorFormProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packNameLabel")}</span>
          <Input
            aria-label={t("connect.packNameLabel")}
            onChange={(e) => props.onChangeName(e.target.value)}
            placeholder={t("connect.packNamePlaceholder")}
            required
            size="sm"
            value={props.packName}
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packSlugLabel")}</span>
          <Input
            aria-label={t("connect.packSlugLabel")}
            onChange={(e) => props.onChangeSlug(e.target.value)}
            placeholder={t("connect.packSlugPlaceholder")}
            size="sm"
            value={props.packSlug}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packDescLabel")}</span>
        <Input
          aria-label={t("connect.packDescLabel")}
          onChange={(e) => props.onChangeDesc(e.target.value)}
          placeholder={t("connect.packDescPlaceholder")}
          size="sm"
          value={props.packDesc}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packBudgetLabel")}</span>
          <Input
            aria-label={t("connect.packBudgetLabel")}
            max={200000}
            min={500}
            onChange={(e) => props.onChangeMaxTokens(e.target.value)}
            size="sm"
            type="number"
            value={props.packMaxTokens}
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packRecentDaysLabel")}</span>
          <Input
            aria-label={t("connect.packRecentDaysLabel")}
            max={3650}
            min={1}
            onChange={(e) => props.onChangeRecentDays(e.target.value)}
            size="sm"
            type="number"
            value={props.packRecentDays}
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packTagsLabel")}</span>
          <Input
            aria-label={t("connect.packTagsLabel")}
            onChange={(e) => props.onChangeTagsText(e.target.value)}
            size="sm"
            value={props.packTagsText}
          />
        </div>
      </div>
    </>
  );
}

function ContextPackOptionsToggles({
  packIncludeLinkHops,
  packIncludeOpenTasks,
  packIncludeRecentComments,
  onToggleLinkHops,
  onToggleOpenTasks,
  onToggleRecentComments,
}: Pick<
  ContextPackEditorFormProps,
  | "packIncludeLinkHops"
  | "packIncludeOpenTasks"
  | "packIncludeRecentComments"
  | "onToggleLinkHops"
  | "onToggleOpenTasks"
  | "onToggleRecentComments"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs">
      <label className="inline-flex cursor-pointer items-center gap-2">
        <Switch
          checked={packIncludeLinkHops === 1}
          onCheckedChange={(checked) => onToggleLinkHops(checked ? 1 : 0)}
        />
        <span>{t("connect.packLinkHopsLabel")}</span>
      </label>
      <label className="inline-flex cursor-pointer items-center gap-2">
        <Switch checked={packIncludeOpenTasks} onCheckedChange={onToggleOpenTasks} />
        <span>{t("connect.packIncludeTasksLabel")}</span>
      </label>
      <label className="inline-flex cursor-pointer items-center gap-2">
        <Switch checked={packIncludeRecentComments} onCheckedChange={onToggleRecentComments} />
        <span>{t("connect.packIncludeCommentsLabel")}</span>
      </label>
    </div>
  );
}

function ContextPackAdvancedScopeSection(
  props: ContextPackEditorFormProps,
): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const activeFilterCount =
    props.packSpaceIds.length + props.packProjectIds.length + props.packEntityTypes.length +
    props.packPinnedEntities.length;

  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <CollapsibleTrigger
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-left"
        data-testid="context-pack-advanced-toggle"
      >
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" />
          <span>{t("connect.packAdvancedSection")}</span>
          {activeFilterCount > 0 ? (
            <Badge className="font-mono tabular-nums" size="sm" variant="secondary">
              {activeFilterCount}
            </Badge>
          ) : null}
        </span>
        <ChevronDownIcon
          className={`size-3.5 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-3 flex flex-col gap-3">
          <ContextPackScopeFilters
            onToggleEntityType={props.onToggleEntityType}
            onToggleProject={props.onToggleProject}
            onToggleSpace={props.onToggleSpace}
            onToggleTrustTier={props.onToggleTrustTier}
            packAllowedTrustTiers={props.packAllowedTrustTiers}
            packEntityTypes={props.packEntityTypes}
            packProjectIds={props.packProjectIds}
            packSpaceIds={props.packSpaceIds}
            projects={props.projects}
            spaces={props.spaces}
          />
          <ContextPackPinnedEntitiesSelector
            docs={props.docs}
            onTogglePinnedEntity={props.onTogglePinnedEntity}
            packPinnedEntities={props.packPinnedEntities}
            projects={props.projects}
            tasks={props.tasks}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ContextPackEditorForm(props: ContextPackEditorFormProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <form onSubmit={props.onSubmit}>
      <DialogPanel className="flex flex-col gap-3">
        <ContextPackBasicFields {...props} />

        <ContextPackOptionsToggles
          onToggleLinkHops={props.onToggleLinkHops}
          onToggleOpenTasks={props.onToggleOpenTasks}
          onToggleRecentComments={props.onToggleRecentComments}
          packIncludeLinkHops={props.packIncludeLinkHops}
          packIncludeOpenTasks={props.packIncludeOpenTasks}
          packIncludeRecentComments={props.packIncludeRecentComments}
        />

        <ContextPackAdvancedScopeSection {...props} />
      </DialogPanel>

      <DialogFooter>
        <Button onClick={props.onCancel} size="sm" type="button" variant="outline">
          {t("connect.cancelPackBtn")}
        </Button>
        <Button disabled={!props.packName.trim()} loading={props.saving} size="sm" type="submit">
          {t("connect.savePackBtn")}
        </Button>
      </DialogFooter>
    </form>
  );
}
