import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  documentIdSchema,
  entityRefSchema,
  InkadeError,
  projectIdSchema,
  resolveScopeForWorkspaceRole,
  safeDecodeUriComponent,
  spaceIdSchema,
  taskIdSchema,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type HostToInkadeMessage,
  type InkadeToHostMessage,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID } from "@inkade/core";
import type { TokenRuleRepo, WorkspaceRepo } from "@inkade/db";
import type { Principal } from "../types.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";

/**
 * Verifies that an embed principal backed by an API token has not been revoked or expired,
 * returning the refreshed Principal with its latest live scope.
 */
export async function assertEmbedPrincipalActive(
  embedPrincipal: Principal,
  tokenRuleRepo: TokenRuleRepo,
  workspaceRepo?: WorkspaceRepo,
): Promise<Principal> {
  if (embedPrincipal.kind !== "token") {
    if (embedPrincipal.userId === DEFAULT_LOCAL_OWNER_ID || !workspaceRepo) {
      return embedPrincipal;
    }
    const membership = await workspaceRepo.getWorkspaceMembership(
      embedPrincipal.workspaceId,
      embedPrincipal.userId,
    );
    if (!membership) {
      throw new InkadeError("FORBIDDEN", "Workspace membership is no longer active");
    }
    return {
      ...embedPrincipal,
      workspaceRole: membership.role,
      scope: resolveScopeForWorkspaceRole(membership.role),
    };
  }
  const latest = await tokenRuleRepo.getApiTokenById(
    embedPrincipal.workspaceId,
    embedPrincipal.tokenId,
  );
  if (
    !latest ||
    latest.revokedAt !== null ||
    (latest.expiresAt !== null && Date.parse(latest.expiresAt) <= Date.now())
  ) {
    throw new InkadeError("UNAUTHORIZED", "Underlying API token is no longer active");
  }
  return {
    ...embedPrincipal,
    scope: latest.scope,
  };
}

/**
 * Resolves and verifies ownership + live token validity for an `embedSessionId` supplied on
 * `/embed/command` or `/embed/shell-event`.
 */
export async function resolveAuthorizedEmbedSessionId(params: {
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly principal: Principal;
  readonly authenticatedEmbedSessionId: string | null;
  readonly requestedEmbedSessionId?: string | null | undefined;
}): Promise<string | null> {
  const {
    embedTickets,
    tokenRuleRepo,
    principal,
    authenticatedEmbedSessionId,
    requestedEmbedSessionId,
  } = params;

  const requested = requestedEmbedSessionId?.trim() || null;
  if (!requested) {
    return authenticatedEmbedSessionId;
  }

  if (authenticatedEmbedSessionId && authenticatedEmbedSessionId !== requested) {
    throw new InkadeError("FORBIDDEN", "Embed session mismatch for bearer session");
  }

  if (!embedTickets) {
    return authenticatedEmbedSessionId ?? requested;
  }

  const bound = embedTickets.resolveSessionById(requested);
  if (!bound) {
    throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed session");
  }
  if (bound.principal.workspaceId !== principal.workspaceId) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another workspace");
  }
  if (
    principal.kind === "token" &&
    (bound.principal.kind !== "token" || bound.principal.tokenId !== principal.tokenId)
  ) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another token");
  }
  if (
    principal.kind === "user" &&
    (bound.principal.kind !== "user" || bound.principal.userId !== principal.userId)
  ) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another user");
  }

  await assertEmbedPrincipalActive(bound.principal, tokenRuleRepo);
  return bound.embedSessionId;
}

export interface EmbedMessageTarget {
  readonly documentId: DocumentId | null;
  readonly spaceId: SpaceId | null;
  readonly target: EntityRef | null;
}

/**
 * Extracts explicit or path-encoded document/task/project/space targets from an embed bridge
 * message so both `/embed/command` and `/embed/shell-event` enforce fail-closed scope boundaries.
 */
export function extractEmbedMessageTarget(
  message: HostToInkadeMessage | InkadeToHostMessage,
): EmbedMessageTarget {
  let rawDocId: string | null = null;
  let rawSpaceId: string | null = null;
  let rawPath: string | null = null;
  let explicitTarget: EntityRef | null = null;

  switch (message.type) {
    case "host.goto_anchor":
      rawDocId = message.payload.documentId ?? null;
      if (message.payload.entityType && message.payload.entityId) {
        const parsedRef = entityRefSchema.safeParse({
          entityType: message.payload.entityType,
          entityId: message.payload.entityId,
        });
        if (!parsedRef.success) {
          throw new InkadeError("VALIDATION_ERROR", "Invalid embed target entity reference");
        }
        explicitTarget = parsedRef.data;
      }
      break;
    case "host.navigate":
      rawPath = message.payload.path;
      break;
    case "inkade.route_changed":
      rawDocId = message.payload.documentId ?? null;
      rawSpaceId = message.payload.spaceId ?? null;
      rawPath = message.payload.path ?? null;
      break;
    case "inkade.place_changed":
      rawDocId = message.payload.documentId ?? null;
      if (message.payload.entityType && message.payload.entityId) {
        const parsedRef = entityRefSchema.safeParse({
          entityType: message.payload.entityType,
          entityId: message.payload.entityId,
        });
        if (!parsedRef.success) {
          throw new InkadeError("VALIDATION_ERROR", "Invalid embed target entity reference");
        }
        explicitTarget = parsedRef.data;
      }
      if ("spaceId" in message.payload && typeof message.payload.spaceId === "string") {
        rawSpaceId = message.payload.spaceId;
      }
      break;
    case "inkade.request.spawn_thread":
      rawDocId = message.payload.documentId ?? null;
      explicitTarget = message.payload.target ?? null;
      break;
    case "inkade.request.open_thread":
      rawDocId = message.payload.binding.documentId ?? null;
      explicitTarget = message.payload.binding.target ?? null;
      break;
    default:
      break;
  }

  let rawTaskId: string | null =
    explicitTarget?.entityType === "task" ? explicitTarget.entityId : null;
  let rawProjectId: string | null =
    explicitTarget?.entityType === "project" ? explicitTarget.entityId : null;
  if (!rawDocId && explicitTarget?.entityType === "document") {
    rawDocId = explicitTarget.entityId;
  }
  if (!rawSpaceId && explicitTarget?.entityType === "space") {
    rawSpaceId = explicitTarget.entityId;
  }

  if (rawPath) {
    const pathnameOnly = rawPath.split(/[?#]/, 1)[0] ?? "";
    const decodedPath = safeDecodeUriComponent(pathnameOnly);
    const segments = decodedPath.split("/").filter(Boolean);
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      const next = segments[i + 1];
      if (!next) continue;
      if (!rawDocId && (seg === "documents" || seg === "docs")) {
        rawDocId = next;
      } else if (!rawSpaceId && seg === "spaces") {
        rawSpaceId = next;
      } else if (!rawTaskId && seg === "tasks") {
        rawTaskId = next;
      } else if (!rawProjectId && seg === "projects") {
        rawProjectId = next;
      }
    }
  }

  let documentId: DocumentId | null = null;
  if (rawDocId) {
    const parsedDoc = documentIdSchema.safeParse(rawDocId);
    if (!parsedDoc.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid embed target documentId "${rawDocId}"`);
    }
    documentId = asDocumentId(parsedDoc.data);
  }

  let spaceId: SpaceId | null = null;
  if (rawSpaceId) {
    const parsedSpace = spaceIdSchema.safeParse(rawSpaceId);
    if (!parsedSpace.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid embed target spaceId "${rawSpaceId}"`);
    }
    spaceId = asSpaceId(parsedSpace.data);
  }

  let resolvedTarget: EntityRef | null = explicitTarget;
  if (!resolvedTarget && documentId) {
    resolvedTarget = { entityType: "document", entityId: documentId };
  } else if (!resolvedTarget && rawTaskId) {
    const parsedTask = taskIdSchema.safeParse(rawTaskId);
    if (!parsedTask.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid embed target taskId "${rawTaskId}"`);
    }
    resolvedTarget = { entityType: "task", entityId: asTaskId(parsedTask.data) };
  } else if (!resolvedTarget && rawProjectId) {
    const parsedProj = projectIdSchema.safeParse(rawProjectId);
    if (!parsedProj.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid embed target projectId "${rawProjectId}"`);
    }
    resolvedTarget = { entityType: "project", entityId: asProjectId(parsedProj.data) };
  } else if (!resolvedTarget && spaceId) {
    resolvedTarget = { entityType: "space", entityId: spaceId };
  }

  return { documentId, spaceId, target: resolvedTarget };
}

export interface AuthorizeEmbedMessageTargetDeps {
  readonly getDocument: (principal: Principal, documentId: DocumentId) => Promise<DocumentRecord>;
  readonly getSpace: (principal: Principal, spaceId: SpaceId) => Promise<Space>;
  readonly getTask?: ((principal: Principal, taskId: TaskId) => Promise<TaskRecord>) | undefined;
  readonly getProject?:
    | ((principal: Principal, projectId: ProjectId) => Promise<ProjectRecord>)
    | undefined;
}

/**
 * Verifies that the principal is authorized to read any document, task, project, or space
 * referenced by an embed bridge message (explicitly or via path segments).
 */
export async function authorizeEmbedMessageTarget(
  deps: AuthorizeEmbedMessageTargetDeps,
  principal: Principal,
  message: HostToInkadeMessage | InkadeToHostMessage,
): Promise<{
  readonly doc: DocumentRecord | null;
  readonly spaceId: SpaceId | null;
  readonly target: EntityRef | null;
}> {
  const extracted = extractEmbedMessageTarget(message);
  const doc = extracted.documentId
    ? await deps.getDocument(principal, extracted.documentId)
    : null;
  const authorizedSpace = extracted.spaceId
    ? await deps.getSpace(principal, extracted.spaceId)
    : null;
  if (doc && authorizedSpace && doc.spaceId !== authorizedSpace.id) {
    throw new InkadeError(
      "FORBIDDEN",
      "Embed target spaceId does not match the target document space",
    );
  }

  let entitySpaceId: SpaceId | null = doc?.spaceId ?? authorizedSpace?.id ?? null;
  const target = extracted.target;
  if (target && target.entityType === "task") {
    const parsedTask = taskIdSchema.safeParse(target.entityId);
    if (!parsedTask.success) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid embed target taskId "${target.entityId}"`);
    }
    if (!deps.getTask) {
      throw new InkadeError("FORBIDDEN", "Embed task target verification is not enabled");
    }
    const task = await deps.getTask(principal, asTaskId(parsedTask.data));
    if (authorizedSpace && task.spaceId !== authorizedSpace.id) {
      throw new InkadeError("FORBIDDEN", "Embed target spaceId does not match task space");
    }
    entitySpaceId = task.spaceId;
  } else if (target && target.entityType === "project") {
    const parsedProj = projectIdSchema.safeParse(target.entityId);
    if (!parsedProj.success) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Invalid embed target projectId "${target.entityId}"`,
      );
    }
    if (!deps.getProject) {
      throw new InkadeError("FORBIDDEN", "Embed project target verification is not enabled");
    }
    const project = await deps.getProject(principal, asProjectId(parsedProj.data));
    if (authorizedSpace && project.spaceId !== authorizedSpace.id) {
      throw new InkadeError("FORBIDDEN", "Embed target spaceId does not match project space");
    }
    entitySpaceId = project.spaceId;
  }

  return {
    doc,
    spaceId: entitySpaceId,
    target,
  };
}
