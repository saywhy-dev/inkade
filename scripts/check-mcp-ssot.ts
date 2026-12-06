import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ID_PREFIXES,
  INKADE_TOOL_DEFINITIONS,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
} from "../packages/core/src/index.ts";
import { createMcpToolHandlers } from "../apps/server/src/mcp/handlers.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");

export interface McpToolSsotDescriptor {
  readonly mcpName: string;
  readonly description?: string;
  readonly toolset?: string;
  readonly requiredPermission?: string;
  readonly actionCategory?: string;
  readonly inputShape?: Readonly<Record<string, unknown>>;
  readonly outputSchema?: unknown;
}

export interface McpSsotAuditInput {
  readonly tools: readonly McpToolSsotDescriptor[];
  readonly handlerNames: readonly string[];
  readonly idPrefixes: Readonly<Record<string, string>>;
  readonly skillTemplateText: string;
  readonly manifestHarnessProfiles: readonly string[];
}

export interface McpSsotAuditResult {
  readonly errors: readonly string[];
  readonly toolCount: number;
  readonly prefixCount: number;
}

function extractZodDescription(schema: unknown): string | undefined {
  let curr = schema as
    | {
        readonly description?: unknown;
        readonly unwrap?: () => unknown;
        readonly _def?: { readonly innerType?: unknown };
        readonly def?: { readonly innerType?: unknown };
      }
    | undefined;
  for (let depth = 0; depth < 8 && curr; depth += 1) {
    if (typeof curr.description === "string" && curr.description.trim().length > 0) {
      return curr.description.trim();
    }
    const next = curr.unwrap?.() ?? curr._def?.innerType ?? curr.def?.innerType;
    curr = next as typeof curr;
  }
  return undefined;
}

const EXPECTED_PARAM_ID_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  spaceId: ["space"],
  parentId: ["space"],
  documentId: ["document"],
  nodeId: ["outlineNode"],
  parentNodeId: ["outlineNode"],
  afterNodeId: ["outlineNode"],
  beforeNodeId: ["outlineNode"],
  bindingId: ["threadBinding"],
  parentBindingId: ["threadBinding"],
  sourceBindingId: ["threadBinding"],
  templateId: ["template"],
  highlightId: ["highlight"],
  artifactId: ["documentArtifact"],
  tokenId: ["apiToken"],
  taskId: ["outlineNode", "documentTask"],
};

export function auditMcpSsot(input: McpSsotAuditInput): McpSsotAuditResult {
  const errors: string[] = [];

  // 1. Unique non-empty entity ID prefixes
  const seenPrefixes = new Map<string, string>();
  const prefixEntries = Object.entries(input.idPrefixes);
  for (const [key, prefix] of prefixEntries) {
    if (!/^[a-z]{2,6}$/.test(prefix)) {
      errors.push(`ID_PREFIXES.${key} has invalid prefix "${prefix}" (expected 2-6 lowercase ASCII letters).`);
      continue;
    }
    const owner = seenPrefixes.get(prefix);
    if (owner) {
      errors.push(`Duplicate ID_PREFIXES prefix "${prefix}" shared by "${owner}" and "${key}".`);
    } else {
      seenPrefixes.set(prefix, key);
    }
  }
  const knownPrefixes = new Set(seenPrefixes.keys());

  // 2. Tool definitions completeness & parameter descriptions
  const definedNames = new Set<string>();
  for (const tool of input.tools) {
    if (definedNames.has(tool.mcpName)) {
      errors.push(`Duplicate MCP tool definition "${tool.mcpName}" in INKADE_TOOL_DEFINITIONS.`);
    }
    definedNames.add(tool.mcpName);

    if (!tool.description?.trim()) {
      errors.push(`MCP tool "${tool.mcpName}" is missing a non-empty description.`);
    }
    if (!tool.toolset?.trim()) {
      errors.push(`MCP tool "${tool.mcpName}" is missing a valid toolset.`);
    }
    if (!tool.requiredPermission?.trim()) {
      errors.push(`MCP tool "${tool.mcpName}" is missing requiredPermission.`);
    }
    if (!tool.actionCategory?.trim()) {
      errors.push(`MCP tool "${tool.mcpName}" is missing actionCategory.`);
    }
    if (!tool.outputSchema) {
      errors.push(`MCP tool "${tool.mcpName}" is missing outputSchema.`);
    }

    for (const [paramName, paramSchema] of Object.entries(tool.inputShape ?? {})) {
      const desc = extractZodDescription(paramSchema);
      if (!desc) {
        errors.push(`MCP tool "${tool.mcpName}" parameter "${paramName}" is missing .describe(...).`);
        continue;
      }

      const mentionedPrefixes = [...desc.matchAll(/\b([a-z]{2,8})_\*/g)].map((m) => m[1]!);
      for (const prefix of mentionedPrefixes) {
        if (!knownPrefixes.has(prefix)) {
          errors.push(
            `MCP tool "${tool.mcpName}" parameter "${paramName}" cites unknown ID prefix "${prefix}_*" missing from ID_PREFIXES.`,
          );
        }
      }

      const expectedKeys = EXPECTED_PARAM_ID_PREFIXES[paramName];
      if (expectedKeys) {
        const expectedPrefixValues = expectedKeys
          .map((key) => input.idPrefixes[key])
          .filter((val): val is string => typeof val === "string");
        if (
          expectedPrefixValues.length > 0 &&
          !expectedPrefixValues.some((prefix) => mentionedPrefixes.includes(prefix))
        ) {
          errors.push(
            `MCP tool "${tool.mcpName}" parameter "${paramName}" description "${desc}" must cite ID_PREFIXES token (${expectedPrefixValues.map((p) => `${p}_*`).join(" or ")}).`,
          );
        }
      }
    }
  }

  // 3. Exact 1:1 parity between @inkade/core tool definitions and apps/server MCP handlers
  const handlerSet = new Set(input.handlerNames);
  for (const name of definedNames) {
    if (!handlerSet.has(name)) {
      errors.push(`MCP tool "${name}" declared in @inkade/core has no matching handler in apps/server/src/mcp/handlers.ts.`);
    }
  }
  for (const name of handlerSet) {
    if (!definedNames.has(name)) {
      errors.push(`Orphan MCP handler "${name}" in apps/server/src/mcp/handlers.ts is not declared in @inkade/core.`);
    }
  }

  // 4. ADE plugin template & manifest wake-profile SSOT alignment
  for (const placeholder of ["{{TOOL_COUNT}}", "{{TOOL_CATALOG_LIST}}"]) {
    if (!input.skillTemplateText.includes(placeholder)) {
      errors.push(`packaging/ade-plugins/SKILL.template.md is missing SSOT placeholder ${placeholder}.`);
    }
  }
  for (const profileName of input.manifestHarnessProfiles) {
    if (!(profileName in SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME)) {
      errors.push(
        `packaging/ade-plugins/manifest.json references unknown harness "${profileName}" missing from SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.`,
      );
    }
  }

  return {
    errors,
    toolCount: definedNames.size,
    prefixCount: prefixEntries.length,
  };
}

export function loadWorkspaceMcpSsotInput(repoRoot: string = REPO_ROOT): McpSsotAuditInput {
  const dummyDeps = {
    services: {},
    documentRepo: {},
    activeToolsets: new Set(),
  } as unknown as Parameters<typeof createMcpToolHandlers>[0];
  const handlers = createMcpToolHandlers(dummyDeps);
  const skillTemplateText = readFileSync(resolve(repoRoot, "packaging/ade-plugins/SKILL.template.md"), "utf8");
  const manifest = JSON.parse(
    readFileSync(resolve(repoRoot, "packaging/ade-plugins/manifest.json"), "utf8"),
  ) as { readonly harnesses: ReadonlyArray<{ readonly profileName: string }> };

  return {
    tools: INKADE_TOOL_DEFINITIONS,
    handlerNames: Object.keys(handlers),
    idPrefixes: ID_PREFIXES,
    skillTemplateText,
    manifestHarnessProfiles: manifest.harnesses.map((h) => h.profileName),
  };
}

if (import.meta.main) {
  const result = auditMcpSsot(loadWorkspaceMcpSsotInput(REPO_ROOT));
  if (result.errors.length > 0) {
    console.error(`check:mcp-ssot FAILED with ${result.errors.length} error(s):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `check:mcp-ssot passed (${result.toolCount} MCP tools, ${result.prefixCount} ID_PREFIXES, 100% SSOT parity verified).`,
  );
}
