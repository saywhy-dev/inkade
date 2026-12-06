import { type PublicSite } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge, Button } from "@inkade/ui";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { RssIcon } from "@solar-icons/react/linear/rss";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getApiBaseUrl } from "../../lib/api.ts";
import { downloadBinaryFile } from "../../lib/download.ts";

export function buildGardenPublicUrl(slug: string): string {
  if (typeof window !== "undefined") {
    return `${window.location.origin}/site/${encodeURIComponent(slug)}`;
  }
  return `/site/${encodeURIComponent(slug)}`;
}

export function buildGardenRssUrl(slug: string): string {
  const base = getApiBaseUrl();
  const path = `/site/${encodeURIComponent(slug)}/feed.xml`;
  return base ? `${base}${path}` : path;
}

export function DigitalGardenStatusBanner({
  site,
}: {
  readonly site: PublicSite;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [exportingZip, setExportingZip] = useState(false);

  const handleCopyText = async (
    value: string,
    toastKey: "garden.copiedUrlToast" | "garden.copiedRssToast",
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      inkadeNotifier.success(t(toastKey));
    } catch (err) {
      inkadeNotifier.error(t("common.errorTitle"), err);
    }
  };

  const handleExportZip = async () => {
    setExportingZip(true);
    try {
      const bytes = await client.publicSites.exportZip(site.id);
      downloadBinaryFile(bytes, `${site.slug}-garden.zip`, "application/zip");
      inkadeNotifier.success(t("garden.exportedToast"));
    } catch (err) {
      inkadeNotifier.error(t("garden.exportFailedToast"), err);
    } finally {
      setExportingZip(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
      <div className="flex items-center gap-2 text-xs">
        <Badge size="sm" variant={site.enabled ? "default" : "outline"}>
          {site.enabled ? t("garden.statusLive") : t("garden.statusPaused")}
        </Badge>
        <span className="font-mono text-muted-foreground">{`/site/${site.slug}`}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          onClick={() => void handleCopyText(buildGardenPublicUrl(site.slug), "garden.copiedUrlToast")}
          size="xs"
          type="button"
          variant="outline"
        >
          <LinkMinimalistic2Icon />
          <span>{t("garden.copyUrlButton")}</span>
        </Button>
        {site.enableRss ? (
          <Button
            onClick={() => void handleCopyText(buildGardenRssUrl(site.slug), "garden.copiedRssToast")}
            size="xs"
            type="button"
            variant="outline"
          >
            <RssIcon />
            <span>{t("garden.copyRssButton")}</span>
          </Button>
        ) : null}
        <Button
          loading={exportingZip}
          onClick={() => void handleExportZip()}
          size="xs"
          type="button"
          variant="secondary"
        >
          <DownloadIcon />
          <span>{t("garden.exportZipButton")}</span>
        </Button>
        <Button
          onClick={() => window.open(buildGardenPublicUrl(site.slug), "_blank", "noopener,noreferrer")}
          size="xs"
          type="button"
          variant="ghost"
        >
          <SquareTopDownIcon />
          <span>{t("garden.openPublicButton")}</span>
        </Button>
      </div>
    </div>
  );
}
