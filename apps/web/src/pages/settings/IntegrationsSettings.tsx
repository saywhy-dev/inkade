import { CONNECT_HOST_KINDS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  SettingsDisclosure,
  SettingsSectionHeader,
} from "@inkade/ui";
import type React from "react";
import { useCallback, useState } from "react";
import { BridgeDiagnosticsSection } from "../connect-ai/BridgeDiagnosticsSection.tsx";
import { ConnectedAgentsAndGuardrailsSection } from "../connect-ai/ConnectedAgentsAndGuardrailsSection.tsx";
import { ContextPackSection } from "../connect-ai/ContextPackSection.tsx";
import { TokenPresetSection } from "../connect-ai/TokenPresetSection.tsx";
import { useConnectAiWorkspaceState } from "../connect-ai/useConnectAiWorkspaceState.ts";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";

const BRIDGE_DIAGNOSTICS_SETTING_IDS = ["integrations-bridge-diagnostics"] as const;

export function IntegrationsSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const s = useConnectAiWorkspaceState();
  const [diagOpen, setDiagOpen] = useState(
    highlightedSettingId === "integrations-bridge-diagnostics",
  );
  const expandBridgeDiagnostics = useCallback(() => setDiagOpen(true), []);

  useSettingsDisclosureAutoExpand(BRIDGE_DIAGNOSTICS_SETTING_IDS, expandBridgeDiagnostics);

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
          hostKinds={CONNECT_HOST_KINDS.values}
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

      <ConnectedAgentsAndGuardrailsSection
        bridgeSessions={s.bridgeSessions}
        canAdminTokens={s.canAdminTokens}
        onlineBridgeCount={s.onlineBridgeCount}
        spaces={s.spaces}
      />

      <SettingsDisclosure
        badge={
          healthyTools !== null ? (
            <Badge size="sm" variant="outline">
              {t("connect.statusHealthy")} · {t("connect.endpointSummaryBadge", { tools: healthyTools })}
            </Badge>
          ) : undefined
        }
        description={t("settings.integrationsDiagnosticsDesc")}
        onOpenChange={setDiagOpen}
        open={diagOpen}
        settingId="integrations-bridge-diagnostics"
        title={t("settings.integrationsDiagnosticsTitle")}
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
    </div>
  );
}
