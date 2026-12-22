"use client";

import {
  type EntityType,
  type EntityTypePattern,
  type ScopeEffectiveSummary,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
} from "@inkade/ui";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { getPermissionLabels, listPermissionOptions } from "../shared/scope-labels.ts";
import { ScopeSummaryBadges } from "./ScopeSummaryBadges.tsx";
import type { SpaceSelectionNode } from "./ScopeTreePicker.tsx";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

export { ScopeSummaryBadges };

export function ScopePermissionSection({
  value,
  summaryPermission,
  onChangePermission,
}: {
  readonly value: TokenScope;
  readonly summaryPermission: ScopeEffectiveSummary["permission"];
  readonly onChangePermission: (permission: TokenScope["permission"]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const permissionOptions = listPermissionOptions(t);
  const permissionLabelMap = getPermissionLabels(t);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("scope.permissionLevel")}
        </span>
        <Badge size="sm" variant="outline">
          <ShieldCheckIcon />
          {permissionLabelMap[summaryPermission]}
        </Badge>
      </div>
      <SegmentedControl className="w-full" size="sm">
        {permissionOptions.map((opt) => (
          <SegmentedControlItem
            className="flex-1"
            key={opt.value}
            onClick={() => onChangePermission(opt.value)}
            pressed={value.permission === opt.value}
          >
            {opt.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

function ScopeSpaceTreeRow({
  item,
  isCollapsed,
  onToggleCollapse,
  onToggleSpace,
}: {
  readonly item: SpaceSelectionNode;
  readonly isCollapsed: boolean;
  readonly onToggleCollapse: (spaceId: string) => void;
  readonly onToggleSpace: (spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent/60",
        item.isInherited && "bg-info/6",
      )}
      style={{ paddingLeft: `${item.depth * 18 + 8}px` }}
    >
      {item.hasChildren ? (
        <Button
          aria-label={isCollapsed ? t("scope.expandSpaceAria") : t("scope.collapseSpaceAria")}
          className="size-4 shrink-0 text-muted-foreground"
          onClick={() => onToggleCollapse(item.space.id)}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          {isCollapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
        </Button>
      ) : (
        <span className="w-4 shrink-0" />
      )}

      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
        <Checkbox
          checked={item.isDirectlySelected}
          indeterminate={item.isInherited}
          onCheckedChange={() => onToggleSpace(item.space.id)}
        />
        <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">{item.space.name}</span>
      </label>

      {item.isInherited && (
        <Badge size="sm" variant="info">
          {t("common.inherited")}
        </Badge>
      )}
    </div>
  );
}

export function ScopeSpaceTreeSection({
  value,
  visibleNodes,
  collapsedIds,
  effectiveCountLabel,
  onToggleIncludeDescendants,
  onToggleAllSpaces,
  onToggleCollapse,
  onToggleSpace,
}: {
  readonly value: TokenScope;
  readonly visibleNodes: readonly SpaceSelectionNode[];
  readonly collapsedIds: ReadonlySet<string>;
  readonly effectiveCountLabel: string;
  readonly onToggleIncludeDescendants: (checked: boolean) => void;
  readonly onToggleAllSpaces: (checked: boolean) => void;
  readonly onToggleCollapse: (spaceId: string) => void;
  readonly onToggleSpace: (spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("scope.allowedSpaces")}
        </span>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <span>{t("scope.includeDescendants")}</span>
          <Switch
            checked={value.includeDescendants}
            onCheckedChange={onToggleIncludeDescendants}
          />
        </label>
      </div>

      <label className="flex cursor-pointer items-center gap-2.5 rounded-md bg-muted/40 px-3 py-2 text-sm font-medium">
        <Checkbox
          checked={value.spaceIds === "*"}
          onCheckedChange={(checked) => onToggleAllSpaces(Boolean(checked))}
        />
        <GlobeIcon className="size-4 text-muted-foreground" />
        <span className="flex-1">{t("scope.allWorkspaceSpaces")}</span>
        <Badge size="sm" variant={value.spaceIds === "*" ? "info" : "secondary"}>
          {effectiveCountLabel}
        </Badge>
      </label>

      <div className="max-h-60 overflow-y-auto rounded-md bg-muted/20 p-1.5">
        {visibleNodes.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-muted-foreground">
            {t("scope.noSpaces")}
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {visibleNodes.map((item) => (
              <ScopeSpaceTreeRow
                isCollapsed={collapsedIds.has(item.space.id)}
                item={item}
                key={item.space.id}
                onToggleCollapse={onToggleCollapse}
                onToggleSpace={onToggleSpace}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ScopeTagAllowlistField({
  tagAllowlist,
  tagDraft,
  availableTags,
  onTagDraftChange,
  onAddTag,
  onRemoveTag,
}: {
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly tagDraft: string;
  readonly availableTags: readonly string[];
  readonly onTagDraftChange: (next: string) => void;
  readonly onAddTag: (raw: string) => void;
  readonly onRemoveTag: (tag: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t("scope.tagAllowlistOptional")}
      </span>
      <div className="flex items-center gap-1.5">
        <Input
          onChange={(e) => onTagDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (isImeReactKeyEvent(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              onAddTag(tagDraft);
            }
          }}
          placeholder={t("scope.addTagPlaceholder")}
          size="sm"
          value={tagDraft}
        />
        <Button onClick={() => onAddTag(tagDraft)} size="sm" variant="outline">
          <PlusIcon />
          {t("common.add")}
        </Button>
      </div>
      {(tagAllowlist?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {tagAllowlist?.map((tag) => (
            <Badge className="gap-1 pr-0.5" key={tag} variant="secondary">
              <span>#{tag}</span>
              <Button
                aria-label={t("scope.removeTagAria", { tag })}
                className="size-4"
                onClick={() => onRemoveTag(tag)}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <CloseIcon />
              </Button>
            </Badge>
          ))}
        </div>
      )}
      {availableTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px] text-muted-foreground">
          <span>{t("scope.suggestions")}</span>
          {availableTags
            .filter((tag) => !tagAllowlist?.includes(tag))
            .slice(0, 6)
            .map((tag) => (
              <button
                className="cursor-pointer rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
                key={tag}
                onClick={() => onAddTag(tag)}
                type="button"
              >
                #{tag}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function ScopeEntityTypesTagsSection({
  value,
  entityTypeOptions,
  tagDraft,
  availableTags,
  restrictToAllowedEntityTypes = false,
  lockDenyHardDelete = false,
  onClearEntityTypeRestrictions,
  onDenyAllEntityTypes,
  onToggleEntityTypePattern,
  onTagDraftChange,
  onAddTag,
  onRemoveTag,
  onToggleDenyHardDelete,
}: {
  readonly value: TokenScope;
  readonly entityTypeOptions: readonly EntityType[];
  readonly tagDraft: string;
  readonly availableTags: readonly string[];
  readonly restrictToAllowedEntityTypes?: boolean | undefined;
  readonly lockDenyHardDelete?: boolean | undefined;
  readonly onClearEntityTypeRestrictions: () => void;
  readonly onDenyAllEntityTypes: () => void;
  readonly onToggleEntityTypePattern: (pattern: EntityTypePattern) => void;
  readonly onTagDraftChange: (next: string) => void;
  readonly onAddTag: (raw: string) => void;
  readonly onRemoveTag: (tag: string) => void;
  readonly onToggleDenyHardDelete: (checked: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const patterns = value.allowedEntityTypes;
  const isAllUnrestricted = patterns === undefined || patterns.includes("*");
  const isExplicitDenyAll = Array.isArray(patterns) && patterns.length === 0;
  const isCustomWildcard = Array.isArray(patterns) && patterns.includes("custom:*");

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("scope.allowedEntityTypes")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {!restrictToAllowedEntityTypes ? (
            <Button
              data-testid="scope-entity-all-btn"
              onClick={onClearEntityTypeRestrictions}
              size="xs"
              variant={isAllUnrestricted ? "default" : "outline"}
            >
              {t("scope.allEntityTypes")}
            </Button>
          ) : null}
          <Button
            data-testid="scope-entity-deny-all-btn"
            onClick={onDenyAllEntityTypes}
            size="xs"
            variant={isExplicitDenyAll ? "destructive" : "outline"}
          >
            {t("scope.denyAllEntityTypes")}
          </Button>
          {!restrictToAllowedEntityTypes ? (
            <Button
              data-testid="scope-entity-custom-wildcard-btn"
              onClick={() => onToggleEntityTypePattern("custom:*")}
              size="xs"
              variant={isCustomWildcard ? "default" : "outline"}
            >
              {t("scope.customWildcardEntityType")}
            </Button>
          ) : null}
          {entityTypeOptions.map((entityType) => {
            const active = Array.isArray(patterns) && patterns.includes(entityType);
            return (
              <Button
                data-testid={`scope-entity-${entityType}`}
                key={entityType}
                onClick={() => onToggleEntityTypePattern(entityType)}
                size="xs"
                variant={active ? "default" : "outline"}
              >
                {t(`entities.${entityType}`)}
              </Button>
            );
          })}
        </div>
      </div>

      <ScopeTagAllowlistField
        availableTags={availableTags}
        onAddTag={onAddTag}
        onRemoveTag={onRemoveTag}
        onTagDraftChange={onTagDraftChange}
        tagAllowlist={value.tagAllowlist}
        tagDraft={tagDraft}
      />

      {lockDenyHardDelete ? (
        <div
          className="flex items-center justify-between gap-3 rounded-md bg-muted/30 px-3 py-2"
          data-testid="scope-deny-hard-delete-locked"
        >
          <div className="flex flex-col">
            <span className="text-sm font-medium">{t("scope.denyHardDelete")}</span>
            <span className="text-xs text-muted-foreground">{t("scope.denyHardDeleteDesc")}</span>
          </div>
          <Badge size="sm" variant="outline">
            <ShieldCheckIcon />
            {t("scope.noHardDeleteBadge")}
          </Badge>
        </div>
      ) : (
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md bg-muted/30 px-3 py-2">
          <div className="flex flex-col">
            <span className="text-sm font-medium">{t("scope.denyHardDelete")}</span>
            <span className="text-xs text-muted-foreground">{t("scope.denyHardDeleteDesc")}</span>
          </div>
          <Switch checked={value.denyHardDelete} onCheckedChange={onToggleDenyHardDelete} />
        </label>
      )}
    </div>
  );
}
