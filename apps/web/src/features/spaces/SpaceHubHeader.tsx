import type { Space, SpaceSummaryResponse } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, SpaceIcon } from "@inkade/ui";
import { InfoCircleIcon } from "@inkade/ui/icons";
import type React from "react";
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

function SpaceHubTabButton({
  tabKey,
  label,
  count,
  active,
  title,
  onSelect,
}: {
  readonly tabKey: SpaceHubTab;
  readonly label: string;
  readonly count: number | undefined;
  readonly active: boolean;
  readonly title?: string | undefined;
  readonly onSelect: (tab: SpaceHubTab) => void;
}): React.ReactElement {
  return (
    <button
      aria-selected={active}
      className={cn(
        "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors",
        active
          ? "bg-background text-foreground shadow-xs"
          : "text-muted-foreground hover:text-foreground",
      )}
      data-testid={`space-hub-tab-${tabKey}`}
      onClick={() => onSelect(tabKey)}
      role="tab"
      title={title}
      type="button"
    >
      <span>{label}</span>
      {count !== undefined ? (
        <span
          className={cn(
            "font-mono text-[11px] leading-none tabular-nums",
            active ? "text-foreground/80" : "text-muted-foreground",
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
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
  const spaceTitle = space?.name ?? t("nav.spaces");
  const collabCount = resolveSpaceCollaborationTotal(summary);
  const collabBreakdownTitle = summary
    ? `${t("spaceHub.statActiveThreads")}: ${summary.activeThreadCount} · ${t("spaceHub.statOpenAnnotations")}: ${summary.openCommentCount}`
    : undefined;

  return (
    <div
      className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-3 lg:px-5"
      data-testid="space-hub-header"
    >
      <div className="flex min-w-0 items-center gap-2">
        <SpaceIcon color={space?.color} icon={space?.icon} size="sm" withChip />
        <h1 className="min-w-0 truncate text-sm font-semibold tracking-tight text-foreground">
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

      <div
        aria-label={spaceTitle}
        className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/55 p-0.5"
        role="tablist"
      >
        <SpaceHubTabButton
          active={activeTab === "docs"}
          count={summary?.documentCount}
          label={t("spaceHub.tabDocuments")}
          onSelect={onTabChange}
          tabKey="docs"
        />
        <SpaceHubTabButton
          active={activeTab === "tasks"}
          count={summary?.openTaskCount}
          label={t("spaceHub.tabTasks")}
          onSelect={onTabChange}
          tabKey="tasks"
        />
        <SpaceHubTabButton
          active={activeTab === "projects"}
          count={projectsCount}
          label={t("spaceHub.tabProjects")}
          onSelect={onTabChange}
          tabKey="projects"
        />
        <SpaceHubTabButton
          active={activeTab === "collab"}
          count={collabCount}
          label={t("spaceHub.tabCollaboration")}
          onSelect={onTabChange}
          tabKey="collab"
          title={collabBreakdownTitle}
        />
      </div>
    </div>
  );
}
