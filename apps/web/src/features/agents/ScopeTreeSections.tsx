"use client";

import {
  DOCUMENT_KINDS,
  type DocumentKind,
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
import type { SpaceSelectionNode } from "./ScopeTreePicker.tsx";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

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
        <button
          aria-label={isCollapsed ? t("scope.expandSpaceAria") : t("scope.collapseSpaceAria")}
          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted"
          onClick={() => onToggleCollapse(item.space.id)}
          type="button"
        >
          {isCollapsed ? (
            <ChevronRightIcon className="size-3.5" />
          ) : (
            <ChevronDownIcon className="size-3.5" />
          )}
        </button>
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
            <Badge className="gap-1 pr-1" key={tag} variant="secondary">
              <span>#{tag}</span>
              <button
                aria-label={t("scope.removeTagAria", { tag })}
                className="cursor-pointer rounded-xs p-0.5 hover:bg-muted"
                onClick={() => onRemoveTag(tag)}
                type="button"
              >
                <CloseIcon className="size-3" />
              </button>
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

export function ScopeKindsTagsSection({
  value,
  kindLabels,
  tagDraft,
  availableTags,
  onToggleKind,
  onTagDraftChange,
  onAddTag,
  onRemoveTag,
  onToggleDenyHardDelete,
}: {
  readonly value: TokenScope;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly tagDraft: string;
  readonly availableTags: readonly string[];
  readonly onToggleKind: (kind: DocumentKind) => void;
  readonly onTagDraftChange: (next: string) => void;
  readonly onAddTag: (raw: string) => void;
  readonly onRemoveTag: (tag: string) => void;
  readonly onToggleDenyHardDelete: (checked: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("scope.allowedDocumentKinds")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {DOCUMENT_KINDS.map((kind) => {
            const active = value.allowedKinds === undefined || value.allowedKinds.includes(kind);
            return (
              <Button
                key={kind}
                onClick={() => onToggleKind(kind)}
                size="xs"
                variant={active ? "default" : "outline"}
              >
                {kindLabels[kind]}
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

      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md bg-muted/30 px-3 py-2">
        <div className="flex flex-col">
          <span className="text-sm font-medium">{t("scope.denyHardDelete")}</span>
          <span className="text-xs text-muted-foreground">{t("scope.denyHardDeleteDesc")}</span>
        </div>
        <Switch checked={value.denyHardDelete} onCheckedChange={onToggleDenyHardDelete} />
      </label>
    </div>
  );
}

export function ScopeSummaryBadges({
  value,
  summary,
  effectiveCountLabel,
  kindLabels,
}: {
  readonly value: TokenScope;
  readonly summary: ScopeEffectiveSummary;
  readonly effectiveCountLabel: string;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const permissionLabelMap = getPermissionLabels(t);
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-3 text-xs">
      <Badge size="sm" variant="default">
        {permissionLabelMap[summary.permission]}
      </Badge>
      <Badge size="sm" variant="outline">
        {effectiveCountLabel}
      </Badge>
      {summary.includeDescendants && value.spaceIds !== "*" && (
        <Badge size="sm" variant="info">
          {t("scope.plusDescendants")}
        </Badge>
      )}
      <Badge size="sm" variant="outline">
        {summary.allowedKinds
          ? summary.allowedKinds.map((k) => kindLabels[k]).join(", ")
          : t("scope.allKinds")}
      </Badge>
      {summary.tagAllowlist && summary.tagAllowlist.length > 0 && (
        <Badge size="sm" variant="secondary">
          {t("scope.tagsSummary", {
            tags: summary.tagAllowlist.map((tag) => `#${tag}`).join(" "),
          })}
        </Badge>
      )}
      {summary.denyHardDelete && (
        <Badge size="sm" variant="warning">
          {t("scope.noHardDeleteBadge")}
        </Badge>
      )}
    </div>
  );
}
