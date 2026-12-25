import {
  ADE_THREAD_STATUSES,
  asDocumentId,
  AUDIT_PRINCIPAL_KINDS,
  COMMENT_ANCHOR_KINDS,
  COMMENT_AUTHOR_TYPES,
  COMMENT_STATUSES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  createEntityCommentInputSchema,
  createEntityLinkInputSchema,
  createNormalizedTextIndex,
  ENTITY_LINK_RELATION_KINDS,
  ID_PREFIXES,
  InkadeError,
  matchHighlightAnchorContextualWithIndex,
  sha256Hex,
  updateEntityCommentInputSchema,
  updateEntityLinkInputSchema,
  type CommentAuthorType,
  type ContentTrustTier,
  type CreateEntityLinkInput,
  type EntityLinkAnchor,
  type EntityLinkRecord,
  type ThreadBindingId,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { authorizeTargetEntity } from "../entity-target-auth.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
  type ScopeAction,
} from "../scope-guard.ts";
import { assertNoProtectedSyncFields } from "./protected-fields.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
} from "./sync-push-document-helpers.ts";
import type {
  SyncCommentLinkOp,
  SyncEntityHandlerDeps,
  SyncOpHandledResult,
} from "./sync-push-entity-types.ts";
import { reconcileInlineBlobRefsInTx } from "../inline-blob-refs.ts";
import { syncInlineRefsKey } from "./sync-push-inline-refs.ts";

export type { SyncCommentLinkOp };

type AuthorizedTarget = Awaited<ReturnType<typeof authorizeTargetEntity>>;

function resolveCommentAuthorInfo(principal: Principal) {
  let trustTier: ContentTrustTier = CONTENT_TRUST_TIERS.byKey.CollaboratorInput;
  let authorType: CommentAuthorType = COMMENT_AUTHOR_TYPES.byKey.Collaborator;
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) {
    trustTier = CONTENT_TRUST_TIERS.byKey.AgentAuthored;
    authorType = COMMENT_AUTHOR_TYPES.byKey.Agent;
  } else if (isWorkspaceOwnerPrincipal(principal)) {
    trustTier = CONTENT_TRUST_TIERS.byKey.OwnerAuthored;
    authorType = COMMENT_AUTHOR_TYPES.byKey.Human;
  }
  const authorId = principal.actorId;
  const authorName = principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenName : principal.userId;
  return { trustTier, authorType, authorId, authorName };
}

async function tryResolveCommentBindingId(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  allSpaces: Awaited<ReturnType<typeof getAllWorkspaceSpaces>>,
): Promise<ThreadBindingId | null> {
  if (deps.entityCommentService) {
    const active = await deps.entityCommentService.tryResolveActiveBinding(
      principal,
      bindingId,
      allSpaces,
    );
    return active?.id ?? null;
  }
  const binding = await deps.kernel.object.getThreadBindingById(principal.workspaceId, bindingId);
  if (!binding) return null;
  if (
    binding.releasedAt !== null ||
    binding.status === ADE_THREAD_STATUSES.byKey.Canceled ||
    binding.status === ADE_THREAD_STATUSES.byKey.Failed ||
    binding.status === ADE_THREAD_STATUSES.byKey.Expired
  ) {
    return null;
  }
  if (
    binding.spaceId &&
    !hasScopeAccess(
      principal.scope,
      "read",
      { entityType: binding.target.entityType, spaceId: binding.spaceId },
      allSpaces,
    )
  ) {
    return null;
  }
  return binding.id;
}

async function handleEntityCommentCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { relation: "entity_comment"; action: "create" }>,
  execCtx?: ExecutionContext,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create entity comment");
  assertSyncDeterministicId(ID_PREFIXES.entityComment, op.entityId, "entity_comment.create");

  const existing = await deps.kernel.object.getCommentById(wsId, op.entityId);
  if (existing && existing.deletedAt === null) {
    const spaces = await getAllWorkspaceSpaces(deps.kernel, wsId);
    if (
      !hasScopeAccess(
        principal.scope,
        "append",
        { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, spaceId: existing.spaceId, trustTier: existing.trustTier },
        spaces,
      )
    ) {
      throw new InkadeError("CONFLICT", `Comment ID "${op.entityId}" conflicts with existing entity`);
    }
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      entity: existing,
      mutated: false,
    };
  }

  const parsed = createEntityCommentInputSchema.parse({
    ...op.input,
    targetType: op.targetType,
    targetId: op.targetId,
  });
  const { loaded: target, allSpaces } = await authorizeTargetEntity(
    deps.kernel,
    principal,
    { entityType: parsed.targetType, entityId: parsed.targetId },
    "read",
    { unsupportedContext: "comments" },
  );
  const author = resolveCommentAuthorInfo(principal);
  assertScope(
    principal.scope,
    "append",
    {
      entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
      spaceId: target.spaceId,
      tags: target.tags,
      trustTier: author.trustTier,
    },
    allSpaces,
  );
  if (parsed.parentId) {
    const parent = await deps.kernel.object.getCommentById(wsId, parsed.parentId);
    if (!parent || parent.deletedAt !== null || parent.targetId !== parsed.targetId) {
      throw new InkadeError("NOT_FOUND", `Parent comment "${parsed.parentId}" not found`);
    }
  }
  let resolvedAnchor = parsed.anchor ?? null;
  if (
    parsed.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote &&
    parsed.targetType === CORE_ENTITY_TYPES.byKey.Document &&
    resolvedAnchor?.quote &&
    !resolvedAnchor.anchorStatus
  ) {
    const doc = await deps.kernel.proseTree.getDocumentById(wsId, asDocumentId(parsed.targetId));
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
  const resolvedBindingId = parsed.bindingId
    ? await tryResolveCommentBindingId(deps, principal, parsed.bindingId, allSpaces)
    : null;
  const created = await deps.kernel.object.createComment(wsId, {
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
    authorType: author.authorType,
    authorId: author.authorId,
    authorName: parsed.authorName ?? author.authorName,
    bindingId: resolvedBindingId,
  });
  const commentRefs = deps.preparedInlineRefs?.get(
    syncInlineRefsKey(parsed.targetType, parsed.targetId, created.id),
  );
  if (commentRefs) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: wsId,
      objectType: parsed.targetType,
      objectId: parsed.targetId,
      prepared: commentRefs,
      sourceRefId: created.id,
      spaceId: target.spaceId,
    });
  }
  let finalComment = created;
  if ((resolvedBindingId || parsed.bridgeSessionId) && deps.entityCommentService) {
    finalComment = await deps.entityCommentService.dispatchMentionWakeForSyncedComment(
      principal,
      created,
      target.title,
      resolvedBindingId,
      allSpaces,
      execCtx,
      parsed.bridgeSessionId,
    );
  }
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: finalComment.id,
    newVersion: finalComment.version,
    entity: finalComment,
    mutated: true,
  };
}

async function loadAuthorizedCommentTarget(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  commentId: Parameters<InkadeDbKernel["object"]["getCommentById"]>[1],
  action: ScopeAction,
) {
  const existing = await deps.kernel.object.getCommentById(principal.workspaceId, commentId);
  if (!existing || existing.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Entity comment "${commentId}" not found`);
  }
  const notFoundMessage = `Entity comment "${commentId}" not found`;
  let authorized: AuthorizedTarget;
  try {
    authorized = await authorizeTargetEntity(
      deps.kernel,
      principal,
      { entityType: existing.targetType, entityId: existing.targetId },
      "read",
      { unsupportedContext: "comments" },
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, notFoundMessage);
  }
  assertVisibleThenScope(
    principal,
    action,
    {
      entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
      spaceId: authorized.loaded.spaceId,
      tags: authorized.loaded.tags,
      trustTier: existing.trustTier,
    },
    authorized.allSpaces,
    notFoundMessage,
  );
  return existing;
}

async function handleEntityCommentUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { relation: "entity_comment"; action: "update" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update entity comment");
  const existing = await loadAuthorizedCommentTarget(deps, principal, op.entityId, "write");
  const parsed = updateEntityCommentInputSchema.parse({
    ...op.patch,
    ...(op.expectedVersion !== undefined && op.patch.expectedVersion === undefined
      ? { expectedVersion: op.expectedVersion }
      : {}),
  });
  let resolvedByType: Principal["actorType"] | null | undefined;
  if (parsed.status === COMMENT_STATUSES.byKey.Resolved) {
    resolvedByType = principal.actorType;
  } else if (parsed.status === COMMENT_STATUSES.byKey.Open) {
    resolvedByType = null;
  }
  const updated = await deps.kernel.object.updateComment(wsId, existing.id, parsed, {
    resolvedByType,
  });
  const commentRefs = deps.preparedInlineRefs?.get(
    syncInlineRefsKey(existing.targetType, existing.targetId, existing.id),
  );
  if (commentRefs) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: wsId,
      objectType: existing.targetType,
      objectId: existing.targetId,
      prepared: commentRefs,
      sourceRefId: existing.id,
      spaceId: existing.spaceId,
    });
  }
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

async function handleEntityCommentDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { relation: "entity_comment"; action: "delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "delete entity comment");
  const existing = await loadAuthorizedCommentTarget(deps, principal, op.entityId, "soft_delete");
  await deps.kernel.object.deleteComment(wsId, existing.id);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
}

function buildCanonicalWikilinkAnchorJson(
  anchor: EntityLinkAnchor | null | undefined,
): string {
  if (!anchor) return "";
  return JSON.stringify({
    anchorText: anchor.anchorText ?? null,
    contextSnippet: anchor.contextSnippet ?? null,
  });
}

/** Mirrors `deriveOutgoingEntityLinkId` in `packages/db/src/repositories/sqlite/helpers/links.ts`. */
function findServerDerivedOccurrenceIndex(
  row: EntityLinkRecord,
  maxOccurrenceIndex: number,
): number | null {
  const wikilinkPrefix = `${ID_PREFIXES.link}_w_`;
  if (
    row.relationKind !== ENTITY_LINK_RELATION_KINDS.byKey.Wikilink ||
    !row.id.startsWith(wikilinkPrefix)
  ) {
    return null;
  }
  const normalizedTarget = (row.dstUnresolvedKey ?? "").trim().toLowerCase();
  if (!normalizedTarget) return null;
  const anchorJson = buildCanonicalWikilinkAnchorJson(row.anchor);
  for (let occurrenceIndex = 0; occurrenceIndex <= maxOccurrenceIndex; occurrenceIndex += 1) {
    const digest = sha256Hex(
      `${row.srcType}\0${row.srcId}\0${row.relationKind}\0${normalizedTarget}\0${anchorJson}\0${occurrenceIndex}`,
    ).slice(0, 20);
    if (row.id === `${wikilinkPrefix}${digest}`) {
      return occurrenceIndex;
    }
  }
  return null;
}

function findServerDerivedWikilinkSlot(
  outgoingLinks: readonly EntityLinkRecord[],
  parsed: CreateEntityLinkInput,
  incomingEntityId: string,
): EntityLinkRecord | null {
  const incomingTarget = (parsed.dstUnresolvedKey ?? "").trim().toLowerCase();
  const incomingAnchorJson = buildCanonicalWikilinkAnchorJson(parsed.anchor);
  const matchingTargets: Array<{ readonly row: EntityLinkRecord; readonly occurrenceIndex: number }> = [];
  for (const row of outgoingLinks) {
    if (row.id === incomingEntityId) continue;
    const occurrenceIndex = findServerDerivedOccurrenceIndex(row, outgoingLinks.length);
    if (occurrenceIndex === null) continue;
    const rowTarget = (row.dstUnresolvedKey ?? "").trim().toLowerCase();
    const targetMatches =
      row.dstType === parsed.dstType &&
      ((incomingTarget !== "" && rowTarget === incomingTarget) ||
        (parsed.dstId !== undefined && parsed.dstId !== null && row.dstId === parsed.dstId));
    if (targetMatches) {
      matchingTargets.push({ row, occurrenceIndex });
    }
  }
  if (matchingTargets.length === 0) return null;
  // Prefer highest occurrenceIndex so unedited slot-0 links retain their deterministic ID.
  matchingTargets.sort((a, b) => b.occurrenceIndex - a.occurrenceIndex);
  if (incomingAnchorJson) {
    const exactAnchor = matchingTargets.find(
      ({ row }) => buildCanonicalWikilinkAnchorJson(row.anchor) === incomingAnchorJson,
    );
    if (exactAnchor) return exactAnchor.row;
  }
  return matchingTargets[0]?.row ?? null;
}

async function handleEntityLinkCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { relation: "entity_link"; action: "create" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create entity link");
  assertSyncDeterministicId(ID_PREFIXES.link, op.entityId, "entity_link.create");

  const existing = await deps.kernel.object.getLinkById(wsId, op.entityId);
  if (existing) {
    const spaces = await getAllWorkspaceSpaces(deps.kernel, wsId);
    if (
      !hasScopeAccess(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: existing.srcSpaceId },
        spaces,
      )
    ) {
      throw new InkadeError("CONFLICT", `Link ID "${op.entityId}" conflicts with existing entity`);
    }
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      entity: existing,
      mutated: false,
    };
  }

  const parsed = createEntityLinkInputSchema.parse(op.input);
  const { loaded: srcCtx, allSpaces: srcAllSpaces } = await authorizeTargetEntity(
    deps.kernel,
    principal,
    { entityType: parsed.srcType, entityId: parsed.srcId },
    "write",
    { unsupportedContext: "links" },
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: srcCtx.spaceId, tags: srcCtx.tags },
    srcAllSpaces,
  );
  const dstSpaceId = parsed.dstId
    ? (await authorizeTargetEntity(
      deps.kernel,
      principal,
        { entityType: parsed.dstType, entityId: parsed.dstId },
        "read",
        { unsupportedContext: "links" },
      )).loaded.spaceId
    : null;

  // Converge a server-derived wikilink row (created during document upsert) to the client's
  // authoritative `op.entityId` in place; never return `Redirected` for `entity_link`.
  const wikilinkPrefix = `${ID_PREFIXES.link}_w_`;
  if (
    parsed.relationKind === ENTITY_LINK_RELATION_KINDS.byKey.Wikilink &&
    op.entityId.startsWith(wikilinkPrefix)
  ) {
    const outgoing = await deps.kernel.object.listOutgoingLinks(wsId, parsed.srcType, parsed.srcId);
    const derivedSlot = findServerDerivedWikilinkSlot(outgoing, parsed, op.entityId);
    if (derivedSlot) {
      await deps.kernel.object.deleteLink(wsId, derivedSlot.id);
    }
  }

  const created = await deps.kernel.object.createLink(wsId, {
    ...parsed,
    id: op.entityId,
    srcSpaceId: srcCtx.spaceId,
    dstSpaceId,
  });
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

async function loadAuthorizedLinkForOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  linkId: Parameters<InkadeDbKernel["object"]["getLinkById"]>[1],
  action: ScopeAction,
) {
  const existing = await deps.kernel.object.getLinkById(principal.workspaceId, linkId);
  if (!existing) throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
  const notFoundMessage = `Entity link "${linkId}" not found`;
  let authorized: AuthorizedTarget;
  try {
    authorized = await authorizeTargetEntity(
      deps.kernel,
      principal,
      { entityType: existing.srcType, entityId: existing.srcId },
      "write",
      { unsupportedContext: "links" },
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, notFoundMessage);
  }
  assertVisibleThenScope(
    principal,
    action,
    { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: authorized.loaded.spaceId, tags: authorized.loaded.tags },
    authorized.allSpaces,
    notFoundMessage,
  );
  return existing;
}

async function handleEntityLinkUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { relation: "entity_link"; action: "update" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update entity link");
  const existing = await loadAuthorizedLinkForOp(deps, principal, op.entityId, "write");
  const parsed = updateEntityLinkInputSchema.parse({
    ...op.patch,
    ...(op.expectedVersion !== undefined && op.patch.expectedVersion === undefined
      ? { expectedVersion: op.expectedVersion }
      : {}),
  });
  let dstSpaceId: AuthorizedTarget["loaded"]["spaceId"] | null | undefined;
  if (parsed.dstId === null) {
    dstSpaceId = null;
  } else if (parsed.dstId !== undefined) {
    dstSpaceId = (await authorizeTargetEntity(
      deps.kernel,
      principal,
      { entityType: existing.dstType, entityId: parsed.dstId },
      "read",
      { unsupportedContext: "links" },
    )).loaded.spaceId;
  }

  const updated = await deps.kernel.object.updateLink(wsId, existing.id, {
    ...parsed,
    ...(dstSpaceId !== undefined ? { dstSpaceId } : {}),
  });
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

async function handleEntityLinkDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncCommentLinkOp, { relation: "entity_link"; action: "delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "delete entity link");
  const existing = await loadAuthorizedLinkForOp(deps, principal, op.entityId, "soft_delete");
  await deps.kernel.object.deleteLink(wsId, existing.id);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
}

export async function handleCommentLinkSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncCommentLinkOp,
  execCtx?: ExecutionContext,
): Promise<SyncOpHandledResult> {
  assertNoProtectedSyncFields(op);
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment) {
    if (op.action === "create") return handleEntityCommentCreate(deps, principal, op, execCtx);
    if (op.action === "update") return handleEntityCommentUpdate(deps, principal, op);
    return handleEntityCommentDelete(deps, principal, op);
  }
  if (op.action === "create") return handleEntityLinkCreate(deps, principal, op);
  if (op.action === "update") return handleEntityLinkUpdate(deps, principal, op);
  return handleEntityLinkDelete(deps, principal, op);
}
