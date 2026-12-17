import { normalizeBaseUrl } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { useInkadePublicSite, useInkadePublicSiteDoc } from "@inkade/sdk/react";
import { Button, cn, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Skeleton } from "@inkade/ui";
import { AlertTriangleIcon, GlobeIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useState } from "react";
import { usePaperMode, useReaderTypography, useThemePreference } from "../features/shell/preferences-store.ts";
import { getApiBaseUrl } from "../lib/api.ts";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import {
  formatPublicDocumentTitle,
  usePublicDocumentTitle,
} from "../router/public-document-title.ts";
import { PublicSiteArticleView, PublicSiteHeader, PublicSiteNavSidebar } from "./public/PublicSiteViews.tsx";
import {
  formatExposedPropertyBadges,
  toPublicSiteDocumentSummary,
  toPublicSiteSyntheticSpaces,
} from "./public/public-mappers.ts";

export interface PublicSitePageProps {
  readonly slug: string;
  readonly docSlug?: string | undefined;
}

const READER_FONT_MAP = {
  serif: "serif",
  mono: "mono",
  sans: "sans",
  system: "sans",
} as const;

function usePublicSiteViewModel(slug: string, docSlug: string | undefined, navSearch: string) {
  const siteQuery = useInkadePublicSite(slug, { enabled: !docSlug });
  const docQuery = useInkadePublicSiteDoc(slug, docSlug, { enabled: Boolean(docSlug) });
  const payload = docSlug ? docQuery.data : siteQuery.data;
  const activeDocument = docSlug ? docQuery.data?.document : siteQuery.data?.activeDocument;
  const isPending = docSlug ? docQuery.isPending : siteQuery.isPending;
  const isError = docSlug ? docQuery.isError : siteQuery.isError;
  const error = docSlug ? docQuery.error : siteQuery.error;
  const isNotFound =
    isError && isInkadeApiError(error) && (error.status === 404 || error.status === 410);
  const isTransient = isError && !isNotFound;
  const retry = () => {
    if (docSlug) void docQuery.refetch();
    else void siteQuery.refetch();
  };
  const site = payload?.site ?? null;

  const documents = useMemo(() => payload?.documents ?? [], [payload?.documents]);
  const exposedSpaces = useMemo(() => payload?.spaces ?? [], [payload?.spaces]);
  const schemaFieldMap = useMemo(
    () => new Map((payload?.schemaFields ?? []).map((f) => [f.key, f])),
    [payload?.schemaFields],
  );
  const spaceNameMap = useMemo(() => new Map(exposedSpaces.map((s) => [s.id, s.name])), [exposedSpaces]);
  const filteredDocuments = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (doc) => doc.title.toLowerCase().includes(q) || doc.tags.some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [documents, navSearch]);
  const syntheticSpaces = useMemo(() => toPublicSiteSyntheticSpaces(exposedSpaces, site), [exposedSpaces, site]);
  const syntheticWorkspaceDocs = useMemo(() => documents.map(toPublicSiteDocumentSummary), [documents]);
  const propertyBadges = useMemo(
    () =>
      activeDocument && site
        ? formatExposedPropertyBadges(activeDocument.properties, site.exposedFields, schemaFieldMap)
        : [],
    [activeDocument, schemaFieldMap, site],
  );

  return {
    site,
    documents,
    filteredDocuments,
    activeDocument,
    isPending,
    isTransient,
    retry,
    spaceNameMap,
    syntheticSpaces,
    syntheticWorkspaceDocs,
    propertyBadges,
  };
}

function buildPublicSiteFeedHref(siteSlug: string): string {
  return `${normalizeBaseUrl(getApiBaseUrl())}/site/${encodeURIComponent(siteSlug)}/feed.xml`;
}

/** Garden readers navigate client-side between articles; the tab title must follow. */
function usePublicSiteTabTitle(siteTitle: string | undefined, documentTitle: string | undefined): void {
  const { t } = useInkadeTranslation();
  usePublicDocumentTitle(
    siteTitle ? formatPublicDocumentTitle([documentTitle, siteTitle], t("common.appName")) : null,
  );
}

export function PublicSitePage({ slug, docSlug }: PublicSitePageProps): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const { effectiveTheme, toggleLightDark } = useThemePreference();
  const { typography } = useReaderTypography();
  const { paperMode, togglePaperMode } = usePaperMode();
  const [navSearch, setNavSearch] = useState("");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const {
    site,
    documents,
    filteredDocuments,
    activeDocument,
    isPending,
    isTransient,
    retry,
    spaceNameMap,
    syntheticSpaces,
    syntheticWorkspaceDocs,
    propertyBadges,
  } = usePublicSiteViewModel(slug, docSlug, navSearch);

  usePublicSiteTabTitle(site?.title, activeDocument?.title);

  if (isPending) {
    return (
      <div className="min-h-screen bg-background p-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-4">
          <Skeleton className="h-12 w-64" />
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (isTransient) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Empty
          className="max-w-md border border-destructive/30"
          data-testid="public-site-transient-error"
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
            <Button onClick={retry} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  if (!site) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Empty className="max-w-md border" data-testid="public-site-not-found">
          <EmptyHeader>
            <EmptyMedia variant="icon"><GlobeIcon /></EmptyMedia>
            <EmptyTitle>{t("garden.publicNotFoundTitle")}</EmptyTitle>
            <EmptyDescription>{t("garden.publicNotFoundDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const rssHref = buildPublicSiteFeedHref(site.slug);

  return (
    <div
      className={cn("flex min-h-screen flex-col bg-background text-foreground", paperMode === "sepia" && "inkade-paper-sepia")}
      data-paper={paperMode === "sepia" ? "sepia" : undefined}
    >
      <PublicSiteHeader
        effectiveTheme={effectiveTheme}
        onTogglePaper={togglePaperMode}
        onToggleTheme={toggleLightDark}
        paper={paperMode}
        rssHref={rssHref}
        site={site}
      />

      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col md:flex-row">
        <PublicSiteNavSidebar
          activeDocId={activeDocument?.id}
          documents={documents}
          filteredDocuments={filteredDocuments}
          mobileNavOpen={mobileNavOpen}
          navSearch={navSearch}
          onNavSearchChange={setNavSearch}
          onSelectDoc={() => setMobileNavOpen(false)}
          onToggleMobileNav={() => setMobileNavOpen((prev) => !prev)}
          siteSlug={site.slug}
        />

        <main className="min-w-0 flex-1 px-4 py-8 sm:px-8">
          {!activeDocument ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon"><GlobeIcon /></EmptyMedia>
                <EmptyTitle>{site.title}</EmptyTitle>
                <EmptyDescription>{documents.length === 0 ? t("garden.publicEmptyDocs") : t("garden.publicOpenDoc")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <PublicSiteArticleView
              activeDocument={activeDocument}
              effectiveTheme={effectiveTheme}
              onOpenWikilink={(target) => {
                const needle = target.trim().toLowerCase();
                const match = documents.find(
                  (d) => d.slug.toLowerCase() === needle || d.title.toLowerCase() === needle || d.id.toLowerCase() === needle,
                );
                if (match) void navigate({ to: "/site/$slug/$docSlug", params: { slug: site.slug, docSlug: match.slug } });
              }}
              propertyBadges={propertyBadges}
              readerFont={READER_FONT_MAP[typography.fontFamily]}
              readerMeasure={typography.measure}
              site={site}
              spaceName={spaceNameMap.get(activeDocument.spaceId)}
              syntheticSpaces={syntheticSpaces}
              syntheticWorkspaceDocs={syntheticWorkspaceDocs}
            />
          )}
        </main>
      </div>
    </div>
  );
}
