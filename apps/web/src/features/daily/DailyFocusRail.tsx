import { Badge, Button, ScrollArea } from "@inkade/ui";
import { EyeIcon } from "@solar-icons/react/linear/eye";
import type React from "react";
import { DailyCreatedTodaySection } from "./DailyCreatedTodaySection.tsx";
import { DailyFocusTasksSection } from "./DailyFocusTasksSection.tsx";
import { DailyPendingAdeSection } from "./DailyPendingAdeSection.tsx";
import { DailyReviewCard } from "./DailyReviewCard.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyFocusRail({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const {
    t,
    navigation,
    focusRailOpen,
    allDocsQuery,
    unreadAgentDocsCount,
    serendipityPicks,
    serendipitySectionRef,
    setSerendipitySeedOffset,
    quotingDocId,
    handleQuoteToToday,
  } = state;

  if (!focusRailOpen) return null;

  return (
    <aside
      aria-label={t("daily.focusRailTitle")}
      className="flex h-full w-full flex-col overflow-hidden"
      data-testid="daily-focus-rail"
    >
      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col divide-y divide-border/60 p-3.5">
          <DailyFocusTasksSection state={state} />
          <DailyPendingAdeSection state={state} />

          {unreadAgentDocsCount > 0 && (
            <section className="flex flex-col gap-2 py-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-foreground">
                  {t("agentControl.reviewSummaryCardTitle")}
                </h2>
                <Badge className="tabular-nums" size="sm" variant="outline">
                  {unreadAgentDocsCount}
                </Badge>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t("agentControl.reviewSummaryCardDesc", { count: unreadAgentDocsCount })}
              </p>
              <Button
                className="self-start"
                onClick={() => navigation.openInbox?.()}
                size="xs"
                type="button"
                variant="outline"
              >
                <EyeIcon className="size-3.5" />
                <span>{t("agentControl.reviewSummaryCardCta")}</span>
              </Button>
            </section>
          )}

          <DailyCreatedTodaySection state={state} />

          <div className="pt-3.5" ref={serendipitySectionRef}>
            <DailyReviewCard
              className="border-0 bg-transparent p-0"
              items={serendipityPicks}
              loading={allDocsQuery.isPending}
              onOpenDoc={(docId) => navigation.openDocument(docId)}
              onQuoteToToday={(doc) => void handleQuoteToToday(doc)}
              onShuffle={() => setSerendipitySeedOffset((prev) => prev + 1)}
              quotingDocId={quotingDocId}
            />
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}
