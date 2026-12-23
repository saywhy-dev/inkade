import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  isContextPackTrustAllowed,
  isSystemInternalDocument,
  type ContentTrustTier,
  type ContextPackRules,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityRef,
  type LinkId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
  CONTENT_TRUST_TIERS,
} from "@inkade/core";
import type { AssembleContextPackCandidate } from "../../lib/context-pack-assembler.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { hasScopeAccess, isTrustTierAllowedForEntity } from "../scope-guard.ts";
import type { ContextPackServiceDeps } from "./types.ts";

export interface ResolvedEntityPayload {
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

async function renderSummaryComments(
  deps: ContextPackServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  allSpaces: readonly Space[],
  rules: Pick<ContextPackRules, "allowedTrustTiers">,
): Promise<readonly string[]> {
  const canReadComments = hasScopeAccess(
    principal.scope,
    "read",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
    allSpaces,
  );
  if (!canReadComments) return [];
  const comments = await deps.kernel.object.listCommentsByTarget(principal.workspaceId, {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: doc.id,
  });
  const allowed = comments
    .filter(
      (c) =>
        c.deletedAt === null &&
        isTrustTierAllowedForEntity(
          principal.scope,
          "entity_comment",
          c.trustTier ?? "collaborator_input",
        ) &&
        isContextPackTrustAllowed(c.trustTier ?? "collaborator_input", rules),
    )
    .slice(0, 6);
  if (allowed.length === 0) return [];
  return [
    "### Comments",
    ...allowed.map((c) => {
      const quote = c.anchor?.quote?.trim().slice(0, 240);
      const prefix = quote ? `“${quote}” — ` : "";
      return `- ${c.authorName}: ${prefix}${c.bodyMarkdown.trim().slice(0, 240)}`;
    }),
  ];
}

export async function renderDocumentBody(
  deps: ContextPackServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  summaryOnly: boolean,
  allSpaces: readonly Space[],
  rules: Pick<ContextPackRules, "allowedTrustTiers">,
): Promise<string> {
  if (summaryOnly) {
    const parts: string[] = [];
    const excerpt = (doc.excerpt || doc.contentText.slice(0, 320)).trim();
    if (excerpt) parts.push(excerpt);
    const commentLines = await renderSummaryComments(deps, principal, doc, allSpaces, rules);
    parts.push(...commentLines);
    return parts.join("\n\n") || doc.title;
  }

  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    const nodes = await deps.kernel.proseTree.listOutlineNodes(doc.id);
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

export function renderTaskBody(task: TaskRecord, summaryOnly: boolean): string {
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

function renderCommentBody(
  comment: EntityCommentRecord,
  sourceTitle: string | null,
): string {
  const header = [
    `Author: ${comment.authorName}`,
    sourceTitle ? `Source: ${sourceTitle}` : null,
    `Target: ${comment.targetType}:${comment.targetId}`,
    `Status: ${comment.status}`,
  ]
    .filter(Boolean)
    .join(" | ");
  const quote = comment.anchor?.quote?.trim();
  const blocks = [
    header,
    quote ? `Highlight: “${quote}”` : null,
    comment.bodyMarkdown.trim(),
  ].filter(Boolean);
  return blocks.join("\n\n");
}

/** A comment may be exported on its own; its source title must pass the same document scope gate. */
async function resolveCommentSourceTitle(
  deps: ContextPackServiceDeps,
  principal: Principal,
  comment: EntityCommentRecord,
  allSpaces: readonly Space[],
): Promise<string | null> {
  if (comment.targetType !== CORE_ENTITY_TYPES.byKey.Document) return null;
  const source = await deps.kernel.proseTree.getDocumentById(
    principal.workspaceId,
    asDocumentId(comment.targetId),
  );
  if (!source || source.trashedAt !== null) return null;
  const allowed = evaluateScopeAccess(
    principal.scope,
    "read",
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      spaceId: source.spaceId,
      tags: source.tags,
      trustTier: source.trustTier,
    },
    allSpaces,
  ).allowed;
  return allowed ? source.title : null;
}

async function resolveAuthorizedDocument(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
  rules: Pick<ContextPackRules, "allowedTrustTiers">,
): Promise<ResolvedEntityPayload | null> {
  const doc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, asDocumentId(entityId));
  if (!doc || doc.trashedAt !== null) return null;
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier }, allSpaces).allowed) {
    return null;
  }
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
    title: doc.title,
    kind: doc.kind,
    spaceId: doc.spaceId,
    updatedAt: doc.updatedAt,
    tags: doc.tags,
    pinned: doc.pinned,
    trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
    sourceMeta: doc.sourceMeta,
    bodyText: await renderDocumentBody(deps, principal, doc, summaryOnly, allSpaces, rules),
    trashed: doc.trashedAt !== null,
    isSystem: isSystemInternalDocument(doc),
  };
}

async function resolveAuthorizedTask(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  const task = await deps.kernel.work.getTaskById(principal.workspaceId, asTaskId(entityId));
  if (!task || task.trashedAt !== null) return null;
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags, trustTier: task.trustTier }, allSpaces).allowed) {
    return null;
  }
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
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

async function resolveAuthorizedProject(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  const project = await deps.kernel.work.getProjectById(principal.workspaceId, asProjectId(entityId));
  if (!project || project.archivedAt !== null) return null;
  const tags = await deps.kernel.object.listTagsForEntity(
    principal.workspaceId,
    "project",
    project.id,
  );
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: project.spaceId, tags }, allSpaces).allowed) {
    return null;
  }
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: project.id },
    title: `${project.keyPrefix}: ${project.name}`,
    spaceId: project.spaceId,
    updatedAt: project.updatedAt,
    tags,
    pinned: false,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    bodyText: renderProjectBody(project, summaryOnly),
    trashed: false,
    isSystem: false,
  };
}

async function resolveAuthorizedComment(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
): Promise<ResolvedEntityPayload | null> {
  const comment = await deps.kernel.object.getCommentById(
    principal.workspaceId,
    asEntityCommentId(entityId),
  );
  if (!comment || comment.deletedAt !== null) return null;
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, spaceId: comment.spaceId, tags: [], trustTier: comment.trustTier }, allSpaces).allowed) {
    return null;
  }
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, entityId: comment.id },
    title: `Comment by ${comment.authorName}`,
    spaceId: comment.spaceId,
    updatedAt: comment.updatedAt,
    tags: [],
    pinned: false,
    trustTier: comment.trustTier ?? "collaborator_input",
    bodyText: renderCommentBody(
      comment,
      await resolveCommentSourceTitle(deps, principal, comment, allSpaces),
    ),
    trashed: false,
    isSystem: false,
  };
}

export async function resolveAuthorizedEntity(
  deps: ContextPackServiceDeps,
  principal: Principal,
  ref: EntityRef,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
  rules: Pick<ContextPackRules, "allowedTrustTiers">,
): Promise<ResolvedEntityPayload | null> {
  switch (ref.entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      return resolveAuthorizedDocument(deps, principal, ref.entityId, allSpaces, summaryOnly, rules);
    case CORE_ENTITY_TYPES.byKey.Task:
      return resolveAuthorizedTask(deps, principal, ref.entityId, allSpaces, summaryOnly);
    case CORE_ENTITY_TYPES.byKey.Project:
      return resolveAuthorizedProject(deps, principal, ref.entityId, allSpaces, summaryOnly);
    case CORE_ENTITY_TYPES.byKey.EntityComment:
      return resolveAuthorizedComment(deps, principal, ref.entityId, allSpaces);
    default:
      return null;
  }
}

export function toAssembleCandidate(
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
