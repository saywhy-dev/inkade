import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { RssPanel } from "./backup/RssPanel.tsx";
import { WebhookPanel } from "./backup/WebhookPanel.tsx";
import { BackupIngestAudioPanel } from "./BackupIngestAudioPanel.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export interface BackupIngestTabProps {
  readonly activeSpaces: readonly Space[];
}

type IngestTabId = "rss" | "webhooks" | "audio";

const TAB_BY_SETTING_ID: Readonly<Record<string, IngestTabId>> = {
  "integrations-audio": "audio",
  "integrations-rss": "rss",
  "integrations-webhook": "webhooks",
};

export function BackupIngestTab({ activeSpaces }: BackupIngestTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [ingestTab, setIngestTab] = useState<IngestTabId>("rss");
  // A search hit for a specific ingest source opens that source's tab before scrolling to it.
  const forcedTab = highlightedSettingId ? TAB_BY_SETTING_ID[highlightedSettingId] : undefined;
  const activeTab = forcedTab ?? ingestTab;

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-foreground">{t("ingestHub.sectionTitle")}</h3>
          <p className="text-xs text-muted-foreground">{t("ingestHub.sectionDesc")}</p>
        </div>
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => setIngestTab("rss")} pressed={activeTab === "rss"}>
            {t("ingestHub.tabRss")}
          </SegmentedControlItem>
          <SegmentedControlItem
            onClick={() => setIngestTab("webhooks")}
            pressed={activeTab === "webhooks"}
          >
            {t("ingestHub.tabWebhooks")}
          </SegmentedControlItem>
          <SegmentedControlItem onClick={() => setIngestTab("audio")} pressed={activeTab === "audio"}>
            {t("ingestHub.tabAudio")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      <div data-setting-id="integrations-rss">
        {activeTab === "rss" && <RssPanel activeSpaces={activeSpaces} />}
      </div>
      <div data-setting-id="integrations-webhook">
        {activeTab === "webhooks" && <WebhookPanel />}
      </div>
      <div data-setting-id="integrations-audio">
        {activeTab === "audio" && <BackupIngestAudioPanel />}
      </div>
    </section>
  );
}
