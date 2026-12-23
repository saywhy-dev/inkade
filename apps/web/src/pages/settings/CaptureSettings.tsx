import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces, useSessionCapabilities } from "@inkade/client-runtime";
import {
  Button,
  InlineCallout,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { CalendarMarkIcon, ExternalLinkIcon, ScissorsIcon } from "@inkade/ui/icons";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useMemo } from "react";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { RssPanel } from "./backup/RssPanel.tsx";
import { WebhookPanel } from "./backup/WebhookPanel.tsx";
import { BackupIngestAudioPanel } from "./BackupIngestAudioPanel.tsx";
import {
  useHighlightedSettingId,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";

export function CaptureSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false });
  const capabilities = useSessionCapabilities();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = useMemo(
    () => (spacesQuery.data ?? []).filter((s) => s.archivedAt === null),
    [spacesQuery.data],
  );
  const setBriefingsDialogOpen = useWorkspaceShellStore((s) => s.setBriefingsDialogOpen);
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const canPairClipper = !capabilities.isOperatorReadOnly;

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionCaptureDesc")}
        title={t("settings.sectionCaptureLabel")}
      />

      <InlineCallout
        actions={
          <Button
            onClick={() => {
              if (router) void router.navigate({ params: { section: "storage-data" }, to: "/settings/$section" });
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <ExternalLinkIcon className="size-3.5" />
            <span>{t("settings.captureBackupMovedLink")}</span>
          </Button>
        }
        testId="capture-backup-moved-note"
        tone="info"
      >
        <span>{`${t("settings.capturePauseKeepsDataNote")} ${t("settings.captureBackupMovedNote")}`}</span>
      </InlineCallout>

      <SettingsGroup
        description={t("settings.captureManualGroupDesc")}
        title={t("settings.captureManualGroupTitle")}
      >
        <div ref={(el) => registry?.registerSettingAnchor("integrations-clipper", el)}>
          <SettingRow
            description={t("clipper.webPairSettingsHint")}
            highlighted={highlightedSettingId === "integrations-clipper"}
            settingId="integrations-clipper"
            title={
              <span className="inline-flex items-center gap-2">
                <ScissorsIcon className="size-4 text-muted-foreground" />
                <span>{t("clipper.extensionTitle")}</span>
              </span>
            }
          >
            <Button
              disabled={!canPairClipper}
              onClick={() => {
                if (router) void router.navigate({ to: "/clipper/pair" });
              }}
              size="sm"
              variant="outline"
            >
              <ScissorsIcon className="size-3.5" />
              <span>{t("clipper.webPairSettingsCta")}</span>
            </Button>
          </SettingRow>
        </div>

        <BackupIngestAudioPanel />
      </SettingsGroup>

      <SettingsGroup
        description={`${t("settings.captureAutoGroupDesc")} ${t("ingestHub.sectionDesc")}`}
        title={`${t("settings.captureAutoGroupTitle")} · ${t("ingestHub.sectionTitle")}`}
      >
        <div ref={(el) => registry?.registerSettingAnchor("integrations-briefings", el)}>
          <SettingRow
            description={t("briefings.integrationsEntryDesc")}
            highlighted={highlightedSettingId === "integrations-briefings"}
            settingId="integrations-briefings"
            title={
              <span className="inline-flex items-center gap-2">
                <CalendarMarkIcon className="size-4 text-muted-foreground" />
                <span>{t("briefings.integrationsEntryTitle")}</span>
              </span>
            }
          >
            <Button onClick={() => setBriefingsDialogOpen(true)} size="sm" variant="outline">
              <CalendarMarkIcon className="size-3.5" />
              <span>{t("briefings.integrationsOpenBtn")}</span>
            </Button>
          </SettingRow>
        </div>

        <RssPanel activeSpaces={activeSpaces} />
        <WebhookPanel />
      </SettingsGroup>
    </div>
  );
}
