import type { AdeKind } from "@inkade/core";
import { formatAdeKindLabel } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import { FilterIcon } from "@solar-icons/react/linear/filter";
import type React from "react";
import { SECONDARY_ASK_VIEWS, type ThreadsAskView } from "./thread-projections.ts";

export interface ThreadsFilterPopoverProps {
  readonly askView: ThreadsAskView;
  readonly askCounts: Readonly<Record<ThreadsAskView, number>>;
  readonly askViewLabel: Readonly<Record<ThreadsAskView, string>>;
  readonly kindFilter: AdeKind;
  readonly availableHostKinds: readonly AdeKind[];
  readonly onToggleAskView: (view: ThreadsAskView) => void;
  readonly onSelectKind: (kind: AdeKind) => void;
  readonly onClearAll: () => void;
}

export function ThreadsFilterPopover({
  askView,
  askCounts,
  askViewLabel,
  kindFilter,
  availableHostKinds,
  onToggleAskView,
  onSelectKind,
  onClearAll,
}: ThreadsFilterPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activePopoverFilters =
    (kindFilter !== "all" ? 1 : 0) + (askView === "stalled" || askView === "failed" ? 1 : 0);

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("threads.filterPopoverAria")}
            className="shrink-0"
            data-testid="threads-filter-trigger"
            size="icon-xs"
            title={t("threads.filterPopoverAria")}
            variant={activePopoverFilters > 0 ? "secondary" : "ghost"}
          />
        }
      >
        <FilterIcon className="size-3.5" />
        {activePopoverFilters > 0 ? (
          <span className="ml-0.5 font-mono text-[10px] tabular-nums">{activePopoverFilters}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-60" viewportClassName="p-3">
        <div className="flex flex-col gap-3" data-testid="threads-filter-popover">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              {t("threads.filterPopoverTitle")}
            </span>
            {activePopoverFilters > 0 ? (
              <button
                className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                onClick={onClearAll}
                type="button"
              >
                {t("common.clear")}
              </button>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("threads.filterAlertStatusLabel")}
            </span>
            <div className="flex flex-wrap gap-1">
              {SECONDARY_ASK_VIEWS.map((view) => (
                <Button
                  key={view}
                  onClick={() => onToggleAskView(view)}
                  size="xs"
                  type="button"
                  variant={askView === view ? "secondary" : "outline"}
                >
                  <span>{askViewLabel[view]}</span>
                  {askCounts[view] > 0 ? (
                    <span className="ml-1 font-mono text-[10px] tabular-nums opacity-70">
                      {askCounts[view]}
                    </span>
                  ) : null}
                </Button>
              ))}
            </div>
          </div>

          {availableHostKinds.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("threads.filterHostLabel")}
              </span>
              <div className="flex flex-wrap gap-1">
                <Button
                  onClick={() => onSelectKind("all")}
                  size="xs"
                  type="button"
                  variant={kindFilter === "all" ? "secondary" : "outline"}
                >
                  {t("common.all")}
                </Button>
                {availableHostKinds.map((kind) => (
                  <Button
                    key={kind}
                    onClick={() => onSelectKind(kind)}
                    size="xs"
                    type="button"
                    variant={kindFilter === kind ? "secondary" : "outline"}
                  >
                    {formatAdeKindLabel(kind, t)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
