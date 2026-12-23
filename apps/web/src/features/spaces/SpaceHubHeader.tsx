import { SPACE_HUB_TABS, type Space, type SpaceId, type SpaceSummaryResponse } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SpaceIcon, Tabs, TabsList, TabsTab } from "@inkade/ui";
import { ChevronRightIcon, InfoCircleIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveSpaceParentChain } from "../shell/space-hierarchy.ts";
import { resolveSpaceCollaborationTotal } from "./space-collaboration-groups.ts";
import type { SpaceHubTab } from "./types.ts";

export interface SpaceHubHeaderProps {
  readonly space: Space | null;
  readonly spaces?: readonly Space[] | undefined;
  readonly summary: SpaceSummaryResponse | undefined;
  readonly projectsCount?: number | undefined;
  readonly activeTab: SpaceHubTab;
  readonly onTabChange: (tab: SpaceHubTab) => void;
  readonly onOpenOverview: () => void;
  readonly onSelectSpace?: ((spaceId: SpaceId) => void) | undefined;
}

function SpaceHubTabItem({
  tabKey,
  label,
  count,
  title,
  sublabel,
}: {
  readonly tabKey: SpaceHubTab;
  readonly label: string;
  readonly count: number | undefined;
  readonly title?: string | undefined;
  readonly sublabel?: string | undefined;
}): React.ReactElement {
  return (
    <TabsTab
      className="flex-none gap-1.5 px-1 text-xs font-medium"
      data-testid={`space-hub-tab-${tabKey}`}
      title={title}
      value={tabKey}
    >
      <span>{label}</span>
      {count !== undefined ? (
        <Badge className="h-4 min-w-4 justify-center px-1 font-mono tabular-nums" size="sm" variant="secondary">
          {count}
        </Badge>
      ) : null}
      {sublabel ? (
        <span className="hidden text-[11px] font-normal text-muted-foreground xl:inline">
          ({sublabel})
        </span>
      ) : null}
    </TabsTab>
  );
}

/**
 * Sleek single-line Space Hub header strip hosting space identity, overview drawer trigger,
 * 3-way peer tab switcher (`Documents | Tasks | Projects`), and conditional activity deep-link.
 */
export function SpaceHubHeader({
  space,
  spaces,
  summary,
  projectsCount,
  activeTab,
  onTabChange,
  onOpenOverview,
  onSelectSpace,
}: SpaceHubHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const tabsRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(tabsRef);
  const spaceTitle = space?.name ?? t("nav.spaces");
  const ancestorSpaces =
    space && spaces && spaces.length > 0
      ? resolveSpaceParentChain(spaces, space.id).slice(0, -1)
      : [];
  const collabCount = resolveSpaceCollaborationTotal(summary);
  const totalThreadCount = summary
    ? summary.activeThreadCount + (summary.waitingThreadCount ?? 0)
    : 0;
  const collabBreakdownTitle = summary
    ? `${t("spaceHub.statActiveThreads")}: ${totalThreadCount} · ${t("spaceHub.statOpenAnnotations")}: ${summary.openCommentCount}`
    : undefined;
  const hasSubspaceDocs = Boolean(
    summary &&
      summary.directDocumentCount !== undefined &&
      summary.directDocumentCount < summary.documentCount,
  );
  const docsBreakdownTitle =
    hasSubspaceDocs && summary && summary.directDocumentCount !== undefined
      ? t("spaceHub.docsCountSubspaceBreakdown", {
          direct: summary.directDocumentCount,
          total: summary.documentCount,
        })
      : undefined;
  const showCollabLink =
    (collabCount !== undefined && collabCount > 0) || activeTab === SPACE_HUB_TABS.byKey.Collab;

  return (
    <div
      className="flex h-[var(--inkade-header-h)] min-w-0 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[var(--inkade-pane-divider)] bg-background/95 px-3 lg:px-5"
      data-pane-tier="shell"
      data-testid="space-hub-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {ancestorSpaces.length > 0 ? (
          <nav
            aria-label={t("nav.spaces")}
            className="flex min-w-0 shrink items-center gap-0.5 overflow-hidden text-xs text-muted-foreground"
            data-testid="space-hub-parent-chain"
          >
            {ancestorSpaces.map((ancestor) => (
              <span className="inline-flex min-w-0 items-center gap-0.5" key={ancestor.id}>
                <button
                  className="inline-flex max-w-28 cursor-pointer items-center gap-1 truncate rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  data-testid={`space-hub-ancestor-${ancestor.id}`}
                  onClick={() => (onSelectSpace ? onSelectSpace(ancestor.id) : navigation.openSpace(ancestor.id))}
                  title={ancestor.name}
                  type="button"
                >
                  <SpaceIcon color={ancestor.color} icon={ancestor.icon} size="xs" />
                  <span className="truncate">{ancestor.name}</span>
                </button>
                <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
              </span>
            ))}
          </nav>
        ) : null}
        <SpaceIcon color={space?.color} icon={space?.icon} size="sm" withChip />
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight text-foreground">
          {spaceTitle}
        </h1>
        <Button
          aria-label={t("spaceHub.overviewBtn")}
          className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          data-testid="space-hub-overview-btn"
          onClick={onOpenOverview}
          size="xs"
          type="button"
          variant="ghost"
        >
          <InfoCircleIcon className="size-3.5" />
          <span className="hidden sm:inline">{t("spaceHub.overviewBtn")}</span>
        </Button>
      </div>

      <div className="flex h-full min-w-0 shrink items-center gap-2">
        <Tabs
          className="h-full min-w-0 shrink items-end gap-0"
          onValueChange={(next) => {
            if (next === "docs" || next === "tasks" || next === "projects") {
              onTabChange(next);
            }
          }}
          value={activeTab === SPACE_HUB_TABS.byKey.Collab ? "" : activeTab}
        >
          <TabsList
            aria-label={spaceTitle}
            className="inkade-scroll-fade-x ml-auto h-full min-w-0 max-w-full gap-2.5 overflow-x-auto pr-4 scroll-px-3"
            ref={tabsRef}
            size="sm"
            variant="underline"
          >
            <SpaceHubTabItem
              count={summary?.documentCount}
              label={t("spaceHub.tabDocuments")}
              sublabel={hasSubspaceDocs ? t("entities.spaceCountIncludesSubspaces") : undefined}
              tabKey={SPACE_HUB_TABS.byKey.Docs}
              title={docsBreakdownTitle}
            />
            <SpaceHubTabItem
              count={summary?.openTaskCount}
              label={t("spaceHub.tabTasks")}
              tabKey={SPACE_HUB_TABS.byKey.Tasks}
            />
            <SpaceHubTabItem
              count={projectsCount}
              label={t("spaceHub.tabProjects")}
              tabKey={SPACE_HUB_TABS.byKey.Projects}
            />
          </TabsList>
        </Tabs>
        {showCollabLink ? (
          <Button
            aria-pressed={activeTab === SPACE_HUB_TABS.byKey.Collab}
            className="shrink-0 gap-1.5 text-xs"
            data-testid="space-hub-collab-link"
            onClick={() => onTabChange(SPACE_HUB_TABS.byKey.Collab)}
            size="xs"
            title={collabBreakdownTitle}
            type="button"
            variant={activeTab === SPACE_HUB_TABS.byKey.Collab ? "secondary" : "ghost"}
          >
            <span>{t("entities.spaceCollabDeepLinkAction")}</span>
            {collabCount !== undefined && collabCount > 0 ? (
              <Badge className="h-4 min-w-4 justify-center px-1 font-mono tabular-nums" size="sm" variant="secondary">
                {collabCount}
              </Badge>
            ) : null}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
