import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { CalendarIcon, ChatCodeIcon, PlugIcon, RefreshIcon } from "@inkade/ui/icons";
import type React from "react";
import type { ThreadsEmptyStateKind } from "./thread-projections.ts";
import type { ThreadsWorkspaceState } from "./useThreadsWorkspace.ts";

export function ThreadsEmptyState({
  state,
  emptyKind,
  variant,
}: {
  readonly state: ThreadsWorkspaceState;
  readonly emptyKind: ThreadsEmptyStateKind;
  readonly variant: "master" | "detail";
}): React.ReactElement {
  const { t, navigation, setKindFilter, setSearchText, setAskView, askView, askCounts, bindingsQuery } = state;
  const resetFilters = (): void => {
    setKindFilter("all");
    setSearchText("");
  };
  const buttonSize = variant === "master" ? "xs" : "sm";
  const containerClassName = variant === "master" ? "mx-3 my-4 py-6 md:hidden" : "max-w-md py-10";

  if (emptyKind === "loading") {
    return (
      <Empty
        aria-busy="true"
        className={containerClassName}
        data-testid={`threads-${variant}-loading`}
        density="compact"
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChatCodeIcon />
          </EmptyMedia>
          <EmptyTitle>{t("threadsContext.loadingThreadsTitle")}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  if (emptyKind === "error") {
    return (
      <Empty
        className={containerClassName}
        data-testid={`threads-${variant}-error`}
        density="compact"
        role="alert"
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChatCodeIcon />
          </EmptyMedia>
          <EmptyTitle>{t("threadsContext.loadFailedTitle")}</EmptyTitle>
          <EmptyDescription>{t("threadsContext.loadFailedDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            data-testid={`threads-${variant}-retry-btn`}
            onClick={() => void bindingsQuery.refetch()}
            size={buttonSize}
            variant="outline"
          >
            <RefreshIcon />
            {t("common.retry")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  if (emptyKind === "filtered_empty") {
    return (
      <Empty
        className={containerClassName}
        data-testid={`threads-${variant}-filtered-empty`}
        density="compact"
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChatCodeIcon />
          </EmptyMedia>
          <EmptyTitle>{t("threadsContext.filteredEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("threadsContext.filteredEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            data-testid={`threads-${variant}-reset-filters-btn`}
            onClick={resetFilters}
            size={buttonSize}
            variant="outline"
          >
            {t("threadsContext.resetFiltersCta")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  if (emptyKind === "queue_clear") {
    const isNeedsMe = askView === "needs_me";
    const runningCount = askCounts.running;
    const title = isNeedsMe
      ? t("threadsContext.queueClearNeedsMeTitle")
      : t("threadsContext.queueClearViewTitle");
    const description = isNeedsMe
      ? runningCount > 0
        ? t("threadsContext.queueClearNeedsMeDescWithRunning", { count: runningCount })
        : t("threadsContext.queueClearNeedsMeDesc")
      : t("threadsContext.queueClearViewDesc");
    return (
      <Empty
        className={containerClassName}
        data-testid={`threads-${variant}-queue-clear`}
        density="compact"
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChatCodeIcon />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row flex-wrap justify-center gap-1.5">
          {isNeedsMe && runningCount > 0 ? (
            <Button
              data-testid={`threads-${variant}-view-running-btn`}
              onClick={() => setAskView("running")}
              size={buttonSize}
              variant="outline"
            >
              {t("threadsContext.viewRunningCta", { count: runningCount })}
            </Button>
          ) : null}
          {askView !== "all" ? (
            <Button
              data-testid={`threads-${variant}-view-all-btn`}
              onClick={() => setAskView("all")}
              size={buttonSize}
              variant={isNeedsMe && runningCount > 0 ? "ghost" : "outline"}
            >
              {t("threadsContext.viewAllThreadsCta")}
            </Button>
          ) : null}
        </EmptyContent>
      </Empty>
    );
  }

  if (variant === "master") {
    return (
      <Empty className="mx-3 my-4 py-6 md:hidden" data-testid="threads-master-clean-empty" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChatCodeIcon />
          </EmptyMedia>
          <EmptyTitle>{t("threads.emptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("threads.emptyGuideHint")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row flex-wrap justify-center gap-1.5">
          <Button onClick={() => navigation.openDaily()} size="xs" variant="outline">
            <CalendarIcon />
            {t("threadsContext.startFromDailyCta")}
          </Button>
          <Button onClick={() => navigation.openConnect()} size="xs" variant="ghost">
            <PlugIcon />
            {t("threadsContext.connectAiGuideCta")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <Empty className="max-w-md py-10" data-testid="threads-detail-clean-empty" density="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ChatCodeIcon />
        </EmptyMedia>
        <EmptyTitle>{t("threadsContext.emptyCleanTitle")}</EmptyTitle>
        <EmptyDescription>{t("threadsContext.emptyCleanDesc")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center gap-2">
        <Button onClick={() => navigation.openDaily()} size="sm" variant="default">
          <CalendarIcon />
          {t("threadsContext.startFromDailyCta")}
        </Button>
        <Button onClick={() => navigation.openConnect()} size="sm" variant="outline">
          <PlugIcon />
          {t("threadsContext.connectAiGuideCta")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
