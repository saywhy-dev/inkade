import {
  ACTOR_TYPES,
  asOutlineNodeId,
  AUDIT_PRINCIPAL_KINDS,
  deduplicateTags,
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  normalizeTagKey,
  parseDocumentOnceCached,
  sha256Hex,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  type DocumentRecord,
  type ParsedMarkdownDocument,
  type Space,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import {
  assertDocumentFinalStateLimits,
  assertOutlineNodeLimits,
} from "@inkade/core/validators";
import type { SyncClientIdAliasKey } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { syncRenamedDocumentBacklinks } from "../document/backlinks.ts";
import {
  assertNewInlineTagsAllowed,
  planDocumentCreateWrite,
  resolveEffectiveDocumentTags,
  validateAndNormalizeDocumentProperties,
} from "../document/write-validation.ts";
import { assertMergedOutlineDocumentLimits } from "../outline/types.ts";
import { assertScope, getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";
import type {
  SyncDocumentOp,
  SyncOpHandledResult,
  SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  assertSyncDocumentNotTrashed,
  assertVisibleThenScope,
  bindReferencedAttachments,
  consumePreparedOrInlineMarkdown,
  handleDocumentHardDelete,
  handleDocumentRestore,
  handleDocumentTrash,
  resolveSyncActorMeta,
  validatePreparedOrInlineMarkdown,
  type PreparedStagedBody,
} from "./sync-push-document-helpers.ts";
import { handleDocumentUpdateContent } from "./sync-push-document-merge.ts";
import { assertDailyRedirectTagsAllowed } from "./sync-push-staged-auth.ts";

export type { SyncDocumentOp };

async function mergeDailyRedirectProperties(
  deps: SyncPushServiceDeps,
  workspaceId: Principal["workspaceId"],
  canonicalDoc: DocumentRecord,
  incomingProperties: Readonly<Record<string, unknown>> | null | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (!incomingProperties || Object.keys(incomingProperties).length === 0) return undefined;

  const mergedProps: Record<string, unknown> = { ...(canonicalDoc.properties ?? {}) };
  let addedProp = false;
  for (const [key, value] of Object.entries(incomingProperties)) {
    if (value === undefined || value === null) continue;
    if (!(key in mergedProps)) {
      mergedProps[key] = value;
      addedProp = true;
    }
  }
  if (!addedProp) return undefined;

  return (
    (await validateAndNormalizeDocumentProperties(
      deps.kernel.object,
      workspaceId,
      canonicalDoc.spaceId,
      mergedProps,
    )) ?? undefined
  );
}

function resolveDailyRedirectTitle(
  canonicalTitle: string,
  incomingTitle: string | undefined,
  dailyDate: string,
): string | undefined {
  const trimmedIncoming = (incomingTitle ?? "").trim();
  if (trimmedIncoming.length === 0 || trimmedIncoming === dailyDate) return undefined;
  const trimmedCanonical = canonicalTitle.trim();
  return trimmedCanonical.length === 0 || trimmedCanonical === dailyDate
    ? trimmedIncoming
    : undefined;
}

async function applyDailyRedirectContent(params: {
  readonly deps: SyncPushServiceDeps;
  readonly principal: Principal;
  readonly opEntityId: string;
  readonly canonicalDoc: DocumentRecord;
  readonly effectiveTags: readonly string[];
  readonly incomingContent: string;
  readonly spaces: readonly Space[];
  readonly actorType: ReturnType<typeof resolveSyncActorMeta>["actorType"];
  readonly actorId: ReturnType<typeof resolveSyncActorMeta>["actorId"];
}): Promise<{
  readonly nextArticleContent?: string | undefined;
  readonly parsedNextArticle?: ParsedMarkdownDocument | undefined;
  readonly outlineNodeCreated: boolean;
}> {
  const {
    deps,
    principal,
    opEntityId,
    canonicalDoc,
    effectiveTags,
    incomingContent,
    spaces,
    actorType,
    actorId,
  } = params;
  if (incomingContent.trim().length === 0) {
    return { outlineNodeCreated: false };
  }

  const parsedIncoming =
    deps.preparedParsedMarkdown?.markdown === incomingContent
      ? deps.preparedParsedMarkdown.parsed
      : undefined;
  assertNewInlineTagsAllowed(
    principal,
    canonicalDoc.spaceId,
    effectiveTags,
    incomingContent,
    spaces,
    {
      trustTier: canonicalDoc.trustTier,
      ...(parsedIncoming !== undefined ? { parsedInlineTags: parsedIncoming.inlineTags } : {}),
    },
  );

  let nextArticleContent: string | undefined;
  let parsedNextArticle: ParsedMarkdownDocument | undefined;
  if (canonicalDoc.kind !== DOCUMENT_KINDS.byKey.Outline) {
    if (canonicalDoc.contentMarkdown.includes(incomingContent)) {
      return { outlineNodeCreated: false };
    }
    nextArticleContent =
      canonicalDoc.contentMarkdown.trim().length > 0
        ? `${canonicalDoc.contentMarkdown}\n\n${incomingContent}`
        : incomingContent;
    const preparedRedirect = deps.preparedParsedMarkdown?.dailyRedirect;
    parsedNextArticle =
      preparedRedirect &&
      preparedRedirect.canonicalDocumentId === canonicalDoc.id &&
      preparedRedirect.baseVersion === canonicalDoc.version &&
      preparedRedirect.nextArticleContent === nextArticleContent
        ? preparedRedirect.parsedNext
        : nextArticleContent === incomingContent
          ? parsedIncoming
          : undefined;
    assertDocumentFinalStateLimits(
      {
        contentMarkdown: nextArticleContent,
        tags: resolveEffectiveDocumentTags(
          effectiveTags,
          nextArticleContent,
          parsedNextArticle?.inlineTags,
        ),
      },
      "Daily redirect document contentMarkdown",
    );
  }

  if (canonicalDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
    const redirectNodeId = asOutlineNodeId(
      `${ID_PREFIXES.outlineNode}_${sha256Hex(`daily-redirect:${opEntityId}`).slice(0, 26)}`,
    );
    const existingNode = await deps.kernel.proseTree.getOutlineNodeById(
      canonicalDoc.id,
      redirectNodeId,
    );
    if (existingNode) return { outlineNodeCreated: false };

    assertOutlineNodeLimits({ contentMarkdown: incomingContent });
    const existingNodes = await deps.kernel.proseTree.listOutlineNodes(canonicalDoc.id);
    assertMergedOutlineDocumentLimits(
      { kind: DOCUMENT_KINDS.byKey.Outline, tags: effectiveTags },
      [
        ...existingNodes
          .filter((node) => node.deletedAt === null)
          .map((node) => ({
            contentMarkdown: node.contentMarkdown,
            noteMarkdown: node.noteMarkdown,
          })),
        { contentMarkdown: incomingContent },
      ],
    );

    await deps.kernel.proseTree.ensureOutlineBaselineRevision(canonicalDoc);
    await deps.kernel.proseTree.createOutlineNode(
      principal.workspaceId,
      {
        documentId: canonicalDoc.id,
        parentNodeId: null,
        contentMarkdown: incomingContent,
      },
      { id: redirectNodeId, actorType, actorId, recordRevision: true },
    );
    return { outlineNodeCreated: true };
  }

  return { nextArticleContent, parsedNextArticle, outlineNodeCreated: false };
}

async function preserveOfflineDailyPayloadOnRedirect(params: {
  readonly deps: SyncPushServiceDeps;
  readonly principal: Principal;
  readonly op: Extract<SyncDocumentOp, { op: "object.upsert" }>;
  readonly canonicalDoc: DocumentRecord;
  readonly dailyDate: string;
  readonly spaces: readonly Space[];
  readonly stagedBody: PreparedStagedBody;
}): Promise<{ readonly doc: DocumentRecord; readonly mutated: boolean }> {
  const { deps, principal, op, canonicalDoc, dailyDate, spaces, stagedBody } = params;
  const workspaceId = principal.workspaceId;
  const payload = op.payload;
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  // In an atomic group like [object.upsert(daily, localId), prose.patch(localId)], the sibling
  // prose.patch supplies the authoritative post-create markdown; validate the superseded body
  // without issuing a consumption receipt or appending it to the canonical doc.
  const bodySupersededBySiblingPatch =
    canonicalDoc.kind !== DOCUMENT_KINDS.byKey.Outline &&
    Boolean(
      deps.isDailyRedirectSuperseded?.(op.entityId) ||
        deps.isDailyRedirectSuperseded?.(canonicalDoc.id),
    );
  const incomingContent = bodySupersededBySiblingPatch
    ? validatePreparedOrInlineMarkdown(
        stagedBody,
        payload.contentBlobSha256,
        payload.contentMarkdown,
      )
    : consumePreparedOrInlineMarkdown(
        stagedBody,
        payload.contentBlobSha256,
        payload.contentMarkdown,
      );
  const hasIncomingContent = !bodySupersededBySiblingPatch && incomingContent.trim().length > 0;

  const nextTags = assertDailyRedirectTagsAllowed(
    principal,
    canonicalDoc.spaceId,
    canonicalDoc.tags,
    payload.tags,
    canonicalDoc.trustTier,
    spaces,
  );
  const nextProperties = await mergeDailyRedirectProperties(
    deps,
    workspaceId,
    canonicalDoc,
    payload.properties,
  );
  const adoptedTitle = resolveDailyRedirectTitle(canonicalDoc.title, payload.title, dailyDate);
  const { nextArticleContent, parsedNextArticle, outlineNodeCreated } = bodySupersededBySiblingPatch
    ? { nextArticleContent: undefined, parsedNextArticle: undefined, outlineNodeCreated: false }
    : await applyDailyRedirectContent({
        deps,
        principal,
        opEntityId: op.entityId,
        canonicalDoc,
        effectiveTags: nextTags ?? canonicalDoc.tags,
        incomingContent,
        spaces,
        actorType,
        actorId,
      });

  let effectiveDoc = canonicalDoc;
  let mutated = outlineNodeCreated;
  const hasDocUpdate =
    adoptedTitle !== undefined ||
    nextTags !== undefined ||
    nextProperties !== undefined ||
    nextArticleContent !== undefined;
  if (hasDocUpdate) {
    const effectiveTagsForLimit = nextTags ?? canonicalDoc.tags;
    const effectiveContentForLimit = nextArticleContent ?? canonicalDoc.contentMarkdown;
    assertDocumentFinalStateLimits(
      {
        title: adoptedTitle,
        ...(nextArticleContent !== undefined ? { contentMarkdown: nextArticleContent } : {}),
        ...(canonicalDoc.kind !== DOCUMENT_KINDS.byKey.Outline
          ? {
              tags: resolveEffectiveDocumentTags(
                effectiveTagsForLimit,
                effectiveContentForLimit,
                parsedNextArticle?.inlineTags,
              ),
            }
          : { tags: effectiveTagsForLimit }),
      },
      "Daily redirect document contentMarkdown",
    );
    if (canonicalDoc.kind === DOCUMENT_KINDS.byKey.Outline && nextTags !== undefined && !outlineNodeCreated) {
      const existingNodes = await deps.kernel.proseTree.listOutlineNodes(canonicalDoc.id);
      assertMergedOutlineDocumentLimits(
        { kind: DOCUMENT_KINDS.byKey.Outline, tags: nextTags },
        existingNodes
          .filter((node) => node.deletedAt === null)
          .map((node) => ({
            contentMarkdown: node.contentMarkdown,
            noteMarkdown: node.noteMarkdown,
          })),
      );
    }
    effectiveDoc = await deps.kernel.proseTree.updateDocument(
      workspaceId,
      canonicalDoc.id,
      {
        ...(adoptedTitle !== undefined ? { title: adoptedTitle } : {}),
        ...(nextTags !== undefined ? { tags: nextTags } : {}),
        ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
        ...(nextArticleContent !== undefined ? { contentMarkdown: nextArticleContent } : {}),
        changeSummary: "offline_daily_redirect",
      },
      {
        actorType,
        actorId,
        ...(parsedNextArticle !== undefined ? { parsedDocument: parsedNextArticle } : {}),
      },
    );
    mutated = true;
  } else if (outlineNodeCreated) {
    effectiveDoc =
      (await deps.kernel.proseTree.getDocumentById(workspaceId, canonicalDoc.id)) ?? canonicalDoc;
  }

  if (payload.referencedAttachmentIds && payload.referencedAttachmentIds.length > 0) {
    await bindReferencedAttachments(
      deps,
      principal,
      effectiveDoc,
      payload.referencedAttachmentIds,
      nextArticleContent ?? (hasIncomingContent ? incomingContent : effectiveDoc.contentMarkdown),
      canonicalDoc.contentMarkdown,
      op.entityId,
    );
  }
  return { doc: effectiveDoc, mutated };
}

async function handleDocumentCreate(
  deps: SyncPushServiceDeps,
  principal: Principal,
  aliasKey: SyncClientIdAliasKey,
  op: Extract<SyncDocumentOp, { op: "object.upsert" }>,
  stagedBody: PreparedStagedBody,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.document, op.entityId, "document.upsert");

  const payload = op.payload;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  const targetSpace = spaces.find((s) => s.id === payload.spaceId);
  if (
    !targetSpace ||
    !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: payload.spaceId }, spaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${payload.spaceId}`);
  }

  const dailyDate = payload.dailyDate ?? null;

  if (dailyDate) {
    const existingDailyId = await deps.kernel.proseTree.findActiveDailyDocumentId(
      workspaceId,
      dailyDate,
    );
    if (existingDailyId && existingDailyId !== op.entityId) {
      const canonicalDoc = await deps.kernel.proseTree.getDocumentById(
        workspaceId,
        existingDailyId,
      );
      if (canonicalDoc) {
        assertVisibleThenScope(
          principal,
          "write",
          {
            entityType: CORE_ENTITY_TYPES.byKey.Document,
            spaceId: canonicalDoc.spaceId,
            tags: canonicalDoc.tags,
            trustTier: canonicalDoc.trustTier,
          },
          spaces,
          `Document not found: ${op.entityId}`,
        );
        await deps.kernel.syncAudit.upsertClientAlias(workspaceId, {
          principalKey: aliasKey.principalKey,
          deviceClientId: aliasKey.deviceClientId,
          scopeHash: aliasKey.scopeHash,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          clientEntityId: op.entityId,
          canonicalEntityId: canonicalDoc.id,
        });
        const preserved = await preserveOfflineDailyPayloadOnRedirect({
          deps,
          principal,
          op,
          canonicalDoc,
          dailyDate,
          spaces,
          stagedBody,
        });
        return {
          status: SYNC_MUTATION_STATUSES.byKey.Redirected,
          canonicalEntityId: preserved.doc.id,
          canonicalDocumentId: preserved.doc.id,
          ...(preserved.mutated ? { newVersion: preserved.doc.version } : {}),
          entity: preserved.doc,
          mutated: preserved.mutated,
        };
      }
    }
  }

  const existingSameId = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (existingSameId) {
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: existingSameId.spaceId,
        tags: existingSameId.tags,
        trustTier: existingSameId.trustTier,
      },
      spaces,
    );
    if (!access.allowed) {
      throw new InkadeError(
        "CONFLICT",
        `Document ID "${op.entityId}" conflicts with an existing document`,
      );
    }
      if (payload.referencedAttachmentIds && payload.referencedAttachmentIds.length > 0) {
        await bindReferencedAttachments(
          deps,
          principal,
          existingSameId,
          payload.referencedAttachmentIds,
          existingSameId.contentMarkdown,
        );
      }
      return {
        status: SYNC_MUTATION_STATUSES.byKey.Applied,
        canonicalEntityId: existingSameId.id,
        canonicalDocumentId: existingSameId.id,
        newVersion: existingSameId.version,
        entity: existingSameId,
        mutated: false,
      };
    }

  const {
    contentBlobSha256,
    referencedAttachmentIds,
    contentMarkdown: rawContentMarkdown,
    ...docInput
  } = payload;
  const contentMarkdown = consumePreparedOrInlineMarkdown(
    stagedBody,
    contentBlobSha256,
    rawContentMarkdown,
  );
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const parsedDocument =
    deps.preparedParsedMarkdown?.markdown === contentMarkdown
      ? deps.preparedParsedMarkdown.parsed
      : parseDocumentOnceCached(contentMarkdown);
  const planned = await planDocumentCreateWrite(
    deps.kernel,
    principal,
    {
      spaceId: docInput.spaceId,
      kind: docInput.kind,
      tags: docInput.tags,
      contentMarkdown,
      properties: docInput.properties ?? {},
      sourceUrl: docInput.sourceUrl,
      sourceMeta: docInput.sourceMeta,
      actorType,
      allSpaces: spaces,
      enforceTrustTierWrite: true,
      parsedDocument,
    },
  );
  const created = await deps.kernel.proseTree.createDocument(
    workspaceId,
    {
      ...docInput,
      dailyDate,
      contentMarkdown,
      properties: planned.properties ?? {},
    },
    {
      id: op.entityId,
      actorType,
      actorId,
      visibility: DOCUMENT_VISIBILITIES.byKey.User,
      trustTier: planned.trustTier,
      unreadAgentUpdate: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token,
      changeSummary: "offline_create",
      parsedDocument,
    },
  );

  await bindReferencedAttachments(
    deps,
    principal,
    created,
    referencedAttachmentIds,
    contentMarkdown,
  );

  if (created.kind === DOCUMENT_KINDS.byKey.Outline) {
    await deps.kernel.proseTree.ensureOutlineBaselineRevision(created);
  }

  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: created.id,
    canonicalDocumentId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

function buildMetadataVersionConflictResult(
  doc: DocumentRecord,
  baseVersion: number,
): SyncOpHandledResult {
  const editedByType =
    doc.lastEditedByType === ACTOR_TYPES.byKey.Human || doc.lastEditedByType === ACTOR_TYPES.byKey.Agent
      ? doc.lastEditedByType
      : undefined;
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Conflict,
    canonicalEntityId: doc.id,
    canonicalDocumentId: doc.id,
    newVersion: doc.version,
    entity: doc,
    conflict: {
      reason: "metadata_version_conflict",
      baseVersion,
      serverVersion: doc.version,
      ancestorMarkdown: null,
      serverMarkdown: doc.contentMarkdown,
      localMarkdown: doc.contentMarkdown,
      serverUpdatedAt: doc.updatedAt,
      ...(editedByType ? { serverLastEditedByType: editedByType } : {}),
    },
    mutated: false,
  };
}

function buildPatchMetaUpdatePayload(
  patch: Extract<SyncDocumentOp, { op: "object.patch" }>["patch"],
  nextTags: string[],
  nextProperties: Record<string, unknown> | undefined,
  nextTriage: Parameters<SyncPushServiceDeps["kernel"]["proseTree"]["updateDocument"]>[2]["triage"],
) {
  return {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
    ...(patch.docStatus !== undefined ? { docStatus: patch.docStatus } : {}),
    ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
    ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.sourceUrl !== undefined ? { sourceUrl: patch.sourceUrl } : {}),
    ...(patch.sourceMeta !== undefined ? { sourceMeta: patch.sourceMeta } : {}),
    ...(patch.addTags !== undefined || patch.removeTags !== undefined
      ? { tags: nextTags }
      : {}),
    ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
    ...(nextTriage !== undefined ? { triage: nextTriage } : {}),
    changeSummary: "offline_patch_meta" as const,
  };
}

async function handleDocumentPatchMeta(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { op: "object.patch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  const spaces = await assertDocumentScopeAccess(deps.kernel, workspaceId, principal, doc, "write");
  assertSyncDocumentNotTrashed(doc);
  if (op.expectedVersion !== undefined && doc.version !== op.expectedVersion) {
    return buildMetadataVersionConflictResult(doc, op.expectedVersion);
  }

  const patch = op.patch;
  const nextSpaceId = patch.spaceId ?? doc.spaceId;
  if (
    patch.spaceId !== undefined &&
    (!spaces.some((s) => s.id === patch.spaceId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: patch.spaceId }, spaces))
  ) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${patch.spaceId}`);
  }

  const removedKeys = new Set(
    (patch.removeTags ?? []).map(normalizeTagKey).filter((tag) => tag.length > 0),
  );
  const keptTags = doc.tags.filter((tag) => !removedKeys.has(normalizeTagKey(tag)));
  const nextTags = deduplicateTags([...keptTags, ...(patch.addTags ?? [])]);

  for (const added of patch.addTags ?? []) {
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: nextSpaceId, tags: [added], trustTier: doc.trustTier },
      spaces,
    );
  }
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: nextSpaceId, tags: nextTags, trustTier: doc.trustTier },
    spaces,
  );

  let nextProperties: Record<string, unknown> | undefined;
  if (patch.propertiesPatch !== undefined || patch.spaceId !== undefined) {
    const mergedProps: Record<string, unknown> = { ...doc.properties };
    if (patch.propertiesPatch) {
      for (const [key, value] of Object.entries(patch.propertiesPatch)) {
        if (value === null) delete mergedProps[key];
        else mergedProps[key] = value;
      }
    }
    nextProperties =
      (await validateAndNormalizeDocumentProperties(
        deps.kernel.object,
        workspaceId,
        nextSpaceId,
        mergedProps,
      )) ?? undefined;
  }

  const nextTriage = patch.triagePatch
    ? { ...(doc.triage ?? {}), ...patch.triagePatch }
    : undefined;

  const effectiveMetaTags = resolveEffectiveDocumentTags(nextTags, doc.contentMarkdown);
  assertDocumentFinalStateLimits({
    title: patch.title,
    tags: effectiveMetaTags,
    triageNoteMarkdown: nextTriage?.noteMarkdown,
  });
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    const existingNodes = await deps.kernel.proseTree.listOutlineNodes(doc.id);
    assertMergedOutlineDocumentLimits(
      { kind: DOCUMENT_KINDS.byKey.Outline, tags: effectiveMetaTags },
      existingNodes
        .filter((node) => node.deletedAt === null)
        .map((node) => ({
          contentMarkdown: node.contentMarkdown,
          noteMarkdown: node.noteMarkdown,
        })),
    );
  }

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const updated = await deps.kernel.proseTree.updateDocument(
    workspaceId,
    doc.id,
    buildPatchMetaUpdatePayload(patch, nextTags, nextProperties, nextTriage),
    { actorType, actorId },
  );

  if (patch.syncBacklinks && patch.title !== undefined && patch.title !== doc.title) {
    await syncRenamedDocumentBacklinks(
      { kernel: deps.kernel },
      principal,
      doc.id,
      doc,
      updated.title,
      spaces,
    );
  }

  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: updated.id,
    canonicalDocumentId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

export async function handleDocumentSyncOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  aliasKey: SyncClientIdAliasKey,
  op: SyncDocumentOp,
  stagedBody: PreparedStagedBody,
  execCtx?: ExecutionContext,
): Promise<SyncOpHandledResult> {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      return handleDocumentCreate(deps, principal, aliasKey, op, stagedBody);
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return handleDocumentUpdateContent(deps, principal, op, stagedBody);
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      return handleDocumentPatchMeta(deps, principal, op);
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash) return handleDocumentTrash(deps, principal, op);
      if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) return handleDocumentRestore(deps, principal, op);
      if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete) return handleDocumentHardDelete(deps, principal, op, execCtx);
      throw new InkadeError("VALIDATION_ERROR", `Unsupported document lifecycle transition "${op.transition}"`);
  }
}
