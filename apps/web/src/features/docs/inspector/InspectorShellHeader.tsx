import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, PaneHeader, StatusDot, TabsList, TabsTab } from "@inkade/ui";
import type React from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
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
  readonly annotationMessageCount?: number | undefined;
  readonly relationCount: number;
  readonly hasActivityAttention: boolean;
  readonly hasUrgentActivity: boolean;
}

function useOverflowFadeX<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const sync = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const maxScrollLeft = el.scrollWidth - el.clientWidth;
    const hasOverflow = maxScrollLeft > 1;
    const atRightEdge = el.scrollLeft >= maxScrollLeft - 1;
    setCanScrollRight(hasOverflow && !atRightEdge);
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    sync();
    const view = el.ownerDocument.defaultView;
    view?.addEventListener("resize", sync);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    if (observer) {
      observer.observe(el);
      for (const child of Array.from(el.children)) observer.observe(child);
    }
    return () => {
      view?.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  });

  return { ref, canScrollRight, sync };
}

export function InspectorTabBar({
  annotationCount,
  annotationMessageCount,
  relationCount,
  hasActivityAttention,
  hasUrgentActivity,
}: InspectorTabBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const scrollFade = useOverflowFadeX<HTMLDivElement>();
  const resolvedMessageCount = annotationMessageCount ?? annotationCount;
  const annotationsSummaryTitle =
    annotationCount > 0 && resolvedMessageCount > annotationCount
      ? `${t("inspector.tabAnnotations")} · ${t("inspector.annotationsSummaryWithMessages", {
          threads: annotationCount,
          messages: resolvedMessageCount,
        })}`
      : annotationCount > 0
        ? `${t("inspector.tabAnnotations")} · ${t("inspector.annotationsSummaryThreadsOnly", {
            threads: annotationCount,
          })}`
        : t("inspector.tabAnnotations");

  return (
    <PaneHeader className="px-3.5" seamGroup="docs">
      <TabsList
        className="inkade-scroll-fade-x h-full w-full gap-2.5 overflow-x-auto pr-4"
        data-scroll-fade-x={scrollFade.canScrollRight ? "right" : undefined}
        onScroll={scrollFade.sync}
        ref={scrollFade.ref}
        size="sm"
        variant="underline"
      >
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
          title={annotationsSummaryTitle}
          value="annotations"
        >
          <span>{t("inspector.tabAnnotationsShort")}</span>
          {annotationCount > 0 && (
            <Badge className="h-4 min-w-4 justify-center px-1 font-mono tabular-nums" size="sm" variant="secondary">
              {annotationCount}
            </Badge>
          )}
        </TabsTab>
        <TabsTab className="flex-none gap-1 px-0.5 text-xs font-medium" data-inspector-tab="relations" value="relations">
          <span>{t("inspector.tabRelations")}</span>
          {relationCount > 0 && (
            <Badge className="h-4 min-w-4 justify-center px-1 font-mono tabular-nums" size="sm" variant="secondary">
              {relationCount}
            </Badge>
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
            <StatusDot size="xs" tone={hasUrgentActivity ? "warning" : "info"} />
          )}
        </TabsTab>
      </TabsList>
    </PaneHeader>
  );
}
