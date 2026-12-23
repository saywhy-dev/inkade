import {
  PRIMARY_NAV_ITEM_IDS,
  SIDEBAR_BADGE_STYLES,
  type PrimaryNavItemId,
  type SidebarBadgeStyle,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, GlideHighlight, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { MoreHorizontalIcon } from "@inkade/ui/icons";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import {
  WORKSPACE_NAV_ITEMS,
  type WorkspaceNavItemSpec,
} from "../../features/shell/workspace-commands.ts";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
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
  readonly onCloseDrawers: () => void;
}

const PRIMARY_NAV_SPECS: Readonly<Partial<Record<PrimaryNavItemId, WorkspaceNavItemSpec>>> =
  Object.fromEntries(
    WORKSPACE_NAV_ITEMS.filter((item) => item.inPrimarySidebar).map((item) => [item.id, item]),
  );

const GRAPH_NAV_SPEC = WORKSPACE_NAV_ITEMS.find((item) => item.id === "graph");

function PrimaryNavEntryIcon({
  spec,
  active,
}: {
  readonly spec: WorkspaceNavItemSpec;
  readonly active: boolean;
}): React.ReactElement {
  const iconColor = active
    ? "text-foreground"
    : "text-muted-foreground group-hover/nav:text-foreground";
  return (
    <WorkspaceNavIcon
      className={cn(
        "inkade-nav-icon size-3.5 shrink-0 transition-colors duration-[var(--duration-micro)]",
        iconColor,
      )}
      iconKey={spec.iconKey}
      variant="duotone"
    />
  );
}

function hasActiveNavActivity(
  id: PrimaryNavItemId,
  params: {
    readonly pathname: string;
    readonly unifiedInboxCount: number;
  },
): boolean {
  const spec = PRIMARY_NAV_SPECS[id];
  if (spec && matchesNavRoute(spec, params.pathname, false)) return true;
  // Only Inbox has a live background activity counter; keep other items visible instead of
  // permanently banishing them into the overflow menu when marked `badged`.
  if (id === PRIMARY_NAV_ITEM_IDS.byKey.Inbox) return params.unifiedInboxCount > 0;
  return true;
}

function SidebarOverflowNavMenu({
  overflowNavIds,
  pathname,
  onCloseDrawers,
}: {
  readonly overflowNavIds: readonly PrimaryNavItemId[];
  readonly pathname: string;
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
        <MoreHorizontalIcon className="size-3.5 shrink-0" />
        <span className="truncate">{t("nav.moreNavLabel")}</span>
      </MenuTrigger>
      <MenuPopup align="start" side="right">
        {overflowNavIds.map((id) => {
          const spec = PRIMARY_NAV_SPECS[id];
          if (!spec) return null;
          const active = matchesNavRoute(spec, pathname, false);
          const to = WORKSPACE_NAV_ROUTE_MAP[spec.id];
          return (
            <MenuItem
              className={cn(active && "bg-sidebar-accent text-sidebar-accent-foreground")}
              key={id}
              onClick={() => { onCloseDrawers(); void navigate({ to }); }}
            >
              <PrimaryNavEntryIcon active={active} spec={spec} />
              <span>{t(spec.labelKey)}</span>
            </MenuItem>
          );
        })}
        {GRAPH_NAV_SPEC ? (() => {
          const graphActive = matchesNavRoute(GRAPH_NAV_SPEC, pathname, false);
          return (
            <MenuItem
              className={cn(graphActive && "bg-sidebar-accent text-sidebar-accent-foreground")}
              key="graph"
              onClick={() => { onCloseDrawers(); void navigate({ to: "/graph" }); }}
            >
              <WorkspaceNavIcon
                className={cn(
                  "size-3.5 shrink-0",
                  graphActive ? "text-foreground" : "text-muted-foreground",
                )}
                iconKey={GRAPH_NAV_SPEC.iconKey}
                variant="duotone"
              />
              <span>{t(GRAPH_NAV_SPEC.labelKey)}</span>
            </MenuItem>
          );
        })() : null}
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
  onCloseDrawers,
}: SidebarPrimaryNavSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const inboxBadgeCount =
    badgeStyle === SIDEBAR_BADGE_STYLES.byKey.Count && unifiedInboxCount > 0 ? String(unifiedInboxCount) : undefined;
  const inboxBadgeDot = badgeStyle === SIDEBAR_BADGE_STYLES.byKey.Dot && unifiedInboxCount > 0;

  const visibleNavIds: PrimaryNavItemId[] = [];
  const overflowNavIds: PrimaryNavItemId[] = [];
  for (const id of orderedNavIds) {
    if (
      hiddenNavSet.has(id) ||
      (badgedNavSet?.has(id) &&
        !hasActiveNavActivity(id, { pathname, unifiedInboxCount }))
    ) {
      overflowNavIds.push(id);
    } else {
      visibleNavIds.push(id);
    }
  }

  const appHotkeys = useAppHotkeys();
  const formatHotkey = useShortcutDisplayFormatter();

  return (
    <nav aria-label={t("nav.primaryWorkspaces")}>
      <div className="flex flex-col gap-0.5">
        <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent/75" mode="pointer">
          {visibleNavIds.map((id) => {
            const spec = PRIMARY_NAV_SPECS[id];
            if (!spec) return null;
            const active = matchesNavRoute(spec, pathname, false);
            const shortcut = spec.hotkeyId ? formatHotkey(appHotkeys[spec.hotkeyId]?.hotkey) : undefined;
            return (
              <SidebarNavLink
                active={active}
                badge={spec.id === "inbox" ? inboxBadgeCount : undefined}
                badgeDot={spec.id === "inbox" ? inboxBadgeDot : undefined}
                icon={<PrimaryNavEntryIcon active={active} spec={spec} />}
                key={id}
                label={t(spec.labelKey)}
                onNavigate={onCloseDrawers}
                shortcut={shortcut || undefined}
                to={WORKSPACE_NAV_ROUTE_MAP[spec.id]}
              />
            );
          })}
        </GlideHighlight>
        <SidebarOverflowNavMenu
          onCloseDrawers={onCloseDrawers}
          overflowNavIds={overflowNavIds}
          pathname={pathname}
        />
      </div>
    </nav>
  );
}
