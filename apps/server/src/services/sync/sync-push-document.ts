import {
  type AttachmentId,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  ID_PREFIXES,
  type IdPrefix,
  InkadeError,
  type SpaceId,
  type SyncDocumentMergeReviewMeta,
  type SyncMutationOp,
  type SyncPushConflictDetail,
  type SyncPushErrorCode,
  type WorkspaceId,
  createNormalizedTextIndex,
  evaluateScopeAccess,
  isClientDeterministicId,
  matchHighlightAnchorContextualWithIndex,
  mergeMarkdownSafely,
  sha256Hex,
  stripControlPlaneProperties,
  validatePropertiesAgainstSchema,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  OutlineRepo,
  PropertySchemaRepo,
  RevisionLinkRepo,
  SpaceRepo,
  SyncRepo,
  TransactionRunner,
} from "@inkade/db";
import { deriveDocumentTrustTier, pickLeastTrustedTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { syncRenamedDocumentBacklinks } from "../document/backlinks.ts";
import type { DocumentService } from "../document-service.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { MarkdownTaskEngineAdapter } from "../task/markdown-adapter.ts";
import type { SyncBlobReader } from "./types.ts";

export type { SyncPushErrorCode };

/**
 * Upper bound for the per-document markdown-task lookup used by `markdown_task.patch`. A single
 * document cannot realistically carry more; the window is scoped to the document instead of the
 * whole space, so the old space-wide 500-row truncation bug is gone.
 */
const MARKDOWN_TASK_PATCH_SCAN_LIMIT = 1000;

export class SyncRejectedError extends Error {
  readonly errorCode: SyncPushErrorCode;

  constructor(errorCode: SyncPushErrorCode, message: string) {
    super(message);
    this.name = "SyncRejectedError";
    this.errorCode = errorCode;
  }
}

export interface SyncOpHandledResult {
  readonly status: "applied" | "merged" | "redirected" | "conflict";
  readonly canonicalEntityId?: string;
  readonly canonicalDocumentId?: DocumentId;
  readonly newVersion?: number;
  readonly conflict?: SyncPushConflictDetail;
  readonly mergeReview?: SyncDocumentMergeReviewMeta;
  readonly entity?: unknown;
  readonly warnings?: readonly string[];
  readonly mutated: boolean;
}

export interface SyncDocumentHandlerDeps {
  readonly tx: TransactionRunner;
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly propertySchemaRepo: PropertySchemaRepo;
  readonly attachmentRepo: AttachmentRepo;
  readonly documentService: DocumentService;
  readonly blobReader?: SyncBlobReader | undefined;
}

export type SyncDocumentOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "document.create"
      | "document.update_content"
      | "document.patch_meta"
      | "document.trash"
      | "document.restore"
      | "markdown_task.patch";
  }
>;

export function assertSyncDeterministicId(prefix: IdPrefix, id: string, label: string): void {
  if (!isClientDeterministicId(prefix, id)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid deterministic client ID for ${label}: ${id}`,
    );
  }
}

export function resolveSyncActorMeta(principal: Principal): {
  actorType: "human" | "agent";
  actorId: string;
} {
  if (principal.kind === "token") {
    return { actorType: "agent", actorId: principal.tokenId };
  }
  return { actorType: "human", actorId: principal.userId };
}

export async function assertDocumentScopeAccess(
  spaceRepo: SpaceRepo,
  workspaceId: WorkspaceId,
  principal: Principal,
  doc: Pick<DocumentRecord, "spaceId" | "kind" | "tags">,
  action: "read" | "write" | "append" | "soft_delete" | "hard_delete" | "admin",
): Promise<void> {
  const spaces = await getAllWorkspaceSpaces(spaceRepo, workspaceId);
  assertScope(
    principal.scope,
    action,
    {
      spaceId: doc.spaceId,
      kind: doc.kind,
      tags: doc.tags,
    },
    spaces,
  );
}

/**
 * Trash is a hard write boundary, identical on REST, `outline.batch` (repo `requireActiveDocSync`)
 * and sync push: a document in the trash can only be revived through `document.restore`.
 *
 * Sync push used to accept `document.update_content` / `document.patch_meta` /
 * `markdown_task.patch` on trashed rows, so any device replaying an offline queue after another
 * device trashed the document silently rewrote the trashed copy (content, title, tags, pinned).
 */
function assertSyncDocumentNotTrashed(doc: Pick<DocumentRecord, "id" | "trashedAt">): void {
  if (doc.trashedAt === null) return;
  throw new InkadeError(
    "CONFLICT",
    `Document "${doc.id}" is in trash and must be restored before updating`,
  );
}

export function isHighlightMatchedInText(
  normalizedIndex: ReturnType<typeof createNormalizedTextIndex>,
  highlight: Pick<DocumentHighlight, "quote" | "prefixContext" | "suffixContext">,
): boolean {
  const match = matchHighlightAnchorContextualWithIndex(normalizedIndex, {
    quote: highlight.quote,
    prefixContext: highlight.prefixContext,
    suffixContext: highlight.suffixContext,
  });
  return match !== null;
}

async function resolveBlobOrInlineMarkdown(
  blobReader: SyncBlobReader | undefined,
  workspaceId: WorkspaceId,
  blobSha256: string | undefined,
  inlineMarkdown: string | undefined,
): Promise<string> {
  if (!blobSha256) {
    return inlineMarkdown ?? "";
  }
  const assembled = blobReader
    ? await blobReader.readAssembledUtf8(workspaceId, blobSha256)
    : null;
  if (assembled === null) {
    throw new SyncRejectedError(
      "BLOB_NOT_FOUND",
      `Sync blob ${blobSha256} has not been uploaded`,
    );
  }
  if (sha256Hex(assembled).toLowerCase() !== blobSha256.toLowerCase()) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Assembled sync blob hash mismatch for ${blobSha256}`,
    );
  }
  return assembled;
}

async function bindReferencedAttachments(
  attachmentRepo: AttachmentRepo,
  workspaceId: WorkspaceId,
  attachmentIds: readonly AttachmentId[] | undefined,
  documentId: DocumentId,
): Promise<void> {
  if (!attachmentIds || attachmentIds.length === 0) {
    return;
  }
  const uniqueIds = new Set(attachmentIds);
  for (const attachmentId of uniqueIds) {
    const existing = await attachmentRepo.getAttachmentById(workspaceId, attachmentId);
    if (!existing) {
      continue;
    }
    if (existing.documentId !== null && existing.documentId !== documentId) {
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${attachmentId}" is already bound to another document`,
      );
    }
    if (existing.documentId === null) {
      await attachmentRepo.bindDocumentId(workspaceId, attachmentId, documentId);
    }
  }
}

async function validateDocumentProperties(
  propertySchemaRepo: PropertySchemaRepo,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  rawProperties: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const sanitized = stripControlPlaneProperties(rawProperties) ?? {};
  const schema = await propertySchemaRepo.getSpacePropertySchema(workspaceId, { spaceId });
  if (!schema || schema.fields.length === 0) {
    return sanitized;
  }
  const validation = validatePropertiesAgainstSchema(sanitized, schema.fields);
  if (!validation.valid) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      validation.errors.map((e) => e.message).join("; ") || "Invalid document properties",
    );
  }
  return validation.normalizedProperties;
}

async function handleDocumentCreate(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  clientId: string,
  op: Extract<SyncDocumentOp, { kind: "document.create" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.document, op.entityId, "document.create");

  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  const targetSpace = spaces.find((s) => s.id === op.input.spaceId);
  if (!targetSpace) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${op.input.spaceId}`);
  }

  const dailyDate = op.dailyDate ?? op.input.dailyDate ?? null;
  const isTasksInbox = op.singletonKind === "tasks_inbox";
  const resolvedVisibility = isTasksInbox ? "tasks_inbox" : "user";

  assertScope(
    principal.scope,
    "write",
    {
      spaceId: op.input.spaceId,
      kind: op.input.kind,
      tags: op.input.tags ?? [],
    },
    spaces,
  );

  if (dailyDate) {
    const existingDailyId = await deps.documentRepo.findActiveDailyDocumentId(
      workspaceId,
      dailyDate,
    );
    if (existingDailyId && existingDailyId !== op.entityId) {
      const canonicalDoc = await deps.documentRepo.getDocumentById(
        workspaceId,
        existingDailyId,
      );
      if (canonicalDoc) {
        assertScope(
          principal.scope,
          "write",
          {
            spaceId: canonicalDoc.spaceId,
            kind: canonicalDoc.kind,
            tags: canonicalDoc.tags,
          },
          spaces,
        );
        await deps.syncRepo.upsertClientAlias(workspaceId, {
          clientId,
          entityType: "document",
          clientEntityId: op.entityId,
          canonicalEntityId: canonicalDoc.id,
        });
        await bindReferencedAttachments(
          deps.attachmentRepo,
          workspaceId,
          op.referencedAttachmentIds,
          canonicalDoc.id,
        );
        return {
          status: "redirected",
          canonicalEntityId: canonicalDoc.id,
          canonicalDocumentId: canonicalDoc.id,
          entity: canonicalDoc,
          mutated: false,
        };
      }
    }
  }

  if (isTasksInbox) {
    const inboxDocs = await deps.documentRepo.listDocuments(workspaceId, {
      kind: "outline",
      visibility: "tasks_inbox",
      includeTrashed: false,
      includeSystem: true,
      limit: 10,
      offset: 0,
    });
    const canonicalInbox = inboxDocs.find((doc) => doc.id !== op.entityId);
    if (canonicalInbox) {
      assertScope(
        principal.scope,
        "write",
        {
          spaceId: canonicalInbox.spaceId,
          kind: canonicalInbox.kind,
          tags: canonicalInbox.tags,
        },
        spaces,
      );
      await deps.syncRepo.upsertClientAlias(workspaceId, {
        clientId,
        entityType: "document",
        clientEntityId: op.entityId,
        canonicalEntityId: canonicalInbox.id,
      });
      await bindReferencedAttachments(
        deps.attachmentRepo,
        workspaceId,
        op.referencedAttachmentIds,
        canonicalInbox.id,
      );
      return {
        status: "redirected",
        canonicalEntityId: canonicalInbox.id,
        canonicalDocumentId: canonicalInbox.id,
        entity: canonicalInbox,
        mutated: false,
      };
    }
  }

  const existingSameId = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (existingSameId) {
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      {
        spaceId: existingSameId.spaceId,
        kind: existingSameId.kind,
        tags: existingSameId.tags,
      },
      spaces,
    );
    if (!access.allowed) {
      // Fail closed without disclosing target spaceId or policy details (`CONFLICT` vs `FORBIDDEN`).
      throw new InkadeError(
        "CONFLICT",
        `Document ID "${op.entityId}" conflicts with an existing document`,
      );
    }
    await bindReferencedAttachments(
      deps.attachmentRepo,
      workspaceId,
      op.referencedAttachmentIds,
      existingSameId.id,
    );
    return {
      status: "applied",
      canonicalEntityId: existingSameId.id,
      canonicalDocumentId: existingSameId.id,
      newVersion: existingSameId.version,
      entity: existingSameId,
      mutated: false,
    };
  }

  const contentMarkdown = await resolveBlobOrInlineMarkdown(
    deps.blobReader,
    workspaceId,
    op.contentBlobSha256,
    op.input.contentMarkdown,
  );
  const validatedProps = await validateDocumentProperties(
    deps.propertySchemaRepo,
    workspaceId,
    op.input.spaceId,
    op.input.properties ?? {},
  );
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const trustTier = deriveDocumentTrustTier({
    kind: op.input.kind,
    sourceUrl: op.input.sourceUrl ?? null,
    sourceMeta: op.input.sourceMeta ?? null,
    properties: validatedProps,
    lastEditedByType: actorType,
  });
  const created = await deps.documentRepo.createDocument(
    workspaceId,
    {
      ...op.input,
      dailyDate,
      contentMarkdown,
      properties: validatedProps,
    },
    {
      id: op.entityId,
      actorType,
      actorId,
      visibility: resolvedVisibility,
      trustTier,
      unreadAgentUpdate: principal.kind === "token",
      changeSummary: "offline_create",
    },
  );

  await bindReferencedAttachments(
    deps.attachmentRepo,
    workspaceId,
    op.referencedAttachmentIds,
    created.id,
  );

  if (created.kind === "outline") {
    await deps.revisionLinkRepo.ensureOutlineBaselineRevision(created);
  }

  return {
    status: "applied",
    canonicalEntityId: created.id,
    canonicalDocumentId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

async function reconcileOpenHighlightsAfterMerge(
  revisionLinkRepo: RevisionLinkRepo,
  workspaceId: WorkspaceId,
  updatedDoc: DocumentRecord,
): Promise<HighlightId[]> {
  const highlights = await revisionLinkRepo.listDocumentHighlights(workspaceId, updatedDoc.id);
  const openHighlights = highlights.filter((hl) => hl.status === "open");
  if (openHighlights.length === 0) {
    return [];
  }
  const textIndex = createNormalizedTextIndex(updatedDoc.contentText);
  const orphanedHighlightIds: HighlightId[] = [];

  for (const hl of openHighlights) {
    const matched = isHighlightMatchedInText(textIndex, hl);
    if (matched) {
      if (hl.anchorStatus !== "anchored") {
        await revisionLinkRepo.updateDocumentHighlight(workspaceId, hl.id, {
          anchorStatus: "anchored",
        });
      }
      continue;
    }
    if (hl.anchorStatus !== "orphaned") {
      await revisionLinkRepo.updateDocumentHighlight(workspaceId, hl.id, {
        anchorStatus: "orphaned",
      });
    }
    orphanedHighlightIds.push(hl.id);
  }

  return orphanedHighlightIds;
}

async function handleDocumentUpdateContent(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { kind: "document.update_content" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const serverDoc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!serverDoc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, serverDoc, "write");
  assertSyncDocumentNotTrashed(serverDoc);

  const localMarkdown = await resolveBlobOrInlineMarkdown(
    deps.blobReader,
    workspaceId,
    op.contentBlobSha256,
    op.contentMarkdown,
  );
  if (sha256Hex(localMarkdown).toLowerCase() !== op.contentSha256.toLowerCase()) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Content SHA-256 mismatch for document ${serverDoc.id}`,
    );
  }

  // Dual-engine write integrity guard (parity with `DocumentService.updateDocument`,
  // apps/server/src/services/document/update.ts): outline documents are authoritative in
  // `outline_nodes`, so a raw markdown overwrite would silently drop every node while bumping
  // `version` and writing a `outline_snapshot_json = null` revision plus a dirty FTS body.
  if (serverDoc.kind === "outline" && localMarkdown !== serverDoc.contentMarkdown) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents must be mutated via outline node operations",
    );
  }

  if (sha256Hex(serverDoc.contentMarkdown).toLowerCase() === op.contentSha256.toLowerCase()) {
    await bindReferencedAttachments(
      deps.attachmentRepo,
      workspaceId,
      op.referencedAttachmentIds,
      serverDoc.id,
    );
    return {
      status: "applied",
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      newVersion: serverDoc.version,
      entity: serverDoc,
      mutated: false,
    };
  }

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const nextTrustTier = pickLeastTrustedTier([
    ...(serverDoc.trustTier ? [serverDoc.trustTier] : []),
    deriveDocumentTrustTier({
      kind: serverDoc.kind,
      sourceUrl: serverDoc.sourceUrl,
      sourceMeta: serverDoc.sourceMeta,
      properties: serverDoc.properties,
      lastEditedByType: actorType,
    }),
  ]);
  const serverLastEditedByType: "human" | "agent" =
    serverDoc.lastEditedByType === "agent" ? "agent" : "human";

  if (serverDoc.version === op.baseVersion) {
    const updated = await deps.documentRepo.updateDocument(
      workspaceId,
      serverDoc.id,
      {
        contentMarkdown: localMarkdown,
        expectedVersion: serverDoc.version,
        changeSummary: "offline_update",
        unreadAgentUpdate: principal.kind === "token" ? true : undefined,
      },
      {
        actorType,
        actorId,
        ...(nextTrustTier ? { trustTier: nextTrustTier } : {}),
      },
    );
    await bindReferencedAttachments(
      deps.attachmentRepo,
      workspaceId,
      op.referencedAttachmentIds,
      updated.id,
    );
    return {
      status: "applied",
      canonicalEntityId: updated.id,
      canonicalDocumentId: updated.id,
      newVersion: updated.version,
      entity: updated,
      mutated: true,
    };
  }

  const ancestor = await deps.revisionLinkRepo.getRevision(serverDoc.id, op.baseVersion);
  if (!ancestor || serverDoc.version < op.baseVersion) {
    return {
      status: "conflict",
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      conflict: {
        reason: "ancestor_missing",
        baseVersion: op.baseVersion,
        serverVersion: serverDoc.version,
        ancestorMarkdown: null,
        serverMarkdown: serverDoc.contentMarkdown,
        localMarkdown,
        serverUpdatedAt: serverDoc.updatedAt,
        serverLastEditedByType,
      },
      mutated: false,
    };
  }

  const mergeRes = mergeMarkdownSafely(
    ancestor.contentMarkdown,
    localMarkdown,
    serverDoc.contentMarkdown,
  );
  if (mergeRes.status === "conflict") {
    return {
      status: "conflict",
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      conflict: {
        reason: mergeRes.reason,
        baseVersion: op.baseVersion,
        serverVersion: serverDoc.version,
        ancestorMarkdown: ancestor.contentMarkdown,
        serverMarkdown: serverDoc.contentMarkdown,
        localMarkdown,
        serverUpdatedAt: serverDoc.updatedAt,
        serverLastEditedByType,
      },
      mutated: false,
    };
  }

  const preMergeServerRevision = await deps.revisionLinkRepo.getLatestRevision(serverDoc.id);
  const updated = await deps.documentRepo.updateDocument(
    workspaceId,
    serverDoc.id,
    {
      contentMarkdown: mergeRes.mergedMarkdown,
      expectedVersion: serverDoc.version,
      changeSummary: "offline_auto_merge",
      unreadAgentUpdate: principal.kind === "token" ? true : undefined,
    },
    {
      actorType,
      actorId,
      ...(nextTrustTier ? { trustTier: nextTrustTier } : {}),
    },
  );
  const mergedRevision = await deps.revisionLinkRepo.getLatestRevision(serverDoc.id);
  await bindReferencedAttachments(
    deps.attachmentRepo,
    workspaceId,
    op.referencedAttachmentIds,
    updated.id,
  );
  const orphanedHighlightIds = await reconcileOpenHighlightsAfterMerge(
    deps.revisionLinkRepo,
    workspaceId,
    updated,
  );

  return {
    status: "merged",
    canonicalEntityId: updated.id,
    canonicalDocumentId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mergeReview: {
      documentId: updated.id,
      baseVersion: op.baseVersion,
      mergedVersion: updated.version,
      ...(preMergeServerRevision?.id ? { preMergeServerRevisionId: preMergeServerRevision.id } : {}),
      ...(mergedRevision?.id ? { mergedRevisionId: mergedRevision.id } : {}),
      mergedByAgentOrMultiSection:
        serverLastEditedByType === "agent" || mergeRes.autoMergedSections > 1,
      autoMergedSections: mergeRes.autoMergedSections,
      orphanedHighlightIds,
      serverLastEditedByType,
      mergedAt: updated.updatedAt,
    },
    mutated: true,
  };
}

async function handleDocumentPatchMeta(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { kind: "document.patch_meta" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertScope(
    principal.scope,
    "write",
    {
      spaceId: doc.spaceId,
      kind: doc.kind,
      tags: doc.tags,
    },
    spaces,
  );
  assertSyncDocumentNotTrashed(doc);

  const patch = op.patch;
  const nextSpaceId = patch.spaceId ?? doc.spaceId;
  if (patch.spaceId !== undefined) {
    const exists = spaces.some((s) => s.id === patch.spaceId);
    if (!exists) {
      throw new InkadeError("NOT_FOUND", `Space not found: ${patch.spaceId}`);
    }
  }

  const tagSet = new Set(doc.tags);
  for (const removed of patch.removeTags ?? []) {
    tagSet.delete(removed);
  }
  for (const added of patch.addTags ?? []) {
    tagSet.add(added);
  }
  const nextTags = [...tagSet];

  assertScope(
    principal.scope,
    "write",
    {
      spaceId: nextSpaceId,
      kind: doc.kind,
      tags: nextTags,
    },
    spaces,
  );

  let nextProperties: Record<string, unknown> | undefined;
  if (patch.propertiesPatch !== undefined || patch.spaceId !== undefined) {
    const mergedProps: Record<string, unknown> = { ...doc.properties };
    if (patch.propertiesPatch) {
      for (const [key, value] of Object.entries(patch.propertiesPatch)) {
        if (value === null) {
          delete mergedProps[key];
        } else {
          mergedProps[key] = value;
        }
      }
    }
    nextProperties = await validateDocumentProperties(
      deps.propertySchemaRepo,
      workspaceId,
      nextSpaceId,
      mergedProps,
    );
  }

  const nextTriage = patch.triagePatch
    ? {
        ...(doc.triage ?? {}),
        ...patch.triagePatch,
      }
    : undefined;

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const updated = await deps.documentRepo.updateDocument(
    workspaceId,
    doc.id,
    {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.docStatus !== undefined ? { docStatus: patch.docStatus } : {}),
      ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.addTags !== undefined || patch.removeTags !== undefined
        ? { tags: nextTags }
        : {}),
      ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
      ...(nextTriage !== undefined ? { triage: nextTriage } : {}),
      changeSummary: "offline_patch_meta",
    },
    { actorType, actorId },
  );

  if (patch.syncBacklinks && patch.title !== undefined && patch.title !== doc.title) {
    await syncRenamedDocumentBacklinks(
      {
        repos: {
          tx: deps.tx,
          spaceRepo: deps.spaceRepo,
          propertySchemaRepo: deps.propertySchemaRepo,
          documentRepo: deps.documentRepo,
          outlineRepo: deps.outlineRepo,
          revisionLinkRepo: deps.revisionLinkRepo,
        },
      },
      principal,
      doc.id,
      doc,
      updated.title,
      spaces,
    );
  }

  return {
    status: "applied",
    canonicalEntityId: updated.id,
    canonicalDocumentId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

async function handleDocumentTrash(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { kind: "document.trash" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "soft_delete");

  if (doc.trashedAt !== null) {
    return {
      status: "applied",
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }
  const trashed = await deps.documentRepo.trashDocument(workspaceId, doc.id);
  return {
    status: "applied",
    canonicalEntityId: trashed.id,
    canonicalDocumentId: trashed.id,
    newVersion: trashed.version,
    entity: trashed,
    mutated: true,
  };
}

async function handleDocumentRestore(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { kind: "document.restore" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");

  if (doc.trashedAt === null) {
    return {
      status: "applied",
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }
  const restored = await deps.documentRepo.restoreDocument(workspaceId, doc.id);
  return {
    status: "applied",
    canonicalEntityId: restored.id,
    canonicalDocumentId: restored.id,
    newVersion: restored.version,
    entity: restored,
    mutated: true,
  };
}

async function handleMarkdownTaskPatch(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  op: Extract<SyncDocumentOp, { kind: "markdown_task.patch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");
  assertSyncDocumentNotTrashed(doc);

  const docRows = await deps.outlineRepo.listDocumentTasks(workspaceId, {
    sourceEngine: "markdown",
    // Scope the window to this document. It used to be a 500-row window across the whole space
    // (`completed ASC, scheduledDate ASC, ...`), so tasks beyond it — completed or future-dated —
    // fell outside the window and the offline patch was rejected NOT_FOUND forever.
    documentId: doc.id,
    limit: MARKDOWN_TASK_PATCH_SCAN_LIMIT,
  });
  const matched =
    docRows.find(
      (row) =>
        row.task.blockKey === op.selector.blockKey &&
        (op.selector.lineIndex === undefined || row.task.lineIndex === op.selector.lineIndex),
    ) ??
    docRows.find((row) => row.task.blockKey === op.selector.blockKey) ??
    docRows.find(
      (row) =>
        row.task.title === op.selector.title &&
        (op.selector.lineIndex === undefined || row.task.lineIndex === op.selector.lineIndex),
    ) ??
    docRows.find((row) => row.task.title === op.selector.title);

  if (!matched) {
    throw new InkadeError(
      "NOT_FOUND",
      `Markdown task not found in ${doc.id} (blockKey=${op.selector.blockKey}, title=${op.selector.title})`,
    );
  }

  const adapter = new MarkdownTaskEngineAdapter(deps.outlineRepo, deps.documentService);
  const patched = await adapter.updateTask({
    principal,
    indexed: matched.task,
    input: op.patch,
  });
  const latestDoc = await deps.documentRepo.getDocumentById(workspaceId, doc.id);
  return {
    status: "applied",
    canonicalEntityId: doc.id,
    canonicalDocumentId: doc.id,
    newVersion: latestDoc?.version ?? patched.document?.version ?? doc.version,
    entity: patched,
    mutated: true,
  };
}

export async function handleDocumentSyncOp(
  deps: SyncDocumentHandlerDeps,
  principal: Principal,
  clientId: string,
  op: SyncDocumentOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "document.create":
      return handleDocumentCreate(deps, principal, clientId, op);
    case "document.update_content":
      return handleDocumentUpdateContent(deps, principal, op);
    case "document.patch_meta":
      return handleDocumentPatchMeta(deps, principal, op);
    case "document.trash":
      return handleDocumentTrash(deps, principal, op);
    case "document.restore":
      return handleDocumentRestore(deps, principal, op);
    case "markdown_task.patch":
      return handleMarkdownTaskPatch(deps, principal, op);
  }
}
