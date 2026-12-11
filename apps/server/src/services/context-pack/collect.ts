import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asTaskId,
  countBpeTokens,
  evaluateScopeAccess,
  formatContextPackEntityKey,
  getSavedViewTarget,
  intersectEntityTypePatterns,
  isContextPackTrustAllowed,
  isSystemInternalDocument,
  matchesEntityTypePattern,
  type ContentTrustTier,
  type ContextPack,
  type ContextPackBreakdownItem,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityRef,
  type EntityTypePattern,
  type LinkId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import {
  formatContextSectionHeader,
  type AssembleContextPackCandidate,
} from "../../lib/context-pack-assembler.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { buildScopeFilter, iterateDocumentSummaryBatches } from "../scope-guard.ts";
import type { ContextPackServiceDeps } from "./types.ts";

interface ResolvedEntityPayload {
  readonly target: EntityRef;
  readonly title: string;
  readonly kind?: DocumentRecord["kind"] | null | undefined;
  readonly spaceId: SpaceId;
  readonly updatedAt: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly trustTier: ContentTrustTier;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly bodyText: string;
  readonly trashed: boolean;
  readonly isSystem: boolean;
}

async function renderDocumentBody(
  deps: ContextPackServiceDeps,
  workspaceId: Principal["workspaceId"],
  doc: DocumentRecord,
  summaryOnly: boolean,
): Promise<string> {
  if (summaryOnly) {
    const parts: string[] = [];
    const excerpt = (doc.excerpt || doc.contentText.slice(0, 320)).trim();
    if (excerpt) parts.push(excerpt);
    if (deps.entityCommentRepo) {
      const comments = await deps.entityCommentRepo.listCommentsByTarget(workspaceId, {
        entityType: "document",
        entityId: doc.id,
      });
      const active = comments.filter((c) => c.deletedAt === null).slice(0, 6);
      if (active.length > 0) {
        parts.push(
          "### Comments",
          ...active.map((c) => `- ${c.authorName}: ${c.bodyMarkdown.trim().slice(0, 240)}`),
        );
      }
    }
    return parts.join("\n\n") || doc.title;
  }

  if (doc.kind === "outline") {
    const nodes = await deps.outlineRepo.listOutlineNodes(doc.id);
    const active = nodes.filter((n) => n.deletedAt === null);
    if (active.length > 0) {
      return active
        .map((n) => {
          const check = n.checked === true ? "[x] " : n.checked === false ? "[ ] " : "";
          const text = (n.contentText || n.contentMarkdown).trim();
          const note = (n.noteText || n.noteMarkdown || "").trim();
          return note ? `- ${check}${text}\n  ${note}` : `- ${check}${text}`;
        })
        .join("\n");
    }
  }
  return (doc.contentMarkdown || doc.contentText || "").trim();
}

function renderTaskBody(task: TaskRecord, summaryOnly: boolean): string {
  const header = [
    task.taskKey ? `Key: ${task.taskKey}` : null,
    `Priority: ${task.priority}`,
    task.dueDate ? `Due: ${task.dueDate}` : null,
    task.completedAt ? `Completed: ${task.completedAt}` : null,
  ]
    .filter(Boolean)
    .join(" | ");
  if (summaryOnly || !task.descriptionMarkdown.trim()) {
    return header || task.title;
  }
  return header ? `${header}\n\n${task.descriptionMarkdown.trim()}` : task.descriptionMarkdown.trim();
}

function renderProjectBody(project: ProjectRecord, summaryOnly: boolean): string {
  const meta = [
    `Prefix: ${project.keyPrefix}`,
    `Status: ${project.status}`,
    project.targetDate ? `Target: ${project.targetDate}` : null,
  ]
    .filter(Boolean)
    .join(" | ");
  if (summaryOnly || !project.summary.trim()) {
    return meta || project.name;
  }
  return `${meta}\n\n${project.summary.trim()}`;
}

function renderCommentBody(comment: EntityCommentRecord): string {
  return `Author: ${comment.authorName} | Target: ${comment.targetType}:${comment.targetId} | Status: ${comment.status}\n\n${comment.bodyMarkdown.trim()}`;
}

async function resolveAuthorizedEntity(
  deps: ContextPackServiceDeps,
  principal: Principal,
  ref: EntityRef,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  if (ref.entityType === "document") {
    const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, asDocumentId(ref.entityId));
    if (!doc || doc.trashedAt !== null) return null;
    if (
      !evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "document", spaceId: doc.spaceId, tags: doc.tags },
        allSpaces,
      ).allowed
    ) {
      return null;
    }
    return {
      target: { entityType: "document", entityId: doc.id },
      title: doc.title,
      kind: doc.kind,
      spaceId: doc.spaceId,
      updatedAt: doc.updatedAt,
      tags: doc.tags,
      pinned: doc.pinned,
      trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
      sourceMeta: doc.sourceMeta,
      bodyText: await renderDocumentBody(deps, principal.workspaceId, doc, summaryOnly),
      trashed: doc.trashedAt !== null,
      isSystem: isSystemInternalDocument(doc),
    };
  }

  if (ref.entityType === "task" && deps.taskRepo) {
    const task = await deps.taskRepo.getTaskById(principal.workspaceId, asTaskId(ref.entityId));
    if (!task || task.trashedAt !== null) return null;
    if (
      !evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "task", spaceId: task.spaceId, tags: task.tags },
        allSpaces,
      ).allowed
    ) {
      return null;
    }
    return {
      target: { entityType: "task", entityId: task.id },
      title: task.taskKey ? `${task.taskKey}: ${task.title}` : task.title,
      spaceId: task.spaceId,
      updatedAt: task.updatedAt,
      tags: task.tags,
      pinned: false,
      trustTier: task.trustTier ?? "owner_authored",
      bodyText: renderTaskBody(task, summaryOnly),
      trashed: task.trashedAt !== null,
      isSystem: false,
    };
  }

  if (ref.entityType === "project" && deps.projectRepo) {
    const project = await deps.projectRepo.getProjectById(
      principal.workspaceId,
      asProjectId(ref.entityId),
    );
    if (!project || project.archivedAt !== null) return null;
    const tags = deps.entityTagRepo
      ? await deps.entityTagRepo.listTagsForEntity(principal.workspaceId, "project", project.id)
      : [];
    if (
      !evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "project", spaceId: project.spaceId, tags },
        allSpaces,
      ).allowed
    ) {
      return null;
    }
    return {
      target: { entityType: "project", entityId: project.id },
      title: `${project.keyPrefix}: ${project.name}`,
      spaceId: project.spaceId,
      updatedAt: project.updatedAt,
      tags,
      pinned: false,
      trustTier: "owner_authored",
      bodyText: renderProjectBody(project, summaryOnly),
      trashed: false,
      isSystem: false,
    };
  }

  if (ref.entityType === "entity_comment" && deps.entityCommentRepo) {
    const comment = await deps.entityCommentRepo.getCommentById(
      principal.workspaceId,
      asEntityCommentId(ref.entityId),
    );
    if (!comment || comment.deletedAt !== null) return null;
    if (
      !evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "entity_comment", spaceId: comment.spaceId, tags: [] },
        allSpaces,
      ).allowed
    ) {
      return null;
    }
    return {
      target: { entityType: "entity_comment", entityId: comment.id },
      title: `Comment by ${comment.authorName}`,
      spaceId: comment.spaceId,
      updatedAt: comment.updatedAt,
      tags: [],
      pinned: false,
      trustTier: comment.trustTier ?? "collaborator_input",
      bodyText: renderCommentBody(comment),
      trashed: false,
      isSystem: false,
    };
  }

  return null;
}

export async function resolveSavedViewEntityKeys(
  deps: ContextPackServiceDeps,
  principal: Principal,
  pack: ContextPack,
): Promise<Set<string> | null> {
  if (!pack.rules.savedViewId) return null;
  const view = await deps.savedViewRepo.getSavedViewById(
    principal.workspaceId,
    pack.rules.savedViewId,
  );
  if (!view) return new Set();
  const target = getSavedViewTarget(view);
  if (target === "documents") {
    const viewRes = await deps.viewQuery.queryView(principal, {
      ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
      ...(view.filter.kind ? { kind: view.filter.kind } : {}),
      ...(view.filter.tag ? { tag: view.filter.tag } : {}),
      ...(view.filter.pinnedOnly !== undefined ? { pinnedOnly: view.filter.pinnedOnly } : {}),
      ...(view.filter.unreadOnly !== undefined ? { unreadOnly: view.filter.unreadOnly } : {}),
      ...(view.filter.query ? { query: view.filter.query } : {}),
      ...(view.filter.propertyFilter ? { propertyFilter: view.filter.propertyFilter } : {}),
      limit: 500,
      offset: 0,
    });
    return new Set(viewRes.documents.map((d) => formatContextPackEntityKey({ entityType: "document", entityId: d.id })));
  }

  const res = await deps.viewQuery.queryEntities(principal, {
    entityTypes: [target === "tasks" ? "task" : "project"],
    ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
    ...(view.filter.projectId ? { projectId: view.filter.projectId } : {}),
    ...(view.filter.tag ? { tags: [view.filter.tag] } : {}),
    ...(view.filter.query ? { q: view.filter.query } : {}),
    limit: 200,
  });
  return new Set(
    res.items
      .map((item) => (typeof item.id === "string" ? item.id : null))
      .filter((id): id is string => id !== null)
      .map((id) => `${target === "tasks" ? "task" : "project"}:${id}`),
  );
}

function toAssembleCandidate(
  payload: ResolvedEntityPayload,
  hop: 0 | 1,
  opts: {
    readonly viaLinkId?: LinkId | undefined;
    readonly explicitPinned?: boolean | undefined;
    readonly summaryOnly?: boolean | undefined;
    readonly excluded?: boolean | undefined;
    readonly excludedByTrust?: boolean | undefined;
  },
): AssembleContextPackCandidate {
  return {
    target: payload.target,
    title: payload.title,
    ...(payload.kind ? { kind: payload.kind } : {}),
    spaceId: payload.spaceId,
    updatedAt: payload.updatedAt,
    tags: payload.tags,
    pinned: payload.pinned,
    trustTier: payload.trustTier,
    sourceMeta: payload.sourceMeta,
    bodyText: opts.excluded || opts.excludedByTrust ? "" : payload.bodyText,
    hop,
    ...(opts.viaLinkId ? { viaLinkId: opts.viaLinkId } : {}),
    explicitPinned: opts.explicitPinned,
    summaryOnly: opts.summaryOnly,
    excluded: opts.excluded,
    ...(opts.excludedByTrust ? { exclusionReason: "excluded_by_trust" as const } : {}),
  };
}

export async function collectContextPackCandidates(params: {
  readonly deps: ContextPackServiceDeps;
  readonly principal: Principal;
  readonly pack: ContextPack;
  readonly allSpaces: readonly Space[];
  readonly candidateSpaceIds: readonly SpaceId[] | undefined;
  readonly savedViewKeys: ReadonlySet<string> | null;
  readonly budgetTokens: number;
}): Promise<{
  readonly candidates: AssembleContextPackCandidate[];
  readonly unloadedBreakdown: ContextPackBreakdownItem[];
  readonly unloadedOmittedCount: number;
}> {
  const { deps, principal, pack, allSpaces, candidateSpaceIds, savedViewKeys, budgetTokens } = params;
  const scopeFilter = buildScopeFilter(principal, allSpaces);
  const pinnedKeys = new Set(pack.rules.pinnedEntities.map(formatContextPackEntityKey));
  const summaryOnlyKeys = new Set(pack.rules.summaryOnlyEntities.map(formatContextPackEntityKey));
  const excludedKeys = new Set(pack.rules.excludedEntities.map(formatContextPackEntityKey));
  const candidates: AssembleContextPackCandidate[] = [];
  const seenKeys = new Set<string>();

  const headerText = `# Context Pack: ${pack.name}\nURI: inkade://pack/${pack.slug}\n${pack.description ? `${pack.description}\n` : ""}\n`;
  let usedTokens = countBpeTokens(headerText);
  const tryBudget = (c: AssembleContextPackCandidate): boolean => {
    if (c.exclusionReason || c.excluded) return true;
    const h = formatContextSectionHeader(c, { summaryOnly: c.summaryOnly });
    const hTokens = countBpeTokens(h);
    const rem = budgetTokens - usedTokens;
    if (rem <= hTokens + 24) return false;
    usedTokens += Math.min(rem, countBpeTokens(`${h}${c.bodyText.trim()}\n\n`));
    return true;
  };

  for (const ref of pack.rules.pinnedEntities) {
    const key = formatContextPackEntityKey(ref);
    if (seenKeys.has(key)) continue;
    const resolved = await resolveAuthorizedEntity(
      deps,
      principal,
      ref,
      allSpaces,
      summaryOnlyKeys.has(key),
    );
    if (!resolved || (pack.rules.excludeSystem !== false && resolved.isSystem)) continue;
    seenKeys.add(key);
    const isExcluded = excludedKeys.has(key);
    const trustBlocked = !isContextPackTrustAllowed(resolved.trustTier, pack.rules);
    const candidate = toAssembleCandidate(resolved, 0, {
      explicitPinned: true,
      summaryOnly: summaryOnlyKeys.has(key),
      excluded: isExcluded,
      excludedByTrust: !isExcluded && trustBlocked,
    });
    candidates.push(candidate);
    tryBudget(candidate);
  }

  const ruleTypes: readonly EntityTypePattern[] | undefined = pack.rules.entityTypes;
  const effectiveTypes: readonly EntityTypePattern[] | undefined =
    ruleTypes && scopeFilter.allowedEntityTypes
      ? intersectEntityTypePatterns(ruleTypes, scopeFilter.allowedEntityTypes)
      : (ruleTypes ?? scopeFilter.allowedEntityTypes);

  const allowDoc =
    effectiveTypes === undefined ||
    effectiveTypes.some((p) => matchesEntityTypePattern("document", p));
  const cutoffIso =
    pack.rules.recentDays && pack.rules.recentDays > 0
      ? new Date(Date.now() - pack.rules.recentDays * 86_400_000).toISOString()
      : null;

  const unloadedBreakdown: ContextPackBreakdownItem[] = [];
  let omittedCount = 0;

  if (!scopeFilter.isEmpty && (candidateSpaceIds === undefined || candidateSpaceIds.length > 0) && allowDoc) {
    let consecutiveSkips = 0;
    for await (const batch of iterateDocumentSummaryBatches(deps.documentRepo, principal.workspaceId, {
      ...(candidateSpaceIds !== undefined ? { spaceIds: candidateSpaceIds } : {}),
      ...(effectiveTypes !== undefined ? { allowedEntityTypes: effectiveTypes } : {}),
      ...(pack.rules.tags && pack.rules.tags.length > 0 ? { tags: pack.rules.tags } : {}),
      ...(scopeFilter.tagAllowlist !== undefined ? { tagAllowlist: scopeFilter.tagAllowlist } : {}),
      includeTrashed: false,
      includeSystem: pack.rules.excludeSystem === false,
      onTruncated: () => {
        omittedCount += 1;
      },
    })) {
      for (const summary of batch) {
        const ref: EntityRef = { entityType: "document", entityId: summary.id };
        const key = formatContextPackEntityKey(ref);
        if (seenKeys.has(key) || pinnedKeys.has(key)) continue;
        if (savedViewKeys !== null && !savedViewKeys.has(key)) continue;
        if (cutoffIso && summary.updatedAt < cutoffIso) continue;
        if (pack.rules.excludeSystem !== false && isSystemInternalDocument(summary)) continue;
        if (
          !evaluateScopeAccess(
            principal.scope,
            "read",
            { entityType: "document", spaceId: summary.spaceId, tags: summary.tags },
            allSpaces,
          ).allowed
        ) {
          continue;
        }
        seenKeys.add(key);
        const trustTier = summary.trustTier ?? deriveDocumentTrustTier(summary);
        if (excludedKeys.has(key) || !isContextPackTrustAllowed(trustTier, pack.rules)) {
          const isEx = excludedKeys.has(key);
          unloadedBreakdown.push({
            target: ref,
            title: summary.title,
            kind: summary.kind,
            spaceId: summary.spaceId,
            tokens: 0,
            trustTier,
            hop: 0,
            inclusionReason: isEx ? "excluded" : "excluded_by_trust",
            status: isEx ? "excluded" : "excluded_by_trust",
          });
          continue;
        }
        if (budgetTokens - usedTokens <= 48 || consecutiveSkips >= 4) {
          omittedCount += 1;
          if (unloadedBreakdown.length < 40) {
            unloadedBreakdown.push({
              target: ref,
              title: summary.title,
              kind: summary.kind,
              spaceId: summary.spaceId,
              tokens: 0,
              trustTier,
              hop: 0,
              inclusionReason: "truncated_budget",
              status: "truncated",
            });
          }
          continue;
        }
        const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, summary.id);
        if (!doc || doc.trashedAt !== null) continue;
        const sumOnly = summaryOnlyKeys.has(key);
        const cand: AssembleContextPackCandidate = {
          target: ref,
          title: doc.title,
          kind: doc.kind,
          spaceId: doc.spaceId,
          updatedAt: doc.updatedAt,
          tags: doc.tags,
          pinned: doc.pinned,
          trustTier,
          sourceMeta: doc.sourceMeta,
          bodyText: await renderDocumentBody(deps, principal.workspaceId, doc, sumOnly),
          hop: 0,
          summaryOnly: sumOnly,
        };
        candidates.push(cand);
        consecutiveSkips = tryBudget(cand) ? 0 : consecutiveSkips + 1;
      }
    }
  }

  // Optional Tasks & Projects matching explicit rules
  const allowTask =
    (pack.rules.includeOpenTasks ||
      (ruleTypes !== undefined && ruleTypes.some((p) => matchesEntityTypePattern("task", p)))) &&
    (effectiveTypes === undefined || effectiveTypes.some((p) => matchesEntityTypePattern("task", p)));
  if (allowTask && deps.taskRepo && !scopeFilter.isEmpty) {
    const tasksRes = await deps.taskRepo.listTasks(principal.workspaceId, {
      ...(pack.rules.includeOpenTasks ? { status: "open" as const } : {}),
      limit: 50,
      scope: {
        spaceIds: candidateSpaceIds,
        allowedEntityTypes: effectiveTypes,
        tagAllowlist: scopeFilter.tagAllowlist,
      },
    });
    for (const task of tasksRes.tasks) {
      const ref: EntityRef = { entityType: "task", entityId: task.id };
      const key = formatContextPackEntityKey(ref);
      if (seenKeys.has(key)) continue;
      if (savedViewKeys !== null && !savedViewKeys.has(key)) continue;
      if (
        !evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: "task", spaceId: task.spaceId, tags: task.tags },
          allSpaces,
        ).allowed
      ) {
        continue;
      }
      seenKeys.add(key);
      const trustTier = task.trustTier ?? "owner_authored";
      const sumOnly = summaryOnlyKeys.has(key);
      const cand: AssembleContextPackCandidate = {
        target: ref,
        title: task.taskKey ? `${task.taskKey}: ${task.title}` : task.title,
        spaceId: task.spaceId,
        updatedAt: task.updatedAt,
        tags: task.tags,
        trustTier,
        bodyText: renderTaskBody(task, sumOnly),
        hop: 0,
        summaryOnly: sumOnly,
        ...(excludedKeys.has(key)
          ? { excluded: true }
          : !isContextPackTrustAllowed(trustTier, pack.rules)
            ? { exclusionReason: "excluded_by_trust" as const }
            : {}),
      };
      candidates.push(cand);
    }
  }

  // Strict per-hop Scope + Trust gate for 1-hop entity_links expansion
  if (pack.rules.includeLinkHops === 1) {
    const hop0Accepted = candidates.filter((c) => !c.excluded && !c.exclusionReason && c.hop === 0);
    for (const parent of hop0Accepted) {
      const outgoing = await deps.entityLinkRepo.listOutgoingLinks(
        principal.workspaceId,
        parent.target.entityType,
        parent.target.entityId,
      );
      for (const link of outgoing) {
        if (!link.dstId) continue;
        const dstRef: EntityRef = { entityType: link.dstType, entityId: link.dstId };
        const key = formatContextPackEntityKey(dstRef);
        if (seenKeys.has(key)) continue;
        if (effectiveTypes && !effectiveTypes.some((p) => matchesEntityTypePattern(dstRef.entityType, p))) continue;
        // Must pass evaluateScopeAccess inside resolveAuthorizedEntity; unauthorized/cross-space silently skipped (zero existence leak)
        const resolved = await resolveAuthorizedEntity(
          deps,
          principal,
          dstRef,
          allSpaces,
          summaryOnlyKeys.has(key),
        );
        if (!resolved || (pack.rules.excludeSystem !== false && resolved.isSystem)) continue;
        seenKeys.add(key);
        const isEx = excludedKeys.has(key);
        const trustBlocked = !isContextPackTrustAllowed(resolved.trustTier, pack.rules);
        candidates.push(
          toAssembleCandidate(resolved, 1, {
            viaLinkId: link.id,
            summaryOnly: summaryOnlyKeys.has(key),
            excluded: isEx,
            excludedByTrust: !isEx && trustBlocked,
          }),
        );
      }
    }
  }

  return { candidates, unloadedBreakdown, unloadedOmittedCount: omittedCount };
}
