import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import {
  applyDocumentTemplateInputSchema,
  batchOutlineNodesInputSchema,
  claimThreadBindingInputSchema,
  createDocumentArtifactInputSchema,
  createDocumentHighlightInputSchema,
  createDocumentInputSchema,
  createOutlineNodeInputSchema,
  createSpaceInputSchema,
  createTaskInputSchema,
  createThreadBindingInputSchema,
  ingestClipUrlInputSchema,
  listAuditLogsQuerySchema,
  listTasksQuerySchema,
  listWorkspaceHighlightsQuerySchema,
  patchDocumentSectionInputSchema,
  pollWakeEventsInputSchema,
  rescheduleTaskInputSchema,
  scaffoldDocumentInputSchema,
  searchQueryInputSchema,
  semanticSearchInputSchema,
  updateDocumentArtifactInputSchema,
  updateDocumentInputSchema,
  updateSpaceInputSchema,
  updateTaskInputSchema,
  updateThreadBindingInputSchema,
  upsertSpacePropertySchemaInputSchema,
  validateDocumentArtifactInputSchema,
} from "../index.ts";
import {
  INKADE_TOOL_DEFINITIONS,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  type InkadeMcpToolName,
} from "./tools/index.ts";

interface DomainToMcpInputRule {
  readonly domainName: string;
  readonly domainSchema: z.ZodObject<z.ZodRawShape>;
  readonly mcpTool: InkadeMcpToolName;
  /**
   * Domain schema keys intentionally NOT mirrored verbatim in `mcpTool.inputShape`
   * (e.g. renamed into a consolidated workflow parameter, server-injected, or UI-only).
   * Adding a new domain field without exposing it OR documenting an omission fails this test.
   */
  readonly omitted?: Readonly<Record<string, string>> | undefined;
}

const DOMAIN_TO_MCP_INPUT_RULES: readonly DomainToMcpInputRule[] = [
  {
    domainName: "createSpaceInputSchema",
    domainSchema: createSpaceInputSchema,
    mcpTool: "ensure_space_path",
    omitted: {
      name: "Replaced by ordered multi-segment `path: string[]` in ensure_space_path",
    },
  },
  {
    domainName: "updateSpaceInputSchema",
    domainSchema: updateSpaceInputSchema,
    mcpTool: "update_space",
  },
  {
    domainName: "createDocumentInputSchema",
    domainSchema: createDocumentInputSchema,
    mcpTool: "upsert_document",
    omitted: {
      sourceMeta: "Internal clipper/ingestor metadata populated by clip_url / REST ingest, not authored manually by agents",
    },
  },
  {
    domainName: "updateDocumentInputSchema",
    domainSchema: updateDocumentInputSchema,
    mcpTool: "upsert_document",
    omitted: {
      sourceMeta: "Internal clipper/ingestor metadata managed by clip_url / REST ingest",
      triage: "Human Inbox triage state (archive/snooze/unread) managed in Web UI rather than agent doc writes",
      unreadAgentUpdate: "Server-managed badge flag toggled automatically on agent vs human writes",
    },
  },
  {
    domainName: "scaffoldDocumentInputSchema",
    domainSchema: scaffoldDocumentInputSchema,
    mcpTool: "scaffold_document",
  },
  {
    domainName: "patchDocumentSectionInputSchema",
    domainSchema: patchDocumentSectionInputSchema,
    mcpTool: "patch_document_section",
  },
  {
    domainName: "searchQueryInputSchema",
    domainSchema: searchQueryInputSchema,
    mcpTool: "search_documents",
  },
  {
    domainName: "semanticSearchInputSchema",
    domainSchema: semanticSearchInputSchema,
    mcpTool: "search_documents",
  },
  {
    domainName: "ingestClipUrlInputSchema",
    domainSchema: ingestClipUrlInputSchema,
    mcpTool: "clip_url",
  },
  {
    domainName: "upsertSpacePropertySchemaInputSchema",
    domainSchema: upsertSpacePropertySchemaInputSchema,
    mcpTool: "upsert_space_schema",
  },
  {
    domainName: "applyDocumentTemplateInputSchema",
    domainSchema: applyDocumentTemplateInputSchema,
    mcpTool: "create_from_template",
  },
  {
    domainName: "createOutlineNodeInputSchema",
    domainSchema: createOutlineNodeInputSchema,
    mcpTool: "append_outline_node",
    omitted: {
      orderKey: "Fractional index generated server-side; advanced callers use batch_mutate_outline",
      authorType: "Server-enforced as 'agent' on MCP calls",
      authorId: "Derived server-side from authenticated principal",
      mirrorOfNodeId: "Outline mirror pointers managed via UI/REST",
      sourceDocId: "Use upsert_task when attaching document provenance to a follow-up task",
      sourceHighlightId: "Use upsert_task when attaching highlight provenance to a follow-up task",
    },
  },
  {
    domainName: "batchOutlineNodesInputSchema",
    domainSchema: batchOutlineNodesInputSchema,
    mcpTool: "batch_mutate_outline",
  },
  {
    domainName: "listTasksQuerySchema",
    domainSchema: listTasksQuerySchema,
    mcpTool: "list_tasks",
  },
  {
    domainName: "createTaskInputSchema",
    domainSchema: createTaskInputSchema,
    mcpTool: "upsert_task",
    omitted: {
      contentMarkdown: "Canonicalized to `title` in MCP upsert_task",
      parentNodeId: "Use append_outline_node for nested outline task replies",
      parseQuickSyntax: "Disabled for structured MCP tool calls so typed fields are authoritative",
      referenceDate: "Only needed when parseQuickSyntax parses relative natural-language dates",
    },
  },
  {
    domainName: "updateTaskInputSchema",
    domainSchema: updateTaskInputSchema,
    mcpTool: "upsert_task",
    omitted: {
      contentMarkdown: "Canonicalized to `title` in MCP upsert_task",
      completed: "Canonicalized to `checked` in MCP upsert_task",
    },
  },
  {
    domainName: "rescheduleTaskInputSchema",
    domainSchema: rescheduleTaskInputSchema,
    mcpTool: "upsert_task",
    omitted: {
      nodeId: "Unified under `taskId` (accepts both nod_* and tsk_*) in MCP upsert_task",
    },
  },
  {
    domainName: "listWorkspaceHighlightsQuerySchema",
    domainSchema: listWorkspaceHighlightsQuerySchema,
    mcpTool: "list_highlights",
  },
  {
    domainName: "createDocumentHighlightInputSchema",
    domainSchema: createDocumentHighlightInputSchema,
    mcpTool: "create_highlight",
  },
  {
    domainName: "createThreadBindingInputSchema",
    domainSchema: createThreadBindingInputSchema,
    mcpTool: "manage_thread_binding",
    omitted: {
      runningSince: "Managed automatically by ThreadBindingService when transitioning to 'running'",
    },
  },
  {
    domainName: "updateThreadBindingInputSchema",
    domainSchema: updateThreadBindingInputSchema,
    mcpTool: "manage_thread_binding",
    omitted: {
      runningSince: "Managed automatically by ThreadBindingService on status transitions",
      lastSyncedAt: "Stamped server-side on every binding update",
    },
  },
  {
    domainName: "claimThreadBindingInputSchema",
    domainSchema: claimThreadBindingInputSchema,
    mcpTool: "manage_thread_binding",
  },
  {
    domainName: "pollWakeEventsInputSchema",
    domainSchema: pollWakeEventsInputSchema,
    mcpTool: "poll_wake_events",
  },
  {
    domainName: "validateDocumentArtifactInputSchema",
    domainSchema: validateDocumentArtifactInputSchema,
    mcpTool: "validate_document_artifact",
  },
  {
    domainName: "createDocumentArtifactInputSchema",
    domainSchema: createDocumentArtifactInputSchema,
    mcpTool: "upsert_document_artifact",
  },
  {
    domainName: "updateDocumentArtifactInputSchema",
    domainSchema: updateDocumentArtifactInputSchema,
    mcpTool: "upsert_document_artifact",
  },
  {
    domainName: "listAuditLogsQuerySchema",
    domainSchema: listAuditLogsQuerySchema,
    mcpTool: "get_audit_logs",
    omitted: {
      documentId: "Global audit overview filters by tokenId/decision/transport/action; per-doc history uses inspect_document_revisions",
      batchId: "Batch inspection/rollback is owned by Web/REST governance ledger",
    },
  },
];

describe("MCP V2 Domain-to-MCP Drift Guards", () => {
  test("every core domain input schema field is either exposed in MCP or explicitly accounted for", () => {
    const unmapped: string[] = [];
    const staleOmissions: string[] = [];

    for (const rule of DOMAIN_TO_MCP_INPUT_RULES) {
      const domainKeys = Object.keys(rule.domainSchema.shape);
      const mcpKeys = new Set(Object.keys(INKADE_TOOL_DEFINITIONS_BY_NAME[rule.mcpTool].inputShape));
      const omitted = rule.omitted ?? {};

      for (const key of domainKeys) {
        if (mcpKeys.has(key)) continue;
        const reason = omitted[key];
        if (!reason || reason.trim().length === 0) {
          unmapped.push(
            `${rule.domainName}.${key} -> missing from MCP tool "${rule.mcpTool}" (expose it or add an explicit omission rationale)`,
          );
        }
      }

      const domainKeySet = new Set(domainKeys);
      for (const omittedKey of Object.keys(omitted)) {
        if (!domainKeySet.has(omittedKey)) {
          staleOmissions.push(
            `${rule.domainName}.${omittedKey} is listed in omitted for "${rule.mcpTool}" but no longer exists on the domain schema`,
          );
        }
        if (mcpKeys.has(omittedKey)) {
          staleOmissions.push(
            `${rule.domainName}.${omittedKey} is listed in omitted for "${rule.mcpTool}" but IS now exposed in inputShape`,
          );
        }
      }
    }

    expect(unmapped).toEqual([]);
    expect(staleOmissions).toEqual([]);
  });

  test("pure Read/Write separation holds across every MCP V2 tool", () => {
    for (const tool of INKADE_TOOL_DEFINITIONS) {
      if (tool.mutating) {
        expect(tool.annotations.readOnlyHint).toBe(false);
        expect(tool.requiredPermission).not.toBe("read");
      } else {
        expect(tool.annotations.readOnlyHint).toBe(true);
      }
    }
  });
});
