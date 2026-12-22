"use client";

import {
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  type ContentTrustTier,
  type EntityType,
  type EntityTypePattern,
  resolveAllowedSpaceIds,
  type Space,
  type SpaceId,
  stripTagPrefix,
  summarizeEffectiveScope,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, Separator } from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import { ScopeSentence } from "./ScopeSentence.tsx";
import {
  ScopeEntityTypesTagsSection,
  ScopePermissionSection,
  ScopeSpaceTreeSection,
  ScopeSummaryBadges,
} from "./ScopeTreeSections.tsx";
import { ScopeTrustTiersSection } from "./ScopeTrustTiersSection.tsx";

const SCOPE_SELECTABLE_ENTITY_TYPES: readonly EntityType[] = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.OutlineNode,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.ProjectMilestone,
  CORE_ENTITY_TYPES.byKey.EntityComment,
  CORE_ENTITY_TYPES.byKey.EntityLink,
  CORE_ENTITY_TYPES.byKey.EntityTag,
  CORE_ENTITY_TYPES.byKey.ObjectBlob,
  CORE_ENTITY_TYPES.byKey.ObjectType,
  CORE_ENTITY_TYPES.byKey.EntityPropertySchema,
  CORE_ENTITY_TYPES.byKey.WorkflowState,
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.DocumentTemplate,
  CORE_ENTITY_TYPES.byKey.SavedView,
  CORE_ENTITY_TYPES.byKey.ContextPack,
  CORE_ENTITY_TYPES.byKey.AttachmentMeta,
];

function toggleScopeTrustTier(
  value: TokenScope,
  tier: ContentTrustTier,
): TokenScope {
  const current = value.allowedTrustTiers ?? [...CONTENT_TRUST_TIERS.values];
  const next = current.includes(tier)
    ? current.filter((item) => item !== tier)
    : [...current, tier];
  // An explicit empty set is a deny-all contract; the picker never emits it silently.
  if (next.length === 0 || next.length === CONTENT_TRUST_TIERS.values.length) {
    const { allowedTrustTiers: _omitted, ...rest } = value;
    return rest;
  }
  return { ...value, allowedTrustTiers: next };
}

function setScopeDenyAllTrustTiers(value: TokenScope): TokenScope {
  const { allowedTrustTiers: _omitted, ...rest } = value;
  return rest;
}

export interface SpaceSelectionNode {
  readonly space: Space;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly isDirectlySelected: boolean;
  readonly isInherited: boolean;
}

export function buildSpaceSelectionTree(
  spaces: readonly Space[],
  scope: TokenScope,
): SpaceSelectionNode[] {
  const activeSpaces = spaces.filter((s) => s.archivedAt === null);
  const activeIds = new Set(activeSpaces.map((s) => s.id));
  const byParent = new Map<string | null, Space[]>();

  for (const space of activeSpaces) {
    const parentKey =
      space.parentId !== null && activeIds.has(space.parentId) ? space.parentId : null;
    const list = byParent.get(parentKey);
    if (list) list.push(space);
    else byParent.set(parentKey, [space]);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  const directSet = scope.spaceIds === "*" ? null : new Set<string>(scope.spaceIds);
  const resolvedSet = resolveAllowedSpaceIds(scope, activeSpaces);
  const flattened: SpaceSelectionNode[] = [];
  const visited = new Set<string>();

  function walk(parentId: string | null, depth: number): void {
    for (const space of byParent.get(parentId) ?? []) {
      if (visited.has(space.id)) continue;
      visited.add(space.id);
      const children = byParent.get(space.id) ?? [];
      const isDirect = directSet === null ? true : directSet.has(space.id);
      const isAllowed = resolvedSet === "*" ? true : resolvedSet.has(space.id);
      flattened.push({
        space,
        depth,
        hasChildren: children.length > 0,
        isDirectlySelected: isDirect,
        isInherited: !isDirect && isAllowed,
      });
      walk(space.id, depth + 1);
    }
  }

  walk(null, 0);
  return flattened;
}

function filterVisibleSpaceNodes(
  treeNodes: readonly SpaceSelectionNode[],
  collapsedIds: ReadonlySet<string>,
): SpaceSelectionNode[] {
  const result: SpaceSelectionNode[] = [];
  let hiddenDepth: number | null = null;
  for (const item of treeNodes) {
    if (hiddenDepth !== null) {
      if (item.depth > hiddenDepth) continue;
      hiddenDepth = null;
    }
    result.push(item);
    if (collapsedIds.has(item.space.id) && item.hasChildren) hiddenDepth = item.depth;
  }
  return result;
}

function toggleScopeSpaceId(value: TokenScope, spaces: readonly Space[], spaceId: SpaceId): TokenScope {
  if (value.spaceIds === "*") {
    return {
      ...value,
      spaceIds: spaces.filter((s) => s.archivedAt === null && s.id !== spaceId).map((s) => s.id),
    };
  }
  const next = new Set(value.spaceIds);
  if (next.has(spaceId)) next.delete(spaceId);
  else next.add(spaceId);
  return { ...value, spaceIds: [...next] };
}

function toggleScopeEntityTypePattern(
  value: TokenScope,
  pattern: EntityTypePattern,
): TokenScope {
  if (pattern === "*") {
    if (value.allowedEntityTypes === undefined || value.allowedEntityTypes.includes("*")) {
      return { ...value, allowedEntityTypes: [] };
    }
    const { allowedEntityTypes: _omitted, ...rest } = value;
    return rest;
  }
  const current =
    value.allowedEntityTypes === undefined || value.allowedEntityTypes.includes("*")
      ? []
      : [...value.allowedEntityTypes];
  const exists = current.includes(pattern);
  const next = exists ? current.filter((p) => p !== pattern) : [...current, pattern];
  return { ...value, allowedEntityTypes: next };
}

function setScopeDenyAllEntityTypes(value: TokenScope): TokenScope {
  return { ...value, allowedEntityTypes: [] };
}

function clearScopeEntityTypeRestrictions(value: TokenScope): TokenScope {
  const { allowedEntityTypes: _omitted, ...rest } = value;
  return rest;
}

export interface ScopeTreePickerProps {
  readonly spaces: readonly Space[];
  readonly value: TokenScope;
  readonly onChange: (next: TokenScope) => void;
  readonly availableTags?: readonly string[] | undefined;
  readonly variant?: "card" | "embedded" | undefined;
  readonly className?: string | undefined;
  readonly clipperRestricted?: { readonly allowedEntityTypes: readonly EntityType[] } | undefined;
}

export function ScopeTreePicker({
  spaces,
  value,
  onChange,
  availableTags = [],
  variant = "card",
  className,
  clipperRestricted,
}: ScopeTreePickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [tagDraft, setTagDraft] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const treeNodes = useMemo(() => buildSpaceSelectionTree(spaces, value), [spaces, value]);
  const visibleNodes = useMemo(
    () => filterVisibleSpaceNodes(treeNodes, collapsedIds),
    [treeNodes, collapsedIds],
  );
  const summary = useMemo(() => summarizeEffectiveScope(value, spaces), [value, spaces]);

  const addTag = (raw: string): void => {
    const clean = stripTagPrefix(raw);
    if (!clean) return;
    const existing = value.tagAllowlist ? [...value.tagAllowlist] : [];
    if (!existing.includes(clean)) onChange({ ...value, tagAllowlist: [...existing, clean] });
    setTagDraft("");
  };

  const removeTag = (tag: string): void => {
    const next = (value.tagAllowlist ?? []).filter((tItem) => tItem !== tag);
    if (next.length === 0) {
      const { tagAllowlist: _omitted, ...rest } = value;
      onChange(rest);
    } else {
      onChange({ ...value, tagAllowlist: next });
    }
  };

  const toggleCollapse = (spaceId: string): void => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(spaceId)) next.delete(spaceId);
      else next.add(spaceId);
      return next;
    });
  };

  const effectiveCountLabel =
    summary.allowedSpaceIds === "*"
      ? t("scope.allSpacesLabel")
      : t("scope.spacesCount", { count: summary.allowedSpaceIds.length });

  return (
    <div
      className={cn(
        variant === "card"
          ? "flex flex-col gap-4 rounded-lg border border-border bg-card p-4 text-card-foreground"
          : "flex flex-col gap-4",
        className,
      )}
    >
      {!clipperRestricted ? (
        <>
          <ScopePermissionSection
            onChangePermission={(permission) => onChange({ ...value, permission })}
            summaryPermission={summary.permission}
            value={value}
          />
          <Separator />
        </>
      ) : null}
      <ScopeSpaceTreeSection
        collapsedIds={collapsedIds}
        effectiveCountLabel={effectiveCountLabel}
        onToggleAllSpaces={(checked) => onChange({ ...value, spaceIds: checked ? "*" : [] })}
        onToggleCollapse={toggleCollapse}
        onToggleIncludeDescendants={(checked) => onChange({ ...value, includeDescendants: checked })}
        onToggleSpace={(spaceId) => onChange(toggleScopeSpaceId(value, spaces, spaceId))}
        value={value}
        visibleNodes={visibleNodes}
      />
      <Separator />
      <ScopeEntityTypesTagsSection
        availableTags={availableTags}
        entityTypeOptions={
          clipperRestricted ? clipperRestricted.allowedEntityTypes : SCOPE_SELECTABLE_ENTITY_TYPES
        }
        lockDenyHardDelete={Boolean(clipperRestricted)}
        onAddTag={addTag}
        onClearEntityTypeRestrictions={() => onChange(clearScopeEntityTypeRestrictions(value))}
        onDenyAllEntityTypes={() => onChange(setScopeDenyAllEntityTypes(value))}
        onRemoveTag={removeTag}
        onTagDraftChange={setTagDraft}
        onToggleDenyHardDelete={(checked) => onChange({ ...value, denyHardDelete: checked })}
        onToggleEntityTypePattern={(pattern) => onChange(toggleScopeEntityTypePattern(value, pattern))}
        restrictToAllowedEntityTypes={Boolean(clipperRestricted)}
        tagDraft={tagDraft}
        value={value}
      />
      <Separator />
      <ScopeTrustTiersSection
        onClear={() => onChange(setScopeDenyAllTrustTiers(value))}
        onToggle={(tier) => onChange(toggleScopeTrustTier(value, tier))}
        value={value}
      />
      <ScopeSummaryBadges
        effectiveCountLabel={effectiveCountLabel}
        summary={summary}
        value={value}
      />
      <ScopeSentence spaces={spaces} scope={value} />
    </div>
  );
}
