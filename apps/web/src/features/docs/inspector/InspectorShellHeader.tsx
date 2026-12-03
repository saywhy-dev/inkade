import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, TabsList, TabsTab } from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { PanelRightCloseIcon } from "@solar-icons/react/linear/panel-right-close";
import type React from "react";

export interface InspectorShellHeaderProps {
  readonly isDrawer: boolean;
  readonly onClose?: (() => void) | undefined;
}

export function InspectorShellHeader({
  isDrawer,
  onClose,
}: InspectorShellHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3.5">
      <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("inspector.title")}
      </p>
      {onClose && (
        <Button
          aria-label={t("inspector.closeAria")}
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          {isDrawer ? <CloseIcon /> : <PanelRightCloseIcon />}
        </Button>
      )}
    </div>
  );
}

export interface InspectorTabBarProps {
  readonly relationCount: number;
  readonly hasActivityAttention: boolean;
  readonly hasUrgentActivity: boolean;
}

export function InspectorTabBar({
  relationCount,
  hasActivityAttention,
  hasUrgentActivity,
}: InspectorTabBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex h-10 shrink-0 items-center border-b border-border/50 px-2.5">
      <TabsList className="h-full w-full" size="sm" variant="underline">
        <TabsTab className="gap-1 px-1.5" data-inspector-tab="properties" value="properties">
          <span>{t("inspector.tabProperties")}</span>
        </TabsTab>
        <TabsTab className="gap-1 px-1.5" data-inspector-tab="relations" value="relations">
          <span>{t("inspector.tabRelations")}</span>
          {relationCount > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {relationCount}
            </span>
          )}
        </TabsTab>
        <TabsTab className="gap-1.5 px-1.5" data-inspector-tab="activity" value="activity">
          <span>{t("inspector.tabActivity")}</span>
          {hasActivityAttention && (
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                hasUrgentActivity ? "bg-amber-500" : "bg-blue-500",
              )}
            />
          )}
        </TabsTab>
      </TabsList>
    </div>
  );
}
