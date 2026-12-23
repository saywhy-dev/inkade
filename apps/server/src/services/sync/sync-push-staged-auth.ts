import {
  asDocumentId,
  deduplicateTags,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  isInkadeError,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  TOKEN_PERMISSIONS,
  trashGenerationSchema,
  type ContentTrustTier,
  type InkadeErrorCode,
  type Space,
  type SpaceId,
  type SyncMutationOp,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  assertCreateScope,
  assertNewInlineTagsAllowed,
  authorizeDocumentCreatePreflight,
  planDocumentCreateWrite,
  resolveEffectiveDocumentTags,
} from "../document/write-validation.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
} from "../scope-guard.ts";
import { assertNoProtectedSyncFields } from "./protected-fields.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
  resolveSyncActorMeta,
  type PreparedStagedBody,
} from "./sync-push-document-helpers.ts";
import type {
  PendingDocumentTargetState,
  SyncGroupPrepareContext,
} from "./sync-push-inline-refs.ts";

export interface DailyRedirectTarget {
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
  readonly dailyDate: string;
}

export type DocumentPreflightResult =
  | {
      readonly kind: "authorized";
      readonly targetDocId: string;
      readonly redirectTo?: DailyRedirectTarget | undefined;
      readonly createdTarget?:
        | (Extract<PendingDocumentTargetState, { kind: "present" }> & {
            readonly trustTier: ContentTrustTier;
          })
        | undefined;
      readonly nextTags?: readonly string[] | undefined;
    }
  | { readonly kind: "ignored" }
  | {
      readonly kind: "denied";
      readonly errorCode: InkadeErrorCode;
      readonly message: string;
    };

/** Shared daily-redirect tag scope check used by both preflight and commit. */
export function assertDailyRedirectTagsAllowed(
  principal: Principal,
  spaceId: SpaceId,
  existingTags: readonly string[],
  incomingTags: readonly string[] | undefined,
  trustTier: ContentTrustTier | undefined,
  spaces: readonly Space[],
): string[] | undefined {
  if (!incomingTags || incomingTags.length === 0) return undefined;
  const existingTagSet = new Set(existingTags);
  const addedTags = deduplicateTags(incomingTags).filter((tag) => !existingTagSet.has(tag));
  if (addedTags.length === 0) return undefined;

  const trust = trustTier !== undefined ? { trustTier } : {};
  for (const tag of addedTags) {
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId, tags: [tag], ...trust },
      spaces,
    );
  }
  const nextTags = deduplicateTags([...existingTags, ...addedTags]);
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId, tags: nextTags, ...trust },
    spaces,
  );
  return nextTags;
}

async function loadPendingOrExistingDocumentTarget(
  kernel: InkadeDbKernel,
  workspaceId: WorkspaceId,
  docId: string,
  groupContext?: SyncGroupPrepareContext,
): Promise<PendingDocumentTargetState | null> {
  if (groupContext) {
    const cached = groupContext.pendingDocumentTargets.get(docId);
    if (cached !== undefined) return cached;
  }
  const doc = await kernel.proseTree.getDocumentById(workspaceId, asDocumentId(docId));
  if (!doc) return null;
  return {
    kind: "present",
    spaceId: doc.spaceId,
    tags: doc.tags,
    trustTier: doc.trustTier,
    docKind: doc.kind,
    trashed: doc.trashedAt !== null,
  };
}

function removePendingDailyDoc(groupContext: SyncGroupPrepareContext, docId: string): void {
  for (const [dateKey, mappedId] of groupContext.pendingDailyDocIdByDate.entries()) {
    if (mappedId === docId) {
      groupContext.pendingDailyDocIdByDate.delete(dateKey);
    }
  }
}

function buildDocScopeTarget(
  target: Extract<PendingDocumentTargetState, { kind: "present" }>,
  spaceId: SpaceId = target.spaceId,
  tags: readonly string[] = target.tags,
) {
  return {
    entityType: "document" as const,
    spaceId,
    tags,
    ...(target.trustTier !== undefined ? { trustTier: target.trustTier } : {}),
  };
}

async function preflightDocumentUpsert(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>,
  groupContext?: SyncGroupPrepareContext,
): Promise<DocumentPreflightResult> {
  const workspaceId = principal.workspaceId;
  assertNoProtectedSyncFields(op);
  assertSyncDeterministicId(ID_PREFIXES.document, op.entityId, "document.upsert");

  const spaces = await getAllWorkspaceSpaces(kernel, workspaceId);
  const targetSpace = spaces.find((s) => s.id === op.payload.spaceId);
  if (
    !targetSpace ||
    !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: op.payload.spaceId }, spaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${op.payload.spaceId}`);
  }

  const dailyDate = op.payload.dailyDate;
  if (dailyDate) {
    const existingDailyId =
      groupContext?.pendingDailyDocIdByDate.get(dailyDate) ??
      (await kernel.proseTree.findActiveDailyDocumentId(workspaceId, dailyDate));
    if (existingDailyId && existingDailyId !== op.entityId) {
      const canonical = await loadPendingOrExistingDocumentTarget(
        kernel,
        workspaceId,
        existingDailyId,
        groupContext,
      );
      if (canonical?.kind === "uncertain") {
        throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
      }
      if (canonical?.kind === "present" && !canonical.trashed) {
        assertVisibleThenScope(
          principal,
          "write",
          buildDocScopeTarget(canonical),
          spaces,
          `Document not found: ${op.entityId}`,
        );
        const nextTags = assertDailyRedirectTagsAllowed(
          principal,
          canonical.spaceId,
          canonical.tags,
          op.payload.tags,
          canonical.trustTier,
          spaces,
        );
        return {
          kind: "authorized",
          targetDocId: existingDailyId,
          redirectTo: {
            clientEntityId: op.entityId,
            canonicalEntityId: existingDailyId,
            dailyDate,
          },
          ...(nextTags !== undefined ? { nextTags } : {}),
        };
      }
    }
  }

  const existingSameId = await loadPendingOrExistingDocumentTarget(
    kernel,
    workspaceId,
    op.entityId,
    groupContext,
  );
  if (existingSameId?.kind === "uncertain") {
    throw new InkadeError(
      "CONFLICT",
      `Document ID "${op.entityId}" conflicts with an existing document`,
    );
  }
  if (existingSameId?.kind === "present") {
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      buildDocScopeTarget(existingSameId),
      spaces,
    );
    if (!access.allowed) {
      throw new InkadeError(
        "CONFLICT",
        `Document ID "${op.entityId}" conflicts with an existing document`,
      );
    }
    return { kind: "ignored" };
  }

  const { actorType } = resolveSyncActorMeta(principal);
  const baseInput = {
    spaceId: op.payload.spaceId,
    kind: op.payload.kind,
    tags: op.payload.tags,
    properties: op.payload.properties,
    sourceUrl: op.payload.sourceUrl,
    sourceMeta: op.payload.sourceMeta,
    actorType,
    allSpaces: spaces,
    enforceTrustTierWrite: true,
  };
  const planned =
    op.payload.contentMarkdown !== undefined
      ? await planDocumentCreateWrite(kernel, principal, {
          ...baseInput,
          contentMarkdown: op.payload.contentMarkdown,
        })
      : await authorizeDocumentCreatePreflight(kernel, principal, baseInput, {
          deferInlineOnlyTags: op.payload.contentBlobSha256 !== undefined,
        });
  const projectedTags =
    op.payload.contentMarkdown !== undefined
      ? resolveEffectiveDocumentTags(op.payload.tags, op.payload.contentMarkdown)
      : deduplicateTags(op.payload.tags ?? []);
  return {
    kind: "authorized",
    targetDocId: op.entityId,
    createdTarget: {
      kind: "present",
      spaceId: op.payload.spaceId,
      tags: projectedTags,
      trustTier: planned.trustTier,
      docKind: op.payload.kind,
      trashed: false,
    },
  };
}

async function preflightProsePatch(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "prose.patch" }>,
  groupContext?: SyncGroupPrepareContext,
): Promise<DocumentPreflightResult> {
  assertNoProtectedSyncFields(op);
  const target = await loadPendingOrExistingDocumentTarget(
    kernel,
    principal.workspaceId,
    op.documentId,
    groupContext,
  );
  if (!target || target.kind !== "present") {
    throw new InkadeError("NOT_FOUND", "Document not found");
  }
  const spaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  assertVisibleThenScope(
    principal,
    "write",
    buildDocScopeTarget(target),
    spaces,
    "Document not found",
  );
  if (target.trashed) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${op.documentId}" is in trash and must be restored before updating`,
    );
  }
  return { kind: "authorized", targetDocId: op.documentId };
}

/**
 * Lock-free authorization before any staged blob read. Expected `InkadeError` denials travel
 * into `commit` as typed data so replay-first semantics and error precedence remain intact.
 */
export async function preflightStagedDocumentOp(
  kernel: InkadeDbKernel,
  principal: Principal,
  op:
    | Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>
    | Extract<SyncMutationOp, { op: "prose.patch" }>,
  groupContext?: SyncGroupPrepareContext,
): Promise<DocumentPreflightResult> {
  try {
    if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
      return await preflightProsePatch(kernel, principal, op, groupContext);
    }
    return await preflightDocumentUpsert(kernel, principal, op, groupContext);
  } catch (err) {
    if (isInkadeError(err)) {
      return { kind: "denied", errorCode: err.code, message: err.message };
    }
    throw err;
  }
}

export async function recordPendingDocumentUpsertState(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>,
  preflight: DocumentPreflightResult,
  stagedBody: PreparedStagedBody,
  groupContext: SyncGroupPrepareContext,
): Promise<void> {
  if (preflight.kind === "ignored") return;
  if (preflight.kind === "denied") {
    groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
    return;
  }
  const bodyFailed =
    stagedBody.kind === "missing" ||
    stagedBody.kind === "hash_mismatch" ||
    stagedBody.kind === "budget_exceeded" ||
    stagedBody.kind === "body_too_large" ||
    stagedBody.kind === "denied";
  if (preflight.redirectTo) {
    if (bodyFailed) {
      groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
      groupContext.pendingDocumentTargets.set(preflight.redirectTo.canonicalEntityId, {
        kind: "uncertain",
      });
      return;
    }
    groupContext.pendingAliases.set(`document:${preflight.redirectTo.clientEntityId}`, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      clientEntityId: preflight.redirectTo.clientEntityId,
      canonicalEntityId: preflight.redirectTo.canonicalEntityId,
    });
    groupContext.pendingDailyDocIdByDate.set(
      preflight.redirectTo.dailyDate,
      preflight.redirectTo.canonicalEntityId,
    );
    if (preflight.nextTags !== undefined) {
      const existing = await loadPendingOrExistingDocumentTarget(
        kernel,
        principal.workspaceId,
        preflight.redirectTo.canonicalEntityId,
        groupContext,
      );
      if (existing?.kind === "present") {
        groupContext.pendingDocumentTargets.set(preflight.redirectTo.canonicalEntityId, {
          ...existing,
          tags: preflight.nextTags,
        });
      }
    }
    return;
  }
  if (!preflight.createdTarget) return;
  if (bodyFailed) {
    groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
    return;
  }
  const effectiveMarkdown =
    stagedBody.kind === "resolved" ? stagedBody.markdown : op.payload.contentMarkdown;
  const effectiveTags = resolveEffectiveDocumentTags(op.payload.tags, effectiveMarkdown);
  try {
    const spaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
    const { actorType } = resolveSyncActorMeta(principal);
    assertCreateScope(
      principal,
      {
        spaceId: preflight.createdTarget.spaceId,
        kind: preflight.createdTarget.docKind,
        tags: op.payload.tags,
        properties: op.payload.properties,
        sourceUrl: op.payload.sourceUrl,
        sourceMeta: op.payload.sourceMeta,
        actorType,
        allSpaces: spaces,
        enforceTrustTierWrite: true,
      },
      effectiveTags,
      preflight.createdTarget.trustTier,
    );
    assertNewInlineTagsAllowed(
      principal,
      preflight.createdTarget.spaceId,
      [],
      effectiveMarkdown,
      spaces,
      { trustTier: preflight.createdTarget.trustTier },
    );
  } catch (err) {
    if (isInkadeError(err)) {
      groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
      return;
    }
    throw err;
  }
  groupContext.pendingDocumentTargets.set(op.entityId, {
    ...preflight.createdTarget,
    tags: effectiveTags,
  });
  if (op.payload.dailyDate) {
    groupContext.pendingDailyDocIdByDate.set(op.payload.dailyDate, op.entityId);
  }
}

export async function recordPendingDocumentPatchState(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.patch"; entityType: "document" }>,
  groupContext: SyncGroupPrepareContext,
): Promise<void> {
  try {
    assertNoProtectedSyncFields(op);
    const target = await loadPendingOrExistingDocumentTarget(
      kernel,
      principal.workspaceId,
      op.entityId,
      groupContext,
    );
    if (!target || target.kind !== "present" || target.trashed) {
      groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
      return;
    }
    const spaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
    assertVisibleThenScope(
      principal,
      "write",
      buildDocScopeTarget(target),
      spaces,
      "Document not found",
    );
    const nextSpaceId = op.patch.spaceId ?? target.spaceId;
    if (
      op.patch.spaceId !== undefined &&
      (!spaces.some((s) => s.id === op.patch.spaceId) ||
        !hasScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: op.patch.spaceId },
          spaces,
        ))
    ) {
      throw new InkadeError("NOT_FOUND", `Space not found: ${op.patch.spaceId}`);
    }
    const tagSet = new Set(target.tags);
    if (op.patch.removeTags) {
      for (const removed of op.patch.removeTags) tagSet.delete(removed);
    }
    if (op.patch.addTags) {
      for (const added of op.patch.addTags) {
        tagSet.add(added);
        assertScope(
          principal.scope,
          "write",
          buildDocScopeTarget(target, nextSpaceId, [added]),
          spaces,
        );
      }
    }
    const nextTags = [...tagSet];
    assertScope(
      principal.scope,
      "write",
      buildDocScopeTarget(target, nextSpaceId, nextTags),
      spaces,
    );
    groupContext.pendingDocumentTargets.set(op.entityId, {
      ...target,
      spaceId: nextSpaceId,
      tags: nextTags,
    });
  } catch (err) {
    if (isInkadeError(err)) {
      groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
      return;
    }
    throw err;
  }
}

export async function recordPendingDocumentLifecycleState(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.lifecycle"; entityType: "document" }>,
  groupContext: SyncGroupPrepareContext,
): Promise<void> {
  try {
    const target = await loadPendingOrExistingDocumentTarget(
      kernel,
      principal.workspaceId,
      op.entityId,
      groupContext,
    );
    if (!target || target.kind !== "present") {
      groupContext.pendingDocumentTargets.set(
        op.entityId,
        op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete && !target && hasUnrestrictedEntityReadScope(principal)
          ? { kind: "deleted" }
          : { kind: "uncertain" },
      );
      return;
    }
    const spaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
    if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash) {
      assertVisibleThenScope(
        principal,
        "soft_delete",
        buildDocScopeTarget(target),
        spaces,
        "Document not found",
      );
      groupContext.pendingDocumentTargets.set(op.entityId, { ...target, trashed: true });
      removePendingDailyDoc(groupContext, op.entityId);
      return;
    }
    if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) {
      assertVisibleThenScope(
        principal,
        "write",
        buildDocScopeTarget(target),
        spaces,
        "Document not found",
      );
      groupContext.pendingDocumentTargets.set(op.entityId, { ...target, trashed: false });
      return;
    }
    if (
      op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete &&
      principal.scope.permission === TOKEN_PERMISSIONS.byKey.Admin &&
      principal.scope.denyHardDelete === false &&
      trashGenerationSchema.safeParse(op.transitionParams?.expectedTrashGeneration).success
    ) {
      assertVisibleThenScope(
        principal,
        "hard_delete",
        buildDocScopeTarget(target),
        spaces,
        "Document not found",
      );
      groupContext.pendingDocumentTargets.set(op.entityId, { kind: "deleted" });
      removePendingDailyDoc(groupContext, op.entityId);
      return;
    }
    groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
  } catch (err) {
    if (isInkadeError(err)) {
      groupContext.pendingDocumentTargets.set(op.entityId, { kind: "uncertain" });
      return;
    }
    throw err;
  }
}
