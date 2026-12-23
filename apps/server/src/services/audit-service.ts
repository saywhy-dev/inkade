import {
  asAuditBatchId,
  AUDIT_PRINCIPAL_KINDS,
  createId,
  deriveQuietGovernanceSummary,
  ID_PREFIXES,
  isPrefixedId,
  type AuditBatchDigestSummary,
  type AuditBatchId,
  type AuditDecision,
  type AuditLogRecord,
  type AuditTransport,
  type AuditUndoPayload,
  type DiffPreview,
  type DocumentId,
  type EntityRef,
  type ExecutionMode,
  type OpenEntityType,
  type RevisionId,
  type SpaceId,
  type WorkspaceId,
  AUDIT_DECISIONS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel, SyncAuditStore } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "./scope-guard.ts";

/** Audit ledger shapes derived from the concrete store signature (no port mirror). */
type CreateAuditLogInput = Parameters<SyncAuditStore["createAuditLog"]>[1];
type ListAuditLogsOptions = Parameters<SyncAuditStore["listAuditLogs"]>[1];

/** The kernel slice the audit ledger needs: the sync/audit store plus the cached space tree. */
type AuditServiceKernel = Pick<InkadeDbKernel, "syncAudit" | "getCachedWorkspaceSpaces">;

export interface AuditCapturePayload {
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly entityType?: OpenEntityType | null | undefined;
  readonly entityId?: string | null | undefined;
  readonly entityVersionBefore?: number | null | undefined;
  readonly entityVersionAfter?: number | null | undefined;
  readonly beforeRevisionId?: RevisionId | null | undefined;
  readonly afterRevisionId?: RevisionId | null | undefined;
  readonly diffPreview?: DiffPreview | null | undefined;
  readonly reversible?: boolean | undefined;
  readonly irreversibleReason?: string | null | undefined;
  readonly undoPayload?: AuditUndoPayload | null | undefined;
  readonly summary?: string | null | undefined;
  readonly action?: string | undefined;
  readonly resource?: string | undefined;
}

type EntityAuditSinkFields = {
  entityType?: OpenEntityType | null | undefined;
  entityId?: string | null | undefined;
  entityVersionBefore?: number | null | undefined;
  entityVersionAfter?: number | null | undefined;
  undoPayload?: AuditUndoPayload | null | undefined;
};

function applyCaptureToSink(
  sink: NonNullable<ExecutionContext["auditSink"]>,
  data: AuditCapturePayload & { readonly fallbackResource: string },
): void {
  if (data.batchId !== undefined) sink.batchId = data.batchId;
  if (data.executionMode !== undefined) sink.executionMode = data.executionMode;
  if (data.spaceId !== undefined) sink.spaceId = data.spaceId;
  if (data.documentId !== undefined) sink.documentId = data.documentId;
  if (data.beforeRevisionId !== undefined) sink.beforeRevisionId = data.beforeRevisionId;
  if (data.afterRevisionId !== undefined) sink.afterRevisionId = data.afterRevisionId;
  if (data.diffPreview !== undefined) sink.diffPreview = data.diffPreview;
  if (data.reversible !== undefined) sink.reversible = data.reversible;
  if (data.irreversibleReason !== undefined) sink.irreversibleReason = data.irreversibleReason;
  if (data.summary !== undefined) sink.summary = data.summary;
  if (data.action !== undefined) sink.action = data.action;
  if (data.resource !== undefined) sink.resource = data.resource;
  else if (sink.resource === undefined) sink.resource = data.fallbackResource;

  const entitySink = sink as typeof sink & EntityAuditSinkFields;
  if (data.entityType !== undefined) entitySink.entityType = data.entityType;
  else if (data.documentId && entitySink.entityType === undefined) entitySink.entityType = CORE_ENTITY_TYPES.byKey.Document;
  if (data.entityId !== undefined) entitySink.entityId = data.entityId;
  else if (data.documentId && entitySink.entityId === undefined) entitySink.entityId = data.documentId;
  if (data.entityVersionBefore !== undefined) entitySink.entityVersionBefore = data.entityVersionBefore;
  if (data.entityVersionAfter !== undefined) entitySink.entityVersionAfter = data.entityVersionAfter;
  if (data.undoPayload !== undefined) entitySink.undoPayload = data.undoPayload;
}

export class AuditService {
  constructor(private readonly kernel: AuditServiceKernel) {}

  resolveRequestBatchHeader(rawHeader?: string | null): AuditBatchId | undefined {
    const trimmed = rawHeader?.trim();
    if (!trimmed) return undefined;
    if (isPrefixedId(ID_PREFIXES.auditBatch, trimmed)) return trimmed;
    const sanitized = trimmed.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
    return sanitized ? asAuditBatchId(`bat_${sanitized}`) : undefined;
  }

  ensureActiveBatchContext(
    principal: Principal,
    ctx?: ExecutionContext,
  ): { readonly batchId: AuditBatchId | null; readonly executionMode: ExecutionMode } {
    const sink = ctx?.auditSink;
    const executionMode: ExecutionMode =
      sink?.executionMode ??
      ctx?.executionMode ??
      (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token
        ? deriveQuietGovernanceSummary(principal.scope).mode
        : "autonomous");
    let batchId: AuditBatchId | null =
      sink?.batchId !== undefined ? sink.batchId : ctx?.batchId !== undefined ? ctx.batchId : null;
    if (!batchId && principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) {
      batchId = createId(ID_PREFIXES.auditBatch);
    }
    if (sink) {
      if (sink.batchId === undefined) sink.batchId = batchId;
      if (sink.executionMode === undefined) sink.executionMode = executionMode;
    }
    return { batchId: sink?.batchId ?? batchId, executionMode };
  }

  async captureOrRecord(
    principal: Principal,
    data: AuditCapturePayload & {
      readonly fallbackAction: string;
      readonly fallbackResource: string;
    },
    ctx?: ExecutionContext,
  ): Promise<void> {
    const { batchId: fallbackBatchId, executionMode: fallbackMode } =
      this.ensureActiveBatchContext(principal, ctx);
    if (ctx?.suppressAudit) return;
    const sink = ctx?.auditSink;
    if (sink) {
      applyCaptureToSink(sink, data);
      return;
    }
    await this.recordPrincipalEvent(
      principal,
      {
        transport: ctx?.transport ?? "system",
        action: data.action ?? data.fallbackAction,
        resource: data.resource ?? data.fallbackResource,
        spaceId: data.spaceId ?? null,
        documentId: data.documentId ?? null,
        entityType: data.entityType ?? (data.documentId ? "document" : null),
        entityId: data.entityId ?? data.documentId ?? null,
        entityVersionBefore: data.entityVersionBefore ?? null,
        entityVersionAfter: data.entityVersionAfter ?? null,
        decision: AUDIT_DECISIONS.byKey.Allowed,
        summary: data.summary ?? null,
        beforeRevisionId: data.beforeRevisionId ?? null,
        afterRevisionId: data.afterRevisionId ?? null,
        diffPreview: data.diffPreview ?? null,
        reversible: data.reversible ?? false,
        irreversibleReason: data.irreversibleReason ?? null,
        undoPayload: data.undoPayload ?? null,
        batchId: data.batchId !== undefined ? data.batchId : fallbackBatchId,
        executionMode: data.executionMode ?? fallbackMode,
      },
      ctx,
    ).catch((err) => {
      console.warn("Async audit capture failed:", err);
    });
  }

  async recordCapturedEvent(
    principal: Principal,
    input: Omit<
      CreateAuditLogInput,
      "principalKind" | "tokenId" | "tokenName" | "transport" | "decision"
    > & { readonly transport?: AuditTransport | undefined; readonly decision?: AuditDecision | undefined },
    ctx?: ExecutionContext,
  ): Promise<AuditLogRecord> {
    const { batchId, executionMode } = this.ensureActiveBatchContext(principal, ctx);
    const sink = ctx?.auditSink;
    const transport = input.transport ?? ctx?.transport ?? "system";
    if (sink) sink.recorded = true;
    return this.recordPrincipalEvent(
      principal,
      {
        ...input,
        transport,
        decision: input.decision ?? "allowed",
        batchId: input.batchId !== undefined ? input.batchId : batchId,
        executionMode: input.executionMode ?? executionMode,
      },
      ctx,
    );
  }

  async record(workspaceId: WorkspaceId, input: CreateAuditLogInput): Promise<AuditLogRecord> {
    return this.kernel.syncAudit.createAuditLog(workspaceId, input);
  }

  async recordPrincipalEvent(
    principal: Principal,
    input: Omit<CreateAuditLogInput, "principalKind" | "tokenId" | "tokenName">,
    ctx?: ExecutionContext,
  ): Promise<AuditLogRecord> {
    const sink = ctx?.auditSink as (NonNullable<ExecutionContext["auditSink"]> & EntityAuditSinkFields) | undefined;
    const resolvedBatchId = input.batchId !== undefined ? input.batchId : (sink?.batchId ?? ctx?.batchId ?? null);
    const resolvedMode: ExecutionMode =
      input.executionMode ??
      sink?.executionMode ??
      ctx?.executionMode ??
      (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? deriveQuietGovernanceSummary(principal.scope).mode : "autonomous");
    const documentId = input.documentId ?? null;
    const entityType =
      input.entityType !== undefined
        ? input.entityType
        : sink?.entityType !== undefined
          ? sink.entityType
          : documentId
            ? "document"
            : null;
    const entityId =
      input.entityId !== undefined
        ? input.entityId
        : sink?.entityId !== undefined
          ? sink.entityId
          : documentId;

    return this.kernel.syncAudit.createAuditLog(principal.workspaceId, {
      principalKind: principal.kind,
      tokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
      tokenName: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenName : null,
      ...input,
      entityType,
      entityId,
      entityVersionBefore:
        input.entityVersionBefore !== undefined
          ? input.entityVersionBefore
          : (sink?.entityVersionBefore ?? null),
      entityVersionAfter:
        input.entityVersionAfter !== undefined
          ? input.entityVersionAfter
          : (sink?.entityVersionAfter ?? null),
      undoPayload: input.undoPayload !== undefined ? input.undoPayload : (sink?.undoPayload ?? null),
      batchId: resolvedBatchId,
      executionMode: resolvedMode,
    });
  }

  async listLogs(principal: Principal, query?: ListAuditLogsOptions): Promise<readonly AuditLogRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return this.kernel.syncAudit.listAuditLogs(principal.workspaceId, query);
  }

  async listBatchSummaries(principal: Principal, limit = 20): Promise<readonly AuditBatchDigestSummary[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    // Bounded to the newest 500 allowed audit entries so dashboard summaries stay O(1) memory;
    // older batches remain queryable through `listLogs` pagination.
    const recent = await this.kernel.syncAudit.listAuditLogs(principal.workspaceId, {
      decision: AUDIT_DECISIONS.byKey.Allowed,
      limit: 500,
      offset: 0,
    });
    return summarizeRecentAuditBatches(recent, Math.max(1, Math.min(limit, 100)));
  }
}

interface MutableAuditBatchGroup {
  readonly batchId: AuditBatchId;
  executionMode: ExecutionMode;
  readonly tokenId: AuditBatchDigestSummary["tokenId"];
  readonly tokenName: AuditBatchDigestSummary["tokenName"];
  createdAt: string;
  updatedAt: string;
  readonly targets: Map<string, EntityRef>;
  mutationCount: number;
  reversible: boolean;
  reversedCount: number;
  readonly summaries: string[];
}

function resolveBatchEntryTarget(entry: AuditLogRecord): EntityRef | null {
  if (entry.entityType && entry.entityId) return { entityType: entry.entityType, entityId: entry.entityId };
  if (entry.documentId) return { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: entry.documentId };
  if (entry.undoPayload?.kind === "entity_property_schema_restore") {
    return { entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, entityId: entry.undoPayload.schemaId };
  }
  if (entry.spaceId && entry.action === "import.space.create") {
    return { entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: entry.spaceId };
  }
  return null;
}

function summarizeRecentAuditBatches(
  recent: readonly AuditLogRecord[],
  limit: number,
): AuditBatchDigestSummary[] {
  const groups = new Map<string, MutableAuditBatchGroup>();
  for (const entry of recent) {
    if (!entry.batchId || entry.action === "audit.rollback" || entry.action === "audit.batch_rollback") continue;
    const target = resolveBatchEntryTarget(entry);
    if (!target && !entry.reversible) continue;
    let grp = groups.get(entry.batchId);
    if (!grp) {
      grp = {
        batchId: entry.batchId,
        executionMode: entry.executionMode ?? "autonomous",
        tokenId: entry.tokenId,
        tokenName: entry.tokenName,
        createdAt: entry.createdAt,
        updatedAt: entry.createdAt,
        targets: new Map<string, EntityRef>(),
        mutationCount: 0,
        reversible: false,
        reversedCount: 0,
        summaries: [],
      };
      groups.set(entry.batchId, grp);
    }
    if (entry.createdAt < grp.createdAt) grp.createdAt = entry.createdAt;
    if (entry.createdAt > grp.updatedAt) grp.updatedAt = entry.createdAt;
    if (target) {
      const key = `${target.entityType}:${target.entityId}`;
      if (!grp.targets.has(key)) grp.targets.set(key, target);
    }
    grp.mutationCount += 1;
    if (entry.reversible && !entry.reversedByAuditId) grp.reversible = true;
    if (entry.reversedByAuditId) grp.reversedCount += 1;
    if (entry.summary && grp.summaries.length < 3 && !grp.summaries.includes(entry.summary)) {
      grp.summaries.push(entry.summary);
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.batchId.localeCompare(a.batchId))
    .slice(0, limit)
    .map((grp) => ({
      batchId: grp.batchId,
      executionMode: grp.executionMode,
      tokenId: grp.tokenId,
      tokenName: grp.tokenName,
      createdAt: grp.createdAt,
      updatedAt: grp.updatedAt,
      targets: [...grp.targets.values()],
      mutationCount: grp.mutationCount,
      reversible: grp.reversible,
      reversed: grp.mutationCount > 0 && grp.reversedCount >= grp.mutationCount,
      summary: grp.summaries.join(" · ") || `${grp.mutationCount} mutations`,
    }));
}
