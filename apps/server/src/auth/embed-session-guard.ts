import {
  asDocumentId,
  asSpaceId,
  documentIdSchema,
  InkadeError,
  resolveScopeForWorkspaceRole,
  safeDecodeUriComponent,
  spaceIdSchema,
  type DocumentId,
  type DocumentRecord,
  type HostToInkadeMessage,
  type InkadeToHostMessage,
  type Space,
  type SpaceId,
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
}

/**
 * Extracts explicit or path-encoded document/space targets from an embed bridge message
 * so both `/embed/command` and `/embed/shell-event` enforce fail-closed scope boundaries.
 */
export function extractEmbedMessageTarget(
  message: HostToInkadeMessage | InkadeToHostMessage,
): EmbedMessageTarget {
  let rawDocId: string | null = null;
  let rawSpaceId: string | null = null;
  let rawPath: string | null = null;

  switch (message.type) {
    case "host.goto_anchor":
      rawDocId = message.payload.documentId;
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
      if ("spaceId" in message.payload && typeof message.payload.spaceId === "string") {
        rawSpaceId = message.payload.spaceId;
      }
      break;
    case "inkade.request.spawn_thread":
      rawDocId = message.payload.documentId ?? null;
      break;
    case "inkade.request.open_thread":
      rawDocId = message.payload.binding.documentId ?? null;
      break;
    default:
      break;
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

  return { documentId, spaceId };
}

export interface AuthorizeEmbedMessageTargetDeps {
  readonly getDocument: (principal: Principal, documentId: DocumentId) => Promise<DocumentRecord>;
  readonly getSpace: (principal: Principal, spaceId: SpaceId) => Promise<Space>;
}

/**
 * Verifies that the principal is authorized to read any document or space referenced by an
 * embed bridge message (explicitly via IDs or implicitly via `/documents/:id`, `/docs/:id`,
 * or `/spaces/:id` paths).
 */
export async function authorizeEmbedMessageTarget(
  deps: AuthorizeEmbedMessageTargetDeps,
  principal: Principal,
  message: HostToInkadeMessage | InkadeToHostMessage,
): Promise<{ readonly doc: DocumentRecord | null; readonly spaceId: SpaceId | null }> {
  const target = extractEmbedMessageTarget(message);
  const doc = target.documentId
    ? await deps.getDocument(principal, target.documentId)
    : null;
  const authorizedSpace = target.spaceId
    ? await deps.getSpace(principal, target.spaceId)
    : null;
  if (doc && authorizedSpace && doc.spaceId !== authorizedSpace.id) {
    throw new InkadeError(
      "FORBIDDEN",
      "Embed target spaceId does not match the target document space",
    );
  }
  return {
    doc,
    spaceId: doc?.spaceId ?? authorizedSpace?.id ?? null,
  };
}
