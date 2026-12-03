import {
  CONNECT_HOST_KINDS,
  type ConnectHostKind,
  buildHostConnectConfig,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocuments, useInkadeSpaces, useInkadeWhoami } from "@inkade/sdk/react";
import { CopyButton, HostBrandIcon, Input, cn } from "@inkade/ui";
import { CodeSquareIcon } from "@solar-icons/react/linear/code-square";
import { PlugCircleIcon } from "@solar-icons/react/bold-duotone/plug-circle";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import type React from "react";
import { useMemo, useState } from "react";
import { BriefingsPanel } from "../features/inbox/BriefingsPanel.tsx";
import { getApiBaseUrl } from "../lib/api.ts";
import { BridgeDiagnosticsSection } from "./connect-ai/BridgeDiagnosticsSection.tsx";
import { ContextPackSection } from "./connect-ai/ContextPackSection.tsx";
import { TokenPresetSection } from "./connect-ai/TokenPresetSection.tsx";

export function ConnectAiPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const whoamiQuery = useInkadeWhoami();
  const spacesQuery = useInkadeSpaces();
  const docsQuery = useInkadeDocuments({ limit: 300 });

  const spaces = useMemo(
    () => (spacesQuery.data ?? []).filter((s) => !s.archivedAt),
    [spacesQuery.data],
  );
  const docs = useMemo(
    () => (docsQuery.data ?? []).filter((d) => d.trashedAt === null),
    [docsQuery.data],
  );
  const isAdmin = (whoamiQuery.data?.scope.permission ?? "admin") === "admin";

  const [issuedSecret, setIssuedSecret] = useState<string>("");
  const [manualToken, setManualToken] = useState<string>("");
  const [selectedHost, setSelectedHost] = useState<ConnectHostKind>("claude_code");
  const [serverAlias, setServerAlias] = useState("inkade");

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
    () =>
      buildHostConnectConfig({
        host: selectedHost,
        baseUrl,
        token: activeTokenValue,
        serverName: serverAlias,
      }),
    [activeTokenValue, baseUrl, selectedHost, serverAlias],
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <PlugCircleIcon className="size-4.5 text-primary" />
          <h1 className="font-heading text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            {t("connect.pageTitle")}
          </h1>
        </div>
        <p className="text-xs text-muted-foreground">{t("connect.pageSubtitle")}</p>
        <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-1.5 text-xs text-foreground">
          <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <span>{t("connect.quietAutonomyBanner")}</span>
        </div>
      </header>

      <TokenPresetSection
        isAdmin={isAdmin}
        issuedSecret={issuedSecret}
        manualToken={manualToken}
        onIssuedSecretChange={setIssuedSecret}
        onManualTokenChange={setManualToken}
        spaces={spaces}
      />

      <section className="flex flex-col gap-1.5 rounded-xl border bg-card p-2 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <CodeSquareIcon className="size-4 text-muted-foreground" />
              <span>{t("connect.step2Title")}</span>
            </h2>
            <p className="text-xs text-muted-foreground">{t("connect.step2Desc")}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("connect.serverNameLabel")}</span>
            <Input
              aria-label={t("connect.serverNameLabel")}
              className="w-32"
              onChange={(e) => setServerAlias(e.target.value)}
              size="sm"
              value={serverAlias}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {CONNECT_HOST_KINDS.map((host) => (
            <button
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-medium transition-colors duration-[var(--duration-micro)]",
                selectedHost === host
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
              key={host}
              onClick={() => setSelectedHost(host)}
              type="button"
            >
              <HostBrandIcon
                className="size-3.5 shrink-0"
                kind={host}
                variant={selectedHost === host ? "mono" : "color"}
              />
              <span>{hostLabelMap[host]}</span>
            </button>
          ))}
        </div>

        <div className="overflow-hidden rounded-lg border bg-muted/40">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-1">
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
              <HostBrandIcon className="size-3.5 shrink-0" kind={selectedHost} variant="color" />
              <span>{hostLabelMap[selectedHost]}</span>
            </span>
            <CopyButton
              copiedLabel={t("connect.copiedConfigToast", {
                host: hostLabelMap[selectedHost],
              })}
              label={t("connect.copyConfigBtn")}
              showLabel
              size="xs"
              value={snippetText}
              variant="outline"
            />
          </div>
          <pre className="w-full overflow-x-auto whitespace-pre-wrap break-words px-3 py-1.5 font-mono text-[11px] leading-snug text-foreground">
            {snippetText}
          </pre>
        </div>
      </section>

      <BridgeDiagnosticsSection
        baseUrl={baseUrl}
        hostLabelMap={hostLabelMap}
        selectedHost={selectedHost}
      />

      <ContextPackSection docs={docs} isAdmin={isAdmin} spaces={spaces} />

      <BriefingsPanel />
    </div>
  );
}
