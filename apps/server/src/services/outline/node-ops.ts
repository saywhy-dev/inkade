import type {
  CreateMirrorNodeInput,
  CreateOutlineNodeInput,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { WorkspaceOutlineNodeMatch } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import {
  assertOutlineDocScope,
  assertReadableEmbeddedEntity,
  captureOutlineRevisionAuditOp,
  getActiveOutlineDocOrThrow,
  publishOutlineChanged,
  type OutlineServiceDeps,
} from "./types.ts";

export async function listNodesOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<readonly OutlineNode[]> {
  const doc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    documentId,
  );
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  assertOutlineDocScope(principal, "read", doc, allSpaces);
  return deps.repos.outlineRepo.listOutlineNodes(documentId);
}

export async function createNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  input: CreateOutlineNodeInput,
  ctx?: ExecutionContext,
): Promise<OutlineNode> {
  const doc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    input.documentId,
  );
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  try {
    assertOutlineDocScope(principal, "append", doc, allSpaces);
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${input.documentId}" not found`);
  }

  await assertReadableEmbeddedEntity(deps.repos, principal, input.embeddedEntity);

  let effectiveInput = input;
  if (input.mirrorOfNodeId) {
    const canonical = await resolveCanonicalMirrorSource(
      deps.repos,
      principal.workspaceId,
      input.mirrorOfNodeId,
    );
    const sourceDoc = await deps.repos.documentRepo.getDocumentById(
      principal.workspaceId,
      canonical.documentId,
    );
    if (sourceDoc) {
      assertOutlineDocScope(principal, "read", sourceDoc, allSpaces);
    }
    effectiveInput = {
      ...input,
      mirrorOfNodeId: canonical.node.id,
      contentMarkdown:
        input.contentMarkdown.trim().length > 0
          ? input.contentMarkdown
          : canonical.node.contentMarkdown,
      noteMarkdown:
        input.noteMarkdown !== undefined ? input.noteMarkdown : canonical.node.noteMarkdown,
      checked: input.checked !== undefined ? input.checked : canonical.node.checked,
      embeddedEntity:
        input.embeddedEntity !== undefined
          ? input.embeddedEntity
          : (canonical.node.embeddedEntity ?? null),
    };
  }

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const authorType =
    principal.kind === "token" ? "agent" : (effectiveInput.authorType ?? "human");
  const created = await deps.repos.outlineRepo.createOutlineNode(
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

  await captureOutlineRevisionAuditOp(
    deps,
    principal,
    doc,
    doc.version,
    `Append outline node ${created.id} in "${doc.title}"`,
    "outline.append",
    ctx,
  );

  publishOutlineChanged(deps.sseHub, principal, doc, {
    entity: "outline_node",
    action: "created",
    entityId: created.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, doc.id);

  if (created.mirrorOfNodeId && effectiveInput.contentMarkdown === input.contentMarkdown) {
    await syncMirrorClusterOp(deps, principal, created);
  }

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
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  const canonical = await resolveCanonicalMirrorSource(
    deps.repos,
    principal.workspaceId,
    sourceNodeId,
  );
  const sourceDoc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    canonical.documentId,
  );
  assertOutlineDocScope(principal, "read", sourceDoc, allSpaces);

  const targetDoc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    input.targetDocumentId,
  );
  assertOutlineDocScope(principal, "append", targetDoc, allSpaces);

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
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "outline_node");
  if (pushdown.isEmpty) {
    return [];
  }
  const rawMatches = await deps.repos.outlineRepo.searchOutlineNodes(
    principal.workspaceId,
    query,
    {
      spaceIds: pushdown.filter.spaceIds,
      allowedEntityTypes: pushdown.filter.allowedEntityTypes,
      tagAllowlist: pushdown.filter.tagAllowlist,
      includeSystem: pushdown.filter.includeSystem,
      limit,
    },
  );
  return rawMatches;
}
