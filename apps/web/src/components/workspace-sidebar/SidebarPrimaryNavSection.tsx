import type { PrimaryNavItemId, SidebarBadgeStyle } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, GlideHighlight, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { MoreHorizontalIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import {
  WORKSPACE_NAV_ITEMS,
  type WorkspaceNavItemSpec,
} from "../../features/shell/workspace-commands.ts";
import { matchesNavRoute, WORKSPACE_NAV_ROUTE_MAP } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";
import { SidebarNavLink } from "./SidebarNavLink.tsx";

export interface SidebarPrimaryNavSectionProps {
  readonly orderedNavIds: readonly PrimaryNavItemId[];
  readonly hiddenNavSet: ReadonlySet<PrimaryNavItemId>;
  readonly badgedNavSet?: ReadonlySet<PrimaryNavItemId> | undefined;
  readonly badgeStyle: SidebarBadgeStyle;
  readonly pathname: string;
  readonly unifiedInboxCount: number;
  readonly runningThreadsCount: number;
  readonly hasAttentionThreads: boolean;
  readonly onCloseDrawers: () => void;
}

const PRIMARY_NAV_SPECS: Readonly<Partial<Record<PrimaryNavItemId, WorkspaceNavItemSpec>>> =
  Object.fromEntries(
    WORKSPACE_NAV_ITEMS.filter((item) => item.inPrimarySidebar).map((item) => [item.id, item]),
  );

const PROJECTS_NAV_SPEC = WORKSPACE_NAV_ITEMS.find((item) => item.id === "projects");
const GRAPH_NAV_SPEC = WORKSPACE_NAV_ITEMS.find((item) => item.id === "graph");

function PrimaryNavEntryIcon({
  spec,
  active,
  showThreadsIndicator,
  hasAttentionThreads,
  runningThreadsCount,
}: {
  readonly spec: WorkspaceNavItemSpec;
  readonly active: boolean;
  readonly showThreadsIndicator: boolean;
  readonly hasAttentionThreads: boolean;
  readonly runningThreadsCount: number;
}): React.ReactElement {
  const iconColor = active
    ? "text-foreground"
    : "text-muted-foreground group-hover/nav:text-foreground";
  const baseIcon = (
    <WorkspaceNavIcon
      className={cn(
        "inkade-nav-icon size-4 shrink-0 transition-colors duration-[var(--duration-micro)]",
        iconColor,
      )}
      iconKey={spec.iconKey}
      variant="duotone"
    />
  );
  if (spec.id !== "threads" || !showThreadsIndicator) return baseIcon;
  return (
    <span className="relative inline-flex shrink-0 items-center">
      {baseIcon}
      <span
        aria-hidden="true"
        className={cn(
          "absolute -top-0.5 -right-0.5 size-1.5 rounded-full",
          hasAttentionThreads ? "bg-warning" : "bg-blue-500 animate-pulse",
        )}
        data-motion-essential={runningThreadsCount > 0 ? "pulse" : undefined}
      />
    </span>
  );
}

function hasActiveNavActivity(
  id: PrimaryNavItemId,
  params: {
    readonly pathname: string;
    readonly unifiedInboxCount: number;
    readonly runningThreadsCount: number;
    readonly hasAttentionThreads: boolean;
  },
): boolean {
  const spec = PRIMARY_NAV_SPECS[id];
  if (spec && matchesNavRoute(spec, params.pathname, false)) return true;
  if (id === "inbox") return params.unifiedInboxCount > 0;
  if (id === "threads") return params.runningThreadsCount > 0 || params.hasAttentionThreads;
  return false;
}

function SidebarOverflowNavMenu({
  overflowNavIds,
  pathname,
  showThreadsIndicator,
  hasAttentionThreads,
  runningThreadsCount,
  onCloseDrawers,
}: {
  readonly overflowNavIds: readonly PrimaryNavItemId[];
  readonly pathname: string;
  readonly showThreadsIndicator: boolean;
  readonly hasAttentionThreads: boolean;
  readonly runningThreadsCount: number;
  readonly onCloseDrawers: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  if (overflowNavIds.length === 0 && !GRAPH_NAV_SPEC) return null;

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors duration-[var(--duration-micro)] hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
            data-testid="sidebar-more-nav-trigger"
            type="button"
          />
        }
      >
        <MoreHorizontalIcon className="size-4 shrink-0" />
        <span className="truncate">{t("nav.moreNavLabel")}</span>
      </MenuTrigger>
      <MenuPopup align="start" side="right">
        {overflowNavIds.map((id) => {
          const spec = PRIMARY_NAV_SPECS[id];
          if (!spec) return null;
          const active = matchesNavRoute(spec, pathname, false);
          const to = WORKSPACE_NAV_ROUTE_MAP[spec.id];
          return (
            <MenuItem key={id} onClick={() => { onCloseDrawers(); void navigate({ to }); }}>
              <PrimaryNavEntryIcon
                active={active}
                hasAttentionThreads={hasAttentionThreads}
                runningThreadsCount={runningThreadsCount}
                showThreadsIndicator={showThreadsIndicator}
                spec={spec}
              />
              <span>{t(spec.labelKey)}</span>
            </MenuItem>
          );
        })}
        {GRAPH_NAV_SPEC ? (
          <MenuItem key="graph" onClick={() => { onCloseDrawers(); void navigate({ to: "/graph" }); }}>
            <WorkspaceNavIcon className="size-4 shrink-0 text-muted-foreground" iconKey={GRAPH_NAV_SPEC.iconKey} variant="duotone" />
            <span>{t(GRAPH_NAV_SPEC.labelKey)}</span>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function SidebarPrimaryNavSection({
  orderedNavIds,
  hiddenNavSet,
  badgedNavSet,
  badgeStyle,
  pathname,
  unifiedInboxCount,
  runningThreadsCount,
  hasAttentionThreads,
  onCloseDrawers,
}: SidebarPrimaryNavSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const inboxBadgeCount =
    badgeStyle === "count" && unifiedInboxCount > 0 ? String(unifiedInboxCount) : undefined;
  const inboxBadgeDot = badgeStyle === "dot" && unifiedInboxCount > 0;
  const showThreadsIndicator = badgeStyle !== "hidden" && (hasAttentionThreads || runningThreadsCount > 0);

  const visibleNavIds: PrimaryNavItemId[] = [];
  const overflowNavIds: PrimaryNavItemId[] = [];
  for (const id of orderedNavIds) {
    if (
      hiddenNavSet.has(id) ||
      (badgedNavSet?.has(id) &&
        !hasActiveNavActivity(id, { pathname, unifiedInboxCount, runningThreadsCount, hasAttentionThreads }))
    ) {
      overflowNavIds.push(id);
    } else {
      visibleNavIds.push(id);
    }
  }

  return (
    <nav aria-label={t("nav.primaryWorkspaces")}>
      <div className="flex flex-col gap-0.5">
        <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent/75" mode="pointer">
          {visibleNavIds.map((id) => {
            const spec = PRIMARY_NAV_SPECS[id];
            if (!spec) return null;
            const active = matchesNavRoute(spec, pathname, false);
            return (
              <SidebarNavLink
                active={active}
                badge={spec.id === "inbox" ? inboxBadgeCount : undefined}
                badgeDot={spec.id === "inbox" ? inboxBadgeDot : undefined}
                icon={
                  <PrimaryNavEntryIcon
                    active={active}
                    hasAttentionThreads={hasAttentionThreads}
                    runningThreadsCount={runningThreadsCount}
                    showThreadsIndicator={showThreadsIndicator}
                    spec={spec}
                  />
                }
                key={id}
                label={t(spec.labelKey)}
                onNavigate={onCloseDrawers}
                shortcut={spec.chord}
                to={WORKSPACE_NAV_ROUTE_MAP[spec.id]}
              />
            );
          })}
          {PROJECTS_NAV_SPEC ? (
            <SidebarNavLink
              active={matchesNavRoute(PROJECTS_NAV_SPEC, pathname, false)}
              icon={
                <PrimaryNavEntryIcon
                  active={matchesNavRoute(PROJECTS_NAV_SPEC, pathname, false)}
                  hasAttentionThreads={false}
                  runningThreadsCount={0}
                  showThreadsIndicator={false}
                  spec={PROJECTS_NAV_SPEC}
                />
              }
              key="projects"
              label={t(PROJECTS_NAV_SPEC.labelKey)}
              onNavigate={onCloseDrawers}
              shortcut={PROJECTS_NAV_SPEC.chord}
              to={WORKSPACE_NAV_ROUTE_MAP.projects}
            />
          ) : null}
        </GlideHighlight>
        <SidebarOverflowNavMenu
          hasAttentionThreads={hasAttentionThreads}
          onCloseDrawers={onCloseDrawers}
          overflowNavIds={overflowNavIds}
          pathname={pathname}
          runningThreadsCount={runningThreadsCount}
          showThreadsIndicator={showThreadsIndicator}
        />
      </div>
    </nav>
  );
}
