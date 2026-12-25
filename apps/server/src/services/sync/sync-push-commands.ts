import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  formatDocumentMarkdownBudgetError,
  InkadeError,
  MARKDOWN_MERGE3_STATUSES,
  mergeMarkdownSafely,
  resolveSyncOpMetadata,
  sha256Hex,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  validateDocumentContentMarkdownBudget,
  type DocumentId,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type WorkspaceId,
} from "@inkade/core";
import { MarkdownBoundedParseLimitError } from "@inkade/core/compute-lite";
import type { SyncClientIdAliasKey } from "@inkade/db";
import { defineCommand } from "../../application/command-contract.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { ComputeJobError } from "../compute/compute-job-runner.ts";
import {
  GroupRollbackSignal,
  mapMutationErrorToRejectedResult,
} from "./sync-push-aliases.ts";
import { assertNoProtectedSyncFields } from "./protected-fields.ts";
import { handleDocumentSyncOp, type SyncDocumentOp } from "./sync-push-document.ts";
import {
  NO_PREPARED_STAGED_BODY,
  type PreparedStagedBody,
} from "./sync-push-document-helpers.ts";
import { handleEntitySyncOp } from "./sync-push-entities.ts";
import { handleOpenObjectSyncOp } from "./sync-push-open-objects.ts";
import type {
  PreparedDailyRedirectMarkdown,
  PreparedParsedMarkdown,
  PreparedSyncMergeMarkdown,
  PreparedSyncTaskOp,
  SyncEntityOp,
  SyncOpHandledResult,
  SyncOpenObjectOp,
  SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import { prepareSyncTaskOp } from "./sync-push-tasks.ts";
import { handleOutlineSyncOp, type SyncOutlineOp } from "./sync-push-outline.ts";
import {
  prepareSyncInlineRefs,
  syncInlineRefsKey,
  type PendingClientAlias,
  type SyncGroupPrepareContext,
} from "./sync-push-inline-refs.ts";
import {
  preflightStagedDocumentOp,
  recordPendingDocumentLifecycleState,
  recordPendingDocumentPatchState,
  recordPendingDocumentUpsertState,
} from "./sync-push-staged-auth.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import type { PreparedInlineBlobRefs } from "../inline-blob-refs.ts";
import type { SyncBlobGenerationReceipt, SyncBlobKey } from "./types.ts";

/** Post-commit effects stay local to this execution, never in the wire result or replay ledger. */
export interface SyncPushMutationOutcome {
  readonly result: SyncPushMutationResult;
  readonly mutated: boolean;
  readonly consumedBlobReceipt?: SyncBlobGenerationReceipt;
}

/** Position of a mutation inside an atomic `groupId` batch. */
export interface SyncMutationGroupPosition {
  readonly groupId: string;
  readonly index: number;
}

/** Shared, mutable byte counter for one atomic group's lock-free staged-body preparation. */
export interface PreparedBytesBudget {
  totalBytes: number;
  readonly maxBytes: number;
}

export interface SyncMutationCommandInput {
  readonly envelope: SyncMutationEnvelope;
  readonly idempotencyClientKey: string;
  readonly aliasKey: SyncClientIdAliasKey;
  /**
   * Preflight `sync_applied_mutations` probe result (`null` = probed, nothing cached). It only lets
   * lock-free preparation skip blob I/O; `commit` always rechecks the ledger under the write lock.
   */
  readonly replay?: SyncPushMutationResult | null | undefined;
  /** Present only when the mutation runs inside `CommandPipeline.runGroup`. */
  readonly group?: SyncMutationGroupPosition | undefined;
  /** Shared byte budget; only staged bodies that need I/O contribute to it. */
  readonly preparedBytesBudget?: PreparedBytesBudget | undefined;
  /** Sequential group preparation context for intra-group alias prediction & text overlay. */
  readonly groupContext?: SyncGroupPrepareContext | undefined;
  /** True when `documentId` is targeted by a later `prose.patch` sibling in the same atomic group. */
  readonly isDailyRedirectSuperseded?: ((documentId: string) => boolean) | undefined;
}

export interface SyncMutationCommandPrepared {
  readonly stagedBody: PreparedStagedBody;
  readonly inlineRefs: ReadonlyMap<string, PreparedInlineBlobRefs>;
  readonly preparedOp: SyncMutationOp;
  readonly parsedMarkdown?: PreparedParsedMarkdown | undefined;
  readonly taskOp?: PreparedSyncTaskOp | undefined;
  readonly prepareError?: unknown;
}

/** Narrow port the command needs from `SyncPushService`; keeps the ledger helpers private. */
export interface SyncPushCommandRuntime {
  readonly deps: SyncPushServiceDeps;
  loadReplayResult(
    workspaceId: WorkspaceId,
    idempotencyClientKey: string,
    mutationId: string,
  ): Promise<SyncPushMutationResult | null>;
  rewriteWithCurrentAliases(
    workspaceId: WorkspaceId,
    aliasKey: SyncClientIdAliasKey,
    op: SyncMutationOp,
    pendingAliases?: ReadonlyMap<string, PendingClientAlias>,
  ): Promise<SyncMutationOp>;
  materializeHandledResult(
    workspaceId: WorkspaceId,
    envelope: SyncMutationEnvelope,
    rewrittenOp: SyncMutationOp,
    handled: SyncOpHandledResult,
  ): Promise<SyncPushMutationResult>;
  persistAppliedOutcome(
    workspaceId: WorkspaceId,
    idempotencyClientKey: string,
    envelope: SyncMutationEnvelope,
    result: SyncPushMutationResult,
  ): Promise<void>;
}

function dispatchOperation(
  deps: SyncPushServiceDeps,
  principal: Principal,
  aliasKey: SyncClientIdAliasKey,
  op: SyncMutationOp,
  execCtx: ExecutionContext,
  stagedBody: PreparedStagedBody,
): Promise<SyncOpHandledResult> {
  const { entityType, serverGroup } = resolveSyncOpMetadata(op);
  if (serverGroup === "open_object" || entityType === CORE_ENTITY_TYPES.byKey.ObjectType) {
    return handleOpenObjectSyncOp(deps, principal, op as SyncOpenObjectOp);
  }
  if (serverGroup === "document") {
    return handleDocumentSyncOp(
      deps,
      principal,
      aliasKey,
      op as SyncDocumentOp,
      stagedBody,
      execCtx,
    );
  }
  if (serverGroup === "outline") {
    return handleOutlineSyncOp(deps, principal, op as SyncOutlineOp, execCtx);
  }
  return handleEntitySyncOp(deps, principal, op as SyncEntityOp, execCtx);
}

/**
 * The document a committed mutation actually wrote, if any. Outline ops report their document as
 * both the canonical entity and the canonical document, so one lookup covers documents + outlines.
 */
function resolveCommittedDocumentId(
  op: SyncMutationOp,
  handled: SyncOpHandledResult,
): DocumentId | null {
  if (handled.canonicalDocumentId !== undefined) return handled.canonicalDocumentId;
  if (
    resolveSyncOpMetadata(op).entityType === CORE_ENTITY_TYPES.byKey.Document &&
    handled.canonicalEntityId !== undefined
  ) {
    return asDocumentId(handled.canonicalEntityId);
  }
  return null;
}

/**
 * One Sync V2 Push mutation as a pipeline command.
 *
 * `prepare` runs lock-free: staged bodies are read, byte-counted and hash-verified there, and a
 * preflight replay hit skips blob I/O entirely. Expected body failures travel into `commit` as a
 * typed union instead of throwing early, so authorization, alias order and denied-target error
 * precedence stay inside the write lock. `commit` always rechecks the idempotency ledger under
 * that lock, so two concurrent prepares that both missed can never double-apply. Dispatch runs in
 * a nested savepoint: a single failure maps to a structured `rejected` result after its partial
 * writes roll back, so one bad mutation never aborts the rest of the batch. Inside `runGroup` the
 * same failure (or a `conflict`/`rejected` materialized result) escalates to `GroupRollbackSignal`,
 * rolling back every prior member and suppressing all of the group's post-commit effects.
 */
function collectPreparedInlineRefKeys(op: SyncMutationOp): readonly string[] {
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    return [syncInlineRefsKey("document", op.documentId)];
  }
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    return [syncInlineRefsKey("outline_node", op.nodeId)];
  }
  if (op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    const keys: string[] = [];
    for (const item of op.operations) {
      if (item.op === "create" && item.id) {
        keys.push(syncInlineRefsKey("outline_node", item.id));
      } else if (item.op === "update") {
        keys.push(syncInlineRefsKey("outline_node", item.nodeId));
      }
    }
    return keys;
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate && op.relation === CORE_ENTITY_TYPES.byKey.EntityComment) {
    return op.action === "create" && op.targetType && op.targetId
      ? [syncInlineRefsKey(op.targetType, op.targetId, op.entityId)]
      : [];
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    return [syncInlineRefsKey(op.entityType, op.entityId)];
  }
  return [];
}

function remapPreparedInlineRefs(
  inlineRefs: ReadonlyMap<string, PreparedInlineBlobRefs>,
  preparedOp: SyncMutationOp,
  rewrittenOp: SyncMutationOp,
): ReadonlyMap<string, PreparedInlineBlobRefs> {
  if (inlineRefs.size === 0) return inlineRefs;
  const beforeKeys = collectPreparedInlineRefKeys(preparedOp);
  const afterKeys = collectPreparedInlineRefKeys(rewrittenOp);
  if (beforeKeys.length === 0 || beforeKeys.length !== afterKeys.length) {
    return inlineRefs;
  }
  let copied: Map<string, PreparedInlineBlobRefs> | null = null;
  for (let i = 0; i < beforeKeys.length; i += 1) {
    const prevKey = beforeKeys[i];
    const nextKey = afterKeys[i];
    if (!prevKey || !nextKey || prevKey === nextKey || inlineRefs.has(nextKey)) continue;
    const entry = inlineRefs.get(prevKey);
    if (!entry) continue;
    copied ??= new Map(inlineRefs);
    copied.set(nextKey, entry);
  }
  return copied ?? inlineRefs;
}

type StagedDocumentOp =
  | Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>
  | Extract<SyncMutationOp, { op: "prose.patch" }>;

function extractStagedDocumentOp(
  op: SyncMutationOp,
): { readonly op: StagedDocumentOp; readonly rawSha256: string | undefined } | null {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return { op, rawSha256: op.payload.contentBlobSha256 };
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    return { op, rawSha256: op.contentBlobSha256 };
  }
  return null;
}

async function resolveInlineBodyOverflow(
  runtime: SyncPushCommandRuntime,
  principal: Principal,
  input: SyncMutationCommandInput,
  stagedOp: StagedDocumentOp,
  inlineCheck: Exclude<ReturnType<typeof validateDocumentContentMarkdownBudget>, { readonly ok: true }>,
): Promise<PreparedStagedBody> {
  const preflight = await preflightStagedDocumentOp(
    runtime.deps.kernel,
    principal,
    stagedOp,
    input.groupContext,
  );
  if (preflight.kind === "ignored") return { kind: "ignored" };
  const resultBody: PreparedStagedBody =
    preflight.kind === "denied"
      ? { kind: "denied", errorCode: preflight.errorCode, message: preflight.message }
      : { kind: "body_too_large", message: formatDocumentMarkdownBudgetError(inlineCheck) };
  if (stagedOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert && input.groupContext !== undefined) {
    await recordPendingDocumentUpsertState(
      runtime.deps.kernel,
      principal,
      stagedOp,
      preflight,
      resultBody,
      input.groupContext,
    );
  } else if (stagedOp.op === SYNC_OP_NAMES.byKey.ProsePatch && input.groupContext !== undefined) {
    input.groupContext.pendingDocumentTargets.set(stagedOp.documentId, { kind: "uncertain" });
  }
  return resultBody;
}

async function resolvePreparedStagedBody(
  runtime: SyncPushCommandRuntime,
  principal: Principal,
  input: SyncMutationCommandInput,
  op: SyncMutationOp,
): Promise<{ readonly stagedBody: PreparedStagedBody; readonly inlinePreflightAuthorized?: boolean }> {
  const extracted = extractStagedDocumentOp(op);
  if (!extracted) return { stagedBody: NO_PREPARED_STAGED_BODY };
  const stagedOp = extracted.op;
  const rawSha256 = extracted.rawSha256;
  if (!rawSha256) {
    const inlineMarkdown =
      stagedOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert
        ? stagedOp.payload.contentMarkdown
        : stagedOp.contentMarkdown;
    const inlineCheck =
      inlineMarkdown !== undefined
        ? validateDocumentContentMarkdownBudget(inlineMarkdown)
        : null;
    if (inlineCheck !== null && !inlineCheck.ok) {
      return {
        stagedBody: await resolveInlineBodyOverflow(runtime, principal, input, stagedOp, inlineCheck),
        inlinePreflightAuthorized: false,
      };
    }
    if (stagedOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert && input.groupContext !== undefined) {
      const preflight = await preflightStagedDocumentOp(
        runtime.deps.kernel,
        principal,
        stagedOp,
        input.groupContext,
      );
      await recordPendingDocumentUpsertState(
        runtime.deps.kernel,
        principal,
        stagedOp,
        preflight,
        NO_PREPARED_STAGED_BODY,
        input.groupContext,
      );
      // Reuse the pre-record preflight verdict: `recordPendingDocumentUpsertState` marks this doc
      // as present in `groupContext`, so a second preflight call would misclassify it as ignored.
      return {
        stagedBody: NO_PREPARED_STAGED_BODY,
        inlinePreflightAuthorized: preflight.kind === "authorized",
      };
    }
    return { stagedBody: NO_PREPARED_STAGED_BODY };
  }

  // Sync V3 accepts case-insensitive hex at ingress; normalize once before key construction and checks.
  const sha256 = rawSha256.toLowerCase();

  // Authorize target scope/visibility/trash/collision before any staged blob read.
  const preflight = await preflightStagedDocumentOp(
    runtime.deps.kernel,
    principal,
    stagedOp,
    input.groupContext,
  );
  if (preflight.kind === "denied") {
    const denied: PreparedStagedBody = {
      kind: "denied",
      errorCode: preflight.errorCode,
      message: preflight.message,
    };
    if (stagedOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert && input.groupContext !== undefined) {
      await recordPendingDocumentUpsertState(
        runtime.deps.kernel,
        principal,
        stagedOp,
        preflight,
        denied,
        input.groupContext,
      );
    } else if (stagedOp.op === SYNC_OP_NAMES.byKey.ProsePatch && input.groupContext !== undefined) {
      input.groupContext.pendingDocumentTargets.set(stagedOp.documentId, { kind: "uncertain" });
    }
    return { stagedBody: denied };
  }
  if (preflight.kind === "ignored") {
    return { stagedBody: { kind: "ignored" } };
  }

  const budget = input.preparedBytesBudget;
  let resultBody: PreparedStagedBody;
  if (budget !== undefined && budget.totalBytes >= budget.maxBytes) {
    resultBody = { kind: "budget_exceeded", sha256, maxBytes: budget.maxBytes };
  } else {
    const key: SyncBlobKey = Object.freeze({
      workspaceId: principal.workspaceId,
      actorKey: resolvePrincipalActorKey(principal),
      sha256,
    });
    const readResult = runtime.deps.blobReader
      ? await runtime.deps.blobReader.readAssembledUtf8(key)
      : null;
    if (readResult === null) {
      resultBody = { kind: "missing", sha256 };
    } else {
      const byteLength = Buffer.byteLength(readResult.markdown, "utf8");
      const exceedsBudget =
        budget !== undefined && budget.totalBytes + byteLength > budget.maxBytes;
      // Every actual staged read spends group preparation budget — including corrupt, over-domain,
      // and first-overflowing reads — so subsequent group members stop performing staged I/O.
      if (budget !== undefined) budget.totalBytes += byteLength;
      if (exceedsBudget) {
        resultBody = { kind: "budget_exceeded", sha256, maxBytes: budget.maxBytes };
      } else if (sha256Hex(readResult.markdown) !== sha256) {
        resultBody = { kind: "hash_mismatch", sha256 };
      } else {
        const bodyBudget = validateDocumentContentMarkdownBudget(readResult.markdown);
        if (!bodyBudget.ok) {
          resultBody = {
            kind: "body_too_large",
            sha256,
            message: formatDocumentMarkdownBudgetError(bodyBudget),
          };
        } else {
          resultBody = {
            kind: "resolved",
            sha256,
            markdown: readResult.markdown,
            byteLength,
            receipt: readResult.receipt,
            consumed: false,
          };
        }
      }
    }
  }

  if (stagedOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert && input.groupContext !== undefined) {
    await recordPendingDocumentUpsertState(
      runtime.deps.kernel,
      principal,
      stagedOp,
      preflight,
      resultBody,
      input.groupContext,
    );
  }
  return { stagedBody: resultBody };
}

async function prepareDailyRedirectMarkdown(
  kernel: SyncPushServiceDeps["kernel"],
  computeJobRunner: NonNullable<SyncPushServiceDeps["computeJobRunner"]>,
  workspaceId: WorkspaceId,
  op: Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }>,
  incomingContent: string,
): Promise<PreparedDailyRedirectMarkdown | undefined> {
  const dailyDate = op.payload.dailyDate;
  if (!dailyDate || incomingContent.trim().length === 0) return undefined;
  const existingDailyId = await kernel.proseTree.findActiveDailyDocumentId(workspaceId, dailyDate);
  if (!existingDailyId || existingDailyId === op.entityId) return undefined;
  const canonicalDoc = await kernel.proseTree.getDocumentById(workspaceId, existingDailyId);
  if (!canonicalDoc || canonicalDoc.kind === DOCUMENT_KINDS.byKey.Outline) return undefined;
  if (canonicalDoc.contentMarkdown.includes(incomingContent)) return undefined;
  const nextArticleContent =
    canonicalDoc.contentMarkdown.trim().length > 0
      ? `${canonicalDoc.contentMarkdown}\n\n${incomingContent}`
      : incomingContent;
  const parsedNext = await computeJobRunner.parseDocument(nextArticleContent, { priority: "interactive" });
  return {
    canonicalDocumentId: canonicalDoc.id,
    baseVersion: canonicalDoc.version,
    nextArticleContent,
    parsedNext,
  };
}

async function prepareMergeMarkdown(
  kernel: SyncPushServiceDeps["kernel"],
  computeJobRunner: NonNullable<SyncPushServiceDeps["computeJobRunner"]>,
  workspaceId: WorkspaceId,
  op: Extract<SyncMutationOp, { op: "prose.patch" }>,
  localMarkdown: string,
): Promise<PreparedSyncMergeMarkdown | undefined> {
  const serverDoc = await kernel.proseTree.getDocumentById(workspaceId, op.documentId);
  if (!serverDoc || serverDoc.trashedAt !== null || serverDoc.kind === DOCUMENT_KINDS.byKey.Outline) return undefined;
  if (serverDoc.version === op.baseVersion || serverDoc.version < op.baseVersion) return undefined;
  const ancestor = await kernel.proseTree.getRevision(serverDoc.id, op.baseVersion);
  if (!ancestor) return undefined;
  const baseContentSha256 = op.baseContentSha256.toLowerCase();
  if (sha256Hex(ancestor.contentMarkdown).toLowerCase() !== baseContentSha256) return undefined;
  const serverContentSha256 = sha256Hex(serverDoc.contentMarkdown).toLowerCase();
  const mergeRes = mergeMarkdownSafely(
    ancestor.contentMarkdown,
    localMarkdown,
    serverDoc.contentMarkdown,
  );
  const parsedMerged =
    mergeRes.status === MARKDOWN_MERGE3_STATUSES.byKey.Merged && mergeRes.mergedMarkdown !== localMarkdown
      ? await computeJobRunner.parseDocument(mergeRes.mergedMarkdown, { priority: "interactive" })
      : undefined;
  return {
    documentId: serverDoc.id,
    baseVersion: op.baseVersion,
    baseContentSha256,
    serverVersion: serverDoc.version,
    serverContentSha256,
    mergeRes,
    parsedMerged,
  };
}

async function prepareSyncDocumentMarkdown(
  kernel: SyncPushServiceDeps["kernel"],
  principal: Principal,
  computeJobRunner: SyncPushServiceDeps["computeJobRunner"],
  op: SyncMutationOp,
  stagedBody: PreparedStagedBody,
  groupContext?: SyncGroupPrepareContext,
  inlinePreflightAuthorized?: boolean,
): Promise<PreparedParsedMarkdown | undefined> {
  if (!computeJobRunner) return undefined;
  const extracted = extractStagedDocumentOp(op);
  if (!extracted) return undefined;
  const targetOp = extracted.op;
  let markdown: string | undefined;
  if (stagedBody.kind === "resolved") {
    markdown = stagedBody.markdown;
  } else if (stagedBody.kind === "none") {
    markdown =
      targetOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert
        ? targetOp.payload.contentMarkdown
        : targetOp.contentMarkdown;
  }
  if (typeof markdown !== "string" || markdown.length === 0) return undefined;
  if (stagedBody.kind === "none") {
    const authorized =
      inlinePreflightAuthorized !== undefined
        ? inlinePreflightAuthorized
        : (await preflightStagedDocumentOp(kernel, principal, targetOp, groupContext)).kind ===
          "authorized";
    if (!authorized) return undefined;
  }
  const parsed = await computeJobRunner.parseDocument(markdown, { priority: "interactive" });
  const dailyRedirect =
    targetOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert
      ? await prepareDailyRedirectMarkdown(
          kernel,
          computeJobRunner,
          principal.workspaceId,
          targetOp,
          markdown,
        )
      : undefined;
  const mergePreview =
    targetOp.op === SYNC_OP_NAMES.byKey.ProsePatch
      ? await prepareMergeMarkdown(
          kernel,
          computeJobRunner,
          principal.workspaceId,
          targetOp,
          markdown,
        )
      : undefined;
  return {
    markdown,
    parsed,
    ...(dailyRedirect !== undefined ? { dailyRedirect } : {}),
    ...(mergePreview !== undefined ? { mergePreview } : {}),
  };
}

export function createSyncMutationCommand(runtime: SyncPushCommandRuntime) {
  return defineCommand<
    SyncMutationCommandInput,
    SyncMutationCommandPrepared,
    SyncPushMutationOutcome
  >({
    kind: "sync.push_mutation",
    pokeReason: "sync_push",
    // SyncPushService.push() enqueues ONE poke with its batch `affectedSpaceIds` instead: a
    // workspace-wide poke from the pipeline would leak cross-space activity to restricted tokens.
    mutatesSync: false,
    prepare: async ({ kernel, principal, input }) => {
      if (kernel.tx.isInTransaction()) {
        throw new InkadeError(
          "INTERNAL_ERROR",
          "Sync Push staged-body preparation must run outside the write lock",
        );
      }
      // Short-circuit replayed members before projecting any pending aliases, lifecycle, metadata,
      // inline refs, or staged blob reads in mixed groups; commit still rechecks the ledger.
      const replay =
        input.replay !== undefined
          ? input.replay
          : await runtime.loadReplayResult(
              principal.workspaceId,
              input.idempotencyClientKey,
              input.envelope.mutationId,
            );
      if (replay !== null) {
        return {
          stagedBody: { kind: "preflight_replayed" },
          inlineRefs: new Map(),
          preparedOp: input.envelope.op,
        };
      }
      // Normalize persisted & pending group aliases before preparing staged bodies & inline blob refs.
      const rewrittenOp = await runtime.rewriteWithCurrentAliases(
        principal.workspaceId,
        input.aliasKey,
        input.envelope.op,
        input.groupContext?.pendingAliases,
      );
      const { stagedBody, inlinePreflightAuthorized } = await resolvePreparedStagedBody(
        runtime,
        principal,
        input,
        rewrittenOp,
      );
      if (stagedBody.kind === "denied" || stagedBody.kind === "body_too_large") {
        return { stagedBody, inlineRefs: new Map(), preparedOp: rewrittenOp };
      }
      if (input.groupContext !== undefined) {
        if (rewrittenOp.op === SYNC_OP_NAMES.byKey.ObjectPatch && rewrittenOp.entityType === CORE_ENTITY_TYPES.byKey.Document) {
          await recordPendingDocumentPatchState(
            runtime.deps.kernel,
            principal,
            rewrittenOp,
            input.groupContext,
          );
        } else if (
          rewrittenOp.op === SYNC_OP_NAMES.byKey.ObjectLifecycle &&
          rewrittenOp.entityType === CORE_ENTITY_TYPES.byKey.Document
        ) {
          await recordPendingDocumentLifecycleState(
            runtime.deps.kernel,
            principal,
            rewrittenOp,
            input.groupContext,
          );
        }
      }
      const inlineRefs = await prepareSyncInlineRefs(runtime.deps, principal, rewrittenOp, {
        ...(stagedBody.kind === "resolved" ? { stagedMarkdown: stagedBody.markdown } : {}),
        ...(input.groupContext !== undefined ? { groupContext: input.groupContext } : {}),
      });
      let parsedMarkdown: PreparedParsedMarkdown | undefined;
      let prepareError: unknown;
      try {
        parsedMarkdown = await prepareSyncDocumentMarkdown(
          kernel,
          principal,
          runtime.deps.computeJobRunner,
          rewrittenOp,
          stagedBody,
          input.groupContext,
          inlinePreflightAuthorized,
        );
      } catch (err) {
        if (err instanceof ComputeJobError || err instanceof MarkdownBoundedParseLimitError) {
          prepareError = err;
        } else {
          throw err;
        }
      }
      const taskOp =
        prepareError !== undefined ? undefined : await prepareSyncTaskOp(principal, rewrittenOp);
      return {
        stagedBody,
        inlineRefs,
        preparedOp: rewrittenOp,
        parsedMarkdown,
        ...(taskOp !== undefined ? { taskOp } : {}),
        ...(prepareError !== undefined ? { prepareError } : {}),
      };
    },
    commit: async ({ kernel, principal, input, prepared, execCtx }) => {
      // Never trust a preflight miss: a concurrent duplicate may have committed after `prepare`.
      const replay = await runtime.loadReplayResult(
        principal.workspaceId,
        input.idempotencyClientKey,
        input.envelope.mutationId,
      );
      if (replay !== null) return { result: replay, mutated: false };

      const rewrittenOp = await runtime.rewriteWithCurrentAliases(
        principal.workspaceId,
        input.aliasKey,
        input.envelope.op,
      );
      const inlineRefs = remapPreparedInlineRefs(
        prepared.inlineRefs,
        prepared.preparedOp,
        rewrittenOp,
      );
      let handled: SyncOpHandledResult;
      try {
        assertNoProtectedSyncFields(input.envelope.op);
        assertNoProtectedSyncFields(rewrittenOp);
        if (prepared.prepareError !== undefined) {
          throw prepared.prepareError instanceof Error
            ? prepared.prepareError
            : new InkadeError(
                "INTERNAL_ERROR",
                typeof prepared.prepareError === "string"
                  ? prepared.prepareError
                  : "Sync mutation prepare error",
              );
        }
        handled = await kernel.withTx(() =>
          dispatchOperation(
            {
              ...runtime.deps,
              preparedInlineRefs: inlineRefs,
              ...(prepared.parsedMarkdown !== undefined
                ? { preparedParsedMarkdown: prepared.parsedMarkdown }
                : {}),
              ...(prepared.taskOp !== undefined
                ? { preparedTaskOp: prepared.taskOp }
                : {}),
              clientAliasKey: input.aliasKey,
              ...(input.isDailyRedirectSuperseded !== undefined
                ? { isDailyRedirectSuperseded: input.isDailyRedirectSuperseded }
                : {}),
            },
            principal,
            input.aliasKey,
            rewrittenOp,
            execCtx,
            prepared.stagedBody,
          ),
        );
      } catch (error) {
        const rejected = mapMutationErrorToRejectedResult(
          input.envelope.mutationId,
          rewrittenOp,
          error,
        );
        if (input.group !== undefined) {
          throw new GroupRollbackSignal(input.group.index, rejected);
        }
        return { result: rejected, mutated: false };
      }

      const result = await runtime.materializeHandledResult(
        principal.workspaceId,
        input.envelope,
        rewrittenOp,
        handled,
      );
      if (
        input.group !== undefined &&
        (result.status === SYNC_MUTATION_STATUSES.byKey.Conflict || result.status === SYNC_MUTATION_STATUSES.byKey.Rejected)
      ) {
        throw new GroupRollbackSignal(input.group.index, result);
      }
      await runtime.persistAppliedOutcome(
        principal.workspaceId,
        input.idempotencyClientKey,
        input.envelope,
        result,
      );
      // Offline/Clipper writes bypass every REST handler: the post-commit reindex trigger is the
      // only path that puts this content into the semantic/vector index, and a rolled-back batch
      // drops it together with the queue.
      if (handled.mutated) {
        const documentId = resolveCommittedDocumentId(rewrittenOp, handled);
        if (documentId !== null) {
          execCtx.postCommit?.enqueueDocumentIndex(principal.workspaceId, documentId);
        }
      }
      const body = prepared.stagedBody;
      if (body.kind === "resolved" && body.consumed &&
          (result.status === SYNC_MUTATION_STATUSES.byKey.Applied || result.status === SYNC_MUTATION_STATUSES.byKey.Merged || result.status === SYNC_MUTATION_STATUSES.byKey.Redirected)) {
        return { result, mutated: handled.mutated, consumedBlobReceipt: body.receipt };
      }
      return { result, mutated: handled.mutated };
    },
  });
}
