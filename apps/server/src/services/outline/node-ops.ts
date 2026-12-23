import {
  AUDIT_PRINCIPAL_KINDS,
  computeBoundCursorScopeHash,
  DOCUMENT_KINDS,
  type CreateMirrorNodeInput,
  type CreateOutlineNodeInput,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertOutlineNodeLimits } from "@inkade/core/validators";
import type { WorkspaceOutlineNodeMatch } from "@inkade/db";
import type { PaginatedWorkspaceOutlineNodeMatches } from "./types.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  resolvePrincipalActorKey,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "../inline-blob-refs.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import {
  assertIsOutlineDocument,
  assertMergedOutlineDocumentLimits,
  assertOutlineDocScope,
  assertOutlineInlineTagsAllowed,
  assertReadableEmbeddedEntity,
  captureOutlineRevisionAuditOp,
  flushPendingOutlineEvents,
  getActiveOutlineDocOrThrow,
  type OutlineServiceDeps,
  type PendingOutlineEvent,
} from "./types.ts";

export async function listNodesOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<readonly OutlineNode[]> {
  const doc = await getActiveOutlineDocOrThrow(
    deps.kernel,
    principal.workspaceId,
    documentId,
  );
  const allSpaces = await getAllWorkspaceSpaces(
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );
  assertOutlineDocScope(principal, "read", doc, allSpaces);
  assertIsOutlineDocument(doc);
  return deps.kernel.proseTree.listOutlineNodes(documentId);
}

export async function createNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  input: CreateOutlineNodeInput,
  ctx?: ExecutionContext,
): Promise<OutlineNode> {
  const doc = await getActiveOutlineDocOrThrow(
    deps.kernel,
    principal.workspaceId,
    input.documentId,
  );
  const allSpaces = await getAllWorkspaceSpaces(
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );
  try {
    assertOutlineDocScope(principal, "append", doc, allSpaces);
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${input.documentId}" not found`);
  }
  assertIsOutlineDocument(doc);

  await assertReadableEmbeddedEntity(deps.kernel, principal, input.embeddedEntity);

  let effectiveInput = input;
  if (input.mirrorOfNodeId) {
    const canonical = await resolveCanonicalMirrorSource(
      deps.kernel,
      principal.workspaceId,
      input.mirrorOfNodeId,
    );
    const sourceDoc = await deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      canonical.documentId,
    );
    if (sourceDoc) {
      assertOutlineDocScope(principal, "read", sourceDoc, allSpaces);
      assertIsOutlineDocument(sourceDoc);
    }
    effectiveInput = {
      ...input,
      mirrorOfNodeId: canonical.node.id,
      contentMarkdown:
        input.contentMarkdown.trim().length > 0
          ? input.contentMarkdown
          : canonical.node.contentMarkdown,
      noteMarkdown: input.noteMarkdown ?? canonical.node.noteMarkdown,
      checked: input.checked !== undefined ? input.checked : canonical.node.checked,
      embeddedEntity:
        input.embeddedEntity !== undefined
          ? input.embeddedEntity
          : (canonical.node.embeddedEntity ?? null),
    };
  }

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  assertOutlineNodeLimits({
    contentMarkdown: effectiveInput.contentMarkdown,
    noteMarkdown: effectiveInput.noteMarkdown,
  });
  assertOutlineInlineTagsAllowed(principal, "append", doc, allSpaces, [
    effectiveInput.contentMarkdown,
    effectiveInput.noteMarkdown,
  ]);
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    const existingNodes = await deps.kernel.proseTree.listOutlineNodes(doc.id);
    assertMergedOutlineDocumentLimits(doc, [
      ...existingNodes
        .filter((node) => node.deletedAt === null)
        .map((node) => ({
          contentMarkdown: node.contentMarkdown,
          noteMarkdown: node.noteMarkdown,
        })),
      {
        contentMarkdown: effectiveInput.contentMarkdown,
        noteMarkdown: effectiveInput.noteMarkdown,
      },
    ]);
  }
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    [effectiveInput.contentMarkdown, effectiveInput.noteMarkdown ?? ""],
    allSpaces,
  );
  const authorType =
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? "agent" : (effectiveInput.authorType ?? "human");
  // Collected inside the write transaction, emitted only once it commits.
  const pendingEvents: PendingOutlineEvent[] = [];
  const created = await deps.kernel.tx.runInTx(async () => {
    const preDoc = await getActiveOutlineDocOrThrow(
      deps.kernel,
      principal.workspaceId,
      doc.id,
    );
    const node = await deps.kernel.proseTree.createOutlineNode(
      principal.workspaceId,
      {
        ...effectiveInput,
        authorType,
        authorId: effectiveInput.authorId ?? principal.actorId,
      },
      {
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      objectId: node.id,
      prepared,
      spaceId: preDoc.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    pendingEvents.push({ doc: preDoc, entity: CORE_ENTITY_TYPES.byKey.OutlineNode, action: "created", entityId: node.id });
    if (node.mirrorOfNodeId && effectiveInput.contentMarkdown === input.contentMarkdown) {
      await syncMirrorClusterOp(deps, principal, node, pendingEvents, undefined, ctx);
    }
    await captureOutlineRevisionAuditOp(
      deps,
      principal,
      preDoc,
      preDoc.version,
      `Append outline node ${node.id} in "${preDoc.title}"`,
      "outline.append",
      ctx,
    );
    return node;
  });

  flushPendingOutlineEvents(deps, principal, pendingEvents, ctx);

  await deps.onOutlineWriteWake?.(principal, doc, ctx);
  return created;
}

export async function createMirrorNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  sourceNodeId: OutlineNodeId,
  input: CreateMirrorNodeInput,
  ctx?: ExecutionContext,
): Promise<{
  readonly node: OutlineNode;
  readonly canonicalSourceNodeId: OutlineNodeId;
  readonly sourceDocumentId: DocumentId;
}> {
  const allSpaces = await getAllWorkspaceSpaces(
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );
  const canonical = await resolveCanonicalMirrorSource(
    deps.kernel,
    principal.workspaceId,
    sourceNodeId,
  );
  const sourceDoc = await getActiveOutlineDocOrThrow(
    deps.kernel,
    principal.workspaceId,
    canonical.documentId,
  );
  assertOutlineDocScope(principal, "read", sourceDoc, allSpaces);
  assertIsOutlineDocument(sourceDoc);

  const targetDoc = await getActiveOutlineDocOrThrow(
    deps.kernel,
    principal.workspaceId,
    input.targetDocumentId,
  );
  assertOutlineDocScope(principal, "append", targetDoc, allSpaces);
  assertIsOutlineDocument(targetDoc);

  const created = await createNodeOp(
    deps,
    principal,
    {
      documentId: targetDoc.id,
      parentNodeId: input.parentNodeId ?? null,
      afterNodeId: input.afterNodeId ?? undefined,
      beforeNodeId: input.beforeNodeId ?? undefined,
      contentMarkdown: canonical.node.contentMarkdown,
      noteMarkdown: canonical.node.noteMarkdown,
      checked: canonical.node.checked,
      mirrorOfNodeId: canonical.node.id,
      embeddedEntity: canonical.node.embeddedEntity ?? null,
    },
    ctx,
  );

  return {
    node: created,
    canonicalSourceNodeId: canonical.node.id,
    sourceDocumentId: canonical.documentId,
  };
}

export async function searchWorkspaceNodesOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  query: string,
  limit = 20,
): Promise<readonly WorkspaceOutlineNodeMatch[]> {
  const page = await searchWorkspaceNodesPageOp(deps, principal, query, { limit });
  return page.matches;
}

export async function searchWorkspaceNodesPageOp(
  deps: Pick<OutlineServiceDeps, "kernel">,
  principal: Principal,
  query: string,
  options?: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
): Promise<PaginatedWorkspaceOutlineNodeMatches> {
  const allSpaces = await getAllWorkspaceSpaces(
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "outline_node");
  const scopeHash = computeBoundCursorScopeHash({
    workspaceId: principal.workspaceId,
    spaceIds: pushdown.filter.spaceIds,
    allowedEntityTypes: pushdown.filter.allowedEntityTypes,
    tagAllowlist: pushdown.filter.tagAllowlist,
    allowedTrustTiers: pushdown.filter.allowedTrustTiers,
    includeSystem: pushdown.filter.includeSystem,
  });
  if (pushdown.isEmpty && options?.cursor === undefined) {
    return { matches: [], hasMore: false, nextCursor: null };
  }
  return deps.kernel.proseTree.searchOutlineNodesPage(principal.workspaceId, query, {
    spaceIds: pushdown.filter.spaceIds,
    allowedEntityTypes: pushdown.filter.allowedEntityTypes,
    tagAllowlist: pushdown.filter.tagAllowlist,
    includeSystem: pushdown.filter.includeSystem,
    allowedTrustTiers: pushdown.filter.allowedTrustTiers,
    scopeHash,
    limit: options?.limit,
    cursor: options?.cursor,
  });
}
