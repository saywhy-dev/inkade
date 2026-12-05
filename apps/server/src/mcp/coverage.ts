import type { InkadeMcpToolName } from "@inkade/core";
import type { RestUseCaseOp } from "../application/dispatcher.ts";

export type RestOpMcpCoverageEntry =
  | {
      readonly status: "exposed";
      readonly mcpTool: InkadeMcpToolName;
      readonly note?: string | undefined;
    }
  | {
      readonly status: "rest_only";
      readonly reason: string;
    };

/**
 * Compile-time exhaustiveness registry linking every internal REST `RestUseCaseOp`
 * (`apps/server/src/application/dispatcher.ts`) to its agent-facing MCP V2 tool
 * (or an explicit `rest_only` rationale).
 *
 * Adding a new `RestUseCaseOp` without updating this table fails `bun run typecheck`,
 * preventing silent REST-vs-MCP capability drift while keeping both transports decoupled.
 */
export const REST_OP_MCP_COVERAGE = {
  whoami_scope: { status: "exposed", mcpTool: "whoami_scope" },
  list_spaces: { status: "exposed", mcpTool: "list_spaces" },
  create_space: {
    status: "exposed",
    mcpTool: "ensure_space_path",
    note: "Consolidated into idempotent 1-to-N ensure_space_path workflow",
  },
  update_space: { status: "exposed", mcpTool: "update_space" },
  get_space_schema: { status: "exposed", mcpTool: "get_space_schema" },
  upsert_space_schema: { status: "exposed", mcpTool: "upsert_space_schema" },
  list_templates: { status: "exposed", mcpTool: "list_templates" },
  create_from_template: { status: "exposed", mcpTool: "create_from_template" },
  search_documents: { status: "exposed", mcpTool: "search_documents" },
  semantic_search: {
    status: "exposed",
    mcpTool: "search_documents",
    note: "Unified under search_documents(mode: 'hybrid' | 'semantic' | 'keyword')",
  },
  get_document: { status: "exposed", mcpTool: "get_document" },
  create_document: {
    status: "exposed",
    mcpTool: "upsert_document",
    note: "Consolidated into idempotent upsert_document",
  },
  scaffold_document: { status: "exposed", mcpTool: "scaffold_document" },
  patch_document_section: { status: "exposed", mcpTool: "patch_document_section" },
  update_document: {
    status: "exposed",
    mcpTool: "upsert_document",
    note: "Consolidated into idempotent upsert_document",
  },
  trash_document: { status: "exposed", mcpTool: "trash_document" },
  list_revisions: {
    status: "exposed",
    mcpTool: "inspect_document_revisions",
    note: "Consolidated into inspect_document_revisions (omit fromVersion/toVersion)",
  },
  get_revision_diff: {
    status: "exposed",
    mcpTool: "inspect_document_revisions",
    note: "Consolidated into inspect_document_revisions (pass fromVersion/toVersion)",
  },
  get_daily_outline: { status: "exposed", mcpTool: "get_daily_outline" },
  append_outline_node: { status: "exposed", mcpTool: "append_outline_node" },
  update_outline_node: {
    status: "exposed",
    mcpTool: "batch_mutate_outline",
    note: "Consolidated into atomic batch_mutate_outline(operations: [{ op: 'update', ... }])",
  },
  batch_mutate_outline: { status: "exposed", mcpTool: "batch_mutate_outline" },
  bind_thread: {
    status: "exposed",
    mcpTool: "manage_thread_binding",
    note: "Consolidated into manage_thread_binding(action: 'bind')",
  },
  update_thread_binding: {
    status: "exposed",
    mcpTool: "manage_thread_binding",
    note: "Consolidated into manage_thread_binding(action: 'update')",
  },
  list_bound_threads: { status: "exposed", mcpTool: "list_bound_threads" },
  claim_thread_binding: {
    status: "exposed",
    mcpTool: "manage_thread_binding",
    note: "Consolidated into manage_thread_binding(action: 'claim')",
  },
  get_thread_binding: { status: "exposed", mcpTool: "get_thread_binding" },
  request_human_decision: { status: "exposed", mcpTool: "request_human_decision" },
  poll_wake_events: { status: "exposed", mcpTool: "poll_wake_events" },
  clip_url: { status: "exposed", mcpTool: "clip_url" },
  reschedule_task: {
    status: "exposed",
    mcpTool: "upsert_task",
    note: "Consolidated into upsert_task(taskId, scheduledDate, ...)",
  },
  list_highlights: { status: "exposed", mcpTool: "list_highlights" },
  create_highlight: { status: "exposed", mcpTool: "create_highlight" },
  list_comment_threads: {
    status: "exposed",
    mcpTool: "list_highlights",
    note: "Consolidated into list_highlights(documentId, includeComments: true)",
  },
  get_audit_logs: { status: "exposed", mcpTool: "get_audit_logs" },
  list_context_packs: {
    status: "exposed",
    mcpTool: "get_context_pack",
    note: "Consolidated into get_context_pack (omit slug)",
  },
  read_context_pack: {
    status: "exposed",
    mcpTool: "get_context_pack",
    note: "Consolidated into get_context_pack (pass slug)",
  },
  get_viewer_context: { status: "exposed", mcpTool: "get_viewer_context" },
  create_document_artifact: {
    status: "exposed",
    mcpTool: "upsert_document_artifact",
    note: "Consolidated into upsert_document_artifact (omit artifactId)",
  },
  update_document_artifact: {
    status: "exposed",
    mcpTool: "upsert_document_artifact",
    note: "Consolidated into upsert_document_artifact (pass artifactId + ifMatchSha256)",
  },
  validate_document_artifact: { status: "exposed", mcpTool: "validate_document_artifact" },
} as const satisfies Record<RestUseCaseOp, RestOpMcpCoverageEntry>;
