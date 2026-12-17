import type { InkadeMcpToolName } from "@inkade/core";
import { REST_ROUTE_KERNEL_COVERAGE } from "./coverage-routes.ts";
import { SHOW_INKADE_VIEW_TOOL_NAME } from "./mcp-apps.ts";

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

export type RestRouteMcpCoverageEntry =
  | {
      readonly status: "exposed";
      readonly mcpTool: InkadeMcpToolName | typeof SHOW_INKADE_VIEW_TOOL_NAME;
      readonly note?: string | undefined;
    }
  | {
      readonly status: "rest_only";
      readonly reason: string;
    };

/**
 * Registry linking every historical REST write operation name to its agent-facing MCP V2 tool
 * (or an explicit `rest_only` rationale). The map is its own source of truth: adding a REST
 * operation means adding a row here.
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
  list_templates: { status: "exposed", mcpTool: "list_templates" },
  create_from_template: { status: "exposed", mcpTool: "create_from_template" },
  search_documents: { status: "exposed", mcpTool: "search_documents" },
  semantic_search: { status: "exposed", mcpTool: "search_documents", note: "Unified under search_documents(mode: 'hybrid' | 'semantic' | 'keyword')" },
  get_document: { status: "exposed", mcpTool: "get_document" },
  create_document: { status: "exposed", mcpTool: "upsert_document", note: "Consolidated into idempotent upsert_document" },
  scaffold_document: { status: "exposed", mcpTool: "scaffold_document" },
  patch_document_section: { status: "exposed", mcpTool: "patch_document_section" },
  update_document: { status: "exposed", mcpTool: "upsert_document", note: "Consolidated into idempotent upsert_document" },
  trash_document: { status: "exposed", mcpTool: "trash_document" },
  list_revisions: { status: "exposed", mcpTool: "inspect_document_revisions", note: "Consolidated into inspect_document_revisions (omit fromVersion/toVersion)" },
  get_revision_diff: { status: "exposed", mcpTool: "inspect_document_revisions", note: "Consolidated into inspect_document_revisions (pass fromVersion/toVersion)" },
  get_daily_outline: { status: "exposed", mcpTool: "get_daily_outline" },
  ensure_daily_outline: {
    status: "rest_only",
    reason: "Idempotent Daily creation is a UI deep-link write; MCP agents create via outline writes.",
  },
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
    mcpTool: "manage_task",
    note: "Consolidated into manage_task(action: 'update', taskId, scheduledDate)",
  },
  list_comment_threads: {
    status: "exposed",
    mcpTool: "manage_comment",
    note: "Consolidated into manage_comment(action: 'list')",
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
  list_object_types: { status: "exposed", mcpTool: "manage_object_type", note: "manage_object_type(action: 'list')" },
  get_object_type: { status: "exposed", mcpTool: "manage_object_type", note: "manage_object_type(action: 'get')" },
  create_object_type: { status: "exposed", mcpTool: "manage_object_type", note: "manage_object_type(action: 'create')" },
  update_object_type: { status: "exposed", mcpTool: "manage_object_type", note: "manage_object_type(action: 'update')" },
  delete_object_type: { status: "exposed", mcpTool: "manage_object_type", note: "manage_object_type(action: 'delete')" },
  list_objects: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'list')" },
  get_object: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'get')" },
  create_object: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'create')" },
  update_object: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'update')" },
  trash_object: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'trash')" },
  restore_object: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'restore')" },
  hard_delete_object: { status: "exposed", mcpTool: "manage_object", note: "manage_object(action: 'hard_delete')" },
} as const satisfies Record<string, RestOpMcpCoverageEntry>;

/**
 * Exhaustive route-level parity manifest mapping every mounted HTTP endpoint (`METHOD /path`)
 * in `createInkadeApp()` to its MCP V2 tool or an explicit `rest_only` rationale.
 * Verified dynamically against `app.routes` in `drift-guard.test.ts`.
 */
export const REST_ROUTE_MCP_COVERAGE = {
  // Public & bootstrap transport endpoints
  "GET /api/v1/health": { status: "rest_only", reason: "Infrastructure readiness probe" },
  "POST /internal/shutdown": { status: "rest_only", reason: "Tauri desktop sidecar graceful shutdown endpoint" },
  "GET /api/v1/bootstrap": { status: "rest_only", reason: "Owner onboarding status for Web/Desktop UI" },
  "GET /api/v1/session/boot": {
    status: "rest_only",
    reason: "Single-round-trip Web/Mobile session bootstrap aggregating public onboarding status with optional scoped whoami, spaces, and workspace summary",
  },
  "POST /api/v1/bootstrap/setup": { status: "rest_only", reason: "One-time owner registration endpoint" },
  "GET /api/v1/public/shares/:token": { status: "rest_only", reason: "Public unauthenticated share-link viewer" },
  "GET /api/v1/public/shares/:token/attachments/:id": { status: "rest_only", reason: "Public share-scoped inline attachment download for unauthenticated viewers" },
  "GET /api/v1/public/sites/:slug": { status: "rest_only", reason: "Public Digital Garden index JSON" },
  "GET /api/v1/public/sites/:slug/docs/:docSlug": { status: "rest_only", reason: "Public Digital Garden page JSON" },
  "GET /api/v1/public/sites/:slug/docs/:docSlug/attachments/:id": { status: "rest_only", reason: "Public Digital Garden page-scoped inline attachment download" },
  "GET /site/:slug/feed.xml": { status: "rest_only", reason: "Public RSS/Atom feed for Digital Garden subscribers" },
  "GET /sandbox/:ticket": { status: "rest_only", reason: "Dual-origin sandbox HTML document runtime for iframe host" },
  "POST /api/v1/ingest/:webhookToken": { status: "rest_only", reason: "Unauthenticated external webhook ingest sink" },
  "POST /api/v1/auth/embed-ticket": { status: "rest_only", reason: "Web/IDE embed ticket minting" },
  "POST /api/v1/auth/embed-ticket/exchange": { status: "rest_only", reason: "Embed ticket exchange for scoped session" },
  "GET /api/v1/whoami": REST_OP_MCP_COVERAGE.whoami_scope,

  // Multi-workspace SaaS tenant governance, invitations & account security
  "GET /api/v1/workspaces": { status: "rest_only", reason: "Multi-workspace SaaS tenant switcher for authenticated human users" },
  "POST /api/v1/workspaces": { status: "rest_only", reason: "Human workspace provisioning in Web/Mobile/Desktop UI" },
  "PATCH /api/v1/workspaces/:id": { status: "rest_only", reason: "Workspace owner/admin rename governance UI" },
  "DELETE /api/v1/workspaces/:id": { status: "rest_only", reason: "Workspace owner deletion governance UI" },
  "GET /api/v1/workspaces/:id/members": { status: "rest_only", reason: "Workspace membership roster UI" },
  "PATCH /api/v1/workspaces/:id/members/:userId": { status: "rest_only", reason: "Workspace member RBAC governance UI" },
  "DELETE /api/v1/workspaces/:id/members/:userId": { status: "rest_only", reason: "Workspace member removal and self-leave governance UI" },
  "GET /api/v1/workspaces/:id/invitations": { status: "rest_only", reason: "Workspace invitation audit and management UI" },
  "POST /api/v1/workspaces/:id/invitations": { status: "rest_only", reason: "Workspace invitation issuance UI" },
  "DELETE /api/v1/workspaces/:id/invitations/:invitationId": { status: "rest_only", reason: "Workspace invitation revocation UI" },
  "GET /api/v1/invitations/:token": { status: "rest_only", reason: "Public unauthenticated workspace invitation preview page" },
  "POST /api/v1/invitations/:token/accept": { status: "rest_only", reason: "Authenticated human invitation acceptance flow" },
  "GET /api/v1/account/sessions": { status: "rest_only", reason: "User active authentication session management UI" },
  "DELETE /api/v1/account/sessions/:sessionId": { status: "rest_only", reason: "User active session revocation security UI" },
  "POST /api/v1/account/change-password": { status: "rest_only", reason: "User credential password rotation security UI" },

  // Workspace overview & spaces / templates / views / public sites
  "GET /api/v1/workspace/summary": { status: "exposed", mcpTool: "list_spaces", note: "Agent reads spaces + document stats via list_spaces / list_documents" },
  "GET /api/v1/workspace/storage-buckets": { status: "rest_only", reason: "Owner UI storage & cleanup telemetry" },
  "GET /api/v1/workspace/graph": { status: "rest_only", reason: "Interactive workspace knowledge-graph visualization payload" },
  "GET /api/v1/spaces": REST_OP_MCP_COVERAGE.list_spaces,
  "GET /api/v1/spaces/schemas": { status: "exposed", mcpTool: "discover_schema", note: "Agents query schemas via discover_schema" },
  "POST /api/v1/spaces": REST_OP_MCP_COVERAGE.create_space,
  "GET /api/v1/spaces/:id": { status: "exposed", mcpTool: "list_spaces", note: "Space metadata included in list_spaces / discover_schema" },
  "GET /api/v1/spaces/:id/summary": { status: "exposed", mcpTool: "list_spaces", note: "Space stats and summary counters read via list_spaces / list_documents" },
  "GET /api/v1/spaces/:id/schema": {
    status: "exposed",
    mcpTool: "discover_schema",
    note: "Consolidated into discover_schema",
  },
  "PUT /api/v1/spaces/:id/schema": {
    status: "rest_only",
    reason: "Property schema authoring is an owner/UI governance action; agents inspect schemas via discover_schema.",
  },
  "PATCH /api/v1/spaces/:id": REST_OP_MCP_COVERAGE.update_space,
  "POST /api/v1/spaces/:id/archive": { status: "exposed", mcpTool: "update_space", note: "Archived flag mutated via update_space" },
  "GET /api/v1/templates": REST_OP_MCP_COVERAGE.list_templates,
  "POST /api/v1/templates": { status: "rest_only", reason: "Owner template authoring in Web/Desktop UI" },
  "PATCH /api/v1/templates/:id": { status: "rest_only", reason: "Owner template authoring in Web/Desktop UI" },
  "DELETE /api/v1/templates/:id": { status: "rest_only", reason: "Owner template management in Web/Desktop UI" },
  "POST /api/v1/templates/:id/apply": REST_OP_MCP_COVERAGE.create_from_template,
  "GET /api/v1/saved-views": { status: "rest_only", reason: "Interactive Saved View queries live in Web/Desktop UI" },
  "POST /api/v1/saved-views": { status: "rest_only", reason: "Owner Saved View authoring in Web/Desktop UI" },
  "PATCH /api/v1/saved-views/:id": { status: "rest_only", reason: "Owner Saved View authoring in Web/Desktop UI" },
  "DELETE /api/v1/saved-views/:id": { status: "rest_only", reason: "Owner Saved View management in Web/Desktop UI" },
  "POST /api/v1/views/query": { status: "exposed", mcpTool: "query_entities", note: "Agents query workspace entities via query_entities" },
  "GET /api/v1/public-sites": { status: "rest_only", reason: "Owner Digital Garden publishing console" },
  "POST /api/v1/public-sites": { status: "rest_only", reason: "Owner Digital Garden publishing console" },
  "PATCH /api/v1/public-sites/:id": { status: "rest_only", reason: "Owner Digital Garden publishing console" },
  "DELETE /api/v1/public-sites/:id": { status: "rest_only", reason: "Owner Digital Garden publishing console" },
  "GET /api/v1/public-sites/:id/export.zip": { status: "rest_only", reason: "Binary static-site zip download" },

  // Documents & revisions & graph & import/export
  "GET /api/v1/documents": { status: "exposed", mcpTool: "list_documents" },
  "POST /api/v1/documents": REST_OP_MCP_COVERAGE.create_document,
  "POST /api/v1/documents/scaffold": REST_OP_MCP_COVERAGE.scaffold_document,
  "GET /api/v1/documents/daily/:date": REST_OP_MCP_COVERAGE.get_daily_outline,
  "POST /api/v1/documents/daily/:date": REST_OP_MCP_COVERAGE.ensure_daily_outline,
  "GET /api/v1/documents/:id": REST_OP_MCP_COVERAGE.get_document,
  "PATCH /api/v1/documents/:id": REST_OP_MCP_COVERAGE.update_document,
  "DELETE /api/v1/documents/:id": { status: "exposed", mcpTool: "trash_document", note: "Soft trash via trash_document; hard delete blocked/UI-only" },
  "POST /api/v1/documents/:id/patch-section": REST_OP_MCP_COVERAGE.patch_document_section,
  "GET /api/v1/documents/:id/revisions": REST_OP_MCP_COVERAGE.list_revisions,
  "GET /api/v1/documents/:id/revisions/diff": REST_OP_MCP_COVERAGE.get_revision_diff,
  "POST /api/v1/documents/:id/revisions/:version/restore": { status: "rest_only", reason: "Human rollback workflow in Web UI (plus REST audit rollback)" },
  "POST /api/v1/documents/:id/trash": REST_OP_MCP_COVERAGE.trash_document,
  "POST /api/v1/documents/:id/restore": { status: "rest_only", reason: "Human trash restoration in Web UI" },
  "POST /api/v1/documents/:id/read-agent-update": { status: "rest_only", reason: "Human UI receipt acknowledgment for agent edits" },
  "GET /api/v1/documents/:id/backlinks": { status: "exposed", mcpTool: "search_documents", note: "Backlink discovery consolidated into search & document wikilinks" },
  "GET /api/v1/documents/:id/unlinked-mentions": { status: "rest_only", reason: "Web inspector panel suggestion engine" },
  "GET /api/v1/documents/:id/graph": { status: "rest_only", reason: "Interactive local graph visualization in Web UI" },
  "POST /api/v1/documents/:id/link-target": { status: "exposed", mcpTool: "upsert_document", note: "Links authored directly in document Markdown via upsert_document" },
  "GET /api/v1/documents/:id/related": { status: "exposed", mcpTool: "search_documents", note: "Related discovery via semantic search_documents" },
  "GET /api/v1/documents/:id/export": { status: "rest_only", reason: "Browser binary/file download (Markdown / DOCX)" },
  "POST /api/v1/documents/import-docx": { status: "rest_only", reason: "Binary DOCX upload from browser/desktop" },
  "GET /api/v1/export/zip": { status: "rest_only", reason: "Workspace full backup binary zip export" },
  "POST /api/v1/import/preview": { status: "rest_only", reason: "Interactive Import Hub multi-step wizard" },
  "POST /api/v1/import/commit": { status: "rest_only", reason: "Interactive Import Hub multi-step wizard" },

  // Comments (entity comments & marginalia)
  "GET /api/v1/highlights": { status: "exposed", mcpTool: "manage_comment" },
  "GET /api/v1/documents/:id/highlights": {
    status: "exposed",
    mcpTool: "manage_comment",
    note: "Consolidated into manage_comment(action: 'list')",
  },
  "POST /api/v1/documents/:id/highlights": {
    status: "exposed",
    mcpTool: "manage_comment",
    note: "Consolidated into manage_comment(action: 'create')",
  },
  "PATCH /api/v1/highlights/:id": { status: "rest_only", reason: "Human annotation positioning/color updates in Web UI" },
  "DELETE /api/v1/highlights/:id": { status: "rest_only", reason: "Human annotation deletion in Web UI" },
  "GET /api/v1/documents/:id/comment-threads": REST_OP_MCP_COVERAGE.list_comment_threads,
  "GET /api/v1/highlights/:id/comments": REST_OP_MCP_COVERAGE.list_comment_threads,
  "POST /api/v1/highlights/:id/comments": { status: "exposed", mcpTool: "reply_comment_thread" },
  "POST /api/v1/documents/:id/highlights/batch-send": { status: "rest_only", reason: "Human UI action routing pending comments to an agent thread" },
  "POST /api/v1/highlights/:id/send-to-agent": { status: "rest_only", reason: "Human UI action routing one comment highlight to an agent thread" },
  "POST /api/v1/highlights/:id/resolve": { status: "exposed", mcpTool: "reply_comment_thread", note: "Agents resolve comment threads via reply_comment_thread(resolve: true)" },
  "POST /api/v1/highlights/:id/reopen": { status: "rest_only", reason: "Human reopening resolved annotation threads in Web UI" },

  // Share links & attachments
  "GET /api/v1/share-links": { status: "rest_only", reason: "Owner public share management UI" },
  "POST /api/v1/share-links": { status: "rest_only", reason: "Owner public share management UI" },
  "DELETE /api/v1/share-links/:id": { status: "rest_only", reason: "Owner public share revocation UI" },
  "GET /api/v1/attachments": { status: "rest_only", reason: "Media library management in Web UI" },
  "POST /api/v1/attachments/cleanup-orphans": { status: "rest_only", reason: "Owner storage cleanup control" },
  "POST /api/v1/attachments": { status: "exposed", mcpTool: "create_upload_url", note: "Agents request upload instructions via create_upload_url" },
  "GET /api/v1/attachments/:id": { status: "rest_only", reason: "Binary attachment metadata inspection in UI" },
  "PATCH /api/v1/attachments/:id": { status: "rest_only", reason: "Owner/UI attachment document binding" },
  "POST /api/v1/attachments/:id/extract-text": { status: "rest_only", reason: "OCR/text indexing pipeline hook" },
  "GET /api/v1/attachments/:id/download": { status: "rest_only", reason: "Binary HTTP file stream" },
  "GET /api/v1/tags": { status: "exposed", mcpTool: "list_documents", note: "Document tags indexed on list_documents; tag metadata governance stays in UI/REST" },
  "PATCH /api/v1/tags/:tag": { status: "rest_only", reason: "Owner workspace tag styling & atomic rename governance UI" },
  "DELETE /api/v1/tags/:tag": { status: "rest_only", reason: "Owner workspace tag cleanup UI" },
  "GET /api/v1/inbox/feed": { status: "exposed", mcpTool: "list_documents", note: "Unified inbox triage/thread/comment feed backed by list_documents & poll_wake_events" },

  // Tasks & calendar
  "GET /api/v1/tasks": { status: "exposed", mcpTool: "query_entities" },
  "POST /api/v1/tasks": { status: "exposed", mcpTool: "manage_task" },
  "PATCH /api/v1/tasks/:taskId": { status: "exposed", mcpTool: "manage_task" },
  "POST /api/v1/tasks/reschedule": REST_OP_MCP_COVERAGE.reschedule_task,
  "POST /api/v1/tasks/batch-update": { status: "exposed", mcpTool: "manage_task", note: "Task updates exposed via manage_task" },
  "GET /api/v1/calendar-subscriptions": { status: "rest_only", reason: "Owner ICS calendar integration UI" },
  "POST /api/v1/calendar-subscriptions": { status: "rest_only", reason: "Owner ICS calendar integration UI" },
  "PATCH /api/v1/calendar-subscriptions/:subscriptionId": { status: "rest_only", reason: "Owner ICS calendar integration UI" },
  "DELETE /api/v1/calendar-subscriptions/:subscriptionId": { status: "rest_only", reason: "Owner ICS calendar integration UI" },
  "POST /api/v1/calendar-subscriptions/:subscriptionId/refresh": { status: "rest_only", reason: "Owner ICS feed refresh trigger" },
  "GET /api/v1/calendar-events": { status: "rest_only", reason: "Daily schedule ICS grid for Web/Desktop UI" },
  "GET /api/v1/calendar/schedule-overview": { status: "rest_only", reason: "Unified Agenda range projection (scoped tasks + external ICS events) for Web/Desktop UI" },
  "GET /api/v1/calendar/feed.ics": { status: "rest_only", reason: "Outbound read-only ICS subscription feed; external calendar clients cannot call MCP tools" },
  "POST /api/v1/calendar/feed-token": { status: "rest_only", reason: "Admin-governed issuance of expiring, feed-only ICS subscription credentials" },

  // Outline nodes
  "GET /api/v1/documents/:id/nodes": REST_OP_MCP_COVERAGE.get_document,
  "POST /api/v1/outline-nodes": REST_OP_MCP_COVERAGE.append_outline_node,
  "POST /api/v1/outline-nodes/batch": REST_OP_MCP_COVERAGE.batch_mutate_outline,
  "POST /api/v1/outline-nodes/rollover": { status: "rest_only", reason: "Interactive Daily Note task rollover UI" },
  "GET /api/v1/outline-nodes/search": { status: "exposed", mcpTool: "search_documents", note: "Outline node search included in search_documents" },
  "POST /api/v1/outline-nodes/:id/mirror": { status: "exposed", mcpTool: "batch_mutate_outline", note: "Outline node mirroring supported via batch_mutate_outline" },
  "PATCH /api/v1/outline-nodes/:id": REST_OP_MCP_COVERAGE.update_outline_node,
  "DELETE /api/v1/outline-nodes/:id": { status: "exposed", mcpTool: "batch_mutate_outline", note: "Delete operation supported in batch_mutate_outline" },
  "POST /api/v1/outline-nodes/:id/move": { status: "exposed", mcpTool: "batch_mutate_outline", note: "Move operation supported in batch_mutate_outline" },
  "POST /api/v1/outline-nodes/:id/promote": { status: "rest_only", reason: "Human interactive subtree-to-article refactoring UI" },

  // ADE threads, bridge sessions & wake events
  "GET /api/v1/thread-bindings": REST_OP_MCP_COVERAGE.list_bound_threads,
  "GET /api/v1/thread-bindings/:id": REST_OP_MCP_COVERAGE.get_thread_binding,
  "POST /api/v1/thread-bindings": REST_OP_MCP_COVERAGE.bind_thread,
  "PATCH /api/v1/thread-bindings/:id": REST_OP_MCP_COVERAGE.update_thread_binding,
  "DELETE /api/v1/thread-bindings/:id": { status: "rest_only", reason: "Human thread unbinding cleanup in UI" },
  "POST /api/v1/thread-bindings/request-decision": REST_OP_MCP_COVERAGE.request_human_decision,
  "POST /api/v1/thread-bindings/:id/claim": REST_OP_MCP_COVERAGE.claim_thread_binding,
  "POST /api/v1/thread-bindings/:id/approve": { status: "rest_only", reason: "Human-only approval resolution surface (prevent self-approval by agent)" },
  "POST /api/v1/thread-bindings/:id/undo-approval": { status: "rest_only", reason: "Human-only approval reversal surface with write permission and audit" },
  "POST /api/v1/thread-bindings/:id/retry": { status: "rest_only", reason: "Human retry transition that queues thread binding and dispatches wake" },
  "POST /api/v1/thread-bindings/:id/complete": { status: "rest_only", reason: "Human completion transition in Threads UI" },
  "POST /api/v1/thread-bindings/:id/archive": { status: "rest_only", reason: "Human archive transition in Threads/Inbox UI" },
  "POST /api/v1/thread-bindings/:id/steer": { status: "rest_only", reason: "Human steering note delivery into bound thread" },
  "POST /api/v1/wake/sessions/heartbeat": { status: "rest_only", reason: "ADE host bridge daemon heartbeat" },
  "GET /api/v1/wake/sessions": { status: "rest_only", reason: "UI display of connected ADE host daemons" },
  "POST /api/v1/wake/poll": REST_OP_MCP_COVERAGE.poll_wake_events,
  "GET /api/v1/wake/wait": REST_OP_MCP_COVERAGE.poll_wake_events,
  "POST /api/v1/wake/:id/ack": { status: "exposed", mcpTool: "poll_wake_events", note: "Ack handled via markDelivered/acknowledge in poll_wake_events" },

  // Clipper, search, AI & maintenance
  "GET /api/v1/clips/lookup": { status: "rest_only", reason: "Browser extension duplicate-URL preflight check" },
  "POST /api/v1/clips/ingest-url": REST_OP_MCP_COVERAGE.clip_url,
  "GET /api/v1/search": REST_OP_MCP_COVERAGE.search_documents,
  "POST /api/v1/search/semantic": REST_OP_MCP_COVERAGE.semantic_search,
  "POST /api/v1/search/contextual-related": { status: "exposed", mcpTool: "search_documents", note: "Contextual matching backed by semantic search_documents" },
  "GET /api/v1/search/index-status": { status: "rest_only", reason: "Admin/UI semantic index diagnostic telemetry" },
  "POST /api/v1/search/reindex": { status: "rest_only", reason: "Admin background semantic reindex trigger" },
  "GET /api/v1/ai/settings": { status: "rest_only", reason: "Owner AI provider credentials configuration (secret masking)" },
  "PUT /api/v1/ai/settings": { status: "rest_only", reason: "Owner AI provider credentials configuration" },
  "POST /api/v1/ai/test-embedding": { status: "rest_only", reason: "Owner settings test probe" },
  "POST /api/v1/ai/rewrite/stream": { status: "rest_only", reason: "Interactive inline SSE editor rewrite stream" },
  "POST /api/v1/ask": { status: "rest_only", reason: "Human interactive Q&A stream over workspace sources" },
  "GET /api/v1/preferences": { status: "rest_only", reason: "User/principal UI preferences" },
  "PATCH /api/v1/preferences": { status: "rest_only", reason: "User/principal UI preferences" },
  "POST /api/v1/maintenance/health-scan": { status: "rest_only", reason: "Owner workspace hygiene scanner UI" },
  "POST /api/v1/maintenance/health-apply": { status: "rest_only", reason: "Owner workspace hygiene remediation action" },

  // Admin, tokens, rules & audit rollback
  "GET /api/v1/tokens": { status: "rest_only", reason: "Owner API token governance (never delegated to agent tokens)" },
  "POST /api/v1/tokens": { status: "rest_only", reason: "Owner API token creation" },
  "PATCH /api/v1/tokens/:id": { status: "rest_only", reason: "Owner API token scope management" },
  "POST /api/v1/tokens/:id/revoke": { status: "rest_only", reason: "Owner API token revocation" },
  "POST /api/v1/tokens/self/revoke": { status: "rest_only", reason: "Caller self-revocation of its own presented device token on sign-out" },
  "GET /api/v1/scope-rules": { status: "rest_only", reason: "Owner workspace path-to-scope binding rules" },
  "POST /api/v1/scope-rules/match": { status: "rest_only", reason: "ADE launcher project-root scope resolution" },
  "POST /api/v1/scope-rules": { status: "rest_only", reason: "Owner scope rule authoring" },
  "PATCH /api/v1/scope-rules/:id": { status: "rest_only", reason: "Owner scope rule editing" },
  "DELETE /api/v1/scope-rules/:id": { status: "rest_only", reason: "Owner scope rule deletion" },
  "GET /api/v1/audit-logs": REST_OP_MCP_COVERAGE.get_audit_logs,
  "POST /api/v1/audit-logs/:id/rollback": { status: "rest_only", reason: "Human-controlled rollback of audited agent actions" },
  "GET /api/v1/audit-batches": { status: "rest_only", reason: "Human-controlled batch rollback inspection" },
  "POST /api/v1/audit/batches/:batchId/rollback": { status: "rest_only", reason: "Human-controlled rollback of batch revisions" },

  // Artifacts, context packs, briefings, PDF & feeds
  "GET /api/v1/documents/:id/artifacts": { status: "exposed", mcpTool: "get_document", note: "Document artifacts readable with document context" },
  "POST /api/v1/documents/:id/artifacts": REST_OP_MCP_COVERAGE.create_document_artifact,
  "GET /api/v1/artifacts/runtime-config": { status: "rest_only", reason: "Web iframe dual-origin runtime status check" },
  "POST /api/v1/artifacts/validate": REST_OP_MCP_COVERAGE.validate_document_artifact,
  "GET /api/v1/artifacts/:id": { status: "exposed", mcpTool: "upsert_document_artifact", note: "Artifacts returned/updated via upsert_document_artifact" },
  "PATCH /api/v1/artifacts/:id": REST_OP_MCP_COVERAGE.update_document_artifact,
  "DELETE /api/v1/artifacts/:id": { status: "rest_only", reason: "Human artifact soft-delete in Web UI" },
  "POST /api/v1/artifacts/:id/comments": { status: "rest_only", reason: "Interactive UI sandbox widget comment submission" },
  "GET /api/v1/context-packs": REST_OP_MCP_COVERAGE.list_context_packs,
  "POST /api/v1/context-packs": { status: "rest_only", reason: "Owner context-pack rule builder UI" },
  "POST /api/v1/context-packs/render-adhoc": { status: "rest_only", reason: "Ephemeral fail-closed context export for ordinary read-principals; no persisted pack or agent tool" },
  "GET /api/v1/context-packs/:slug": REST_OP_MCP_COVERAGE.read_context_pack,
  "PATCH /api/v1/context-packs/:id": { status: "rest_only", reason: "Owner context-pack rule editing" },
  "DELETE /api/v1/context-packs/:id": { status: "rest_only", reason: "Owner context-pack deletion" },
  "GET /api/v1/connect/status": { status: "rest_only", reason: "IDE Connect onboarding status in UI" },
  "GET /api/v1/connect/plugins/archive": { status: "rest_only", reason: "Downloadable IDE plugin zip bundle" },
  "GET /api/v1/briefings/jobs": { status: "rest_only", reason: "Owner scheduled briefings manager UI" },
  "POST /api/v1/briefings/jobs": { status: "rest_only", reason: "Owner scheduled briefings manager UI" },
  "GET /api/v1/briefings/jobs/:id": { status: "rest_only", reason: "Owner scheduled briefings manager UI" },
  "PATCH /api/v1/briefings/jobs/:id": { status: "rest_only", reason: "Owner scheduled briefings manager UI" },
  "DELETE /api/v1/briefings/jobs/:id": { status: "rest_only", reason: "Owner scheduled briefings manager UI" },
  "POST /api/v1/briefings/jobs/:id/run": { status: "rest_only", reason: "Owner manual briefing run trigger" },
  "GET /api/v1/briefings/runs": { status: "rest_only", reason: "Owner briefing run log viewer" },
  "POST /api/v1/briefings/runs/:runId/dismiss": { status: "rest_only", reason: "Owner briefing banner dismissal" },
  "GET /api/v1/pdf-assets": { status: "rest_only", reason: "PDF library browser in Web UI" },
  "POST /api/v1/pdf/upload": { status: "rest_only", reason: "Binary PDF upload & page indexing in Web/Desktop UI" },
  "GET /api/v1/documents/:id/pdf-asset": { status: "rest_only", reason: "PDF workspace metadata lookup for Web reader" },
  "GET /api/v1/pdf-assets/:assetId": { status: "rest_only", reason: "PDF workspace metadata lookup for Web reader" },
  "GET /api/v1/pdf-assets/:assetId/file": { status: "rest_only", reason: "Binary PDF HTTP Range stream" },
  "POST /api/v1/pdf-assets/:assetId/annotations": { status: "rest_only", reason: "Interactive PDF viewer highlight annotation UI" },
  "PATCH /api/v1/pdf-assets/:assetId/annotations/:annotationId": { status: "rest_only", reason: "Interactive PDF viewer highlight annotation UI" },
  "DELETE /api/v1/pdf-assets/:assetId/annotations/:annotationId": { status: "rest_only", reason: "Interactive PDF viewer highlight annotation UI" },
  "POST /api/v1/pdf-assets/:assetId/distill-page": { status: "rest_only", reason: "Interactive PDF page AI distillation UI button" },
  "GET /api/v1/rss-feeds": { status: "rest_only", reason: "Owner RSS feed subscriptions console" },
  "POST /api/v1/rss-feeds": { status: "rest_only", reason: "Owner RSS feed subscriptions console" },
  "PATCH /api/v1/rss-feeds/:id": { status: "rest_only", reason: "Owner RSS feed subscriptions console" },
  "DELETE /api/v1/rss-feeds/:id": { status: "rest_only", reason: "Owner RSS feed subscriptions console" },
  "POST /api/v1/rss-feeds/:id/sync": { status: "rest_only", reason: "Owner RSS feed sync trigger" },
  "POST /api/v1/rss-feeds/sync": { status: "rest_only", reason: "Owner RSS feed sync trigger" },
  "GET /api/v1/ingest-webhooks": { status: "rest_only", reason: "Owner inbound webhook credential console" },
  "POST /api/v1/ingest-webhooks": { status: "rest_only", reason: "Owner inbound webhook credential console" },
  "PATCH /api/v1/ingest-webhooks/:id": { status: "rest_only", reason: "Owner inbound webhook credential console" },
  "DELETE /api/v1/ingest-webhooks/:id": { status: "rest_only", reason: "Owner inbound webhook credential console" },
  "POST /api/v1/ingest/audio": { status: "rest_only", reason: "Binary voice-memo audio upload & Whisper pipeline" },

  // Realtime & Embed v1 transports
  "GET /api/v1/viewer-context": REST_OP_MCP_COVERAGE.get_viewer_context,
  "POST /api/v1/viewer-context": { status: "rest_only", reason: "Web/Desktop UI heartbeat reporting active document" },
  "POST /api/v1/embed/command": { status: "exposed", mcpTool: SHOW_INKADE_VIEW_TOOL_NAME, note: "ADE host-to-WebView navigation command relay" },
  "POST /api/v1/embed/shell-event": { status: "rest_only", reason: "Embedded WebView-to-host shell event relay" },
  "POST /api/v1/sync/push": { status: "rest_only", reason: "Client offline sync engine batched mutation push transport" },
  "POST /api/v1/sync/pull": { status: "rest_only", reason: "Client offline sync engine bootstrap, delta, and CVR pull transport" },
  "POST /api/v1/sync/checksums": { status: "rest_only", reason: "Client offline sync engine bucket checksum reconciliation" },
  "POST /api/v1/sync/blobs/:sha256/chunks/:index": { status: "rest_only", reason: "Client offline sync engine chunked upload for >400KB markdown payloads" },
  "GET /api/v1/sync/entities/:entityType/:entityId": { status: "rest_only", reason: "Client offline sync engine streaming download for >400KB oversize entities" },
  "GET /api/v1/migration/target-preflight": { status: "rest_only", reason: "Desktop Mode C blank-remote target classification; not an agent-facing knowledge operation" },
  "POST /api/v1/migration/pristine-seeds/purge": { status: "rest_only", reason: "Desktop Mode C explicit pristine-seed purge with transactional fingerprint re-verification" },
  "GET /api/v1/events": { status: "rest_only", reason: "Realtime Server-Sent Events subscription stream" },
  ...REST_ROUTE_KERNEL_COVERAGE,
} as const satisfies Record<string, RestRouteMcpCoverageEntry>;
