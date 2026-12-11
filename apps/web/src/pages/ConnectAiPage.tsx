import { CONNECT_HOST_KINDS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsDisclosure, SettingsSectionHeader } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { BridgeDiagnosticsSection } from "./connect-ai/BridgeDiagnosticsSection.tsx";
import { ContextPackSection } from "./connect-ai/ContextPackSection.tsx";
import { TokenPresetSection } from "./connect-ai/TokenPresetSection.tsx";
import { useConnectAiWorkspaceState } from "./connect-ai/useConnectAiWorkspaceState.ts";

export interface ConnectAiPageProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

export function ConnectAiPage({ embedded = false }: ConnectAiPageProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const s = useConnectAiWorkspaceState();
  const [diagOpen, setDiagOpen] = useState(false);

  const healthyTools = s.statusQuery.data?.ok ? s.statusQuery.data.totalTools : null;

  return (
    <div
      className={
        embedded
          ? "flex w-full flex-col gap-6"
          : "mx-auto flex w-full max-w-[680px] flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8"
      }
    >
      {embedded ? null : (
        <SettingsSectionHeader
          actions={
            healthyTools !== null ? (
              <button
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-border/80 bg-card px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/20 hover:text-foreground"
                onClick={() => setDiagOpen(true)}
                type="button"
              >
                <span aria-hidden="true" className="size-2 rounded-full bg-success" />
                <span>{t("connect.statusHealthy")}</span>
                <span aria-hidden="true" className="text-muted-foreground/45">
                  ·
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {t("connect.endpointSummaryBadge", { tools: healthyTools })}
                </span>
              </button>
            ) : undefined
          }
          description={t("connect.pageSubtitle")}
          title={t("connect.pageTitle")}
        />
      )}

      <TokenPresetSection
        hostKinds={CONNECT_HOST_KINDS}
        hostLabelMap={s.hostLabelMap}
        isAdmin={s.isAdmin}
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

      <ContextPackSection
        docs={s.docs}
        isAdmin={s.isAdmin}
        projects={s.projects}
        spaces={s.spaces}
        tasks={s.tasks}
      />

      <SettingsDisclosure
        description={t("connect.companionDesc")}
        onOpenChange={setDiagOpen}
        open={diagOpen}
        title={t("connect.tabs.bridgeDiagnostics")}
      >
        <BridgeDiagnosticsSection
          baseUrl={s.baseUrl}
          hostLabelMap={s.hostLabelMap}
          selectedHost={s.selectedHost}
        />
      </SettingsDisclosure>
    </div>
  );
}
