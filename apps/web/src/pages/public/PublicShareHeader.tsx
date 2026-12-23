import type { EffectiveTheme } from "@inkade/core";
import { THEME_PREFERENCES, type extractToc } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ListTreeIcon,
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
  Skeleton,
} from "@inkade/ui";
import { AlertTriangleIcon, DocumentTextIcon, MoonIcon, SunIcon, UnlinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";

export function PublicShareLoadingSkeleton(): React.ReactElement {
  return (
    <div aria-busy="true" className="min-h-svh bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 lg:px-8">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-5 w-14 rounded-full" />
            <Skeleton className="hidden h-3.5 w-28 sm:block" />
          </div>
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-6 w-14 rounded-md" />
            <Skeleton className="h-6 w-16 rounded-md" />
            <Skeleton className="size-6 rounded-md" />
          </div>
        </div>
        <div className="h-[2px] w-full bg-border/35" />
      </header>
      <main className="mx-auto flex max-w-5xl items-start gap-8 px-4 py-8 lg:px-8">
        <div className="min-w-0 flex-1">
          <div className="flex max-w-[72ch] flex-col gap-4">
            <Skeleton className="h-9 w-2/3 max-w-md rounded-md" />
            <div className="flex items-center gap-1.5">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
            <div className="flex flex-col gap-2.5 pt-3">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          </div>
        </div>
        <aside className="hidden w-52 shrink-0 flex-col gap-2 pt-2 xl:flex">
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="ml-3 h-4 w-32" />
          <Skeleton className="ml-3 h-4 w-36" />
        </aside>
      </main>
    </div>
  );
}

export function PublicShareErrorView({
  isTransientError,
  onRetry,
}: {
  readonly isTransientError: boolean;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isTransientError) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-6">
        <Empty
          className="max-w-md rounded-lg border border-destructive-border bg-card py-12"
          data-testid="public-share-error-state"
          role="alert"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertTriangleIcon className="text-destructive-text" />
            </EmptyMedia>
            <EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle>
            <EmptyDescription>{t("document.loadFailedDesc")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={onRetry} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-6">
      <Empty className="max-w-md rounded-lg border bg-card py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UnlinkIcon />
          </EmptyMedia>
          <EmptyTitle>{t("document.shareExpiredTitle")}</EmptyTitle>
          <EmptyDescription>{t("document.shareExpiredDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

export interface PublicShareHeaderProps {
  readonly expiresAt: string | null;
  readonly progressRounded: number;
  readonly toc: ReturnType<typeof extractToc>;
  readonly activeSlug: string | null;
  readonly onJumpToHeading: (slug: string) => void;
  readonly typesetLabel: string;
  readonly onCycleTypeset: () => void;
  readonly paperMode: string;
  readonly onTogglePaperMode: () => void;
  readonly effectiveTheme: EffectiveTheme;
  readonly onToggleTheme: () => void;
}

export function PublicShareHeader({
  expiresAt,
  progressRounded,
  toc,
  activeSlug,
  onJumpToHeading,
  typesetLabel,
  onCycleTypeset,
  paperMode,
  onTogglePaperMode,
  effectiveTheme,
  onToggleTheme,
}: PublicShareHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 lg:px-8">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-tight">{t("common.appName")}</span>
          <Badge size="sm" variant="secondary">{t("document.shareSharedBadge")}</Badge>
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
            {expiresAt
              ? t("document.shareExpiresAt", { time: formatTimestamp(expiresAt, { variant: "local-full" }) })
              : t("document.shareNeverExpires")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="hidden font-mono text-[11px] text-muted-foreground tabular-nums md:inline" data-slot="public-share-progress-readout">
            {t("publicShare.readingProgressLabel", { percent: progressRounded })}
          </span>
          {toc.length > 0 ? (
            <Popover>
              <PopoverTrigger
                render={
                  <Button data-slot="public-share-toc-trigger" size="xs" variant="outline">
                    <ListTreeIcon />
                    <span>{t("publicShare.tocButton", { count: toc.length })}</span>
                  </Button>
                }
              />
              <PopoverPopup align="end" className="w-72 p-2.5" density="flush">
                <div className="flex flex-col gap-1">
                  <div className="border-b border-border px-1.5 pb-1.5 text-xs font-semibold text-foreground">
                    {t("publicShare.tocMenuTitle")}
                  </div>
                  <ScrollArea
                    className="max-h-72"
                    lockAxis="x"
                    scrollbarGutter="auto"
                    viewportClassName="max-h-72"
                  >
                    <nav aria-label={t("reader.tocAriaLabel")} className="flex flex-col gap-0.5">
                      {toc.map((entry) => (
                        <PopoverClose
                          key={`${entry.slug}-${entry.startOffset}`}
                          render={
                            <a
                              className={cn(
                                "block truncate rounded-md py-1.5 pr-2 text-xs transition-colors duration-[var(--duration-quick)]",
                                activeSlug === entry.slug
                                  ? "bg-muted/70 font-medium text-primary"
                                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
                              )}
                              href={`#${entry.slug}`}
                              onClick={(e) => {
                                e.preventDefault();
                                onJumpToHeading(entry.slug);
                              }}
                              style={{ paddingLeft: `${8 + Math.max(0, entry.depth - 1) * 12}px` }}
                            >
                              {entry.text}
                            </a>
                          }
                        />
                      ))}
                    </nav>
                  </ScrollArea>
                </div>
              </PopoverPopup>
            </Popover>
          ) : null}
          <Button aria-label={t("publicShare.typesetLabel")} onClick={onCycleTypeset} size="xs" variant="ghost">
            <span>{typesetLabel}</span>
          </Button>
          <Button
            aria-pressed={paperMode === "sepia"}
            onClick={onTogglePaperMode}
            size="xs"
            variant={paperMode === "sepia" ? "secondary" : "ghost"}
          >
            <DocumentTextIcon />
            <span>{t("common.paperSepia")}</span>
          </Button>
          <Button
            aria-label={
              effectiveTheme === THEME_PREFERENCES.byKey.Dark
                ? t("nav.switchToLight")
                : t("nav.switchToDark")
            }
            onClick={onToggleTheme}
            size="icon-xs"
            variant="ghost"
          >
            {effectiveTheme === THEME_PREFERENCES.byKey.Dark ? <SunIcon /> : <MoonIcon />}
          </Button>
        </div>
      </div>
      <div
        aria-label={t("publicShare.readingProgressAria", { percent: progressRounded })}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={progressRounded}
        className="h-[2px] w-full overflow-hidden bg-border/35"
        data-slot="public-share-progress"
        role="progressbar"
      >
        <div
          className="h-full bg-primary transition-[width] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]"
          style={{ width: `${progressRounded}%` }}
        />
      </div>
    </header>
  );
}
