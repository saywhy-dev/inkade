export interface McpSnippetOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly serverName?: string | undefined;
}

export function buildMcpConfigSnippet(options: McpSnippetOptions): string {
  const cleanBase = options.baseUrl.replace(/\/+$/, "");
  const serverName = options.serverName?.trim() || "inkade";
  const payload = {
    mcpServers: {
      [serverName]: {
        type: "http",
        url: `${cleanBase}/mcp`,
        headers: {
          Authorization: `Bearer ${options.token}`,
        },
      },
    },
  };
  return JSON.stringify(payload, null, 2);
}
