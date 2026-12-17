import { CONNECT_HOST_KINDS, formatHostDisplayName } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
  cn,
} from "@inkade/ui";
import { CalendarMarkIcon, RefreshIcon, ScissorsIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useState } from "react";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { BridgeDiagnosticsSection } from "../connect-ai/BridgeDiagnosticsSection.tsx";
import { ContextPackSection } from "../connect-ai/ContextPackSection.tsx";
import { TokenPresetSection } from "../connect-ai/TokenPresetSection.tsx";
import { useConnectAiWorkspaceState } from "../connect-ai/useConnectAiWorkspaceState.ts";
import { BackupIngestTab } from "./BackupIngestTab.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";

const BRIDGE_DIAGNOSTICS_SETTING_IDS = ["integrations-bridge-diagnostics"] as const;

function ClipperAndBridgeGroup({
  highlightedSettingId,
  onlineBridgeCount,
  bridgeSessionsCount,
  healthyTools,
  onlineHostsSummary,
  isFetchingSessions,
  onRegisterClipperAnchor,
  onPairClipper,
  onRefreshSessions,
}: {
  readonly highlightedSettingId: string | null;
  readonly onlineBridgeCount: number;
  readonly bridgeSessionsCount: number;
  readonly healthyTools: number | null;
  readonly onlineHostsSummary: string;
  readonly isFetchingSessions: boolean;
  readonly onRegisterClipperAnchor: (el: HTMLElement | null) => void;
  readonly onPairClipper: () => void;
  readonly onRefreshSessions: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsGroup
      description={t("settings.itemsClipperDesc")}
      title={t("settings.itemsClipperTitle")}
    >
      <div ref={onRegisterClipperAnchor}>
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
          <Button onClick={onPairClipper} size="sm" variant="outline">
            <ScissorsIcon className="size-3.5" />
            <span>{t("clipper.webPairSettingsCta")}</span>
          </Button>
        </SettingRow>
      </div>

      <SettingRow
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={onlineBridgeCount > 0 ? "success" : "secondary"}>
              <span
                aria-hidden="true"
                className={cn(
                  "mr-1 size-1.5 rounded-full",
                  onlineBridgeCount > 0 ? "bg-success" : "bg-muted-foreground/45",
                )}
              />
              {t("connect.bridgeSessionsCount", {
                online: onlineBridgeCount,
                total: bridgeSessionsCount,
              })}
            </Badge>
            {healthyTools !== null ? (
              <Badge size="sm" variant="outline">
                {t("connect.statusHealthy")} · {t("connect.endpointSummaryBadge", { tools: healthyTools })}
              </Badge>
            ) : null}
          </div>
        }
        description={onlineBridgeCount > 0 ? onlineHostsSummary : t("connect.bridgeSessionsEmpty")}
        title={t("connect.bridgeSessionsTitle")}
      >
        <Button
          loading={isFetchingSessions}
          onClick={onRefreshSessions}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshIcon className="size-3.5" />
          <span>{t("connect.refreshSessionsBtn")}</span>
        </Button>
      </SettingRow>
    </SettingsGroup>
  );
}

export function IntegrationsSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const setBriefingsDialogOpen = useWorkspaceShellStore((s) => s.setBriefingsDialogOpen);
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const s = useConnectAiWorkspaceState();
  const [diagOpen, setDiagOpen] = useState(
    highlightedSettingId === "integrations-bridge-diagnostics",
  );
  const expandBridgeDiagnostics = useCallback(() => setDiagOpen(true), []);

  useSettingsDisclosureAutoExpand(BRIDGE_DIAGNOSTICS_SETTING_IDS, expandBridgeDiagnostics);

  const onlineHostsSummary = s.bridgeSessions
    .filter((session) => session.status === "online")
    .map((session) => formatHostDisplayName(session.harnessName))
    .join(" · ");
  const healthyTools = s.statusQuery.data?.ok ? s.statusQuery.data.totalTools : null;

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionIntegrationsDesc")}
        title={t("settings.sectionIntegrationsLabel")}
      />

      <div
        className="rounded-[var(--radius-panel)]"
        data-setting-id="integrations-mcp"
        ref={(el) => registry?.registerSettingAnchor("integrations-mcp", el)}
      >
        <TokenPresetSection
          hostKinds={CONNECT_HOST_KINDS}
          hostLabelMap={s.hostLabelMap}
          isAdmin={s.canAdminTokens}
          issuedSecret={s.issuedSecret}
          manualToken={s.manualToken}
          onIssuedSecretChange={s.setIssuedSecret}
          onManualTokenChange={s.setManualToken}
          onSelectHost={s.setSelectedHost}
          onServerAliasChange={s.setServerAlias}
          selectedHost={s.selectedHost}
          serverAlias={s.serverAlias}
          snippetText={s.snippetText}
          spaces={s.spaces}
        />
      </div>

      <ClipperAndBridgeGroup
        bridgeSessionsCount={s.bridgeSessions.length}
        healthyTools={healthyTools}
        highlightedSettingId={highlightedSettingId}
        isFetchingSessions={s.bridgeSessionsQuery.isFetching}
        onPairClipper={() => void navigate({ to: "/clipper/pair" })}
        onRefreshSessions={() => void s.bridgeSessionsQuery.refetch()}
        onRegisterClipperAnchor={(el) => registry?.registerSettingAnchor("integrations-clipper", el)}
        onlineBridgeCount={s.onlineBridgeCount}
        onlineHostsSummary={onlineHostsSummary}
      />

      <SettingsDisclosure
        description={t("connect.companionDesc")}
        onOpenChange={setDiagOpen}
        open={diagOpen}
        settingId="integrations-bridge-diagnostics"
        title={t("connect.tabs.bridgeDiagnostics")}
      >
        <BridgeDiagnosticsSection
          baseUrl={s.baseUrl}
          hostLabelMap={s.hostLabelMap}
          selectedHost={s.selectedHost}
        />
      </SettingsDisclosure>

      <ContextPackSection
        docs={s.docs}
        isAdmin={s.canManageContextPacks}
        projects={s.projects}
        spaces={s.spaces}
        tasks={s.tasks}
      />

      <SettingsGroup title={t("briefings.integrationsEntryTitle")}>
        <SettingRow
          description={t("briefings.integrationsEntryDesc")}
          title={t("briefings.integrationsEntryTitle")}
        >
          <Button onClick={() => setBriefingsDialogOpen(true)} size="sm" variant="outline">
            <CalendarMarkIcon className="size-3.5" />
            <span>{t("briefings.integrationsOpenBtn")}</span>
          </Button>
        </SettingRow>
      </SettingsGroup>

      <BackupIngestTab activeSpaces={s.spaces} />
    </div>
  );
}
