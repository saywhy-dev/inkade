import {
  AI_PROVIDER_PRESETS,
  asAgentStepId,
  ASK_CONTEXT_MODES,
  ASK_SYNTHESIS_DEPTHS,
  AUDIT_PRINCIPAL_KINDS,
  containsCjk,
  SUPPORTED_LOCALES,
  type AgentStepItem,
  type AgentStepSource,
  type AskRequestInput,
  type AskStreamEvent,
  type AskSynthesisDepth,
  AGENT_STEP_STATUSES,
  AUDIT_DECISIONS,
  AUDIT_TRANSPORTS,
} from "@inkade/core";
import { createAiSseTerminalTracker, streamAiModelText } from "../lib/ai-stream.ts";
import {
  applySafeFetchTransport,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import type { Principal } from "../types.ts";
import {
  createChatLanguageModel,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "./ai-provider-factory.ts";
import { buildAskSystemPrompt, buildOfflineEvidenceAnswer } from "./ask/prompts.ts";
import { resolveAskContextScopeOp, retrieveAskEvidenceOp } from "./ask/retrieval.ts";
import type {
  AskServiceDeps,
  AskServiceTransport,
  PreparedAskContext,
  ValidatedAskContext,
} from "./ask/types.ts";
import type { AuditService } from "./audit-service.ts";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";

export type {
  AskServiceDeps,
  AskServiceTransport,
  PreparedAskContext,
  ValidatedAskContext,
};

export class AskService {
  private readonly transport: SafeFetchTransport;
  private auditFailureCount = 0;

  constructor(
    private readonly deps: AskServiceDeps,
    private readonly audit?: AuditService,
    transport?: AskServiceTransport,
  ) {
    this.transport = createSafeFetchTransport(transport);
  }

  getAuditFailureCount(): number {
    return this.auditFailureCount;
  }

  setTestTransport(transport: AskServiceTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  async validateAsk(
    principal: Principal,
    rawInput: AskRequestInput,
  ): Promise<ValidatedAskContext> {
    const startMs = Date.now();
    const context = rawInput.context;
    const mode = context?.mode ?? "all";
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const scopeSources: AgentStepSource[] = [];

    const narrowed = await resolveAskContextScopeOp({
      deps: this.deps,
      principal,
      mode,
      context,
      allSpaces,
      scopeSources,
    });

    const strictGrounded = rawInput.strictGrounded ?? false;
    const depth: AskSynthesisDepth = rawInput.depth ?? "concise";
    const limit = Math.min(Math.max(rawInput.limit ?? (depth === ASK_SYNTHESIS_DEPTHS.byKey.Detailed ? 12 : 8), 1), 20);
    const searchMode = rawInput.mode ?? "hybrid";

    const settings = await this.deps.kernel.workspaceAuth.getAiSettingsSecret(principal.workspaceId);
    const hasConfiguredLlm =
      settings.enabled &&
      Boolean(settings.model.trim()) &&
      Boolean(settings.baseUrl.trim()) &&
      (settings.provider === AI_PROVIDER_PRESETS.byKey.Ollama || Boolean(settings.apiKey.trim()));

    const validatedBaseUrl = hasConfiguredLlm
      ? await validateAiEndpointUrl(settings.baseUrl, {
          allowPrivateLoopback: settings.provider === AI_PROVIDER_PRESETS.byKey.Ollama,
          resolveDns: this.transport.resolveDns,
          allowLocalForTest: this.transport.allowLocalForTest,
        })
      : settings.baseUrl;

    return {
      principal,
      input: {
        question: rawInput.question,
        limit,
        mode: searchMode,
        strictGrounded,
        depth,
        ...(rawInput.context ? { context: { ...rawInput.context, mode } } : {}),
        ...(rawInput.targetLanguage ? { targetLanguage: rawInput.targetLanguage } : {}),
      },
      mode,
      strictGrounded,
      depth,
      scopeSources,
      ...(narrowed.spaceIdFilter ? { spaceIdFilter: narrowed.spaceIdFilter } : {}),
      ...(narrowed.projectIdFilter ? { projectIdFilter: narrowed.projectIdFilter } : {}),
      ...(narrowed.entityTypeFilter ? { entityTypeFilter: narrowed.entityTypeFilter } : {}),
      ...(context?.kind ? { kindFilter: context.kind } : {}),
      ...(mode === ASK_CONTEXT_MODES.byKey.Tag && context?.tag ? { tagFilter: context.tag } : {}),
      ...(narrowed.narrowedEntityIds ? { narrowedEntityIds: narrowed.narrowedEntityIds } : {}),
      ...(narrowed.explicitDocs.length > 0 ? { explicitDocs: narrowed.explicitDocs } : {}),
      ...(narrowed.explicitRefs.length > 0 ? { explicitRefs: narrowed.explicitRefs } : {}),
      ...(narrowed.explicitTasks.length > 0 ? { explicitTasks: narrowed.explicitTasks } : {}),
      ...(narrowed.explicitProjects.length > 0 ? { explicitProjects: narrowed.explicitProjects } : {}),
      settings: {
        enabled: settings.enabled,
        provider: settings.provider,
        baseUrl: validatedBaseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
        temperature: settings.temperature,
      },
      fallbackMode: !hasConfiguredLlm,
      validationDurationMs: Math.max(0, Date.now() - startMs),
    };
  }

  private async retrieveAskEvidence(validated: ValidatedAskContext) {
    const res = await retrieveAskEvidenceOp(this.deps, validated);
    if (validated.principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token && this.audit) {
      await this.audit
        .recordPrincipalEvent(validated.principal, {
          transport: AUDIT_TRANSPORTS.byKey.Rest,
          action: "ask_inkade",
          resource: `ask:${validated.mode}`,
          spaceId: validated.spaceIdFilter ?? null,
          decision: AUDIT_DECISIONS.byKey.Allowed,
          summary: `Ask Inkade (${res.citations.length} citations): ${validated.input.question.slice(0, 80)}`,
        })
        .catch((err: unknown) => {
          this.auditFailureCount += 1;
          this.deps.logger?.warn(
            {
              err,
              workspaceId: validated.principal.workspaceId,
              action: "ask_inkade",
              resource: `ask:${validated.mode}`,
              auditFailureCount: this.auditFailureCount,
            },
            "Failed to persist Ask audit event",
          );
        });
    }
    return res;
  }

  async prepareAsk(
    principal: Principal,
    rawInput: AskRequestInput,
  ): Promise<PreparedAskContext> {
    const validated = await this.validateAsk(principal, rawInput);
    const { citations, evidencePrompt } = await this.retrieveAskEvidence(validated);
    return {
      input: validated.input,
      citations,
      evidencePrompt,
      scopeSources: validated.scopeSources,
      settings: validated.settings,
      fallbackMode: validated.fallbackMode,
    };
  }

  async *streamValidatedAsk(
    validated: ValidatedAskContext,
    signal?: AbortSignal,
  ): AsyncGenerator<AskStreamEvent, void, void> {
    const isZh =
      validated.input.targetLanguage === SUPPORTED_LOCALES.byKey.ZhCn ||
      (validated.input.targetLanguage !== SUPPORTED_LOCALES.byKey.EnUs && containsCjk(validated.input.question));

    yield {
      type: "stage",
      step: {
        id: asAgentStepId("scope"),
        label: isZh ? "锁定授权上下文范围" : "Locking authorized scope",
        status: AGENT_STEP_STATUSES.byKey.Completed,
        durationMs: validated.validationDurationMs,
        ...(validated.scopeSources.length > 0 ? { sources: [...validated.scopeSources] } : {}),
      },
    };
    if (signal?.aborted) return;

    yield {
      type: "stage",
      step: {
        id: asAgentStepId("retrieve"),
        label: isZh ? "检索并重排相关知识分块" : "Retrieving & ranking knowledge excerpts",
        status: AGENT_STEP_STATUSES.byKey.Running,
      },
    };

    const retrieveStart = Date.now();
    const { citations, evidencePrompt } = await this.retrieveAskEvidence(validated);
    if (signal?.aborted) return;

    const uniqueCitationSources: AgentStepSource[] = [];
    const seenKeys = new Set<string>();
    for (const cite of citations) {
      const key = `${cite.target.entityType}:${cite.target.entityId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const label = cite.title.trim();
      if (label) uniqueCitationSources.push({ label, kind: "doc" });
      if (uniqueCitationSources.length >= 6) break;
    }

    yield {
      type: "stage",
      step: {
        id: asAgentStepId("retrieve"),
        label: isZh
          ? `已匹配 ${citations.length} 条引用依据`
          : `Matched ${citations.length} grounded citations`,
        status: AGENT_STEP_STATUSES.byKey.Completed,
        durationMs: Math.max(0, Date.now() - retrieveStart),
        ...(uniqueCitationSources.length > 0 ? { sources: uniqueCitationSources } : {}),
      },
    };

    yield* this.streamPreparedAsk(
      {
        input: validated.input,
        citations,
        evidencePrompt,
        scopeSources: validated.scopeSources,
        settings: validated.settings,
        fallbackMode: validated.fallbackMode,
      },
      signal,
    );
  }

  async *streamPreparedAsk(
    prepared: PreparedAskContext,
    signal?: AbortSignal,
  ): AsyncGenerator<AskStreamEvent, void, void> {
    const activeProvider = prepared.fallbackMode ? "local-rag" : prepared.settings.provider;
    const activeModel = prepared.fallbackMode ? "evidence-summary" : prepared.settings.model;
    const isZh =
      prepared.input.targetLanguage === SUPPORTED_LOCALES.byKey.ZhCn ||
      (prepared.input.targetLanguage !== SUPPORTED_LOCALES.byKey.EnUs && containsCjk(prepared.input.question));

    yield {
      type: "meta",
      retrievalCount: prepared.citations.length,
      provider: activeProvider,
      model: activeModel,
      fallbackMode: prepared.fallbackMode,
      citations: prepared.citations,
    };

    const synthesizeStart = Date.now();
    const synthesizeRunningStep: AgentStepItem = {
      id: asAgentStepId("synthesize"),
      label: prepared.fallbackMode
        ? isZh
          ? "离线整理证据摘要"
          : "Summarizing evidence offline"
        : isZh
          ? "生成带引用的综合回答"
          : "Synthesizing grounded answer",
      status: AGENT_STEP_STATUSES.byKey.Running,
    };
    yield { type: "stage", step: synthesizeRunningStep };

    if (prepared.fallbackMode) {
      const answer = buildOfflineEvidenceAnswer(
        prepared.input.question,
        prepared.citations,
        prepared.input.targetLanguage,
        prepared.input.strictGrounded === true,
      );
      const chunks = answer.match(/.{1,48}/gs) ?? [answer];
      for (const chunk of chunks) {
        if (signal?.aborted) return;
        yield { type: "delta", text: chunk };
      }
      yield {
        type: "stage",
        step: {
          ...synthesizeRunningStep,
          status: AGENT_STEP_STATUSES.byKey.Completed,
          durationMs: Math.max(0, Date.now() - synthesizeStart),
        },
      };
      yield {
        type: "done",
        fullText: answer,
        citations: prepared.citations,
        fallbackMode: true,
        provider: activeProvider,
        model: activeModel,
      };
      return;
    }

    const sseTerminalTracker = createAiSseTerminalTracker();
    const model = createChatLanguageModel({
      provider: prepared.settings.provider,
      baseUrl: prepared.settings.baseUrl,
      model: prepared.settings.model,
      apiKey: prepared.settings.apiKey,
      fetchFn: sseTerminalTracker.wrapFetch(
        createPinnedFetchForTransport(this.transport, {
          allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(prepared.settings.baseUrl),
          rejectRedirects: true,
        }),
      ),
    });

    let fullText = "";
    for await (const event of streamAiModelText({
      model,
      system: buildAskSystemPrompt(prepared.input.targetLanguage, {
        strictGrounded: prepared.input.strictGrounded,
        depth: prepared.input.depth,
      }),
      prompt: prepared.evidencePrompt,
      temperature: prepared.settings.temperature,
      signal,
      sseTerminalTracker,
      fallbackStreamErrorMessage: "AI provider stream error",
      fallbackFetchErrorMessage: "Failed to stream Ask response",
      knownSecrets: [prepared.settings.apiKey],
    })) {
      if (event.type === "aborted") return;
      if (event.type === "delta") {
        fullText = `${fullText}${event.text}`;
        yield event;
      } else if (event.type === "done") {
        fullText = event.fullText;
      } else {
        yield {
          type: "stage",
          step: {
            ...synthesizeRunningStep,
            status: AGENT_STEP_STATUSES.byKey.Failed,
            durationMs: Math.max(0, Date.now() - synthesizeStart),
          },
        };
        yield event;
        return;
      }
    }

    yield {
      type: "stage",
      step: {
        ...synthesizeRunningStep,
        status: AGENT_STEP_STATUSES.byKey.Completed,
        durationMs: Math.max(0, Date.now() - synthesizeStart),
      },
    };
    yield {
      type: "done",
      fullText,
      citations: prepared.citations,
      fallbackMode: false,
      provider: activeProvider,
      model: activeModel,
    };
  }
}
