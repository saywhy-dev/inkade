import {
  BRIDGE_SESSION_STATUSES,
  buildHostConnectConfig,
  type ConnectHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBridgeSessions,
  useInkadeConnectStatus,
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeTasks,
  useSessionCapabilities,
} from "@inkade/sdk/react";
import { useMemo, useState } from "react";
import { useActiveWorkspaceDocuments } from "../../components/shell/workspace-documents.ts";
import { getApiBaseUrl } from "../../lib/api.ts";

export function useConnectAiWorkspaceState() {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const spacesQuery = useInkadeSpaces();
  const projectsQuery = useInkadeProjects({});
  const tasksQuery = useInkadeTasks({ limit: 50 });
  const statusQuery = useInkadeConnectStatus();
  const bridgeSessionsQuery = useInkadeBridgeSessions({ includeOffline: true });
  const { activeDocs: docs } = useActiveWorkspaceDocuments();

  const spaces = useMemo(
    () => (spacesQuery.data ?? []).filter((s) => !s.archivedAt),
    [spacesQuery.data],
  );
  const projects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => !p.archivedAt),
    [projectsQuery.data],
  );
  const tasks = useMemo(
    () => (tasksQuery.data ?? []).filter((t) => !t.trashedAt),
    [tasksQuery.data],
  );
  const canAdminTokens = capabilities.canAdminTokens;
  const canManageContextPacks = capabilities.isUnrestrictedAdmin;
  const isAdmin = canAdminTokens;
  const bridgeSessions = useMemo(
    () => bridgeSessionsQuery.data ?? [],
    [bridgeSessionsQuery.data],
  );
  const onlineBridgeCount = useMemo(
    () => bridgeSessions.filter((s) => s.status === BRIDGE_SESSION_STATUSES.byKey.Online).length,
    [bridgeSessions],
  );

  const [issuedSecret, setIssuedSecret] = useState("");
  const [manualToken, setManualToken] = useState("");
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

  return {
    baseUrl,
    bridgeSessions,
    bridgeSessionsQuery,
    canAdminTokens,
    canManageContextPacks,
    capabilities,
    docs,
    hostLabelMap,
    isAdmin,
    issuedSecret,
    manualToken,
    onlineBridgeCount,
    projects,
    selectedHost,
    serverAlias,
    setIssuedSecret,
    setManualToken,
    setSelectedHost,
    setServerAlias,
    snippetText,
    spaces,
    statusQuery,
    tasks,
  };
}
