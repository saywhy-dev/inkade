import {
  asDocumentId,
  asTaskId,
  cleanDisplaySnippet,
  containsCjk,
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  INKADE_ERROR_CODES,
  InkadeError,
  matchesEntityTypePattern,
  resolveAllowedSpaceIds,
  type AgentBriefingJobRecord,
  type BriefingCitation,
  type DocumentId,
  type DocumentRecord,
  type OpenEntityType,
  type Space,
  type SpaceId,
  DOCUMENT_KINDS,
  SEMANTIC_SEARCH_MODES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { buildEntityScopePushdown } from "../scope-guard.ts";
import { loadEntityTargetRecord, toLoadedScopeTarget, type LoadedEntityTarget } from "../entity-target-auth.ts";
import { extractClipSourceMeta, renderTemplateTokens } from "./render.ts";
import type { BriefingServiceDeps, GatheredBriefingEvidence, OpenTaskSummary } from "./types.ts";

interface CitationAccumulator {
  readonly list: BriefingCitation[];
  push(params: {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
    readonly docId?: DocumentId | undefined;
    readonly projectId?: BriefingCitation["projectId"] | undefined;
    readonly title: string;
    readonly kind?: DocumentRecord["kind"] | undefined;
    readonly spaceId: SpaceId;
    readonly excerpt: string;
    readonly url?: string | undefined;
  }): void;
}

function isEntityTypeAllowedInScope(principal: Principal, entityType: OpenEntityType): boolean {
  const patterns = principal.scope.allowedEntityTypes;
  if (!patterns) return true;
  return patterns.some((pattern) => matchesEntityTypePattern(entityType, pattern));
}

function resolveEffectiveSourceSpaces(
  principal: Principal,
  job: AgentBriefingJobRecord,
  allSpaces: readonly Space[],
): SpaceId[] | undefined {
  const scopeAllowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  if (job.sources.spaceIds === "*") {
    return scopeAllowedSpaces === "*" ? undefined : [...scopeAllowedSpaces];
  }
  if (scopeAllowedSpaces === "*") {
    return [...job.sources.spaceIds];
  }
  const allowedSet = new Set(scopeAllowedSpaces);
  return job.sources.spaceIds.filter((id) => allowedSet.has(id));
}

function createCitationAccumulator(): CitationAccumulator {
  const list: BriefingCitation[] = [];
  const seenKeys = new Set<string>();

  return {
    list,
    push(params) {
      const dedupeKey = `${params.entityType}:${params.entityId}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);
      const cleanExcerpt = cleanDisplaySnippet(params.excerpt, {
        title: params.title,
        maxLength: 280,
      });
      list.push({
        index: list.length + 1,
        entityType: params.entityType,
        entityId: params.entityId,
        ...(params.docId !== undefined ? { docId: params.docId } : {}),
        ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
        title: params.title,
        ...(params.kind !== undefined ? { kind: params.kind } : {}),
        spaceId: params.spaceId,
        excerpt: cleanExcerpt,
        ...(params.url ? { url: params.url } : {}),
      });
    },
  };
}

function pushClipSummaryCitation(
  citations: CitationAccumulator,
  summary: { readonly id: DocumentId; readonly title: string; readonly kind: DocumentRecord["kind"]; readonly spaceId: SpaceId; readonly excerpt: string; readonly sourceUrl?: string | null | undefined },
): void {
  citations.push({
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: summary.id,
    docId: summary.id,
    title: summary.title,
    kind: summary.kind,
    spaceId: summary.spaceId,
    excerpt: summary.excerpt || summary.title,
    url: summary.sourceUrl ?? undefined,
  });
}

async function collectClipAndRssEvidence(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  effectiveSourceSpaces: SpaceId[] | undefined,
  citations: CitationAccumulator,
): Promise<void> {
  if (!isEntityTypeAllowedInScope(principal, "document")) return;
  if (job.sources.includeClipsLastDays <= 0 && !job.sources.includeRssFeeds) return;

  const clipSummaries = await deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, {
    spaceIds: effectiveSourceSpaces,
    kind: DOCUMENT_KINDS.byKey.Clip,
    allowedEntityTypes: principal.scope.allowedEntityTypes,
    tagAllowlist: principal.scope.tagAllowlist,
    limit: Math.max(20, job.sources.maxItemsPerSource * 3),
  });

  const cutoffMs = Date.now() - Math.max(1, job.sources.includeClipsLastDays) * 86_400_000;
  let clipCount = 0;
  let rssCount = 0;

  for (const summary of clipSummaries) {
    const { isRss } = extractClipSourceMeta(summary);
    const createdMs = Date.parse(summary.createdAt);
    const withinWindow =
      job.sources.includeClipsLastDays > 0 && (!Number.isFinite(createdMs) || createdMs >= cutoffMs);

    if (isRss && job.sources.includeRssFeeds && rssCount < job.sources.maxItemsPerSource) {
      pushClipSummaryCitation(citations, summary);
      rssCount += 1;
    } else if (!isRss && withinWindow && clipCount < job.sources.maxItemsPerSource) {
      pushClipSummaryCitation(citations, summary);
      clipCount += 1;
    }
  }
}

async function collectContextPackEvidence(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  citations: CitationAccumulator,
): Promise<string[]> {
  if (!isEntityTypeAllowedInScope(principal, "document")) {
    return [];
  }
  const contextPackSlugs: string[] = [];
  for (const packId of job.sources.contextPackIds) {
    const pack = await deps.kernel.object.getContextPackById(principal.workspaceId, packId);
    if (!pack) continue;
    try {
      const rendered = await deps.contextPackService.renderPackBySlug(principal, pack.slug);
      contextPackSlugs.push(pack.slug);
      for (const item of rendered.items.slice(0, job.sources.maxItemsPerSource)) {
        citations.push({
          entityType: item.target.entityType,
          entityId: item.target.entityId,
          ...(item.target.entityType === CORE_ENTITY_TYPES.byKey.Document
            ? { docId: asDocumentId(item.target.entityId) }
            : {}),
          title: item.title,
          ...(item.kind ? { kind: item.kind } : {}),
          spaceId: item.spaceId,
          excerpt: item.content,
        });
      }
    } catch (err) {
      if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.Forbidden) {
        continue;
      }
      throw err;
    }
  }
  return contextPackSlugs;
}

async function collectOpenTaskEvidence(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  allSpaces: readonly Space[],
  effectiveSourceSpaces: SpaceId[] | undefined,
  citations: CitationAccumulator,
): Promise<OpenTaskSummary[]> {
  if (!job.sources.includeTasks) {
    return [];
  }
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task", {
    ...(effectiveSourceSpaces !== undefined ? { spaceIds: effectiveSourceSpaces } : {}),
    includeTrashed: false,
  });
  if (pushdown.isEmpty) {
    return [];
  }

  const listed = await deps.kernel.work.listTasks(principal.workspaceId, {
    scope: pushdown.filter,
    includeCompleted: false,
    includeTrashed: false,
    limit: job.sources.maxItemsPerSource,
  });

  const openTasks: OpenTaskSummary[] = [];
  for (const task of listed.tasks) {
    const label = task.taskKey ? `${task.taskKey} ${task.title}` : task.title;
    openTasks.push({
      entityType: "task",
      taskId: task.id,
      title: task.title,
      spaceId: task.spaceId,
      projectId: task.projectId,
      taskKey: task.taskKey,
      docTitle: label,
      dueDate: task.dueDate,
      scheduledDate: task.scheduledDate,
    });
    const isZhTask = containsCjk(job.name + task.title);
    citations.push({
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      entityId: task.id,
      projectId: task.projectId,
      title: label,
      spaceId: task.spaceId,
      excerpt: isZhTask
        ? `未完待办：${label}${task.dueDate ? `（截止 ${task.dueDate}）` : ""}`
        : `Open task: ${label}${task.dueDate ? ` (due ${task.dueDate})` : ""}`,
    });
  }

  return openTasks;
}

async function collectHybridSearchEvidence(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  effectiveSourceSpaces: SpaceId[] | undefined,
  citations: CitationAccumulator,
): Promise<void> {
  const renderedQuery = renderTemplateTokens(job.promptTemplate, job).slice(0, 300);
  const searchHits = await deps.semanticSearch.searchChunks(principal, {
    q: renderedQuery || job.name,
    mode: SEMANTIC_SEARCH_MODES.byKey.Hybrid,
    spaceId:
      effectiveSourceSpaces && effectiveSourceSpaces.length === 1
        ? effectiveSourceSpaces[0]
        : undefined,
    limit: job.sources.maxItemsPerSource,
  });
  const allowedSourceSpaceSet = effectiveSourceSpaces ? new Set(effectiveSourceSpaces) : null;
  for (const hit of searchHits) {
    if (allowedSourceSpaceSet && !allowedSourceSpaceSet.has(hit.spaceId)) {
      continue;
    }
    const entityType = hit.entityType;
    const docId = hit.documentId ?? (entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(hit.entityId) : undefined);
    citations.push({
      entityType,
      entityId: hit.entityId,
      ...(docId !== undefined ? { docId } : {}),
      ...(hit.projectId ? { projectId: hit.projectId } : {}),
      title: hit.title,
      ...(hit.kind ? { kind: hit.kind } : {}),
      spaceId: hit.spaceId,
      excerpt: hit.snippet || hit.contentText,
    });
  }
}

function formatEvidencePrompt(
  citations: readonly BriefingCitation[],
  openTasks: readonly OpenTaskSummary[],
): string {
  const evidenceBlocks = citations.map((cite) => {
    const urlPart = cite.url ? `\nURL: ${cite.url}` : "";
    const entityType = cite.entityType ?? "document";
    const entityId = cite.entityId ?? cite.docId ?? "unknown";
    const kindPart = cite.kind ? `, kind: ${cite.kind}` : "";
    return `[${cite.index}] Title: ${cite.title} (${entityType}: ${entityId}${kindPart})${urlPart}\nExcerpt: ${cite.excerpt}`;
  });
  const taskBlock =
    openTasks.length > 0
      ? `\n\nOpen Tasks:\n${openTasks
          .map(
            (t) =>
              `- ${t.title} (${t.taskKey ?? t.taskId}${t.dueDate ? `, due ${t.dueDate}` : t.scheduledDate ? `, scheduled ${t.scheduledDate}` : ""})`,
          )
          .join("\n")}`
      : "";
  return `${evidenceBlocks.join("\n\n")}${taskBlock}`.trim();
}

/**
 * Defence-in-depth scope verdict resolver executed before any entity metadata/snippets leave
 * the server for LLM synthesis or external wake dispatch.
 */
function createScopeVerdictResolver(
  deps: BriefingServiceDeps,
  principal: Principal,
  allSpaces: readonly Space[],
): (entityType: OpenEntityType, entityId: string) => Promise<boolean> {
  const cache = new Map<string, LoadedEntityTarget | null>();
  return async (entityType: OpenEntityType, entityId: string): Promise<boolean> => {
    const key = `${entityType}:${entityId}`;
    let loaded = cache.get(key);
    if (loaded === undefined) {
      loaded = await loadEntityTargetRecord(deps.kernel, principal.workspaceId, {
        entityType,
        entityId,
      });
      cache.set(key, loaded);
    }
    if (!loaded || loaded.trashed) return false;
    return evaluateScopeAccess(principal.scope, "read", toLoadedScopeTarget(loaded), allSpaces).allowed;
  };
}

export async function gatherBriefingEvidence(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  allSpaces: readonly Space[],
): Promise<GatheredBriefingEvidence> {
  const effectiveSourceSpaces = resolveEffectiveSourceSpaces(principal, job, allSpaces);
  if (effectiveSourceSpaces && effectiveSourceSpaces.length === 0) {
    return { citations: [], evidencePrompt: "", openTasks: [], contextPackSlugs: [], allowedDocumentIds: [] };
  }

  const citations = createCitationAccumulator();
  await collectClipAndRssEvidence(deps, principal, job, effectiveSourceSpaces, citations);
  const contextPackSlugs = await collectContextPackEvidence(deps, principal, job, citations);
  const collectedOpenTasks = await collectOpenTaskEvidence(deps, principal, job, allSpaces, effectiveSourceSpaces, citations);
  await collectHybridSearchEvidence(deps, principal, job, effectiveSourceSpaces, citations);

  const isInScope = createScopeVerdictResolver(deps, principal, allSpaces);
  const inScopeCitations: BriefingCitation[] = [];
  for (const citation of citations.list) {
    const entityType = citation.entityType ?? "document";
    const entityId = citation.entityId ?? citation.docId;
    if (!entityId || !(await isInScope(entityType, entityId))) continue;
    inScopeCitations.push({ ...citation, index: inScopeCitations.length + 1 });
  }
  const visibleTaskIds = new Set(
    inScopeCitations.filter((c) => c.entityType === CORE_ENTITY_TYPES.byKey.Task && c.entityId).map((c) => asTaskId(c.entityId!)),
  );
  const openTasks = collectedOpenTasks.filter((task) => visibleTaskIds.has(task.taskId));
  const allowedDocumentIds = new Set<DocumentId>(
    inScopeCitations.map((c) => c.docId).filter((id): id is DocumentId => id !== undefined),
  );

  if (isEntityTypeAllowedInScope(principal, "document")) {
    const scopedDocs = await deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, {
      spaceIds: effectiveSourceSpaces,
      allowedEntityTypes: principal.scope.allowedEntityTypes,
      tagAllowlist: principal.scope.tagAllowlist,
      limit: 100,
    });
    for (const summary of scopedDocs) {
      if (await isInScope("document", summary.id)) allowedDocumentIds.add(summary.id);
    }
  }

  return {
    citations: inScopeCitations,
    evidencePrompt: formatEvidencePrompt(inScopeCitations, openTasks),
    openTasks,
    contextPackSlugs,
    allowedDocumentIds: [...allowedDocumentIds],
  };
}
