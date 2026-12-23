import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsSectionHeader } from "@inkade/ui/composites";
import { useEffect, useMemo, useRef, useState } from "react";
import { findMatchingBlockPatterns } from "../../shared/hostname-match.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import { getWebExt } from "../../shared/webext.ts";
import { statusError, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import {
  inspectUrlForSiteRules,
  RICH_WEB_APP_BLOCK_PRESETS,
  SITE_EXTRACTOR_CATALOG,
} from "../shared/site-extractor-catalog.ts";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";
import { SitesDnrAndBlocklistCards } from "./sites/SitesDnrAndBlocklistCards.tsx";
import { SitesExtractorGalleryCard } from "./sites/SitesExtractorGalleryCard.tsx";
import {
  PRESET_DOMAINS,
  resolveSiteDisplayName,
  type SiteFilterCategory,
} from "./sites/sites-section-meta.ts";
import { SitesUrlInspectorCard } from "./sites/SitesUrlInspectorCard.tsx";

export interface OptionsSitesSectionProps {
  readonly capture: OptionsCaptureSettings;
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
  readonly onOpenTemplate?: ((templateId: string) => void) | undefined;
  readonly onStatus?: ((status: ClipperUiStatus | null) => void) | undefined;
}

export function OptionsSitesSection({
  capture,
  onUpdatePatch,
  onOpenTemplate,
  onStatus,
}: OptionsSitesSectionProps) {
  const { t } = useInkadeTranslation();
  const [templates, setTemplates] = useState<readonly ClipperTemplate[]>(BUILTIN_CLIPPER_TEMPLATES);
  const [inspectUrl, setInspectUrl] = useState("https://zhuanlan.zhihu.com/p/123456");
  const [searchQuery, setSearchQuery] = useState("");
  const [category, setCategory] = useState<SiteFilterCategory>("all");
  const [domainsDraft, setDomainsDraft] = useState(() =>
    capture.disabledToolbarDomains.join("\n"),
  );
  const [unmutedFeedback, setUnmutedFeedback] = useState<string | null>(null);
  const inspectorRef = useRef<HTMLDivElement | null>(null);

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
      .catch((err) => {
        console.warn("[Inkade Clipper] Failed to load templates for sites inspector:", err);
        if (active) {
          onStatus?.(statusError(t("clipper.sitesLoadTemplatesFailed")));
        }
      });
    return () => {
      active = false;
    };
  }, [onStatus, t]);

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
      const localizedName = resolveSiteDisplayName(t, entry.id).toLowerCase();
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
      setUnmutedFeedback(
        removedPatterns.length > 0
          ? t("clipper.sitesUnmutedPatternsFeedback", {
              site: normalized,
              patterns: removedPatterns.join(", "),
            })
          : null,
      );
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
      } else {
        onStatus?.(statusError(t("clipper.sitesReadTabFailed")));
      }
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to read active tab URL:", err);
      onStatus?.(statusError(t("clipper.sitesReadTabFailed")));
    }
  };

  const handleInspectSample = (sampleUrl: string) => {
    setInspectUrl(sampleUrl);
    inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  return (
    <div className="flex flex-col gap-6" data-testid="options-sites-section">
      <SettingsSectionHeader
        description={t("clipper.optionsSiteRulesDesc")}
        title={t("clipper.optionsSiteRulesTitle")}
      />

      <SitesUrlInspectorCard
        inspectUrl={inspectUrl}
        inspection={inspection}
        inspectorRef={inspectorRef}
        matchingBlockPatterns={matchingBlockPatterns}
        onInspectUrlChange={setInspectUrl}
        onOpenTemplate={onOpenTemplate}
        onReadActiveTab={() => void handleReadActiveTab()}
        onToggleMute={handleTogglePresetApp}
        unmutedFeedback={unmutedFeedback}
      />

      <SitesExtractorGalleryCard
        category={category}
        filteredSites={filteredSites}
        onCategoryChange={setCategory}
        onInspectSample={handleInspectSample}
        onOpenTemplate={onOpenTemplate}
        onSearchQueryChange={setSearchQuery}
        searchQuery={searchQuery}
        templates={templates}
      />

      <SitesDnrAndBlocklistCards
        customBlockedDomains={customBlockedDomains}
        disabledToolbarDomains={capture.disabledToolbarDomains}
        domainsDraft={domainsDraft}
        onAddAllCommonApps={handleAddAllCommonApps}
        onCommitDomains={commitDomains}
        onCustomTagsChange={handleCustomTagsChange}
        onDomainsDraftChange={setDomainsDraft}
        onTogglePresetApp={handleTogglePresetApp}
      />
    </div>
  );
}
