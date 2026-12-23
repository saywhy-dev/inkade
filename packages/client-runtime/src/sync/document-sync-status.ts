import type {
  DocumentId,
  ObjectLifecycleOp,
  ObjectPatchOp,
  ObjectUpsertOp,
  SyncMutationOp,
} from "@inkade/core";
import type { DeadLetterRecord, OutboxMutationRecord } from "@inkade/sync-engine";
import {
  CORE_ENTITY_TYPES,
  DOCUMENT_AUTOSAVE_STATUSES,
  SYNC_OP_NAMES,
  type DocumentAutosaveStatus,
} from "@inkade/core/pure";

export type { DocumentAutosaveStatus };

/**
 * The mutually exclusive save/sync states a single document may expose. Order matters: the first
 * matching state wins, so a conflict can never be masked by an older "saved" acknowledgement.
 */
export type DocumentSyncStatus = "conflict" | "partial_failed" | "local_only" | "pending_sync" | "synced";

export const DOCUMENT_SYNC_STATUSES: readonly DocumentSyncStatus[] = [
  "conflict",
  "partial_failed",
  "local_only",
  "pending_sync",
  "synced",
];

export interface DocumentSyncStatusInput {
  readonly documentId?: DocumentId | null | undefined;
  readonly isDirty?: boolean | undefined;
  readonly autosaveStatus?: DocumentAutosaveStatus | undefined;
  readonly hasConflict?: boolean | undefined;
  readonly online?: boolean | undefined;
  readonly localOnly?: boolean | undefined;
  readonly isLoading?: boolean | undefined;
  readonly mutations?: readonly OutboxMutationRecord[] | undefined;
  readonly deadLetters?: readonly DeadLetterRecord[] | undefined;
  readonly latestMutationId?: string | null | undefined;
  readonly lastAppliedMutationId?: string | null | undefined;
}

export interface DocumentSyncStatusSnapshot {
  readonly status: DocumentSyncStatus;
  readonly documentId: DocumentId | null;
  readonly conflictMutationId: string | null;
  readonly conflictServerVersion: number | null;
  readonly pendingMutationIds: readonly string[];
  readonly failedMutationIds: readonly string[];
  readonly latestMutationId: string | null;
  readonly lastAppliedMutationId: string | null;
}

function objectOpTargetsDocument(
  op: ObjectUpsertOp | ObjectPatchOp | ObjectLifecycleOp,
  documentId: DocumentId,
): boolean {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) return op.entityId === documentId;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
    return op.payload.documentId === documentId;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
    return op.transitionParams?.documentId === documentId;
  }
  return false;
}

function relationOpTargetsDocument(
  op: Extract<SyncMutationOp, { readonly op: "relation.mutate" }>,
  documentId: DocumentId,
): boolean {
  switch (op.relation) {
    case CORE_ENTITY_TYPES.byKey.EntityComment:
      return op.action === "create" && op.targetType === CORE_ENTITY_TYPES.byKey.Document && op.targetId === documentId;
    case CORE_ENTITY_TYPES.byKey.EntityTag:
    case CORE_ENTITY_TYPES.byKey.ObjectBlob:
    case CORE_ENTITY_TYPES.byKey.ThreadBinding:
      return op.targetType === CORE_ENTITY_TYPES.byKey.Document && op.targetId === documentId;
    case CORE_ENTITY_TYPES.byKey.EntityLink:
      return (
        op.action === "create" &&
        ((op.input.srcType === CORE_ENTITY_TYPES.byKey.Document && op.input.srcId === documentId) ||
          (op.input.dstType === CORE_ENTITY_TYPES.byKey.Document && op.input.dstId === documentId))
      );
    case CORE_ENTITY_TYPES.byKey.EntityPropertySchema:
      return false;
  }
}

function opTargetsDocument(op: SyncMutationOp, documentId: DocumentId): boolean {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return op.documentId === documentId;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return op.entityId === documentId;
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
    case SYNC_OP_NAMES.byKey.ObjectPatch:
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return objectOpTargetsDocument(op, documentId);
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return relationOpTargetsDocument(op, documentId);
  }
}

/** True when an outbox mutation belongs to the document (body, metadata, outline, comments, tags, or attachments). */
export function isDocumentScopedMutation(documentId: DocumentId, record: OutboxMutationRecord): boolean {
  if (record.conflictDetail?.entityId === documentId) return true;
  if (opTargetsDocument(record.op, documentId)) return true;
  if (record.partitionKey === `doc:${documentId}`) return true;
  return record.partitionKey.startsWith(`document:${documentId}:att:`);
}

export function isDocumentScopedDeadLetter(documentId: DocumentId, record: DeadLetterRecord): boolean {
  if (opTargetsDocument(record.op, documentId)) return true;
  if (record.partitionKey === `doc:${documentId}`) return true;
  return record.partitionKey.startsWith(`document:${documentId}:att:`);
}

function uniqueMutationIds(records: readonly OutboxMutationRecord[]): readonly string[] {
  return [...new Set(records.map((record) => record.mutationId))];
}

/**
 * Derives exactly one document-scoped state from the current outbox and local editor state.
 * Global counters never participate: only records scoped to `documentId` count.
 */
export function deriveDocumentSyncStatus(input: DocumentSyncStatusInput): DocumentSyncStatusSnapshot {
  const documentId = input.documentId ?? null;
  const scopedMutations = documentId
    ? (input.mutations ?? []).filter((record) => isDocumentScopedMutation(documentId, record))
    : [];
  const scopedDeadLetters = documentId
    ? (input.deadLetters ?? []).filter((record) => isDocumentScopedDeadLetter(documentId, record))
    : [];
  const conflicts = scopedMutations.filter((record) => record.status === "conflict");
  const pending = scopedMutations.filter(
    (record) => record.status === "pending" || record.status === "in_flight" || record.status === "blocked_by_dependency",
  );
  const latestMutationId = input.latestMutationId ?? null;
  const lastAppliedMutationId = input.lastAppliedMutationId ?? null;
  const isQueued = Boolean(
    latestMutationId &&
      latestMutationId !== lastAppliedMutationId &&
      (input.isLoading || pending.length > 0),
  );
  const online = input.online ?? true;
  const localOnly = Boolean(input.localOnly) || !online;
  const saving = input.autosaveStatus === DOCUMENT_AUTOSAVE_STATUSES.byKey.Saving;
  const unsaved =
    input.autosaveStatus === DOCUMENT_AUTOSAVE_STATUSES.byKey.Unsaved || Boolean(input.isDirty);
  const conflictRecord = conflicts[0] ?? null;

  let status: DocumentSyncStatus;
  if (input.hasConflict || conflictRecord) {
    status = "conflict";
  } else if (scopedDeadLetters.length > 0) {
    status = "partial_failed";
  } else if (localOnly && (pending.length > 0 || saving || unsaved || isQueued)) {
    status = "local_only";
  } else if (pending.length > 0 || saving || unsaved || isQueued || (input.isLoading && Boolean(latestMutationId))) {
    status = "pending_sync";
  } else {
    status = "synced";
  }

  return {
    status,
    documentId,
    conflictMutationId: conflictRecord?.mutationId ?? null,
    conflictServerVersion: conflictRecord?.conflictDetail?.serverVersion ?? null,
    pendingMutationIds: uniqueMutationIds(pending),
    failedMutationIds: [...new Set(scopedDeadLetters.map((record) => record.mutationId))],
    latestMutationId,
    lastAppliedMutationId,
  };
}

export type DocumentMutationAckOutcome = "queued" | "applied" | "conflict" | "failed";

export interface DocumentMutationAck {
  readonly sequence: number;
  readonly mutationId: string | null;
  readonly outcome: DocumentMutationAckOutcome;
}

export interface DocumentMutationAckState {
  readonly lastAttemptSequence: number;
  readonly lastAppliedSequence: number;
  readonly lastConflictSequence: number;
  readonly lastFailedSequence: number;
  readonly latestMutationId: string | null;
  readonly lastAppliedMutationId: string | null;
  readonly lastConflictMutationId: string | null;
  readonly lastFailedMutationId: string | null;
}

export const INITIAL_DOCUMENT_MUTATION_ACK_STATE: DocumentMutationAckState = {
  lastAttemptSequence: 0,
  lastAppliedSequence: 0,
  lastConflictSequence: 0,
  lastFailedSequence: 0,
  latestMutationId: null,
  lastAppliedMutationId: null,
  lastConflictMutationId: null,
  lastFailedMutationId: null,
};

/** Starts a new local save attempt and returns the strictly increasing sequence used by its ack. */
export function beginDocumentMutationAttempt(state: DocumentMutationAckState): {
  readonly state: DocumentMutationAckState;
  readonly sequence: number;
} {
  const sequence = state.lastAttemptSequence + 1;
  return { state: { ...state, lastAttemptSequence: sequence }, sequence };
}

/**
 * Applies an acknowledgement only when it belongs to the newest attempt and has not been superseded
 * by a newer applied/conflict/failed sequence. A late receipt can never downgrade a newer outcome.
 */
export function recordDocumentMutationAck(
  state: DocumentMutationAckState,
  ack: DocumentMutationAck,
): { readonly state: DocumentMutationAckState; readonly accepted: boolean } {
  if (!Number.isInteger(ack.sequence) || ack.sequence <= 0) return { state, accepted: false };
  const superseded =
    ack.sequence <= state.lastAppliedSequence ||
    ack.sequence <= state.lastConflictSequence ||
    ack.sequence <= state.lastFailedSequence;

  switch (ack.outcome) {
    case "queued": {
      if (superseded || ack.sequence < state.lastAttemptSequence) return { state, accepted: false };
      return {
        state: {
          ...state,
          latestMutationId: ack.mutationId ?? state.latestMutationId,
        },
        accepted: true,
      };
    }
    case "applied": {
      if (superseded || ack.sequence < state.lastAttemptSequence) return { state, accepted: false };
      return {
        state: {
          ...state,
          lastAppliedSequence: ack.sequence,
          lastAppliedMutationId: ack.mutationId,
          latestMutationId: ack.mutationId ?? state.latestMutationId,
        },
        accepted: true,
      };
    }
    case "conflict": {
      if (ack.sequence <= state.lastConflictSequence) return { state, accepted: false };
      return {
        state: {
          ...state,
          lastConflictSequence: Math.max(ack.sequence, state.lastAttemptSequence),
          lastConflictMutationId: ack.mutationId,
          latestMutationId: ack.mutationId ?? state.latestMutationId,
        },
        accepted: true,
      };
    }
    case "failed": {
      if (superseded || ack.sequence < state.lastAttemptSequence) return { state, accepted: false };
      return {
        state: {
          ...state,
          lastFailedSequence: ack.sequence,
          lastFailedMutationId: ack.mutationId,
        },
        accepted: true,
      };
    }
  }
}
