import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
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
  readonly inputSchema?: unknown;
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

export const MAX_MCP_TOOL_COUNT = 42;
export const MAX_OPTIONAL_PARAMS_PER_TOOL = 12;
export const MAX_TOOL_SCHEMA_JSON_BYTES = 4000;

export const LEGACY_MCP_BLOAT_BASELINE: Readonly<
  Record<string, { readonly maxOptionalParams: number; readonly maxSchemaBytes: number }>
> = {
  upsert_document: { maxOptionalParams: 17, maxSchemaBytes: 2171 },
  append_outline_node: { maxOptionalParams: 14, maxSchemaBytes: 2415 },
  batch_mutate_outline: { maxOptionalParams: 1, maxSchemaBytes: 5033 },
  manage_thread_binding: { maxOptionalParams: 16, maxSchemaBytes: 5927 },
  manage_comment: { maxOptionalParams: 13, maxSchemaBytes: 3723 },
};

export const EXPECTED_PARAM_ID_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  spaceId: ["space"],
  parentId: ["space", "entityComment"],
  documentId: ["document"],
  docId: ["document"],
  sourceDocId: ["document"],
  guidanceDocId: ["document"],
  descriptionDocId: ["document"],
  nodeId: ["outlineNode"],
  parentNodeId: ["outlineNode"],
  afterNodeId: ["outlineNode"],
  beforeNodeId: ["outlineNode"],
  bindingId: ["threadBinding"],
  parentBindingId: ["threadBinding"],
  sourceBindingId: ["threadBinding"],
  mentionBindingId: ["threadBinding"],
  bridgeSessionId: ["bridgeSession"],
  templateId: ["template"],
  artifactId: ["documentArtifact"],
  tokenId: ["apiToken"],
  taskId: ["task"],
  parentTaskId: ["task"],
  projectId: ["project"],
  milestoneId: ["projectMilestone"],
  statusId: ["workflowState"],
  commentId: ["entityComment"],
  linkId: ["link"],
  batchId: ["auditBatch"],
  objectId: ["object"],
  coverBlobId: ["attachment"],
};

export const NON_PREFIXED_ID_PARAMS: ReadonlySet<string> = new Set([
  "externalWorkspaceId",
  "externalThreadId",
  "targetPendingId",
  "assigneeId",
  "targetId",
  "entityId",
  "srcId",
  "dstId",
  "typeId",
]);

interface ZodLikeNode {
  readonly description?: unknown;
  readonly optional?: unknown;
  readonly isOptional?: (() => unknown) | undefined;
  readonly unwrap?: (() => unknown) | undefined;
  readonly _def?: {
    readonly typeName?: unknown;
    readonly type?: unknown;
    readonly innerType?: unknown;
  };
  readonly def?: {
    readonly type?: unknown;
    readonly innerType?: unknown;
  };
}

function asZodLike(schema: unknown): ZodLikeNode | undefined {
  return schema && typeof schema === "object" ? schema : undefined;
}

function extractZodDescription(schema: unknown): string | undefined {
  let curr = asZodLike(schema);
  for (let depth = 0; depth < 8 && curr; depth += 1) {
    if (typeof curr.description === "string" && curr.description.trim().length > 0) {
      return curr.description.trim();
    }
    curr = asZodLike(curr.unwrap?.() ?? curr._def?.innerType ?? curr.def?.innerType);
  }
  return undefined;
}

export function isZodOptional(schema: unknown): boolean {
  const root = asZodLike(schema);
  if (!root) return false;
  if (typeof root.isOptional === "function") {
    return Boolean(root.isOptional());
  }
  let curr: ZodLikeNode | undefined = root;
  for (let depth = 0; depth < 8 && curr; depth += 1) {
    if (curr.optional === true) return true;
    const defType = curr.def?.type ?? curr._def?.type;
    if (defType === "optional" || defType === "default") return true;
    const typeName = curr._def?.typeName;
    if (typeName === "ZodOptional" || typeName === "ZodDefault") return true;
    curr = asZodLike(curr.unwrap?.() ?? curr._def?.innerType ?? curr.def?.innerType);
  }
  return false;
}

function serializeShapeFallback(schema: unknown, depth = 0): unknown {
  if (depth >= 6 || !schema || typeof schema !== "object") {
    return typeof schema;
  }
  const node = asZodLike(schema);
  if (!node) return null;
  const out: Record<string, unknown> = {};
  if (typeof node.description === "string") out.description = node.description;
  if (node.optional === true) out.optional = true;
  const defType = node.def?.type ?? node._def?.type ?? node._def?.typeName;
  if (typeof defType === "string") out.type = defType;
  const inner = node.unwrap?.() ?? node._def?.innerType ?? node.def?.innerType;
  if (inner) out.inner = serializeShapeFallback(inner, depth + 1);
  return out;
}

export function measureToolSchemaBytes(tool: McpToolSsotDescriptor): number {
  const schemaObj = tool.inputSchema as { readonly toJSONSchema?: () => unknown } | undefined;
  if (schemaObj && typeof schemaObj.toJSONSchema === "function") {
    let jsonText: string | null = null;
    try {
      jsonText = JSON.stringify(schemaObj.toJSONSchema());
    } catch {
      /* intentional-fallback: deterministic shape serialization when toJSONSchema cannot represent a node */
      jsonText = null;
    }
    if (jsonText !== null) return jsonText.length;
  }
  const shape = tool.inputShape ?? {};
  const entries = Object.keys(shape)
    .sort()
    .map((key) => [key, serializeShapeFallback(shape[key])] as const);
  return JSON.stringify(Object.fromEntries(entries)).length;
}

function auditIdPrefixes(idPrefixes: Readonly<Record<string, string>>, errors: string[]): {
  readonly knownPrefixes: Set<string>;
  readonly prefixCount: number;
} {
  const seenPrefixes = new Map<string, string>();
  const prefixEntries = Object.entries(idPrefixes);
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
  return { knownPrefixes: new Set(seenPrefixes.keys()), prefixCount: prefixEntries.length };
}

function auditToolParams(
  tool: McpToolSsotDescriptor,
  idPrefixes: Readonly<Record<string, string>>,
  knownPrefixes: ReadonlySet<string>,
  errors: string[],
): void {
  for (const [paramName, paramSchema] of Object.entries(tool.inputShape ?? {})) {
    if (paramName.endsWith("Id") && !(paramName in EXPECTED_PARAM_ID_PREFIXES) && !NON_PREFIXED_ID_PARAMS.has(paramName)) {
      errors.push(
        `MCP tool "${tool.mcpName}" parameter "${paramName}" ends with "Id" but is missing from EXPECTED_PARAM_ID_PREFIXES and NON_PREFIXED_ID_PARAMS.`,
      );
    }

    const desc = extractZodDescription(paramSchema);
    if (!desc) {
      errors.push(`MCP tool "${tool.mcpName}" parameter "${paramName}" is missing .describe(...).`);
      continue;
    }

    const mentionedPrefixes = [...desc.matchAll(/\b([a-z]{2,8})_\*/g)].flatMap((m) => (m[1] ? [m[1]] : []));
    for (const prefix of mentionedPrefixes) {
      if (!knownPrefixes.has(prefix)) {
        errors.push(
          `MCP tool "${tool.mcpName}" parameter "${paramName}" cites unknown ID prefix "${prefix}_*" missing from ID_PREFIXES.`,
        );
      }
    }

    const expectedKeys = EXPECTED_PARAM_ID_PREFIXES[paramName];
    if (expectedKeys) {
      const expectedPrefixValues: string[] = [];
      for (const key of expectedKeys) {
        const val = idPrefixes[key];
        if (typeof val !== "string") {
          errors.push(`EXPECTED_PARAM_ID_PREFIXES.${paramName} references missing ID_PREFIXES key "${key}".`);
        } else {
          expectedPrefixValues.push(val);
        }
      }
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

function auditToolBloatBounds(tool: McpToolSsotDescriptor, errors: string[]): void {
  const shapeValues = Object.values(tool.inputShape ?? {});
  const optionalCount = shapeValues.filter((paramSchema) => isZodOptional(paramSchema)).length;
  const schemaBytes = measureToolSchemaBytes(tool);
  const baseline = LEGACY_MCP_BLOAT_BASELINE[tool.mcpName];
  const optLimit = baseline?.maxOptionalParams ?? MAX_OPTIONAL_PARAMS_PER_TOOL;
  const byteLimit = baseline?.maxSchemaBytes ?? MAX_TOOL_SCHEMA_JSON_BYTES;
  if (optionalCount > optLimit) {
    errors.push(
      `MCP tool "${tool.mcpName}" has ${optionalCount} optional parameters, exceeding limit ${optLimit}.`,
    );
  }
  if (schemaBytes > byteLimit) {
    errors.push(
      `MCP tool "${tool.mcpName}" input schema size ${schemaBytes} bytes exceeds limit ${byteLimit}.`,
    );
  }
}

export function auditMcpSsot(input: McpSsotAuditInput): McpSsotAuditResult {
  const errors: string[] = [];

  // 1. Unique non-empty entity ID prefixes
  const { knownPrefixes, prefixCount } = auditIdPrefixes(input.idPrefixes, errors);

  // 2. Tool definitions completeness, bloat caps & parameter descriptions
  const definedNames = new Set<string>();
  for (const tool of input.tools) {
    if (definedNames.has(tool.mcpName)) {
      errors.push(`Duplicate MCP tool definition "${tool.mcpName}" in INKADE_TOOL_DEFINITIONS.`);
    }
    definedNames.add(tool.mcpName);

    if (!tool.description?.trim()) errors.push(`MCP tool "${tool.mcpName}" is missing a non-empty description.`);
    if (!tool.toolset?.trim()) errors.push(`MCP tool "${tool.mcpName}" is missing a valid toolset.`);
    if (!tool.requiredPermission?.trim()) errors.push(`MCP tool "${tool.mcpName}" is missing requiredPermission.`);
    if (!tool.actionCategory?.trim()) errors.push(`MCP tool "${tool.mcpName}" is missing actionCategory.`);
    if (!tool.outputSchema) errors.push(`MCP tool "${tool.mcpName}" is missing outputSchema.`);

    auditToolParams(tool, input.idPrefixes, knownPrefixes, errors);
    auditToolBloatBounds(tool, errors);
  }

  if (definedNames.size > MAX_MCP_TOOL_COUNT) {
    errors.push(`MCP tool count ${definedNames.size} exceeds MAX_MCP_TOOL_COUNT (${MAX_MCP_TOOL_COUNT}).`);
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
    prefixCount,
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
  const manifest = z
    .object({ harnesses: z.array(z.object({ profileName: z.string() })) })
    .parse(JSON.parse(readFileSync(resolve(repoRoot, "packaging/ade-plugins/manifest.json"), "utf8")));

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
