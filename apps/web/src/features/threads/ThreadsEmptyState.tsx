import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { CalendarIcon, ChatCodeIcon, PlugIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { canResetEmptyKind, type EmptyKind } from "../shell/empty-state-resolver.ts";
import type { ThreadsWorkspaceState } from "./useThreadsWorkspace.ts";

export function ThreadsEmptyState({
  state,
  emptyKind,
  variant,
  onOpenBriefings,
}: {
  readonly state: ThreadsWorkspaceState;
  readonly emptyKind: EmptyKind;
  readonly variant: "master" | "detail";
  readonly onOpenBriefings?: (() => void) | undefined;
}): React.ReactElement {
  const { t, navigation, setKindFilter, setSearchText, setAskView } = state;
  const showReset = canResetEmptyKind(emptyKind);
  const resetFilters = (): void => {
    setKindFilter("all");
    setSearchText("");
    setAskView("all");
  };

  if (emptyKind === "empty-filter") {
    return (
      <Empty
        className={variant === "master" ? "mx-3 my-4 py-6 md:hidden" : "max-w-md py-10"}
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
        {showReset ? (
          <EmptyContent>
            <Button
              data-testid={`threads-${variant}-reset-filters-btn`}
              onClick={resetFilters}
              size={variant === "master" ? "xs" : "sm"}
              variant="outline"
            >
              {t("threadsContext.resetFiltersCta")}
            </Button>
          </EmptyContent>
        ) : null}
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
        {onOpenBriefings ? (
          <Button onClick={onOpenBriefings} size="sm" variant="ghost">
            <SparklesIcon />
            {t("threads.briefingsButton")}
          </Button>
        ) : null}
      </EmptyContent>
    </Empty>
  );
}
