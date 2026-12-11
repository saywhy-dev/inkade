import type { DocumentKind, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, FilterSelect, Input, Switch, type SwitchProps } from "@inkade/ui";
import { MaximizeIcon, RefreshIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { getDocumentKindOptions } from "../../components/shell/domain-labels.ts";

const GRAPH_SWITCH_STYLE: NonNullable<SwitchProps["style"]> = {
  "--cui-switch-inline-size": "1.75rem",
  "--cui-switch-height": "1rem",
  "--cui-switch-thumb-inline-size": "0.75rem",
};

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

function GraphToolbarHeader({
  nodeCount,
  edgeCount,
  onRunLayout,
  onResetCamera,
}: {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly onRunLayout: () => void;
  readonly onResetCamera: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
          {t("graph.pageTitle")}
        </h1>
        <span className="hidden text-xs text-muted-foreground sm:inline">
          {t("graph.statsSummary", { nodes: nodeCount, edges: edgeCount })}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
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
    <div className="flex flex-col border-b bg-background/95">
      <GraphToolbarHeader
        edgeCount={edgeCount}
        nodeCount={nodeCount}
        onResetCamera={onResetCamera}
        onRunLayout={onRunLayout}
      />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/50 px-3 py-1.5 sm:px-4">
        <div className="w-full sm:w-52 lg:w-60 sm:flex-none">
          <Input
            aria-label={t("graph.searchPlaceholder")}
            className="h-8 text-xs"
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={t("graph.searchPlaceholder")}
            startAddon={<SearchIcon className="size-3.5" />}
            value={searchQuery}
          />
        </div>

        <FilterSelect<SpaceId>
          allLabel={t("graph.filterSpaceAll")}
          ariaLabel={t("graph.filterSpaceAll")}
          className="h-8 w-28 text-xs"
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

        <div className="flex flex-wrap items-center gap-3 pl-0.5">
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 py-0.5 text-xs font-medium text-foreground select-none">
            <Switch
              aria-label={t("graph.toggleSemantic")}
              checked={includeSemantic}
              onCheckedChange={onIncludeSemanticChange}
              style={GRAPH_SWITCH_STYLE}
            />
            <span className="whitespace-nowrap">{t("graph.toggleSemantic")}</span>
          </label>

          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 py-0.5 text-xs font-medium text-foreground select-none">
            <Switch
              aria-label={t("graph.toggleIsolated")}
              checked={includeIsolated}
              onCheckedChange={onIncludeIsolatedChange}
              style={GRAPH_SWITCH_STYLE}
            />
            <span className="whitespace-nowrap">{t("graph.toggleIsolated")}</span>
          </label>
        </div>
      </div>
    </div>
  );
}
