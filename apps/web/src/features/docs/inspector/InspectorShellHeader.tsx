import { useInkadeTranslation } from "@inkade/i18n";
import { cn, TabsList, TabsTab } from "@inkade/ui";
import type React from "react";
import { RailHeader } from "../../../components/shell/RailHeader.tsx";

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
    <RailHeader
      bordered={false}
      closeAriaLabel={t("inspector.closeAria")}
      isDrawer={isDrawer}
      onClose={onClose}
      title={t("inspector.title")}
    />
  );
}

export interface InspectorTabBarProps {
  readonly annotationCount: number;
  readonly relationCount: number;
  readonly hasActivityAttention: boolean;
  readonly hasUrgentActivity: boolean;
}

export function InspectorTabBar({
  annotationCount,
  relationCount,
  hasActivityAttention,
  hasUrgentActivity,
}: InspectorTabBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex h-10 shrink-0 items-center border-b border-border/60 px-3.5">
      <TabsList className="h-full w-full gap-3 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" size="sm" variant="underline">
        <TabsTab className="flex-none gap-1 px-0.5 text-xs font-medium" data-inspector-tab="outline" value="outline">
          <span>{t("inspector.tabOutline")}</span>
        </TabsTab>
        <TabsTab className="flex-none gap-1 px-0.5 text-xs font-medium" data-inspector-tab="annotations" value="annotations">
          <span>{t("inspector.tabAnnotations")}</span>
          {annotationCount > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {annotationCount}
            </span>
          )}
        </TabsTab>
        <TabsTab className="flex-none gap-1 px-0.5 text-xs font-medium" data-inspector-tab="relations" value="relations">
          <span>{t("inspector.tabRelations")}</span>
          {relationCount > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {relationCount}
            </span>
          )}
        </TabsTab>
        <TabsTab className="flex-none gap-1.5 px-0.5 text-xs font-medium" data-inspector-tab="activity" value="activity">
          <span>{t("inspector.tabActivity")}</span>
          {hasActivityAttention && (
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                hasUrgentActivity ? "bg-warning" : "bg-blue-500",
              )}
            />
          )}
        </TabsTab>
      </TabsList>
    </div>
  );
}
