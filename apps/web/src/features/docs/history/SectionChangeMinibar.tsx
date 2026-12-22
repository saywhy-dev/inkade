import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, ScrollArea } from "@inkade/ui";
import { ChevronDownIcon, ChevronUpIcon, ListTreeIcon } from "@inkade/ui/icons";
import type React from "react";
import type { SectionChangeStat } from "./section-change-model.ts";

export interface SectionChangeMinibarProps {
  readonly stats: readonly SectionChangeStat[];
  readonly activeHunkId: string | null;
  readonly onJumpToHunk: (hunkId: string) => void;
  readonly onPrevChange: () => void;
  readonly onNextChange: () => void;
  readonly className?: string | undefined;
}

/** Right rail: per-section `+N / -M` counts with one-click jump and prev/next change navigation. */
export function SectionChangeMinibar({
  stats,
  activeHunkId,
  onJumpToHunk,
  onPrevChange,
  onNextChange,
  className,
}: SectionChangeMinibarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className={cn("flex h-full min-h-0 w-full flex-col border-l border-border/70 bg-muted/20", className)} data-slot="section-change-minibar">
      <div className="flex flex-col gap-2 border-b border-border/70 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <ListTreeIcon className="size-3.5 text-primary" />
          <span>{t("diff.sectionChanges")}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button aria-label={t("diff.prevChange")} onClick={onPrevChange} size="icon-sm" variant="outline">
            <ChevronUpIcon className="size-4" />
          </Button>
          <Button aria-label={t("diff.nextChange")} onClick={onNextChange} size="icon-sm" variant="outline">
            <ChevronDownIcon className="size-4" />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col gap-1.5 p-2.5" lockAxis="x">
        {stats.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">{t("diff.noSectionChanges")}</p>
        ) : (
          stats.map((stat) => {
            const isActive = Boolean(stat.hunkIds.includes(activeHunkId ?? ""));
            return (
              <div
                className={cn(
                  "flex flex-col gap-1 rounded-md border px-2 py-1.5",
                  isActive ? "border-primary/50 bg-primary/8" : "border-border/60 bg-card",
                )}
                data-section-key={stat.key}
                key={stat.key}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className={cn("min-w-0 flex-1 truncate text-xs font-medium", stat.level === 1 && "font-semibold")}>
                    {stat.heading || t("diff.preambleSection")}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge size="sm" variant="success">+{stat.additions}</Badge>
                    <Badge size="sm" variant="error">-{stat.deletions}</Badge>
                  </div>
                </div>
                {stat.hunkIds.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {stat.hunkIds.map((hunkId) => (
                      <button
                        className={cn(
                          "min-h-6 cursor-pointer rounded-sm border px-2 py-0.5 font-mono text-[11px] transition-colors hover:bg-accent",
                          activeHunkId === hunkId
                            ? "border-primary/60 bg-primary/12 text-primary"
                            : "border-border/60 text-muted-foreground",
                        )}
                        key={hunkId}
                        onClick={() => onJumpToHunk(hunkId)}
                        type="button"
                      >
                        {hunkId}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </ScrollArea>
    </div>
  );
}
