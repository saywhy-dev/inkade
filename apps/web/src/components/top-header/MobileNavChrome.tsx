import { PRIMARY_NAV_ITEM_IDS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn } from "@inkade/ui";
import { PlusIcon } from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useUnifiedWorkspaceBadges } from "../../features/inbox/use-unified-badges.ts";
import { WORKSPACE_NAV_ITEMS, type WorkspaceNavItemSpec } from "../../features/shell/workspace-commands.ts";
import { matchesNavRoute, WORKSPACE_NAV_ROUTE_MAP } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";

export interface MobileNavChromeProps {
  readonly pathname: string;
  readonly hideQuickCapture?: boolean | undefined;
  readonly onOpenQuickCapture: () => void;
}

const MOBILE_TAB_SPEC_IDS = [
  PRIMARY_NAV_ITEM_IDS.byKey.Daily,
  PRIMARY_NAV_ITEM_IDS.byKey.Tasks,
  PRIMARY_NAV_ITEM_IDS.byKey.Inbox,
  PRIMARY_NAV_ITEM_IDS.byKey.Library,
] as const;
const NAV_SPEC_BY_ID = new Map(WORKSPACE_NAV_ITEMS.map((item) => [item.id, item]));

function resolveMobileTabSpecs(): readonly WorkspaceNavItemSpec[] {
  return MOBILE_TAB_SPEC_IDS.flatMap((id) => {
    const spec = NAV_SPEC_BY_ID.get(id);
    return spec ? [spec] : [];
  });
}

function MobileTabLink({
  spec,
  pathname,
  badge,
}: {
  readonly spec: WorkspaceNavItemSpec;
  readonly pathname: string;
  readonly badge?: number | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const active =
    matchesNavRoute(spec, pathname, false) ||
    (spec.id === "library" && pathname.startsWith("/docs/"));
  const to = WORKSPACE_NAV_ROUTE_MAP[spec.id];
  const label = t(spec.compactLabelKey ?? spec.labelKey);

  return (
    <Link
      className={cn(
        "relative flex min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-2 text-[11px] transition-colors",
        active ? "font-medium text-foreground" : "text-muted-foreground",
      )}
      to={to}
    >
      <span className="relative">
        <WorkspaceNavIcon className="size-4" iconKey={spec.iconKey} />
        {badge !== undefined && badge > 0 ? (
          <Badge
            className="absolute -top-1 -right-2 h-3.5 min-w-3.5 justify-center px-1 font-bold ring-1 ring-background"
            size="sm"
            variant="warning"
          >
            {badge > 99 ? "99+" : badge}
          </Badge>
        ) : null}
      </span>
      <span className="max-w-full truncate leading-tight">{label}</span>
    </Link>
  );
}

export function MobileNavChrome({
  pathname,
  hideQuickCapture = false,
  onOpenQuickCapture,
}: MobileNavChromeProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const badges = useUnifiedWorkspaceBadges();
  const tabSpecs = resolveMobileTabSpecs();
  const leadingTabs = tabSpecs.slice(0, 2);
  const trailingTabs = tabSpecs.slice(2);

  const badgeById: Readonly<Partial<Record<WorkspaceNavItemSpec["id"], number | undefined>>> = {
    inbox: badges.inboxExceptionsCount > 0 ? badges.inboxExceptionsCount : undefined,
  };

  return (
    <div className="md:hidden" data-slot="app-mobile-nav">
      <nav
        aria-label={t("nav.mobileNav")}
        className={cn(
          "safe-area-bottom fixed inset-x-0 bottom-0 z-30 grid items-center border-t bg-background/95 backdrop-blur",
          hideQuickCapture ? "grid-cols-4" : "grid-cols-5",
        )}
      >
        {leadingTabs.map((spec) => (
          <MobileTabLink badge={badgeById[spec.id]} key={spec.id} pathname={pathname} spec={spec} />
        ))}
        {!hideQuickCapture ? (
          <div className="flex items-center justify-center py-1.5">
            <Button
              aria-label={t("nav.quickCaptureAria")}
              className="size-12 rounded-full p-0 ring-1 ring-border/40 transition-transform duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)] active:scale-95"
              onClick={onOpenQuickCapture}
              size="icon"
              title={t("nav.quickCapture")}
              type="button"
            >
              <PlusIcon className="size-4" />
            </Button>
          </div>
        ) : null}
        {trailingTabs.map((spec) => (
          <MobileTabLink badge={badgeById[spec.id]} key={spec.id} pathname={pathname} spec={spec} />
        ))}
      </nav>
    </div>
  );
}
