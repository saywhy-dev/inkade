import { useInkadeTranslation } from "@inkade/i18n";
import type { ActiveAgentToolCall } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  cn,
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  StatusDot,
} from "@inkade/ui";
import { ChevronRightIcon, SparklesIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import { matchesNavRoute, WORKSPACE_NAV_ROUTE_MAP } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";

export interface MobileViewSwitcherDrawerProps {
  readonly open: boolean;
  readonly pathname: string;
  readonly isSettingsRoute: boolean;
  readonly realtimeState?: string | undefined;
  readonly realtimeStatusText?: string | undefined;
  readonly exceptionsCount: number;
  readonly recentBatchesCount: number;
  readonly activeAgentTools: readonly ActiveAgentToolCall[];
  readonly onOpenChange: (open: boolean) => void;
}

const MOBILE_SWITCHER_SPECS = WORKSPACE_NAV_ITEMS.filter((item) => item.inMobileSwitcher);

function MobileSwitcherActivityButton({
  exceptionsCount,
  recentBatchesCount,
  onClose,
}: {
  readonly exceptionsCount: number;
  readonly recentBatchesCount: number;
  readonly onClose: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  if (exceptionsCount > 0) {
    return (
      <Button
        className="justify-between"
        onClick={() => {
          onClose();
          void navigate({ to: "/inbox", search: { tab: "exceptions" } });
        }}
        size="sm"
        variant="outline"
      >
        <span className="inline-flex items-center gap-2">
          <StatusDot size="sm" tone="warning" />
          <span>{t("reviewCenter.quietActivityExceptions", { count: exceptionsCount })}</span>
        </span>
        <ChevronRightIcon className="size-4" />
      </Button>
    );
  }
  if (recentBatchesCount > 0) {
    return (
      <Button
        className="justify-between"
        onClick={() => {
          onClose();
          void navigate({ to: "/inbox", search: { tab: "digest" } });
        }}
        size="sm"
        variant="outline"
      >
        <span className="inline-flex items-center gap-2">
          <StatusDot className="bg-success/80" size="sm" />
          <span>{t("reviewCenter.quietActivityBatches", { count: recentBatchesCount })}</span>
        </span>
        <ChevronRightIcon className="size-4" />
      </Button>
    );
  }
  return null;
}

export function MobileViewSwitcherDrawer({
  open,
  pathname,
  isSettingsRoute,
  exceptionsCount,
  recentBatchesCount,
  activeAgentTools,
  onOpenChange,
}: MobileViewSwitcherDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const hasSecondaryFooter =
    activeAgentTools.length > 0 || exceptionsCount > 0 || recentBatchesCount > 0;

  return (
    <Drawer onOpenChange={onOpenChange} open={open} position="bottom">
      <DrawerPopup
        className="md:hidden"
        data-testid="mobile-view-switcher-drawer"
        showBar
        showCloseButton
      >
        <DrawerHeader>
          <DrawerTitle className="text-base">
            {t("nav.mobileWorkspaceSwitcherTitle")}
          </DrawerTitle>
          <DrawerDescription className="text-xs">
            {t("nav.mobileCurrentRouteHint")}
          </DrawerDescription>
        </DrawerHeader>
        <DrawerPanel
          className="flex max-h-[75dvh] flex-col gap-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        >
          <div className="grid grid-cols-2 gap-2">
            {MOBILE_SWITCHER_SPECS.map((spec) => {
              const to = WORKSPACE_NAV_ROUTE_MAP[spec.id];
              const active = matchesNavRoute(spec, pathname, isSettingsRoute);
              return (
                <button
                  className={cn(
                    "flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm font-medium transition-colors",
                    active
                      ? "border-primary/50 bg-accent text-accent-foreground"
                      : "border-border/75 bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                  key={spec.id}
                  onClick={() => {
                    onOpenChange(false);
                    void navigate({ to });
                  }}
                  type="button"
                >
                  <WorkspaceNavIcon className="size-4 shrink-0" iconKey={spec.iconKey} />
                  <span className="min-w-0 flex-1 truncate">{t(spec.labelKey)}</span>
                </button>
              );
            })}
          </div>

          {hasSecondaryFooter ? (
            <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
              {activeAgentTools.length > 0 && activeAgentTools[0] && (
                <div className="flex items-center justify-end">
                  <Badge size="sm" variant="info">
                    <SparklesIcon className="size-3" />
                    <span className="max-w-36 truncate font-mono">
                      {activeAgentTools[0].toolName}
                    </span>
                  </Badge>
                </div>
              )}

              <MobileSwitcherActivityButton
                exceptionsCount={exceptionsCount}
                onClose={() => onOpenChange(false)}
                recentBatchesCount={recentBatchesCount}
              />
            </div>
          ) : null}
        </DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
