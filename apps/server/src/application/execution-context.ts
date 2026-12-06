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

export interface BridgeRequestContext {
  readonly host?: AdeKind | undefined;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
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
}

export function createExecutionContext(options: {
  readonly transport: AuditTransport;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly suppressAudit?: boolean | undefined;
  readonly suppressSse?: boolean | undefined;
  readonly auditSink?: AuditSink | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
}): ExecutionContext {
  return {
    transport: options.transport,
    ...(options.batchId !== undefined ? { batchId: options.batchId } : {}),
    ...(options.executionMode !== undefined ? { executionMode: options.executionMode } : {}),
    ...(options.suppressAudit !== undefined ? { suppressAudit: options.suppressAudit } : {}),
    ...(options.suppressSse !== undefined ? { suppressSse: options.suppressSse } : {}),
    ...(options.auditSink !== undefined ? { auditSink: options.auditSink } : {}),
    ...(options.bridgeContext !== undefined ? { bridgeContext: options.bridgeContext } : {}),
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
    suppressAudit: true,
    ...(extra?.suppressSse !== undefined
      ? { suppressSse: extra.suppressSse }
      : ctx?.suppressSse !== undefined
        ? { suppressSse: ctx.suppressSse }
        : {}),
  };
}
