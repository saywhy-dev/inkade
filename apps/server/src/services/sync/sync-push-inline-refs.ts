import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  type ContentTrustTier,
  type CustomEntityType,
  type DocumentKind,
  type OpenEntityType,
  type Space,
  type SpaceId,
  type SyncMutationOp,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  prepareInlineBlobRefs,
  type PreparedInlineBlobRefs,
} from "../inline-blob-refs.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";

export function syncInlineRefsKey(
  entityType: OpenEntityType,
  entityId: string,
  sourceRefId?: string,
): string {
  return sourceRefId ? `${entityType}:${entityId}:${sourceRefId}` : `${entityType}:${entityId}`;
}

function collectStringsFromValue(value: unknown, out: string[], depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsFromValue(item, out, depth + 1);
    return;
  }
  if (isPlainRecord(value)) {
    for (const entry of Object.values(value)) {
      collectStringsFromValue(entry, out, depth + 1);
    }
  }
}

export interface PendingClientAlias {
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
}

export interface PendingOutlineNodeState {
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
}

export interface PendingCustomObjectState {
  readonly summary: string;
  readonly data: Record<string, unknown>;
}

export interface PendingCommentState {
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly bodyMarkdown: string;
}

export type PendingDocumentTargetState =
  | {
      readonly kind: "present";
      readonly spaceId: SpaceId;
      readonly tags: readonly string[];
      readonly trustTier?: ContentTrustTier | undefined;
      readonly docKind: DocumentKind;
      readonly trashed: boolean;
    }
  | { readonly kind: "deleted" }
  | { readonly kind: "uncertain" };

export interface SyncGroupPrepareContext {
  readonly pendingAliases: Map<string, PendingClientAlias>;
  readonly pendingDailyDocIdByDate: Map<string, string>;
  readonly pendingDocuments: Map<string, string | null>;
  readonly pendingDocumentTargets: Map<string, PendingDocumentTargetState>;
  readonly pendingOutlineNodes: Map<string, PendingOutlineNodeState | null>;
  readonly pendingTasks: Map<string, string | null>;
  readonly pendingComments: Map<string, PendingCommentState | null>;
  readonly pendingCustomObjects: Map<string, PendingCustomObjectState | null>;
}

export function createSyncGroupPrepareContext(): SyncGroupPrepareContext {
  return {
    pendingAliases: new Map(),
    pendingDailyDocIdByDate: new Map(),
    pendingDocuments: new Map(),
    pendingDocumentTargets: new Map(),
    pendingOutlineNodes: new Map(),
    pendingTasks: new Map(),
    pendingComments: new Map(),
    pendingCustomObjects: new Map(),
  };
}

function recordPendingLifecycleTombstone(
  groupContext: SyncGroupPrepareContext,
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
): void {
  if (op.transition !== SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete && op.transition !== SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete) return;
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    groupContext.pendingDocuments.set(op.entityId, null);
    for (const [dateKey, docId] of groupContext.pendingDailyDocIdByDate.entries()) {
      if (docId === op.entityId) groupContext.pendingDailyDocIdByDate.delete(dateKey);
    }
    return;
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    groupContext.pendingTasks.set(op.entityId, null);
    return;
  }
  groupContext.pendingCustomObjects.set(`${op.entityType}:${op.entityId}`, null);
}

async function prepareOutlineBatchRefs(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "outline.batch" }>,
  allSpaces: readonly Space[],
  out: Map<string, PreparedInlineBlobRefs>,
  groupContext?: SyncGroupPrepareContext,
): Promise<void> {
  for (const item of op.operations) {
    if (item.op === "delete") {
      groupContext?.pendingOutlineNodes.set(`${op.entityId}:${item.nodeId}`, null);
      continue;
    }
    if (item.op === "create") {
      if (!item.id) continue;
      const chunks = [item.contentMarkdown, item.noteMarkdown].filter(
        (s): s is string => typeof s === "string",
      );
      const prepared = await prepareInlineBlobRefs(kernel, principal, chunks, allSpaces);
      out.set(syncInlineRefsKey("outline_node", item.id), prepared);
      groupContext?.pendingOutlineNodes.set(`${op.entityId}:${item.id}`, {
        contentMarkdown: item.contentMarkdown ?? "",
        noteMarkdown: item.noteMarkdown ?? "",
      });
      continue;
    }
    if (item.op !== "update") continue;
    if (item.contentMarkdown === undefined && item.noteMarkdown === undefined) continue;
    const pendingKey = `${op.entityId}:${item.nodeId}`;
    const hasPending = groupContext?.pendingOutlineNodes.has(pendingKey) ?? false;
    const existing = hasPending
      ? (groupContext?.pendingOutlineNodes.get(pendingKey) ?? null)
      : await kernel.proseTree.getOutlineNodeById(op.entityId, item.nodeId);
    const mergedContent = item.contentMarkdown ?? existing?.contentMarkdown ?? "";
    const mergedNote = item.noteMarkdown ?? existing?.noteMarkdown ?? "";
    const previous = [existing?.contentMarkdown ?? "", existing?.noteMarkdown ?? ""];
    const prepared = await prepareInlineBlobRefs(
      kernel,
      principal,
      [mergedContent, mergedNote],
      allSpaces,
      [],
      previous,
    );
    out.set(syncInlineRefsKey("outline_node", item.nodeId), prepared);
    groupContext?.pendingOutlineNodes.set(pendingKey, {
      contentMarkdown: mergedContent,
      noteMarkdown: mergedNote,
    });
  }
}

async function prepareTaskRefs(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<SyncMutationOp, { op: "object.upsert" | "object.patch"; entityType: "task" }>,
  allSpaces: readonly Space[],
  out: Map<string, PreparedInlineBlobRefs>,
  groupContext?: SyncGroupPrepareContext,
): Promise<void> {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    const markdown = op.payload.descriptionMarkdown ?? "";
    const prepared = await prepareInlineBlobRefs(kernel, principal, [markdown], allSpaces);
    out.set(syncInlineRefsKey("task", op.entityId), prepared);
    if (!groupContext?.pendingTasks.has(op.entityId)) {
      groupContext?.pendingTasks.set(op.entityId, markdown);
    }
    return;
  }
  const hasPending = groupContext?.pendingTasks.has(op.entityId) ?? false;
  const existingDesc = hasPending
    ? (groupContext?.pendingTasks.get(op.entityId) ?? undefined)
    : (await kernel.work.getTaskById(principal.workspaceId, op.entityId))?.descriptionMarkdown;
  const patchObj = isPlainRecord(op.patch) ? op.patch : undefined;
  const rawDescription = patchObj?.descriptionMarkdown;
  const effectiveDescription =
    rawDescription === undefined
      ? (existingDesc ?? "")
      : typeof rawDescription === "string"
        ? rawDescription
        : "";
  const prevTexts = existingDesc ? [existingDesc] : [];
  const prepared = await prepareInlineBlobRefs(
    kernel,
    principal,
    [effectiveDescription],
    allSpaces,
    [],
    prevTexts,
  );
  out.set(syncInlineRefsKey("task", op.entityId), prepared);
  groupContext?.pendingTasks.set(op.entityId, effectiveDescription);
}

async function prepareCommentRefs(
  kernel: InkadeDbKernel,
  principal: Principal,
  op: Extract<Extract<SyncMutationOp, { op: "relation.mutate" }>, { relation: "entity_comment" }>,
  allSpaces: readonly Space[],
  out: Map<string, PreparedInlineBlobRefs>,
  groupContext?: SyncGroupPrepareContext,
): Promise<void> {
  if (op.action === "create") {
    if (!op.targetType || !op.targetId) return;
    const inputRecord: unknown = op.input;
    const body =
      isPlainRecord(inputRecord) && typeof inputRecord.bodyMarkdown === "string"
        ? inputRecord.bodyMarkdown
        : "";
    const prepared = await prepareInlineBlobRefs(kernel, principal, [body], allSpaces);
    out.set(syncInlineRefsKey(op.targetType, op.targetId, op.entityId), prepared);
    groupContext?.pendingComments.set(op.entityId, {
      targetType: op.targetType,
      targetId: op.targetId,
      bodyMarkdown: body,
    });
    return;
  }
  if (op.action === "update" && op.patch.bodyMarkdown !== undefined) {
    const hasPending = groupContext?.pendingComments.has(op.entityId) ?? false;
    const existing = hasPending
      ? (groupContext?.pendingComments.get(op.entityId) ?? null)
      : await kernel.object.getCommentById(principal.workspaceId, op.entityId);
    if (!existing) return;
    const prepared = await prepareInlineBlobRefs(
      kernel,
      principal,
      [op.patch.bodyMarkdown],
      allSpaces,
      [],
      [existing.bodyMarkdown],
    );
    out.set(syncInlineRefsKey(existing.targetType, existing.targetId, op.entityId), prepared);
    groupContext?.pendingComments.set(op.entityId, {
      targetType: existing.targetType,
      targetId: existing.targetId,
      bodyMarkdown: op.patch.bodyMarkdown,
    });
  }
}

async function resolveExistingDocumentMarkdown(
  kernel: InkadeDbKernel,
  workspaceId: WorkspaceId,
  docId: string,
  groupContext?: SyncGroupPrepareContext,
): Promise<string | undefined> {
  if (groupContext?.pendingDocuments.has(docId)) {
    return groupContext.pendingDocuments.get(docId) ?? undefined;
  }
  return (await kernel.proseTree.getDocumentById(workspaceId, asDocumentId(docId)))?.contentMarkdown;
}

async function prepareDocumentRefs(
  kernel: InkadeDbKernel,
  principal: Principal,
  op:
    | Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>
    | Extract<SyncMutationOp, { op: "prose.patch" }>,
  allSpaces: readonly Space[],
  stagedMarkdown: string | undefined,
  out: Map<string, PreparedInlineBlobRefs>,
  groupContext?: SyncGroupPrepareContext,
): Promise<void> {
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    const existingMarkdown = await resolveExistingDocumentMarkdown(
      kernel,
      principal.workspaceId,
      op.documentId,
      groupContext,
    );
    const localMarkdown = stagedMarkdown ?? op.contentMarkdown ?? "";
    const texts = existingMarkdown !== undefined ? [localMarkdown, existingMarkdown] : [localMarkdown];
    const previousTexts = existingMarkdown !== undefined ? [existingMarkdown] : [];
    const prepared = await prepareInlineBlobRefs(
      kernel,
      principal,
      texts,
      allSpaces,
      op.referencedAttachmentIds ?? [],
      previousTexts,
    );
    out.set(syncInlineRefsKey("document", op.documentId), prepared);
    groupContext?.pendingDocuments.set(op.documentId, localMarkdown);
    return;
  }

  const localMarkdown = stagedMarkdown ?? op.payload.contentMarkdown ?? "";
  let targetDocId: string | undefined;
  let targetMarkdown = await resolveExistingDocumentMarkdown(
    kernel,
    principal.workspaceId,
    op.entityId,
    groupContext,
  );
  if (targetMarkdown !== undefined) {
    targetDocId = op.entityId;
  } else if (op.payload.dailyDate) {
    const existingDailyId =
      groupContext?.pendingDailyDocIdByDate.get(op.payload.dailyDate) ??
      (await kernel.proseTree.findActiveDailyDocumentId(principal.workspaceId, op.payload.dailyDate));
    if (existingDailyId && existingDailyId !== op.entityId) {
      const canonicalMarkdown = await resolveExistingDocumentMarkdown(
        kernel,
        principal.workspaceId,
        existingDailyId,
        groupContext,
      );
      if (canonicalMarkdown !== undefined) {
        targetDocId = existingDailyId;
        targetMarkdown = canonicalMarkdown;
        groupContext?.pendingAliases.set(`document:${op.entityId}`, {
          entityType: "document",
          clientEntityId: op.entityId,
          canonicalEntityId: existingDailyId,
        });
        groupContext?.pendingDailyDocIdByDate.set(op.payload.dailyDate, existingDailyId);
      }
    }
  }
  const texts = targetMarkdown !== undefined ? [localMarkdown, targetMarkdown] : [localMarkdown];
  const previousTexts = targetMarkdown !== undefined ? [targetMarkdown] : [];
  const prepared = await prepareInlineBlobRefs(
    kernel,
    principal,
    texts,
    allSpaces,
    op.payload.referencedAttachmentIds ?? [],
    previousTexts,
  );
  out.set(syncInlineRefsKey("document", op.entityId), prepared);
  if (targetDocId && targetDocId !== op.entityId) {
    out.set(syncInlineRefsKey("document", targetDocId), prepared);
  } else if (targetDocId === undefined) {
    groupContext?.pendingDocuments.set(op.entityId, localMarkdown);
    if (op.payload.dailyDate) {
      groupContext?.pendingDailyDocIdByDate.set(op.payload.dailyDate, op.entityId);
    }
  }
}

async function loadPendingOrExistingCustomObject(
  kernel: InkadeDbKernel,
  workspaceId: WorkspaceId,
  entityType: CustomEntityType,
  entityId: string,
  groupContext?: SyncGroupPrepareContext,
): Promise<PendingCustomObjectState | null> {
  const stateKey = `${entityType}:${entityId}`;
  if (groupContext?.pendingCustomObjects.has(stateKey)) {
    return groupContext.pendingCustomObjects.get(stateKey) ?? null;
  }
  const rawExisting = await kernel.object.getObjectById(workspaceId, entityId, {
    scope: { includeTrashed: true, includeSystem: true },
  });
  if (
    !rawExisting ||
    rawExisting.deletedAt !== null ||
    rawExisting.typeId !== entityType ||
    rawExisting.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden
  ) {
    return null;
  }
  return { summary: rawExisting.summary, data: rawExisting.data };
}

async function prepareCustomObjectRefs(
  kernel: InkadeDbKernel,
  principal: Principal,
  entityType: CustomEntityType,
  op:
    | {
        readonly op: "object.upsert";
        readonly entityId: string;
        readonly payload: { readonly summary?: string | undefined; readonly data?: Record<string, unknown> | undefined };
      }
    | {
        readonly op: "object.patch";
        readonly entityId: string;
        readonly patch: { readonly summary?: string | undefined; readonly data?: Record<string, unknown> | undefined };
      },
  allSpaces: readonly Space[],
  out: Map<string, PreparedInlineBlobRefs>,
  groupContext?: SyncGroupPrepareContext,
): Promise<void> {
  const stateKey = `${entityType}:${op.entityId}`;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    const existing = await loadPendingOrExistingCustomObject(
      kernel,
      principal.workspaceId,
      entityType,
      op.entityId,
      groupContext,
    );
    const nextSummary = op.payload.summary !== undefined ? op.payload.summary : existing?.summary;
    const nextData = op.payload.data !== undefined ? op.payload.data : existing?.data;
    const chunks: string[] = [];
    if (nextSummary) chunks.push(nextSummary);
    if (nextData) collectStringsFromValue(nextData, chunks);
    const prevChunks: string[] = [];
    if (existing?.summary) prevChunks.push(existing.summary);
    if (existing?.data) collectStringsFromValue(existing.data, prevChunks);
    const prepared = await prepareInlineBlobRefs(kernel, principal, chunks, allSpaces, [], prevChunks);
    out.set(syncInlineRefsKey(entityType, op.entityId), prepared);
    groupContext?.pendingCustomObjects.set(stateKey, {
      summary: nextSummary ?? "",
      data: nextData ?? {},
    });
    return;
  }
  if (op.patch.summary === undefined && op.patch.data === undefined) return;
  const existing = await loadPendingOrExistingCustomObject(
    kernel,
    principal.workspaceId,
    entityType,
    op.entityId,
    groupContext,
  );
  const chunks: string[] = [];
  const nextSummary = op.patch.summary ?? existing?.summary ?? "";
  if (nextSummary) chunks.push(nextSummary);
  const nextData = op.patch.data ?? existing?.data ?? {};
  collectStringsFromValue(nextData, chunks);
  const prevChunks: string[] = [];
  if (existing?.summary) prevChunks.push(existing.summary);
  if (existing?.data) collectStringsFromValue(existing.data, prevChunks);
  const prepared = await prepareInlineBlobRefs(kernel, principal, chunks, allSpaces, [], prevChunks);
  out.set(syncInlineRefsKey(entityType, op.entityId), prepared);
  groupContext?.pendingCustomObjects.set(stateKey, {
    summary: nextSummary,
    data: nextData,
  });
}

export interface PrepareSyncInlineRefsOptions {
  readonly stagedMarkdown?: string | undefined;
  readonly groupContext?: SyncGroupPrepareContext | undefined;
}

/** Lock-free preparation of inline blob refs across all Sync V3 ops that accept markdown/text refs. */
export async function prepareSyncInlineRefs(
  deps: { readonly kernel: InkadeDbKernel },
  principal: Principal,
  op: SyncMutationOp,
  options?: PrepareSyncInlineRefsOptions,
): Promise<Map<string, PreparedInlineBlobRefs>> {
  const out = new Map<string, PreparedInlineBlobRefs>();
  const groupContext = options?.groupContext;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    if (groupContext) recordPendingLifecycleTombstone(groupContext, op);
    return out;
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  if (op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    await prepareOutlineBatchRefs(deps.kernel, principal, op, allSpaces, out, groupContext);
    return out;
  }
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    const chunks = [op.input.contentMarkdown, op.input.noteMarkdown].filter(
      (s): s is string => typeof s === "string",
    );
    const prepared = await prepareInlineBlobRefs(deps.kernel, principal, chunks, allSpaces);
    out.set(syncInlineRefsKey("outline_node", op.nodeId), prepared);
    if (groupContext) {
      const nodeState: PendingOutlineNodeState = {
        contentMarkdown: op.input.contentMarkdown ?? "",
        noteMarkdown: op.input.noteMarkdown ?? "",
      };
      groupContext.pendingOutlineNodes.set(`${op.entityId}:${op.nodeId}`, nodeState);
      const resolvedDailyId =
        groupContext.pendingDailyDocIdByDate.get(op.date) ??
        (await deps.kernel.proseTree.findActiveDailyDocumentId(principal.workspaceId, op.date));
      if (resolvedDailyId && resolvedDailyId !== op.entityId) {
        groupContext.pendingOutlineNodes.set(`${resolvedDailyId}:${op.nodeId}`, nodeState);
      }
    }
    return out;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    await prepareDocumentRefs(
      deps.kernel,
      principal,
      op,
      allSpaces,
      options?.stagedMarkdown,
      out,
      groupContext,
    );
    return out;
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate && op.relation === CORE_ENTITY_TYPES.byKey.EntityComment) {
    await prepareCommentRefs(deps.kernel, principal, op, allSpaces, out, groupContext);
    return out;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    switch (op.entityType) {
      case CORE_ENTITY_TYPES.byKey.Task:
        await prepareTaskRefs(deps.kernel, principal, op, allSpaces, out, groupContext);
        return out;
      case CORE_ENTITY_TYPES.byKey.Document:
        await prepareDocumentRefs(
          deps.kernel,
          principal,
          op,
          allSpaces,
          options?.stagedMarkdown,
          out,
          groupContext,
        );
        return out;
      case CORE_ENTITY_TYPES.byKey.ObjectType:
      case CORE_ENTITY_TYPES.byKey.Space:
      case CORE_ENTITY_TYPES.byKey.WorkflowState:
      case CORE_ENTITY_TYPES.byKey.Project:
      case CORE_ENTITY_TYPES.byKey.ProjectMilestone:
      case CORE_ENTITY_TYPES.byKey.DocumentTemplate:
      case CORE_ENTITY_TYPES.byKey.SavedView:
      case CORE_ENTITY_TYPES.byKey.WorkspaceTag:
      case CORE_ENTITY_TYPES.byKey.DocumentAsset:
        return out;
      default:
        await prepareCustomObjectRefs(
          deps.kernel,
          principal,
          op.entityType,
          op,
          allSpaces,
          out,
          groupContext,
        );
        return out;
    }
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    switch (op.entityType) {
      case CORE_ENTITY_TYPES.byKey.Task:
        await prepareTaskRefs(deps.kernel, principal, op, allSpaces, out, groupContext);
        return out;
      case CORE_ENTITY_TYPES.byKey.ObjectType:
      case CORE_ENTITY_TYPES.byKey.Project:
      case CORE_ENTITY_TYPES.byKey.Document:
      case CORE_ENTITY_TYPES.byKey.UserPreferences:
        return out;
      default:
        await prepareCustomObjectRefs(
          deps.kernel,
          principal,
          op.entityType,
          op,
          allSpaces,
          out,
          groupContext,
        );
        return out;
    }
  }
  return out;
}
