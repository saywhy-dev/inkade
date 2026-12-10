import {
  CONNECT_HOST_KINDS,
  type ConnectHostKind,
  buildHostConnectConfig,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBridgeSessions,
  useInkadeConnectStatus,
  useInkadeContextPacks,
  useInkadeSpaces,
  useInkadeWhoami,
} from "@inkade/sdk/react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@inkade/ui";
import { PlugIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useActiveWorkspaceDocuments } from "../components/shell/workspace-documents.ts";
import { getApiBaseUrl } from "../lib/api.ts";
import { BridgeDiagnosticsSection } from "./connect-ai/BridgeDiagnosticsSection.tsx";
import { ContextPackSection } from "./connect-ai/ContextPackSection.tsx";
import { TokenPresetSection } from "./connect-ai/TokenPresetSection.tsx";

type ConnectTabId = "connect" | "packs" | "diagnostics";

function readInitialConnectTab(): ConnectTabId {
  if (typeof window === "undefined") return "connect";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "packs" || raw === "diagnostics" || raw === "connect") return raw;
  return "connect";
}

function ConnectAiHeader({
  healthyTools,
  onOpenDiagnostics,
}: {
  readonly healthyTools: number | null;
  readonly onOpenDiagnostics: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <header className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <PlugIcon className="size-5 text-primary" duotone />
          <h1 className="font-heading text-xl font-semibold tracking-tight text-foreground">
            {t("connect.pageTitle")}
          </h1>
        </div>

        {healthyTools !== null ? (
          <button
            className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-border/80 bg-card px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/20 hover:text-foreground"
            onClick={onOpenDiagnostics}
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
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">{t("connect.pageSubtitle")}</p>
    </header>
  );
}

export interface ConnectAiPageProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

function ConnectAiTabStrip({
  packsCount,
  onlineBridgeCount,
}: {
  readonly packsCount: number;
  readonly onlineBridgeCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="border-b border-border/70">
      <TabsList className="gap-6" size="sm" variant="underline">
        <TabsTab className="px-0.5 pb-2.5 text-sm font-medium" data-connect-tab="connect" value="connect">
          {t("connect.tabs.quickConnect")}
        </TabsTab>
        <TabsTab className="gap-1.5 px-0.5 pb-2.5 text-sm font-medium" data-connect-tab="packs" value="packs">
          <span>{t("connect.tabs.contextPacks")}</span>
          {packsCount > 0 ? (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">{packsCount}</span>
          ) : null}
        </TabsTab>
        <TabsTab
          className="gap-1.5 px-0.5 pb-2.5 text-sm font-medium"
          data-connect-tab="diagnostics"
          value="diagnostics"
        >
          <span>{t("connect.tabs.bridgeDiagnostics")}</span>
          {onlineBridgeCount > 0 ? <span aria-hidden="true" className="size-1.5 rounded-full bg-success" /> : null}
        </TabsTab>
      </TabsList>
    </div>
  );
}

export function ConnectAiPage({ embedded = false }: ConnectAiPageProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const whoamiQuery = useInkadeWhoami();
  const spacesQuery = useInkadeSpaces();
  const statusQuery = useInkadeConnectStatus();
  const packsQuery = useInkadeContextPacks();
  const bridgeSessionsQuery = useInkadeBridgeSessions({ includeOffline: true });
  const { activeDocs: docs } = useActiveWorkspaceDocuments();

  const spaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => !s.archivedAt), [spacesQuery.data]);
  const isAdmin = (whoamiQuery.data?.scope.permission ?? "admin") === "admin";
  const packsCount = packsQuery.data?.length ?? 0;
  const onlineBridgeCount = useMemo(
    () => (bridgeSessionsQuery.data ?? []).filter((s) => s.status === "online").length,
    [bridgeSessionsQuery.data],
  );

  const [activeTab, setActiveTabState] = useState<ConnectTabId>(readInitialConnectTab);
  const [issuedSecret, setIssuedSecret] = useState<string>("");
  const [manualToken, setManualToken] = useState<string>("");
  const [selectedHost, setSelectedHost] = useState<ConnectHostKind>("claude_code");
  const [serverAlias, setServerAlias] = useState("inkade");

  const setActiveTab = useCallback((next: ConnectTabId) => {
    setActiveTabState(next);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (next === "connect") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const hostLabelMap: Readonly<Record<ConnectHostKind, string>> = useMemo(
    () => ({
      claude_code: t("connect.hosts.claude_code"),
      cursor: t("connect.hosts.cursor"),
      codex: t("connect.hosts.codex"),
      antigravity: t("connect.hosts.antigravity"),
      copilot: t("connect.hosts.copilot"),
      opencode: t("connect.hosts.opencode"),
      pi: t("connect.hosts.pi"),
      bb_paseo: t("connect.hosts.bb_paseo"),
      http_url: t("connect.hosts.http_url"),
    }),
    [t],
  );

  const activeTokenValue = (manualToken || issuedSecret).trim();
  const baseUrl = useMemo(() => getApiBaseUrl(), []);
  const snippetText = useMemo(
    () => buildHostConnectConfig({ host: selectedHost, baseUrl, token: activeTokenValue, serverName: serverAlias }),
    [activeTokenValue, baseUrl, selectedHost, serverAlias],
  );

  return (
    <div
      className={
        embedded
          ? "flex w-full flex-col gap-6"
          : "mx-auto flex w-full max-w-5xl flex-col gap-6 px-5 py-7 sm:px-6"
      }
    >
      {embedded ? null : (
        <ConnectAiHeader
          healthyTools={statusQuery.data?.ok ? statusQuery.data.totalTools : null}
          onOpenDiagnostics={() => setActiveTab("diagnostics")}
        />
      )}

      <Tabs
        className="flex flex-col gap-6"
        onValueChange={(value) => {
          if (value === "connect" || value === "packs" || value === "diagnostics") setActiveTab(value);
        }}
        value={activeTab}
      >
        <ConnectAiTabStrip onlineBridgeCount={onlineBridgeCount} packsCount={packsCount} />

        <TabsPanel value="connect">
          <TokenPresetSection
            hostKinds={CONNECT_HOST_KINDS}
            hostLabelMap={hostLabelMap}
            isAdmin={isAdmin}
            issuedSecret={issuedSecret}
            manualToken={manualToken}
            onIssuedSecretChange={setIssuedSecret}
            onManualTokenChange={setManualToken}
            onSelectHost={setSelectedHost}
            onServerAliasChange={setServerAlias}
            selectedHost={selectedHost}
            serverAlias={serverAlias}
            snippetText={snippetText}
            spaces={spaces}
          />
        </TabsPanel>

        <TabsPanel value="packs">
          <ContextPackSection docs={docs} isAdmin={isAdmin} spaces={spaces} />
        </TabsPanel>

        <TabsPanel value="diagnostics">
          <BridgeDiagnosticsSection baseUrl={baseUrl} hostLabelMap={hostLabelMap} selectedHost={selectedHost} />
        </TabsPanel>
      </Tabs>
    </div>
  );
}
