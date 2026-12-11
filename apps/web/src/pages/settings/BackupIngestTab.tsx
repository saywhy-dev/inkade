import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { useEffect, useState } from "react";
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
  const forcedTab = highlightedSettingId ? TAB_BY_SETTING_ID[highlightedSettingId] : undefined;

  useEffect(() => {
    if (forcedTab) setIngestTab(forcedTab);
  }, [forcedTab]);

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

      {activeTab === "rss" ? (
        <div className="-m-2 rounded-lg p-2" data-setting-id="integrations-rss">
          <RssPanel activeSpaces={activeSpaces} />
        </div>
      ) : null}
      {activeTab === "webhooks" ? (
        <div className="-m-2 rounded-lg p-2" data-setting-id="integrations-webhook">
          <WebhookPanel />
        </div>
      ) : null}
      {activeTab === "audio" ? (
        <div className="-m-2 rounded-lg p-2" data-setting-id="integrations-audio">
          <BackupIngestAudioPanel />
        </div>
      ) : null}
    </section>
  );
}
