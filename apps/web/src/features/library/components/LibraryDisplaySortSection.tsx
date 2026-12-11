import type { SortDirection } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { ArrowDownIcon, ArrowUpIcon } from "@inkade/ui/icons";
import type React from "react";
import type { DocumentSortField } from "../../shell/typed-properties.ts";

const SORT_FIELD_ORDER: readonly DocumentSortField[] = [
  "updatedAt",
  "createdAt",
  "title",
  "kind",
  "space",
];

export interface LibraryDisplaySortSectionProps {
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  readonly onSortByChange: (next: DocumentSortField) => void;
  readonly onSortDirChange: (next: SortDirection) => void;
}

/**
 * Sorting lives inside the `Display` popover (not only the split-pane list header) so it stays
 * 100% reachable in full-width list, grid, table, and board modes.
 */
export function LibraryDisplaySortSection({
  sortBy,
  sortDir,
  onSortByChange,
  onSortDirChange,
}: LibraryDisplaySortSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sortLabels: Readonly<Record<DocumentSortField, string>> = {
    updatedAt: t("library.sortUpdatedAt"),
    createdAt: t("library.sortCreatedAt"),
    title: t("library.sortTitle"),
    kind: t("library.sortKind"),
    space: t("library.sortSpace"),
  };
  const nextDir: SortDirection = sortDir === "asc" ? "desc" : "asc";
  const dirLabel = sortDir === "asc" ? t("library.sortDirAsc") : t("library.sortDirDesc");

  return (
    <div
      className="flex flex-col gap-2 border-t border-[var(--inkade-divider)] pt-2.5"
      data-testid="library-display-sort"
    >
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("library.sortSection")}
      </span>
      <div className="flex items-center gap-1.5">
        <Select<DocumentSortField>
          onValueChange={(value) => {
            if (value) onSortByChange(value);
          }}
          value={sortBy}
        >
          <SelectTrigger aria-label={t("library.sortLabel")} className="min-w-0 flex-1 text-xs" size="sm">
            <SelectValue>{sortLabels[sortBy]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {SORT_FIELD_ORDER.map((field) => (
              <SelectItem key={field} value={field}>
                {sortLabels[field]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          aria-label={`${t("library.sortDirectionAria")}: ${dirLabel}`}
          data-testid="library-sort-dir-toggle"
          data-value={sortDir}
          onClick={() => onSortDirChange(nextDir)}
          size="icon-sm"
          title={dirLabel}
          type="button"
          variant="outline"
        >
          {sortDir === "asc" ? <ArrowUpIcon className="size-3.5" /> : <ArrowDownIcon className="size-3.5" />}
        </Button>
      </div>
    </div>
  );
}
