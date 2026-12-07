import { z } from "zod";
import { slugifyTitle } from "./markdown/ast.ts";
import { encodeUtf8 } from "./sync/utf8.ts";
import { normalizeBaseUrl } from "./url.ts";
import {
  documentIdSchema,
  savedViewIdSchema,
  spaceIdSchema,
  type ContextPackId,
  type DocumentId,
  type SpaceId,
  type WorkspaceId,
} from "./ids.ts";
import {
  documentKindSchema,
  type ContentTrustTier,
  type DocumentKind,
  type TokenScope,
} from "./types/index.ts";

export const DEFAULT_CONTEXT_PACK_MAX_TOKENS = 12_000;

export const contextPackSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9-_]*$/i, {
    message: "Slug must start with alphanumeric and contain only letters, digits, '-' or '_'",
  });

export const contextPackRulesSchema = z.object({
  spaceIds: z.array(spaceIdSchema).max(50).optional(),
  savedViewId: savedViewIdSchema.nullable().optional(),
  recentDays: z.number().int().min(1).max(3650).nullable().optional(),
  pinnedDocIds: z.array(documentIdSchema).max(100).optional(),
  summaryOnlyDocIds: z.array(documentIdSchema).max(100).optional(),
  excludedDocIds: z.array(documentIdSchema).max(100).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  allowedKinds: z.array(documentKindSchema).max(5).optional(),
  excludeSystem: z.boolean().default(true),
});
export type ContextPackRules = z.infer<typeof contextPackRulesSchema>;
export type ContextPackRulesInput = z.input<typeof contextPackRulesSchema>;

export interface ContextPack {
  readonly id: ContextPackId;
  readonly workspaceId: WorkspaceId;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly rules: ContextPackRules;
  readonly maxTokens: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const createContextPackInputSchema = z.object({
  slug: contextPackSlugSchema.optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  rules: contextPackRulesSchema.default({ excludeSystem: true }),
  maxTokens: z.number().int().min(500).max(200_000).default(DEFAULT_CONTEXT_PACK_MAX_TOKENS),
});
export type CreateContextPackInput = z.input<typeof createContextPackInputSchema>;
export type ParsedCreateContextPackInput = z.infer<typeof createContextPackInputSchema>;

export const updateContextPackInputSchema = z.object({
  slug: contextPackSlugSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  rules: contextPackRulesSchema.optional(),
  maxTokens: z.number().int().min(500).max(200_000).optional(),
});
export type UpdateContextPackInput = z.infer<typeof updateContextPackInputSchema>;

export interface ContextPackDocItem {
  readonly docId: DocumentId;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly spaceId: SpaceId;
  readonly updatedAt: string;
  readonly pinned: boolean;
  readonly truncated: boolean;
  readonly tokens: number;
  readonly content: string;
  readonly trustTier: ContentTrustTier;
}

export type ContextPackBreakdownStatus =
  | "included"
  | "summary_only"
  | "truncated"
  | "excluded";

export type ContextPackInclusionReason =
  | "pinned"
  | "rule"
  | "summary_only"
  | "excluded"
  | "truncated_budget";

export interface ContextPackDocBreakdownItem {
  readonly docId: DocumentId;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly spaceId: SpaceId;
  readonly tokens: number;
  readonly trustTier: ContentTrustTier;
  readonly inclusionReason: ContextPackInclusionReason;
  readonly status: ContextPackBreakdownStatus;
}

export interface RenderedContextPack {
  readonly pack: ContextPack;
  readonly uri: string;
  readonly totalTokens: number;
  readonly budgetTokens: number;
  readonly truncated: boolean;
  readonly omittedCount: number;
  readonly truncatedCount: number;
  readonly breakdown: readonly ContextPackDocBreakdownItem[];
  readonly items: readonly ContextPackDocItem[];
  readonly renderedMarkdown: string;
}

function fnv1a32Hex(input: string): string {
  const bytes = encodeUtf8(input);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function slugifyContextPackName(name: string): string {
  const candidate = slugifyTitle(name)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  if (candidate.length >= 2 && /^[a-z0-9]/.test(candidate)) {
    return candidate.slice(0, 80);
  }
  const normalized = name.trim();
  return `pack-${fnv1a32Hex(normalized || "untitled")}`;
}

export const CONNECT_PRESET_IDS = [
  "daily_partner",
  "research_assistant",
  "silent_triage",
  "readonly_oracle",
] as const;
export type ConnectPresetId = (typeof CONNECT_PRESET_IDS)[number];

export const CONNECT_BOUNDARY_BULLET_KEYS = [
  "quiet_autonomy",
  "outline_only",
  "daily_inbox_spaces",
  "deny_hard_delete",
  "scoped_space_descendants",
  "all_kinds_in_space",
  "append_only",
  "clips_and_articles",
  "read_only_oracle",
  "all_spaces_read",
  "context_packs_rag",
] as const;
export type ConnectBoundaryBulletKey = (typeof CONNECT_BOUNDARY_BULLET_KEYS)[number];

export interface ConnectPresetTemplate {
  readonly id: ConnectPresetId;
  readonly defaultTokenName: string;
  readonly defaultSpaceSlugs: readonly string[] | "*";
  readonly scopeTemplate: Omit<TokenScope, "spaceIds"> & {
    readonly spaceIds: "*" | readonly SpaceId[];
  };
  readonly requiresSpaceSelection?: boolean | undefined;
  readonly quietAutonomy: true;
  readonly boundaryBullets: readonly ConnectBoundaryBulletKey[];
}

export const CONNECT_PRESET_TEMPLATES: readonly ConnectPresetTemplate[] = [
  {
    id: "daily_partner",
    defaultTokenName: "Daily & Tasks Partner",
    defaultSpaceSlugs: ["daily", "inbox"],
    scopeTemplate: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      allowedKinds: ["outline"],
      denyHardDelete: true,
    },
    quietAutonomy: true,
    boundaryBullets: [
      "quiet_autonomy",
      "outline_only",
      "daily_inbox_spaces",
      "deny_hard_delete",
    ],
  },
  {
    id: "research_assistant",
    defaultTokenName: "Space Research Assistant",
    defaultSpaceSlugs: ["research"],
    scopeTemplate: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    requiresSpaceSelection: true,
    quietAutonomy: true,
    boundaryBullets: [
      "quiet_autonomy",
      "scoped_space_descendants",
      "all_kinds_in_space",
      "deny_hard_delete",
    ],
  },
  {
    id: "silent_triage",
    defaultTokenName: "Silent Inbox & Tag Triage",
    defaultSpaceSlugs: ["inbox"],
    scopeTemplate: {
      permission: "append",
      spaceIds: "*",
      includeDescendants: true,
      allowedKinds: ["clip", "article"],
      denyHardDelete: true,
    },
    quietAutonomy: true,
    boundaryBullets: [
      "quiet_autonomy",
      "append_only",
      "clips_and_articles",
      "deny_hard_delete",
    ],
  },
  {
    id: "readonly_oracle",
    defaultTokenName: "Read-Only Workspace Oracle",
    defaultSpaceSlugs: "*",
    scopeTemplate: {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    quietAutonomy: true,
    boundaryBullets: [
      "read_only_oracle",
      "all_spaces_read",
      "context_packs_rag",
      "deny_hard_delete",
    ],
  },
];

export const CONNECT_HOST_KINDS = [
  "claude_code",
  "cursor",
  "codex",
  "antigravity",
  "copilot",
  "opencode",
  "pi",
  "bb_paseo",
  "http_url",
] as const;
export type ConnectHostKind = (typeof CONNECT_HOST_KINDS)[number];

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
  readonly principalKind: "user" | "token";
  readonly activeTokensCount: number;
  readonly contextPacksCount: number;
  readonly recentMcpCalls: readonly {
    readonly id: string;
    readonly action: string;
    readonly resource: string;
    readonly decision: "allowed" | "denied";
    readonly tokenName: string | null;
    readonly createdAt: string;
  }[];
}
