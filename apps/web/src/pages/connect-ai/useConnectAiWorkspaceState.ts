import {
  BRIDGE_SESSION_STATUSES,
  buildHostConnectConfig,
  type ConnectHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeAuditBatches,
  useInkadeBridgeSessions,
  useInkadeConnectStatus,
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeTasks,
  useInkadeTokens,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { useMemo, useState } from "react";
import { useActiveWorkspaceDocuments } from "../../components/shell/workspace-documents.ts";
import { getApiBaseUrl } from "../../lib/api.ts";
import {
  AUDIT_BATCH_VERIFICATION_LIMIT,
  DEFAULT_CONNECT_SERVER_ALIAS,
} from "./connect-ai-constants.ts";

export function useConnectAiWorkspaceState() {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const spacesQuery = useInkadeSpaces();
  const projectsQuery = useInkadeProjects({});
  const tasksQuery = useInkadeTasks({ limit: 50 });
  const statusQuery = useInkadeConnectStatus();
  const bridgeSessionsQuery = useInkadeBridgeSessions({ includeOffline: true });
  const tokensQuery = useInkadeTokens();
  const auditBatchesQuery = useInkadeAuditBatches(AUDIT_BATCH_VERIFICATION_LIMIT);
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
  const activeTokens = useMemo(
    () => (tokensQuery.data ? tokensQuery.data.filter((tok) => tok.revokedAt === null) : []),
    [tokensQuery.data],
  );
  const hasHandshakeOnline = onlineBridgeCount > 0;
  const verifiedWriteTokenIds = useMemo(() => {
    const activeSet = new Set(activeTokens.map((tok) => tok.id));
    const verified = new Set<string>();
    const batches = auditBatchesQuery.data;
    if (!batches) return verified;
    for (const batch of batches) {
      if (batch.tokenId && activeSet.has(batch.tokenId) && batch.mutationCount > 0) {
        verified.add(batch.tokenId);
      }
    }
    return verified;
  }, [activeTokens, auditBatchesQuery.data]);
  const hasVerifiedWrite = verifiedWriteTokenIds.size > 0;

  const [issuedSecret, setIssuedSecret] = useState("");
  const [configCopied, setConfigCopied] = useState(false);
  const [manualToken, setManualToken] = useState("");
  const [selectedHost, setSelectedHost] = useState<ConnectHostKind>("claude_code");
  const [serverAlias, setServerAlias] = useState(DEFAULT_CONNECT_SERVER_ALIAS);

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
    activeTokens,
    baseUrl,
    bridgeSessions,
    bridgeSessionsQuery,
    canAdminTokens,
    canManageContextPacks,
    capabilities,
    configCopied,
    docs,
    hasHandshakeOnline,
    hasVerifiedWrite,
    hostLabelMap,
    isAdmin,
    issuedSecret,
    manualToken,
    onlineBridgeCount,
    projects,
    selectedHost,
    serverAlias,
    setConfigCopied,
    setIssuedSecret,
    setManualToken,
    setSelectedHost,
    setServerAlias,
    snippetText,
    spaces,
    statusQuery,
    tasks,
    verifiedWriteTokenIds,
  };
}
