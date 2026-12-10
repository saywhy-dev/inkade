import {
  type ApplyDocumentTemplateInput,
  type BatchOutlineNodesInput,
  type ClaimThreadBindingInput,
  type CreateDocumentHighlightInput,
  type CreateDocumentInput,
  type CreateOutlineNodeInput,
  type CreateSpaceInput,
  type CreateThreadBindingInput,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentKind,
  type IngestClipUrlInput,
  type OutlineNodeId,
  type ParsedCreateDocumentArtifactInput,
  type ParsedListAuditLogsQuery,
  type ParsedValidateDocumentArtifactInput,
  type PatchDocumentSectionInput,
  type PollWakeEventsInput,
  type RescheduleTaskInput,
  type ScaffoldDocumentInput,
  type SemanticSearchInput,
  type SpaceId,
  type TemplateId,
  type ThreadBindingId,
  type UpdateDocumentArtifactInput,
  type UpdateDocumentInput,
  type UpdateOutlineNodeInput,
  type UpdateSpaceInput,
  type UpdateThreadBindingInput,
  type UpsertSpacePropertySchemaInput,
} from "@inkade/core";
import type { DocumentRepo } from "@inkade/db";
import type { ServerLogger } from "../../logger.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import type { ExecutionContext } from "../execution-context.ts";

export interface UseCaseDispatcherDeps {
  readonly services: InkadeServices;
  readonly documentRepo: DocumentRepo;
  readonly logger?: ServerLogger | undefined;
  readonly dataDir?: string | undefined;
  readonly serverInstanceId?: string | undefined;
}

/**
 * Internal application use-case map used by REST `/api/v1/*` routes.
 * Intentionally decoupled from the agent-facing MCP tool catalog (`packages/core/src/mcp`)
 * so REST endpoints and MCP workflows evolve independently without CRUD leakage.
 */
export interface RestUseCaseArgsMap {
  readonly whoami_scope: Record<string, never>;
  readonly list_spaces: { readonly includeArchived?: boolean | undefined };
  readonly create_space: CreateSpaceInput;
  readonly update_space: { readonly spaceId: SpaceId } & UpdateSpaceInput;
  readonly get_space_schema: {
    readonly spaceId: SpaceId;
    readonly templateId?: TemplateId | undefined;
  };
  readonly upsert_space_schema: { readonly spaceId: SpaceId } & UpsertSpacePropertySchemaInput;
  readonly list_templates: { readonly kind?: DocumentKind | undefined };
  readonly create_from_template: { readonly templateId: TemplateId } & ApplyDocumentTemplateInput;
  readonly search_documents: {
    readonly q: string;
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly tag?: string | undefined;
    readonly limit?: number | undefined;
  };
  readonly semantic_search: SemanticSearchInput;
  readonly get_document: { readonly documentId: DocumentId };
  readonly create_document: CreateDocumentInput;
  readonly scaffold_document: ScaffoldDocumentInput;
  readonly patch_document_section: {
    readonly documentId: DocumentId;
  } & PatchDocumentSectionInput;
  readonly update_document: { readonly documentId: DocumentId } & UpdateDocumentInput;
  readonly trash_document: { readonly documentId: DocumentId };
  readonly list_revisions: { readonly documentId: DocumentId };
  readonly get_revision_diff: {
    readonly documentId: DocumentId;
    readonly fromVersion: number;
    readonly toVersion: number;
  };
  readonly get_daily_outline: { readonly date?: string | undefined };
  readonly ensure_daily_outline: { readonly date?: string | undefined };
  readonly append_outline_node: CreateOutlineNodeInput;
  readonly update_outline_node: {
    readonly nodeId: OutlineNodeId;
    readonly documentId?: DocumentId | undefined;
  } & UpdateOutlineNodeInput;
  readonly batch_mutate_outline: BatchOutlineNodesInput;
  readonly bind_thread: CreateThreadBindingInput;
  readonly update_thread_binding: {
    readonly bindingId: ThreadBindingId;
  } & UpdateThreadBindingInput;
  readonly list_bound_threads: {
    readonly documentId?: DocumentId | undefined;
    readonly nodeId?: OutlineNodeId | undefined;
    readonly status?: CreateThreadBindingInput["status"] | undefined;
  };
  readonly claim_thread_binding: {
    readonly bindingId: ThreadBindingId;
  } & ClaimThreadBindingInput;
  readonly get_thread_binding: {
    readonly bindingId: ThreadBindingId;
    readonly consumeSteering?: boolean | undefined;
  };
  readonly request_human_decision: {
    readonly documentId?: DocumentId | undefined;
    readonly bindingId?: ThreadBindingId | undefined;
    readonly nodeId?: OutlineNodeId | undefined;
    readonly question: string;
    readonly context?: string | undefined;
    readonly options?: readonly string[] | undefined;
    readonly urgency?: "normal" | "high" | undefined;
  };
  readonly poll_wake_events: PollWakeEventsInput;
  readonly clip_url: IngestClipUrlInput;
  readonly reschedule_task: RescheduleTaskInput;
  readonly list_highlights: { readonly documentId: DocumentId };
  readonly create_highlight: { readonly documentId: DocumentId } & CreateDocumentHighlightInput;
  readonly list_comment_threads: {
    readonly documentId: DocumentId;
    readonly status?: "open" | "resolved" | "all" | undefined;
  };
  readonly get_audit_logs: ParsedListAuditLogsQuery;
  readonly list_context_packs: Record<string, never>;
  readonly read_context_pack: {
    readonly slug: string;
    readonly maxTokens?: number | undefined;
  };
  readonly get_viewer_context: Record<string, never>;
  readonly create_document_artifact: {
    readonly documentId: DocumentId;
  } & ParsedCreateDocumentArtifactInput;
  readonly update_document_artifact: {
    readonly artifactId: DocumentArtifactId;
  } & UpdateDocumentArtifactInput;
  readonly validate_document_artifact: ParsedValidateDocumentArtifactInput;
}

export type RestUseCaseOp = keyof RestUseCaseArgsMap;

export const MUTATING_REST_OPS = new Set<RestUseCaseOp>([
  "create_space",
  "update_space",
  "upsert_space_schema",
  "create_from_template",
  "create_document",
  "scaffold_document",
  "patch_document_section",
  "update_document",
  "trash_document",
  "ensure_daily_outline",
  "append_outline_node",
  "update_outline_node",
  "batch_mutate_outline",
  "bind_thread",
  "update_thread_binding",
  "claim_thread_binding",
  "request_human_decision",
  "clip_url",
  "reschedule_task",
  "create_highlight",
  "create_document_artifact",
  "update_document_artifact",
]);

export interface DispatchRequest<K extends RestUseCaseOp = RestUseCaseOp> {
  readonly op: K;
  readonly principal: Principal;
  readonly input: RestUseCaseArgsMap[K];
  readonly ctx: ExecutionContext;
  readonly signal?: AbortSignal | undefined;
}

export type RestUseCaseHandlerMap = {
  readonly [K in RestUseCaseOp]: (
    principal: Principal,
    args: RestUseCaseArgsMap[K],
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
};

export interface UseCaseDispatcher {
  dispatch<K extends RestUseCaseOp>(req: DispatchRequest<K>): Promise<Record<string, unknown>>;
}

