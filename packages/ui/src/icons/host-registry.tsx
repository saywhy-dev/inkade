import { ServerSquareIcon } from "@solar-icons/react/linear/server-square";
import type React from "react";
import {
  AntigravityLogo,
  ClaudeCodeLogo,
  CodexLogo,
  CopilotLogo,
  CursorLogo,
  GeminiLogo,
  McpLogo,
  OpenCodeLogo,
  PiLogo,
} from "./BrandIcons.tsx";

export type HostBadgeTone = "blue" | "emerald" | "violet" | "amber" | "rose" | "slate";

export type HostBrandIconComponent = React.ComponentType<{
  readonly variant?: "color" | "mono" | undefined;
  readonly className?: string | undefined;
}>;

export interface HostBrandDescriptor {
  readonly canonicalKey: string;
  readonly aliases: readonly string[];
  readonly Icon: HostBrandIconComponent;
  readonly supportsVariant: boolean;
  readonly tone: HostBadgeTone;
}

/**
 * Single Source of Truth for ADE host brand logos, slug aliases, and semantic badge tones.
 */
export const HOST_BRAND_REGISTRY: readonly HostBrandDescriptor[] = [
  {
    canonicalKey: "claude_code",
    aliases: ["claude_code", "claude-code", "claude"],
    Icon: ClaudeCodeLogo,
    supportsVariant: true,
    tone: "amber",
  },
  {
    canonicalKey: "cursor",
    aliases: ["cursor"],
    Icon: CursorLogo,
    supportsVariant: false,
    tone: "violet",
  },
  {
    canonicalKey: "codex",
    aliases: ["codex", "openai"],
    Icon: CodexLogo,
    supportsVariant: true,
    tone: "emerald",
  },
  {
    canonicalKey: "antigravity",
    aliases: ["antigravity"],
    Icon: AntigravityLogo,
    supportsVariant: true,
    tone: "blue",
  },
  {
    canonicalKey: "copilot",
    aliases: ["copilot", "github-copilot", "github_copilot", "githubcopilot"],
    Icon: CopilotLogo,
    supportsVariant: false,
    tone: "violet",
  },
  {
    canonicalKey: "opencode",
    aliases: ["opencode"],
    Icon: OpenCodeLogo,
    supportsVariant: false,
    tone: "emerald",
  },
  {
    canonicalKey: "pi",
    aliases: ["pi"],
    Icon: PiLogo,
    supportsVariant: false,
    tone: "rose",
  },
  {
    canonicalKey: "gemini",
    aliases: ["gemini"],
    Icon: GeminiLogo,
    supportsVariant: true,
    tone: "blue",
  },
  {
    canonicalKey: "mcp",
    aliases: ["mcp", "http_url"],
    Icon: McpLogo,
    supportsVariant: false,
    tone: "emerald",
  },
  {
    canonicalKey: "bb_paseo",
    aliases: ["bb_paseo", "bb", "paseo"],
    Icon: ServerSquareIcon,
    supportsVariant: false,
    tone: "blue",
  },
];

const HOST_BRAND_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export const HOST_BRAND_MAP: ReadonlyMap<string, HostBrandDescriptor> = new Map(
  HOST_BRAND_REGISTRY.flatMap((entry) =>
    entry.aliases.map((alias) => [alias, entry] as const),
  ),
);

export const KNOWN_BRAND_HOST_KINDS: ReadonlySet<string> = new Set(HOST_BRAND_MAP.keys());

export function normalizeHostSlug(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim().toLowerCase();
  return HOST_BRAND_KEY_PATTERN.test(trimmed) ? trimmed : "any";
}

export function resolveHostBrand(kind: string | null | undefined): HostBrandDescriptor | null {
  const normalized = normalizeHostSlug(kind);
  return HOST_BRAND_MAP.get(normalized) ?? null;
}

export interface HostBrandIconProps {
  readonly kind: string | null | undefined;
  readonly variant?: "color" | "mono" | undefined;
  readonly className?: string | undefined;
}

/**
 * Renders the canonical host/AI platform logo for any ConnectHostKind or AdeKind identifier.
 */
export function HostBrandIcon({
  kind,
  variant = "color",
  className = "size-3.5 shrink-0",
}: HostBrandIconProps): React.ReactElement {
  const descriptor = resolveHostBrand(kind);
  if (!descriptor) {
    return <ServerSquareIcon className={className} />;
  }
  const Icon = descriptor.Icon;
  return descriptor.supportsVariant ? (
    <Icon className={className} variant={variant} />
  ) : (
    <Icon className={className} />
  );
}
