import {
  ERROR_METADATA,
  extractPendingBlocks,
  ignoreExpectedError,
  INKADE_ERROR_CODES,
  isHiddenResourceNotFoundError,
  isInkadeError,
  type DocumentArtifactId,
  type DocumentId,
  type InkadeError,
  type InkadeErrorCategory,
  type InkadeErrorCode,
} from "@inkade/core";
import { createServerLogger } from "../logger.ts";
import { ComputeJobError, mapComputeJobError } from "../services/compute/compute-job-runner.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";

export type McpExecutionStatus = "not_executed" | "unknown";

export interface McpFailureExtra {
  readonly executionStatus?: McpExecutionStatus | undefined;
  readonly current?: unknown;
  readonly fix?: string | undefined;
}

export type McpErrorCode = InkadeErrorCode | "SERVICE_UNAVAILABLE";

export interface McpStructuredErrorPayload {
  readonly error: {
    readonly code: McpErrorCode;
    readonly message: string;
    readonly fix: string;
    readonly details?: Readonly<Record<string, unknown>> | undefined;
  };
  readonly executionStatus: McpExecutionStatus;
  readonly retryable?: boolean | undefined;
  readonly current?: unknown;
}

export interface ConflictErrorContext {
  readonly current?: unknown;
  readonly fix?: string | undefined;
}

export interface McpErrorPolicyEntry {
  readonly category: InkadeErrorCategory;
  readonly executionStatus: McpExecutionStatus;
  readonly fix: string;
}

/**
 * Exhaustive compile-time policy mapping every `InkadeErrorCode` to its core failure category,
 * MCP execution status, and self-recovery guidance.
 */
export const MCP_ERROR_POLICY: Readonly<Record<InkadeErrorCode, McpErrorPolicyEntry>> = {
  UNAUTHORIZED: {
    category: ERROR_METADATA.UNAUTHORIZED.category,
    executionStatus: "not_executed",
    fix: "Authentication failed or token revoked/expired. Verify Authorization Bearer token.",
  },
  SESSION_EXPIRED: {
    category: ERROR_METADATA.SESSION_EXPIRED.category,
    executionStatus: "not_executed",
    fix: "User session expired. Re-authenticate to resume without losing local state.",
  },
  TOKEN_REVOKED: {
    category: ERROR_METADATA.TOKEN_REVOKED.category,
    executionStatus: "not_executed",
    fix: "API token has been revoked. Provision a new scoped Bearer token.",
  },
  FORBIDDEN: {
    category: ERROR_METADATA.FORBIDDEN.category,
    executionStatus: "not_executed",
    fix: "Current TokenScope denies this action. Call whoami_scope to inspect allowed permissions, spaces, entity types, and tags.",
  },
  HARD_DELETE_BLOCKED: {
    category: ERROR_METADATA.HARD_DELETE_BLOCKED.category,
    executionStatus: "not_executed",
    fix: "Hard delete is blocked by token policy. Use trash_document or manage_object(action:'trash') for reversible soft deletion.",
  },
  NOT_FOUND: {
    category: ERROR_METADATA.NOT_FOUND.category,
    executionStatus: "not_executed",
    fix: "Target resource not found or outside TokenScope. Verify ID/slug via list_spaces, list_documents, or search_documents.",
  },
  SECTION_NOT_FOUND: {
    category: ERROR_METADATA.SECTION_NOT_FOUND.category,
    executionStatus: "not_executed",
    fix: "Heading section not found. Inspect document.headings via get_document or pass createIfMissing: true to patch_document_section.",
  },
  VALIDATION_ERROR: {
    category: ERROR_METADATA.VALIDATION_ERROR.category,
    executionStatus: "not_executed",
    fix: "Invalid arguments. Check parameter formats/ID prefixes or inspect discover_schema before retrying.",
  },
  PAYLOAD_TOO_LARGE: {
    category: ERROR_METADATA.PAYLOAD_TOO_LARGE.category,
    executionStatus: "not_executed",
    fix: "Request payload exceeds the maximum accepted size. Reduce the payload or stage large content via sync blobs.",
  },
  CONFLICT: {
    category: ERROR_METADATA.CONFLICT.category,
    executionStatus: "not_executed",
    fix: "Resource state conflict. Inspect the latest state via get_document, list_spaces, or list_bound_threads before retrying.",
  },
  VERSION_CONFLICT: {
    category: ERROR_METADATA.VERSION_CONFLICT.category,
    executionStatus: "not_executed",
    fix: "Call get_document to read the latest content and version, then retry with updated expectedVersion.",
  },
  INVALID_PARENT_CYCLE: {
    category: ERROR_METADATA.INVALID_PARENT_CYCLE.category,
    executionStatus: "not_executed",
    fix: "Parent assignment creates a hierarchy cycle. Inspect list_spaces or outline nodes before moving.",
  },
  RATE_LIMITED: {
    category: ERROR_METADATA.RATE_LIMITED.category,
    executionStatus: "not_executed",
    fix: "Rate limit exceeded. Wait briefly before retrying.",
  },
  PROTOCOL_VERSION_MISMATCH: {
    category: ERROR_METADATA.PROTOCOL_VERSION_MISMATCH.category,
    executionStatus: "not_executed",
    fix: "Sync protocol version mismatch. Upgrade the client or server so supported protocol version ranges overlap.",
  },
  INTERNAL_ERROR: {
    category: ERROR_METADATA.INTERNAL_ERROR.category,
    executionStatus: "unknown",
    fix: "Internal server error; execution outcome is unknown. Read current resource state before retrying.",
  },
} as const satisfies Record<InkadeErrorCode, McpErrorPolicyEntry>;

interface ResolvedMcpError {
  readonly code: McpErrorCode;
  readonly message: string;
  readonly executionStatus?: McpExecutionStatus | undefined;
  readonly fix?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

function resolveMcpErrorCodeAndMessage(
  error: unknown,
  hidden: boolean,
): ResolvedMcpError {
  if (hidden) {
    return { code: INKADE_ERROR_CODES.byKey.NotFound, message: "Resource not found" };
  }
  if (error instanceof ComputeJobError) {
    const mapped = mapComputeJobError(error);
    return {
      code: mapped.code,
      message: error.message,
      executionStatus: "not_executed",
      fix: mapped.fix,
      retryable: mapped.retryable,
      details: {
        computeErrorCode: error.code,
        retryable: mapped.retryable,
      },
    };
  }
  if (isInkadeError(error)) {
    return { code: error.code, message: error.message };
  }
  return { code: INKADE_ERROR_CODES.byKey.InternalError, message: "Internal server error" };
}

/**
 * Formats an error into a compact structured MCP self-recovery payload.
 */
function formatMcpErrorPayload(
  error: unknown,
  extra?: McpFailureExtra,
): McpStructuredErrorPayload {
  const hidden = isHiddenResourceNotFoundError(error);
  const resolved = resolveMcpErrorCodeAndMessage(error, hidden);
  const policy = resolved.code === "SERVICE_UNAVAILABLE" ? undefined : MCP_ERROR_POLICY[resolved.code];
  const executionStatus = extra?.executionStatus ?? resolved.executionStatus ?? policy?.executionStatus ?? "unknown";
  const fix = extra?.fix ?? resolved.fix ?? policy?.fix ?? "";

  return {
    error: {
      code: resolved.code,
      message: resolved.message,
      fix,
      ...(resolved.details ? { details: resolved.details } : {}),
    },
    executionStatus,
    ...(resolved.retryable !== undefined ? { retryable: resolved.retryable } : {}),
    ...(!hidden && extra?.current !== undefined ? { current: extra.current } : {}),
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

export interface McpConflictSnapshotLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

let defaultConflictSnapshotLogger: McpConflictSnapshotLogger | null = null;

function resolveConflictSnapshotLogger(
  logger?: McpConflictSnapshotLogger,
): McpConflictSnapshotLogger {
  if (logger) return logger;
  if (defaultConflictSnapshotLogger === null) {
    const created = createServerLogger();
    defaultConflictSnapshotLogger = {
      warn: (obj, msg) => created.warn(obj, msg),
    };
  }
  return defaultConflictSnapshotLogger;
}

function isExpectedConflictSnapshotMiss(err: unknown): boolean {
  return (
    isInkadeError(err) &&
    (err.code === INKADE_ERROR_CODES.byKey.NotFound ||
      err.code === INKADE_ERROR_CODES.byKey.Forbidden)
  );
}

async function loadConflictSnapshotOrNull<T>(
  label: string,
  load: () => Promise<T | null>,
  logger: McpConflictSnapshotLogger,
): Promise<T | null> {
  try {
    return await load();
  } catch (err) {
    if (isExpectedConflictSnapshotMiss(err)) {
      // Only 404/403 are expected resource-visibility misses for conflict context enrichment.
      ignoreExpectedError(err, "not_found");
      return null;
    }
    // 5xx / database / infrastructure failures are not "not found": log them instead of silently
    // classifying them as expected misses.
    logger.warn(
      { err, snapshot: label },
      "Failed to resolve MCP conflict snapshot after unexpected error",
    );
    return null;
  }
}

async function resolveConflictCurrentSnapshot(
  services: InkadeServices,
  principal: Principal,
  error: InkadeError,
  targets: {
    readonly documentId: DocumentId | null;
    readonly artifactId: DocumentArtifactId | null;
    readonly objectId?: string | null | undefined;
  },
  logger: McpConflictSnapshotLogger,
): Promise<unknown> {
  if (error.code !== INKADE_ERROR_CODES.byKey.VersionConflict && error.code !== INKADE_ERROR_CODES.byKey.Conflict) {
    return undefined;
  }
  if (targets.artifactId) {
    const artifactId = targets.artifactId;
    const latestArtifact = await loadConflictSnapshotOrNull(
      "artifact",
      () => services.artifact.getArtifact(principal, artifactId),
      logger,
    );
    if (!latestArtifact) return undefined;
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
  if (targets.documentId) {
    const documentId = targets.documentId;
    const latestDoc = await loadConflictSnapshotOrNull(
      "document",
      () => services.document.getDocument(principal, documentId),
      logger,
    );
    if (!latestDoc) return undefined;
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
  if (targets.objectId) {
    const objectId = targets.objectId;
    const latestObject = await loadConflictSnapshotOrNull(
      "object",
      () => services.objects.getObject(principal, objectId),
      logger,
    );
    if (!latestObject) return undefined;
    return {
      objectId: latestObject.id,
      typeId: latestObject.typeId,
      title: latestObject.title,
      version: latestObject.version,
      updatedAt: latestObject.updatedAt,
      trashedAt: latestObject.trashedAt,
      ...(error.details ? { details: error.details } : {}),
    };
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
    readonly objectId?: string | null | undefined;
  },
  logger?: McpConflictSnapshotLogger,
): Promise<ConflictErrorContext> {
  if (!isInkadeError(error) || isHiddenResourceNotFoundError(error)) {
    return {};
  }
  const current = await resolveConflictCurrentSnapshot(
    services,
    principal,
    error,
    targets,
    resolveConflictSnapshotLogger(logger),
  );
  const pendingFix =
    error.details?.reason === "PENDING_BLOCK_NOT_FOUND"
      ? "Target pending block no longer exists (removed or edited by human). Call get_document to inspect current headings and remaining pending blocks before retrying."
      : error.code === INKADE_ERROR_CODES.byKey.VersionConflict && targets.artifactId
        ? "Artifact sha256 conflict. Retry upsert_document_artifact with ifMatchSha256 set to current.sha256."
        : undefined;
  return {
    ...(current !== undefined ? { current } : {}),
    ...(pendingFix ? { fix: pendingFix } : {}),
  };
}
