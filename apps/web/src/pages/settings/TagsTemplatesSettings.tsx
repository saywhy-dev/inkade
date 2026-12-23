import type { WorkspaceTagEntry } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTags } from "@inkade/client-runtime";
import {
  Button,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  SettingsGroup,
  SettingsSectionHeader,
  Skeleton,
  TagPill,
  isSemanticHue,
} from "@inkade/ui";
import { CloseIcon, ExternalLinkIcon, PencilIcon, SearchIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { EntityContextMenu } from "../../features/shell/EntityContextMenu.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { TagGovernanceDialog } from "./tags/TagGovernanceDialog.tsx";
import { TemplatesGroupSection } from "./TemplatesSettings.tsx";

type TagsTemplatesSubView = "tags" | "templates";

function resolveInitialSubView(): TagsTemplatesSubView {
  if (typeof window === "undefined") return "tags";
  const hash = window.location.hash.replace(/^#/, "").trim().toLowerCase();
  return hash === "templates" ? "templates" : "tags";
}

type TagSortMode = "count" | "name";

function sortWorkspaceTags(
  entries: readonly WorkspaceTagEntry[],
  sortMode: TagSortMode,
): readonly WorkspaceTagEntry[] {
  return [...entries].sort((a, b) => {
    if (sortMode === "count" && b.count !== a.count) {
      return b.count - a.count;
    }
    const aLabel = a.displayName || a.tagKey;
    const bLabel = b.displayName || b.tagKey;
    const labelDiff = aLabel.localeCompare(bLabel);
    if (labelDiff !== 0) return labelDiff;
    return a.tagKey.localeCompare(b.tagKey);
  });
}

const TAG_SKELETON_WIDTHS = ["w-14", "w-20", "w-16", "w-24", "w-12", "w-18"] as const;
const INITIAL_VISIBLE_TAGS = 40;

function TagDirectoryChip({
  entry,
  onManage,
  onOpenLibrary,
}: {
  readonly entry: WorkspaceTagEntry;
  readonly onManage: (tagKey: string) => void;
  readonly onOpenLibrary: (tagKey: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayLabel = entry.displayName || entry.tagKey;
  const resolvedColor = isSemanticHue(entry.color) ? entry.color : undefined;

  return (
    <EntityContextMenu
      items={[
        {
          kind: "item",
          id: "manage-tag",
          label: t("settings.tagsManageTitle"),
          icon: <PencilIcon className="size-3.5" />,
          onSelect: () => onManage(entry.tagKey),
        },
        { kind: "separator", id: "sep-tag-nav" },
        {
          kind: "item",
          id: "open-library",
          label: t("nav.library"),
          icon: <ExternalLinkIcon className="size-3.5" />,
          onSelect: () => onOpenLibrary(entry.tagKey),
        },
      ]}
    >
      <span className="inline-flex">
        <TagPill
          color={resolvedColor}
          count={entry.count}
          onClick={() => onManage(entry.tagKey)}
          size="md"
          tag={displayLabel}
          tone="tinted"
        />
      </span>
    </EntityContextMenu>
  );
}

function TagDirectoryBody({
  isPending,
  totalCount,
  filteredTags,
  visibleTags,
  hasMoreTags,
  onShowAll,
  onManage,
  onOpenLibrary,
}: {
  readonly isPending: boolean;
  readonly totalCount: number;
  readonly filteredTags: readonly WorkspaceTagEntry[];
  readonly visibleTags: readonly WorkspaceTagEntry[];
  readonly hasMoreTags: boolean;
  readonly onShowAll: () => void;
  readonly onManage: (tagKey: string) => void;
  readonly onOpenLibrary: (tagKey: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return (
      <div aria-busy="true" className="flex flex-wrap gap-1.5">
        {TAG_SKELETON_WIDTHS.map((wClass, idx) => (
          <Skeleton className={`h-6 rounded-full ${wClass}`} key={idx} />
        ))}
      </div>
    );
  }
  if (totalCount === 0) {
    return <p className="text-xs text-muted-foreground">{t("settings.tagsOverviewEmpty")}</p>;
  }
  if (filteredTags.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("settings.noMatchingSections")}</p>;
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {visibleTags.map((entry) => (
          <TagDirectoryChip
            entry={entry}
            key={entry.tagKey}
            onManage={onManage}
            onOpenLibrary={onOpenLibrary}
          />
        ))}
      </div>
      {hasMoreTags ? (
        <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-2.5">
          <span className="text-xs tabular-nums text-muted-foreground">
            {`${visibleTags.length} / ${filteredTags.length}`}
          </span>
          <Button
            data-testid="tags-show-all-btn"
            onClick={onShowAll}
            size="xs"
            variant="ghost"
          >
            {`${t("settings.tagShowAll")} (${filteredTags.length})`}
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function TagsTemplatesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const highlightedSettingId = useHighlightedSettingId();
  const tagsQuery = useInkadeTags();
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);
  const [subView, setSubView] = useState<TagsTemplatesSubView>(resolveInitialSubView);
  const [tagQuery, setTagQuery] = useState("");
  const [tagSort, setTagSort] = useState<TagSortMode>("count");
  const [showAllTags, setShowAllTags] = useState(false);
  const [governedTagKey, setGovernedTagKey] = useState<string | null>(null);

  useEffect(() => {
    if (highlightedSettingId === "delete-template") {
      setSubView("templates");
    } else if (highlightedSettingId === "tags-management") {
      setSubView("tags");
    }
  }, [highlightedSettingId]);

  const handleSelectSubView = (next: TagsTemplatesSubView): void => {
    setSubView(next);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${next}`);
    }
  };

  const normalizedQuery = tagQuery.trim().toLowerCase();
  const filteredTags = useMemo(() => {
    const matched = normalizedQuery
      ? tags.filter(
          (entry) =>
            entry.displayName.toLowerCase().includes(normalizedQuery) ||
            entry.tagKey.toLowerCase().includes(normalizedQuery),
        )
      : tags;
    return sortWorkspaceTags(matched, tagSort);
  }, [normalizedQuery, tagSort, tags]);

  const visibleTags = showAllTags ? filteredTags : filteredTags.slice(0, INITIAL_VISIBLE_TAGS);
  const hasMoreTags = !showAllTags && filteredTags.length > INITIAL_VISIBLE_TAGS;
  const governedEntry = useMemo(
    () => (governedTagKey ? tags.find((entry) => entry.tagKey === governedTagKey) ?? null : null),
    [governedTagKey, tags],
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionTagsTemplatesDesc")}
        title={t("settings.sectionTagsTemplatesLabel")}
      />

      <SegmentedControl
        aria-label={t("settings.sectionTagsTemplatesLabel")}
        className="w-fit"
        data-testid="tags-templates-subview-tabs"
        size="sm"
      >
        <SegmentedControlItem
          data-testid="tags-templates-tab-tags"
          onClick={() => handleSelectSubView("tags")}
          pressed={subView === "tags"}
        >
          {t("settings.tagsTemplatesTabTags")}
        </SegmentedControlItem>
        <SegmentedControlItem
          data-testid="tags-templates-tab-templates"
          onClick={() => handleSelectSubView("templates")}
          pressed={subView === "templates"}
        >
          {t("settings.tagsTemplatesTabTemplates")}
        </SegmentedControlItem>
      </SegmentedControl>

      {subView === "tags" ? (
      <div data-setting-id="tags-management">
        <SettingsGroup
          action={
            tags.length > 0 ? (
              <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
                <SegmentedControl aria-label={t("library.sortLabel")} size="sm">
                  <SegmentedControlItem
                    data-testid="tags-sort-count"
                    onClick={() => setTagSort("count")}
                    pressed={tagSort === "count"}
                  >
                    {t("tagImpact.sortCount")}
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    data-testid="tags-sort-name"
                    onClick={() => setTagSort("name")}
                    pressed={tagSort === "name"}
                  >
                    {t("dialogs.spaceNameLabel")}
                  </SegmentedControlItem>
                </SegmentedControl>
                <Input
                  aria-label={t("settings.tagSearchPlaceholder")}
                  className="w-full min-w-0 sm:w-44"
                  endAddon={
                    tagQuery ? (
                      <Button
                        aria-label={t("settings.clearFilter")}
                        className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
                        onClick={() => setTagQuery("")}
                        size="icon-xs"
                        title={t("settings.clearFilter")}
                        type="button"
                        variant="ghost"
                      >
                        <CloseIcon className="size-3" />
                      </Button>
                    ) : undefined
                  }
                  onChange={(e) => {
                    setTagQuery(e.target.value);
                    setShowAllTags(false);
                  }}
                  placeholder={t("settings.tagSearchPlaceholder")}
                  size="sm"
                  startAddon={<SearchIcon />}
                  value={tagQuery}
                />
              </div>
            ) : undefined
          }
          description={t("settings.itemsTagsDesc")}
          title={t("settings.tagsOverviewTitle", { count: tags.length })}
        >
          <div className="px-4 py-3.5 sm:px-5">
            <TagDirectoryBody
              filteredTags={filteredTags}
              hasMoreTags={hasMoreTags}
              isPending={tagsQuery.isPending}
              onManage={setGovernedTagKey}
              onOpenLibrary={(key) => void navigate({ search: { tag: key }, to: "/library" })}
              onShowAll={() => setShowAllTags(true)}
              totalCount={tags.length}
              visibleTags={visibleTags}
            />
          </div>
        </SettingsGroup>
      </div>
      ) : (
        <TemplatesGroupSection />
      )}

      <TagGovernanceDialog
        availableTags={tags.map((entry) => entry.tagKey)}
        onOpenChange={(open) => {
          if (!open) setGovernedTagKey(null);
        }}
        open={governedEntry !== null}
        sourceColor={governedEntry?.color}
        sourceCount={governedEntry?.count}
        sourceTag={governedEntry?.tagKey ?? ""}
      />
    </div>
  );
}
