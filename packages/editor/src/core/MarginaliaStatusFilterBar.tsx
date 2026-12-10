"use client";

import type { DocumentHighlight } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import type { MarginaliaStatusFilter } from "./marginalia-helpers.ts";

/** All / open / resolved segmented filter with live counts. */
export function MarginaliaFilterBar({
  highlights,
  statusFilter,
  onChange,
}: {
  readonly highlights: readonly DocumentHighlight[];
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onChange: (next: MarginaliaStatusFilter) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (highlights.length === 0) return null;
  const openCount = highlights.filter((hl) => hl.status !== "resolved").length;
  const filterItems: readonly { readonly key: MarginaliaStatusFilter; readonly label: string }[] = [
    { key: "all", label: `${t("reader.commentFilterAll")} (${highlights.length})` },
    { key: "open", label: `${t("reader.commentFilterOpen")} (${openCount})` },
    { key: "resolved", label: `${t("reader.commentFilterResolved")} (${highlights.length - openCount})` },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="marginalia-status-filter">
      {filterItems.map((item) => (
        <button
          className={cn("cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors", statusFilter === item.key ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}
          key={item.key}
          onClick={() => onChange(item.key)}
          type="button"
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** "Select all open" / "clear selection" toggle shown beside the filter bar. */
export function MarginaliaBatchHeaderToggle({
  openCount,
  allOpenSelected,
  onToggleAll,
}: {
  readonly openCount: number;
  readonly allOpenSelected: boolean;
  readonly onToggleAll: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <button
      className="cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
      data-testid="marginalia-select-all-btn"
      onClick={onToggleAll}
      type="button"
    >
      {allOpenSelected
        ? t("reader.batchClearSelection")
        : t("reader.batchSelectOpen", { count: openCount })}
    </button>
  );
}
