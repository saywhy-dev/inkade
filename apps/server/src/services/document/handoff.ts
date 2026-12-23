import {
  buildCaptureSourceMeta,
  DOCUMENT_HANDOFF_ACTIONS,
  DOCUMENT_KINDS,
  extractCaptureSourceMeta,
  InkadeError,
  resolveAllowedSpaceIds,
  resolveDocumentDisplayTitle,
  TOKEN_PERMISSIONS,
  type DocumentId,
  type DocumentRecord,
  type EntityLinkRecord,
  type EntityLinkRelationKind,
  type HandoffDocumentInput,
  type HandoffDocumentResponse,
  type OpenEntityType,
  type OutlineNode,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type UpdateDocumentInput,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_RELATION_KINDS,
} from "@inkade/core";
import { handoffDocumentBodySchema } from "@inkade/core/validators";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  prepareDocumentUpdateWrite,
  type PreparedDocumentUpdate,
} from "../../application/pre-write-guards.ts";
import type { Principal } from "../../types.ts";
import { prepareInlineBlobRefs, type PreparedInlineBlobRefs } from "../inline-blob-refs.ts";
import {
  assertScope,
  hasScopeAccess,
  loadAuthorizedActiveDocument,
  loadAuthorizedDocument,
  loadAuthorizedProject,
} from "../scope-guard.ts";
import { createDocumentInternalOp } from "./create.ts";
import { trashDocumentOp } from "./lifecycle.ts";
import { createNodeOp } from "../outline/node-ops.ts";
import { type DocumentServiceDeps } from "./types.ts";
import { updateDocumentOp } from "./update.ts";

function assertTargetSpaceForHandoff(
  principal: Principal,
  targetSpaceId: SpaceId,
  allSpaces: readonly Space[],
): void {
  const space = allSpaces.find((candidate) => candidate.id === targetSpaceId);
  const allowedSpaceIds = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const visible = allowedSpaceIds === "*" || allowedSpaceIds.has(targetSpaceId);
  if (!space || !visible) {
    throw new InkadeError("NOT_FOUND", `Space "${targetSpaceId}" not found`);
  }
  if (principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Write && principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot perform "write"`,
    );
  }
  if (space.archivedAt !== null) {
    throw new InkadeError("CONFLICT", `Target space "${targetSpaceId}" is archived`);
  }
}

async function createIdempotentEntityLink(params: {
  readonly deps: DocumentServiceDeps;
  readonly principal: Principal;
  readonly allSpaces: readonly Space[];
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: SpaceId;
  readonly dstType: OpenEntityType;
  readonly dstId: string;
  readonly dstSpaceId: SpaceId;
  readonly relationKind: EntityLinkRelationKind;
}): Promise<EntityLinkRecord> {
  assertScope(
    params.principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: params.srcSpaceId },
    params.allSpaces,
  );
  const outgoing = await params.deps.kernel.object.listOutgoingLinks(
    params.principal.workspaceId,
    params.srcType,
    params.srcId,
  );
  const existing = outgoing.find(
    (link) =>
      link.dstType === params.dstType &&
      link.dstId === params.dstId &&
      link.relationKind === params.relationKind,
  );
  if (existing) return existing;

  return params.deps.kernel.object.createLink(params.principal.workspaceId, {
    srcType: params.srcType,
    srcId: params.srcId,
    srcSpaceId: params.srcSpaceId,
    dstType: params.dstType,
    dstId: params.dstId,
    dstSpaceId: params.dstSpaceId,
    relationKind: params.relationKind,
  });
}

function buildOutlineMarkdownFromNodes(nodes: readonly OutlineNode[]): string {
  const childrenByParent = new Map<string, OutlineNode[]>();
  for (const node of nodes) {
    const key = node.parentNodeId ?? "__root__";
    const bucket = childrenByParent.get(key) ?? [];
    bucket.push(node);
    childrenByParent.set(key, bucket);
  }
  const lines: string[] = [];
  const walk = (parentKey: string, depth: number): void => {
    const items = childrenByParent.get(parentKey) ?? [];
    for (const item of items) {
      const indent = "  ".repeat(depth);
      const line = item.contentMarkdown.trim();
      if (line.length > 0) lines.push(`${indent}- ${line}`);
      walk(item.id, depth + 1);
    }
  };
  walk("__root__", 0);
  return lines.join("\n");
}

function buildHandoffOutlineNodeContent(
  explicitTitle: string | undefined,
  sourceDoc: DocumentRecord,
): string {
  const heading = explicitTitle?.trim() || resolveDocumentDisplayTitle(sourceDoc);
  const originUrl = sourceDoc.sourceUrl?.trim();
  if (originUrl) {
    return `${heading} — [[doc:${sourceDoc.id}]] ([source](${originUrl}))`;
  }
  return `${heading} — [[doc:${sourceDoc.id}]]`;
}

function buildHandoffOutlineNodeNote(sourceDoc: DocumentRecord): string | undefined {
  const excerpt = sourceDoc.excerpt.trim() || sourceDoc.contentText.trim();
  if (excerpt.length === 0) return undefined;
  return excerpt.length > 800 ? `${excerpt.slice(0, 797)}...` : excerpt;
}

function buildPreservedCaptureSourceMeta(
  sourceDoc: DocumentRecord,
): Record<string, unknown> | null {
  const captureMeta = extractCaptureSourceMeta(sourceDoc.sourceMeta, sourceDoc.sourceUrl);
  const baseMeta: Record<string, unknown> = {
    ...(sourceDoc.sourceMeta ?? {}),
    handoffFromDocumentId: sourceDoc.id,
  };
  if (captureMeta) {
    return buildCaptureSourceMeta(captureMeta, baseMeta);
  }
  return baseMeta;
}

async function resolveTargetProject(params: {
  readonly deps: DocumentServiceDeps;
  readonly principal: Principal;
  readonly input: HandoffDocumentInput;
  readonly allSpaces: readonly Space[];
  readonly linkSourceSpaceId: SpaceId;
}): Promise<ProjectRecord | null> {
  if (!params.input.targetProjectId) return null;
  const { project } = await loadAuthorizedProject(
    params.deps.kernel,
    params.principal,
    params.input.targetProjectId,
    "read",
    { allSpaces: params.allSpaces },
  );
  if (project.archivedAt !== null) {
    throw new InkadeError("CONFLICT", `Project "${project.id}" is archived`);
  }
  assertScope(
    params.principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: params.linkSourceSpaceId },
    params.allSpaces,
  );
  return project;
}

interface PreparedHandoffSourceUpdate {
  readonly patch: UpdateDocumentInput;
  readonly guard: PreparedDocumentUpdate;
  readonly inlineBlobs: PreparedInlineBlobRefs;
}

function buildHandoffSourceUpdatePatch(
  sourceDoc: DocumentRecord,
  input: HandoffDocumentInput,
): UpdateDocumentInput | undefined {
  if (input.action === DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget) {
    const nextTags =
      input.tags !== undefined ? [...new Set([...sourceDoc.tags, ...input.tags])] : undefined;
    const needsSpaceMove =
      input.targetSpaceId !== undefined && input.targetSpaceId !== sourceDoc.spaceId;
    const needsArchive = input.markArchived !== false && !sourceDoc.triage?.archived;
    if (!needsSpaceMove && !needsArchive && nextTags === undefined) return undefined;
    return {
      ...(needsSpaceMove ? { spaceId: input.targetSpaceId } : {}),
      ...(needsArchive ? { triage: { archived: true } } : {}),
      ...(nextTags !== undefined ? { tags: nextTags } : {}),
      changeSummary: "Handed off captured document",
    };
  }
  if (input.action === DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle) {
    if (input.trashSource === false && input.markArchived !== false && !sourceDoc.triage?.archived) {
      return {
        triage: { archived: true },
        changeSummary: "Archived captured item after conversion",
      };
    }
    return undefined;
  }
  const nextTags =
    input.tags !== undefined ? [...new Set([...sourceDoc.tags, ...input.tags])] : undefined;
  const needsArchive = input.markArchived !== false && !sourceDoc.triage?.archived;
  if (!needsArchive && nextTags === undefined) return undefined;
  return {
    ...(needsArchive ? { triage: { archived: true } } : {}),
    ...(nextTags !== undefined ? { tags: nextTags } : {}),
    changeSummary: "Archived captured item after outline handoff",
  };
}

async function reverifyHandoffSourceInTx(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  expectedVersion: number,
): Promise<{ readonly doc: DocumentRecord; readonly allSpaces: readonly Space[] }> {
  const { doc, allSpaces } = await loadAuthorizedDocument(
    deps.kernel,
    principal,
    documentId,
    "write",
    { allowTrashed: true, excludeSystemInternal: true },
  );
  if (doc.trashedAt !== null || doc.version !== expectedVersion) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" changed concurrently during handoff (expected v${expectedVersion}, actual v${doc.version})`,
      { expectedVersion, currentVersion: doc.version },
    );
  }
  return { doc, allSpaces };
}

async function handoffMoveToTarget(params: {
  readonly deps: DocumentServiceDeps;
  readonly principal: Principal;
  readonly sourceDoc: DocumentRecord;
  readonly preparedUpdate?: PreparedHandoffSourceUpdate | undefined;
  readonly allSpaces: readonly Space[];
  readonly project: ProjectRecord | null;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<HandoffDocumentResponse> {
  const { deps, principal, sourceDoc, preparedUpdate, allSpaces, project, ctx } = params;
  const updatedSource = preparedUpdate
    ? await updateDocumentOp(
        deps,
        principal,
        sourceDoc.id,
        preparedUpdate.patch,
        preparedUpdate.guard,
        ctx,
        preparedUpdate.inlineBlobs,
      )
    : sourceDoc;

  const projectLink = project
    ? await createIdempotentEntityLink({
        deps,
        principal,
        allSpaces,
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: updatedSource.id,
        srcSpaceId: updatedSource.spaceId,
        dstType: CORE_ENTITY_TYPES.byKey.Project,
        dstId: project.id,
        dstSpaceId: project.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
      })
    : null;

  return {
    action: DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget,
    sourceDocument: updatedSource,
    targetDocument: null,
    createdNode: null,
    projectLink,
    sourceLink: null,
  };
}

async function handoffConvertToArticle(params: {
  readonly deps: DocumentServiceDeps;
  readonly principal: Principal;
  readonly sourceDoc: DocumentRecord;
  readonly input: HandoffDocumentInput;
  readonly preparedUpdate?: PreparedHandoffSourceUpdate | undefined;
  readonly allSpaces: readonly Space[];
  readonly project: ProjectRecord | null;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<HandoffDocumentResponse> {
  const { deps, principal, sourceDoc, input, preparedUpdate, allSpaces, project, ctx } = params;
  const targetSpaceId = input.targetSpaceId ?? sourceDoc.spaceId;
  let articleBody = sourceDoc.contentMarkdown;
  if (sourceDoc.kind === DOCUMENT_KINDS.byKey.Outline && articleBody.trim().length === 0) {
    const outlineNodes = await deps.kernel.proseTree.listOutlineNodes(sourceDoc.id);
    articleBody = buildOutlineMarkdownFromNodes(outlineNodes);
  }
  const tags = [
    ...new Set([...sourceDoc.tags, ...(input.tags ?? [])]),
  ];
  const article = await createDocumentInternalOp(
    deps,
    principal,
    {
      spaceId: targetSpaceId,
      kind: DOCUMENT_KINDS.byKey.Article,
      title: input.title?.trim() || resolveDocumentDisplayTitle(sourceDoc),
      contentMarkdown: articleBody,
      tags,
      ...(sourceDoc.sourceUrl !== null ? { sourceUrl: sourceDoc.sourceUrl } : {}),
      sourceMeta: buildPreservedCaptureSourceMeta(sourceDoc),
      pinned: false,
    },
    { changeSummary: "Converted captured inbox item into article" },
    ctx,
  );

  const canCreateDerivedLink = hasScopeAccess(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: article.spaceId },
    allSpaces,
  );
  const sourceLink = canCreateDerivedLink
    ? await createIdempotentEntityLink({
        deps,
        principal,
        allSpaces,
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: article.id,
        srcSpaceId: article.spaceId,
        dstType: CORE_ENTITY_TYPES.byKey.Document,
        dstId: sourceDoc.id,
        dstSpaceId: sourceDoc.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.DerivedFrom,
      })
    : null;

  const projectLink = project
    ? await createIdempotentEntityLink({
        deps,
        principal,
        allSpaces,
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: article.id,
        srcSpaceId: article.spaceId,
        dstType: CORE_ENTITY_TYPES.byKey.Project,
        dstId: project.id,
        dstSpaceId: project.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
      })
    : null;

  let finalSource = sourceDoc;
  if (input.trashSource !== false) {
    finalSource = await trashDocumentOp(deps, principal, sourceDoc.id, ctx);
  } else if (preparedUpdate) {
    finalSource = await updateDocumentOp(
      deps,
      principal,
      sourceDoc.id,
      preparedUpdate.patch,
      preparedUpdate.guard,
      ctx,
      preparedUpdate.inlineBlobs,
    );
  }

  return {
    action: DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle,
    sourceDocument: finalSource,
    targetDocument: article,
    createdNode: null,
    projectLink,
    sourceLink,
  };
}

async function handoffAppendToOutline(params: {
  readonly deps: DocumentServiceDeps;
  readonly principal: Principal;
  readonly sourceDoc: DocumentRecord;
  readonly input: HandoffDocumentInput;
  readonly preparedUpdate?: PreparedHandoffSourceUpdate | undefined;
  readonly allSpaces: readonly Space[];
  readonly project: ProjectRecord | null;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<HandoffDocumentResponse> {
  const { deps, principal, sourceDoc, input, preparedUpdate, allSpaces, project, ctx } = params;
  const targetOutlineId = input.targetOutlineDocumentId;
  if (!targetOutlineId) {
    throw new InkadeError("VALIDATION_ERROR", "targetOutlineDocumentId is required");
  }
  if (targetOutlineId === sourceDoc.id) {
    throw new InkadeError("VALIDATION_ERROR", "Cannot hand off a document into itself");
  }
  const { doc: targetOutline } = await loadAuthorizedActiveDocument(
    deps.kernel,
    principal,
    targetOutlineId,
    "append",
    { allSpaces, excludeSystemInternal: true },
  );
  if (targetOutline.kind !== DOCUMENT_KINDS.byKey.Outline) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Target document "${targetOutlineId}" must have kind "outline"`,
    );
  }
  const parentNodeId = input.parentNodeId ?? null;
  if (parentNodeId !== null) {
    const parentNode = await deps.kernel.proseTree.getOutlineNodeById(
      targetOutline.id,
      parentNodeId,
    );
    if (!parentNode || parentNode.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Outline node "${parentNodeId}" not found`);
    }
  }

  const contentMarkdown = buildHandoffOutlineNodeContent(input.title, sourceDoc);
  const noteMarkdown = buildHandoffOutlineNodeNote(sourceDoc);
  const wakeService = deps.wakeService;
  const createOutlineNode =
    deps.createOutlineNode ??
    ((opPrincipal, opInput, opCtx) =>
      createNodeOp(
        {
          kernel: deps.kernel,
          sseHub: deps.sseHub,
          onDocumentChanged: deps.onDocumentChanged,
          auditService: deps.auditService,
          ...(wakeService
            ? {
                onOutlineWriteWake: async (wakePrincipal, wakeDoc, wakeCtx) => {
                  await wakeService.claimUnownedForDocumentWrite(wakePrincipal, wakeDoc.id, wakeCtx);
                },
              }
            : {}),
        },
        opPrincipal,
        opInput,
        opCtx,
      ));
  const createdNode = await createOutlineNode(
    principal,
    {
      documentId: targetOutline.id,
      parentNodeId,
      contentMarkdown,
      ...(noteMarkdown !== undefined ? { noteMarkdown } : {}),
      authorType: principal.actorType,
      authorId: principal.actorId,
    },
    ctx,
  );

  const finalSource = preparedUpdate
    ? await updateDocumentOp(
        deps,
        principal,
        sourceDoc.id,
        preparedUpdate.patch,
        preparedUpdate.guard,
        ctx,
        preparedUpdate.inlineBlobs,
      )
    : sourceDoc;

  const canLinkNode = hasScopeAccess(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: finalSource.spaceId },
    allSpaces,
  );
  const sourceLink = canLinkNode
    ? await createIdempotentEntityLink({
        deps,
        principal,
        allSpaces,
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: finalSource.id,
        srcSpaceId: finalSource.spaceId,
        dstType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        dstId: createdNode.id,
        dstSpaceId: targetOutline.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
      })
    : null;

  const projectLink = project
    ? await createIdempotentEntityLink({
        deps,
        principal,
        allSpaces,
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: finalSource.id,
        srcSpaceId: finalSource.spaceId,
        dstType: CORE_ENTITY_TYPES.byKey.Project,
        dstId: project.id,
        dstSpaceId: project.spaceId,
        relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
      })
    : null;

  const refreshedOutline =
    (await deps.kernel.proseTree.getDocumentById(principal.workspaceId, targetOutline.id)) ??
    targetOutline;

  return {
    action: DOCUMENT_HANDOFF_ACTIONS.byKey.AppendToOutline,
    sourceDocument: finalSource,
    targetDocument: refreshedOutline,
    createdNode,
    projectLink,
    sourceLink,
  };
}

/**
 * Atomically hands off a captured inbox document into a target space/project, converts it into
 * a first-class article, or appends a structured reference node to a target outline document.
 */
export async function handoffDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  rawInput: HandoffDocumentInput,
  ctx?: ExecutionContext,
): Promise<HandoffDocumentResponse> {
  const input = handoffDocumentBodySchema.parse(rawInput);
  // Lock-free prepare phase (R2-A §3.2): authorize, validate target space, mint the branded
  // PreparedDocumentUpdate guard, and prepare inline blob refs outside the write lock.
  const { doc: initialSourceDoc, allSpaces: initialSpaces } = await loadAuthorizedActiveDocument(
    deps.kernel,
    principal,
    documentId,
    "write",
    { excludeSystemInternal: true },
  );
  if (input.expectedVersion !== undefined && initialSourceDoc.version !== input.expectedVersion) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" version mismatch (expected ${input.expectedVersion}, actual ${initialSourceDoc.version})`,
      { expectedVersion: input.expectedVersion, currentVersion: initialSourceDoc.version },
    );
  }
  if (input.targetSpaceId !== undefined) {
    assertTargetSpaceForHandoff(principal, input.targetSpaceId, initialSpaces);
  }
  const sourceUpdatePatch = buildHandoffSourceUpdatePatch(initialSourceDoc, input);
  let preparedSourceUpdate: PreparedHandoffSourceUpdate | undefined;
  if (sourceUpdatePatch !== undefined) {
    const [guard, inlineBlobs] = await Promise.all([
      prepareDocumentUpdateWrite(
        deps.kernel,
        principal,
        initialSourceDoc,
        sourceUpdatePatch,
        initialSpaces,
      ),
      prepareInlineBlobRefs(
        deps.kernel,
        principal,
        [sourceUpdatePatch.contentMarkdown ?? initialSourceDoc.contentMarkdown],
        initialSpaces,
        [],
        [initialSourceDoc.contentMarkdown],
      ),
    ]);
    preparedSourceUpdate = { patch: sourceUpdatePatch, guard, inlineBlobs };
  }
  const expectedSourceVersion = preparedSourceUpdate?.guard.expectedVersion ?? initialSourceDoc.version;

  return deps.kernel.tx.runInTx(async () => {
    // Re-verify version, trash state, and scope inside the transaction to prevent TOCTOU races
    // between lock-free prepare and create+update+links mutations.
    const { doc: sourceDoc, allSpaces } = await reverifyHandoffSourceInTx(
      deps,
      principal,
      documentId,
      expectedSourceVersion,
    );
    if (input.targetSpaceId !== undefined) {
      assertTargetSpaceForHandoff(principal, input.targetSpaceId, allSpaces);
    }

    // append_to_outline never moves the source document, so the entity_link write is anchored to
    // the source document's existing space. Only move/convert anchor links in the target space.
    const linkSourceSpaceId =
      input.action === DOCUMENT_HANDOFF_ACTIONS.byKey.AppendToOutline
        ? sourceDoc.spaceId
        : (input.targetSpaceId ?? sourceDoc.spaceId);
    const project = await resolveTargetProject({
      deps,
      principal,
      input,
      allSpaces,
      linkSourceSpaceId,
    });

    if (input.action === DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget) {
      return handoffMoveToTarget({
        deps,
        principal,
        sourceDoc,
        preparedUpdate: preparedSourceUpdate,
        allSpaces,
        project,
        ctx,
      });
    }
    if (input.action === DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle) {
      return handoffConvertToArticle({
        deps,
        principal,
        sourceDoc,
        input,
        preparedUpdate: preparedSourceUpdate,
        allSpaces,
        project,
        ctx,
      });
    }
    return handoffAppendToOutline({
      deps,
      principal,
      sourceDoc,
      input,
      preparedUpdate: preparedSourceUpdate,
      allSpaces,
      project,
      ctx,
    });
  });
}
