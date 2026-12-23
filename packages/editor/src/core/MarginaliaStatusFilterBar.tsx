"use client";

import type { EntityCommentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import type { MarginaliaStatusFilter } from "./marginalia-helpers.ts";
import { COMMENT_STATUS_FILTERS, COMMENT_STATUSES } from "@inkade/core/pure";

/** All / open / resolved segmented filter with live counts. */
export function MarginaliaFilterBar({
  comments,
  statusFilter,
  onChange,
}: {
  readonly comments: readonly EntityCommentRecord[];
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onChange: (next: MarginaliaStatusFilter) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const activeComments = comments.filter((c) => c.deletedAt === null && c.parentId === null);
  if (activeComments.length === 0) return null;
  const openCount = activeComments.filter((c) => c.status !== COMMENT_STATUSES.byKey.Resolved).length;
  const filterItems: readonly { readonly key: MarginaliaStatusFilter; readonly label: string }[] = [
    { key: COMMENT_STATUS_FILTERS.byKey.All, label: `${t("reader.commentFilterAll")} (${activeComments.length})` },
    { key: COMMENT_STATUS_FILTERS.byKey.Open, label: `${t("reader.commentFilterOpen")} (${openCount})` },
    { key: COMMENT_STATUS_FILTERS.byKey.Resolved, label: `${t("reader.commentFilterResolved")} (${activeComments.length - openCount})` },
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
