import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  InlineCallout,
  SettingsSectionHeader,
  TagChipsInput,
} from "@inkade/ui/composites";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import { SiteBrandTile } from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Card,
  cn,
  GridDisclosure,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
  Textarea,
  useOverflowFadeX,
} from "@inkade/ui/primitives";
import { useEffect, useMemo, useRef, useState } from "react";
import { findMatchingBlockPatterns } from "../../shared/hostname-match.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import { getWebExt } from "../../shared/webext.ts";
import {
  DNR_PROTECTION_ITEMS,
  inspectUrlForSiteRules,
  RICH_WEB_APP_BLOCK_PRESETS,
  SITE_EXTRACTOR_CATALOG,
  type SiteCapabilityTag,
  type SiteExtractorCategory,
  type SiteExtractorCatalogEntry,
} from "../shared/site-extractor-catalog.ts";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

type SiteFilterCategory = "all" | SiteExtractorCategory;

const PRESET_DOMAINS = new Set<string>(RICH_WEB_APP_BLOCK_PRESETS.map((p) => p.domain));
const GENERIC_EXTRACTOR_KEY = "defuddle-full";

const SITE_NAME_KEYS = {
  wechat: "clipper.sitesNameWechat",
  zhihu: "clipper.sitesNameZhihu",
  xiaohongshu: "clipper.sitesNameXiaohongshu",
  jike: "clipper.sitesNameJike",
  douban: "clipper.sitesNameDouban",
  v2ex: "clipper.sitesNameV2ex",
  xiaoyuzhou: "clipper.sitesNameXiaoyuzhou",
  youtube: "clipper.sitesNameYoutube",
  bilibili: "clipper.sitesNameBilibili",
  sspai: "clipper.sitesNameSspai",
  chatgpt: "clipper.sitesNameChatgpt",
  claude: "clipper.sitesNameClaude",
  gemini: "clipper.sitesNameGemini",
  grok: "clipper.sitesNameGrok",
  x: "clipper.sitesNameX",
  threads: "clipper.sitesNameThreads",
  bluesky: "clipper.sitesNameBluesky",
  mastodon: "clipper.sitesNameMastodon",
  linkedin: "clipper.sitesNameLinkedin",
  github: "clipper.sitesNameGithub",
  hackernews: "clipper.sitesNameHackernews",
  reddit: "clipper.sitesNameReddit",
  discourse: "clipper.sitesNameDiscourse",
  leetcode: "clipper.sitesNameLeetcode",
  lwn: "clipper.sitesNameLwn",
  arxiv: "clipper.sitesNameArxiv",
  mdn: "clipper.sitesNameMdn",
  medium: "clipper.sitesNameMedium",
  substack: "clipper.sitesNameSubstack",
  nytimes: "clipper.sitesNameNytimes",
  wikipedia: "clipper.sitesNameWikipedia",
  c2wiki: "clipper.sitesNameC2wiki",
  steam: "clipper.sitesNameSteam",
  gmail: "clipper.sitesNameGmail",
} as const;

const CAPABILITY_KEYS: Readonly<Record<SiteCapabilityTag, string>> = {
  feedTarget: "clipper.sitesCapFeedTarget",
  lazyImages: "clipper.sitesCapLazyImages",
  latexMath: "clipper.sitesCapLatexMath",
  carousel: "clipper.sitesCapCarousel",
  subjectCard: "clipper.sitesCapSubjectCard",
  subtleAppends: "clipper.sitesCapSubtleAppends",
  audioStream: "clipper.sitesCapAudioStream",
  transcript: "clipper.sitesCapTranscript",
  antiHotlink: "clipper.sitesCapAntiHotlink",
  threads: "clipper.sitesCapThreads",
  multiTurnAi: "clipper.sitesCapMultiTurnAi",
  comments: "clipper.sitesCapComments",
  structuredMeta: "clipper.sitesCapStructuredMeta",
  cleanProse: "clipper.sitesCapCleanProse",
  bbcode: "clipper.sitesCapBbcode",
};

function parseDomainsText(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\r\n,]+/)
        .map((line) => line.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function getTierBadgeVariant(tier: SiteExtractorCatalogEntry["tier"]): "default" | "secondary" | "outline" {
  if (tier === "inkade") return "default";
  if (tier === "defuddle") return "secondary";
  return "outline";
}

function getTierLabelKey(tier: SiteExtractorCatalogEntry["tier"]): "clipper.sitesTierInkade" | "clipper.sitesTierDefuddle" | "clipper.sitesTierRule" {
  if (tier === "inkade") return "clipper.sitesTierInkade";
  if (tier === "defuddle") return "clipper.sitesTierDefuddle";
  return "clipper.sitesTierRule";
}

export interface OptionsSitesSectionProps {
  readonly capture: OptionsCaptureSettings;
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
  readonly onOpenTemplate?: ((templateId: string) => void) | undefined;
}

export function OptionsSitesSection({
  capture,
  onUpdatePatch,
  onOpenTemplate,
}: OptionsSitesSectionProps) {
  const { t } = useInkadeTranslation();
  const [templates, setTemplates] = useState<readonly ClipperTemplate[]>(BUILTIN_CLIPPER_TEMPLATES);
  const [inspectUrl, setInspectUrl] = useState("https://zhuanlan.zhihu.com/p/123456");
  const [searchQuery, setSearchQuery] = useState("");
  const [category, setCategory] = useState<SiteFilterCategory>("all");
  const [bulkEditorOpen, setBulkEditorOpen] = useState(false);
  const [inspectorAdvancedOpen, setInspectorAdvancedOpen] = useState(false);
  const [domainsDraft, setDomainsDraft] = useState(() =>
    capture.disabledToolbarDomains.join("\n"),
  );
  const [unmutedFeedback, setUnmutedFeedback] = useState<string | null>(null);
  const inspectorRef = useRef<HTMLDivElement | null>(null);
  const categoryScroll = useOverflowFadeX<HTMLDivElement>();

  useEffect(() => {
    setDomainsDraft(capture.disabledToolbarDomains.join("\n"));
  }, [capture.disabledToolbarDomains]);

  useEffect(() => {
    let active = true;
    void loadStoredClipperTemplates()
      .then((stored) => {
        if (active && stored && stored.length > 0) {
          setTemplates(stored);
        }
      })
      .catch(() => {
        // Fallback to built-in presets if storage is unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  const inspection = useMemo(
    () => inspectUrlForSiteRules(inspectUrl, templates, capture.disabledToolbarDomains),
    [capture.disabledToolbarDomains, inspectUrl, templates],
  );
  const matchingBlockPatterns = useMemo(
    () =>
      inspection.valid
        ? findMatchingBlockPatterns(inspection.hostname, capture.disabledToolbarDomains)
        : [],
    [capture.disabledToolbarDomains, inspection.hostname, inspection.valid],
  );

  const filteredSites = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return SITE_EXTRACTOR_CATALOG.filter((entry) => {
      if (category !== "all" && entry.category !== category) return false;
      if (!q) return true;
      const localizedName = t(
        SITE_NAME_KEYS[entry.id as keyof typeof SITE_NAME_KEYS] ?? "clipper.sitesNameGithub",
      ).toLowerCase();
      return (
        localizedName.includes(q) ||
        entry.id.includes(q) ||
        entry.extractorKey.toLowerCase().includes(q) ||
        entry.domains.some((d) => d.toLowerCase().includes(q))
      );
    });
  }, [category, searchQuery, t]);

  const blockedSet = useMemo(
    () => new Set(capture.disabledToolbarDomains.map((d) => d.trim().toLowerCase())),
    [capture.disabledToolbarDomains],
  );

  const customBlockedDomains = useMemo(
    () => capture.disabledToolbarDomains.filter((d) => !PRESET_DOMAINS.has(d.toLowerCase())),
    [capture.disabledToolbarDomains],
  );

  const commitDomains = (nextList: readonly string[]) => {
    const deduped = [
      ...new Set(nextList.map((item) => item.trim().toLowerCase()).filter(Boolean)),
    ];
    setDomainsDraft(deduped.join("\n"));
    onUpdatePatch({ disabledToolbarDomains: deduped });
  };

  const handleTogglePresetApp = (domain: string, muted: boolean) => {
    const normalized = domain.trim().toLowerCase();
    const next = new Set(capture.disabledToolbarDomains.map((d) => d.trim().toLowerCase()));
    if (muted) {
      next.add(normalized);
      setUnmutedFeedback(null);
    } else {
      const matched = findMatchingBlockPatterns(normalized, capture.disabledToolbarDomains);
      const removedPatterns = matched.filter((p) => p !== normalized);
      next.delete(normalized);
      for (const pattern of matched) {
        next.delete(pattern);
      }
      if (removedPatterns.length > 0) {
        setUnmutedFeedback(
          t("clipper.sitesUnmutedPatternsFeedback", {
            site: normalized,
            patterns: removedPatterns.join(", "),
          }),
        );
      } else {
        setUnmutedFeedback(null);
      }
    }
    commitDomains([...next]);
  };

  const handleCustomTagsChange = (nextCustom: string[]) => {
    const activePresets = RICH_WEB_APP_BLOCK_PRESETS.filter((p) => blockedSet.has(p.domain)).map(
      (p) => p.domain,
    );
    commitDomains([...activePresets, ...nextCustom]);
  };

  const handleAddAllCommonApps = () => {
    commitDomains([
      ...capture.disabledToolbarDomains,
      ...RICH_WEB_APP_BLOCK_PRESETS.map((p) => p.domain),
    ]);
  };

  const handleReadActiveTab = async () => {
    try {
      const tabs = await getWebExt()?.tabs?.query({ active: true, currentWindow: true });
      const activeUrl = tabs?.[0]?.url;
      if (activeUrl && /^https?:\/\//i.test(activeUrl)) {
        setInspectUrl(activeUrl);
      }
    } catch {
      // Non-extension preview context
    }
  };

  const handleInspectSample = (sampleUrl: string) => {
    setInspectUrl(sampleUrl);
    inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const resolveSiteName = (entry: SiteExtractorCatalogEntry) =>
    t(SITE_NAME_KEYS[entry.id as keyof typeof SITE_NAME_KEYS] ?? "clipper.sitesNameGithub");

  const resolveDnrSiteName = (brand: string) =>
    t(SITE_NAME_KEYS[brand as keyof typeof SITE_NAME_KEYS] ?? "clipper.sitesNameWechat");

  return (
    <div className="flex flex-col gap-6" data-testid="options-sites-section">
      <SettingsSectionHeader
        description={t("clipper.optionsSiteRulesDesc")}
        title={t("clipper.optionsSiteRulesTitle")}
      />

      {/* Block 1: Live URL Rule Inspector */}
      <Card
        className="gap-3.5 rounded-xl border border-border bg-card p-4"
        data-testid="sites-url-inspector"
        ref={inspectorRef}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
              {t("clipper.sitesInspectorTitle")}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("clipper.sitesInspectorDesc")}
            </p>
          </div>
          <Button
            onClick={() => void handleReadActiveTab()}
            size="xs"
            type="button"
            variant="outline"
          >
            <GlobeIcon className="size-3" />
            <span>{t("clipper.sitesInspectorReadTabBtn")}</span>
          </Button>
        </div>

        <Input
          aria-label={t("clipper.sitesInspectorTitle")}
          className="font-mono text-xs"
          data-testid="sites-inspector-input"
          onChange={(e) => setInspectUrl(e.target.value)}
          placeholder={t("clipper.sitesInspectorPlaceholder")}
          size="sm"
          type="url"
          value={inspectUrl}
        />

        {inspection.valid && (
          <div className="flex flex-col gap-3">
            {/* Human-first summary: what will be captured */}
            <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-muted/25 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {t("clipper.sitesInspectorWhatTitle")}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {inspection.matchedTemplate && onOpenTemplate ? (
                    <Button
                      data-testid="sites-inspector-jump-template"
                      onClick={() => {
                        if (inspection.matchedTemplate) {
                          onOpenTemplate(inspection.matchedTemplate.id);
                        }
                      }}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <ExternalLinkIcon className="size-3" />
                      <span>{t("clipper.sitesInspectorJumpTemplateBtn")}</span>
                    </Button>
                  ) : null}
                  <Button
                    data-testid="sites-inspector-toggle-mute"
                    onClick={() =>
                      handleTogglePresetApp(inspection.hostname, !inspection.toolbarBlocked)
                    }
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <span>
                      {inspection.toolbarBlocked
                        ? t("clipper.sitesInspectorUnmuteSiteBtn")
                        : t("clipper.sitesInspectorMuteSiteBtn")}
                    </span>
                  </Button>
                </div>
              </div>

              {!inspection.matchedSite ? (
                <p
                  className="m-0 text-xs leading-relaxed text-muted-foreground"
                  data-testid="sites-inspector-generic-notice"
                >
                  {t("clipper.sitesInspectorGenericNotice")}
                </p>
              ) : null}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {/* Engine verdict */}
                <div className="flex items-start gap-2.5 rounded-lg border border-border/75 bg-background/70 px-3 py-2">
                  {inspection.brand ? (
                    <SiteBrandTile brand={inspection.brand} size="sm" />
                  ) : (
                    <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-border/75 bg-muted/65 text-muted-foreground">
                      <GlobeIcon className="size-3.5" />
                    </span>
                  )}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[10.5px] font-medium text-muted-foreground">
                      {t("clipper.sitesInspectorEngineLabel")}
                    </span>
                    <span className="truncate text-xs font-semibold text-foreground">
                      {inspection.matchedSite
                        ? resolveSiteName(inspection.matchedSite)
                        : t("clipper.sitesInspectorGenericEngine")}
                    </span>
                  </div>
                </div>

                {/* Matched template verdict */}
                <div className="flex flex-col justify-between gap-1 rounded-lg border border-border/75 bg-background/70 px-3 py-2">
                  <span className="text-[10.5px] font-medium text-muted-foreground">
                    {t("clipper.sitesInspectorTemplateLabel")}
                  </span>
                  <span className="truncate text-xs font-semibold text-foreground">
                    {(() => {
                      if (!inspection.matchedTemplate) return "—";
                      if (inspection.templateAutoMatched) return inspection.matchedTemplate.name;
                      return t("clipper.sitesInspectorTemplateFallback", {
                        name: inspection.matchedTemplate.name,
                      });
                    })()}
                  </span>
                </div>

                {/* Toolbar status verdict */}
                <div className="flex flex-col justify-between gap-1 rounded-lg border border-border/75 bg-background/70 px-3 py-2">
                  <span className="text-[10.5px] font-medium text-muted-foreground">
                    {t("clipper.sitesInspectorToolbarLabel")}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        inspection.toolbarBlocked ? "bg-warning" : "bg-success",
                      )}
                    />
                    <span className="truncate">
                      {inspection.toolbarBlocked
                        ? t("clipper.sitesInspectorToolbarMuted")
                        : t("clipper.sitesInspectorToolbarActive")}
                    </span>
                  </span>
                  {matchingBlockPatterns.length > 0 ? (
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {t("clipper.sitesInspectorBlockedByPattern", {
                        patterns: matchingBlockPatterns.join(", "),
                      })}
                    </span>
                  ) : null}
                </div>
              </div>
              {unmutedFeedback ? (
                <InlineCallout testId="sites-inspector-unmuted-feedback" tone="info">
                  {unmutedFeedback}
                </InlineCallout>
              ) : null}
            </div>

            {/* Collapsible low-level engine parameters & anti-hotlink DNR details */}
            <div className="flex flex-col gap-2">
              <Button
                aria-expanded={inspectorAdvancedOpen}
                className="w-fit gap-1.5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                data-testid="sites-inspector-advanced-toggle"
                onClick={() => setInspectorAdvancedOpen((open) => !open)}
                size="xs"
                type="button"
                variant="ghost"
              >
                {inspectorAdvancedOpen ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
                <span>{t("clipper.sitesInspectorAdvancedToggle")}</span>
              </Button>
              <GridDisclosure open={inspectorAdvancedOpen}>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="flex flex-col gap-1 rounded-lg border border-border/75 bg-muted/20 px-3 py-2">
                    <span className="text-[10.5px] font-medium text-muted-foreground">
                      {t("clipper.sitesInspectorEngineLabel")}
                    </span>
                    <code className="truncate font-mono text-[11px] text-foreground">
                      {inspection.matchedSite?.extractorKey ?? GENERIC_EXTRACTOR_KEY}
                    </code>
                  </div>
                  <div className="flex flex-col gap-1 rounded-lg border border-border/75 bg-muted/20 px-3 py-2">
                    <span className="text-[10.5px] font-medium text-muted-foreground">
                      {t("clipper.sitesInspectorDnrLabel")}
                    </span>
                    <span className="inline-flex items-start gap-1.5 text-xs font-medium text-foreground">
                      <ShieldCheckIcon
                        className={cn(
                          "mt-0.5 size-3.5 shrink-0",
                          inspection.permanentDnr
                            ? "text-[var(--success-text)]"
                            : "text-[var(--info-text)]",
                        )}
                      />
                      <span className="break-words leading-snug">
                        {inspection.permanentDnr
                          ? t("clipper.sitesInspectorDnrPermanent", {
                              cdn: inspection.permanentDnr.cdnPattern,
                            })
                          : t("clipper.sitesInspectorDnrDynamic")}
                      </span>
                    </span>
                  </div>
                </div>
              </GridDisclosure>
            </div>
          </div>
        )}
        {!inspection.valid && (
          <p
            className="text-xs text-[var(--destructive-text)]"
            data-testid="sites-inspector-invalid-url"
          >
            {t("clipper.sitesInspectorInvalidUrl")}
          </p>
        )}
      </Card>

      {/* Block 2: 34 Supported Site Extractors Visual Gallery */}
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
                onChange={(e) => setSearchQuery(e.target.value)}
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
              <SegmentedControlItem
                onClick={() => setCategory("all")}
                pressed={category === "all"}
              >
                {t("clipper.sitesCatAll", { count: SITE_EXTRACTOR_CATALOG.length })}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => setCategory("chinese")}
                pressed={category === "chinese"}
              >
                {t("clipper.sitesCatChinese")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => setCategory("ai")}
                pressed={category === "ai"}
              >
                {t("clipper.sitesCatAi")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => setCategory("social")}
                pressed={category === "social"}
              >
                {t("clipper.sitesCatSocial")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => setCategory("tech")}
                pressed={category === "tech"}
              >
                {t("clipper.sitesCatTech")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => setCategory("reading")}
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
                ? templates.find((tpl) => tpl.id === entry.linkedTemplateId) ?? null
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
                            {resolveSiteName(entry)}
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
                      onClick={() => handleInspectSample(entry.sampleUrl)}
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

      {/* Block 3: Anti-Hotlink Image Shield (MV3 DNR) */}
      <Card
        className="gap-3 rounded-xl border border-border bg-card p-4"
        data-testid="sites-dnr-shield"
      >
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <ShieldCheckIcon className="size-4 text-[var(--success-text)]" />
            <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
              {t("clipper.sitesDnrTitle")}
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("clipper.sitesDnrDesc")}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {DNR_PROTECTION_ITEMS.map((item) => (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border border-border/75 bg-muted/20 px-2.5 py-2"
              key={item.spec.idOffset}
            >
              <div className="flex min-w-0 items-center gap-2">
                <SiteBrandTile brand={item.brand} size="sm" />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-xs font-medium text-foreground">
                    {resolveDnrSiteName(item.brand)}
                  </span>
                  <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                    {item.cdnPattern}
                  </span>
                </div>
              </div>
              <Badge className="shrink-0 gap-1 text-[10px]" size="sm" variant="outline">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                <span>{t("clipper.sitesDnrPermanentBadge")}</span>
              </Badge>
            </div>
          ))}
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {t("clipper.sitesDnrDynamicNote")}
        </p>
      </Card>

      {/* Block 4: Floating Toolbar Quiet Sites (Visual Quick Toggles + Custom Chips + Bulk Editor) */}
      <Card
        className="gap-4 rounded-xl border border-border bg-card p-4"
        data-testid="sites-toolbar-blocklist"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
              {t("clipper.optionsDisabledDomainsLabel")}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("clipper.optionsDisabledDomainsDesc")}
            </p>
          </div>
          <Button
            onClick={handleAddAllCommonApps}
            size="xs"
            type="button"
            variant="outline"
          >
            <PlusIcon className="size-3" />
            <span>{t("clipper.optionsAddCommonBlockedBtn")}</span>
          </Button>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[11.5px] font-medium text-muted-foreground">
            {t("clipper.sitesBlocklistQuickTitle")}
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {RICH_WEB_APP_BLOCK_PRESETS.map((app) => {
              const muted = findMatchingBlockPatterns(app.domain, capture.disabledToolbarDomains).length > 0;
              return (
                <div
                  className={cn(
                    "flex items-center justify-between gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                    muted
                      ? "border-primary/40 bg-primary/5"
                      : "border-border/80 bg-background/60",
                  )}
                  data-blocklist-app={app.domain}
                  key={app.domain}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <SiteBrandTile brand={app.brand} size="sm" />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-xs font-medium text-foreground">
                        {app.label}
                      </span>
                      <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                        {app.domain}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[10.5px] text-muted-foreground">
                      {muted
                        ? t("clipper.sitesBlocklistMutedBadge")
                        : t("clipper.sitesBlocklistActiveBadge")}
                    </span>
                    <Switch
                      aria-label={app.label}
                      checked={muted}
                      onCheckedChange={(checked) => handleTogglePresetApp(app.domain, checked)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">
            {t("clipper.sitesBlocklistCustomLabel")}
          </span>
          <TagChipsInput
            onChange={handleCustomTagsChange}
            placeholder={t("clipper.sitesBlocklistCustomPlaceholder")}
            tags={customBlockedDomains}
          />
        </div>

        <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
          <Button
            className="w-fit gap-1.5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setBulkEditorOpen((open) => !open)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {bulkEditorOpen ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )}
            <span>{t("clipper.sitesBlocklistBulkToggle")}</span>
          </Button>
          <GridDisclosure open={bulkEditorOpen}>
            <Textarea
              className="min-h-24 w-full font-mono text-xs"
              id="opt-disabled-domains"
              onBlur={() => commitDomains(parseDomainsText(domainsDraft))}
              onChange={(e) => setDomainsDraft(e.target.value)}
              placeholder={t("clipper.optionsDisabledDomainsPlaceholder")}
              size="sm"
              value={domainsDraft}
            />
          </GridDisclosure>
        </div>
      </Card>
    </div>
  );
}
