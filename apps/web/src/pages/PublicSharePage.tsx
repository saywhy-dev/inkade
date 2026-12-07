import { extractToc, stripLeadingDuplicateTitle, TYPESET_PRESETS } from "@inkade/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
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
  Skeleton,
} from "@inkade/ui";
import { AlertTriangleIcon, DocumentTextIcon, MoonIcon, SunIcon, UnlinkIcon } from "@inkade/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { formatTimestamp } from "../features/shell/dates.ts";
import {
  syncAppearanceToDocument,
  useMotionProfile,
  usePaperMode,
  useReaderTypography,
  useThemePreference,
  useTypesetPreset,
} from "../features/shell/preferences-store.ts";
import { useKatexStylesheet } from "../lib/katex-css.ts";
import {
  toPublicShareDocumentRecord,
  toPublicShareOutlineNodes,
} from "./public/public-mappers.ts";

const TYPESET_LABEL_KEYS: Readonly<Record<(typeof TYPESET_PRESETS)[number], string>> = {
  compact: "settings.typesetCompact",
  standard: "settings.typesetStandard",
  relaxed: "settings.typesetRelaxed",
};

function PublicShareLoadingSkeleton(): React.ReactElement {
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

function PublicShareHeader({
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
}: {
  readonly expiresAt: string | null;
  readonly progressRounded: number;
  readonly toc: ReturnType<typeof extractToc>;
  readonly activeSlug: string | null;
  readonly onJumpToHeading: (slug: string) => void;
  readonly typesetLabel: string;
  readonly onCycleTypeset: () => void;
  readonly paperMode: string;
  readonly onTogglePaperMode: () => void;
  readonly effectiveTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 lg:px-8">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold tracking-tight">{t("common.appName")}</span>
          <Badge size="sm" variant="info">{t("document.shareSharedBadge")}</Badge>
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
            {expiresAt
              ? t("document.shareExpiresAt", { time: formatTimestamp(expiresAt, { variant: "iso-full" }) })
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
              <PopoverPopup align="end" className="w-72" viewportClassName="p-2.5">
                <div className="flex flex-col gap-1">
                  <div className="border-b border-border px-1.5 pb-1.5 text-xs font-semibold text-foreground">
                    {t("publicShare.tocMenuTitle")}
                  </div>
                  <nav aria-label={t("reader.tocAriaLabel")} className="flex max-h-72 flex-col gap-0.5 overflow-y-auto [scrollbar-gutter:stable]">
                    {toc.map((entry) => (
                      <PopoverClose
                        key={`${entry.slug}-${entry.startOffset}`}
                        render={
                          <a
                            className={cn(
                              "block truncate rounded-md py-1.5 pr-2 text-xs transition-colors duration-[var(--duration-quick)]",
                              activeSlug === entry.slug ? "bg-muted/70 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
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
                </div>
              </PopoverPopup>
            </Popover>
          ) : null}
          <Button aria-label={t("publicShare.typesetLabel")} onClick={onCycleTypeset} size="xs" variant="ghost">
            <span>{typesetLabel}</span>
          </Button>
          <Button onClick={onTogglePaperMode} size="xs" variant={paperMode === "sepia" ? "secondary" : "ghost"}>
            <DocumentTextIcon />
            <span>{t("common.paperSepia")}</span>
          </Button>
          <Button
            aria-label={effectiveTheme === "dark" ? t("nav.switchToLight") : t("nav.switchToDark")}
            onClick={onToggleTheme}
            size="icon-xs"
            variant="ghost"
          >
            {effectiveTheme === "dark" ? <SunIcon /> : <MoonIcon />}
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
        <div className="h-full bg-primary transition-[width] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]" style={{ width: `${progressRounded}%` }} />
      </div>
    </header>
  );
}

export function PublicSharePage({ token }: { readonly token: string }): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigate = useNavigate();
  const { effectiveTheme, toggleLightDark } = useThemePreference();
  const { paperMode, togglePaperMode } = usePaperMode();
  const { typesetPreset, setTypesetPreset } = useTypesetPreset();
  const { typography, setTypography } = useReaderTypography();
  useMotionProfile();

  useEffect(() => {
    syncAppearanceToDocument();
  }, []);

  const [scrollProgress, setScrollProgress] = useState(0);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const shareQuery = useQuery({ ...inkadeQueries.publicShare(client, token), retry: false });
  const shared = shareQuery.data;

  const toc = useMemo(() => {
    if (!shared || shared.document.kind === "outline") return [];
    return extractToc(stripLeadingDuplicateTitle(shared.document.contentMarkdown, shared.document.title));
  }, [shared]);

  const updateScrollProgress = useCallback((): void => {
    if (typeof window === "undefined") return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    setScrollProgress(max <= 0 ? 0 : Math.min(100, Math.max(0, (window.scrollY / max) * 100)));
  }, []);

  useEffect(() => {
    updateScrollProgress();
  }, [shared?.document.id, shared?.document.contentMarkdown, updateScrollProgress]);

  useEventListener("scroll", updateScrollProgress, undefined, { passive: true });
  useEventListener("resize", updateScrollProgress, undefined, { passive: true });

  useEffect(() => {
    if (typeof document === "undefined" || typeof IntersectionObserver === "undefined" || toc.length === 0) {
      return;
    }
    const headings = toc.map((e) => document.getElementById(e.slug)).filter((el): el is HTMLElement => el !== null);
    if (headings.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const item of entries) {
          if (item.isIntersecting && item.target.id) {
            setActiveSlug(item.target.id);
            break;
          }
        }
      },
      { rootMargin: "-72px 0px -70% 0px", threshold: 0.1 },
    );
    for (const heading of headings) observer.observe(heading);
    return () => observer.disconnect();
  }, [toc]);

  if (shareQuery.isPending) return <PublicShareLoadingSkeleton />;

  if (shareQuery.isError || !shared) {
    const err = shareQuery.error;
    const isGoneOrNotFound = isInkadeApiError(err) && (err.status === 404 || err.status === 410);
    if (shareQuery.isError && !isGoneOrNotFound) {
      return (
        <div className="flex min-h-svh items-center justify-center bg-background p-6">
          <Empty
            className="max-w-md rounded-lg border border-destructive/30 bg-card py-12"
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
              <Button onClick={() => void shareQuery.refetch()} size="sm" variant="outline">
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
            <EmptyMedia variant="icon"><UnlinkIcon /></EmptyMedia>
            <EmptyTitle>{t("document.shareExpiredTitle")}</EmptyTitle>
            <EmptyDescription>{t("document.shareExpiredDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const docRecord = toPublicShareDocumentRecord(shared.document);
  const outlineNodes = toPublicShareOutlineNodes(shared.document.id, shared.nodes ?? []);
  const progressRounded = Math.round(scrollProgress);
  const cycleTypeset = (): void => {
    const idx = TYPESET_PRESETS.indexOf(typesetPreset);
    setTypesetPreset(TYPESET_PRESETS[(idx + 1) % TYPESET_PRESETS.length] ?? "standard");
  };

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicShareHeader
        activeSlug={activeSlug}
        effectiveTheme={effectiveTheme}
        expiresAt={shared.shareLink.expiresAt}
        onCycleTypeset={cycleTypeset}
        onJumpToHeading={(slug) => {
          setActiveSlug(slug);
          document.getElementById(slug)?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
        onTogglePaperMode={togglePaperMode}
        onToggleTheme={toggleLightDark}
        paperMode={paperMode}
        progressRounded={progressRounded}
        toc={toc}
        typesetLabel={t(TYPESET_LABEL_KEYS[typesetPreset] as "settings.typesetStandard")}
      />

      <main className="mx-auto max-w-5xl px-4 py-8 lg:px-8">
        {shared.document.kind === "outline" && outlineNodes.length > 0 ? (
          <div className="flex flex-col gap-4">
            <h1 className="font-heading text-2xl font-bold tracking-tight">{shared.document.title}</h1>
            <ProseMirrorOutlineEditor
              documentId={shared.document.id}
              nodes={outlineNodes}
              readOnly
              rootTitle={shared.document.title}
            />
          </div>
        ) : (
          <ArticleReader
            document={docRecord}
            embeddedViewSnapshots={shared.embeddedViews}
            enableKeyboardNav={false}
            navigationActions={{
              onOpenDocument: (_docId, shareToken) => {
                if (shareToken) void navigate({ to: "/share/$token", params: { token: shareToken } });
              },
            }}
            onChangeTypographyPrefs={setTypography}
            showToc
            theme={effectiveTheme}
            toc={toc}
            typographyPrefs={typography}
          />
        )}
      </main>

      <footer className="border-t py-6 text-center text-xs text-muted-foreground">
        {t("publicShare.readOnlyNote")} · {t("document.sharePoweredBy")} ·{" "}
        {t("document.shareCreatedAt", {
          time: formatTimestamp(shared.shareLink.createdAt, { variant: "iso-date" }),
        })}
      </footer>
    </div>
  );
}
