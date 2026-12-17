import type { Space, SpaceSummaryResponse } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SpaceIcon, Tabs, TabsList, TabsTab } from "@inkade/ui";
import { InfoCircleIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
import { resolveSpaceCollaborationTotal } from "./space-collaboration-groups.ts";
import type { SpaceHubTab } from "./types.ts";

export interface SpaceHubHeaderProps {
  readonly space: Space | null;
  readonly summary: SpaceSummaryResponse | undefined;
  readonly projectsCount?: number | undefined;
  readonly activeTab: SpaceHubTab;
  readonly onTabChange: (tab: SpaceHubTab) => void;
  readonly onOpenOverview: () => void;
}

function SpaceHubTabItem({
  tabKey,
  label,
  count,
  title,
}: {
  readonly tabKey: SpaceHubTab;
  readonly label: string;
  readonly count: number | undefined;
  readonly title?: string | undefined;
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
    </TabsTab>
  );
}

/**
 * Sleek single-line Space Hub header strip hosting space identity, overview drawer trigger,
 * and 4-way tab switcher (`Documents | Tasks | Projects | Collaboration`).
 */
export function SpaceHubHeader({
  space,
  summary,
  projectsCount,
  activeTab,
  onTabChange,
  onOpenOverview,
}: SpaceHubHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const tabsRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(tabsRef);
  const spaceTitle = space?.name ?? t("nav.spaces");
  const collabCount = resolveSpaceCollaborationTotal(summary);
  const totalThreadCount = summary
    ? summary.activeThreadCount + (summary.waitingThreadCount ?? 0)
    : 0;
  const collabBreakdownTitle = summary
    ? `${t("spaceHub.statActiveThreads")}: ${totalThreadCount} · ${t("spaceHub.statOpenAnnotations")}: ${summary.openCommentCount}`
    : undefined;
  const docsBreakdownTitle =
    summary &&
    summary.directDocumentCount !== undefined &&
    summary.directDocumentCount < summary.documentCount
      ? t("spaceHub.docsCountSubspaceBreakdown", {
          direct: summary.directDocumentCount,
          total: summary.documentCount,
        })
      : undefined;

  return (
    <div
      className="flex h-[var(--inkade-header-h)] min-w-0 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[var(--inkade-pane-divider)] bg-background/95 px-3 lg:px-5"
      data-pane-tier="shell"
      data-testid="space-hub-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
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

      <Tabs
        className="h-full min-w-0 shrink items-end gap-0"
        onValueChange={(next) => {
          if (next === "docs" || next === "tasks" || next === "projects" || next === "collab") {
            onTabChange(next);
          }
        }}
        value={activeTab}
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
            tabKey="docs"
            title={docsBreakdownTitle}
          />
          <SpaceHubTabItem
            count={summary?.openTaskCount}
            label={t("spaceHub.tabTasks")}
            tabKey="tasks"
          />
          <SpaceHubTabItem
            count={projectsCount}
            label={t("spaceHub.tabProjects")}
            tabKey="projects"
          />
          <SpaceHubTabItem
            count={collabCount}
            label={t("spaceHub.tabCollaboration")}
            tabKey="collab"
            title={collabBreakdownTitle}
          />
        </TabsList>
      </Tabs>
    </div>
  );
}
