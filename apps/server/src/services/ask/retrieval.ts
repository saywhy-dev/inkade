import {
  ASK_CONTEXT_MODES,
  ASK_SYNTHESIS_DEPTHS,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  intersectEntityTypePatterns,
  resolveAllowedSpaceIds,
  settleBudgetedDocument,
  truncateToTokenBudget,
  type AgentStepSource,
  type AskCitation,
  type AskContextMode,
  type AskRecordCitation,
  type AskRequestInput,
  type AskSynthesisDepth,
  type AskTextCitation,
  type BudgetTruncationReason,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type OpenEntityType,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import { buildUntrustedDataNotice, wrapUntrustedDataBlock } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { assertScope, buildScopeFilter, matchesAnyEntityType } from "../scope-guard.ts";
import {
  narrowScopeByEntities,
  narrowScopeByProject,
  narrowScopeBySavedView,
  narrowScopeByTag,
} from "./scope-narrowing.ts";
import type { AskServiceDeps, ValidatedAskContext } from "./types.ts";

type SemanticSearchHit = Awaited<ReturnType<AskServiceDeps["semanticSearch"]["searchChunks"]>>[number];

export interface ContextNarrowingResult {
  readonly narrowedEntityIds: Set<string> | undefined;
  readonly explicitDocs: DocumentId[];
  readonly explicitRefs: EntityRef[];
  readonly explicitTasks: TaskRecord[];
  readonly explicitProjects: ProjectRecord[];
  readonly entityTypeFilter: OpenEntityType | undefined;
  readonly spaceIdFilter: SpaceId | undefined;
  readonly projectIdFilter: ValidatedAskContext["projectIdFilter"];
}

export async function resolveAskContextScopeOp(params: {
  readonly deps: AskServiceDeps;
  readonly principal: Principal;
  readonly mode: AskContextMode;
  readonly context: AskRequestInput["context"];
  readonly allSpaces: readonly Space[];
  readonly scopeSources: AgentStepSource[];
}): Promise<ContextNarrowingResult> {
  const { deps, principal, mode, context, allSpaces, scopeSources } = params;
  const scopeFilter = buildScopeFilter(principal, allSpaces);
  let narrowedEntityIds: Set<string> | undefined;
  const explicitDocs: DocumentId[] = [];
  const explicitRefs: EntityRef[] = [];
  const explicitTasks: TaskRecord[] = [];
  const explicitProjects: ProjectRecord[] = [];
  let entityTypeFilter = context?.entityType;
  const spaceIdFilter = mode === ASK_CONTEXT_MODES.byKey.Space ? context?.spaceId : undefined;
  let projectIdFilter = context?.projectId;

  if (mode === ASK_CONTEXT_MODES.byKey.Space && context?.spaceId) {
    assertScope(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: context.spaceId }, allSpaces);
    const space = allSpaces.find((s) => s.id === context.spaceId);
    if (space) scopeSources.push({ label: space.name, kind: "space" });
  }
  if (mode === ASK_CONTEXT_MODES.byKey.Project) {
    const narrowed = await narrowScopeByProject(deps, principal, context?.projectId, scopeSources);
    projectIdFilter = narrowed.projectId;
    explicitProjects.push(narrowed.project);
  }
  if (mode === ASK_CONTEXT_MODES.byKey.Entities) {
    const narrowed = await narrowScopeByEntities(deps, principal, context, allSpaces, scopeSources);
    narrowedEntityIds = narrowed.narrowedEntityIds;
    explicitDocs.push(...narrowed.explicitDocs);
    explicitRefs.push(...narrowed.explicitRefs);
    explicitTasks.push(...narrowed.explicitTasks);
    explicitProjects.push(...narrowed.explicitProjects);
    entityTypeFilter = entityTypeFilter ?? narrowed.inferredEntityType;
  } else if (mode === ASK_CONTEXT_MODES.byKey.SavedView && context?.savedViewId) {
    const narrowed = await narrowScopeBySavedView(deps, principal, context.savedViewId);
    narrowedEntityIds = narrowed.narrowedEntityIds;
    entityTypeFilter = entityTypeFilter ?? narrowed.inferredEntityType;
  } else if (mode === ASK_CONTEXT_MODES.byKey.Tag && context?.tag) {
    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    narrowedEntityIds = await narrowScopeByTag(deps, principal, context, allSpaces, allowedSpaces, entityTypeFilter, scopeSources);
  }

  if (scopeFilter.isEmpty) {
    narrowedEntityIds = new Set<string>();
  } else if (entityTypeFilter && scopeFilter.allowedEntityTypes) {
    if (intersectEntityTypePatterns([entityTypeFilter], scopeFilter.allowedEntityTypes).length === 0) {
      narrowedEntityIds = new Set<string>();
    }
  }

  return { narrowedEntityIds, explicitDocs, explicitRefs, explicitTasks, explicitProjects, entityTypeFilter, spaceIdFilter, projectIdFilter };
}

type AskCitationDraft = Omit<AskTextCitation, "index"> | Omit<AskRecordCitation, "index">;

export interface AskEvidenceEntry {
  readonly citation: AskCitationDraft;
  readonly fullBody: string;
}

export interface AskEvidencePromptBudget {
  readonly maxContextTokens?: number | undefined;
  readonly maxUtf8Bytes?: number | undefined;
  readonly perBlockCap?: number | undefined;
}

export interface BuiltAskEvidencePrompt {
  readonly evidencePrompt: string;
  readonly citations: readonly AskCitation[];
  readonly totalTokens: number;
  readonly totalUtf8Bytes: number;
  readonly truncationReason: BudgetTruncationReason;
}

function buildRecordEntryForTask(task: TaskRecord, score: number): AskEvidenceEntry {
  const title = task.taskKey ? `${task.taskKey}: ${task.title}` : task.title;
  const fieldKeys = [
    ...(task.taskKey ? ["taskKey"] : []),
    "priority",
    "statusId",
    ...(task.dueDate ? ["dueDate"] : []),
    ...(task.assigneeId ? ["assigneeId"] : []),
    ...(task.tags.length > 0 ? ["tags"] : []),
  ];
  const summary = [
    `Priority: ${task.priority}`,
    task.dueDate ? `Due: ${task.dueDate}` : null,
    task.completedAt ? `Completed: ${task.completedAt}` : null,
    task.tags.length > 0 ? `Tags: ${task.tags.join(", ")}` : null,
    task.descriptionMarkdown.trim() ? task.descriptionMarkdown.trim().slice(0, 240) : null,
  ]
    .filter(Boolean)
    .join(" | ");
  const fullBody = [title, summary, task.descriptionMarkdown.trim()].filter(Boolean).join("\n\n");
  return {
    citation: {
      kind: "record",
      target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
      title,
      spaceId: task.spaceId,
      trustTier: task.trustTier ?? "owner_authored",
      score,
      fieldKeys: fieldKeys.length > 0 ? fieldKeys : ["title"],
      summary: summary || title,
      excerpt: summary.slice(0, 200),
    },
    fullBody,
  };
}

function buildRecordEntryForProject(project: ProjectRecord, score: number): AskEvidenceEntry {
  const title = `${project.keyPrefix}: ${project.name}`;
  const summary = [
    `Status: ${project.status}`,
    project.targetDate ? `Target: ${project.targetDate}` : null,
    project.summary.trim() ? project.summary.trim().slice(0, 240) : null,
  ]
    .filter(Boolean)
    .join(" | ");
  return {
    citation: {
      kind: "record",
      target: { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: project.id },
      title,
      spaceId: project.spaceId,
      trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      score,
      fieldKeys: ["keyPrefix", "status", "targetDate", "summary"],
      summary: summary || title,
      excerpt: summary.slice(0, 200),
    },
    fullBody: [title, summary, project.summary.trim()].filter(Boolean).join("\n\n"),
  };
}

function mapChunkHitToEntry(hit: SemanticSearchHit): AskEvidenceEntry {
  const excerpt = hit.snippet || truncateToTokenBudget(hit.contentText, 120);
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.Task || hit.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    return {
      citation: {
        kind: "record",
        target: { entityType: hit.entityType, entityId: hit.entityId },
        title: hit.title,
        spaceId: hit.spaceId,
        trustTier: hit.trustTier,
        score: hit.score,
        fieldKeys: ["title", "snippet"],
        summary: excerpt,
        excerpt,
      },
      fullBody: hit.contentText,
    };
  }
  return {
    citation: {
      kind: "text",
      target: { entityType: hit.entityType, entityId: hit.entityId },
      title: hit.title,
      spaceId: hit.spaceId,
      trustTier: hit.trustTier,
      score: hit.score,
      chunkId: hit.chunkId,
      ...(hit.kind ? { docKind: hit.kind } : {}),
      headingPath: hit.headingPath,
      nodeId: hit.nodeId,
      excerpt,
    },
    fullBody: hit.contentText,
  };
}

async function searchAskChunkCandidates(
  deps: AskServiceDeps,
  validated: ValidatedAskContext,
  limit: number,
): Promise<readonly SemanticSearchHit[]> {
  if (validated.narrowedEntityIds && validated.narrowedEntityIds.size === 0) return [];
  const chunkHits = await deps.semanticSearch.searchChunks(validated.principal, {
    q: validated.input.question,
    mode: validated.input.mode,
    limit: Math.min(48, limit * 3),
    ...(validated.spaceIdFilter ? { spaceId: validated.spaceIdFilter } : {}),
    ...(validated.projectIdFilter ? { projectId: validated.projectIdFilter } : {}),
    ...(validated.entityTypeFilter ? { entityType: validated.entityTypeFilter } : {}),
    ...(validated.kindFilter ? { kind: validated.kindFilter } : {}),
    ...(validated.tagFilter ? { tag: validated.tagFilter } : {}),
    ...(validated.narrowedEntityIds ? { entityIds: [...validated.narrowedEntityIds] } : {}),
  });
  const substantive = chunkHits.filter(
    (h) => !/^-?\s*\S+\.pdf\s*\(\d+p\)\s*$/i.test((h.snippet || h.contentText).trim()),
  );
  return substantive.length > 0 ? substantive : chunkHits;
}

async function appendTaskFallbackEntries(
  deps: AskServiceDeps,
  validated: ValidatedAskContext,
  limit: number,
  coveredKeys: Set<string>,
  entries: AskEvidenceEntry[],
): Promise<void> {
  if (
    entries.length >= limit ||
    (validated.entityTypeFilter && validated.entityTypeFilter !== CORE_ENTITY_TYPES.byKey.Task) ||
    !matchesAnyEntityType("task", validated.principal.scope.allowedEntityTypes)
  ) {
    return;
  }
  const allSpaces = await deps.kernel.getCachedWorkspaceSpaces(validated.principal.workspaceId);
  const scopeFilter = buildScopeFilter(validated.principal, allSpaces);
  if (scopeFilter.isEmpty) return;

  const taskPage = await deps.kernel.work.listTasks(validated.principal.workspaceId, {
    ...(validated.projectIdFilter ? { projectId: validated.projectIdFilter } : {}),
    ...(validated.spaceIdFilter ? { spaceId: validated.spaceIdFilter } : {}),
    ...(validated.tagFilter ? { tag: validated.tagFilter } : {}),
    limit: Math.min(8, limit - entries.length),
    scope: { spaceIds: scopeFilter.spaceIds, allowedEntityTypes: scopeFilter.allowedEntityTypes, tagAllowlist: scopeFilter.tagAllowlist },
  });
  for (const task of taskPage.tasks) {
    if (entries.length >= limit) break;
    const key = `task:${task.id}`;
    if (coveredKeys.has(key)) continue;
    if (validated.narrowedEntityIds && !validated.narrowedEntityIds.has(task.id)) continue;
    if (!evaluateScopeAccess(validated.principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags, trustTier: task.trustTier }, allSpaces).allowed) {
      continue;
    }
    coveredKeys.add(key);
    entries.push(buildRecordEntryForTask(task, 0.5));
  }
}

async function appendExplicitDocEntries(
  deps: AskServiceDeps,
  validated: ValidatedAskContext,
  limit: number,
  coveredKeys: Set<string>,
  entries: AskEvidenceEntry[],
): Promise<void> {
  for (const docId of validated.explicitDocs ?? []) {
    if (entries.length >= limit) break;
    if (coveredKeys.has(`document:${docId}`)) continue;
    const doc: DocumentRecord | null = await deps.kernel.proseTree.getDocumentById(validated.principal.workspaceId, docId);
    if (!doc) continue;
    const rawBody = (doc.contentMarkdown || doc.contentText || doc.excerpt || "").trim();
    if (!rawBody) continue;
    coveredKeys.add(`document:${doc.id}`);
    entries.push({
      citation: {
        kind: "text",
        target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
        title: doc.title,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier ?? "owner_authored",
        score: 0.5,
        docKind: doc.kind,
        headingPath: null,
        nodeId: null,
        excerpt: truncateToTokenBudget(rawBody, 120),
      },
      fullBody: rawBody,
    });
  }
}

export function settleAskEvidencePrompt(
  question: string,
  entries: readonly AskEvidenceEntry[],
  depth: AskSynthesisDepth,
  budget?: AskEvidencePromptBudget,
): BuiltAskEvidencePrompt {
  const maxContextTokens = Math.max(
    0,
    Math.floor(
      budget?.maxContextTokens ??
        (depth === ASK_SYNTHESIS_DEPTHS.byKey.Detailed ? 10_000 : 6000),
    ),
  );
  const perBlockCap = Math.max(
    0,
    Math.floor(
      budget?.perBlockCap ?? (depth === ASK_SYNTHESIS_DEPTHS.byKey.Detailed ? 1100 : 750),
    ),
  );
  const items = entries.map((entry, index) => {
    const citeNum = index + 1;
    const trust: ContentTrustTier = entry.citation.trustTier;
    const notice = buildUntrustedDataNotice(trust);
    const meta = [
      `[${citeNum}] [${entry.citation.target.entityType}] ${entry.citation.title} (${entry.citation.target.entityId})`,
      entry.citation.kind === "text" && entry.citation.headingPath
        ? `Section: ${entry.citation.headingPath}`
        : null,
      notice ? `Trust: ${trust}` : null,
    ]
      .filter(Boolean)
      .join(" | ");
    if (trust === CONTENT_TRUST_TIERS.byKey.OwnerAuthored) {
      return { prefix: `${meta}\n`, content: entry.fullBody, meta: entry };
    }
    const tag = `ask_untrusted_source_${citeNum}`;
    const open = `<${tag}>\n`;
    const close = `\n</${tag}>`;
    const wrapped = wrapUntrustedDataBlock(tag, entry.fullBody);
    const escapedBody = wrapped.slice(open.length, wrapped.length - close.length);
    return {
      prefix: `${meta}\n${notice ? `${notice}\n` : ""}${open}`,
      content: escapedBody,
      suffix: close,
      meta: entry,
    };
  });
  const settled = settleBudgetedDocument<AskEvidenceEntry>({
    tokenBudget: maxContextTokens,
    ...(budget?.maxUtf8Bytes !== undefined ? { maxUtf8Bytes: budget.maxUtf8Bytes } : {}),
    header: `Question: ${question}\n\nAuthorized Knowledge Excerpts:\n`,
    emptyText: "(No relevant excerpts found)",
    separator: "\n\n---\n\n",
    maxItemTokens: perBlockCap,
    stopOnOmission: true,
    items,
  });
  const citations: AskCitation[] = [];
  for (const item of settled.items) {
    if (item.status === "omitted" || !item.meta) continue;
    citations.push({ ...item.meta.citation, index: citations.length + 1 });
  }
  return {
    evidencePrompt: settled.renderedText,
    citations,
    totalTokens: settled.totalTokens,
    totalUtf8Bytes: settled.totalUtf8Bytes,
    truncationReason: settled.truncationReason,
  };
}

export function buildAskEvidencePrompt(
  question: string,
  entries: readonly AskEvidenceEntry[],
  depth: AskSynthesisDepth,
  budget?: AskEvidencePromptBudget,
): string {
  return settleAskEvidencePrompt(question, entries, depth, budget).evidencePrompt;
}

export async function retrieveAskEvidenceOp(
  deps: AskServiceDeps,
  validated: ValidatedAskContext,
): Promise<{ readonly citations: readonly AskCitation[]; readonly evidencePrompt: string }> {
  const depth = validated.depth;
  const limit = depth === ASK_SYNTHESIS_DEPTHS.byKey.Detailed ? Math.min(20, Math.max(validated.input.limit, 12)) : validated.input.limit;
  const candidates = await searchAskChunkCandidates(deps, validated, limit);

  const entries: AskEvidenceEntry[] = [];
  const coveredKeys = new Set<string>();
  const perEntityCount = new Map<string, number>();

  for (const project of validated.explicitProjects ?? []) {
    if (entries.length >= limit) break;
    coveredKeys.add(`project:${project.id}`);
    entries.push(buildRecordEntryForProject(project, 0.9));
  }
  for (const task of validated.explicitTasks ?? []) {
    if (entries.length >= limit) break;
    coveredKeys.add(`task:${task.id}`);
    entries.push(buildRecordEntryForTask(task, 0.95));
  }

  const maxPerEntity = depth === ASK_SYNTHESIS_DEPTHS.byKey.Detailed ? 3 : 2;
  for (const hit of candidates) {
    if (entries.length >= limit) break;
    const key = `${hit.entityType}:${hit.entityId}`;
    const cnt = perEntityCount.get(key) ?? 0;
    if (cnt >= maxPerEntity) continue;
    perEntityCount.set(key, cnt + 1);
    coveredKeys.add(key);
    entries.push(mapChunkHitToEntry(hit));
  }

  await appendTaskFallbackEntries(deps, validated, limit, coveredKeys, entries);
  await appendExplicitDocEntries(deps, validated, limit, coveredKeys, entries);

  const built = settleAskEvidencePrompt(validated.input.question, entries, depth);
  return { citations: built.citations, evidencePrompt: built.evidencePrompt };
}
