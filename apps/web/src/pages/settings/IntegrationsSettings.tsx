import { CONNECT_HOST_KINDS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  SettingsDisclosure,
  SettingsSectionHeader,
} from "@inkade/ui";
import { ArrowRightIcon } from "@inkade/ui/icons";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import type { SettingsSectionId } from "./types.ts";

const BRIDGE_DIAGNOSTICS_SETTING_IDS = ["integrations-bridge-diagnostics"] as const;
const CONTEXT_PACKS_SETTING_IDS = ["integrations-context-packs"] as const;

export interface IntegrationsSettingsProps {
  readonly onNavigateSection?: ((section: SettingsSectionId) => void) | undefined;
}

export function IntegrationsSettings({
  onNavigateSection,
}: IntegrationsSettingsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const s = useConnectAiWorkspaceState();
  const [diagOpen, setDiagOpen] = useState(
    highlightedSettingId === "integrations-bridge-diagnostics",
  );
  const [packsOpen, setPacksOpen] = useState(
    highlightedSettingId === "integrations-context-packs",
  );
  const [hasUnconfirmedSecret, setHasUnconfirmedSecret] = useState(false);
  const [pendingLeaveSection, setPendingLeaveSection] = useState<SettingsSectionId | null>(null);
  const bypassLeaveBlockRef = useRef(false);
  const expandBridgeDiagnostics = useCallback(() => setDiagOpen(true), []);
  const expandContextPacks = useCallback(() => setPacksOpen(true), []);

  useSettingsDisclosureAutoExpand(BRIDGE_DIAGNOSTICS_SETTING_IDS, expandBridgeDiagnostics);
  useSettingsDisclosureAutoExpand(CONTEXT_PACKS_SETTING_IDS, expandContextPacks);

  useEffect(() => {
    if (hasUnconfirmedSecret) {
      bypassLeaveBlockRef.current = false;
    }
  }, [hasUnconfirmedSecret]);

  const routeBlocker = useBlocker({
    shouldBlockFn: () => !bypassLeaveBlockRef.current && hasUnconfirmedSecret,
    withResolver: true,
    enableBeforeUnload: false,
  });

  const healthyTools = s.statusQuery.data?.ok ? s.statusQuery.data.totalTools : null;
  const hasActiveConnections = s.activeTokens.length > 0;

  const openTokensScope = (): void => {
    if (onNavigateSection) {
      if (hasUnconfirmedSecret) {
        setPendingLeaveSection("tokens-scope");
        return;
      }
      onNavigateSection("tokens-scope");
      return;
    }
    void navigate({ to: "/settings/$section", params: { section: "tokens-scope" } });
  };

  const leaveDialogOpen = pendingLeaveSection !== null || routeBlocker.status === "blocked";
  const handleCancelLeave = (): void => {
    setPendingLeaveSection(null);
    if (routeBlocker.status === "blocked") {
      routeBlocker.reset();
    }
  };
  const handleConfirmLeave = (): void => {
    const nextSection = pendingLeaveSection;
    bypassLeaveBlockRef.current = true;
    setPendingLeaveSection(null);
    s.setIssuedSecret("");
    s.setManualToken("");
    s.setConfigCopied(false);
    if (nextSection && onNavigateSection) {
      onNavigateSection(nextSection);
      return;
    }
    if (routeBlocker.status === "blocked") {
      routeBlocker.proceed();
    }
  };

  const connectedSection = (
    <div>
      <ConnectedAgentsAndGuardrailsSection
        bridgeSessions={s.bridgeSessions}
        canAdminTokens={s.canAdminTokens}
        onlineBridgeCount={s.onlineBridgeCount}
        spaces={s.spaces}
        verifiedWriteTokenIds={s.verifiedWriteTokenIds}
      />
    </div>
  );

  const presetSection = (
    <div
      className="rounded-[var(--radius-panel)]"
      data-setting-id="integrations-mcp"
      ref={(el) => registry?.registerSettingAnchor("integrations-mcp", el)}
    >
      <TokenPresetSection
        configCopied={s.configCopied}
        hasHandshakeOnline={s.hasHandshakeOnline}
        hasVerifiedWrite={s.hasVerifiedWrite}
        hostKinds={CONNECT_HOST_KINDS.values}
        hostLabelMap={s.hostLabelMap}
        isAdmin={s.canAdminTokens}
        issuedSecret={s.issuedSecret}
        manualToken={s.manualToken}
        onConfigCopied={() => s.setConfigCopied(true)}
        onConfigCopiedChange={s.setConfigCopied}
        onIssuedSecretChange={(secret) => {
          s.setIssuedSecret(secret);
          s.setConfigCopied(false);
        }}
        onManualTokenChange={s.setManualToken}
        onSelectHost={s.setSelectedHost}
        onServerAliasChange={s.setServerAlias}
        onUnconfirmedSecretChange={setHasUnconfirmedSecret}
        selectedHost={s.selectedHost}
        serverAlias={s.serverAlias}
        snippetText={s.snippetText}
        spaces={s.spaces}
      />
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionIntegrationsDesc")}
        title={t("settings.sectionIntegrationsLabel")}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-xs">
        <span className="text-muted-foreground">
          {hasActiveConnections
            ? t("settings.integrationsRevisitHint")
            : t("settings.tokensScopeLinkHint")}
        </span>
        <Button
          data-testid="integrations-open-tokens-scope"
          onClick={openTokensScope}
          size="xs"
          type="button"
          variant="outline"
        >
          <span>{t("settings.openTokensScopeBtn")}</span>
          <ArrowRightIcon className="size-3" />
        </Button>
      </div>

      <div className="flex flex-col gap-6">
        {hasActiveConnections ? (
          <>
            {connectedSection}
            {presetSection}
          </>
        ) : (
          <>
            {presetSection}
            {connectedSection}
          </>
        )}
      </div>

      <div
        className="rounded-[var(--radius-panel)]"
        data-setting-id="integrations-bridge-diagnostics"
        ref={(el) => registry?.registerSettingAnchor("integrations-bridge-diagnostics", el)}
      >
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
          title={t("settings.integrationsDiagnosticsTitle")}
        >
          <BridgeDiagnosticsSection
            baseUrl={s.baseUrl}
            hostLabelMap={s.hostLabelMap}
            selectedHost={s.selectedHost}
          />
        </SettingsDisclosure>
      </div>

      <div
        className="rounded-[var(--radius-panel)]"
        data-setting-id="integrations-context-packs"
        ref={(el) => registry?.registerSettingAnchor("integrations-context-packs", el)}
      >
        <SettingsDisclosure
          description={t("settings.integrationsContextPacksDesc")}
          onOpenChange={setPacksOpen}
          open={packsOpen}
          title={t("settings.integrationsContextPacksTitle")}
        >
          <ContextPackSection
            docs={s.docs}
            isAdmin={s.canManageContextPacks}
            projects={s.projects}
            spaces={s.spaces}
            tasks={s.tasks}
          />
        </SettingsDisclosure>
      </div>
      <ConfirmActionDialog
        confirmLabel={t("settings.discardUnconfirmedSecretConfirm")}
        description={t("settings.discardUnconfirmedSecretDesc")}
        destructive
        onConfirm={handleConfirmLeave}
        onOpenChange={(open) => {
          if (!open) handleCancelLeave();
        }}
        open={leaveDialogOpen}
        testId="integrations-leave-unconfirmed-secret-dialog"
        title={t("settings.discardUnconfirmedSecretTitle")}
      />
    </div>
  );
}
