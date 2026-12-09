import {
  evaluateScopeAccess,
  InkadeError,
  resolveAllowedSpaceIds,
  type CreateMirrorNodeInput,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type SpaceId,
} from "@inkade/core";
import type { WorkspaceOutlineNodeMatch } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import {
  captureOutlineRevisionAuditOp,
  getActiveOutlineDocOrThrow,
  type OutlineServiceDeps,
} from "./types.ts";

export async function listNodesOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<readonly OutlineNode[]> {
  const doc = await getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId);
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  assertScope(
    principal.scope,
    "read",
    { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
    allSpaces,
  );
  return deps.repos.outlineRepo.listOutlineNodes(documentId);
}

export async function createNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  input: CreateOutlineNodeInput,
  ctx?: ExecutionContext,
): Promise<OutlineNode> {
  const doc = await getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, input.documentId);
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  try {
    assertScope(
      principal.scope,
      "append",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${input.documentId}" not found`);
  }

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
      assertScope(
        principal.scope,
        "read",
        { spaceId: sourceDoc.spaceId, kind: sourceDoc.kind, tags: sourceDoc.tags },
        allSpaces,
      );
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
    };
  }

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const authorType = principal.kind === "token" ? "agent" : (effectiveInput.authorType ?? "human");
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
    `Created outline node in "${doc.title}"`,
    "outline.node.create",
    ctx,
  );

  publishDocumentEntityChanged(deps.sseHub, principal, doc, {
    entity: "outline",
    action: "created",
    entityId: created.id,
    relatedDocumentId: doc.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, doc.id);

  // Skip upstream mirror sync when a newly attached mirror inherited canonical content.
  if (created.mirrorOfNodeId && effectiveInput.contentMarkdown === input.contentMarkdown) {
    await syncMirrorClusterOp(deps, principal, created);
  }

  await deps.wakeService?.claimUnownedForDocumentWrite(principal, doc.id, ctx?.bridgeContext);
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
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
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
  assertScope(
    principal.scope,
    "read",
    { spaceId: sourceDoc.spaceId, kind: sourceDoc.kind, tags: sourceDoc.tags },
    allSpaces,
  );

  const targetDoc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    input.targetDocumentId,
  );
  if (targetDoc.kind !== "outline") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Target document "${targetDoc.title}" must have kind "outline" to host a mirror node`,
    );
  }
  assertScope(
    principal.scope,
    "append",
    { spaceId: targetDoc.spaceId, kind: targetDoc.kind, tags: targetDoc.tags },
    allSpaces,
  );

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
      priority: canonical.node.priority ?? null,
      scheduledDate: canonical.node.scheduledDate ?? null,
      scheduledSlot: canonical.node.scheduledSlot ?? null,
      scheduledStartMin: canonical.node.scheduledStartMin ?? null,
      dueDate: canonical.node.dueDate ?? null,
      durationMin: canonical.node.durationMin ?? null,
      recurrenceRule: canonical.node.recurrenceRule ?? null,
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
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const scopedSpaceIds = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const allowedSpaceIdList =
    scopedSpaceIds === "*" ? undefined : ([...scopedSpaceIds] as readonly SpaceId[]);
  const rawMatches = await deps.repos.outlineRepo.searchOutlineNodes(
    principal.workspaceId,
    query,
    {
      ...(allowedSpaceIdList ? { spaceIds: allowedSpaceIdList } : {}),
      ...(principal.scope.allowedKinds !== undefined
        ? { allowedKinds: principal.scope.allowedKinds }
        : {}),
      // Preserve an explicit empty `tagAllowlist` (deny-all) instead of dropping it into `undefined`.
      ...(principal.scope.tagAllowlist !== undefined
        ? { tagAllowlist: principal.scope.tagAllowlist }
        : {}),
      limit: Math.min(Math.max(limit * 2, 10), 100),
    },
  );

  const docCache = new Map<DocumentId, DocumentRecord | null>();
  const allowed: WorkspaceOutlineNodeMatch[] = [];
  for (const match of rawMatches) {
    let doc = docCache.get(match.documentId);
    if (doc === undefined) {
      doc = await deps.repos.documentRepo.getDocumentById(principal.workspaceId, match.documentId);
      docCache.set(match.documentId, doc);
    }
    if (!doc || doc.trashedAt !== null) continue;
    const perm = evaluateScopeAccess(
      principal.scope,
      "read",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );
    if (!perm.allowed) continue;
    allowed.push(match);
    if (allowed.length >= limit) break;
  }
  return allowed;
}
