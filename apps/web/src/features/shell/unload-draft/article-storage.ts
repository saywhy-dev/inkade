import { asDocumentId, isPlainRecord, safeDecodeUriComponent, type DocumentId } from "@inkade/core";
import { getActiveWorkspaceId } from "../../../lib/active-workspace-storage.ts";
import {
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "../../../lib/draft-owner-key.ts";
import {
  readLocalStorageJson,
  removeLocalStorageKey,
  writeLocalStorageJson,
} from "../../../lib/storage.ts";

const EMERGENCY_ARTICLE_DRAFT_PREFIX = "inkade:doc-emergency-draft:v1:";
const DRAFT_WORKSPACE_SCOPE_MARKER = "@@ws=";
let nextEmergencyArticleSnapshotSeq = 0;

export function parseDraftStorageScope(scope: string): {
  readonly baseUrl: string;
  readonly workspaceId: string | null;
} {
  const clean = scope.trim() || "default";
  const markerIdx = clean.lastIndexOf(DRAFT_WORKSPACE_SCOPE_MARKER);
  if (markerIdx < 0) return { baseUrl: clean, workspaceId: null };
  const baseUrl = clean.slice(0, markerIdx).trim() || "default";
  const rawWs = clean.slice(markerIdx + DRAFT_WORKSPACE_SCOPE_MARKER.length).trim();
  if (!rawWs) return { baseUrl, workspaceId: null };
  const decoded = safeDecodeUriComponent(rawWs).trim();
  return { baseUrl, workspaceId: decoded || rawWs };
}

export function encodeDraftStorageScope(
  baseUrlOrScope: string,
  workspaceId?: string | null,
): string {
  const parsed = parseDraftStorageScope(baseUrlOrScope);
  const resolvedWs =
    workspaceId !== undefined ? workspaceId?.trim() || null : parsed.workspaceId;
  if (!resolvedWs) return parsed.baseUrl;
  return `${parsed.baseUrl}${DRAFT_WORKSPACE_SCOPE_MARKER}${encodeURIComponent(resolvedWs)}`;
}

export function resolveEffectiveDraftStorageScope(
  workspaceScope: string,
  explicitWorkspaceId?: string | null,
): string {
  const parsed = parseDraftStorageScope(workspaceScope);
  const resolvedWs =
    explicitWorkspaceId !== undefined
      ? explicitWorkspaceId
      : parsed.workspaceId ?? getActiveWorkspaceId();
  return encodeDraftStorageScope(parsed.baseUrl, resolvedWs);
}

export interface StoredEmergencyArticleDraft {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly cleanMarkdown: string;
  readonly contentMarkdown: string;
  readonly updatedAt: string;
  readonly ownerKey?: string | undefined;
  readonly snapshotId?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly mountEpoch?: number | undefined;
}

function normalizeOptionalSessionId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeOptionalMountEpoch(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

export function isPriorSessionEmergencyDraft(
  draft: Pick<StoredEmergencyArticleDraft, "sessionId">,
  activeSessionId: string,
): boolean {
  return draft.sessionId === undefined || draft.sessionId !== activeSessionId;
}

function emergencyArticleDraftKey(workspaceScope: string, documentId: DocumentId): string {
  return `${EMERGENCY_ARTICLE_DRAFT_PREFIX}${resolveEffectiveDraftStorageScope(workspaceScope)}:${documentId}`;
}

export function normalizeEmergencyArticleDraftForWrite(
  workspaceScope: string,
  draft: StoredEmergencyArticleDraft,
): StoredEmergencyArticleDraft {
  const ownerKey =
    draft.ownerKey?.trim() ||
    resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl);
  const snapshotId =
    typeof draft.snapshotId === "string" && draft.snapshotId.length > 0
      ? draft.snapshotId
      : `${Date.now()}-${++nextEmergencyArticleSnapshotSeq}`;
  const { sessionId: rawSessionId, mountEpoch: rawMountEpoch, ...baseDraft } = draft;
  const sessionId = normalizeOptionalSessionId(rawSessionId);
  const mountEpoch = normalizeOptionalMountEpoch(rawMountEpoch);
  return {
    ...baseDraft,
    snapshotId,
    ...(ownerKey ? { ownerKey } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(mountEpoch !== undefined ? { mountEpoch } : {}),
  };
}

export function readStoredEmergencyArticleDraft(
  workspaceScope: string,
  documentId: DocumentId,
): StoredEmergencyArticleDraft | null {
  if (typeof window === "undefined") return null;
  const parsed = readLocalStorageJson(
    emergencyArticleDraftKey(workspaceScope, documentId),
  );
  if (
    !isPlainRecord(parsed) ||
    parsed.documentId !== documentId ||
    typeof parsed.baseVersion !== "number" ||
    typeof parsed.cleanMarkdown !== "string" ||
    typeof parsed.contentMarkdown !== "string" ||
    typeof parsed.updatedAt !== "string"
  ) {
    return null;
  }
  if (
    !doesDraftOwnerMatch(
      parsed.ownerKey,
      resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl),
    )
  ) {
    return null;
  }
  const sessionId = normalizeOptionalSessionId(parsed.sessionId);
  const mountEpoch = normalizeOptionalMountEpoch(parsed.mountEpoch);
  return {
    documentId,
    baseVersion: parsed.baseVersion,
    cleanMarkdown: parsed.cleanMarkdown,
    contentMarkdown: parsed.contentMarkdown,
    updatedAt: parsed.updatedAt,
    ...(typeof parsed.ownerKey === "string" && parsed.ownerKey.trim().length > 0
      ? { ownerKey: parsed.ownerKey.trim() }
      : {}),
    ...(typeof parsed.snapshotId === "string" && parsed.snapshotId.length > 0
      ? { snapshotId: parsed.snapshotId }
      : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(mountEpoch !== undefined ? { mountEpoch } : {}),
  };
}

export function writeStoredEmergencyArticleDraft(
  workspaceScope: string,
  draft: StoredEmergencyArticleDraft,
): boolean {
  if (typeof window === "undefined") return false;
  const normalized = normalizeEmergencyArticleDraftForWrite(workspaceScope, draft);
  return writeLocalStorageJson(emergencyArticleDraftKey(workspaceScope, normalized.documentId), normalized);
}

export function clearStoredEmergencyArticleDraft(
  workspaceScope: string,
  documentId: DocumentId,
): void {
  if (typeof window === "undefined") return;
  removeLocalStorageKey(emergencyArticleDraftKey(workspaceScope, documentId));
}

export function doesEmergencyArticleDraftMatch(
  current: StoredEmergencyArticleDraft,
  expected: Pick<StoredEmergencyArticleDraft, "updatedAt" | "contentMarkdown" | "snapshotId">,
): boolean {
  if (expected.snapshotId !== undefined || current.snapshotId !== undefined) {
    return current.snapshotId === expected.snapshotId;
  }
  return (
    current.updatedAt === expected.updatedAt &&
    current.contentMarkdown === expected.contentMarkdown
  );
}

export function clearStoredEmergencyArticleDraftIfUnchanged(
  workspaceScope: string,
  documentId: DocumentId,
  expected: Pick<StoredEmergencyArticleDraft, "updatedAt" | "contentMarkdown" | "snapshotId">,
): boolean {
  const current = readStoredEmergencyArticleDraft(workspaceScope, documentId);
  if (!current || !doesEmergencyArticleDraftMatch(current, expected)) return false;
  clearStoredEmergencyArticleDraft(workspaceScope, documentId);
  return true;
}

export function listStoredEmergencyArticleDrafts(
  workspaceScope: string,
): StoredEmergencyArticleDraft[] {
  if (typeof window === "undefined") return [];
  const effectiveScope = resolveEffectiveDraftStorageScope(workspaceScope);
  const scopePrefix = `${EMERGENCY_ARTICLE_DRAFT_PREFIX}${effectiveScope}:`;
  const drafts: StoredEmergencyArticleDraft[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key || !key.startsWith(scopePrefix)) continue;
    const docId = asDocumentId(key.slice(scopePrefix.length));
    const draft = readStoredEmergencyArticleDraft(effectiveScope, docId);
    if (draft) drafts.push(draft);
  }
  return drafts;
}
