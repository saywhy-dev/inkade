import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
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
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import type { InkadeToHostMessage } from "@inkade/core/pure";
import type { HostToInkadeMessage } from "@inkade/core/embed-bridge";
import { DEFAULT_LOCAL_OWNER_ID } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";

/** Narrow kernel slice every embed/principal authorization path needs. */
export type WorkspaceAuthKernel = Pick<InkadeDbKernel, "workspaceAuth">;

/**
 * Verifies that an embed principal backed by an API token has not been revoked or expired,
 * returning the refreshed Principal with its latest live scope.
 */
export async function assertEmbedPrincipalActive(
  embedPrincipal: Principal,
  kernel: WorkspaceAuthKernel,
): Promise<Principal> {
  if (embedPrincipal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token) {
    if (embedPrincipal.userId === DEFAULT_LOCAL_OWNER_ID) {
      return embedPrincipal;
    }
    const membership = await kernel.workspaceAuth.getWorkspaceMembership(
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
  const latest = await kernel.workspaceAuth.getApiTokenById(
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
  readonly kernel: WorkspaceAuthKernel;
  readonly principal: Principal;
  readonly authenticatedEmbedSessionId: string | null;
  readonly requestedEmbedSessionId?: string | null | undefined;
}): Promise<string | null> {
  const {
    embedTickets,
    kernel,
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
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token &&
    (bound.principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token || bound.principal.tokenId !== principal.tokenId)
  ) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another token");
  }
  if (
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User &&
    (bound.principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User || bound.principal.userId !== principal.userId)
  ) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another user");
  }

  await assertEmbedPrincipalActive(bound.principal, kernel);
  return bound.embedSessionId;
}

export interface EmbedMessageTarget {
  readonly documentId: DocumentId | null;
  readonly spaceId: SpaceId | null;
  readonly target: EntityRef | null;
}

interface RawEmbedFields {
  rawDocId: string | null;
  rawSpaceId: string | null;
  rawPath: string | null;
  explicitTarget: EntityRef | null;
  rawTaskId: string | null;
  rawProjectId: string | null;
}

const PATH_TARGET_KINDS: Readonly<Record<string, "doc" | "space" | "task" | "project">> = {
  documents: "doc",
  docs: "doc",
  spaces: "space",
  tasks: "task",
  projects: "project",
};

function parseExplicitEmbedRef(entityType: unknown, entityId: unknown): EntityRef | null {
  if (!entityType || !entityId) return null;
  const parsed = entityRefSchema.safeParse({ entityType, entityId });
  if (!parsed.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid embed target entity reference");
  }
  return parsed.data;
}

function parseBrandedIdOrThrow<T extends string>(
  schema: { readonly safeParse: (v: unknown) => { readonly success: true; readonly data: string } | { readonly success: false } },
  raw: string,
  fieldLabel: string,
  brand: (v: string) => T,
): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new InkadeError("VALIDATION_ERROR", `Invalid embed target ${fieldLabel} "${raw}"`);
  }
  return brand(parsed.data);
}

function extractRawEmbedFields(message: HostToInkadeMessage | InkadeToHostMessage): RawEmbedFields {
  let rawDocId: string | null = null;
  let rawSpaceId: string | null = null;
  let rawPath: string | null = null;
  let explicitTarget: EntityRef | null = null;

  switch (message.type) {
    case "host.goto_anchor":
      rawDocId = message.payload.documentId ?? null;
      explicitTarget = parseExplicitEmbedRef(message.payload.entityType, message.payload.entityId);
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
      explicitTarget = parseExplicitEmbedRef(message.payload.entityType, message.payload.entityId);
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

  return {
    rawDocId: rawDocId ?? (explicitTarget?.entityType === CORE_ENTITY_TYPES.byKey.Document ? explicitTarget.entityId : null),
    rawSpaceId: rawSpaceId ?? (explicitTarget?.entityType === CORE_ENTITY_TYPES.byKey.Space ? explicitTarget.entityId : null),
    rawPath,
    explicitTarget,
    rawTaskId: explicitTarget?.entityType === CORE_ENTITY_TYPES.byKey.Task ? explicitTarget.entityId : null,
    rawProjectId: explicitTarget?.entityType === CORE_ENTITY_TYPES.byKey.Project ? explicitTarget.entityId : null,
  };
}

function mergePathTargets(fields: RawEmbedFields): void {
  if (!fields.rawPath) return;
  const pathnameOnly = fields.rawPath.split(/[?#]/, 1)[0] ?? "";
  const segments = safeDecodeUriComponent(pathnameOnly).split("/").filter(Boolean);
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    const next = segments[i + 1];
    const kind = seg ? PATH_TARGET_KINDS[seg] : undefined;
    if (!next || !kind) continue;
    if (kind === "doc" && !fields.rawDocId) fields.rawDocId = next;
    else if (kind === "space" && !fields.rawSpaceId) fields.rawSpaceId = next;
    else if (kind === "task" && !fields.rawTaskId) fields.rawTaskId = next;
    else if (kind === "project" && !fields.rawProjectId) fields.rawProjectId = next;
  }
}

/**
 * Extracts explicit or path-encoded document/task/project/space targets from an embed bridge
 * message so both `/embed/command` and `/embed/shell-event` enforce fail-closed scope boundaries.
 */
export function extractEmbedMessageTarget(
  message: HostToInkadeMessage | InkadeToHostMessage,
): EmbedMessageTarget {
  const fields = extractRawEmbedFields(message);
  mergePathTargets(fields);

  const documentId = fields.rawDocId
    ? parseBrandedIdOrThrow(documentIdSchema, fields.rawDocId, "documentId", asDocumentId)
    : null;
  const spaceId = fields.rawSpaceId
    ? parseBrandedIdOrThrow(spaceIdSchema, fields.rawSpaceId, "spaceId", asSpaceId)
    : null;

  let resolvedTarget: EntityRef | null = fields.explicitTarget;
  if (!resolvedTarget && documentId) {
    resolvedTarget = { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: documentId };
  } else if (!resolvedTarget && fields.rawTaskId) {
    resolvedTarget = {
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      entityId: parseBrandedIdOrThrow(taskIdSchema, fields.rawTaskId, "taskId", asTaskId),
    };
  } else if (!resolvedTarget && fields.rawProjectId) {
    resolvedTarget = {
      entityType: CORE_ENTITY_TYPES.byKey.Project,
      entityId: parseBrandedIdOrThrow(projectIdSchema, fields.rawProjectId, "projectId", asProjectId),
    };
  } else if (!resolvedTarget && spaceId) {
    resolvedTarget = { entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: spaceId };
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
  if (target && target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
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
  } else if (target && target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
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
