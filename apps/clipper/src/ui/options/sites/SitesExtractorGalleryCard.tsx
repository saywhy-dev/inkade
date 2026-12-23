import type { ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChevronRightIcon, SearchIcon, SiteBrandTile, SparklesIcon } from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Card,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  useOverflowFadeX,
} from "@inkade/ui/primitives";
import {
  SITE_EXTRACTOR_CATALOG,
  type SiteExtractorCatalogEntry,
} from "../../shared/site-extractor-catalog.ts";
import {
  CAPABILITY_KEYS,
  getTierBadgeVariant,
  getTierLabelKey,
  resolveSiteDisplayName,
  type SiteFilterCategory,
} from "./sites-section-meta.ts";

export interface SitesExtractorGalleryCardProps {
  readonly searchQuery: string;
  readonly category: SiteFilterCategory;
  readonly filteredSites: readonly SiteExtractorCatalogEntry[];
  readonly templates: readonly ClipperTemplate[];
  readonly onSearchQueryChange: (query: string) => void;
  readonly onCategoryChange: (category: SiteFilterCategory) => void;
  readonly onInspectSample: (sampleUrl: string) => void;
  readonly onOpenTemplate?: ((templateId: string) => void) | undefined;
}

export function SitesExtractorGalleryCard({
  searchQuery,
  category,
  filteredSites,
  templates,
  onSearchQueryChange,
  onCategoryChange,
  onInspectSample,
  onOpenTemplate,
}: SitesExtractorGalleryCardProps) {
  const { t } = useInkadeTranslation();
  const categoryScroll = useOverflowFadeX<HTMLDivElement>();

  return (
    <Card
      className="gap-4 rounded-xl border border-border bg-card p-4"
      data-testid="sites-extractor-gallery"
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
            {t("clipper.optionsBuiltInAdaptersLabel", {
              count: SITE_EXTRACTOR_CATALOG.length,
            })}
          </h2>
          <div className="relative w-full sm:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("clipper.sitesSearchPlaceholder")}
              className="pl-8 text-xs"
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder={t("clipper.sitesSearchPlaceholder")}
              size="sm"
              type="search"
              value={searchQuery}
            />
          </div>
        </div>

        <div
          className="inkade-scroll-fade-x overflow-x-auto pb-0.5"
          data-scroll-fade-x={categoryScroll.canScrollRight ? "right" : undefined}
          data-testid="sites-category-scroll"
          onScroll={categoryScroll.sync}
          ref={categoryScroll.ref}
        >
          <SegmentedControl size="sm">
            <SegmentedControlItem onClick={() => onCategoryChange("all")} pressed={category === "all"}>
              {t("clipper.sitesCatAll", { count: SITE_EXTRACTOR_CATALOG.length })}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => onCategoryChange("chinese")}
              pressed={category === "chinese"}
            >
              {t("clipper.sitesCatChinese")}
            </SegmentedControlItem>
            <SegmentedControlItem onClick={() => onCategoryChange("ai")} pressed={category === "ai"}>
              {t("clipper.sitesCatAi")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => onCategoryChange("social")}
              pressed={category === "social"}
            >
              {t("clipper.sitesCatSocial")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => onCategoryChange("tech")}
              pressed={category === "tech"}
            >
              {t("clipper.sitesCatTech")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => onCategoryChange("reading")}
              pressed={category === "reading"}
            >
              {t("clipper.sitesCatReading")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      {filteredSites.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
          {t("clipper.sitesEmptySearch")}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          {filteredSites.map((entry) => {
            const linkedTemplate = entry.linkedTemplateId
              ? (templates.find((tpl) => tpl.id === entry.linkedTemplateId) ?? null)
              : null;
            return (
              <div
                className="group flex flex-col justify-between gap-2.5 rounded-lg border border-border/80 bg-background/60 p-3 transition-colors hover:border-border hover:bg-muted/25"
                data-site-id={entry.id}
                key={entry.id}
              >
                <div className="flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <SiteBrandTile brand={entry.brand} size="md" />
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-[13px] font-semibold text-foreground">
                          {resolveSiteDisplayName(t, entry.id)}
                        </span>
                        <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                          {entry.domains[0]}
                        </span>
                      </div>
                    </div>
                    <Badge
                      className="shrink-0 text-[10px]"
                      size="sm"
                      variant={getTierBadgeVariant(entry.tier)}
                    >
                      {t(getTierLabelKey(entry.tier))}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {entry.capabilities.map((cap) => (
                      <Badge
                        className="text-[10px] font-normal"
                        key={cap}
                        size="sm"
                        variant="outline"
                      >
                        {t(CAPABILITY_KEYS[cap] as "clipper.sitesCapCleanProse")}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2">
                  <Button
                    className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => onInspectSample(entry.sampleUrl)}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <SparklesIcon className="size-3" />
                    <span>{t("clipper.sitesTestSampleUrl")}</span>
                  </Button>
                  {linkedTemplate && onOpenTemplate ? (
                    <Button
                      className="h-6 px-1.5 text-[11px]"
                      onClick={() => onOpenTemplate(linkedTemplate.id)}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      <span className="max-w-[120px] truncate">{linkedTemplate.name}</span>
                      <ChevronRightIcon className="size-3" />
                    </Button>
                  ) : (
                    <span className="font-mono text-[10px] text-muted-foreground/80">
                      {entry.extractorKey}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
