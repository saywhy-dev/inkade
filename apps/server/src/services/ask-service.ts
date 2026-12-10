import {
  asAgentStepId,
  asSpaceId,
  cleanDisplaySnippet,
  containsCjk,
  countBpeTokens,
  InkadeError,
  isDocumentSavedView,
  resolveAllowedSpaceIds,
  truncateToTokenBudget,
  type AgentStepItem,
  type AgentStepSource,
  type AskCitation,
  type AskRequestInput,
  type AskStreamEvent,
  type AskSynthesisDepth,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type ParsedAskRequestInput,
  type SpaceId,
} from "@inkade/core";
import type { AiConfigRepo, DocumentRepo, RevisionLinkRepo, SpaceRepo } from "@inkade/db";
import { createAiSseTerminalTracker, streamAiModelText } from "../lib/ai-stream.ts";
import type { Principal } from "../types.ts";
import {
  createChatLanguageModel,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "./ai-provider-factory.ts";
import type { AuditService } from "./audit-service.ts";
import {
  applySafeFetchTransport,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  type SafeFetchTestTransport,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  listAuthorizedSummaries,
  loadAuthorizedActiveDocument,
} from "./scope-guard.ts";
import type { SemanticSearchService } from "./semantic-search-service.ts";
import type { ViewQueryService } from "./view-query-service.ts";

export type AskServiceTransport = SafeFetchTestTransport;

export interface PreparedAskContext {
  readonly input: ParsedAskRequestInput;
  readonly citations: readonly AskCitation[];
  readonly evidencePrompt: string;
  readonly scopeSources?: readonly AgentStepSource[] | undefined;
  readonly settings: {
    readonly enabled: boolean;
    readonly provider: "openai" | "anthropic" | "deepseek" | "ollama" | "custom";
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey: string;
    readonly temperature: number;
  };
  readonly fallbackMode: boolean;
}

export interface ValidatedAskHighlight {
  readonly highlight: DocumentHighlight;
  readonly doc: DocumentRecord;
}

export interface ValidatedAskContext {
  readonly principal: Principal;
  readonly input: ParsedAskRequestInput;
  readonly mode: "all" | "space" | "documents" | "savedView" | "tag";
  readonly strictGrounded: boolean;
  readonly depth: AskSynthesisDepth;
  readonly scopeSources: readonly AgentStepSource[];
  readonly spaceIdFilter?: SpaceId | undefined;
  readonly kindFilter?: DocumentRecord["kind"] | undefined;
  readonly tagFilter?: string | undefined;
  readonly narrowedDocIds?: ReadonlySet<DocumentId> | undefined;
  readonly explicitDocs?: readonly DocumentRecord[] | undefined;
  readonly validatedHighlights?: readonly ValidatedAskHighlight[] | undefined;
  readonly settings: PreparedAskContext["settings"];
  readonly fallbackMode: boolean;
  readonly validationDurationMs: number;
}

function buildAskSystemPrompt(
  targetLanguage?: "zh-CN" | "en-US",
  options?: {
    readonly strictGrounded?: boolean | undefined;
    readonly depth?: AskSynthesisDepth | undefined;
  },
): string {
  const strictGrounded = options?.strictGrounded === true;
  const depth = options?.depth ?? "concise";
  const lines = [
    "You are Ask Inkade, a grounded personal knowledge assistant.",
    "Answer the user's question strictly using the provided numbered context excerpts [1], [2], ... from their authorized Inkade documents.",
    "Cite supporting sources inline immediately using [1], [2], etc. matching the excerpt numbers.",
    strictGrounded
      ? "STRICT CLOSED-BOOK MODE: Do NOT introduce outside knowledge, speculation, or unverified background facts. Every substantive claim MUST be supported by at least one inline citation [n]. If any part of the question is not supported by the selected sources, explicitly state that it is not mentioned in the selected sources."
      : "If the provided excerpts do not contain enough evidence, say clearly what is missing without fabricating facts.",
    depth === "detailed"
      ? "DEPTH = DETAILED: Provide a thorough, well-structured synthesis that covers each relevant source systematically, preserving exact figures, dates, caveats, agreements, and contradictions rather than giving a brief surface-level summary."
      : "DEPTH = CONCISE: Keep the answer crisp, scannable, and focused on the highest-signal conclusions.",
    "Respond in clean, readable Markdown.",
  ];
  if (targetLanguage === "zh-CN") {
    lines.push("Write your answer in Simplified Chinese (zh-CN).");
  } else if (targetLanguage === "en-US") {
    lines.push("Write your answer in English (en-US).");
  }
  return lines.join("\n");
}

function extractHighlightWindow(doc: DocumentRecord, highlight: DocumentHighlight): string {
  const content = doc.contentMarkdown || doc.contentText || "";
  const parts: string[] = [];
  if (content) {
    const idx = content.indexOf(highlight.quote);
    if (idx >= 0) {
      const start = Math.max(0, idx - 320);
      const end = Math.min(content.length, idx + highlight.quote.length + 320);
      parts.push(content.slice(start, end).trim());
    } else {
      parts.push(`${highlight.prefixContext}${highlight.quote}${highlight.suffixContext}`.trim());
    }
  } else {
    parts.push(`${highlight.prefixContext}${highlight.quote}${highlight.suffixContext}`.trim());
  }
  if (highlight.noteMarkdown.trim()) {
    parts.push(`Highlight note: ${highlight.noteMarkdown.trim()}`);
  }
  return parts.join("\n\n");
}

function buildOfflineEvidenceAnswer(
  question: string,
  citations: readonly AskCitation[],
  targetLanguage?: "zh-CN" | "en-US",
  strictGrounded = false,
): string {
  const isZh =
    targetLanguage === "zh-CN" ||
    (targetLanguage !== "en-US" && containsCjk(question));

  if (citations.length === 0) {
    if (strictGrounded) {
      return isZh
        ? "【严格闭卷模式】所选源文档或划线中未提及与该问题直接相关的依据。请补充相关资料或换个问法。"
        : "[Strict Grounded Mode] The selected sources do not mention evidence directly answering this question.";
    }
    return isZh
      ? "当前授权范围内未检索到与该问题直接相关的笔记分块。请尝试换个关键词或扩大范围。"
      : "No matching knowledge chunks were found within your current scope. Try broadening the query or context scope.";
  }

  const header = strictGrounded
    ? isZh
      ? `【严格闭卷 · 仅基于所选资料】已匹配到 ${citations.length} 条可核验依据：\n\n`
      : `[Strict Grounded · Selected Sources Only] Matched ${citations.length} verifiable ${citations.length === 1 ? "excerpt" : "excerpts"}:\n\n`
    : isZh
      ? `已在当前授权范围内匹配到 ${citations.length} 条最相关的知识依据：\n\n`
      : `Matched ${citations.length} grounded source ${citations.length === 1 ? "excerpt" : "excerpts"} within your current scope:\n\n`;

  const bullets = citations.map((cite) => {
    const rawHeading = cite.headingPath?.trim() ?? "";
    const sameAsTitle = rawHeading.toLowerCase() === cite.title.trim().toLowerCase();
    const pageMatch = /^Page\s+(\d+)$/i.exec(rawHeading);
    const displayHeading =
      !rawHeading || sameAsTitle
        ? ""
        : pageMatch && isZh
          ? `第 ${pageMatch[1]} 页`
          : rawHeading;
    const loc = displayHeading ? ` · ${displayHeading}` : "";
    const cleanExcerpt =
      cleanDisplaySnippet(cite.excerpt, {
        title: cite.title,
        headingPath: cite.headingPath,
        maxLength: 200,
      }) || cite.title;
    return `- **[${cite.index}] ${cite.title}**${loc}\n  ${cleanExcerpt}`;
  });

  return `${header}${bullets.join("\n\n")}`;
}

export class AskService {
  private readonly transport: SafeFetchTransport;

  constructor(
    private readonly deps: {
      readonly aiConfigRepo: AiConfigRepo;
      readonly documentRepo: DocumentRepo;
      readonly spaceRepo: SpaceRepo;
      readonly revisionLinkRepo?: RevisionLinkRepo | undefined;
      readonly workspaceRepo: {
        getSavedViewById(workspaceId: string, viewId: string): Promise<{ readonly id: string; readonly filter: unknown } | null>;
      };
      readonly semanticSearch: SemanticSearchService;
      readonly viewQuery: ViewQueryService;
    },
    private readonly audit?: AuditService,
    transport?: AskServiceTransport,
  ) {
    this.transport = createSafeFetchTransport(transport);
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
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );

    if (mode === "space" && context?.spaceId) {
      assertScope(
        principal.scope,
        "read",
        { spaceId: context.spaceId, resourceType: "space" },
        allSpaces,
      );
    }

    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    const spaceFilterIds =
      mode === "space" && context?.spaceId
        ? [context.spaceId]
        : allowedSpaces === "*"
          ? undefined
          : [...allowedSpaces];

    const scopeSources: AgentStepSource[] = [];
    const { narrowedDocIds: initialNarrowedIds, explicitDocs } =
      await this.resolveContextNarrowedDocuments({
        principal,
        mode,
        context,
        allSpaces,
        spaceFilterIds,
        scopeSources,
      });

    const requestedHighlightIds: readonly HighlightId[] = [
      ...new Set([...(rawInput.highlightIds ?? []), ...(context?.highlightIds ?? [])]),
    ].slice(0, 50);

    const { validatedHighlights, narrowedDocIds } = await this.resolveValidatedHighlights({
      principal,
      requestedHighlightIds,
      explicitDocs,
      initialNarrowedIds,
      allSpaces,
      scopeSources,
    });

    const strictGrounded = rawInput.strictGrounded ?? false;
    const depth: AskSynthesisDepth = rawInput.depth ?? "concise";
    const limit = Math.min(Math.max(rawInput.limit ?? (depth === "detailed" ? 12 : 8), 1), 20);
    const searchMode = rawInput.mode ?? "hybrid";

    const settings = await this.deps.aiConfigRepo.getAiSettingsSecret(principal.workspaceId);
    const hasConfiguredLlm =
      settings.enabled &&
      Boolean(settings.model.trim()) &&
      Boolean(settings.baseUrl.trim()) &&
      (settings.provider === "ollama" || Boolean(settings.apiKey.trim()));

    const validatedBaseUrl = hasConfiguredLlm
      ? await validateAiEndpointUrl(settings.baseUrl, {
          allowPrivateLoopback: settings.provider === "ollama",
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
        ...(requestedHighlightIds.length > 0 ? { highlightIds: [...requestedHighlightIds] } : {}),
        ...(rawInput.context ? { context: { ...rawInput.context, mode } } : {}),
        ...(rawInput.targetLanguage ? { targetLanguage: rawInput.targetLanguage } : {}),
      },
      mode,
      strictGrounded,
      depth,
      scopeSources,
      ...(mode === "space" && context?.spaceId ? { spaceIdFilter: context.spaceId } : {}),
      ...(context?.kind ? { kindFilter: context.kind } : {}),
      ...(mode === "tag" && context?.tag ? { tagFilter: context.tag } : {}),
      ...(narrowedDocIds ? { narrowedDocIds } : {}),
      ...(explicitDocs.length > 0 ? { explicitDocs } : {}),
      ...(validatedHighlights.length > 0 ? { validatedHighlights } : {}),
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

  private async resolveContextNarrowedDocuments(params: {
    readonly principal: Principal;
    readonly mode: NonNullable<AskRequestInput["context"]>["mode"];
    readonly context: AskRequestInput["context"];
    readonly allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][];
    readonly spaceFilterIds: readonly SpaceId[] | undefined;
    readonly scopeSources: AgentStepSource[];
  }): Promise<{
    readonly narrowedDocIds: Set<DocumentId> | undefined;
    readonly explicitDocs: DocumentRecord[];
  }> {
    const { principal, mode, context, allSpaces, spaceFilterIds, scopeSources } = params;
    let narrowedDocIds: Set<DocumentId> | undefined;
    const explicitDocs: DocumentRecord[] = [];

    if (mode === "space" && context?.spaceId) {
      const targetSpace = allSpaces.find((s) => s.id === context.spaceId);
      if (targetSpace) {
        scopeSources.push({ label: targetSpace.name, kind: "space" });
      }
    }

    if (mode === "documents" && context?.documentIds && context.documentIds.length > 0) {
      narrowedDocIds = new Set<DocumentId>();
      for (const docId of context.documentIds) {
        const { doc } = await loadAuthorizedActiveDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          docId,
          "read",
          { allSpaces, excludeSystemInternal: true },
        );
        narrowedDocIds.add(docId);
        explicitDocs.push(doc);
        if (scopeSources.length < 6 && doc.title.trim()) {
          scopeSources.push({ label: doc.title.trim(), kind: "doc" });
        }
      }
    } else if (mode === "savedView" && context?.savedViewId) {
      const view = await this.deps.workspaceRepo.getSavedViewById(
        principal.workspaceId,
        context.savedViewId,
      );
      if (!view) {
        throw new InkadeError("NOT_FOUND", `Saved view "${context.savedViewId}" not found`);
      }
      if (!isDocumentSavedView(view as { readonly filter?: { readonly target?: "documents" | "tasks" } })) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Saved view "${context.savedViewId}" targets tasks, not documents`,
        );
      }
      const filterObj = (view.filter ?? {}) as {
        spaceId?: string;
        kind?: DocumentRecord["kind"];
        tag?: string;
        pinnedOnly?: boolean;
        unreadOnly?: boolean;
        query?: string;
        propertyFilter?: Record<string, unknown>;
      };
      const queryResult = await this.deps.viewQuery.queryView(principal, {
        ...(filterObj.spaceId ? { spaceId: asSpaceId(filterObj.spaceId) } : {}),
        ...(filterObj.kind ? { kind: filterObj.kind } : {}),
        ...(filterObj.tag ? { tag: filterObj.tag } : {}),
        ...(filterObj.pinnedOnly !== undefined ? { pinnedOnly: filterObj.pinnedOnly } : {}),
        ...(filterObj.unreadOnly !== undefined ? { unreadOnly: filterObj.unreadOnly } : {}),
        ...(filterObj.query ? { query: filterObj.query } : {}),
        ...(filterObj.propertyFilter ? { propertyFilter: filterObj.propertyFilter } : {}),
        limit: 500,
        offset: 0,
      });
      narrowedDocIds = new Set(queryResult.documents.map((d) => d.id));
    }

    if (!narrowedDocIds && spaceFilterIds !== undefined && spaceFilterIds.length === 0) {
      narrowedDocIds = new Set<DocumentId>();
    } else if (!narrowedDocIds && mode === "tag" && context?.tag) {
      scopeSources.push({ label: `#${context.tag}`, kind: "tag" });
      const { documents: taggedDocs } = await listAuthorizedSummaries(
        {
          documentRepo: this.deps.documentRepo,
          spaceRepo: this.deps.spaceRepo,
        },
        principal,
        {
          allSpaces,
          ...(context.kind !== undefined ? { kind: context.kind } : {}),
          tag: context.tag,
          ...(spaceFilterIds !== undefined ? { spaceIds: spaceFilterIds } : {}),
        },
      );
      narrowedDocIds = new Set(taggedDocs.map((d) => d.id));
    }

    return { narrowedDocIds, explicitDocs };
  }

  private async resolveValidatedHighlights(params: {
    readonly principal: Principal;
    readonly requestedHighlightIds: readonly HighlightId[];
    readonly explicitDocs: readonly DocumentRecord[];
    readonly initialNarrowedIds: Set<DocumentId> | undefined;
    readonly allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][];
    readonly scopeSources: AgentStepSource[];
  }): Promise<{
    readonly validatedHighlights: ValidatedAskHighlight[];
    readonly narrowedDocIds: Set<DocumentId> | undefined;
  }> {
    const {
      principal,
      requestedHighlightIds,
      explicitDocs,
      initialNarrowedIds,
      allSpaces,
      scopeSources,
    } = params;
    const validatedHighlights: ValidatedAskHighlight[] = [];
    let narrowedDocIds = initialNarrowedIds;

    if (requestedHighlightIds.length === 0 || !this.deps.revisionLinkRepo) {
      return { validatedHighlights, narrowedDocIds };
    }

    const docCache = new Map<DocumentId, DocumentRecord>();
    for (const doc of explicitDocs) {
      docCache.set(doc.id, doc);
    }
    for (const hlId of requestedHighlightIds) {
      const hl = await this.deps.revisionLinkRepo.getDocumentHighlightById(
        principal.workspaceId,
        hlId,
      );
      if (!hl) {
        throw new InkadeError("NOT_FOUND", `Highlight "${hlId}" not found`);
      }
      let doc = docCache.get(hl.documentId);
      if (!doc) {
        const loaded = await loadAuthorizedActiveDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          hl.documentId,
          "read",
          { allSpaces, excludeSystemInternal: true },
        );
        doc = loaded.doc;
        docCache.set(doc.id, doc);
      }
      validatedHighlights.push({ highlight: hl, doc });
      if (
        scopeSources.length < 6 &&
        doc.title.trim() &&
        !scopeSources.some((s) => s.label === doc.title.trim())
      ) {
        scopeSources.push({ label: doc.title.trim(), kind: "doc" });
      }
    }

    if (!narrowedDocIds) {
      narrowedDocIds = new Set(validatedHighlights.map((item) => item.doc.id));
    } else {
      for (const item of validatedHighlights) {
        narrowedDocIds.add(item.doc.id);
      }
    }
    return { validatedHighlights, narrowedDocIds };
  }

  private async retrieveAskEvidence(validated: ValidatedAskContext): Promise<{
    readonly citations: readonly AskCitation[];
    readonly evidencePrompt: string;
  }> {
    const depth = validated.depth;
    const limit = depth === "detailed" ? Math.min(20, Math.max(validated.input.limit, 12)) : validated.input.limit;
    const searchMode = validated.input.mode;
    const validatedHighlights = validated.validatedHighlights ?? [];
    const highlightOnlyMode =
      validatedHighlights.length > 0 &&
      validated.mode === "documents" &&
      (validated.explicitDocs?.length ?? 0) === 0;

    const rawChunkHits =
      highlightOnlyMode || (validated.narrowedDocIds && validated.narrowedDocIds.size === 0)
        ? []
        : await this.deps.semanticSearch.searchChunks(validated.principal, {
            q: validated.input.question,
            mode: searchMode,
            limit: Math.min(48, limit * 3),
            ...(validated.spaceIdFilter ? { spaceId: validated.spaceIdFilter } : {}),
            ...(validated.kindFilter ? { kind: validated.kindFilter } : {}),
            ...(validated.tagFilter ? { tag: validated.tagFilter } : {}),
            ...(validated.narrowedDocIds ? { documentIds: [...validated.narrowedDocIds] } : {}),
          });

    // Drop bare PDF attachment-stub bullets (`- *.pdf (2p)`) when substantive hits exist,
    // and diversify citations so one document never monopolizes multiple slots prematurely.
    const substantiveHits = rawChunkHits.filter((hit) => {
      const text = (hit.snippet || hit.contentText).trim();
      return !/^-?\s*\S+\.pdf\s*\(\d+p\)\s*$/i.test(text);
    });
    const candidateHits = substantiveHits.length > 0 ? substantiveHits : rawChunkHits;

    const highlightCitationSlots = Math.min(validatedHighlights.length, Math.min(limit, 12));
    const chunkBudget = Math.max(0, limit - highlightCitationSlots);

    const selectedHits: typeof candidateHits[number][] = [];
    const perDocCount = new Map<string, number>();
    for (const hit of candidateHits) {
      if (selectedHits.length >= chunkBudget) break;
      if ((perDocCount.get(hit.docId) ?? 0) === 0) {
        selectedHits.push(hit);
        perDocCount.set(hit.docId, 1);
      }
    }
    if (selectedHits.length < chunkBudget) {
      const maxPerDoc = depth === "detailed" ? 3 : selectedHits.length < Math.min(chunkBudget, 4) ? 2 : 1;
      for (const hit of candidateHits) {
        if (selectedHits.length >= chunkBudget) break;
        if (selectedHits.some((s) => s.chunkId === hit.chunkId)) continue;
        const count = perDocCount.get(hit.docId) ?? 0;
        if (count < maxPerDoc) {
          selectedHits.push(hit);
          perDocCount.set(hit.docId, count + 1);
        }
      }
    }

    interface GroundedEvidenceItem {
      readonly docId: DocumentId;
      readonly title: string;
      readonly kind: DocumentRecord["kind"];
      readonly spaceId: SpaceId;
      readonly headingPath: string | null;
      readonly nodeId: AskCitation["nodeId"];
      readonly excerpt: string;
      readonly fullBody: string;
      readonly score: number;
    }

    const evidenceItems: GroundedEvidenceItem[] = [];
    const coveredDocIds = new Set<DocumentId>();

    // 1. User-selected highlights (injected first with surrounding paragraph context & note)
    for (const item of validatedHighlights.slice(0, highlightCitationSlots)) {
      const fullBody = extractHighlightWindow(item.doc, item.highlight);
      coveredDocIds.add(item.doc.id);
      evidenceItems.push({
        docId: item.doc.id,
        title: item.doc.title,
        kind: item.doc.kind,
        spaceId: item.doc.spaceId,
        headingPath: item.highlight.noteMarkdown.trim()
          ? `Highlight · ${item.highlight.noteMarkdown.trim().slice(0, 48)}`
          : "Highlight",
        nodeId: null,
        excerpt: item.highlight.quote.slice(0, 220),
        fullBody,
        score: 1,
      });
    }

    // 2. Semantic/FTS retrieved chunks
    for (const hit of selectedHits) {
      coveredDocIds.add(hit.docId);
      evidenceItems.push({
        docId: hit.docId,
        title: hit.title,
        kind: hit.kind,
        spaceId: hit.spaceId,
        headingPath: hit.headingPath,
        nodeId: hit.nodeId,
        excerpt: hit.snippet || truncateToTokenBudget(hit.contentText, 120),
        fullBody: hit.contentText,
        score: hit.score,
      });
    }

    // 3. Guarantee every explicitly picked document contributes grounded evidence even for broad synthesis prompts
    if (validated.explicitDocs && validated.explicitDocs.length > 0) {
      for (const doc of validated.explicitDocs) {
        if (evidenceItems.length >= limit) break;
        if (coveredDocIds.has(doc.id)) continue;
        const rawBody = (doc.contentMarkdown || doc.contentText || doc.excerpt || "").trim();
        if (!rawBody) continue;
        coveredDocIds.add(doc.id);
        evidenceItems.push({
          docId: doc.id,
          title: doc.title,
          kind: doc.kind,
          spaceId: doc.spaceId,
          headingPath: null,
          nodeId: null,
          excerpt: truncateToTokenBudget(rawBody, 120),
          fullBody: rawBody,
          score: 0.5,
        });
      }
    }

    const citations: AskCitation[] = evidenceItems.map((item, idx) => ({
      index: idx + 1,
      docId: item.docId,
      title: item.title,
      kind: item.kind,
      spaceId: item.spaceId,
      headingPath: item.headingPath,
      nodeId: item.nodeId,
      excerpt: item.excerpt,
      score: item.score,
    }));

    const contextBlocks: string[] = [];
    let runningTokens = 0;
    const maxContextTokens = depth === "detailed" ? 10_000 : 6000;
    const perBlockCap = depth === "detailed" ? 1100 : 750;
    for (const [i, item] of evidenceItems.entries()) {
      const citeNum = i + 1;
      const meta = [
        `[${citeNum}] ${item.title} (${item.docId})`,
        item.headingPath ? `Section: ${item.headingPath}` : null,
        item.nodeId ? `Node: ${item.nodeId}` : null,
      ]
        .filter(Boolean)
        .join(" | ");
      const remaining = maxContextTokens - runningTokens;
      if (remaining <= 64) break;
      const body = truncateToTokenBudget(item.fullBody, Math.min(perBlockCap, remaining - 32));
      const block = `${meta}\n${body}`;
      runningTokens += countBpeTokens(block);
      contextBlocks.push(block);
    }

    const evidencePrompt = [
      `Question: ${validated.input.question}`,
      "",
      "Authorized Knowledge Excerpts:",
      contextBlocks.length > 0 ? contextBlocks.join("\n\n---\n\n") : "(No relevant excerpts found)",
    ].join("\n");

    if (validated.principal.kind === "token" && this.audit) {
      await this.audit
        .recordPrincipalEvent(validated.principal, {
          transport: "rest",
          action: "ask_inkade",
          resource: `ask:${validated.mode}`,
          spaceId: validated.spaceIdFilter ?? null,
          decision: "allowed",
          summary: `Ask Inkade (${citations.length} citations): ${validated.input.question.slice(0, 80)}`,
        })
        .catch(() => { /* citation link persistence failure must not break stream answer */ });
    }

    return { citations, evidencePrompt };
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
      validated.input.targetLanguage === "zh-CN" ||
      (validated.input.targetLanguage !== "en-US" && containsCjk(validated.input.question));

    yield {
      type: "stage",
      step: {
        id: asAgentStepId("scope"),
        label: isZh ? "锁定授权上下文范围" : "Locking authorized scope",
        status: "completed",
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
        status: "running",
      },
    };

    const retrieveStart = Date.now();
    const { citations, evidencePrompt } = await this.retrieveAskEvidence(validated);
    if (signal?.aborted) return;

    const uniqueCitationSources: AgentStepSource[] = [];
    const seenDocIds = new Set<string>();
    for (const cite of citations) {
      if (seenDocIds.has(cite.docId)) continue;
      seenDocIds.add(cite.docId);
      const label = cite.title.trim();
      if (label) {
        uniqueCitationSources.push({ label, kind: "doc" });
      }
      if (uniqueCitationSources.length >= 6) break;
    }

    yield {
      type: "stage",
      step: {
        id: asAgentStepId("retrieve"),
        label: isZh
          ? `已匹配 ${citations.length} 条引用片段`
          : `Matched ${citations.length} grounded excerpts`,
        status: "completed",
        durationMs: Math.max(0, Date.now() - retrieveStart),
        ...(uniqueCitationSources.length > 0 ? { sources: uniqueCitationSources } : {}),
      },
    };

    const prepared: PreparedAskContext = {
      input: validated.input,
      citations,
      evidencePrompt,
      scopeSources: validated.scopeSources,
      settings: validated.settings,
      fallbackMode: validated.fallbackMode,
    };

    yield* this.streamPreparedAsk(prepared, signal);
  }

  async *streamPreparedAsk(
    prepared: PreparedAskContext,
    signal?: AbortSignal,
  ): AsyncGenerator<AskStreamEvent, void, void> {
    const activeProvider = prepared.fallbackMode ? "local-rag" : prepared.settings.provider;
    const activeModel = prepared.fallbackMode ? "evidence-summary" : prepared.settings.model;
    const isZh =
      prepared.input.targetLanguage === "zh-CN" ||
      (prepared.input.targetLanguage !== "en-US" && containsCjk(prepared.input.question));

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
      status: "running",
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
          status: "completed",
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
      if (event.type === "aborted") {
        return;
      }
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
            status: "failed",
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
        status: "completed",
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
