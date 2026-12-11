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
      <TabsList className="inkade-scroll-fade-x h-full w-full gap-2.5 overflow-x-auto pr-4" size="sm" variant="underline">
        <TabsTab className="flex-none gap-1 px-0.5 text-xs font-medium" data-inspector-tab="outline" value="outline">
          <span>{t("inspector.tabOutline")}</span>
        </TabsTab>
        <TabsTab
          aria-label={
            annotationCount > 0
              ? `${t("inspector.tabAnnotations")} ${annotationCount}`
              : t("inspector.tabAnnotations")
          }
          className="flex-none gap-1 px-0.5 text-xs font-medium"
          data-inspector-tab="annotations"
          title={t("inspector.tabAnnotations")}
          value="annotations"
        >
          <span>{t("inspector.tabAnnotationsShort")}</span>
          {annotationCount > 0 && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted/80 px-1 font-mono text-[11px] leading-none tabular-nums text-muted-foreground">
              {annotationCount}
            </span>
          )}
        </TabsTab>
        <TabsTab className="flex-none gap-1 px-0.5 text-xs font-medium" data-inspector-tab="relations" value="relations">
          <span>{t("inspector.tabRelations")}</span>
          {relationCount > 0 && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted/80 px-1 font-mono text-[11px] leading-none tabular-nums text-muted-foreground">
              {relationCount}
            </span>
          )}
        </TabsTab>
        <TabsTab
          aria-label={t("inspector.tabActivity")}
          className="flex-none gap-1.5 px-0.5 text-xs font-medium"
          data-inspector-tab="activity"
          title={t("inspector.tabActivity")}
          value="activity"
        >
          <span>{t("inspector.tabActivityShort")}</span>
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
