import {
  todayLocalDateString,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { generateText } from "ai";
import {
  createExecutionContext,
  withSuppressedAudit,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { createPinnedFetchForTransport } from "../../lib/ssrf-fetch.ts";
import {
  createChatLanguageModel,
  extractUpstreamErrorMessage,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "../ai-provider-factory.ts";
import { assertScope } from "../scope-guard.ts";
import { authorizeBriefingJobRuntimeTargetOp } from "./job-ops.ts";
import { BRIEFING_GENERATION_TIMEOUT_MS, buildBriefingPrompts } from "./prompts.ts";
import {
  appendReferencesFooter,
  buildOfflineBriefingMarkdown,
  isChineseBriefingContext,
  parseMarkdownLinesToOutlineNodes,
  renderTemplateTokens,
} from "./render.ts";
import type { BriefingRuntimeTransport, BriefingServiceDeps, GatheredBriefingEvidence } from "./types.ts";
import { publishDocumentEntityChanged, publishSpaceEntityChanged } from "../../realtime/entity-events.ts";

interface TargetWriteResult {
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentRecord["kind"];
  readonly tags: readonly string[];
}

async function synthesizeBriefingMarkdown(
  deps: BriefingServiceDeps,
  transport: BriefingRuntimeTransport,
  workspaceId: WorkspaceId,
  job: AgentBriefingJobRecord,
  evidence: GatheredBriefingEvidence,
): Promise<string> {
  const settings = await deps.aiConfigRepo.getAiSettingsSecret(workspaceId);
  const hasConfiguredLlm =
    Boolean(transport.generateBriefingText) ||
    (settings.enabled &&
      Boolean(settings.model.trim()) &&
      Boolean(settings.baseUrl.trim()) &&
      (settings.provider === "ollama" || Boolean(settings.apiKey.trim())));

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

async function markUnreadAndNotifyDoc(
  deps: BriefingServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<void> {
  const workspaceId = principal.workspaceId;
  await deps.documentRepo.setDocumentUnreadAgentUpdate(workspaceId, documentId, true);
  const refreshedDoc = await deps.documentRepo.getDocumentById(workspaceId, documentId);
  if (refreshedDoc) {
    publishDocumentEntityChanged(
      deps.sseHub,
      { workspaceId, actorType: principal.actorType },
      refreshedDoc,
      {
        entity: "document",
        action: "updated",
        entityId: refreshedDoc.id,
      },
    );
  }
  deps.onDocumentChanged?.(workspaceId, documentId);
}

async function writeDailySectionTarget(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  batchId: AuditBatchId,
  allSpaces: readonly Space[],
  evidence: GatheredBriefingEvidence,
  rawMarkdown: string,
  suppressedCtx: ExecutionContext,
  ctx?: ExecutionContext,
): Promise<TargetWriteResult> {
  const transport = ctx?.transport ?? "system";
  const dateStr = todayLocalDateString();
  const daily = await deps.outlineService.getOrCreateDailyOutline(principal, dateStr);
  assertScope(
    principal.scope,
    "append",
    { entityType: "document", spaceId: daily.document.spaceId, tags: daily.document.tags },
    allSpaces,
  );

  const beforeRev = await deps.revisionRepo.getLatestRevision(daily.document.id);
  const sectionTitle = renderTemplateTokens(
    job.target.mode === "daily_section" ? job.target.sectionHeading : job.name,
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
    suppressedCtx,
  );
  await markUnreadAndNotifyDoc(deps, principal, daily.document.id);

  const afterRev = await deps.revisionRepo.getLatestRevision(daily.document.id);
  await deps.auditService.recordCapturedEvent(
    principal,
    {
      transport,
      action: "briefing.daily_section.append",
      resource: `document:${daily.document.id}`,
      spaceId: daily.document.spaceId,
      documentId: daily.document.id,
      entityType: "document",
      entityId: daily.document.id,
      beforeRevisionId: beforeRev?.id ?? null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Briefing "${job.name}" wrote section to "${daily.document.title}" (${evidence.citations.length} citations)`,
      reversible: Boolean(beforeRev),
      batchId,
      executionMode: "autonomous",
    },
    ctx,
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
  suppressedCtx: ExecutionContext,
  ctx?: ExecutionContext,
): Promise<TargetWriteResult> {
  const transport = ctx?.transport ?? "system";
  const tags = [...new Set(["briefing", ...job.target.tags])];
  assertScope(
    principal.scope,
    "write",
    { entityType: "document", spaceId: targetSpaceId, tags },
    allSpaces,
  );

  const titleTemplate =
    job.target.mode === "space_article" ? job.target.titleTemplate : job.name;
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
      kind: "article",
      title,
      contentMarkdown: fullMarkdown,
      tags,
    },
    suppressedCtx,
  );
  await markUnreadAndNotifyDoc(deps, principal, createdDoc.id);

  const afterRev = await deps.revisionRepo.getRevision(createdDoc.id, createdDoc.version);
  await deps.auditService.recordCapturedEvent(
    principal,
    {
      transport,
      action: "briefing.document.create",
      resource: `document:${createdDoc.id}`,
      spaceId: createdDoc.spaceId,
      documentId: createdDoc.id,
      entityType: "document",
      entityId: createdDoc.id,
      entityVersionAfter: createdDoc.version,
      beforeRevisionId: null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Briefing "${job.name}" created "${createdDoc.title}" (${evidence.citations.length} citations)`,
      reversible: true,
      batchId,
      executionMode: "autonomous",
    },
    ctx,
  );

  return {
    documentId: createdDoc.id,
    spaceId: createdDoc.spaceId,
    kind: createdDoc.kind,
    tags: createdDoc.tags,
  };
}

export async function runBuiltinRagBriefing(params: {
  readonly deps: BriefingServiceDeps;
  readonly transport: BriefingRuntimeTransport;
  readonly principal: Principal;
  readonly job: AgentBriefingJobRecord;
  readonly run: AgentBriefingRunRecord;
  readonly batchId: AuditBatchId;
  readonly targetSpaceId: SpaceId;
  readonly allSpaces: readonly Space[];
  readonly evidence: GatheredBriefingEvidence;
  readonly startedMs: number;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<AgentBriefingRunRecord> {
  const { deps, transport: runtimeTransport, principal, job, run, batchId, allSpaces, evidence, startedMs, ctx } = params;
  const workspaceId = principal.workspaceId;
  const suppressedCtx = withSuppressedAudit(
    createExecutionContext({
      transport: ctx?.transport ?? "system",
      batchId,
      executionMode: "autonomous",
      ...(ctx?.bridgeContext ? { bridgeContext: ctx.bridgeContext } : {}),
    }),
  );

  const rawMarkdown = await synthesizeBriefingMarkdown(deps, runtimeTransport, workspaceId, job, evidence);

  const verifiedTargetSpaceId = await authorizeBriefingJobRuntimeTargetOp(
    deps,
    principal,
    job,
    job.target.mode === "daily_section" ? "append" : "write",
    allSpaces,
  );

  const targetResult =
    job.target.mode === "daily_section"
      ? await writeDailySectionTarget(deps, principal, job, batchId, allSpaces, evidence, rawMarkdown, suppressedCtx, ctx)
      : await writeNewArticleTarget(deps, principal, job, batchId, verifiedTargetSpaceId, allSpaces, evidence, rawMarkdown, suppressedCtx, ctx);

  const finishedAt = new Date().toISOString();
  const durationMs = Math.max(0, Date.now() - startedMs);
  const summaryText = `Briefing "${job.name}" completed (${evidence.citations.length} citations)`;

  const completedRun = await deps.briefingRepo.updateBriefingRun(workspaceId, run.id, {
    status: "succeeded",
    batchId,
    documentId: targetResult.documentId,
    summary: summaryText,
    citations: evidence.citations,
    durationMs,
    finishedAt,
  });
  await deps.briefingRepo.updateBriefingJob(workspaceId, job.id, { lastRunAt: finishedAt, lastStatus: "succeeded" });

  publishDocumentEntityChanged(
    deps.sseHub,
    { workspaceId, actorType: principal.actorType },
    { id: targetResult.documentId, spaceId: targetResult.spaceId, kind: targetResult.kind, tags: targetResult.tags },
    { entity: "briefing_run", action: "succeeded", entityId: completedRun.id, relatedDocumentId: targetResult.documentId ?? null, meta: { jobId: completedRun.jobId } },
  );
  publishSpaceEntityChanged(
    deps.sseHub,
    { workspaceId, actorType: principal.actorType },
    targetResult.spaceId,
    { entity: "briefing_job", action: "updated", entityId: job.id },
  );

  return completedRun;
}
