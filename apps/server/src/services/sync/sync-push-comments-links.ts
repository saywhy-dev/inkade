import {
  asDocumentId,
  createEntityCommentInputSchema,
  createEntityLinkInputSchema,
  createNormalizedTextIndex,
  ID_PREFIXES,
  InkadeError,
  matchHighlightAnchorContextualWithIndex,
  updateEntityCommentInputSchema,
  updateEntityLinkInputSchema,
  type SyncMutationOp,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { authorizePolymorphicEntity } from "../entity-target-auth.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
  type ScopeAction,
} from "../scope-guard.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
} from "./sync-push-document-helpers.ts";
import type { SyncEntityHandlerDeps, SyncOpHandledResult } from "./sync-push-entity-types.ts";

export type SyncCommentLinkOp = Extract<
  SyncMutationOp,
  {
    readonly kind:
      | "entity_comment.create"
      | "entity_comment.update"
      | "entity_comment.delete"
      | "entity_link.create"
      | "entity_link.update"
      | "entity_link.delete";
  }
>;

function resolveCommentAuthorInfo(principal: Principal) {
  const trustTier =
    principal.kind === "token"
      ? ("agent_authored" as const)
      : isWorkspaceOwnerPrincipal(principal)
        ? ("owner_authored" as const)
        : ("collaborator_input" as const);
  const authorType =
    principal.kind === "token"
      ? ("agent" as const)
      : isWorkspaceOwnerPrincipal(principal)
        ? ("human" as const)
        : ("collaborator" as const);
  const authorId = principal.actorId;
  const authorName = principal.kind === "token" ? principal.tokenName : principal.userId;
  return { trustTier, authorType, authorId, authorName };
}

async function handleEntityCommentCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { kind: "entity_comment.create" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create entity comment");
  assertSyncDeterministicId(ID_PREFIXES.entityComment, op.entityId, "entity_comment.create");

  const existing = await deps.entityCommentRepo.getCommentById(wsId, op.entityId);
  if (existing && existing.deletedAt === null) {
    const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, wsId);
    if (
      !hasScopeAccess(
        principal.scope,
        "append",
        { entityType: "entity_comment", spaceId: existing.spaceId },
        spaces,
      )
    ) {
      throw new InkadeError("CONFLICT", `Comment ID "${op.entityId}" conflicts with existing entity`);
    }
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      entity: existing,
      mutated: false,
    };
  }

  const parsed = createEntityCommentInputSchema.parse(op.input);
  const target = await authorizePolymorphicEntity(
    deps,
    principal,
    parsed.targetType,
    parsed.targetId,
    "read",
    "comments",
  );
  assertScope(
    principal.scope,
    "append",
    { entityType: "entity_comment", spaceId: target.spaceId, tags: target.tags },
    target.allSpaces,
  );
  if (parsed.parentId) {
    const parent = await deps.entityCommentRepo.getCommentById(wsId, parsed.parentId);
    if (!parent || parent.deletedAt !== null || parent.targetId !== parsed.targetId) {
      throw new InkadeError("NOT_FOUND", `Parent comment "${parsed.parentId}" not found`);
    }
  }
  const author = resolveCommentAuthorInfo(principal);
  let resolvedAnchor = parsed.anchor ?? null;
  if (
    parsed.anchorKind === "text_quote" &&
    parsed.targetType === "document" &&
    resolvedAnchor?.quote &&
    !resolvedAnchor.anchorStatus
  ) {
    const doc = await deps.documentRepo.getDocumentById(wsId, asDocumentId(parsed.targetId));
    if (doc) {
      const textIndex = createNormalizedTextIndex(doc.contentText);
      const matched = matchHighlightAnchorContextualWithIndex(textIndex, {
        quote: resolvedAnchor.quote,
        prefixContext: resolvedAnchor.prefixContext ?? "",
        suffixContext: resolvedAnchor.suffixContext ?? "",
      });
      resolvedAnchor = {
        ...resolvedAnchor,
        anchorStatus: matched !== null ? "anchored" : "orphaned",
      };
    }
  }
  const created = await deps.entityCommentRepo.createComment(wsId, {
    id: op.entityId,
    spaceId: target.spaceId,
    targetType: parsed.targetType,
    targetId: parsed.targetId,
    parentId: parsed.parentId ?? null,
    anchorKind: parsed.anchorKind,
    color: parsed.color,
    anchor: resolvedAnchor,
    bodyMarkdown: parsed.bodyMarkdown,
    trustTier: author.trustTier,
    authorType: parsed.authorType ?? author.authorType,
    authorId: author.authorId,
    authorName: parsed.authorName ?? author.authorName,
    bindingId: parsed.bindingId ?? null,
  });
  return {
    status: "applied",
    canonicalEntityId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

async function loadAuthorizedCommentTarget(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  commentId: Parameters<SyncEntityHandlerDeps["entityCommentRepo"]["getCommentById"]>[1],
  action: ScopeAction,
) {
  const existing = await deps.entityCommentRepo.getCommentById(principal.workspaceId, commentId);
  if (!existing || existing.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Entity comment "${commentId}" not found`);
  }
  const notFoundMessage = `Entity comment "${commentId}" not found`;
  let target: Awaited<ReturnType<typeof authorizePolymorphicEntity>>;
  try {
    target = await authorizePolymorphicEntity(deps, principal, existing.targetType, existing.targetId, "read", "comments");
  } catch (err) {
    rethrowAsResourceNotFound(err, notFoundMessage);
  }
  assertVisibleThenScope(
    principal,
    action,
    { entityType: "entity_comment", spaceId: target.spaceId, tags: target.tags },
    target.allSpaces,
    notFoundMessage,
  );
  return existing;
}

async function handleEntityCommentUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { kind: "entity_comment.update" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update entity comment");
  const existing = await loadAuthorizedCommentTarget(deps, principal, op.entityId, "write");
  const parsed = updateEntityCommentInputSchema.parse({
    ...op.patch,
    ...(op.baseVersion !== undefined && op.patch.expectedVersion === undefined
      ? { expectedVersion: op.baseVersion }
      : {}),
  });
  const updated = await deps.entityCommentRepo.updateComment(wsId, existing.id, parsed);
  return {
    status: "applied",
    canonicalEntityId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

async function handleEntityCommentDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { kind: "entity_comment.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "delete entity comment");
  const existing = await loadAuthorizedCommentTarget(deps, principal, op.entityId, "soft_delete");
  await deps.entityCommentRepo.deleteComment(wsId, existing.id);
  return { status: "applied", canonicalEntityId: existing.id, mutated: true };
}

async function handleEntityLinkCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { kind: "entity_link.create" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create entity link");
  assertSyncDeterministicId(ID_PREFIXES.link, op.entityId, "entity_link.create");

  const existing = await deps.entityLinkRepo.getLinkById(wsId, op.entityId);
  if (existing) {
    const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, wsId);
    if (
      !hasScopeAccess(
        principal.scope,
        "write",
        { entityType: "entity_link", spaceId: existing.srcSpaceId },
        spaces,
      )
    ) {
      throw new InkadeError("CONFLICT", `Link ID "${op.entityId}" conflicts with existing entity`);
    }
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      entity: existing,
      mutated: false,
    };
  }

  const parsed = createEntityLinkInputSchema.parse(op.input);
  const srcCtx = await authorizePolymorphicEntity(deps, principal, parsed.srcType, parsed.srcId, "write", "links");
  assertScope(
    principal.scope,
    "write",
    { entityType: "entity_link", spaceId: srcCtx.spaceId, tags: srcCtx.tags },
    srcCtx.allSpaces,
  );
  const dstSpaceId = parsed.dstId
    ? (await authorizePolymorphicEntity(deps, principal, parsed.dstType, parsed.dstId, "read", "links")).spaceId
    : null;

  const created = await deps.entityLinkRepo.createLink(wsId, {
    ...parsed,
    id: op.entityId,
    srcSpaceId: srcCtx.spaceId,
    dstSpaceId,
  });
  return {
    status: "applied",
    canonicalEntityId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

async function loadAuthorizedLinkForOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  linkId: Parameters<SyncEntityHandlerDeps["entityLinkRepo"]["getLinkById"]>[1],
  action: ScopeAction,
) {
  const existing = await deps.entityLinkRepo.getLinkById(principal.workspaceId, linkId);
  if (!existing) throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
  const notFoundMessage = `Entity link "${linkId}" not found`;
  let srcCtx: Awaited<ReturnType<typeof authorizePolymorphicEntity>>;
  try {
    srcCtx = await authorizePolymorphicEntity(deps, principal, existing.srcType, existing.srcId, "write", "links");
  } catch (err) {
    rethrowAsResourceNotFound(err, notFoundMessage);
  }
  assertVisibleThenScope(
    principal,
    action,
    { entityType: "entity_link", spaceId: srcCtx.spaceId, tags: srcCtx.tags },
    srcCtx.allSpaces,
    notFoundMessage,
  );
  return existing;
}

async function handleEntityLinkUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { kind: "entity_link.update" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update entity link");
  const existing = await loadAuthorizedLinkForOp(deps, principal, op.entityId, "write");
  const parsed = updateEntityLinkInputSchema.parse({
    ...op.patch,
    ...(op.baseVersion !== undefined && op.patch.expectedVersion === undefined
      ? { expectedVersion: op.baseVersion }
      : {}),
  });
  const dstSpaceId =
    parsed.dstId !== undefined
      ? parsed.dstId === null
        ? null
        : (await authorizePolymorphicEntity(deps, principal, existing.dstType, parsed.dstId, "read", "links")).spaceId
      : undefined;

  const updated = await deps.entityLinkRepo.updateLink(wsId, existing.id, {
    ...parsed,
    ...(dstSpaceId !== undefined ? { dstSpaceId } : {}),
  });
  return {
    status: "applied",
    canonicalEntityId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

async function handleEntityLinkDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { kind: "entity_link.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "delete entity link");
  const existing = await loadAuthorizedLinkForOp(deps, principal, op.entityId, "soft_delete");
  await deps.entityLinkRepo.deleteLink(wsId, existing.id);
  return { status: "applied", canonicalEntityId: existing.id, mutated: true };
}

export async function handleCommentLinkSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncCommentLinkOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "entity_comment.create":
      return handleEntityCommentCreate(deps, principal, op);
    case "entity_comment.update":
      return handleEntityCommentUpdate(deps, principal, op);
    case "entity_comment.delete":
      return handleEntityCommentDelete(deps, principal, op);
    case "entity_link.create":
      return handleEntityLinkCreate(deps, principal, op);
    case "entity_link.update":
      return handleEntityLinkUpdate(deps, principal, op);
    case "entity_link.delete":
      return handleEntityLinkDelete(deps, principal, op);
  }
}
