import {
  DOCUMENT_KINDS,
  isPlainRecord,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import type React from "react";
import { z } from "zod";
import {
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "../../lib/draft-owner-key.ts";
import {
  parseDraftStorageScope,
  resolveEffectiveDraftStorageScope,
} from "../shell/unload-draft/article-storage.ts";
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
  readonly ownerKey?: string | undefined;
}

function conflictedEmergencyDraftMarkerKey(workspaceScope: string, documentId: DocumentId): string {
  return `${CONFLICTED_EMERGENCY_DRAFT_MARKER_PREFIX}${resolveEffectiveDraftStorageScope(workspaceScope)}:${documentId}`;
}

const STORED_DOCUMENT_SUMMARY_SCHEMA = z
  .object({
    id: z.string(),
    version: z.number(),
    title: z.string(),
    spaceId: z.string(),
    workspaceId: z.string(),
    kind: z.enum(DOCUMENT_KINDS.values),
    contentMarkdown: z.string(),
    contentText: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    tags: z.array(z.string()),
  })
  .passthrough();

const CONFLICTED_MARKER_SCHEMA = z.object({
  documentId: z.string(),
  baseVersion: z.number(),
  updatedAt: z.string(),
  serverDoc: z.custom<DocumentRecord>(
    (value): value is DocumentRecord => STORED_DOCUMENT_SUMMARY_SCHEMA.safeParse(value).success,
  ),
  ownerKey: z.string().optional(),
});

export function readConflictedEmergencyDraftMarker(
  workspaceScope: string,
  documentId: DocumentId,
): StoredConflictedEmergencyDraftMarker | null {
  const key = conflictedEmergencyDraftMarkerKey(workspaceScope, documentId);
  const parsed = CONFLICTED_MARKER_SCHEMA.safeParse(readLocalStorageJson(key));
  if (!parsed.success || parsed.data.documentId !== documentId || parsed.data.serverDoc.id !== documentId) {
    return null;
  }
  if (
    !doesDraftOwnerMatch(
      parsed.data.ownerKey,
      resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl),
    )
  ) {
    return null;
  }
  const ownerKey = parsed.data.ownerKey?.trim();
  return {
    documentId,
    baseVersion: parsed.data.baseVersion,
    updatedAt: parsed.data.updatedAt,
    serverDoc: parsed.data.serverDoc,
    ...(ownerKey ? { ownerKey } : {}),
  };
}

export function writeConflictedEmergencyDraftMarker(
  workspaceScope: string,
  marker: StoredConflictedEmergencyDraftMarker,
): void {
  const ownerKey =
    marker.ownerKey?.trim() ||
    resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl);
  writeLocalStorageJson(conflictedEmergencyDraftMarkerKey(workspaceScope, marker.documentId), {
    ...marker,
    ...(ownerKey ? { ownerKey } : {}),
  });
}

export function clearConflictedEmergencyDraftMarker(
  workspaceScope: string,
  documentId: DocumentId,
  expectedOwnerKey?: string,
): void {
  const key = conflictedEmergencyDraftMarkerKey(workspaceScope, documentId);
  if (expectedOwnerKey !== undefined) {
    const parsed = readLocalStorageJson(key);
    if (
      isPlainRecord(parsed) &&
      !doesDraftOwnerMatch(parsed.ownerKey, expectedOwnerKey)
    ) {
      return;
    }
  }
  removeLocalStorageKey(key);
}

export function scheduleConflictResolutionUi(
  setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>,
  serverDoc: DocumentRecord,
): void {
  const show = (): void => setConflict({ serverDoc });
  if (typeof window === "undefined") show();
  else window.setTimeout(show, 0);
}
