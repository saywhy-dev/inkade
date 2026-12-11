import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asTaskId,
  evaluateScopeAccess,
  isSystemInternalDocument,
  type ContentTrustTier,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityRef,
  type LinkId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import type { AssembleContextPackCandidate } from "../../lib/context-pack-assembler.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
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

export async function renderDocumentBody(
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

function renderCommentBody(comment: EntityCommentRecord): string {
  return `Author: ${comment.authorName} | Target: ${comment.targetType}:${comment.targetId} | Status: ${comment.status}\n\n${comment.bodyMarkdown.trim()}`;
}

async function resolveAuthorizedDocument(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, asDocumentId(entityId));
  if (!doc || doc.trashedAt !== null) return null;
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: "document", spaceId: doc.spaceId, tags: doc.tags }, allSpaces).allowed) {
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

async function resolveAuthorizedTask(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  if (!deps.taskRepo) return null;
  const task = await deps.taskRepo.getTaskById(principal.workspaceId, asTaskId(entityId));
  if (!task || task.trashedAt !== null) return null;
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: "task", spaceId: task.spaceId, tags: task.tags }, allSpaces).allowed) {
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

async function resolveAuthorizedProject(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  if (!deps.projectRepo) return null;
  const project = await deps.projectRepo.getProjectById(principal.workspaceId, asProjectId(entityId));
  if (!project || project.archivedAt !== null) return null;
  const tags = deps.entityTagRepo
    ? await deps.entityTagRepo.listTagsForEntity(principal.workspaceId, "project", project.id)
    : [];
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: "project", spaceId: project.spaceId, tags }, allSpaces).allowed) {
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

async function resolveAuthorizedComment(
  deps: ContextPackServiceDeps,
  principal: Principal,
  entityId: string,
  allSpaces: readonly Space[],
): Promise<ResolvedEntityPayload | null> {
  if (!deps.entityCommentRepo) return null;
  const comment = await deps.entityCommentRepo.getCommentById(principal.workspaceId, asEntityCommentId(entityId));
  if (!comment || comment.deletedAt !== null) return null;
  if (!evaluateScopeAccess(principal.scope, "read", { entityType: "entity_comment", spaceId: comment.spaceId, tags: [] }, allSpaces).allowed) {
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

export async function resolveAuthorizedEntity(
  deps: ContextPackServiceDeps,
  principal: Principal,
  ref: EntityRef,
  allSpaces: readonly Space[],
  summaryOnly: boolean,
): Promise<ResolvedEntityPayload | null> {
  switch (ref.entityType) {
    case "document":
      return resolveAuthorizedDocument(deps, principal, ref.entityId, allSpaces, summaryOnly);
    case "task":
      return resolveAuthorizedTask(deps, principal, ref.entityId, allSpaces, summaryOnly);
    case "project":
      return resolveAuthorizedProject(deps, principal, ref.entityId, allSpaces, summaryOnly);
    case "entity_comment":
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
