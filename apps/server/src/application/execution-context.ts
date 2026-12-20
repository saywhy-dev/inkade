import type {
  AdeKind,
  AuditBatchId,
  AuditTransport,
  DiffPreview,
  DocumentId,
  DocumentKind,
  ExecutionMode,
  RevisionId,
  SpaceId,
} from "@inkade/core";
import type { PostCommitQueue } from "./post-commit.ts";
import { AUDIT_TRANSPORTS } from "@inkade/core";

export interface BridgeRequestContext {
  readonly host?: AdeKind | undefined;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
}

/**
 * Write ingresses that feed the command pipeline. Only `rest` / `mcp` / `system` are valid
 * `audit_logs.transport` values, so `sync`, `import`, `scheduler` and `webhook` persist as
 * `system` while keeping their precise ingress identity on the execution context.
 */
export type CommandTransport =
  | "rest"
  | "mcp"
  | "sync"
  | "import"
  | "system"
  | "scheduler"
  | "webhook";

/** Maps a legacy `AuditTransport` back onto its best-matching command ingress. */
export function toCommandTransport(transport: AuditTransport): CommandTransport {
  if (transport === AUDIT_TRANSPORTS.byKey.Rest) return "rest";
  if (transport === AUDIT_TRANSPORTS.byKey.Mcp) return "mcp";
  return "system";
}

export interface AuditSink {
  action?: string | undefined;
  resource?: string | undefined;
  batchId?: AuditBatchId | null | undefined;
  executionMode?: ExecutionMode | undefined;
  spaceId?: SpaceId | null | undefined;
  documentId?: DocumentId | null | undefined;
  documentKind?: DocumentKind | undefined;
  tags?: readonly string[] | undefined;
  beforeRevisionId?: RevisionId | null | undefined;
  afterRevisionId?: RevisionId | null | undefined;
  diffPreview?: DiffPreview | null | undefined;
  reversible?: boolean | undefined;
  irreversibleReason?: string | null | undefined;
  summary?: string | null | undefined;
  recorded?: boolean | undefined;
}

export interface ExecutionContext {
  readonly transport: AuditTransport;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly suppressAudit?: boolean | undefined;
  readonly suppressSse?: boolean | undefined;
  readonly auditSink?: AuditSink | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  /**
   * Precise write ingress. Falls back to `transport` when absent so every existing caller keeps
   * working while REST/MCP/sync/import/background callers opt into exact attribution.
   */
  readonly commandTransport?: CommandTransport | undefined;
  readonly postCommit?: PostCommitQueue | undefined;
}

export function createExecutionContext(options: {
  readonly transport: AuditTransport;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly suppressAudit?: boolean | undefined;
  readonly suppressSse?: boolean | undefined;
  readonly auditSink?: AuditSink | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly commandTransport?: CommandTransport | undefined;
  readonly postCommit?: PostCommitQueue | undefined;
}): ExecutionContext {
  return {
    transport: options.transport,
    ...(options.batchId !== undefined ? { batchId: options.batchId } : {}),
    ...(options.executionMode !== undefined ? { executionMode: options.executionMode } : {}),
    ...(options.suppressAudit !== undefined ? { suppressAudit: options.suppressAudit } : {}),
    ...(options.suppressSse !== undefined ? { suppressSse: options.suppressSse } : {}),
    ...(options.auditSink !== undefined ? { auditSink: options.auditSink } : {}),
    ...(options.bridgeContext !== undefined ? { bridgeContext: options.bridgeContext } : {}),
    ...(options.commandTransport !== undefined
      ? { commandTransport: options.commandTransport }
      : {}),
    ...(options.postCommit !== undefined ? { postCommit: options.postCommit } : {}),
  };
}

export function withSuppressedAudit(
  ctx?: ExecutionContext,
  extra?: { readonly suppressSse?: boolean | undefined },
): ExecutionContext {
  return {
    transport: ctx?.transport ?? "system",
    ...(ctx?.batchId !== undefined ? { batchId: ctx.batchId } : {}),
    ...(ctx?.executionMode !== undefined ? { executionMode: ctx.executionMode } : {}),
    ...(ctx?.bridgeContext !== undefined ? { bridgeContext: ctx.bridgeContext } : {}),
    ...(ctx?.commandTransport !== undefined ? { commandTransport: ctx.commandTransport } : {}),
    // Kept deliberately: a suppressed-audit nested write still belongs to the outer commit.
    ...(ctx?.postCommit !== undefined ? { postCommit: ctx.postCommit } : {}),
    suppressAudit: true,
    ...(extra?.suppressSse !== undefined
      ? { suppressSse: extra.suppressSse }
      : ctx?.suppressSse !== undefined
        ? { suppressSse: ctx.suppressSse }
        : {}),
  };
}
