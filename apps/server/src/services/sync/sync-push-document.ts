import {
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  type DocumentRecord,
} from "@inkade/core";
import type { SyncClientIdAliasKey } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { syncRenamedDocumentBacklinks } from "../document/backlinks.ts";
import {
  planDocumentCreateWrite,
  validateAndNormalizeDocumentProperties,
} from "../document/write-validation.ts";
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
  type PreparedStagedBody,
} from "./sync-push-document-helpers.ts";
import { handleDocumentUpdateContent } from "./sync-push-document-merge.ts";

export type { SyncDocumentOp };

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
    !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: payload.spaceId }, spaces)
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
            entityType: "document",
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
          entityType: "document",
          clientEntityId: op.entityId,
          canonicalEntityId: canonicalDoc.id,
        });
        if (payload.referencedAttachmentIds && payload.referencedAttachmentIds.length > 0) {
          await bindReferencedAttachments(
            deps,
            principal,
            canonicalDoc,
            payload.referencedAttachmentIds,
            canonicalDoc.contentMarkdown,
            undefined,
            op.entityId,
          );
        }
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

  const existingSameId = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (existingSameId) {
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      {
        entityType: "document",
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
        status: "applied",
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
      visibility: "user",
      trustTier: planned.trustTier,
      unreadAgentUpdate: principal.kind === "token",
      changeSummary: "offline_create",
    },
  );

  await bindReferencedAttachments(
    deps,
    principal,
    created,
    referencedAttachmentIds,
    contentMarkdown,
  );

  if (created.kind === "outline") {
    await deps.kernel.proseTree.ensureOutlineBaselineRevision(created);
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

function buildMetadataVersionConflictResult(
  doc: DocumentRecord,
  baseVersion: number,
): SyncOpHandledResult {
  const editedByType =
    doc.lastEditedByType === "human" || doc.lastEditedByType === "agent"
      ? doc.lastEditedByType
      : undefined;
  return {
    status: "conflict",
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
    ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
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
      !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: patch.spaceId }, spaces))
  ) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${patch.spaceId}`);
  }

  const tagSet = new Set(doc.tags);
  for (const removed of patch.removeTags ?? []) tagSet.delete(removed);
  for (const added of patch.addTags ?? []) tagSet.add(added);
  const nextTags = [...tagSet];

  for (const added of patch.addTags ?? []) {
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: nextSpaceId, tags: [added], trustTier: doc.trustTier },
      spaces,
    );
  }
  assertScope(
    principal.scope,
    "write",
    { entityType: "document", spaceId: nextSpaceId, tags: nextTags, trustTier: doc.trustTier },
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
    status: "applied",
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
): Promise<SyncOpHandledResult> {
  switch (op.op) {
    case "object.upsert":
      return handleDocumentCreate(deps, principal, aliasKey, op, stagedBody);
    case "prose.patch":
      return handleDocumentUpdateContent(deps, principal, op, stagedBody);
    case "object.patch":
      return handleDocumentPatchMeta(deps, principal, op);
    case "object.lifecycle":
      if (op.transition === "trash") return handleDocumentTrash(deps, principal, op);
      if (op.transition === "restore") return handleDocumentRestore(deps, principal, op);
      if (op.transition === "hard_delete") return handleDocumentHardDelete(deps, principal, op);
      throw new InkadeError("VALIDATION_ERROR", `Unsupported document lifecycle transition "${op.transition}"`);
  }
}
