import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { RssPanel } from "./backup/RssPanel.tsx";
import { WebhookPanel } from "./backup/WebhookPanel.tsx";
import { BackupIngestAudioPanel } from "./BackupIngestAudioPanel.tsx";

export interface BackupIngestTabProps {
  readonly activeSpaces: readonly Space[];
}

export function BackupIngestTab({ activeSpaces }: BackupIngestTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [ingestTab, setIngestTab] = useState<"rss" | "webhooks" | "audio">("rss");

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-foreground">{t("ingestHub.sectionTitle")}</h3>
          <p className="text-xs text-muted-foreground">{t("ingestHub.sectionDesc")}</p>
        </div>
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => setIngestTab("rss")} pressed={ingestTab === "rss"}>
            {t("ingestHub.tabRss")}
          </SegmentedControlItem>
          <SegmentedControlItem
            onClick={() => setIngestTab("webhooks")}
            pressed={ingestTab === "webhooks"}
          >
            {t("ingestHub.tabWebhooks")}
          </SegmentedControlItem>
          <SegmentedControlItem onClick={() => setIngestTab("audio")} pressed={ingestTab === "audio"}>
            {t("ingestHub.tabAudio")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      {ingestTab === "rss" && <RssPanel activeSpaces={activeSpaces} />}
      {ingestTab === "webhooks" && <WebhookPanel />}
      {ingestTab === "audio" && <BackupIngestAudioPanel />}
    </section>
  );
}
