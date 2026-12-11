import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsGroup } from "@inkade/ui";
import type React from "react";
import { RssPanel } from "./backup/RssPanel.tsx";
import { WebhookPanel } from "./backup/WebhookPanel.tsx";
import { BackupIngestAudioPanel } from "./BackupIngestAudioPanel.tsx";

export interface BackupIngestTabProps {
  readonly activeSpaces: readonly Space[];
}

export function BackupIngestTab({ activeSpaces }: BackupIngestTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <SettingsGroup
      description={t("ingestHub.sectionDesc")}
      title={t("ingestHub.sectionTitle")}
    >
      <RssPanel activeSpaces={activeSpaces} />
      <WebhookPanel />
      <BackupIngestAudioPanel />
    </SettingsGroup>
  );
}
