import {
  AI_PROVIDER_PRESETS,
  BRIEFING_TARGET_MODES,
  todayLocalDateString,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type BriefingTriggerKind,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type WorkspaceId,
  BRIEFING_RUN_STATUSES,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  EXECUTION_MODES,
} from "@inkade/core";
import { loadAiModule } from "../../lib/ai-runtime.ts";
import { defineCommand } from "../../application/command-contract.ts";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { createPinnedFetchForTransport } from "../../lib/ssrf-fetch.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import {
  documentEntityChanged,
  spaceEntityChanged,
} from "../../realtime/entity-events.ts";
import {
  createChatLanguageModel,
  extractUpstreamErrorMessage,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "../ai-provider-factory.ts";
import { assertScope, isWorkspaceOwnerPrincipal } from "../scope-guard.ts";
import { authorizeBriefingJobRuntimeTargetOp } from "./job-ops.ts";
import { BRIEFING_GENERATION_TIMEOUT_MS, buildBriefingPrompts } from "./prompts.ts";
import {
  appendReferencesFooter,
  buildOfflineBriefingMarkdown,
  isChineseBriefingContext,
  parseMarkdownLinesToOutlineNodes,
  renderTemplateTokens,
} from "./render.ts";
import type {
  BriefingRuntimeTransport,
  BriefingServiceDeps,
  GatheredBriefingEvidence,
} from "./types.ts";

/** What the briefing write committed: the document the run points at. */
interface BriefingTargetWriteResult {
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentRecord["kind"];
  readonly tags: readonly string[];
}

export interface BriefingWriteInput {
  readonly job: AgentBriefingJobRecord;
  readonly run: AgentBriefingRunRecord;
  readonly batchId: AuditBatchId;
  readonly targetSpaceId: SpaceId;
  readonly allSpaces: readonly Space[];
  readonly evidence: GatheredBriefingEvidence;
  readonly startedMs: number;
  readonly triggerKind: BriefingTriggerKind;
}

/** Phase-1 output: generated Markdown plus the authorized target space. */
interface PreparedBriefingWrite {
  readonly rawMarkdown: string;
  readonly targetSpaceId: SpaceId;
}

/**
 * Nested briefing writes (document create, outline batch mutate, unread flag) must not append
 * their own audit rows: the briefing run records one explicit, reversible audit entry instead.
 */
function nestedWriteCtx(execCtx: ExecutionContext, batchId: AuditBatchId): ExecutionContext {
  return withSuppressedAudit({ ...execCtx, batchId, executionMode: EXECUTION_MODES.byKey.Autonomous });
}

async function synthesizeBriefingMarkdown(
  deps: BriefingServiceDeps,
  transport: BriefingRuntimeTransport,
  workspaceId: WorkspaceId,
  job: AgentBriefingJobRecord,
  evidence: GatheredBriefingEvidence,
): Promise<string> {
  const settings = await deps.kernel.workspaceAuth.getAiSettingsSecret(workspaceId);
  const hasConfiguredLlm =
    Boolean(transport.generateBriefingText) ||
    (settings.enabled &&
      Boolean(settings.model.trim()) &&
      Boolean(settings.baseUrl.trim()) &&
      (settings.provider === AI_PROVIDER_PRESETS.byKey.Ollama || Boolean(settings.apiKey.trim())));

  const renderedPrompt = renderTemplateTokens(job.promptTemplate, job);
  if (!hasConfiguredLlm) {
    return buildOfflineBriefingMarkdown(job, evidence);
  }

  if (transport.generateBriefingText) {
    const result = await transport.generateBriefingText({
      job,
      prompt: renderedPrompt,
      evidencePrompt: evidence.evidencePrompt,
      settings: {
        provider: settings.provider,
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
        temperature: settings.temperature,
      },
    });
    return result.text.trim() || buildOfflineBriefingMarkdown(job, evidence);
  }

  const validatedBaseUrl = await validateAiEndpointUrl(settings.baseUrl, {
    allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(settings.baseUrl),
    resolveDns: transport.resolveDns,
    allowLocalForTest: transport.allowLocalForTest,
  });

  const model = createChatLanguageModel({
    provider: settings.provider,
    baseUrl: validatedBaseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
    fetchFn: createPinnedFetchForTransport(transport, {
      allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(validatedBaseUrl),
    }),
  });

  const prompts = buildBriefingPrompts({ job, renderedPrompt, evidence });

  const { generateText } = await loadAiModule();
  const result = await generateText({
    model,
    ...prompts,
    temperature: settings.temperature,
    // A stalled provider must not block the per-job briefing queue forever.
    abortSignal: AbortSignal.timeout(BRIEFING_GENERATION_TIMEOUT_MS),
  }).catch((err: unknown) => {
    // The executeBriefingJob failure path persists this message, so scrub the workspace key
    // before the error can reach durable run state or the audit summary.
    throw new Error(
      extractUpstreamErrorMessage(err, "Briefing generation failed", [settings.apiKey]),
    );
  });

  const text = result.text.trim();
  if (!text) {
    throw new Error("AI provider returned an empty briefing response");
  }
  return text;
}

/**
 * Flags the target document as carrying an unread agent update.
 *
 * The document/outline write that just ran already queued its own `entity.changed` frame and its
 * deduplicated reindex through `ctx.postCommit` (`documentService` / `outlineService` own them), so
 * this helper deliberately adds neither: one committed document yields exactly one SSE frame and
 * one `onDocumentChanged`.
 */
async function markTargetUnread(
  deps: BriefingServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<void> {
  await deps.kernel.proseTree.setDocumentUnreadAgentUpdate(principal.workspaceId, documentId, true);
}

async function writeDailySectionTarget(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  batchId: AuditBatchId,
  allSpaces: readonly Space[],
  evidence: GatheredBriefingEvidence,
  rawMarkdown: string,
  execCtx: ExecutionContext,
): Promise<BriefingTargetWriteResult> {
  const dateStr = todayLocalDateString();
  const daily = await deps.outlineService.getOrCreateDailyOutline(principal, dateStr, execCtx);
  assertScope(
    principal.scope,
    "append",
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      spaceId: daily.document.spaceId,
      tags: daily.document.tags,
      trustTier: daily.document.trustTier,
    },
    allSpaces,
  );

  const beforeRev = await deps.kernel.proseTree.getLatestRevision(daily.document.id);
  const sectionTitle = renderTemplateTokens(
    job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? job.target.sectionHeading : job.name,
    job,
  );
  const ops = parseMarkdownLinesToOutlineNodes(
    sectionTitle,
    rawMarkdown,
    batchId,
    evidence.citations,
  );

  await deps.outlineService.batchMutate(
    principal,
    { documentId: daily.document.id, operations: ops },
    nestedWriteCtx(execCtx, batchId),
  );
  await markTargetUnread(deps, principal, daily.document.id);

  const afterRev = await deps.kernel.proseTree.getLatestRevision(daily.document.id);
  await deps.auditService.recordCapturedEvent(
    principal,
    {
      transport: execCtx.transport,
      action: "briefing.daily_section.append",
      resource: `document:${daily.document.id}`,
      spaceId: daily.document.spaceId,
      documentId: daily.document.id,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: daily.document.id,
      beforeRevisionId: beforeRev?.id ?? null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Briefing "${job.name}" wrote section to "${daily.document.title}" (${evidence.citations.length} citations)`,
      reversible: Boolean(beforeRev),
      batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    execCtx,
  );

  return {
    documentId: daily.document.id,
    spaceId: daily.document.spaceId,
    kind: daily.document.kind,
    tags: daily.document.tags,
  };
}

async function writeNewArticleTarget(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  batchId: AuditBatchId,
  targetSpaceId: SpaceId,
  allSpaces: readonly Space[],
  evidence: GatheredBriefingEvidence,
  rawMarkdown: string,
  execCtx: ExecutionContext,
): Promise<BriefingTargetWriteResult> {
  const tags = [...new Set(["briefing", ...job.target.tags])];
  const briefingTrustTier = deriveDocumentTrustTier(
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      kind: "article",
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      lastEditedByType: principal.actorType,
    },
    { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: targetSpaceId, tags, trustTier: briefingTrustTier },
    allSpaces,
  );

  const titleTemplate = job.target.mode === BRIEFING_TARGET_MODES.byKey.SpaceArticle ? job.target.titleTemplate : job.name;
  const title = renderTemplateTokens(titleTemplate, job);
  const fullMarkdown = appendReferencesFooter(
    rawMarkdown,
    evidence.citations,
    isChineseBriefingContext(job, evidence),
  );

  const createdDoc = await deps.documentService.createDocument(
    principal,
    {
      spaceId: targetSpaceId,
      kind: DOCUMENT_KINDS.byKey.Article,
      title,
      contentMarkdown: fullMarkdown,
      tags,
    },
    nestedWriteCtx(execCtx, batchId),
  );
  await markTargetUnread(deps, principal, createdDoc.id);

  const afterRev = await deps.kernel.proseTree.getRevision(createdDoc.id, createdDoc.version);
  await deps.auditService.recordCapturedEvent(
    principal,
    {
      transport: execCtx.transport,
      action: "briefing.document.create",
      resource: `document:${createdDoc.id}`,
      spaceId: createdDoc.spaceId,
      documentId: createdDoc.id,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: createdDoc.id,
      entityVersionAfter: createdDoc.version,
      beforeRevisionId: null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Briefing "${job.name}" created "${createdDoc.title}" (${evidence.citations.length} citations)`,
      reversible: true,
      batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    execCtx,
  );

  return {
    documentId: createdDoc.id,
    spaceId: createdDoc.spaceId,
    kind: createdDoc.kind,
    tags: createdDoc.tags,
  };
}

/**
 * Builtin RAG briefing write: `synthesizeBriefingMarkdown` (provider call) and the target
 * authorization stay in the lock-free `prepare()` phase; the document/outline write, the
 * briefing run + job status and the explicit reversible audit entry commit atomically, and every
 * SSE frame plus the target reindex is queued for strictly post-commit delivery.
 */
export function createBriefingWriteCommand(params: {
  readonly deps: BriefingServiceDeps;
  readonly transport: BriefingRuntimeTransport;
}) {
  const { deps, transport } = params;
  return defineCommand<BriefingWriteInput, PreparedBriefingWrite, AgentBriefingRunRecord>({
    kind: "briefing.write",
    // The run records its own explicit reversible audit entry (`briefing.document.create` /
    // `briefing.daily_section.append`). `mutating: false` keeps the pipeline from appending a
    // duplicate envelope row on success AND from recording a generic failure row when `prepare`
    // throws, which would otherwise mark the caller's sink `recorded` and swallow the
    // `"briefing.run.failed"` row (or double-audit a Cron run).
    mutating: false,
    mutatesSync: true,
    pokeReason: "briefing",
    prepare: async ({ principal, input }) => {
      const rawMarkdown = await synthesizeBriefingMarkdown(
        deps,
        transport,
        principal.workspaceId,
        input.job,
        input.evidence,
      );
      const targetSpaceId = await authorizeBriefingJobRuntimeTargetOp(
        deps,
        principal,
        input.job,
        input.job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? "append" : "write",
        input.allSpaces,
      );
      return { rawMarkdown, targetSpaceId };
    },
    commit: async ({ principal, input, prepared, execCtx }) => {
      const { job, run, batchId, allSpaces, evidence, startedMs } = input;
      const targetResult =
        job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection
          ? await writeDailySectionTarget(
              deps,
              principal,
              job,
              batchId,
              allSpaces,
              evidence,
              prepared.rawMarkdown,
              execCtx,
            )
          : await writeNewArticleTarget(
              deps,
              principal,
              job,
              batchId,
              prepared.targetSpaceId,
              allSpaces,
              evidence,
              prepared.rawMarkdown,
              execCtx,
            );

      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.now() - startedMs);
      const summaryText = `Briefing "${job.name}" completed (${evidence.citations.length} citations)`;

      const completedRun = await deps.kernel.object.updateBriefingRun(
        principal.workspaceId,
        run.id,
        {
          status: BRIEFING_RUN_STATUSES.byKey.Succeeded,
          batchId,
          documentId: targetResult.documentId,
          summary: summaryText,
          citations: evidence.citations,
          durationMs,
          finishedAt,
        },
      );
      await deps.kernel.object.updateBriefingJob(principal.workspaceId, job.id, {
        lastRunAt: finishedAt,
        lastStatus: BRIEFING_RUN_STATUSES.byKey.Succeeded,
      });

      const actor = {
        workspaceId: principal.workspaceId,
        actorType: principal.actorType,
      };
      execCtx.postCommit?.enqueueEntityEvent(
        documentEntityChanged(
          actor,
          {
            id: targetResult.documentId,
            spaceId: targetResult.spaceId,
            kind: targetResult.kind,
            tags: targetResult.tags,
          },
          {
            entity: "briefing_run",
            action: "succeeded",
            entityId: completedRun.id,
            relatedDocumentId: targetResult.documentId,
            meta: { jobId: completedRun.jobId },
          },
        ),
      );
      execCtx.postCommit?.enqueueEntityEvent(
        spaceEntityChanged(actor, targetResult.spaceId, {
          entity: "briefing_job",
          action: "updated",
          entityId: job.id,
        }),
      );
      return completedRun;
    },
  });
}
