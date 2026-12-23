import { useInkadeTranslation } from "@inkade/i18n";
import { TagChipsInput } from "@inkade/ui/composites";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  ShieldCheckIcon,
  SiteBrandTile,
} from "@inkade/ui/icons";
import { Badge, Button, Card, cn, GridDisclosure, Switch, Textarea } from "@inkade/ui/primitives";
import { useState } from "react";
import { findMatchingBlockPatterns } from "../../../shared/hostname-match.ts";
import {
  DNR_PROTECTION_ITEMS,
  RICH_WEB_APP_BLOCK_PRESETS,
} from "../../shared/site-extractor-catalog.ts";
import { parseDomainsText, resolveDnrDisplayName } from "./sites-section-meta.ts";

export interface SitesDnrAndBlocklistCardsProps {
  readonly disabledToolbarDomains: readonly string[];
  readonly customBlockedDomains: readonly string[];
  readonly domainsDraft: string;
  readonly onDomainsDraftChange: (value: string) => void;
  readonly onCommitDomains: (next: readonly string[]) => void;
  readonly onTogglePresetApp: (domain: string, muted: boolean) => void;
  readonly onCustomTagsChange: (nextCustom: string[]) => void;
  readonly onAddAllCommonApps: () => void;
}

export function SitesDnrAndBlocklistCards({
  disabledToolbarDomains,
  customBlockedDomains,
  domainsDraft,
  onDomainsDraftChange,
  onCommitDomains,
  onTogglePresetApp,
  onCustomTagsChange,
  onAddAllCommonApps,
}: SitesDnrAndBlocklistCardsProps) {
  const { t } = useInkadeTranslation();
  const [bulkEditorOpen, setBulkEditorOpen] = useState(false);

  return (
    <>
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
                    {resolveDnrDisplayName(t, item.brand)}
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
          <Button onClick={onAddAllCommonApps} size="xs" type="button" variant="outline">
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
              const muted =
                findMatchingBlockPatterns(app.domain, disabledToolbarDomains).length > 0;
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
                      onCheckedChange={(checked) => onTogglePresetApp(app.domain, checked)}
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
            onChange={onCustomTagsChange}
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
              onBlur={() => onCommitDomains(parseDomainsText(domainsDraft))}
              onChange={(e) => onDomainsDraftChange(e.target.value)}
              placeholder={t("clipper.optionsDisabledDomainsPlaceholder")}
              size="sm"
              value={domainsDraft}
            />
          </GridDisclosure>
        </div>
      </Card>
    </>
  );
}
