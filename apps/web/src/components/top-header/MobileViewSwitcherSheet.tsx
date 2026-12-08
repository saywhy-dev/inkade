import { useInkadeTranslation } from "@inkade/i18n";
import type { ActiveAgentToolCall } from "@inkade/sdk/react";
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
} from "@inkade/ui";
import { ChevronRightIcon, SparklesIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import { resolveRealtimeIndicator } from "../shell/realtime-indicator.ts";
import { matchesNavRoute, WORKSPACE_NAV_ROUTE_MAP } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";

export interface MobileViewSwitcherSheetProps {
  readonly open: boolean;
  readonly pathname: string;
  readonly isSettingsRoute: boolean;
  readonly realtimeState: string;
  readonly realtimeStatusText: string;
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
          <span className="size-2 rounded-full bg-warning" />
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
          void navigate({ to: "/threads" });
        }}
        size="sm"
        variant="outline"
      >
        <span className="inline-flex items-center gap-2">
          <span className="size-2 rounded-full bg-success/80" />
          <span>{t("reviewCenter.quietActivityBatches", { count: recentBatchesCount })}</span>
        </span>
        <ChevronRightIcon className="size-4" />
      </Button>
    );
  }
  return null;
}

export function MobileViewSwitcherSheet({
  open,
  pathname,
  isSettingsRoute,
  realtimeState,
  realtimeStatusText,
  exceptionsCount,
  recentBatchesCount,
  activeAgentTools,
  onOpenChange,
}: MobileViewSwitcherSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const realtimeVisual = resolveRealtimeIndicator(realtimeState, 0, t);

  return (
    <Drawer onOpenChange={onOpenChange} open={open} position="bottom">
      <DrawerPopup
        className="md:hidden"
        data-testid="mobile-view-switcher-sheet"
        showBar
        showCloseButton
      >
        <DrawerHeader className="pb-2">
          <DrawerTitle className="text-base">
            {t("nav.mobileWorkspaceSwitcherTitle")}
          </DrawerTitle>
          <DrawerDescription className="text-xs">
            {t("nav.mobileCurrentRouteHint")}
          </DrawerDescription>
        </DrawerHeader>
        <DrawerPanel
          className="flex max-h-[75dvh] flex-col gap-3 overflow-y-auto pt-1 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
          scrollable={false}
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

          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={cn("size-2 rounded-full", realtimeVisual.dotClass)}
                  data-motion-essential={realtimeVisual.pulse ? "pulse" : undefined}
                />
                <span>{realtimeStatusText}</span>
              </span>
              {activeAgentTools.length > 0 && activeAgentTools[0] && (
                <Badge size="sm" variant="info">
                  <SparklesIcon className="size-3" />
                  <span className="max-w-36 truncate font-mono">
                    {activeAgentTools[0].toolName}
                  </span>
                </Badge>
              )}
            </div>

            <MobileSwitcherActivityButton
              exceptionsCount={exceptionsCount}
              onClose={() => onOpenChange(false)}
              recentBatchesCount={recentBatchesCount}
            />
          </div>
        </DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
