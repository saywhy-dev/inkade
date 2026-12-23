import type { AuditDecision, AuditPrincipalKind } from "./types/index.ts";
import { normalizeBaseUrl } from "./url.ts";
import { defineLiteralSet } from "./domain-literals.ts";

export const CONNECT_HOST_KINDS = /*#__PURE__*/ defineLiteralSet([
  "claude_code",
  "cursor",
  "codex",
  "antigravity",
  "copilot",
  "opencode",
  "pi",
  "bb_paseo",
  "http_url",
]);
export type ConnectHostKind = (typeof CONNECT_HOST_KINDS.values)[number];

export interface HostConnectDescriptor {
  readonly harnessName: string;
  readonly formatConfig: (ctx: {
    readonly mcpUrl: string;
    readonly token: string;
    readonly name: string;
  }) => string;
}

const formatMcpServersJson = (entry: Record<string, unknown>, name: string): string =>
  JSON.stringify({ mcpServers: { [name]: entry } }, null, 2);

const formatHttpMcpServerConfig = ({
  mcpUrl,
  token,
  name,
}: {
  readonly mcpUrl: string;
  readonly token: string;
  readonly name: string;
}): string =>
  formatMcpServersJson(
    {
      type: "http",
      url: mcpUrl,
      headers: { Authorization: `Bearer ${token}` },
    },
    name,
  );

export const HOST_CONNECT_REGISTRY: Readonly<Record<ConnectHostKind, HostConnectDescriptor>> = {
  claude_code: {
    harnessName: "claude-code",
    formatConfig: ({ mcpUrl, token, name }) =>
      `claude mcp add --transport http ${name} ${mcpUrl} --header "Authorization: Bearer ${token}"`,
  },
  cursor: {
    harnessName: "cursor",
    formatConfig: ({ mcpUrl, token, name }) =>
      formatMcpServersJson(
        { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } },
        name,
      ),
  },
  codex: {
    harnessName: "codex",
    formatConfig: ({ mcpUrl, token, name }) =>
      [
        `[mcp_servers.${name}]`,
        `url = "${mcpUrl}"`,
        `http_headers = { Authorization = "Bearer ${token}" }`,
      ].join("\n"),
  },
  antigravity: {
    harnessName: "antigravity",
    formatConfig: ({ mcpUrl, token, name }) =>
      formatMcpServersJson(
        { serverUrl: mcpUrl, headers: { Authorization: `Bearer ${token}` } },
        name,
      ),
  },
  copilot: { harnessName: "copilot", formatConfig: formatHttpMcpServerConfig },
  opencode: {
    harnessName: "opencode",
    formatConfig: ({ mcpUrl, token, name }) =>
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: {
            [name]: {
              type: "remote",
              url: mcpUrl,
              oauth: false,
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      ),
  },
  pi: { harnessName: "pi", formatConfig: formatHttpMcpServerConfig },
  bb_paseo: { harnessName: "any", formatConfig: formatHttpMcpServerConfig },
  http_url: {
    harnessName: "any",
    formatConfig: ({ mcpUrl }) => mcpUrl,
  },
};

export function connectHostToHarnessName(host: ConnectHostKind): string {
  return HOST_CONNECT_REGISTRY[host].harnessName;
}

export function buildHostConnectConfig(options: {
  readonly host: ConnectHostKind;
  readonly baseUrl: string;
  readonly token: string;
  readonly serverName?: string | undefined;
}): string {
  const cleanBase = normalizeBaseUrl(options.baseUrl);
  const mcpUrl = `${cleanBase}/mcp`;
  const token = options.token || "<YOUR_INKADE_TOKEN>";
  const name = options.serverName?.trim() || "inkade";
  return HOST_CONNECT_REGISTRY[options.host].formatConfig({ mcpUrl, token, name });
}

export interface ConnectPingStatus {
  readonly ok: boolean;
  readonly serverVersion: string;
  readonly mcpEndpoint: string;
  readonly totalTools: number;
  readonly principalKind: AuditPrincipalKind;
  readonly activeTokensCount: number;
  readonly contextPacksCount: number;
  readonly recentMcpCalls: readonly {
    readonly id: string;
    readonly action: string;
    readonly resource: string;
    readonly decision: AuditDecision;
    readonly tokenName: string | null;
    readonly createdAt: string;
  }[];
}
