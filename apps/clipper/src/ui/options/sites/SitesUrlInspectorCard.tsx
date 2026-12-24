import { useInkadeTranslation } from "@inkade/i18n";
import { InlineCallout } from "@inkade/ui/composites";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  ShieldCheckIcon,
  SiteBrandTile,
} from "@inkade/ui/icons";
import { Button, Card, cn, GridDisclosure, Input } from "@inkade/ui/primitives";
import { useState, type RefObject } from "react";
import type { UrlRuleInspectionResult } from "../../shared/site-extractor-catalog.ts";
import { localizeBuiltinTemplateName } from "../../shared/template-display.ts";
import { GENERIC_EXTRACTOR_KEY, resolveSiteDisplayName } from "./sites-section-meta.ts";

export interface SitesUrlInspectorCardProps {
  readonly inspectorRef: RefObject<HTMLDivElement | null>;
  readonly inspectUrl: string;
  readonly inspection: UrlRuleInspectionResult;
  readonly matchingBlockPatterns: readonly string[];
  readonly unmutedFeedback: string | null;
  readonly onInspectUrlChange: (url: string) => void;
  readonly onReadActiveTab: () => void;
  readonly onToggleMute: (hostname: string, muted: boolean) => void;
  readonly onOpenTemplate?: ((templateId: string) => void) | undefined;
}

export function SitesUrlInspectorCard({
  inspectorRef,
  inspectUrl,
  inspection,
  matchingBlockPatterns,
  unmutedFeedback,
  onInspectUrlChange,
  onReadActiveTab,
  onToggleMute,
  onOpenTemplate,
}: SitesUrlInspectorCardProps) {
  const { t } = useInkadeTranslation();
  const [inspectorAdvancedOpen, setInspectorAdvancedOpen] = useState(false);

  let templateLabel = "—";
  if (inspection.matchedTemplate) {
    const localizedName = localizeBuiltinTemplateName(inspection.matchedTemplate.name, t);
    templateLabel = inspection.templateAutoMatched
      ? localizedName
      : t("clipper.sitesInspectorTemplateFallback", {
          name: localizedName,
        });
  }

  return (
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
        <Button onClick={onReadActiveTab} size="xs" type="button" variant="outline">
          <GlobeIcon className="size-3" />
          <span>{t("clipper.sitesInspectorReadTabBtn")}</span>
        </Button>
      </div>

      <Input
        aria-label={t("clipper.sitesInspectorTitle")}
        className="font-mono text-xs"
        data-testid="sites-inspector-input"
        onChange={(e) => onInspectUrlChange(e.target.value)}
        placeholder={t("clipper.sitesInspectorPlaceholder")}
        size="sm"
        type="url"
        value={inspectUrl}
      />

      {inspection.valid ? (
        <div className="flex flex-col gap-3">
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
                  onClick={() => onToggleMute(inspection.hostname, !inspection.toolbarBlocked)}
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
                      ? resolveSiteDisplayName(t, inspection.matchedSite.id)
                      : t("clipper.sitesInspectorGenericEngine")}
                  </span>
                </div>
              </div>

              <div className="flex flex-col justify-between gap-1 rounded-lg border border-border/75 bg-background/70 px-3 py-2">
                <span className="text-[10.5px] font-medium text-muted-foreground">
                  {t("clipper.sitesInspectorTemplateLabel")}
                </span>
                <span className="truncate text-xs font-semibold text-foreground">
                  {templateLabel}
                </span>
              </div>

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
      ) : (
        <p
          className="text-xs text-[var(--destructive-text)]"
          data-testid="sites-inspector-invalid-url"
        >
          {t("clipper.sitesInspectorInvalidUrl")}
        </p>
      )}
    </Card>
  );
}
