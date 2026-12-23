import { z } from "zod";
import { ID_PREFIXES, apiTokenIdSchema, auditBatchIdSchema } from "../../ids.ts";
import {
  AUDIT_DECISIONS,
  AUDIT_TRANSPORTS,
  auditDecisionSchema,
  auditTransportSchema,
  entityTypeSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const DECISIONS_LABEL = AUDIT_DECISIONS.values.map((d) => `'${d}'`).join("|");
const TRANSPORTS_LABEL = AUDIT_TRANSPORTS.values.map((t) => `'${t}'`).join("|");

export const ADMIN_MCP_TOOL_DEFINITIONS = {
  get_audit_logs: defineToolDefinition({
    mcpName: "get_audit_logs",
    title: "Inspect Audit Logs",
    toolset: MCP_TOOLSETS.byKey.Admin,
    description: "Inspect agent/token audit logs, denials, and reversible batches across all entities (admin only).",
    whenToUse: "Audit activity or find `batchId` values for rollback.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Admin,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Governance,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      tokenId: apiTokenIdSchema.optional().describe(`Token ID (${ID_PREFIXES.apiToken}_*).`),
      entityType: entityTypeSchema.optional().describe("Filter by EntityType (e.g. 'task', 'document', 'project')."),
      entityId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(
          `Filter by entity ID (${ID_PREFIXES.document}_*, ${ID_PREFIXES.task}_*, ${ID_PREFIXES.project}_*, ${ID_PREFIXES.outlineNode}_*).`,
        ),
      batchId: auditBatchIdSchema.optional().describe(`Filter by batch ID (${ID_PREFIXES.auditBatch}_*).`),
      decision: auditDecisionSchema.optional().describe(`${DECISIONS_LABEL}.`),
      transport: auditTransportSchema.optional().describe(`${TRANSPORTS_LABEL}.`),
      action: z.string().min(1).optional().describe("Exact action name."),
      limit: z.number().int().min(1).max(500).default(100).describe("Max rows (1–500; default 100)."),
      offset: z.number().int().min(0).default(0).describe("Offset (0-based)."),
    },
    outputShape: {
      auditLogs: z.array(mcpGenericRecordSchema),
    },
  }),
} as const;
