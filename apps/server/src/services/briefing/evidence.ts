import {
  asDocumentId,
  cleanDisplaySnippet,
  containsCjk,
  evaluateScopeAccess,
  InkadeError,
  resolveAllowedSpaceIds,
  type AgentBriefingJobRecord,
  type BriefingCitation,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { extractClipSourceMeta, renderTemplateTokens } from "./render.ts";
import type { BriefingServiceDeps, GatheredBriefingEvidence, OpenTaskSummary } from "./types.ts";

interface CitationAccumulator {
  readonly list: BriefingCitation[];
  push(params: {
    readonly docId: DocumentId;
    readonly title: string;
    readonly kind: DocumentRecord["kind"];
    readonly spaceId: SpaceId;
    readonly excerpt: string;
    readonly url?: string | undefined;
  }): void;
}

export function resolveEffectiveSourceSpaces(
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
  const seenDocIds = new Set<DocumentId>();

  return {
    list,
    push(params) {
      if (seenDocIds.has(params.docId)) return;
      seenDocIds.add(params.docId);
      const cleanExcerpt = cleanDisplaySnippet(params.excerpt, {
        title: params.title,
        maxLength: 280,
      });
      list.push({
        index: list.length + 1,
        docId: params.docId,
        title: params.title,
        kind: params.kind,
        spaceId: params.spaceId,
        excerpt: cleanExcerpt,
        ...(params.url ? { url: params.url } : {}),
      });
    },
  };
}

async function collectClipAndRssEvidence(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  effectiveSourceSpaces: SpaceId[] | undefined,
  citations: CitationAccumulator,
): Promise<void> {
  if (job.sources.includeClipsLastDays <= 0 && !job.sources.includeRssFeeds) {
    return;
  }

  const clipSummaries = await deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
    spaceIds: effectiveSourceSpaces,
    kind: "clip",
    allowedKinds: principal.scope.allowedKinds,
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
      job.sources.includeClipsLastDays > 0 &&
      (!Number.isFinite(createdMs) || createdMs >= cutoffMs);

    if (isRss && job.sources.includeRssFeeds && rssCount < job.sources.maxItemsPerSource) {
      citations.push({
        docId: summary.id,
        title: summary.title,
        kind: summary.kind,
        spaceId: summary.spaceId,
        excerpt: summary.excerpt || summary.title,
        url: summary.sourceUrl,
      });
      rssCount += 1;
      continue;
    }

    if (!isRss && withinWindow && clipCount < job.sources.maxItemsPerSource) {
      citations.push({
        docId: summary.id,
        title: summary.title,
        kind: summary.kind,
        spaceId: summary.spaceId,
        excerpt: summary.excerpt || summary.title,
        url: summary.sourceUrl,
      });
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
  const contextPackSlugs: string[] = [];
  for (const packId of job.sources.contextPackIds) {
    const pack = await deps.contextPackRepo.getContextPackById(principal.workspaceId, packId);
    if (!pack) continue;
    try {
      const rendered = await deps.contextPackService.renderPackBySlug(principal, pack.slug);
      contextPackSlugs.push(pack.slug);
      for (const item of rendered.items.slice(0, job.sources.maxItemsPerSource)) {
        citations.push({
          docId: item.docId,
          title: item.title,
          kind: item.kind,
          spaceId: item.spaceId,
          excerpt: item.content,
        });
      }
    } catch (err) {
      if (err instanceof InkadeError && err.code === "FORBIDDEN") {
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
  effectiveSourceSpaces: SpaceId[] | undefined,
  citations: CitationAccumulator,
): Promise<OpenTaskSummary[]> {
  if (!job.sources.includeTasks) {
    return [];
  }

  const taskRows = await deps.outlineRepo.listDocumentTasks(principal.workspaceId, {
    status: "open",
    spaceIds: effectiveSourceSpaces,
    allowedKinds: principal.scope.allowedKinds,
    tagAllowlist: principal.scope.tagAllowlist,
    limit: job.sources.maxItemsPerSource,
  });

  const openTasks: OpenTaskSummary[] = [];
  const taskDocCache = new Map<DocumentId, SpaceId>();

  for (const row of taskRows) {
    openTasks.push({
      title: row.task.title,
      docId: row.task.docId,
      docTitle: row.documentTitle,
      dueDate: row.task.dueDate,
      scheduledDate: row.task.scheduledDate,
    });
    let docSpaceId = taskDocCache.get(row.task.docId);
    if (!docSpaceId) {
      const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, row.task.docId);
      docSpaceId = doc?.spaceId ?? row.task.spaceId;
      taskDocCache.set(row.task.docId, docSpaceId);
    }
    const isZhTask = containsCjk(job.name + row.task.title);
    citations.push({
      docId: row.task.docId,
      title: row.documentTitle,
      kind: row.documentKind,
      spaceId: docSpaceId,
      excerpt: isZhTask
        ? `未完待办：${row.task.title}${row.task.dueDate ? `（截止 ${row.task.dueDate}）` : ""}`
        : `Open task: ${row.task.title}${row.task.dueDate ? ` (due ${row.task.dueDate})` : ""}`,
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
    mode: "hybrid",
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
    citations.push({
      docId: asDocumentId(hit.docId),
      title: hit.title,
      kind: hit.kind,
      spaceId: hit.spaceId,
      excerpt: hit.snippet || hit.contentText,
    });
  }
}

export function formatEvidencePrompt(
  citations: readonly BriefingCitation[],
  openTasks: readonly OpenTaskSummary[],
): string {
  const evidenceBlocks = citations.map((cite) => {
    const urlPart = cite.url ? `\nURL: ${cite.url}` : "";
    return `[${cite.index}] Title: ${cite.title} (docId: ${cite.docId}, kind: ${cite.kind})${urlPart}\nExcerpt: ${cite.excerpt}`;
  });
  const taskBlock =
    openTasks.length > 0
      ? `\n\nOpen Tasks:\n${openTasks
          .map(
            (t) =>
              `- ${t.title} (from ${t.docTitle}${t.dueDate ? `, due ${t.dueDate}` : t.scheduledDate ? `, scheduled ${t.scheduledDate}` : ""})`,
          )
          .join("\n")}`
      : "";
  return `${evidenceBlocks.join("\n\n")}${taskBlock}`.trim();
}

/**
 * Defence-in-depth scope verdict resolver used after every evidence collection step.
 *
 * The SQL scope pushdown already narrows the candidate rows, but briefing evidence is the last
 * hop before document titles/excerpts leave the server inside an external LLM prompt. Re-running
 * the canonical `evaluateScopeAccess` decision per document guarantees that a single upstream
 * scope gap (empty allow-slice, missed tag predicate, stale cache) can never leak out-of-scope
 * bodies to the configured provider.
 */
function createScopeVerdictResolver(
  deps: BriefingServiceDeps,
  principal: Principal,
  allSpaces: readonly Space[],
): (docId: DocumentId) => Promise<boolean> {
  const cache = new Map<DocumentId, DocumentRecord | null>();
  return async (docId: DocumentId): Promise<boolean> => {
    let doc = cache.get(docId);
    if (doc === undefined) {
      doc = await deps.documentRepo.getDocumentById(principal.workspaceId, docId);
      cache.set(docId, doc);
    }
    if (!doc || doc.trashedAt !== null) return false;
    return evaluateScopeAccess(
      principal.scope,
      "read",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    ).allowed;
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
    return {
      citations: [],
      evidencePrompt: "",
      openTasks: [],
      contextPackSlugs: [],
      allowedDocumentIds: [],
    };
  }

  const citations = createCitationAccumulator();
  await collectClipAndRssEvidence(deps, principal, job, effectiveSourceSpaces, citations);
  const contextPackSlugs = await collectContextPackEvidence(deps, principal, job, citations);
  const collectedOpenTasks = await collectOpenTaskEvidence(
    deps,
    principal,
    job,
    effectiveSourceSpaces,
    citations,
  );
  await collectHybridSearchEvidence(deps, principal, job, effectiveSourceSpaces, citations);

  const isInScope = createScopeVerdictResolver(deps, principal, allSpaces);

  const inScopeCitations: BriefingCitation[] = [];
  for (const citation of citations.list) {
    if (!(await isInScope(citation.docId))) continue;
    inScopeCitations.push({ ...citation, index: inScopeCitations.length + 1 });
  }
  const inScopeCitationIds = new Set(inScopeCitations.map((citation) => citation.docId));
  const openTasks = collectedOpenTasks.filter((task) => inScopeCitationIds.has(task.docId));

  const scopedDocs = await deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
    spaceIds: effectiveSourceSpaces,
    allowedKinds: principal.scope.allowedKinds,
    tagAllowlist: principal.scope.tagAllowlist,
    limit: 100,
  });

  const allowedDocumentIds = new Set<DocumentId>(inScopeCitationIds);
  for (const summary of scopedDocs) {
    if (await isInScope(summary.id)) {
      allowedDocumentIds.add(summary.id);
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
