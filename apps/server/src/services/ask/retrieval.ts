import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  countBpeTokens,
  evaluateScopeAccess,
  getSavedViewTarget,
  InkadeError,
  intersectEntityTypePatterns,
  resolveAllowedSpaceIds,
  truncateToTokenBudget,
  type AgentStepSource,
  type AskCitation,
  type AskContextMode,
  type AskRecordCitation,
  type AskRequestInput,
  type AskTextCitation,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type EntityType,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import { buildUntrustedDataNotice, wrapUntrustedDataBlock } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  buildScopeFilter,
  listAuthorizedSummaries,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
  matchesAnyEntityType,
} from "../scope-guard.ts";
import type { AskServiceDeps, ValidatedAskContext } from "./types.ts";

export interface ContextNarrowingResult {
  readonly narrowedEntityIds: Set<string> | undefined;
  readonly explicitDocs: DocumentId[];
  readonly explicitRefs: EntityRef[];
  readonly explicitTasks: TaskRecord[];
  readonly explicitProjects: ProjectRecord[];
  readonly entityTypeFilter: EntityType | undefined;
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
  const spaceIdFilter = mode === "space" ? context?.spaceId : undefined;
  let projectIdFilter = context?.projectId;

  if (mode === "space" && context?.spaceId) {
    assertScope(principal.scope, "read", { entityType: "space", spaceId: context.spaceId }, allSpaces);
    const space = allSpaces.find((s) => s.id === context.spaceId);
    if (space) scopeSources.push({ label: space.name, kind: "space" });
  }

  if (mode === "project") {
    if (!context?.projectId || !deps.projectRepo) {
      throw new InkadeError("VALIDATION_ERROR", "projectId is required when context.mode = project");
    }
    const { project } = await loadAuthorizedProject(
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
      principal,
      context.projectId,
      "read",
    );
    projectIdFilter = project.id;
    explicitProjects.push(project);
    scopeSources.push({ label: project.name, kind: "space" });
  }

  if (mode === "entities") {
    const refs: EntityRef[] = [
      ...(context?.entities ?? []),
      ...(context?.documentIds ?? []).map((id) => ({ entityType: "document" as const, entityId: id })),
    ];
    narrowedEntityIds = new Set<string>();
    for (const ref of refs) {
      explicitRefs.push(ref);
      narrowedEntityIds.add(ref.entityId);
      if (ref.entityType === "document") {
        const { doc } = await loadAuthorizedActiveDocument(
          { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
          principal,
          asDocumentId(ref.entityId),
          "read",
          { allSpaces, excludeSystemInternal: true },
        );
        explicitDocs.push(doc.id);
        if (scopeSources.length < 6 && doc.title.trim()) {
          scopeSources.push({ label: doc.title.trim(), kind: "doc" });
        }
      } else if (ref.entityType === "task" && deps.taskRepo) {
        const { task } = await loadAuthorizedTask(
          { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
          principal,
          asTaskId(ref.entityId),
          "read",
        );
        explicitTasks.push(task);
        if (scopeSources.length < 6) scopeSources.push({ label: task.title, kind: "doc" });
      } else if (ref.entityType === "project" && deps.projectRepo) {
        const { project } = await loadAuthorizedProject(
          { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
          principal,
          asProjectId(ref.entityId),
          "read",
        );
        explicitProjects.push(project);
        if (scopeSources.length < 6) scopeSources.push({ label: project.name, kind: "space" });
      } else if (ref.entityType === "entity_comment" && deps.entityCommentRepo) {
        const comment = await deps.entityCommentRepo.getCommentById(
          principal.workspaceId,
          asEntityCommentId(ref.entityId),
        );
        if (!comment || comment.deletedAt !== null) {
          throw new InkadeError("NOT_FOUND", `Comment "${ref.entityId}" not found`);
        }
        assertScope(
          principal.scope,
          "read",
          { entityType: "entity_comment", spaceId: comment.spaceId },
          allSpaces,
        );
      } else {
        throw new InkadeError("NOT_FOUND", `Entity "${ref.entityType}:${ref.entityId}" not found`);
      }
    }
    const distinctTypes = new Set(refs.map((r) => r.entityType));
    if (!entityTypeFilter && distinctTypes.size === 1) {
      entityTypeFilter = [...distinctTypes][0];
    }
  } else if (mode === "savedView" && context?.savedViewId) {
    const view = await deps.savedViewRepo.getSavedViewById(principal.workspaceId, context.savedViewId);
    if (!view) {
      throw new InkadeError("NOT_FOUND", `Saved view "${context.savedViewId}" not found`);
    }
    const viewTarget = getSavedViewTarget(view);
    if (viewTarget === "documents") {
      const f = view.filter;
      const queryResult = await deps.viewQuery.queryView(principal, {
        ...(f.spaceId ? { spaceId: asSpaceId(f.spaceId) } : {}),
        ...(f.kind ? { kind: f.kind } : {}),
        ...(f.tag ? { tag: f.tag } : {}),
        ...(f.pinnedOnly !== undefined ? { pinnedOnly: f.pinnedOnly } : {}),
        ...(f.unreadOnly !== undefined ? { unreadOnly: f.unreadOnly } : {}),
        ...(f.query ? { query: f.query } : {}),
        ...(f.propertyFilter ? { propertyFilter: f.propertyFilter } : {}),
        limit: 500,
        offset: 0,
      });
      narrowedEntityIds = new Set(queryResult.documents.map((d) => d.id));
      entityTypeFilter = entityTypeFilter ?? "document";
    } else {
      const entType = viewTarget === "tasks" ? "task" : "project";
      const res = await deps.viewQuery.queryEntities(principal, {
        entityTypes: [entType],
        ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
        ...(view.filter.projectId ? { projectId: view.filter.projectId } : {}),
        ...(view.filter.tag ? { tags: [view.filter.tag] } : {}),
        ...(view.filter.query ? { q: view.filter.query } : {}),
        limit: 200,
      });
      narrowedEntityIds = new Set(
        res.items.map((i) => (typeof i.id === "string" ? i.id : "")).filter(Boolean),
      );
      entityTypeFilter = entityTypeFilter ?? entType;
    }
  } else if (mode === "tag" && context?.tag) {
    scopeSources.push({ label: `#${context.tag}`, kind: "tag" });
    if (!entityTypeFilter || entityTypeFilter === "document") {
      const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
      const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
      const { documents: taggedDocs } = await listAuthorizedSummaries(
        { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
        principal,
        {
          allSpaces,
          ...(context.kind ? { kind: context.kind } : {}),
          tag: context.tag,
          ...(spaceIds !== undefined ? { spaceIds } : {}),
        },
      );
      if (entityTypeFilter === "document") {
        narrowedEntityIds = new Set(taggedDocs.map((d) => d.id));
      }
    }
  }

  if (scopeFilter.isEmpty) {
    narrowedEntityIds = new Set<string>();
  } else if (entityTypeFilter && scopeFilter.allowedEntityTypes) {
    const match = intersectEntityTypePatterns([entityTypeFilter], scopeFilter.allowedEntityTypes);
    if (match.length === 0) narrowedEntityIds = new Set<string>();
  }

  return {
    narrowedEntityIds,
    explicitDocs,
    explicitRefs,
    explicitTasks,
    explicitProjects,
    entityTypeFilter,
    spaceIdFilter,
    projectIdFilter,
  };
}

type AskCitationDraft = Omit<AskTextCitation, "index"> | Omit<AskRecordCitation, "index">;

interface AskEvidenceEntry {
  readonly citation: AskCitationDraft;
  readonly fullBody: string;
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
      target: { entityType: "task", entityId: task.id },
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
      target: { entityType: "project", entityId: project.id },
      title,
      spaceId: project.spaceId,
      trustTier: "owner_authored",
      score,
      fieldKeys: ["keyPrefix", "status", "targetDate", "summary"],
      summary: summary || title,
      excerpt: summary.slice(0, 200),
    },
    fullBody: [title, summary, project.summary.trim()].filter(Boolean).join("\n\n"),
  };
}

export async function retrieveAskEvidenceOp(
  deps: AskServiceDeps,
  validated: ValidatedAskContext,
): Promise<{
  readonly citations: readonly AskCitation[];
  readonly evidencePrompt: string;
}> {
  const depth = validated.depth;
  const limit =
    depth === "detailed" ? Math.min(20, Math.max(validated.input.limit, 12)) : validated.input.limit;

  const isEmptyNarrowed = validated.narrowedEntityIds && validated.narrowedEntityIds.size === 0;
  const chunkHits = isEmptyNarrowed
    ? []
    : await deps.semanticSearch.searchChunks(validated.principal, {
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
  const candidates = substantive.length > 0 ? substantive : chunkHits;

  const entries: AskEvidenceEntry[] = [];
  const coveredKeys = new Set<string>();
  const perEntityCount = new Map<string, number>();

  for (const project of validated.explicitProjects ?? []) {
    if (entries.length >= limit) break;
    const key = `project:${project.id}`;
    coveredKeys.add(key);
    entries.push(buildRecordEntryForProject(project, 0.9));
  }
  for (const task of validated.explicitTasks ?? []) {
    if (entries.length >= limit) break;
    const key = `task:${task.id}`;
    coveredKeys.add(key);
    entries.push(buildRecordEntryForTask(task, 0.95));
  }

  const maxPerEntity = depth === "detailed" ? 3 : 2;
  for (const hit of candidates) {
    if (entries.length >= limit) break;
    const key = `${hit.entityType}:${hit.entityId}`;
    const cnt = perEntityCount.get(key) ?? 0;
    if (cnt >= maxPerEntity) continue;
    perEntityCount.set(key, cnt + 1);
    coveredKeys.add(key);

    if (hit.entityType === "task" || hit.entityType === "project") {
      entries.push({
        citation: {
          kind: "record",
          target: { entityType: hit.entityType, entityId: hit.entityId },
          title: hit.title,
          spaceId: hit.spaceId,
          trustTier: hit.trustTier,
          score: hit.score,
          fieldKeys: ["title", "snippet"],
          summary: hit.snippet || truncateToTokenBudget(hit.contentText, 120),
          excerpt: hit.snippet || truncateToTokenBudget(hit.contentText, 120),
        },
        fullBody: hit.contentText,
      });
    } else {
      entries.push({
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
          excerpt: hit.snippet || truncateToTokenBudget(hit.contentText, 120),
        },
        fullBody: hit.contentText,
      });
    }
  }

  // Fallback for project / all / tag record grounding when structured tasks match query
  if (
    entries.length < limit &&
    deps.taskRepo &&
    (!validated.entityTypeFilter || validated.entityTypeFilter === "task") &&
    matchesAnyEntityType("task", validated.principal.scope.allowedEntityTypes)
  ) {
    const allSpaces = await deps.spaceRepo.listSpaces(validated.principal.workspaceId, {
      includeArchived: true,
    });
    const scopeFilter = buildScopeFilter(validated.principal, allSpaces);
    if (!scopeFilter.isEmpty) {
      const taskPage = await deps.taskRepo.listTasks(validated.principal.workspaceId, {
        ...(validated.projectIdFilter ? { projectId: validated.projectIdFilter } : {}),
        ...(validated.spaceIdFilter ? { spaceId: validated.spaceIdFilter } : {}),
        ...(validated.tagFilter ? { tag: validated.tagFilter } : {}),
        limit: Math.min(8, limit - entries.length),
        scope: {
          spaceIds: scopeFilter.spaceIds,
          allowedEntityTypes: scopeFilter.allowedEntityTypes,
          tagAllowlist: scopeFilter.tagAllowlist,
        },
      });
      for (const task of taskPage.tasks) {
        if (entries.length >= limit) break;
        const key = `task:${task.id}`;
        if (coveredKeys.has(key)) continue;
        if (validated.narrowedEntityIds && !validated.narrowedEntityIds.has(task.id)) continue;
        if (
          !evaluateScopeAccess(
            validated.principal.scope,
            "read",
            { entityType: "task", spaceId: task.spaceId, tags: task.tags },
            allSpaces,
          ).allowed
        ) {
          continue;
        }
        coveredKeys.add(key);
        entries.push(buildRecordEntryForTask(task, 0.5));
      }
    }
  }

  for (const docId of validated.explicitDocs ?? []) {
    if (entries.length >= limit) break;
    if (coveredKeys.has(`document:${docId}`)) continue;
    const doc: DocumentRecord | null = await deps.documentRepo.getDocumentById(
      validated.principal.workspaceId,
      docId,
    );
    if (!doc) continue;
    const rawBody = (doc.contentMarkdown || doc.contentText || doc.excerpt || "").trim();
    if (!rawBody) continue;
    coveredKeys.add(`document:${doc.id}`);
    entries.push({
      citation: {
        kind: "text",
        target: { entityType: "document", entityId: doc.id },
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

  const citations: AskCitation[] = entries.map((e, i) => ({
    ...e.citation,
    index: i + 1,
  }));

  const contextBlocks: string[] = [];
  let runningTokens = 0;
  const maxContextTokens = depth === "detailed" ? 10_000 : 6000;
  const perBlockCap = depth === "detailed" ? 1100 : 750;
  for (const [i, entry] of entries.entries()) {
    const citeNum = i + 1;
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
    const remaining = maxContextTokens - runningTokens;
    if (remaining <= 64) break;
    const rawSnippet = truncateToTokenBudget(entry.fullBody, Math.min(perBlockCap, remaining - 32));
    const isolatedBody =
      trust === "owner_authored"
        ? rawSnippet
        : `${notice ? `${notice}\n` : ""}${wrapUntrustedDataBlock(`ask_untrusted_source_${citeNum}`, rawSnippet)}`;
    const block = `${meta}\n${isolatedBody}`;
    runningTokens += countBpeTokens(block);
    contextBlocks.push(block);
  }

  const evidencePrompt = [
    `Question: ${validated.input.question}`,
    "",
    "Authorized Knowledge Excerpts:",
    contextBlocks.length > 0 ? contextBlocks.join("\n\n---\n\n") : "(No relevant excerpts found)",
  ].join("\n");

  return { citations, evidencePrompt };
}
