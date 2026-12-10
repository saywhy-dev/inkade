"use client";

import type { AdeThreadBinding, DocumentHighlight } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn } from "@inkade/ui";
import type React from "react";
import { MarginaliaBindingCard } from "./MarginaliaBindingCard.tsx";
import { MarginaliaFilterBar } from "./MarginaliaStatusFilterBar.tsx";
import type { computeMarginaliaLayout, MarginaliaStatusFilter } from "./marginalia-helpers.ts";

type AnchoredCard = ReturnType<typeof computeMarginaliaLayout>["anchoredCards"][number];

export interface MarginaliaSurfaceProps {
  readonly mode: "rail" | "inline";
  readonly highlights: readonly DocumentHighlight[];
  readonly anchoredBindings: readonly AdeThreadBinding[];
  readonly filteredHighlights: readonly DocumentHighlight[];
  readonly anchoredCards: readonly AnchoredCard[];
  readonly orphanHighlights: readonly DocumentHighlight[];
  readonly renderCard: (
    highlight: DocumentHighlight,
    style?: React.CSSProperties,
    isDrifted?: boolean,
  ) => React.ReactElement;
  readonly getCardRefCallback: (cardKey: string) => (node: HTMLDivElement | null) => void;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onStatusFilterChange: (next: MarginaliaStatusFilter) => void;
  readonly batchHeaderToggle: React.ReactNode;
  readonly batchBar: React.ReactNode;
  readonly className?: string | undefined;
}

/**
 * Two presentations of the same marginalia model: the desktop right rail, where cards are placed
 * at their anchored offsets, and the inline column used on mobile and inside narrow split panes.
 */
export function MarginaliaSurface({
  mode,
  highlights,
  anchoredBindings,
  filteredHighlights,
  anchoredCards,
  orphanHighlights,
  renderCard,
  getCardRefCallback,
  onOpenBinding,
  statusFilter,
  onStatusFilterChange,
  batchHeaderToggle,
  batchBar,
  className,
}: MarginaliaSurfaceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const totalCount = highlights.length + anchoredBindings.length;

  if (mode === "inline") {
    return (
      <section aria-label={t("reader.marginaliaTitle")} className={cn("mt-6 flex min-w-0 max-w-full flex-col gap-3 border-t pt-4", className)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("reader.marginaliaCount", { count: totalCount })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <MarginaliaFilterBar highlights={highlights} onChange={onStatusFilterChange} statusFilter={statusFilter} />
            {batchHeaderToggle}
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
          {filteredHighlights.map((hl) => renderCard(hl))}
          {anchoredBindings.map((b) => <MarginaliaBindingCard binding={b} key={b.id} mode="inline" onOpenBinding={onOpenBinding} />)}
        </div>
        {batchBar}
      </section>
    );
  }

  const maxRailHeight = anchoredCards.reduce((max, card) => Math.max(max, card.top + card.estimatedHeight + 24), 160);
  return (
    <aside aria-label={t("reader.marginaliaTitle")} className={cn("relative w-68 min-w-0 shrink-0", className)}>
      <div className="mb-2 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("reader.marginaliaCount", { count: totalCount })}
          </span>
          {batchHeaderToggle}
        </div>
        <MarginaliaFilterBar highlights={highlights} onChange={onStatusFilterChange} statusFilter={statusFilter} />
      </div>
      <div className="relative" style={{ minHeight: `${maxRailHeight}px` }}>
        {anchoredCards.map(({ top, item }) => {
          if (item.kind === "highlight" && item.highlight) return renderCard(item.highlight, { top: `${top}px` });
          if (item.kind === "binding" && item.binding) {
            return <MarginaliaBindingCard binding={item.binding} cardRef={getCardRefCallback(`binding:${item.binding.id}`)} key={item.id} mode="rail" onOpenBinding={onOpenBinding} top={top} />;
          }
          return null;
        })}
      </div>
      {orphanHighlights.length > 0 && (
        <div className="mt-4 flex flex-col gap-2 border-t pt-3">
          <div className="flex items-center gap-1.5"><Badge size="sm" variant="outline">{t("reader.orphanedMarginalia")}</Badge></div>
          {orphanHighlights.map((hl) => renderCard(hl, undefined, true))}
        </div>
      )}
      {batchBar}
    </aside>
  );
}
