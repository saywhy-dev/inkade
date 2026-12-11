import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/sdk/react";
import { Button, SettingsSectionHeader } from "@inkade/ui";
import { ScissorsIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { ConnectAiPage } from "../ConnectAiPage.tsx";
import { BackupIngestTab } from "./BackupIngestTab.tsx";

export function IntegrationsSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionIntegrationsDesc")}
        title={t("settings.sectionIntegrationsLabel")}
      />

      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:px-5"
        data-setting-id="integrations-clipper"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
            <ScissorsIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium text-foreground">{t("clipper.extensionTitle")}</span>
            <span className="text-xs text-muted-foreground">{t("clipper.webPairSettingsHint")}</span>
          </div>
        </div>
        <Button onClick={() => void navigate({ to: "/clipper/pair" })} size="sm" variant="outline">
          <ScissorsIcon className="size-3.5" />
          <span>{t("clipper.webPairSettingsCta")}</span>
        </Button>
      </div>

      <div className="rounded-xl" data-setting-id="integrations-mcp">
        <ConnectAiPage embedded />
      </div>

      <BackupIngestTab activeSpaces={activeSpaces} />
    </div>
  );
}
