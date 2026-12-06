import type { DocumentKind, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, FilterSelect, Input, Switch } from "@inkade/ui";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { MaximizeIcon } from "@solar-icons/react/linear/maximize";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import type React from "react";
import { useMemo } from "react";
import { getDocumentKindOptions } from "../../components/shell/domain-labels.ts";

export interface GraphToolbarProps {
  readonly searchQuery: string;
  readonly spaceFilter: SpaceId | null;
  readonly kindFilter: DocumentKind | null;
  readonly tagFilter: string | null;
  readonly includeSemantic: boolean;
  readonly includeIsolated: boolean;
  readonly spaces: readonly Space[];
  readonly availableTags: readonly string[];
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onSpaceFilterChange: (spaceId: SpaceId | null) => void;
  readonly onKindFilterChange: (kind: DocumentKind | null) => void;
  readonly onTagFilterChange: (tag: string | null) => void;
  readonly onIncludeSemanticChange: (next: boolean) => void;
  readonly onIncludeIsolatedChange: (next: boolean) => void;
  readonly onRunLayout: () => void;
  readonly onResetCamera: () => void;
}

export function GraphToolbar(props: GraphToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    searchQuery,
    spaceFilter,
    kindFilter,
    tagFilter,
    includeSemantic,
    includeIsolated,
    spaces,
    availableTags,
    nodeCount,
    edgeCount,
    onSearchQueryChange,
    onSpaceFilterChange,
    onKindFilterChange,
    onTagFilterChange,
    onIncludeSemanticChange,
    onIncludeIsolatedChange,
    onRunLayout,
    onResetCamera,
  } = props;

  const activeSpaceOptions = useMemo(
    () =>
      spaces
        .filter((s) => s.archivedAt === null)
        .map((s) => ({ value: s.id, label: s.name })),
    [spaces],
  );
  const kindOptions = useMemo(() => getDocumentKindOptions(t, "short"), [t]);
  const tagOptions = useMemo(
    () => availableTags.map((tag) => ({ value: tag, label: `#${tag}` })),
    [availableTags],
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-background/95 px-3 py-2 sm:px-4">
      <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 sm:w-auto sm:flex-1">
        <div className="w-full sm:w-56 lg:w-64 sm:flex-none">
          <Input
            aria-label={t("graph.searchPlaceholder")}
            className="h-8 text-xs"
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={t("graph.searchPlaceholder")}
            startAddon={<MagnifierIcon className="size-3.5" />}
            value={searchQuery}
          />
        </div>

        <FilterSelect<SpaceId>
          allLabel={t("graph.filterSpaceAll")}
          ariaLabel={t("graph.filterSpaceAll")}
          className="h-8 w-24 text-xs"
          onValueChange={onSpaceFilterChange}
          options={activeSpaceOptions}
          size="sm"
          value={spaceFilter}
        />

        <FilterSelect<DocumentKind>
          allLabel={t("graph.filterKindAll")}
          ariaLabel={t("graph.filterKindAll")}
          className="h-8 w-24 text-xs"
          onValueChange={onKindFilterChange}
          options={kindOptions}
          size="sm"
          value={kindFilter}
        />

        {availableTags.length > 0 ? (
          <FilterSelect<string>
            allLabel={t("graph.filterTagAll")}
            ariaLabel={t("graph.filterTagAll")}
            className="hidden h-8 w-24 text-xs sm:inline-flex"
            onValueChange={onTagFilterChange}
            options={tagOptions}
            size="sm"
            value={tagFilter}
          />
        ) : null}

        <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-foreground">
          <Switch
            aria-label={t("graph.toggleSemantic")}
            checked={includeSemantic}
            onCheckedChange={onIncludeSemanticChange}
          />
          <span className="whitespace-nowrap">{t("graph.toggleSemantic")}</span>
        </label>

        <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-foreground">
          <Switch
            aria-label={t("graph.toggleIsolated")}
            checked={includeIsolated}
            onCheckedChange={onIncludeIsolatedChange}
          />
          <span className="whitespace-nowrap">{t("graph.toggleIsolated")}</span>
        </label>
      </div>

      <div className="flex w-full shrink-0 items-center justify-end gap-1.5 sm:w-auto sm:gap-2">
        <span className="hidden text-xs text-muted-foreground xl:inline">
          {t("graph.statsSummary", { nodes: nodeCount, edges: edgeCount })}
        </span>
        <Button onClick={onRunLayout} size="xs" variant="outline">
          <RefreshIcon />
          <span>{t("graph.runLayout")}</span>
        </Button>
        <Button onClick={onResetCamera} size="xs" variant="ghost">
          <MaximizeIcon />
          <span>{t("graph.resetCamera")}</span>
        </Button>
      </div>
    </div>
  );
}
