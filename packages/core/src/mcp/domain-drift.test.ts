import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { ID_PREFIXES } from "../ids-pure.ts";
import {
  applyDocumentTemplateInputSchema,
  batchOutlineNodesInputSchema,
  cancelTaskDelegationInputSchema,
  claimThreadBindingInputSchema,
  createDocumentArtifactInputSchema,
  createDocumentInputSchema,
  createEntityCommentInputSchema,
  createEntityLinkInputSchema,
  createMilestoneInputSchema,
  createOutlineNodeInputSchema,
  createProjectInputSchema,
  createSpaceInputSchema,
  createTaskInputSchema,
  createThreadBindingInputSchema,
  delegateTaskInputSchema,
  ingestClipUrlInputSchema,
  listAuditLogsQuerySchema,
  listEntityCommentsQuerySchema,
  listEntityLinksQuerySchema,
  patchDocumentSectionInputSchema,
  scaffoldDocumentInputSchema,
  searchQueryInputSchema,
  semanticSearchInputSchema,
  updateDocumentArtifactInputSchema,
  updateDocumentInputSchema,
  updateEntityCommentInputSchema,
  updateEntityLinkInputSchema,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
  updateSpaceInputSchema,
  updateTaskInputSchema,
  updateThreadBindingInputSchema,
  validateDocumentArtifactInputSchema,
  waitWakeEventsQuerySchema,
} from "../types/index.ts";
import { INKADE_MCP_INSTRUCTIONS } from "./instructions.ts";
import { filterToolSpecsByScope, selectVisibleMcpTools } from "./tool-filter.ts";
import {
  INKADE_TOOL_DEFINITIONS,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  manageThreadBindingStrictSchema,
  type InkadeMcpToolName,
} from "./tools/index.ts";
import { MCP_TOOLSET_PROFILES, MCP_TOOLSETS, parseMcpToolsets } from "./toolsets.ts";

interface DomainToMcpInputRule {
  readonly domainName: string;
  readonly domainSchema: z.ZodObject<z.ZodRawShape>;
  readonly mcpTool: InkadeMcpToolName;
  readonly omitted?: Readonly<Record<string, string>> | undefined;
}

const DOMAIN_TO_MCP_INPUT_RULES: readonly DomainToMcpInputRule[] = [
  { domainName: "createSpaceInputSchema", domainSchema: createSpaceInputSchema, mcpTool: "ensure_space_path", omitted: { name: "Replaced by ordered multi-segment `path: string[]` in ensure_space_path" } },
  { domainName: "updateSpaceInputSchema", domainSchema: updateSpaceInputSchema, mcpTool: "update_space" },
  { domainName: "createDocumentInputSchema", domainSchema: createDocumentInputSchema, mcpTool: "upsert_document", omitted: { sourceMeta: "Populated by clip_url / REST ingest, not authored manually by agents" } },
  { domainName: "updateDocumentInputSchema", domainSchema: updateDocumentInputSchema, mcpTool: "upsert_document", omitted: { sourceMeta: "Managed by clip_url / REST ingest", triage: "Human Inbox triage state managed in Web UI", unreadAgentUpdate: "Server-managed badge flag toggled automatically" } },
  { domainName: "scaffoldDocumentInputSchema", domainSchema: scaffoldDocumentInputSchema, mcpTool: "scaffold_document" },
  { domainName: "patchDocumentSectionInputSchema", domainSchema: patchDocumentSectionInputSchema, mcpTool: "patch_document_section" },
  { domainName: "searchQueryInputSchema", domainSchema: searchQueryInputSchema, mcpTool: "search_documents" },
  { domainName: "semanticSearchInputSchema", domainSchema: semanticSearchInputSchema, mcpTool: "search_documents" },
  {
    domainName: "ingestClipUrlInputSchema",
    domainSchema: ingestClipUrlInputSchema,
    mcpTool: "clip_url",
    omitted: {
      captureSource: "Controlled capture provenance stamped by Mobile/Extension REST clients, not authored manually by MCP agents",
      captureOriginUrl: "Controlled capture provenance origin URL stamped by REST capture clients",
      captureClient: "Controlled capture client identifier stamped by REST capture clients",
    },
  },
  { domainName: "applyDocumentTemplateInputSchema", domainSchema: applyDocumentTemplateInputSchema, mcpTool: "create_from_template" },
  { domainName: "createOutlineNodeInputSchema", domainSchema: createOutlineNodeInputSchema, mcpTool: "append_outline_node", omitted: { orderKey: "Generated server-side; advanced callers use batch_mutate_outline", authorType: "Server-enforced as 'agent' on MCP calls", authorId: "Derived server-side from authenticated principal", mirrorOfNodeId: "Outline mirror pointers managed via UI/REST" } },
  { domainName: "batchOutlineNodesInputSchema", domainSchema: batchOutlineNodesInputSchema, mcpTool: "batch_mutate_outline" },
  {
    domainName: "createTaskInputSchema",
    domainSchema: createTaskInputSchema,
    mcpTool: "manage_task",
    omitted: {
      milestoneId: "Managed via UI/REST to keep manage_task <= 12 optional params",
      orderKey: "Generated server-side; advanced ordering managed via UI/REST",
      estimate: "Optional estimation metadata managed via UI/REST",
      scheduledSlot: "Granular time-slot metadata managed via UI/REST",
      scheduledEndDate: "Multi-day agenda spans managed via UI/REST",
      scheduledStartMin: "Minute-precision timeblocking managed via UI/REST",
      durationMin: "Calendar duration metadata managed via UI/REST",
      dueTimeMin: "Minute-precision due time managed via UI/REST",
      timezone: "Derived from workspace/request context",
      recurrenceRule: "Recurrence presets managed via UI/REST",
      recurrenceMode: "Recurrence mode managed via UI/REST",
      sourceKind: "Server-enforced 'native' for MCP first-class tasks",
      properties: "Custom task properties set via REST or discover_schema workflows",
      parseQuickSyntax: "Disabled for structured MCP tool calls",
      referenceDate: "Only needed when parseQuickSyntax parses natural-language dates",
    },
  },
  {
    domainName: "updateTaskInputSchema",
    domainSchema: updateTaskInputSchema,
    mcpTool: "manage_task",
    omitted: {
      milestoneId: "Managed via UI/REST to keep manage_task <= 12 optional params",
      orderKey: "Generated server-side; advanced ordering managed via UI/REST",
      estimate: "Optional estimation metadata managed via UI/REST",
      scheduledSlot: "Granular time-slot metadata managed via UI/REST",
      scheduledEndDate: "Multi-day agenda spans managed via UI/REST",
      scheduledStartMin: "Minute-precision timeblocking managed via UI/REST",
      durationMin: "Calendar duration metadata managed via UI/REST",
      dueTimeMin: "Minute-precision due time managed via UI/REST",
      timezone: "Derived from workspace/request context",
      recurrenceRule: "Recurrence presets managed via UI/REST",
      recurrenceMode: "Recurrence mode managed via UI/REST",
      properties: "Custom task properties managed via REST",
      completed: "Canonicalized to manage_task(action: 'complete')",
      canceled: "Canonicalized to cancel_task",
      trashed: "Canonicalized to manage_task(action: 'delete')",
      expectedVersion: "Optimistic locking handled at service/REST layer",
    },
  },
  { domainName: "delegateTaskInputSchema", domainSchema: delegateTaskInputSchema, mcpTool: "delegate_task", omitted: { prompt: "Exposed as `note` in delegate_task for concise handoff semantics" } },
  { domainName: "cancelTaskDelegationInputSchema", domainSchema: cancelTaskDelegationInputSchema, mcpTool: "cancel_task" },
  { domainName: "createProjectInputSchema", domainSchema: createProjectInputSchema, mcpTool: "manage_project", omitted: { slug: "Derived from project name server-side", icon: "UI visual icon managed via Web/REST", color: "UI color token managed via Web/REST", leadId: "Owner/lead assignment managed via Web/REST", startDate: "Optional start date managed via Web/REST", properties: "Custom project properties managed via Web/REST", sortOrder: "UI sidebar sort order managed via Web/REST" } },
  { domainName: "updateProjectInputSchema", domainSchema: updateProjectInputSchema, mcpTool: "manage_project", omitted: { slug: "Managed via Web/REST", icon: "UI visual icon managed via Web/REST", color: "UI color token managed via Web/REST", leadId: "Owner/lead assignment managed via Web/REST", startDate: "Optional start date managed via Web/REST", properties: "Custom project properties managed via Web/REST", sortOrder: "UI sidebar sort order managed via Web/REST", archived: "Canonicalized to manage_project(action: 'archive')" } },
  { domainName: "createMilestoneInputSchema", domainSchema: createMilestoneInputSchema, mcpTool: "manage_project", omitted: { description: "Consolidated into `summary` in manage_project", sortOrder: "UI milestone order managed via Web/REST" } },
  { domainName: "updateMilestoneInputSchema", domainSchema: updateMilestoneInputSchema, mcpTool: "manage_project", omitted: { description: "Consolidated into `summary` in manage_project", sortOrder: "UI milestone order managed via Web/REST" } },
  { domainName: "createEntityLinkInputSchema", domainSchema: createEntityLinkInputSchema, mcpTool: "manage_entity_link" },
  { domainName: "updateEntityLinkInputSchema", domainSchema: updateEntityLinkInputSchema, mcpTool: "manage_entity_link" },
  { domainName: "listEntityLinksQuerySchema", domainSchema: listEntityLinksQuerySchema, mcpTool: "manage_entity_link" },
  { domainName: "createEntityCommentInputSchema", domainSchema: createEntityCommentInputSchema, mcpTool: "manage_comment", omitted: { authorType: "Derived server-side from authenticated principal", authorName: "Derived server-side from authenticated principal", bindingId: "Exposed as `mentionBindingId` in manage_comment" } },
  { domainName: "updateEntityCommentInputSchema", domainSchema: updateEntityCommentInputSchema, mcpTool: "manage_comment", omitted: { bindingId: "Exposed as `mentionBindingId` in manage_comment", expectedVersion: "Optimistic locking handled at service/REST layer" } },
  { domainName: "listEntityCommentsQuerySchema", domainSchema: listEntityCommentsQuerySchema, mcpTool: "manage_comment", omitted: { tag: "Tag-filtered queries use query_entities", query: "Substring search uses search_documents or query_entities", offset: "Cursor/limit pagination handled via limit" } },
  { domainName: "createThreadBindingInputSchema", domainSchema: createThreadBindingInputSchema, mcpTool: "manage_thread_binding", omitted: { target: "Flattened to `targetType` + `targetId`", spaceId: "Resolved server-side from target entity", runningSince: "Managed automatically on transition to 'running'", unreadResult: "Managed automatically by ThreadBindingService", steeringQueue: "Human-owned steering read via get_thread_binding", leaseExpiresAt: "Managed via delegate_task leaseDurationSec / heartbeat" } },
  { domainName: "updateThreadBindingInputSchema", domainSchema: updateThreadBindingInputSchema, mcpTool: "manage_thread_binding", omitted: { runningSince: "Managed automatically on status transitions", unreadResult: "Managed automatically by ThreadBindingService", lastSyncedAt: "Stamped server-side on every binding update", appendActivity: "Consolidated into `activities` batch field", steeringQueue: "Human-owned steering read via get_thread_binding", lastAckAt: "Stamped via poll_wake_events ack", leaseExpiresAt: "Managed via heartbeat", releasedAt: "Managed automatically on terminal status / cancel" } },
  { domainName: "claimThreadBindingInputSchema", domainSchema: claimThreadBindingInputSchema, mcpTool: "manage_thread_binding" },
  { domainName: "waitWakeEventsQuerySchema", domainSchema: waitWakeEventsQuerySchema, mcpTool: "poll_wake_events" },
  { domainName: "validateDocumentArtifactInputSchema", domainSchema: validateDocumentArtifactInputSchema, mcpTool: "validate_document_artifact" },
  { domainName: "createDocumentArtifactInputSchema", domainSchema: createDocumentArtifactInputSchema, mcpTool: "upsert_document_artifact" },
  { domainName: "updateDocumentArtifactInputSchema", domainSchema: updateDocumentArtifactInputSchema, mcpTool: "upsert_document_artifact" },
  { domainName: "listAuditLogsQuerySchema", domainSchema: listAuditLogsQuerySchema, mcpTool: "get_audit_logs", omitted: { documentId: "Superseded by entityType + entityId filters on get_audit_logs" } },
];

const LEGACY_BLOAT_BASELINES: Readonly<Record<string, { readonly opt: number; readonly bytes: number }>> = {
  upsert_document: { opt: 17, bytes: 2171 },
  append_outline_node: { opt: 14, bytes: 2415 },
  batch_mutate_outline: { opt: 1, bytes: 5033 },
  manage_thread_binding: { opt: 16, bytes: 5927 },
  manage_comment: { opt: 13, bytes: 3723 },
};

const NON_PREFIXED_ID_PARAMS = new Set(["externalWorkspaceId", "externalThreadId", "targetPendingId", "typeId"]);

function unwrapDescription(schema: unknown): string | undefined {
  let curr = schema as { description?: unknown; unwrap?: () => unknown; _def?: { innerType?: unknown }; def?: { innerType?: unknown } } | undefined;
  for (let d = 0; d < 8 && curr && typeof curr === "object"; d += 1) {
    if (typeof curr.description === "string" && curr.description.trim()) return curr.description.trim();
    curr = (curr.unwrap?.() ?? curr._def?.innerType ?? curr.def?.innerType) as typeof curr;
  }
  return undefined;
}

describe("MCP V2.5 Domain-to-MCP Drift & Anti-Bloat Guards", () => {
  test("every core domain input schema field is exposed or explicitly accounted for", () => {
    const unmapped: string[] = [];
    const staleOmissions: string[] = [];
    for (const rule of DOMAIN_TO_MCP_INPUT_RULES) {
      const domainKeys = Object.keys(rule.domainSchema.shape);
      const mcpKeys = new Set(Object.keys(INKADE_TOOL_DEFINITIONS_BY_NAME[rule.mcpTool].inputShape));
      const omitted = rule.omitted ?? {};
      for (const key of domainKeys) {
        if (!mcpKeys.has(key) && !omitted[key]?.trim()) unmapped.push(`${rule.domainName}.${key} -> ${rule.mcpTool}`);
      }
      const domainKeySet = new Set(domainKeys);
      for (const omittedKey of Object.keys(omitted)) {
        if (!domainKeySet.has(omittedKey) || mcpKeys.has(omittedKey)) staleOmissions.push(`${rule.domainName}.${omittedKey}`);
      }
    }
    expect(unmapped).toEqual([]);
    expect(staleOmissions).toEqual([]);
  });

  test("total tool count is 40 (<= 42), retired tools removed, and V3.2 open-object tools registered", () => {
    const names: readonly string[] = INKADE_TOOL_DEFINITIONS.map((t) => t.mcpName);
    expect(names.length).toBe(40);
    expect(new Set(names).size).toBe(40);
    for (const retired of ["list_tasks", "upsert_task", "create_highlight", "list_highlights", "get_space_schema", "upsert_space_schema"]) {
      expect(names).not.toContain(retired);
    }
    for (const added of ["discover_schema", "query_entities", "manage_entity_link", "manage_task", "delegate_task", "cancel_task", "manage_project", "manage_comment", "reply_comment_thread", "manage_object_type", "manage_object"]) {
      expect(names).toContain(added);
    }
  });

  test("pure Read/Write separation and parameter bloat/ID_PREFIXES invariants hold", () => {
    const knownPrefixes = new Set<string>(Object.values(ID_PREFIXES));
    for (const tool of INKADE_TOOL_DEFINITIONS) {
      expect(tool.annotations.readOnlyHint).toBe(!tool.mutating);
      if (tool.mutating) expect(tool.requiredPermission).not.toBe("read");

      const entries = Object.entries(tool.inputShape);
      const optCount = entries.filter(([, s]) => (s as z.ZodType).isOptional()).length;
      const schemaBytes = JSON.stringify(z.toJSONSchema(tool.inputSchema)).length;
      const base = LEGACY_BLOAT_BASELINES[tool.mcpName];
      expect(optCount).toBeLessThanOrEqual(base?.opt ?? 12);
      expect(schemaBytes).toBeLessThanOrEqual(base?.bytes ?? 4000);

      for (const [param, schema] of entries) {
        const desc = unwrapDescription(schema);
        expect(desc).toBeTruthy();
        const cited = [...(desc ?? "").matchAll(/\b([a-z]{2,8})_\*/g)].map((m) => m[1] ?? "");
        for (const prefix of cited) expect(knownPrefixes.has(prefix)).toBe(true);
        if (param.endsWith("Id") && !NON_PREFIXED_ID_PARAMS.has(param)) expect(cited.length).toBeGreaterThan(0);
      }
    }
  });

  test("discover_schema strictly returns guidance metadata without body text fields", () => {
    const outputJson = z.toJSONSchema(INKADE_TOOL_DEFINITIONS_BY_NAME.discover_schema.outputSchema) as {
      properties?: { guidanceDocs?: { items?: { properties?: Record<string, unknown> } } };
    };
    const itemProps = Object.keys(outputJson.properties?.guidanceDocs?.items?.properties ?? {});
    expect(itemProps.sort()).toEqual(["guidanceDocId", "ownerAttested", "scopeId", "scopeType", "title", "tokenEstimate", "trustTier"]);
    for (const forbidden of ["contentMarkdown", "contentText", "body", "bodyMarkdown", "markdown", "text", "guidanceText", "excerpt"]) {
      expect(itemProps).not.toContain(forbidden);
    }
  });

  test("toolsets, entity-type scope filter, strict binding schema, and instructions align with V2.5", () => {
    expect(MCP_TOOLSETS.values).toEqual(["core", "docs", "outline", "tasks", "projects", "comments", "entities", "ade", "artifacts", "admin"]);
    expect(MCP_TOOLSET_PROFILES.knowledge).toEqual(["core", "docs", "comments", "entities"]);
    expect(MCP_TOOLSET_PROFILES.daily).toEqual(["core", "docs", "outline", "tasks", "comments"]);
    expect(MCP_TOOLSET_PROFILES.execution).toEqual(["core", "tasks", "projects", "comments", "entities", "ade"]);
    expect(parseMcpToolsets("knowledge")).toEqual(["core", "docs", "comments", "entities"]);
    expect(parseMcpToolsets(" , , ")).toEqual(MCP_TOOLSETS.values);
    expect(parseMcpToolsets("core, , docs")).toEqual(["core", "docs"]);

    expect(filterToolSpecsByScope({ permission: "write", allowedEntityTypes: [] }, INKADE_TOOL_DEFINITIONS)).toEqual([]);
    const taskOnly = selectVisibleMcpTools({ permission: "write", allowedEntityTypes: ["task"] }, MCP_TOOLSETS.values, INKADE_TOOL_DEFINITIONS);
    expect(taskOnly.visible.some((t) => t.mcpName === "manage_task")).toBe(true);
    expect(taskOnly.visible.some((t) => t.mcpName === "upsert_document")).toBe(false);
    expect(taskOnly.hiddenByScope.has("manage_project")).toBe(true);

    expect(manageThreadBindingStrictSchema.safeParse({ action: "bind", targetType: "task", targetId: "tsk_1", externalThreadId: "ext_1", title: "Work" }).success).toBe(true);
    expect(manageThreadBindingStrictSchema.safeParse({ action: "cancel", bindingId: "bnd_1" }).success).toBe(true);
    expect(manageThreadBindingStrictSchema.safeParse({ action: "bind", targetType: "task" }).success).toBe(false);

    expect(INKADE_MCP_INSTRUCTIONS).toContain("inkade://entity/{type}/{id}");
    expect(INKADE_MCP_INSTRUCTIONS).toContain("inkade://project/{id}/context");
    expect(INKADE_MCP_INSTRUCTIONS).toContain("inkade://tasks/focus");
  });
});
