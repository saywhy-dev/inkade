import type { EffectiveTheme } from "@inkade/core";
import {
  DOCUMENT_KINDS,
  READER_PAPER_MODES,
  THEME_PREFERENCES,
  type PublicSiteDocDetail,
  type PublicSiteDocSummary,
  type PublicSiteMeta,
  type ReaderFontFamilyPref,
  type ReaderPaperModePref,
} from "@inkade/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, DocumentKindIcon, Input, ScrollArea } from "@inkade/ui";
import {
  BookMarkedIcon,
  ChevronDownIcon,
  GlobeIcon,
  MoonIcon,
  RssIcon,
  SearchIcon,
  SunIcon,
} from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useMemo, type ComponentProps } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import {
  type ExposedPropertyBadge,
  toPublicSiteDocumentRecord,
  toPublicSiteDocumentSummary,
  toPublicSiteSyntheticSpaces,
} from "./public-mappers.ts";

export function PublicSiteHeader({
  site,
  rssHref,
  paper,
  effectiveTheme,
  onTogglePaper,
  onToggleTheme,
}: {
  readonly site: PublicSiteMeta;
  readonly rssHref: string;
  readonly paper: ReaderPaperModePref;
  readonly effectiveTheme: EffectiveTheme;
  readonly onTogglePaper: () => void;
  readonly onToggleTheme: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <header className="sticky top-0 z-[var(--z-sticky)] border-b border-[var(--inkade-divider)] bg-background/90 backdrop-blur-sm">
      <div className="mx-auto flex h-[var(--inkade-header-h)] max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Link className="flex min-w-0 items-center gap-2 text-foreground hover:opacity-80" params={{ slug: site.slug }} to="/site/$slug">
            <GlobeIcon className="size-4 shrink-0 text-primary" />
            <span className="truncate text-sm font-semibold tracking-tight">{site.title}</span>
          </Link>
          <Badge className="hidden sm:inline-flex" size="sm" variant="secondary">{t("garden.publicReadOnlyBadge")}</Badge>
          {site.subtitle ? <span className="hidden truncate text-xs text-muted-foreground md:inline">{site.subtitle}</span> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {site.enableRss ? (
            <a className="inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted" href={rssHref} rel="noopener noreferrer" target="_blank">
              <RssIcon className="size-3.5 text-warning-text" />
              <span>{t("garden.publicRssSubscribe")}</span>
            </a>
          ) : null}
          <Button
            aria-label={t("settings.appearancePaperTitle")}
            aria-pressed={paper === READER_PAPER_MODES.byKey.Sepia}
            onClick={onTogglePaper}
            size="icon-xs"
            variant={paper === READER_PAPER_MODES.byKey.Sepia ? "secondary" : "ghost"}
          >
            <BookMarkedIcon />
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
    </header>
  );
}

export function PublicSiteNavSidebar({
  siteSlug,
  documents,
  filteredDocuments,
  activeDocId,
  navSearch,
  onNavSearchChange,
  mobileNavOpen,
  onToggleMobileNav,
  onSelectDoc,
}: {
  readonly siteSlug: string;
  readonly documents: readonly PublicSiteDocSummary[];
  readonly filteredDocuments: readonly PublicSiteDocSummary[];
  readonly activeDocId: string | undefined;
  readonly navSearch: string;
  readonly onNavSearchChange: (value: string) => void;
  readonly mobileNavOpen: boolean;
  readonly onToggleMobileNav: () => void;
  readonly onSelectDoc: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <aside className="w-full shrink-0 border-b border-[var(--inkade-divider)] bg-muted/15 md:sticky md:top-[var(--inkade-header-h)] md:h-[calc(100svh-var(--inkade-header-h))] md:w-64 md:overflow-y-auto md:border-r md:border-b-0">
      <div className="flex flex-col gap-3 p-3.5 sm:p-4">
        <button aria-expanded={mobileNavOpen} className="flex w-full items-center justify-between text-left md:hidden" onClick={onToggleMobileNav} type="button">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {t("garden.publicNotesNav", { count: documents.length })}
          </span>
          <ChevronDownIcon className={cn("size-3.5 text-muted-foreground transition-transform duration-[var(--duration-quick)]", mobileNavOpen && "rotate-180")} />
        </button>
        <h2 className="hidden text-[11px] font-medium uppercase tracking-wider text-muted-foreground md:block">
          {t("garden.publicNotesNav", { count: documents.length })}
        </h2>
        <div className={cn("flex-col gap-3", mobileNavOpen ? "flex" : "hidden md:flex")}>
          <Input
            aria-label={t("garden.publicSearchPlaceholder")}
            className="text-xs"
            onChange={(e) => onNavSearchChange(e.target.value)}
            placeholder={t("garden.publicSearchPlaceholder")}
            size="sm"
            startAddon={<SearchIcon />}
            value={navSearch}
          />
          <ScrollArea className="max-h-60 md:max-h-[calc(100svh-12rem)]" lockAxis="x" overscrollContain scrollbarGutter="auto">
            <nav className="flex flex-col gap-1 pr-1">
              {filteredDocuments.length === 0 && navSearch.trim().length > 0 ? (
                <p className="px-2.5 py-2 text-xs text-muted-foreground" data-testid="public-site-search-empty">
                  {t("garden.publicSearchEmpty")}
                </p>
              ) : null}
              {filteredDocuments.map((doc) => (
                <Link
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs transition-colors",
                    activeDocId === doc.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                  key={doc.id}
                  onClick={onSelectDoc}
                  params={{ slug: siteSlug, docSlug: doc.slug }}
                  to="/site/$slug/$docSlug"
                >
                  <DocumentKindIcon className="size-3.5 shrink-0 opacity-75" kind={doc.kind} />
                  <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                </Link>
              ))}
            </nav>
          </ScrollArea>
        </div>
      </div>
    </aside>
  );
}

export function PublicSiteArticleView({
  site,
  activeDocument,
  spaceName,
  propertyBadges,
  syntheticSpaces,
  syntheticWorkspaceDocs,
  readerFont,
  readerMeasure,
  effectiveTheme,
  onOpenWikilink,
}: {
  readonly site: PublicSiteMeta;
  readonly activeDocument: PublicSiteDocDetail;
  readonly spaceName: string | undefined;
  readonly propertyBadges: readonly ExposedPropertyBadge[];
  readonly syntheticSpaces: ReturnType<typeof toPublicSiteSyntheticSpaces>;
  readonly syntheticWorkspaceDocs: ReturnType<typeof toPublicSiteDocumentSummary>[];
  readonly readerFont: ReaderFontFamilyPref;
  readonly readerMeasure: ComponentProps<typeof ArticleReader>["readerMeasure"];
  readonly effectiveTheme: EffectiveTheme;
  readonly onOpenWikilink: (target: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activeDocRecord = useMemo(() => toPublicSiteDocumentRecord(activeDocument), [activeDocument]);

  return (
    <article className="mx-auto flex max-w-4xl flex-col gap-5">
      <header className="flex flex-col gap-2.5 border-b pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{activeDocument.title}</h1>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {spaceName ? <Badge size="sm" variant="outline">{spaceName}</Badge> : null}
          <span>{formatTimestamp(activeDocument.updatedAt, { variant: "local-date" })}</span>
          {activeDocument.tags.map((tag) => <Badge key={tag} size="sm" variant="secondary">#{tag}</Badge>)}
          {propertyBadges.map((item) => <Badge key={item.key} size="sm" variant="outline">{`${item.label}: ${item.displayValue}`}</Badge>)}
        </div>
      </header>

      {activeDocument.kind === DOCUMENT_KINDS.byKey.Outline && activeDocument.outlineNodes ? (
        <ProseMirrorOutlineEditor
          documentId={activeDocument.id}
          nodes={activeDocument.outlineNodes}
          onOpenDocument={onOpenWikilink}
          readOnly
          rootTitle={activeDocument.title}
          workspaceDocs={syntheticWorkspaceDocs}
        />
      ) : (
        <ArticleReader
          document={activeDocRecord}
          embeddedViewSnapshots={activeDocument.embeddedViews}
          enableKeyboardNav={false}
          hideTitleHeader
          navigationActions={{ onOpenWikilink }}
          readerFont={readerFont}
          readerMeasure={readerMeasure}
          showToc
          spaces={syntheticSpaces}
          theme={effectiveTheme}
          workspaceDocs={syntheticWorkspaceDocs}
        />
      )}

      {activeDocument.backlinks.length > 0 ? (
        <section className="mt-6 flex flex-col gap-2 border-t pt-5">
          <h2 className="text-sm font-semibold text-foreground">{t("garden.publicBacklinks")}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {activeDocument.backlinks.map((backlink) => (
              <Link
                className="flex flex-col gap-1 rounded-lg border bg-muted/20 p-3 text-left transition-colors hover:border-foreground/25 hover:bg-muted/40"
                key={backlink.id}
                params={{ slug: site.slug, docSlug: backlink.slug }}
                to="/site/$slug/$docSlug"
              >
                <span className="truncate text-xs font-medium text-foreground">
                  {backlink.title.trim() || t("common.untitled")}
                </span>
                {backlink.excerpt ? (
                  <span className="line-clamp-2 text-[11px] text-muted-foreground">
                    <InkadeInlineMarkdown interactive={false} text={backlink.excerpt} />
                  </span>
                ) : null}
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </article>
  );
}
