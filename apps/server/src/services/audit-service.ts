import {
  asAuditBatchId,
  createId,
  deriveQuietGovernanceSummary,
  ID_PREFIXES,
  isPrefixedId,
  type AuditBatchDigestSummary,
  type AuditBatchId,
  type AuditDecision,
  type AuditLogRecord,
  type AuditTransport,
  type DiffPreview,
  type DocumentId,
  type ExecutionMode,
  type RevisionId,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { AuditRepo, CreateAuditLogInput, ListAuditLogsOptions, SpaceRepo } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "./scope-guard.ts";

export interface AuditCapturePayload {
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly beforeRevisionId?: RevisionId | null | undefined;
  readonly afterRevisionId?: RevisionId | null | undefined;
  readonly diffPreview?: DiffPreview | null | undefined;
  readonly reversible?: boolean | undefined;
  readonly irreversibleReason?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly action?: string | undefined;
  readonly resource?: string | undefined;
}

export class AuditService {
  constructor(
    private readonly auditRepo: AuditRepo,
    private readonly spaceRepo: SpaceRepo,
  ) {}

  resolveRequestBatchHeader(rawHeader?: string | null): AuditBatchId | undefined {
    const trimmed = rawHeader?.trim();
    if (!trimmed) return undefined;
    if (isPrefixedId(ID_PREFIXES.auditBatch, trimmed)) {
      return trimmed;
    }
    const sanitized = trimmed.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
    return sanitized ? asAuditBatchId(`bat_${sanitized}`) : undefined;
  }

  ensureActiveBatchContext(
    principal: Principal,
    ctx?: ExecutionContext,
  ): {
    readonly batchId: AuditBatchId | null;
    readonly executionMode: ExecutionMode;
  } {
    const sink = ctx?.auditSink;
    const executionMode: ExecutionMode =
      sink?.executionMode ??
      ctx?.executionMode ??
      (principal.kind === "token"
        ? deriveQuietGovernanceSummary(principal.scope).mode
        : "autonomous");

    let batchId: AuditBatchId | null =
      sink?.batchId !== undefined
        ? sink.batchId
        : ctx?.batchId !== undefined
          ? ctx.batchId
          : null;

    if (!batchId && principal.kind === "token") {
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
    if (ctx?.suppressAudit) {
      return;
    }
    const sink = ctx?.auditSink;
    if (sink) {
      if (data.batchId !== undefined) sink.batchId = data.batchId;
      if (data.executionMode !== undefined) sink.executionMode = data.executionMode;
      if (data.spaceId !== undefined) sink.spaceId = data.spaceId;
      if (data.documentId !== undefined) sink.documentId = data.documentId;
      if (data.beforeRevisionId !== undefined) sink.beforeRevisionId = data.beforeRevisionId;
      if (data.afterRevisionId !== undefined) sink.afterRevisionId = data.afterRevisionId;
      if (data.diffPreview !== undefined) sink.diffPreview = data.diffPreview;
      if (data.reversible !== undefined) sink.reversible = data.reversible;
      if (data.irreversibleReason !== undefined) {
        sink.irreversibleReason = data.irreversibleReason;
      }
      if (data.summary !== undefined) sink.summary = data.summary;
      if (data.action !== undefined) sink.action = data.action;
      if (data.resource !== undefined) {
        sink.resource = data.resource;
      } else if (sink.resource === undefined) {
        sink.resource = data.fallbackResource;
      }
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
        decision: "allowed",
        summary: data.summary ?? null,
        beforeRevisionId: data.beforeRevisionId ?? null,
        afterRevisionId: data.afterRevisionId ?? null,
        diffPreview: data.diffPreview ?? null,
        reversible: data.reversible ?? false,
        irreversibleReason: data.irreversibleReason ?? null,
        batchId: data.batchId !== undefined ? data.batchId : fallbackBatchId,
        executionMode: data.executionMode ?? fallbackMode,
      },
      ctx,
    ).catch((err) => {
      console.warn("Async audit capture failed:", err);
    });
  }

  /**
   * Records a dedicated audit event (using explicit ExecutionContext transport) and marks
   * the request AuditSink as recorded to prevent duplicate middleware audit entries.
   */
  async recordCapturedEvent(
    principal: Principal,
    input: Omit<
      CreateAuditLogInput,
      "principalKind" | "tokenId" | "tokenName" | "transport" | "decision"
    > & {
      readonly transport?: AuditTransport | undefined;
      readonly decision?: AuditDecision | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<AuditLogRecord> {
    const { batchId, executionMode } = this.ensureActiveBatchContext(principal, ctx);
    const sink = ctx?.auditSink;
    const transport = input.transport ?? ctx?.transport ?? "system";
    if (sink) {
      sink.recorded = true;
    }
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
    return this.auditRepo.createAuditLog(workspaceId, input);
  }

  async recordPrincipalEvent(
    principal: Principal,
    input: Omit<CreateAuditLogInput, "principalKind" | "tokenId" | "tokenName">,
    ctx?: ExecutionContext,
  ): Promise<AuditLogRecord> {
    const sink = ctx?.auditSink;
    const resolvedBatchId =
      input.batchId !== undefined
        ? input.batchId
        : (sink?.batchId ?? ctx?.batchId ?? null);
    const resolvedMode: ExecutionMode =
      input.executionMode ??
      sink?.executionMode ??
      ctx?.executionMode ??
      (principal.kind === "token"
        ? deriveQuietGovernanceSummary(principal.scope).mode
        : "autonomous");

    return this.auditRepo.createAuditLog(principal.workspaceId, {
      principalKind: principal.kind,
      tokenId: principal.kind === "token" ? principal.tokenId : null,
      tokenName: principal.kind === "token" ? principal.tokenName : null,
      ...input,
      batchId: resolvedBatchId,
      executionMode: resolvedMode,
    });
  }

  async listLogs(
    principal: Principal,
    query?: ListAuditLogsOptions,
  ): Promise<readonly AuditLogRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.auditRepo.listAuditLogs(principal.workspaceId, query);
  }

  async listBatchSummaries(
    principal: Principal,
    limit = 20,
  ): Promise<readonly AuditBatchDigestSummary[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    const recent = await this.auditRepo.listAuditLogs(principal.workspaceId, {
      decision: "allowed",
      limit: 500,
      offset: 0,
    });
    const cappedLimit = Math.max(1, Math.min(limit, 100));
    return summarizeRecentAuditBatches(recent, cappedLimit);
  }
}

interface MutableAuditBatchGroup {
  readonly batchId: AuditBatchId;
  executionMode: ExecutionMode;
  readonly tokenId: AuditBatchDigestSummary["tokenId"];
  readonly tokenName: AuditBatchDigestSummary["tokenName"];
  createdAt: string;
  updatedAt: string;
  readonly documentIds: Set<DocumentId>;
  mutationCount: number;
  reversible: boolean;
  reversedCount: number;
  readonly summaries: string[];
}

function summarizeRecentAuditBatches(
  recent: readonly AuditLogRecord[],
  limit: number,
): AuditBatchDigestSummary[] {
  const groups = new Map<string, MutableAuditBatchGroup>();
  for (const entry of recent) {
    if (!entry.batchId) continue;
    if (entry.action === "audit.rollback" || entry.action === "audit.batch_rollback") continue;
    if (!entry.documentId && !entry.reversible) continue;
    const batchId = entry.batchId;
    if (!batchId) continue;
    const grp = getOrCreateBatchGroup(groups, batchId, entry);
    accumulateAuditEntryIntoGroup(grp, entry);
  }

  return [...groups.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit)
    .map(toBatchDigestSummary);
}

function getOrCreateBatchGroup(
  groups: Map<string, MutableAuditBatchGroup>,
  batchId: AuditBatchId,
  entry: AuditLogRecord,
): MutableAuditBatchGroup {
  const existing = groups.get(batchId);
  if (existing) return existing;
  const created: MutableAuditBatchGroup = {
    batchId,
    executionMode: entry.executionMode ?? "autonomous",
    tokenId: entry.tokenId,
    tokenName: entry.tokenName,
    createdAt: entry.createdAt,
    updatedAt: entry.createdAt,
    documentIds: new Set<DocumentId>(),
    mutationCount: 0,
    reversible: false,
    reversedCount: 0,
    summaries: [],
  };
  groups.set(batchId, created);
  return created;
}

function accumulateAuditEntryIntoGroup(
  grp: MutableAuditBatchGroup,
  entry: AuditLogRecord,
): void {
  if (entry.createdAt < grp.createdAt) grp.createdAt = entry.createdAt;
  if (entry.createdAt > grp.updatedAt) grp.updatedAt = entry.createdAt;
  if (entry.documentId) grp.documentIds.add(entry.documentId);
  grp.mutationCount += 1;
  if (entry.reversible && !entry.reversedByAuditId) grp.reversible = true;
  if (entry.reversedByAuditId) grp.reversedCount += 1;
  if (entry.summary && grp.summaries.length < 3 && !grp.summaries.includes(entry.summary)) {
    grp.summaries.push(entry.summary);
  }
}

function toBatchDigestSummary(grp: MutableAuditBatchGroup): AuditBatchDigestSummary {
  return {
    batchId: grp.batchId,
    executionMode: grp.executionMode,
    tokenId: grp.tokenId,
    tokenName: grp.tokenName,
    createdAt: grp.createdAt,
    updatedAt: grp.updatedAt,
    documentIds: [...grp.documentIds],
    mutationCount: grp.mutationCount,
    reversible: grp.reversible,
    reversed: grp.mutationCount > 0 && grp.reversedCount >= grp.mutationCount,
    summary: grp.summaries.join(" · ") || `${grp.mutationCount} mutations`,
  };
}
