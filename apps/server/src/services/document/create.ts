import {
  ACTOR_TYPES,
  buildCompactDiffPreview,
  buildScaffoldMarkdown,
  extractPendingBlocks,
  parseDocumentOnceCached,
  resolveDocumentDisplayTitle,
  type CreateDocumentInput,
  type DocumentRecord,
  type DocumentVisibility,
  type ParsedMarkdownDocument,
  type ScaffoldDocumentInput,
  type SCOPE_ACTIONS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  INKADE_PENDING_STATUSES,
} from "@inkade/core";
import {
  assertDocumentFinalStateLimits,
  scaffoldDocumentInputSchema,
} from "@inkade/core/validators";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { applyInlineBlobRefs, prepareInlineBlobRefs } from "../inline-blob-refs.ts";
import { getAllWorkspaceSpaces, resolvePrincipalActorKey } from "../scope-guard.ts";
import { publishDocumentChangeAfterCommit, type DocumentServiceDeps } from "./types.ts";
import { authorizeDocumentCreatePreflight, planDocumentCreateWrite } from "./write-validation.ts";

export interface CreateDocumentAuditMeta {
  readonly changeSummary?: string | undefined;
  readonly auditSummary?: string | undefined;
  readonly fallbackAction?: string | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly requiredAction?:
    | typeof SCOPE_ACTIONS.byKey.Write
    | typeof SCOPE_ACTIONS.byKey.Append
    | undefined;
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
}

export async function createDocumentInternalOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  input: CreateDocumentInput,
  auditMeta?: CreateDocumentAuditMeta,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  let parsedDocument = auditMeta?.parsedDocument;
  if (parsedDocument === undefined && typeof input.contentMarkdown === "string" && input.contentMarkdown.length > 0) {
    assertDocumentFinalStateLimits({
      title: input.title,
      contentMarkdown: input.contentMarkdown,
    });
    await authorizeDocumentCreatePreflight(
      deps.kernel,
      principal,
      {
        spaceId: input.spaceId,
        kind: input.kind,
        title: input.title,
        tags: input.tags,
        properties: input.properties,
        sourceUrl: input.sourceUrl,
        sourceMeta: input.sourceMeta,
        actorType: principal.actorType,
        allSpaces,
        ...(auditMeta?.requiredAction !== undefined
          ? { requiredAction: auditMeta.requiredAction }
          : {}),
      },
      { deferInlineOnlyTags: true },
    );
    parsedDocument =
      deps.computeJobRunner && !deps.kernel.tx.isInTransaction()
        ? await deps.computeJobRunner.parseDocument(input.contentMarkdown, { priority: "interactive" })
        : parseDocumentOnceCached(input.contentMarkdown);
  }
  const { properties, sourceMeta, trustTier } = await planDocumentCreateWrite(
    deps.kernel,
    principal,
    {
      spaceId: input.spaceId,
      kind: input.kind,
      title: input.title,
      tags: input.tags,
      contentMarkdown: input.contentMarkdown,
      properties: input.properties,
      sourceUrl: input.sourceUrl,
      sourceMeta: input.sourceMeta,
      actorType: principal.actorType,
      allSpaces,
      parsedDocument,
      ...(auditMeta?.requiredAction !== undefined
        ? { requiredAction: auditMeta.requiredAction }
        : {}),
    },
  );

  // D5: authorize referenced blobs in the lock-free prepare phase; unauthorized ids are stripped.
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    typeof input.contentMarkdown === "string" ? [input.contentMarkdown] : [],
    allSpaces,
    [],
  );

  const createPayload: CreateDocumentInput = {
    ...input,
    ...(properties !== undefined ? { properties } : {}),
    ...(sourceMeta !== undefined ? { sourceMeta } : {}),
  };

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const created = await deps.kernel.proseTree.createDocument(principal.workspaceId, createPayload, {
    actorType: principal.actorType,
    actorId: principal.actorId,
    visibility: auditMeta?.visibility ?? "user",
    trustTier,
    unreadAgentUpdate: principal.actorType === ACTOR_TYPES.byKey.Agent,
    changeSummary: auditMeta?.changeSummary,
    batchId: batchCtx?.batchId,
    executionMode: batchCtx?.executionMode,
    parsedDocument,
  });

  await applyInlineBlobRefs(deps.kernel, {
    workspaceId: principal.workspaceId,
    objectType: CORE_ENTITY_TYPES.byKey.Document,
    objectId: created.id,
    prepared,
    spaceId: created.spaceId,
    callerActorKey: resolvePrincipalActorKey(principal),
  });

  const afterRevId = await deps.kernel.proseTree.getRevisionId(created.id, created.version);
  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: created.spaceId,
      documentId: created.id,
      beforeRevisionId: null,
      afterRevisionId: afterRevId,
      diffPreview: buildCompactDiffPreview("", created.contentMarkdown),
      reversible: false,
      irreversibleReason: "Initial document creation has no prior revision",
      summary:
        auditMeta?.auditSummary ??
        `Created ${created.kind} "${resolveDocumentDisplayTitle(created)}"`,
      fallbackAction: auditMeta?.fallbackAction ?? "document.create",
      fallbackResource: `document:${created.id}`,
    },
    ctx,
  );

  publishDocumentChangeAfterCommit(
    deps,
    principal,
    created,
    { entity: "document", action: "created", entityId: created.id },
    ctx,
  );

  return created;
}

export async function scaffoldDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  rawInput: ScaffoldDocumentInput,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const input = scaffoldDocumentInputSchema.parse(rawInput);
  const contentMarkdown = buildScaffoldMarkdown({
    title: input.title,
    introMarkdown: input.introMarkdown,
    sections: input.sections,
    bindingId: input.bindingId,
    status: INKADE_PENDING_STATUSES.byKey.Generating,
  });
  const pendingCount = extractPendingBlocks(contentMarkdown).length;
  return createDocumentInternalOp(
    deps,
    principal,
    {
      spaceId: input.spaceId,
      kind: DOCUMENT_KINDS.byKey.Article,
      title: input.title,
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      contentMarkdown,
      tags: input.tags,
      ...(input.properties !== undefined ? { properties: input.properties } : {}),
      pinned: input.pinned,
    },
    {
      changeSummary: `Initial scaffold (${pendingCount} pending block${pendingCount === 1 ? "" : "s"})`,
      auditSummary: `Scaffolded article "${input.title}" (${pendingCount} pending block${pendingCount === 1 ? "" : "s"})`,
      fallbackAction: "document.scaffold",
    },
    ctx,
  );
}
