"use client";

import type { AdeThreadBinding, DocumentHighlight } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, GridDisclosure } from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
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

function OrphanMarginaliaDisclosure({
  orphanHighlights,
  renderCard,
}: {
  readonly orphanHighlights: readonly DocumentHighlight[];
  readonly renderCard: MarginaliaSurfaceProps["renderCard"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-2 rounded-lg border border-warning/30 bg-warning/5 px-2.5 py-1.5" data-testid="marginalia-orphans-disclosure">
      <button
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-medium text-foreground"
        onClick={() => setOpen((prev) => !prev)}
        title={t("reader.orphanedMarginalia")}
        type="button"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {open ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate">{t("document.orphanAnnotationsTitle")}</span>
        </span>
        <Badge size="sm" variant="warning">{orphanHighlights.length}</Badge>
      </button>
      <GridDisclosure duration="quick" open={open}>
        <div className="mt-2 flex flex-col gap-2">
          {orphanHighlights.map((hl) => renderCard(hl, undefined, true))}
        </div>
      </GridDisclosure>
    </div>
  );
}

/**
 * Two presentations of the same marginalia model: the outer desktop rail placed
 * at anchored offsets and the collapsible inline column used only on mobile.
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
    <aside aria-label={t("reader.marginaliaTitle")} className={cn("relative w-full min-w-0 shrink-0", className)}>
      <div className="mb-2 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("reader.marginaliaCount", { count: totalCount })}
          </span>
          {batchHeaderToggle}
        </div>
        <MarginaliaFilterBar highlights={highlights} onChange={onStatusFilterChange} statusFilter={statusFilter} />
      </div>
      {orphanHighlights.length > 0 && (
        <OrphanMarginaliaDisclosure orphanHighlights={orphanHighlights} renderCard={renderCard} />
      )}
      <div className="relative" style={{ minHeight: `${maxRailHeight}px` }}>
        {anchoredCards.map(({ top, item }) => {
          if (item.kind === "highlight" && item.highlight) return renderCard(item.highlight, { top: `${top}px` });
          if (item.kind === "binding" && item.binding) {
            return <MarginaliaBindingCard binding={item.binding} cardRef={getCardRefCallback(`binding:${item.binding.id}`)} key={item.id} mode="rail" onOpenBinding={onOpenBinding} top={top} />;
          }
          return null;
        })}
      </div>
      {batchBar}
    </aside>
  );
}
