import {
  extractExcerpt,
  markdownToPlainText,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import {
  asDocumentId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  ID_PREFIXES,
  ignoreExpectedError,
  isPlainRecord,
  sha256Hex,
  slugifyTitle,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type { OutboxMutationRecord } from "../types/index.ts";
import { buildSearchDocInputFromRecord, extractErrorMessage } from "./engine-helpers.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

export type DocumentCreateOp = Extract<SyncMutationOp, { op: "object.upsert" }> & {
  readonly entityType: "document";
};

const DUPLICATE_ID_NAMESPACE = "inkade:sync-conflict-duplicate:v1";
const FALLBACK_WORKSPACE_ID = "ws_local";

export interface ConflictDuplicateIds {
  readonly duplicateDocId: DocumentId;
  readonly duplicateMutationId: string;
}

/**
 * Derives the duplicate document ID and its outbox mutation ID from the conflict mutation ID.
 * Both are pure functions of the conflict, so a retry, a double click, or a crash-recovery replay
 * can never mint a second copy of the same draft.
 */
export function deriveConflictDuplicateIds(conflictMutationId: string): ConflictDuplicateIds {
  const digest = sha256Hex(`${DUPLICATE_ID_NAMESPACE}:${conflictMutationId}`);
  return {
    duplicateDocId: asDocumentId(`${ID_PREFIXES.document}_${digest.slice(0, 26)}`),
    duplicateMutationId: `mut_${digest.slice(26, 52)}`,
  };
}

/** Returns the `duplicateOf` source document ID for a duplicate `document.create` op, else `null`. */
function readDuplicateOfEntityId(op: DocumentCreateOp): string | null {
  const sourceMeta = op.payload.sourceMeta;
  if (!isPlainRecord(sourceMeta)) return null;
  const duplicateOf = sourceMeta.duplicateOf;
  return typeof duplicateOf === "string" && duplicateOf.length > 0 ? duplicateOf : null;
}

/** True when `record` is a pending `object.upsert(document)` that preserves a `duplicateOf` draft copy. */
function isDuplicateDraftCreateRecord(record: OutboxMutationRecord): boolean {
  return (
    record.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert &&
    record.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    readDuplicateOfEntityId(record.op) !== null
  );
}

/**
 * Builds the optimistic replica payload for a duplicate draft. Existing locally-known fields are
 * preserved so a replay never drops data a richer client-side create path already wrote.
 */
function buildOptimisticDuplicateData(params: {
  readonly op: DocumentCreateOp;
  readonly workspaceId: string;
  readonly createdAt: string;
  readonly existing: Record<string, unknown> | null;
}): Record<string, unknown> {
  const { op, workspaceId, createdAt, existing } = params;
  const contentMarkdown = op.payload.contentMarkdown ?? "";
  const title = op.payload.title ?? "";
  return {
    visibility: DOCUMENT_VISIBILITIES.byKey.User,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    trashGeneration: null,
    ...(existing ?? {}),
    id: op.entityId,
    workspaceId,
    spaceId: op.payload.spaceId,
    kind: op.payload.kind,
    title,
    slug: slugifyTitle(title) || op.entityId,
    dailyDate: op.payload.dailyDate ?? null,
    contentMarkdown,
    contentText: markdownToPlainText(contentMarkdown),
    excerpt: extractExcerpt(contentMarkdown),
    tags: Array.isArray(existing?.tags) ? existing.tags : [],
    sourceMeta: op.payload.sourceMeta ?? null,
    properties: existing?.properties ?? null,
    version: 1,
    pinned: existing?.pinned === true,
    unreadAgentUpdate: existing?.unreadAgentUpdate === true,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt,
    updatedAt: createdAt,
  };
}

async function resolveWorkspaceId(
  ctx: EngineRuntimeContext,
  op: DocumentCreateOp,
  existingData: Record<string, unknown> | null,
): Promise<string> {
  if (existingData && typeof existingData.workspaceId === "string") {
    return existingData.workspaceId;
  }
  const originalId = readDuplicateOfEntityId(op);
  if (originalId) {
    const original = await ctx.replicaStore.getEntity<Record<string, unknown>>(
      "document",
      originalId,
    );
    if (original && isPlainRecord(original.data) && typeof original.data.workspaceId === "string") {
      return original.data.workspaceId;
    }
  }
  return FALLBACK_WORKSPACE_ID;
}

function isProjectionAlreadyCurrent(
  data: Record<string, unknown> | null,
  op: DocumentCreateOp,
): boolean {
  if (!data) return false;
  return (
    data.contentMarkdown === (op.payload.contentMarkdown ?? "") &&
    data.title === (op.payload.title ?? "")
  );
}

/**
 * Writes the optimistic duplicate document into the replica + search projections from the durable
 * outbox record. Safe to call repeatedly: it never overwrites a server-synced row (`syncSeq > 0`)
 * and is a no-op when the projection already matches the outbox payload.
 *
 * @returns `true` when a projection write was actually performed.
 */
export async function projectConflictDuplicateRecord(
  ctx: EngineRuntimeContext,
  record: OutboxMutationRecord,
  nowIso: string,
): Promise<boolean> {
  if (record.op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert || record.op.entityType !== CORE_ENTITY_TYPES.byKey.Document) return false;
  const op = record.op;
  if (readDuplicateOfEntityId(op) === null) return false;

  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    op.entityId,
  );
  if (existing && existing.syncSeq > 0) {
    return false;
  }
  const existingData = isPlainRecord(existing?.data) ? existing.data : null;
  if (isProjectionAlreadyCurrent(existingData, op)) {
    return false;
  }

  const workspaceId = await resolveWorkspaceId(ctx, op, existingData);
  const createdAt =
    typeof existingData?.createdAt === "string" ? existingData.createdAt : nowIso;
  const data = buildOptimisticDuplicateData({ op, workspaceId, createdAt, existing: existingData });

  const searchDoc = buildSearchDocInputFromRecord(data);

  // Search first, replica last: if either write fails, the replica entry stays non-current so a
  // later replay re-runs both writes. A current replica entry therefore proves both landed.
  if (searchDoc && ctx.searchIndex) {
    await ctx.searchIndex.upsertDocuments([searchDoc]);
  }
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `document:${op.entityId}`,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: op.entityId,
      spaceId: op.payload.spaceId,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: op.entityId,
      syncSeq: existing?.syncSeq ?? 0,
      version: 1,
      updatedAt: createdAt,
      data,
    },
  ]);
  return true;
}

/** True when the duplicate document projection is present locally and matches the outbox payload. */
export async function isConflictDuplicateProjected(
  ctx: EngineRuntimeContext,
  record: OutboxMutationRecord,
): Promise<boolean> {
  if (record.op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert || record.op.entityType !== CORE_ENTITY_TYPES.byKey.Document) return false;
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    record.op.entityId,
  );
  if (!existing) return false;
  return isProjectionAlreadyCurrent(
    isPlainRecord(existing.data) ? existing.data : null,
    record.op,
  );
}

/** Fail-soft replay used by `refreshState`: a projection repair must never break state refresh. */
export async function replayConflictDuplicateProjectionsSafely(
  ctx: EngineRuntimeContext,
  mutations: readonly OutboxMutationRecord[],
): Promise<number> {
  try {
    return await replayConflictDuplicateProjections(ctx, mutations);
  } catch (err) {
    try {
      await ctx.recordDiagnostic(
        "warn",
        "storage",
        `Duplicate draft projection replay failed: ${extractErrorMessage(err)}`,
      );
    } catch (diagnosticErr) {
      /* A failing diagnostic sink must not break state refresh; the outbox keeps the draft. */
      ignoreExpectedError(diagnosticErr, "optimistic_secondary");
    }
    return 0;
  }
}

/**
 * Replays unfinished duplicate-draft projections from the durable outbox. A process that died after
 * the atomic outbox commit but before the replica/search projections landed heals here, so the user
 * always sees exactly one recoverable copy of the conflicted draft.
 */
async function replayConflictDuplicateProjections(
  ctx: EngineRuntimeContext,
  mutations: readonly OutboxMutationRecord[],
): Promise<number> {
  let repaired = 0;
  for (const record of mutations) {
    if (record.status === "conflict" || !isDuplicateDraftCreateRecord(record)) continue;
    try {
      if (await projectConflictDuplicateRecord(ctx, record, ctx.nowIso())) {
        repaired += 1;
      }
    } catch (err) {
      try {
        await ctx.recordDiagnostic(
          "warn",
          "storage",
          `Duplicate draft projection replay deferred for ${record.mutationId}: ${extractErrorMessage(err)}`,
          { mutationId: record.mutationId },
        );
      } catch (diagnosticErr) {
        /* The outbox record still carries the draft; a failing diagnostic sink must not abort replay. */
        ignoreExpectedError(diagnosticErr, "optimistic_secondary");
      }
    }
  }
  return repaired;
}
