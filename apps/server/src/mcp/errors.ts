import {
  extractPendingBlocks,
  isInkadeError,
  type DocumentArtifactId,
  type DocumentId,
  type InkadeError,
  type InkadeErrorCode,
} from "@inkade/core";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";

export type McpExecutionStatus = "not_executed" | "unknown";

export interface McpFailureExtra {
  readonly executionStatus?: McpExecutionStatus | undefined;
  readonly current?: unknown;
  readonly fix?: string | undefined;
}

export interface McpStructuredErrorPayload {
  readonly error: {
    readonly code: InkadeErrorCode;
    readonly message: string;
    readonly fix: string;
  };
  readonly executionStatus: McpExecutionStatus;
  readonly current?: unknown;
}

export interface ConflictErrorContext {
  readonly current?: unknown;
  readonly fix?: string | undefined;
}

function defaultExecutionStatusForCode(code: InkadeErrorCode): McpExecutionStatus {
  switch (code) {
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "HARD_DELETE_BLOCKED":
    case "NOT_FOUND":
    case "SECTION_NOT_FOUND":
    case "VALIDATION_ERROR":
    case "CONFLICT":
    case "VERSION_CONFLICT":
    case "INVALID_PARENT_CYCLE":
    case "RATE_LIMITED":
      return "not_executed";
    case "INTERNAL_ERROR":
      return "unknown";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

function defaultMcpFixForCode(code: InkadeErrorCode): string {
  switch (code) {
    case "VERSION_CONFLICT":
      return "Call get_document to read the latest content and version, then retry with updated expectedVersion.";
    case "CONFLICT":
      return "Resource state conflict. Inspect the latest state via get_document, list_spaces, or list_bound_threads before retrying.";
    case "FORBIDDEN":
      return "Current TokenScope denies this action. Call whoami_scope to inspect allowed permissions, spaces, kinds, and tags.";
    case "HARD_DELETE_BLOCKED":
      return "Hard delete is blocked by token policy. Use trash_document for reversible soft deletion.";
    case "UNAUTHORIZED":
      return "Authentication failed or token revoked/expired. Verify Authorization Bearer token.";
    case "NOT_FOUND":
      return "Target resource not found or outside TokenScope. Verify ID/slug via list_spaces, list_documents, or search_documents.";
    case "SECTION_NOT_FOUND":
      return "Heading section not found. Inspect document.headings via get_document or pass createIfMissing: true to patch_document_section.";
    case "VALIDATION_ERROR":
      return "Invalid arguments. Check parameter formats/ID prefixes or inspect get_space_schema before retrying.";
    case "INVALID_PARENT_CYCLE":
      return "Parent assignment creates a hierarchy cycle. Inspect list_spaces or outline nodes before moving.";
    case "RATE_LIMITED":
      return "Rate limit exceeded. Wait briefly before retrying.";
    case "INTERNAL_ERROR":
      return "Internal server error; execution outcome is unknown. Read current resource state before retrying.";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

/**
 * Formats an error into a compact structured MCP self-recovery payload.
 */
export function formatMcpErrorPayload(
  error: unknown,
  extra?: McpFailureExtra,
): McpStructuredErrorPayload {
  const code: InkadeErrorCode = isInkadeError(error) ? error.code : "INTERNAL_ERROR";
  const message = isInkadeError(error)
    ? error.message
    : error instanceof Error && error.message
      ? error.message
      : "Unexpected MCP error";
  const executionStatus = extra?.executionStatus ?? defaultExecutionStatusForCode(code);
  const fix = extra?.fix ?? defaultMcpFixForCode(code);

  return {
    error: {
      code,
      message,
      fix,
    },
    executionStatus,
    ...(extra?.current !== undefined ? { current: extra.current } : {}),
  };
}

/**
 * Builds an MCP error tool response carrying compact structured self-recovery JSON.
 */
export function mcpFailure(error: unknown, extra?: McpFailureExtra) {
  const payload = formatMcpErrorPayload(error, extra);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
  };
}

async function resolveConflictCurrentSnapshot(
  services: InkadeServices,
  principal: Principal,
  error: InkadeError,
  argDocumentId: DocumentId | null,
  argArtifactId: DocumentArtifactId | null,
): Promise<unknown> {
  if (error.code !== "VERSION_CONFLICT" && error.code !== "CONFLICT") {
    return undefined;
  }
  if (argArtifactId) {
    const latestArtifact = await services.artifact
      .getArtifact(principal, argArtifactId)
      .catch(() => null);
    if (latestArtifact) {
      return {
        artifactId: latestArtifact.id,
        documentId: latestArtifact.documentId,
        title: latestArtifact.title,
        sha256: latestArtifact.sha256,
        version: latestArtifact.version,
        heightPx: latestArtifact.heightPx,
        updatedAt: latestArtifact.updatedAt,
        ...(error.details ? { details: error.details } : {}),
      };
    }
  }
  if (argDocumentId) {
    const latestDoc = await services.document
      .getDocument(principal, argDocumentId)
      .catch(() => null);
    if (latestDoc) {
      const isPendingConflict = error.details?.reason === "PENDING_BLOCK_NOT_FOUND";
      return {
        documentId: latestDoc.id,
        title: latestDoc.title,
        kind: latestDoc.kind,
        version: latestDoc.version,
        updatedAt: latestDoc.updatedAt,
        lastEditedByType: latestDoc.lastEditedByType,
        trashedAt: latestDoc.trashedAt,
        ...(isPendingConflict
          ? {
              contentMarkdown: latestDoc.contentMarkdown.slice(0, 8_000),
              pendingBlocks: extractPendingBlocks(latestDoc.contentMarkdown).map((block) => ({
                id: block.id,
                label: block.label,
                status: block.status,
              })),
            }
          : {}),
        ...(error.details ? { details: error.details } : {}),
      };
    }
  }
  return error.details;
}

export async function resolveMcpConflictContext(
  services: InkadeServices,
  principal: Principal,
  error: unknown,
  targets: {
    readonly documentId: DocumentId | null;
    readonly artifactId: DocumentArtifactId | null;
  },
): Promise<ConflictErrorContext> {
  if (!isInkadeError(error)) {
    return {};
  }
  const current = await resolveConflictCurrentSnapshot(
    services,
    principal,
    error,
    targets.documentId,
    targets.artifactId,
  );
  const pendingFix =
    error.details?.reason === "PENDING_BLOCK_NOT_FOUND"
      ? "Target pending block no longer exists (removed or edited by human). Call get_document to inspect current headings and remaining pending blocks before retrying."
      : error.code === "VERSION_CONFLICT" && targets.artifactId
        ? "Artifact sha256 conflict. Retry upsert_document_artifact with ifMatchSha256 set to current.sha256."
        : undefined;
  return {
    ...(current !== undefined ? { current } : {}),
    ...(pendingFix ? { fix: pendingFix } : {}),
  };
}
