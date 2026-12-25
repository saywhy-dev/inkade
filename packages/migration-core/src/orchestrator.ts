import type { OpenEntityType, SyncMutationEnvelope, SyncMutationOp, SyncPushMutationResult, SyncPushRequest, SyncPushResponse } from "@inkade/core";
import {
  CORE_ENTITY_TYPES, ID_PREFIXES, SYNC_MUTATION_STATUSES, SYNC_OP_NAMES,
  buildSyncMigrationMutationId, buildSyncMutationEnvelope, buildSyncPushIdempotencyKey,
  createClientDeterministicId, isKnownSyncEntityType, packSyncPushBatches,
  remapSyncEntityReferences, resolveSyncPushConflictRemap, sha256Hex, validateSyncPushResponseCompatibility,
} from "@inkade/core/pure";
import {
  advanceCheckpointPhase, checkpointToAttachmentMap, checkpointToIdMap, createInitialCheckpoint,
  recordCommittedBatch, recordUploadedAttachment, validateMigrationCheckpoint,
  type MigrationCheckpoint, type MigrationCheckpointStore, type MigrationPhase,
} from "./checkpoint.ts";
import { rewriteMarkdownAttachmentsAndLinks, type RewriteMarkdownReferencesOptions } from "./markdown-attachment-rewriter.ts";
import {
  evaluateMigrationPreflight, type BlankRemoteSeedPolicy, type MigrationFieldIssue,
  type MigrationMode, type MigrationPreflightReport, type MigrationTargetPreflightInfo,
} from "./preflight.ts";
import { reconcileMigrationCounts, type MigrationReconciliationReport, type ReconcileEntitySnapshot } from "./reconcile.ts";
import { buildMergeCollisionPlan, getEntityDependencyTier, sortEntitiesTopologically, type MergeCollisionPlan, type TopologicalEntityNode } from "./topology.ts";

export type MigrationOrchestratorErrorCode =
  | "INVALID_CHECKPOINT" | "STORAGE_MIGRATION_REQUIRED" | "PROTOCOL_MISMATCH" | "MANIFEST_MISMATCH"
  | "PREFLIGHT_BLOCKED" | "PUSH_REJECTED" | "RECONCILIATION_MISMATCH" | "ADAPTER_ERROR";

export class MigrationOrchestratorError extends Error {
  readonly code: MigrationOrchestratorErrorCode;
  readonly checkpoint: MigrationCheckpoint | null;
  readonly phase: MigrationPhase | null;
  readonly preflight?: MigrationPreflightReport | undefined;
  readonly reconciliation?: MigrationReconciliationReport | undefined;
  readonly checkpointPersistError?: unknown;
  constructor(code: MigrationOrchestratorErrorCode, message: string, checkpoint: MigrationCheckpoint | null, options?: {
    readonly cause?: unknown; readonly preflight?: MigrationPreflightReport | undefined;
    readonly reconciliation?: MigrationReconciliationReport | undefined; readonly checkpointPersistError?: unknown;
  }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "MigrationOrchestratorError"; this.code = code; this.checkpoint = checkpoint; this.phase = checkpoint?.phase ?? null;
    this.preflight = options?.preflight; this.reconciliation = options?.reconciliation;
    if (options?.checkpointPersistError !== undefined) this.checkpointPersistError = options.checkpointPersistError;
  }
}

export interface MigrationEntityRecord extends TopologicalEntityNode {
  readonly markdown?: string | undefined; readonly groupId?: string | undefined;
}
export interface MigrationAttachmentRecord {
  readonly localId: string; readonly mappedId?: string | undefined; readonly filename: string;
  readonly mimeType?: string | undefined; readonly sha256?: string | undefined;
}
export interface TargetDocumentState {
  readonly version: number;
  readonly contentSha256?: string | undefined;
  readonly contentMarkdown?: string | undefined;
}
export interface MigrationOpBuildContext {
  readonly mode: MigrationMode; readonly targetWorkspaceId: string | null; readonly mappedEntityId: string;
  readonly idMap: ReadonlyMap<string, string>; readonly attachmentMap: ReadonlyMap<string, string>;
  readonly rewrittenMarkdown: string | undefined; readonly remappedData: Readonly<Record<string, unknown>> | undefined;
  readonly slugOverride: string | undefined; readonly keyPrefixOverride: string | undefined;
  readonly isRedirectRewrite?: boolean | undefined;
  readonly targetDocumentState?: TargetDocumentState | undefined;
}
export interface MigrationSourceAdapter {
  listEntities(): Promise<readonly MigrationEntityRecord[]>;
  buildMutationOps(record: MigrationEntityRecord, context: MigrationOpBuildContext): SyncMutationOp | readonly SyncMutationOp[] | null;
  listAttachments?(): Promise<readonly MigrationAttachmentRecord[]>;
  readAttachmentBytes?(localId: string): Promise<Uint8Array>;
}
export interface MigrationTargetPushContext { readonly idempotencyKey: string; readonly batchIndex: number; readonly tier: number; }
export interface MigrationTargetAttachmentInput {
  readonly localId: string; readonly mappedId: string; readonly idempotencyKey: string;
  readonly filename: string; readonly mimeType?: string | undefined; readonly sha256?: string | undefined; readonly bytes: Uint8Array;
}
export interface MigrationTargetAdapter {
  getPreflightInfo(): Promise<MigrationTargetPreflightInfo>;
  listEntities(): Promise<readonly MigrationEntityRecord[]>;
  pushBatch(request: SyncPushRequest, context: MigrationTargetPushContext): Promise<SyncPushResponse>;
  uploadAttachment?(input: MigrationTargetAttachmentInput): Promise<{ readonly remoteId: string }>;
  purgePristineSeeds?(documentIds: readonly string[]): Promise<void>;
}
export interface RunMigrationOrchestratorInput {
  readonly mode: MigrationMode; readonly runId: string; readonly clientId?: string | undefined;
  readonly blankRemoteSeedPolicy?: BlankRemoteSeedPolicy | undefined;
  readonly source: MigrationSourceAdapter; readonly target: MigrationTargetAdapter;
  readonly checkpointStore?: MigrationCheckpointStore | undefined; readonly checkpointKey?: string | undefined;
  readonly pushConcurrency?: number | undefined; readonly attachmentConcurrency?: number | undefined;
  readonly maxBatchSize?: number | undefined; readonly maxBatchBytes?: number | undefined;
  readonly minSupportedSchemaVersion?: number | undefined; readonly maxSupportedSchemaVersion?: number | undefined;
  readonly extraBlockingFields?: readonly MigrationFieldIssue[] | undefined; readonly extraLossyFields?: readonly MigrationFieldIssue[] | undefined;
  readonly markdownRewriteOptions?: RewriteMarkdownReferencesOptions | undefined;
  readonly ignoreEntityTypes?: ReadonlySet<string> | undefined; readonly extraToleratedEntityTypes?: ReadonlySet<string> | undefined; readonly nowIso?: (() => string) | undefined;
  readonly onPhaseChange?: ((phase: MigrationPhase, checkpoint: MigrationCheckpoint) => void) | undefined;
}
export interface MigrationOrchestratorResult {
  readonly mode: MigrationMode; readonly runId: string; readonly clientId: string; readonly targetWorkspaceId: string | null;
  readonly preflight: MigrationPreflightReport; readonly reconciliation: MigrationReconciliationReport;
  readonly committedMutations: number; readonly uploadedAttachments: number; readonly skippedAttachments: number;
  readonly idMap: ReadonlyMap<string, string>; readonly attachmentMap: ReadonlyMap<string, string>;
  readonly warnings: readonly string[]; readonly checkpoint: MigrationCheckpoint;
}

interface Runtime {
  readonly input: RunMigrationOrchestratorInput; readonly nowIso: () => string; readonly warnings: string[];
  checkpoint: MigrationCheckpoint; nextClientSeq: number; committedBatchCursor: number;
  newlyCommittedMutations: number; uploadedAttachments: number; skippedAttachments: number;
  readonly completedMutations: Set<string>; readonly completedAttachments: Set<string>;
  persist(): Promise<void>; setPhase(phase: MigrationPhase, detail?: string): Promise<void>;
}
interface TargetMeta { readonly entityType: string; readonly localId: string; readonly sentId: string; }

function affectedId(op: SyncMutationOp): string {
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) return op.documentId;
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) return op.nodeId;
  return op.entityId;
}
function toOpList(built: SyncMutationOp | readonly SyncMutationOp[]): readonly SyncMutationOp[] {
  return "op" in built ? [built] : built;
}
async function runBounded<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIdx = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const idx = nextIdx; if (idx >= items.length) return;
      nextIdx += 1; const item = items[idx]; if (item !== undefined) await worker(item);
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: limit }, () => lane()));
  for (const res of settled) if (res.status !== "fulfilled") throw res.reason;
}
function toSnapshots(entities: readonly MigrationEntityRecord[]): ReconcileEntitySnapshot[] {
  return entities.map((e) => ({ entityType: e.entityType, id: e.id }));
}
function asOpenType(entityType: string): OpenEntityType {
  return isKnownSyncEntityType(entityType) ? entityType : CORE_ENTITY_TYPES.byKey.Document;
}

async function loadCheckpoint(input: RunMigrationOrchestratorInput, key: string, nowIso: () => string): Promise<MigrationCheckpoint> {
  const stored = input.checkpointStore ? await input.checkpointStore.load(key) : null;
  if (stored !== null) {
    const v = validateMigrationCheckpoint(stored);
    if (!v.ok) throw new MigrationOrchestratorError(v.code, v.message, null);
    return v.checkpoint;
  }
  return createInitialCheckpoint({ runId: input.runId, clientId: input.clientId ?? `mig_${createClientDeterministicId(ID_PREFIXES.sandbox).slice(4)}`, mode: input.mode, updatedAt: nowIso() });
}

const BLANK_REMOTE_EMPTINESS_BLOCKERS = new Set<string>([
  "REMOTE_WORKSPACE_NOT_EMPTY",
  "REMOTE_WORKSPACE_PRISTINE_SEEDS",
]);

async function runPreflight(rt: Runtime, sourceEntities: readonly MigrationEntityRecord[]): Promise<{ readonly preflight: MigrationPreflightReport; readonly targetPreflight: MigrationTargetPreflightInfo }> {
  const { input } = rt;
  let targetPreflight = await input.target.getPreflightInfo();
  const evalWith = (policy: BlankRemoteSeedPolicy | undefined): MigrationPreflightReport => evaluateMigrationPreflight({
    mode: input.mode, blankRemoteSeedPolicy: policy, target: targetPreflight, sourceEntities,
    minSupportedSchemaVersion: input.minSupportedSchemaVersion, maxSupportedSchemaVersion: input.maxSupportedSchemaVersion,
    extraBlockingFields: input.extraBlockingFields, extraLossyFields: input.extraLossyFields,
  });
  let preflight = evalWith(input.blankRemoteSeedPolicy);
  // On resume (`blankTargetVerified === true`), exempt ONLY empty-target blockers (the target now
  // holds partially migrated entities from this run); never bypass protocol/manifest/permission/field gates.
  const activeBlockers = rt.checkpoint.blankTargetVerified
    ? preflight.blockers.filter((b) => !BLANK_REMOTE_EMPTINESS_BLOCKERS.has(b.code))
    : preflight.blockers;
  if (activeBlockers.length > 0) {
    throw new MigrationOrchestratorError("PREFLIGHT_BLOCKED", activeBlockers.map((b) => `${b.code}: ${b.message}`).join("; "), rt.checkpoint, { preflight });
  }
  if (input.mode === "blank_remote" && !rt.checkpoint.blankTargetVerified && preflight.requiresPristineSeedPurge) {
    if (!input.target.purgePristineSeeds) throw new MigrationOrchestratorError("PREFLIGHT_BLOCKED", "target.purgePristineSeeds is unavailable.", rt.checkpoint, { preflight });
    await input.target.purgePristineSeeds(preflight.pristineSeedDocumentIds);
    targetPreflight = await input.target.getPreflightInfo();
    preflight = evalWith("require_empty");
    if (!preflight.allowed) throw new MigrationOrchestratorError("PREFLIGHT_BLOCKED", `Target not empty after seed purge: ${preflight.blockers.map((b) => b.code).join(", ")}`, rt.checkpoint, { preflight });
  }
  rt.warnings.push(...preflight.warnings);
  rt.checkpoint = { ...rt.checkpoint, targetWorkspaceId: targetPreflight.targetWorkspaceId, blankTargetVerified: input.mode === "blank_remote" ? true : rt.checkpoint.blankTargetVerified, updatedAt: rt.nowIso() };
  await rt.setPhase("topology");
  return { preflight, targetPreflight };
}

async function uploadAttachments(rt: Runtime, idMap: Map<string, string>, attMap: Map<string, string>): Promise<void> {
  const attachments = rt.input.source.listAttachments ? await rt.input.source.listAttachments() : [];
  if (attachments.length === 0) return;
  await rt.setPhase("uploading_attachments", `${attachments.length} attachment(s)`);
  if (!rt.input.source.readAttachmentBytes || !rt.input.target.uploadAttachment) {
    throw new MigrationOrchestratorError("ADAPTER_ERROR", "Missing readAttachmentBytes or uploadAttachment adapter method.", rt.checkpoint);
  }
  const readBytes = rt.input.source.readAttachmentBytes.bind(rt.input.source);
  const uploadAtt = rt.input.target.uploadAttachment.bind(rt.input.target);
  await runBounded(attachments, rt.input.attachmentConcurrency ?? 4, async (att) => {
    if (rt.completedAttachments.has(att.localId)) {
      rt.skippedAttachments += 1;
      const mapped = attMap.get(att.localId) ?? att.mappedId ?? att.localId;
      attMap.set(att.localId, mapped); idMap.set(att.localId, mapped);
      return;
    }
    const bytes = await readBytes(att.localId);
    const idempotencyKey = buildSyncPushIdempotencyKey({ runId: rt.input.runId, entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, localId: att.localId, action: "upload" });
    const uploaded = await uploadAtt({ localId: att.localId, mappedId: att.mappedId ?? idMap.get(att.localId) ?? att.localId, idempotencyKey, filename: att.filename, mimeType: att.mimeType, sha256: att.sha256, bytes });
    attMap.set(att.localId, uploaded.remoteId); idMap.set(att.localId, uploaded.remoteId);
    rt.completedAttachments.add(att.localId); rt.uploadedAttachments += 1;
    rt.checkpoint = recordUploadedAttachment(rt.checkpoint, { localId: att.localId, remoteId: uploaded.remoteId, skipped: false, updatedAt: rt.nowIso() });
    await rt.persist();
  });
}

function buildUnitEnvelopes(
  rt: Runtime,
  records: readonly MigrationEntityRecord[],
  plan: MergeCollisionPlan,
  attMap: ReadonlyMap<string, string>,
  workspaceId: string | null,
  targetDocStates: ReadonlyMap<string, TargetDocumentState>,
  actionSuffix?: string,
): { readonly envelopes: SyncMutationEnvelope[]; readonly meta: Map<string, TargetMeta> } {
  const envelopes: SyncMutationEnvelope[] = [];
  const meta = new Map<string, TargetMeta>();
  for (const record of records) {
    if (plan.skippedSourceIdsByType.get(record.entityType)?.has(record.id)) continue;
    const mappedEntityId = plan.idMap.get(record.id) ?? record.id;
    const built = rt.input.source.buildMutationOps(record, {
      mode: rt.input.mode, targetWorkspaceId: workspaceId, mappedEntityId, idMap: plan.idMap, attachmentMap: attMap,
      rewrittenMarkdown: record.markdown !== undefined ? rewriteMarkdownAttachmentsAndLinks(record.markdown, plan.idMap, rt.input.markdownRewriteOptions) : undefined,
      remappedData: record.data !== undefined ? remapSyncEntityReferences(record.data, plan.idMap) : undefined,
      slugOverride: plan.slugRemaps.get(record.id), keyPrefixOverride: plan.keyPrefixRemaps.get(record.id),
      isRedirectRewrite: actionSuffix === "redirect_rewrite",
      targetDocumentState:
        record.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? targetDocStates.get(mappedEntityId)
          : undefined,
    });
    if (!built) continue;
    const ops = toOpList(built);
    for (let opIdx = 0; opIdx < ops.length; opIdx += 1) {
      const op = ops[opIdx]; if (!op) continue;
      // Key deterministic mutationId by immutable source `record.id` (never post-redirect `mappedEntityId`)
      // so resume reliably skips already-committed redirected mutations without duplicate pushes.
      const action = actionSuffix ? `${op.op}:${actionSuffix}` : op.op;
      const mutationId = buildSyncMigrationMutationId({ runId: rt.input.runId, entityType: record.entityType, entityId: record.id, action, batchIndex: opIdx });
      if (rt.completedMutations.has(mutationId)) continue;
      envelopes.push(buildSyncMutationEnvelope({ mutationId, clientId: rt.checkpoint.clientId, clientSeq: rt.nextClientSeq, createdAt: rt.nowIso(), groupId: record.groupId, op }));
      rt.nextClientSeq += 1;
      meta.set(mutationId, { entityType: record.entityType, localId: record.id, sentId: affectedId(op) });
    }
  }
  return { envelopes, meta };
}

function groupTierEntityUnits(records: readonly MigrationEntityRecord[]): MigrationEntityRecord[][] {
  const units: MigrationEntityRecord[][] = [];
  const groupUnitById = new Map<string, MigrationEntityRecord[]>();
  for (const record of records) {
    if (record.groupId !== undefined) {
      const existing = groupUnitById.get(record.groupId);
      if (existing) existing.push(record);
      else { const unit = [record]; groupUnitById.set(record.groupId, unit); units.push(unit); }
    } else {
      units.push([record]);
    }
  }
  return units;
}

function unitReferencesId(
  unit: readonly MigrationEntityRecord[],
  serializedOps: string,
  targetId: string,
): boolean {
  if (targetId.length === 0) return false;
  for (const record of unit) {
    if (record.id === targetId) continue;
    if (record.parentIds?.includes(targetId)) return true;
    if (record.markdown !== undefined && record.markdown.includes(targetId)) return true;
    if (record.data !== undefined && JSON.stringify(record.data).includes(targetId)) return true;
  }
  const unitOwnIds = new Set(unit.map((r) => r.id));
  if (!unitOwnIds.has(targetId) && serializedOps.includes(targetId)) return true;
  return false;
}

function unitReferencesPendingIds(
  unit: readonly MigrationEntityRecord[],
  serializedOps: string,
  pendingSourceIds: ReadonlySet<string>,
): boolean {
  if (pendingSourceIds.size === 0) return false;
  for (const pendingId of pendingSourceIds) {
    if (unitReferencesId(unit, serializedOps, pendingId)) return true;
  }
  return false;
}

function seedTargetDocumentStates(
  targetBefore: readonly MigrationEntityRecord[],
): Map<string, TargetDocumentState> {
  const states = new Map<string, TargetDocumentState>();
  for (const entity of targetBefore) {
    if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
    const data = entity.data;
    const rawVersion = data?.["version"];
    if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 1) continue;
    let rawMd: string | undefined;
    if (typeof entity.markdown === "string") rawMd = entity.markdown;
    else if (typeof data?.["contentMarkdown"] === "string") rawMd = data["contentMarkdown"];
    const rawSha =
      typeof data?.["contentSha256"] === "string" && data["contentSha256"].trim().length > 0
        ? data["contentSha256"].trim().toLowerCase()
        : undefined;
    states.set(entity.id, {
      version: rawVersion,
      ...(rawSha !== undefined ? { contentSha256: rawSha } : {}),
      ...(rawMd !== undefined ? { contentMarkdown: rawMd } : {}),
    });
  }
  return states;
}

function recordAppliedDocumentState(
  targetDocStates: Map<string, TargetDocumentState>,
  env: SyncMutationEnvelope,
  item: SyncPushMutationResult,
  resolvedId: string,
): void {
  const op = env.op;
  if (
    op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert &&
    op.op !== SYNC_OP_NAMES.byKey.ProsePatch &&
    op.op !== SYNC_OP_NAMES.byKey.ObjectPatch
  ) {
    return;
  }
  const prev = targetDocStates.get(resolvedId);
  let nextVersion = 1;
  if (typeof item.newVersion === "number" && Number.isInteger(item.newVersion) && item.newVersion >= 1) {
    nextVersion = item.newVersion;
  } else if (prev !== undefined) {
    nextVersion = prev.version;
  }
  let nextMd = prev?.contentMarkdown;
  let nextSha = prev?.contentSha256;
  const shouldRecordBody =
    item.status === SYNC_MUTATION_STATUSES.byKey.Applied &&
    (op.op === SYNC_OP_NAMES.byKey.ProsePatch || prev === undefined);
  if (shouldRecordBody && op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    if (op.payload.contentMarkdown !== undefined) {
      nextMd = op.payload.contentMarkdown;
      nextSha = sha256Hex(op.payload.contentMarkdown).toLowerCase();
    } else if (op.payload.contentBlobSha256 !== undefined) {
      nextSha = op.payload.contentBlobSha256.toLowerCase();
      nextMd = undefined;
    }
  } else if (shouldRecordBody && op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    if (op.contentMarkdown !== undefined) {
      nextMd = op.contentMarkdown;
      nextSha = (op.contentSha256 ?? sha256Hex(op.contentMarkdown)).toLowerCase();
    } else if (op.contentBlobSha256 !== undefined) {
      nextSha = (op.contentSha256 ?? op.contentBlobSha256).toLowerCase();
      nextMd = undefined;
    }
  }
  targetDocStates.set(resolvedId, {
    version: nextVersion,
    ...(nextSha !== undefined ? { contentSha256: nextSha } : {}),
    ...(nextMd !== undefined ? { contentMarkdown: nextMd } : {}),
  });
}

function applyBatchResults(
  rt: Runtime,
  req: SyncPushRequest,
  res: SyncPushResponse,
  metaMap: ReadonlyMap<string, TargetMeta>,
  idMap: Map<string, string>,
  targetDocStates: Map<string, TargetDocumentState>,
): Map<string, string> {
  const compat = validateSyncPushResponseCompatibility(res);
  if (!compat.ok) throw new MigrationOrchestratorError("PROTOCOL_MISMATCH", compat.message, rt.checkpoint);
  const byId = new Map<string, SyncPushMutationResult>(res.results.map((r) => [r.mutationId, r]));
  const committed: string[] = []; const written = new Map<string, string[]>();
  const idUpdates = new Map<string, string>(); const redirects = new Map<string, string>();

  for (const env of req.mutations) {
    const item = byId.get(env.mutationId);
    if (!item) throw new MigrationOrchestratorError("PUSH_REJECTED", `Mutation ${env.mutationId} missing from push response.`, rt.checkpoint);
    if (item.status === SYNC_MUTATION_STATUSES.byKey.Rejected || item.status === SYNC_MUTATION_STATUSES.byKey.Conflict) {
      throw new MigrationOrchestratorError("PUSH_REJECTED", `Mutation ${env.mutationId} failed (${item.status}): ${item.errorMessage ?? item.errorCode ?? "unknown"}`, rt.checkpoint);
    }
    const meta = metaMap.get(env.mutationId);
    const resolvedId = meta
      ? resolveSyncPushConflictRemap({ entityType: asOpenType(meta.entityType), localEntityId: meta.sentId, canonicalEntityId: item.canonicalEntityId, pushStatus: item.status, idMap }).resolvedEntityId
      : (item.canonicalEntityId ?? affectedId(env.op));
    if (meta) {
      if (resolvedId !== meta.sentId || item.status === SYNC_MUTATION_STATUSES.byKey.Redirected) {
        idMap.set(meta.localId, resolvedId); idUpdates.set(meta.localId, resolvedId); redirects.set(meta.localId, resolvedId);
      }
      if (meta.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        recordAppliedDocumentState(targetDocStates, env, item, resolvedId);
      }
      const list = written.get(meta.entityType); if (list) list.push(resolvedId); else written.set(meta.entityType, [resolvedId]);
    }
    committed.push(env.mutationId); rt.completedMutations.add(env.mutationId); rt.newlyCommittedMutations += 1;
  }
  rt.checkpoint = recordCommittedBatch(rt.checkpoint, {
    nextClientSeq: rt.nextClientSeq, committedBatchCursor: rt.committedBatchCursor,
    completedMutationIds: committed, writtenEntityIdsByType: written, idMapUpdates: idUpdates, redirectedUpdates: redirects, updatedAt: rt.nowIso(),
  });
  return redirects;
}

async function flushTierPending(
  rt: Runtime,
  tier: number,
  pendingEnvelopes: SyncMutationEnvelope[],
  pendingMeta: Map<string, TargetMeta>,
  plan: MergeCollisionPlan,
  targetDocStates: Map<string, TargetDocumentState>,
): Promise<Map<string, string>> {
  const observedRedirects = new Map<string, string>();
  if (pendingEnvelopes.length === 0) return observedRedirects;
  const batches = packSyncPushBatches({
    clientId: rt.checkpoint.clientId,
    envelopes: pendingEnvelopes,
    maxBatchSize: rt.input.maxBatchSize,
    maxBatchBytes: rt.input.maxBatchBytes,
    validateEnvelopes: false,
  });
  for (const batch of batches) {
    const batchIndex = rt.committedBatchCursor;
    rt.committedBatchCursor += 1;
    const idempotencyKey = buildSyncPushIdempotencyKey({
      runId: rt.input.runId,
      entityType: `tier_${tier}`,
      localId: batch.request.mutations[0]?.mutationId ?? String(batchIndex),
      action: "batch",
    });
    const response = await rt.input.target.pushBatch(batch.request, { idempotencyKey, batchIndex, tier });
    const redirects = applyBatchResults(rt, batch.request, response, pendingMeta, plan.idMap, targetDocStates);
    for (const [k, v] of redirects) observedRedirects.set(k, v);
    await rt.persist();
  }
  pendingEnvelopes.length = 0;
  pendingMeta.clear();
  return observedRedirects;
}

function warnSkippedRedirectCrossRefs(
  unit: readonly MigrationEntityRecord[],
  knownRedirects: ReadonlyMap<string, string>,
  warnedPairs: Set<string>,
  warnings: string[],
): void {
  for (const record of unit) {
    const selfCanonicalId = knownRedirects.get(record.id);
    if (selfCanonicalId === undefined) continue;
    for (const [oldId, targetCanonicalId] of knownRedirects) {
      if (oldId === record.id) continue;
      const pairKey = `${record.id}\0${oldId}`;
      if (warnedPairs.has(pairKey)) continue;
      if (!unitReferencesId([record], "", oldId)) continue;
      warnedPairs.add(pairKey);
      warnings.push(
        `Skipped redirect_rewrite for redirected ${record.entityType} ${record.id} -> ${selfCanonicalId}: references redirected ID ${oldId} -> ${targetCanonicalId}.`,
      );
    }
  }
}

interface PushedTierUnitRecord {
  readonly unit: readonly MigrationEntityRecord[];
  readonly serializedOps: string;
  readonly builtAtRevision: number;
}

async function pushAllTiers(
  rt: Runtime,
  sorted: readonly MigrationEntityRecord[],
  targetBefore: readonly MigrationEntityRecord[],
  plan: MergeCollisionPlan,
  attMap: ReadonlyMap<string, string>,
  workspaceId: string | null,
): Promise<void> {
  await rt.setPhase("pushing_entities");
  const byTier = new Map<number, MigrationEntityRecord[]>();
  for (const entity of sorted) {
    const t = getEntityDependencyTier(entity.entityType);
    const list = byTier.get(t); if (list) list.push(entity); else byTier.set(t, [entity]);
  }
  const sortedTiers = [...byTier.keys()].sort((a, b) => a - b);
  // Seed knownRedirects from persisted checkpoint and targetDocStates from targetBefore so an
  // interruption between redirect commit and `redirect_rewrite` converges cleanly via prose/meta patch.
  const knownRedirects = new Map<string, string>(rt.checkpoint.redirectedEntries);
  const targetDocStates = seedTargetDocumentStates(targetBefore);
  const redirectRevisionByOldId = new Map<string, number>();
  let redirectRevision = 0;
  const pushedUnits: Array<PushedTierUnitRecord & { readonly tier: number }> = [];
  const unitKeyOf = (unit: readonly MigrationEntityRecord[]): string =>
    unit.map((r) => `${r.entityType}:${r.id}`).join("|");

  const recordFlushedRedirects = (redirects: ReadonlyMap<string, string>): number => {
    let added = 0;
    for (const [oldId, newId] of redirects) {
      if (oldId !== newId && knownRedirects.get(oldId) !== newId) {
        redirectRevision += 1;
        knownRedirects.set(oldId, newId);
        redirectRevisionByOldId.set(oldId, redirectRevision);
        added += 1;
      }
    }
    return added;
  };

  for (const tier of sortedTiers) {
    const tierEntities = byTier.get(tier); if (!tierEntities) continue;
    // Push strictly sequentially in topological order and materialize each batch lazily against the
    // live `plan.idMap`; after all tiers drain, run a resumable convergent rewrite pass for any
    // unit (forward refs, cross-tier refs, oversize docs, intra-group refs) affected by redirects.
    const pendingEnvelopes: SyncMutationEnvelope[] = [];
    const pendingMeta = new Map<string, TargetMeta>();
    const pendingSourceIds = new Set<string>();

    for (const unit of groupTierEntityUnits(tierEntities)) {
      const seqBeforeUnit = rt.nextClientSeq;
      let built = buildUnitEnvelopes(rt, unit, plan, attMap, workspaceId, targetDocStates);
      if (built.envelopes.length === 0) continue;
      let serializedOps = JSON.stringify(built.envelopes.map((e) => e.op));

      if (pendingEnvelopes.length > 0) {
        const hasPendingRef = unitReferencesPendingIds(unit, serializedOps, pendingSourceIds);
        const combined = hasPendingRef
          ? null
          : packSyncPushBatches({
              clientId: rt.checkpoint.clientId,
              envelopes: [...pendingEnvelopes, ...built.envelopes],
              maxBatchSize: rt.input.maxBatchSize,
              maxBatchBytes: rt.input.maxBatchBytes,
              validateEnvelopes: false,
            });
        if (hasPendingRef || (combined !== null && combined.length > 1)) {
          // Restore contiguous clientSeq before flushing pending, then re-materialize `unit` with
          // any canonical redirects returned by the flushed batch.
          rt.nextClientSeq = seqBeforeUnit;
          recordFlushedRedirects(await flushTierPending(rt, tier, pendingEnvelopes, pendingMeta, plan, targetDocStates));
          pendingSourceIds.clear();
          built = buildUnitEnvelopes(rt, unit, plan, attMap, workspaceId, targetDocStates);
          if (built.envelopes.length === 0) continue;
          serializedOps = JSON.stringify(built.envelopes.map((e) => e.op));
        }
      }
      pushedUnits.push({ tier, unit, serializedOps, builtAtRevision: redirectRevision });
      pendingEnvelopes.push(...built.envelopes);
      for (const [k, v] of built.meta) pendingMeta.set(k, v);
      for (const rec of unit) {
        pendingSourceIds.add(rec.id);
        const mapped = plan.idMap.get(rec.id);
        if (mapped) pendingSourceIds.add(mapped);
      }
      const pendingPacked = packSyncPushBatches({
        clientId: rt.checkpoint.clientId,
        envelopes: pendingEnvelopes,
        maxBatchSize: rt.input.maxBatchSize,
        maxBatchBytes: rt.input.maxBatchBytes,
        validateEnvelopes: false,
      });
      if (pendingPacked.length > 1) {
        recordFlushedRedirects(await flushTierPending(rt, tier, pendingEnvelopes, pendingMeta, plan, targetDocStates));
        pendingSourceIds.clear();
      }
    }
    recordFlushedRedirects(await flushTierPending(rt, tier, pendingEnvelopes, pendingMeta, plan, targetDocStates));
    pendingSourceIds.clear();
  }

  if (knownRedirects.size === 0) return;
  const pushedByKey = new Map(pushedUnits.map((entry) => [unitKeyOf(entry.unit), entry]));
  const warnedRedirectPairs = new Set<string>();
  for (let pass = 0; pass < 2; pass += 1) {
    let newlyObservedRedirects = 0;
    for (const tier of sortedTiers) {
      const tierEntities = byTier.get(tier); if (!tierEntities) continue;
      const rewriteEnvelopes: SyncMutationEnvelope[] = [];
      const rewriteMeta = new Map<string, TargetMeta>();
      for (const unit of groupTierEntityUnits(tierEntities)) {
        const key = unitKeyOf(unit);
        const pushed = pushedByKey.get(key);
        // Never rewrite an entity whose own ID redirected onto an existing remote canonical entity:
        // for Daily redirects, the server has already merged/appended the local body into the remote
        // canonical document via `preserveOfflineDailyPayloadOnRedirect`, and `SyncPushMutationResult`
        // does not return the merged body. Sending `prose.patch` with the local body would either fail
        // with `base_content_sha256_mismatch` or overwrite existing remote content.
        warnSkippedRedirectCrossRefs(unit, knownRedirects, warnedRedirectPairs, rt.warnings);
        const candidateRecords = unit.filter((r) => !knownRedirects.has(r.id));
        if (candidateRecords.length === 0) continue;
        const serializedOps = pushed && candidateRecords.length === unit.length ? pushed.serializedOps : "";
        let needsRewrite = false;
        for (const [oldId] of knownRedirects) {
          if (!unitReferencesId(candidateRecords, serializedOps, oldId)) continue;
          const rev = redirectRevisionByOldId.get(oldId);
          // If pushed in this run after the redirect was already applied, skip redundant rewrite.
          if (pushed && (rev === undefined || rev <= pushed.builtAtRevision)) continue;
          needsRewrite = true;
          break;
        }
        if (!needsRewrite) continue;
        const rewritten = buildUnitEnvelopes(rt, candidateRecords, plan, attMap, workspaceId, targetDocStates, "redirect_rewrite");
        if (rewritten.envelopes.length === 0) continue;
        rewriteEnvelopes.push(...rewritten.envelopes);
        for (const [k, v] of rewritten.meta) rewriteMeta.set(k, v);
      }
      if (rewriteEnvelopes.length > 0) {
        newlyObservedRedirects += recordFlushedRedirects(
          await flushTierPending(rt, tier, rewriteEnvelopes, rewriteMeta, plan, targetDocStates),
        );
      }
    }
    if (newlyObservedRedirects === 0) break;
  }
}

/** Pure, I/O-agnostic migration orchestrator reusing `@inkade/core/pure` Push V4 primitives. */
export async function runMigrationOrchestrator(input: RunMigrationOrchestratorInput): Promise<MigrationOrchestratorResult> {
  const nowIso = (): string => (input.nowIso ? input.nowIso() : new Date().toISOString());
  const key = input.checkpointKey ?? input.runId;
  const initCp = await loadCheckpoint(input, key, nowIso);
  let persistChain: Promise<void> = Promise.resolve();
  const rt: Runtime = {
    input, nowIso, warnings: [], checkpoint: initCp, nextClientSeq: initCp.nextClientSeq, committedBatchCursor: initCp.committedBatchCursor,
    newlyCommittedMutations: 0, uploadedAttachments: 0, skippedAttachments: 0,
    completedMutations: new Set(initCp.completedMutationIds), completedAttachments: new Set(initCp.completedAttachmentIds),
    persist() {
      if (!input.checkpointStore) return Promise.resolve();
      const store = input.checkpointStore;
      // Serialize every checkpoint write monotonically so concurrent attachment uploads can never
      // let an older snapshot overwrite a newer checkpoint.
      const nextWrite = persistChain.then(
        () => store.save(key, rt.checkpoint),
        () => store.save(key, rt.checkpoint),
      );
      persistChain = nextWrite;
      return nextWrite;
    },
    async setPhase(phase, detail) { rt.checkpoint = advanceCheckpointPhase(rt.checkpoint, phase, nowIso(), detail); input.onPhaseChange?.(phase, rt.checkpoint); await rt.persist(); },
  };
  try {
    const [sourceEntities, targetBefore] = await Promise.all([input.source.listEntities(), input.target.listEntities()]);
    const { preflight, targetPreflight } = await runPreflight(rt, sourceEntities);
    const sorted = sortEntitiesTopologically(sourceEntities);
    const targetInboxSpaceId =
      targetBefore.find(
        (e) =>
          e.entityType === CORE_ENTITY_TYPES.byKey.Space &&
          (e.id === "spc_inbox" || e.slug === "inbox"),
      )?.id ?? targetPreflight.targetSpaceIds?.find((id) => id === "spc_inbox");
    const plan = buildMergeCollisionPlan({
      sourceEntities: sorted, remoteEntities: input.mode === "merge_existing" ? targetBefore : [],
      existingIdMap: checkpointToIdMap(rt.checkpoint), targetInboxSpaceId,
    });
    rt.warnings.push(...plan.warnings);
    rt.checkpoint = { ...rt.checkpoint, idMapEntries: [...plan.idMap.entries()], updatedAt: nowIso() };
    await rt.persist();
    const attMap = checkpointToAttachmentMap(rt.checkpoint);
    await uploadAttachments(rt, plan.idMap, attMap);
    await pushAllTiers(rt, sorted, targetBefore, plan, attMap, targetPreflight.targetWorkspaceId);
    await rt.setPhase("reconciling");
    const reconciliation = reconcileMigrationCounts({
      sourceEntities: toSnapshots(sorted), targetBeforeEntities: toSnapshots(targetBefore),
      targetAfterEntities: toSnapshots(await input.target.listEntities()), idMap: plan.idMap,
      mappedExistingIdsByType: plan.mappedExistingIdsByType, ignoreEntityTypes: input.ignoreEntityTypes,
      extraToleratedEntityTypes: input.extraToleratedEntityTypes,
    });
    if (!reconciliation.verified) {
      const diff = Object.values(reconciliation.byEntityType).filter((e) => !e.matched).map((e) => `${e.entityType} (${e.detail ?? "diff"})`).join("; ");
      throw new MigrationOrchestratorError("RECONCILIATION_MISMATCH", `Bidirectional migration reconciliation failed: ${diff}`, rt.checkpoint, { reconciliation });
    }
    await rt.setPhase("complete");
    return {
      mode: input.mode, runId: input.runId, clientId: rt.checkpoint.clientId, targetWorkspaceId: targetPreflight.targetWorkspaceId,
      preflight, reconciliation, committedMutations: rt.newlyCommittedMutations, uploadedAttachments: rt.uploadedAttachments,
      skippedAttachments: rt.skippedAttachments, idMap: plan.idMap, attachmentMap: attMap, warnings: rt.warnings, checkpoint: rt.checkpoint,
    };
  } catch (error) {
    let checkpointPersistError: unknown;
    try { await rt.persist(); } catch (persistErr) {
      checkpointPersistError = persistErr;
      rt.warnings.push(`Failed persisting checkpoint on error: ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`);
    }
    if (error instanceof MigrationOrchestratorError) {
      if (checkpointPersistError !== undefined) throw new MigrationOrchestratorError(error.code, error.message, error.checkpoint, { cause: error.cause, preflight: error.preflight, reconciliation: error.reconciliation, checkpointPersistError });
      throw error;
    }
    throw new MigrationOrchestratorError("ADAPTER_ERROR", error instanceof Error ? error.message : String(error), rt.checkpoint, { cause: error, checkpointPersistError });
  }
}
