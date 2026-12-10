import type { DocumentId, DocumentRecord } from "@inkade/core";
import type React from "react";
import {
  readLocalStorageJson,
  removeLocalStorageKey,
  writeLocalStorageJson,
} from "../../lib/storage.ts";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";

const CONFLICTED_EMERGENCY_DRAFT_MARKER_PREFIX = "inkade:doc-emergency-conflict:v1:";

export interface StoredConflictedEmergencyDraftMarker {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly serverDoc: DocumentRecord;
  readonly updatedAt: string;
}

function conflictedEmergencyDraftMarkerKey(workspaceScope: string, documentId: DocumentId): string {
  return `${CONFLICTED_EMERGENCY_DRAFT_MARKER_PREFIX}${workspaceScope}:${documentId}`;
}

export function readConflictedEmergencyDraftMarker(
  workspaceScope: string,
  documentId: DocumentId,
): StoredConflictedEmergencyDraftMarker | null {
  const key = conflictedEmergencyDraftMarkerKey(workspaceScope, documentId);
  const parsed = readLocalStorageJson<Partial<StoredConflictedEmergencyDraftMarker>>(key);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.documentId !== documentId ||
    typeof parsed.baseVersion !== "number" ||
    typeof parsed.updatedAt !== "string" ||
    !parsed.serverDoc ||
    typeof parsed.serverDoc !== "object"
  ) {
    return null;
  }
  return parsed as StoredConflictedEmergencyDraftMarker;
}

export function writeConflictedEmergencyDraftMarker(
  workspaceScope: string,
  marker: StoredConflictedEmergencyDraftMarker,
): void {
  writeLocalStorageJson(conflictedEmergencyDraftMarkerKey(workspaceScope, marker.documentId), marker);
}

export function clearConflictedEmergencyDraftMarker(workspaceScope: string, documentId: DocumentId): void {
  removeLocalStorageKey(conflictedEmergencyDraftMarkerKey(workspaceScope, documentId));
}

export function scheduleConflictResolutionUi(
  setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>,
  serverDoc: DocumentRecord,
): void {
  const show = (): void => setConflict({ serverDoc });
  if (typeof window === "undefined") show();
  else window.setTimeout(show, 0);
}
