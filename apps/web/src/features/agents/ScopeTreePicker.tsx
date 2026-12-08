"use client";

import {
  DOCUMENT_KINDS,
  type DocumentKind,
  resolveAllowedSpaceIds,
  type Space,
  type SpaceId,
  stripTagPrefix,
  summarizeEffectiveScope,
  type TokenScope,
} from "@inkade/core";
import { getDocumentKindLabelMap } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, Separator } from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import { ScopeSentence } from "./ScopeSentence.tsx";
import {
  ScopeKindsTagsSection,
  ScopePermissionSection,
  ScopeSpaceTreeSection,
  ScopeSummaryBadges,
} from "./ScopeTreeSections.tsx";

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

function toggleScopeDocumentKind(value: TokenScope, kind: DocumentKind): TokenScope {
  const current = value.allowedKinds ? [...value.allowedKinds] : [...DOCUMENT_KINDS];
  const next = current.includes(kind) ? current.filter((k) => k !== kind) : [...current, kind];
  if (next.length === DOCUMENT_KINDS.length) {
    const { allowedKinds: _omitted, ...rest } = value;
    return rest;
  }
  return { ...value, allowedKinds: next.length > 0 ? next : [kind] };
}

export interface ScopeTreePickerProps {
  readonly spaces: readonly Space[];
  readonly value: TokenScope;
  readonly onChange: (next: TokenScope) => void;
  readonly availableTags?: readonly string[] | undefined;
  readonly variant?: "card" | "embedded" | undefined;
  readonly className?: string | undefined;
}

export function ScopeTreePicker({
  spaces,
  value,
  onChange,
  availableTags = [],
  variant = "card",
  className,
}: ScopeTreePickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [tagDraft, setTagDraft] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const kindLabels = getDocumentKindLabelMap(t);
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
      <ScopePermissionSection
        onChangePermission={(permission) => onChange({ ...value, permission })}
        summaryPermission={summary.permission}
        value={value}
      />
      <Separator />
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
      <ScopeKindsTagsSection
        availableTags={availableTags}
        kindLabels={kindLabels}
        onAddTag={addTag}
        onRemoveTag={removeTag}
        onTagDraftChange={setTagDraft}
        onToggleDenyHardDelete={(checked) => onChange({ ...value, denyHardDelete: checked })}
        onToggleKind={(kind) => onChange(toggleScopeDocumentKind(value, kind))}
        tagDraft={tagDraft}
        value={value}
      />
      <ScopeSummaryBadges
        effectiveCountLabel={effectiveCountLabel}
        kindLabels={kindLabels}
        summary={summary}
        value={value}
      />
      <ScopeSentence spaces={spaces} scope={value} />
    </div>
  );
}
