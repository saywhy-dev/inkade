import type { DocumentId, DocumentRecord } from "@inkade/core";
import type { StoredEmergencyArticleDraft } from "../shell/unload-draft-persistence.ts";

export interface DocumentConflictState {
  readonly serverDoc: DocumentRecord | null;
  readonly conflictToken?: string | undefined;
}

let nextConflictTokenSeq = 0;

export function stampDocumentConflictToken(
  conflict: DocumentConflictState,
  prev?: DocumentConflictState | null,
): DocumentConflictState {
  if (conflict.conflictToken) return conflict;
  if (prev?.conflictToken && prev.serverDoc === null && conflict.serverDoc !== null) {
    return { ...conflict, conflictToken: prev.conflictToken };
  }
  return { ...conflict, conflictToken: `doc-conflict-${++nextConflictTokenSeq}` };
}

export interface SaveAttemptSessionMeta {
  readonly sequence: number;
  readonly workspaceScope: string;
  readonly ownerKey: string | undefined;
  readonly targetDocId: DocumentId;
  readonly draftMarkdown: string;
  readonly resolveConflictToken: string | null;
  readonly resolveConflictVersion: number | null;
  readonly queuedMutationId: string | null;
  readonly capturedEmergencyDraft: StoredEmergencyArticleDraft | null;
}

export interface DocumentSaveSettlementInput {
  readonly attempt: SaveAttemptSessionMeta;
  readonly currentWorkspaceScope: string;
  readonly currentOwnerKey: string | undefined;
  readonly activeDocumentId: DocumentId | undefined;
  readonly latestDraftMarkdown: string;
  readonly activeConflict: DocumentConflictState | null;
  readonly hasOutboxSyncConflict: boolean;
  readonly ackAccepted: boolean;
}

export interface DocumentSaveSettlementDecision {
  readonly canCommit: boolean;
  readonly isActiveDocument: boolean;
  readonly stillSameDraft: boolean;
  readonly queuedSameDraft: boolean;
  readonly sameSessionScope: boolean;
  readonly restConflictResolved: boolean;
  readonly shouldClearEmergencyDraft: boolean;
  readonly shouldClearOrphanMarker: boolean;
}

/**
 * Matches a save acknowledgement by workspace/owner scope, entity, mutation sequence,
 * draft content equality, and exact conflict token — never by comparing version numbers.
 */
export function evaluateDocumentSaveSettlement(
  input: DocumentSaveSettlementInput,
): DocumentSaveSettlementDecision {
  const {
    attempt,
    currentWorkspaceScope,
    currentOwnerKey,
    activeDocumentId,
    latestDraftMarkdown,
    activeConflict,
    hasOutboxSyncConflict,
    ackAccepted,
  } = input;

  const sameSessionScope =
    attempt.workspaceScope === currentWorkspaceScope &&
    attempt.ownerKey === currentOwnerKey;
  const isActiveDocument = attempt.targetDocId === activeDocumentId;
  const stillSameDraft = isActiveDocument && latestDraftMarkdown === attempt.draftMarkdown;
  const queuedMutation = attempt.queuedMutationId !== null;
  const restConflictResolved =
    activeConflict === null ||
    (attempt.resolveConflictToken !== null &&
      activeConflict.conflictToken !== undefined &&
      attempt.resolveConflictToken === activeConflict.conflictToken);
  const canCommit =
    ackAccepted &&
    sameSessionScope &&
    !queuedMutation &&
    restConflictResolved &&
    !hasOutboxSyncConflict;
  const queuedSameDraft =
    ackAccepted && queuedMutation && sameSessionScope && stillSameDraft;

  const shouldClearEmergencyDraft =
    canCommit &&
    ((isActiveDocument && stillSameDraft) ||
      (!isActiveDocument && attempt.capturedEmergencyDraft !== null));
  const shouldClearOrphanMarker =
    canCommit &&
    sameSessionScope &&
    isActiveDocument &&
    stillSameDraft &&
    !hasOutboxSyncConflict;

  return {
    canCommit,
    isActiveDocument,
    stillSameDraft,
    queuedSameDraft,
    sameSessionScope,
    restConflictResolved,
    shouldClearEmergencyDraft,
    shouldClearOrphanMarker,
  };
}
