import { z } from "zod";
import { InkadeError } from "../errors.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const MCP_TOOLSETS = [
  "core",
  "docs",
  "outline",
  "tasks",
  "projects",
  "comments",
  "entities",
  "ade",
  "artifacts",
  "admin",
] as const;

export type McpToolset = (typeof MCP_TOOLSETS)[number];

export const mcpToolsetSchema = z.enum(MCP_TOOLSETS);

export const MCP_TOOLSET_PROFILES = {
  knowledge: ["core", "docs", "comments", "entities"],
  daily: ["core", "docs", "outline", "tasks", "comments"],
  execution: ["core", "tasks", "projects", "comments", "entities", "ade"],
  ade: ["core", "docs", "outline", "tasks", "projects", "comments", "entities", "ade", "artifacts"],
  all: [...MCP_TOOLSETS],
} as const satisfies Readonly<Record<string, readonly McpToolset[]>>;

export type McpToolsetProfile = keyof typeof MCP_TOOLSET_PROFILES;

export const MCP_RESPONSE_FORMATS = /*#__PURE__*/ defineLiteralSet(["concise", "detailed"]);
export type McpResponseFormat = (typeof MCP_RESPONSE_FORMATS.values)[number];

export const mcpResponseFormatSchema = z
  .enum(MCP_RESPONSE_FORMATS.values)
  .default("concise")
  .describe("'concise' (default) or 'detailed'.");

const TOOLSET_SET = new Set<string>(MCP_TOOLSETS);
const PROFILE_NAMES = Object.keys(MCP_TOOLSET_PROFILES) as readonly McpToolsetProfile[];

/**
 * Parses a comma-separated `?toolsets=` query parameter or `X-Inkade-Toolsets` header
 * into a deduplicated, canonical-order list of McpToolsets.
 *
 * Accepts profile presets (`knowledge`, `daily`, `execution`, `ade`, `all`) and individual toolset
 * names (`core`, `docs`, `outline`, `tasks`, `projects`, `comments`, `entities`, `ade`, `artifacts`, `admin`).
 * Defaults to `all` when omitted or blank.
 */
export function parseMcpToolsets(raw?: string | null): readonly McpToolset[] {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return MCP_TOOLSET_PROFILES.all;
  }

  const tokens = trimmed
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);

  if (tokens.length === 0) {
    return MCP_TOOLSET_PROFILES.all;
  }

  const selected = new Set<McpToolset>();
  const invalid: string[] = [];

  for (const token of tokens) {
    if (Object.hasOwn(MCP_TOOLSET_PROFILES, token)) {
      for (const ts of MCP_TOOLSET_PROFILES[token as McpToolsetProfile]) {
        selected.add(ts);
      }
      continue;
    }
    if (TOOLSET_SET.has(token)) {
      selected.add(token as McpToolset);
      continue;
    }
    invalid.push(token);
  }

  if (invalid.length > 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Unknown MCP toolset(s): ${invalid.join(", ")}. Valid profiles: ${PROFILE_NAMES.join(", ")}; valid toolsets: ${MCP_TOOLSETS.join(", ")}.`,
    );
  }

  return MCP_TOOLSETS.filter((ts) => selected.has(ts));
}
