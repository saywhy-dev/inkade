import { isPlainRecord } from "@inkade/core";
import type { RevocationDraftCandidate, SessionIdentity } from "@inkade/sdk";
import { listAllPendingNewDocOfflineQueueItems } from "../../features/shell/new-doc-offline-queue.ts";
import { readCachedSessionSnapshot } from "../session-snapshot.ts";
import { readStorageJson } from "../storage.ts";

const NEW_DOC_DRAFT_PREFIX = "inkade:new-doc-draft:v1:";
const DOC_EMERGENCY_DRAFT_PREFIX = "inkade:doc-emergency-draft:v1:";
const DOC_EMERGENCY_CONFLICT_PREFIX = "inkade:doc-emergency-conflict:v1:";
const OUTLINE_EMERGENCY_OPS_PREFIX = "inkade:outline-emergency-ops:v1:";
const INBOX_BINDING_PREFIX = "inkade:inbox:binding-";
const QC_DRAFT_STORAGE_KEY = "inkade:quick-capture-draft:v1";
export const QC_OFFLINE_QUEUE_PREFIX = "inkade:qc-offline-queue";

function splitScopeAndKey(rest: string): { readonly scope: string; readonly tail: string } {
  const idx = rest.lastIndexOf(":");
  if (idx <= 0) return { scope: "default", tail: rest };
  return { scope: rest.slice(0, idx), tail: rest.slice(idx + 1) };
}

function inferDraftOwnerKey(scope: string, activeIdentity: SessionIdentity): string {
  // Prefer the matching per-scope snapshot; otherwise bind unowned legacy drafts to the explicit
  // identity being switched/revoked. Mutable cookie hints may already belong to the incoming
  // account (e.g. after /whoami rotates inkade_session_hint), so they must never be consulted.
  const snapshot = typeof window !== "undefined" ? readCachedSessionSnapshot(scope) : null;
  if (snapshot?.authBinding?.mode === "cookie" && snapshot.authBinding.principalHint) {
    return `cookie:${snapshot.authBinding.principalHint}`;
  }
  if (snapshot?.authBinding?.mode === "local-auto") {
    return `local:${snapshot.whoami.workspaceId}`;
  }
  if (snapshot?.authBinding?.mode === "token" && snapshot.authBinding.tokenHash) {
    return `tok:${snapshot.authBinding.tokenHash}`;
  }
  return activeIdentity.ownerKey;
}

function readTrimmedOwnerKey(parsed: Record<string, unknown>): string | undefined {
  return typeof parsed.ownerKey === "string" && parsed.ownerKey.trim().length > 0
    ? parsed.ownerKey.trim()
    : undefined;
}

function readIsoTimestamp(value: unknown): string {
  return typeof value === "string" ? value : new Date().toISOString();
}

function collectOfflineQueueDraftCandidates(
  candidates: RevocationDraftCandidate[],
  seenDraftKeys: Set<string>,
): void {
  for (const entry of listAllPendingNewDocOfflineQueueItems()) {
    const draftKey = entry.draftKey;
    seenDraftKeys.add(`${entry.workspaceScope}:${draftKey}`);
    candidates.push({
      id: `queue:${draftKey}`,
      ownerKey: entry.item.ownerScope ?? "",
      origin: "local_standalone",
      derivedFromServerReplica: false,
      serverEntityId: null,
      containsCredentials: false,
      containsAttachments: false,
      title: entry.item.input.title ?? draftKey,
      contentMarkdown: entry.item.input.contentMarkdown ?? "",
      updatedAt: entry.item.queuedAt,
      spaceId: entry.item.input.spaceId,
    });
  }
}

function readNewDocDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  seenDraftKeys: Set<string>,
): RevocationDraftCandidate | null {
  const rest = key.slice(NEW_DOC_DRAFT_PREFIX.length);
  const { scope, tail: draftKey } = splitScopeAndKey(rest);
  if (seenDraftKeys.has(`${scope}:${draftKey}`)) return null;
  const parsed = readStorageJson<Record<string, unknown>>(storage, key);
  if (!parsed || !isPlainRecord(parsed)) return null;
  const contentMarkdown = typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "";
  const title = typeof parsed.title === "string" ? parsed.title : "";
  if (!contentMarkdown.trim() && !title.trim()) return null;
  const persistedOwnerKey = readTrimmedOwnerKey(parsed);
  return {
    id: `draft:${draftKey}`,
    ownerKey: persistedOwnerKey ?? inferDraftOwnerKey(scope, identity),
    origin: "local_standalone",
    derivedFromServerReplica: false,
    serverEntityId: null,
    containsCredentials: false,
    containsAttachments: false,
    title,
    contentMarkdown,
    updatedAt: readIsoTimestamp(parsed.updatedAt),
    ...(typeof parsed.spaceId === "string" ? { spaceId: parsed.spaceId } : {}),
  };
}

function readQuickCaptureDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
): RevocationDraftCandidate | null {
  const parsed = readStorageJson<Record<string, unknown>>(storage, key);
  if (!parsed || !isPlainRecord(parsed)) return null;
  const contentMarkdown = typeof parsed.text === "string" ? parsed.text : "";
  const title = typeof parsed.title === "string" ? parsed.title : "";
  if (!contentMarkdown.trim() && !title.trim()) return null;
  return {
    id: "quick-capture-draft",
    ownerKey: readTrimmedOwnerKey(parsed) ?? identity.ownerKey,
    origin: "local_standalone",
    derivedFromServerReplica: false,
    serverEntityId: null,
    containsCredentials: false,
    containsAttachments: false,
    title,
    contentMarkdown,
    updatedAt: readIsoTimestamp(parsed.updatedAt),
  };
}

function readEmergencyDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  prefix: string,
): RevocationDraftCandidate {
  const { tail: docId } = splitScopeAndKey(key.slice(prefix.length));
  const parsed = readStorageJson<Record<string, unknown>>(storage, key);
  return {
    id: `server-edit:${docId}`,
    ownerKey: (parsed ? readTrimmedOwnerKey(parsed) : undefined) ?? identity.ownerKey,
    origin: "server_replica_edit",
    derivedFromServerReplica: true,
    serverEntityId: docId,
    ...(parsed && typeof parsed.baseVersion === "number" && Number.isFinite(parsed.baseVersion)
      ? { baseVersion: parsed.baseVersion }
      : {}),
    containsCredentials: false,
    containsAttachments: false,
    title: docId,
    contentMarkdown:
      parsed && typeof parsed.contentMarkdown === "string"
        ? parsed.contentMarkdown
        : parsed && Array.isArray(parsed.operations)
          ? JSON.stringify(parsed.operations)
          : "",
    updatedAt: readIsoTimestamp(parsed?.updatedAt),
  };
}

function readConflictMarkerCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
): RevocationDraftCandidate | null {
  const { tail: docId } = splitScopeAndKey(key.slice(DOC_EMERGENCY_CONFLICT_PREFIX.length));
  const parsed = readStorageJson<Record<string, unknown>>(storage, key);
  if (!parsed || !isPlainRecord(parsed)) return null;
  const serverDoc = isPlainRecord(parsed.serverDoc) ? parsed.serverDoc : null;
  return {
    id: `conflict:${docId}`,
    ownerKey: readTrimmedOwnerKey(parsed) ?? identity.ownerKey,
    origin: "server_replica_edit",
    derivedFromServerReplica: true,
    serverEntityId: docId,
    ...(typeof parsed.baseVersion === "number" && Number.isFinite(parsed.baseVersion)
      ? { baseVersion: parsed.baseVersion }
      : {}),
    containsCredentials: false,
    containsAttachments: false,
    title: serverDoc && typeof serverDoc.title === "string" ? serverDoc.title : docId,
    contentMarkdown:
      serverDoc && typeof serverDoc.contentMarkdown === "string" ? serverDoc.contentMarkdown : "",
    updatedAt: readIsoTimestamp(parsed.updatedAt),
  };
}

function collectQcQueueDraftCandidates(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  candidates: RevocationDraftCandidate[],
): void {
  const parsed = readStorageJson<unknown>(storage, key);
  if (!Array.isArray(parsed)) return;
  parsed.forEach((rawItem, index) => {
    if (!isPlainRecord(rawItem)) return;
    const title = typeof rawItem.title === "string" ? rawItem.title : "";
    const contentMarkdown =
      typeof rawItem.text === "string"
        ? rawItem.text
        : typeof rawItem.contentMarkdown === "string"
          ? rawItem.contentMarkdown
          : "";
    if (!title.trim() && !contentMarkdown.trim()) return;
    candidates.push({
      id: `qc-queue:${index}`,
      ownerKey: identity.ownerKey,
      origin: "local_standalone",
      derivedFromServerReplica: false,
      serverEntityId: null,
      containsCredentials: false,
      containsAttachments: false,
      title,
      contentMarkdown,
      updatedAt: readIsoTimestamp(rawItem.queuedAt),
    });
  });
}

function collectStorageKeyDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  seenDraftKeys: Set<string>,
): readonly RevocationDraftCandidate[] {
  if (key.startsWith(NEW_DOC_DRAFT_PREFIX)) {
    const candidate = readNewDocDraftCandidate(storage, key, identity, seenDraftKeys);
    return candidate ? [candidate] : [];
  }
  if (key === QC_DRAFT_STORAGE_KEY) {
    const candidate = readQuickCaptureDraftCandidate(storage, key, identity);
    return candidate ? [candidate] : [];
  }
  if (key.startsWith(DOC_EMERGENCY_DRAFT_PREFIX)) {
    return [readEmergencyDraftCandidate(storage, key, identity, DOC_EMERGENCY_DRAFT_PREFIX)];
  }
  if (key.startsWith(OUTLINE_EMERGENCY_OPS_PREFIX)) {
    return [readEmergencyDraftCandidate(storage, key, identity, OUTLINE_EMERGENCY_OPS_PREFIX)];
  }
  if (key.startsWith(DOC_EMERGENCY_CONFLICT_PREFIX)) {
    const candidate = readConflictMarkerCandidate(storage, key, identity);
    return candidate ? [candidate] : [];
  }
  if (key.startsWith(QC_OFFLINE_QUEUE_PREFIX)) {
    const queued: RevocationDraftCandidate[] = [];
    collectQcQueueDraftCandidates(storage, key, identity, queued);
    return queued;
  }
  if (key.startsWith(INBOX_BINDING_PREFIX)) {
    return [
      {
        id: `att:${key}`,
        ownerKey: identity.ownerKey,
        origin: "cached_attachment",
        derivedFromServerReplica: true,
        containsCredentials: false,
        containsAttachments: true,
        title: key,
        contentMarkdown: "",
        updatedAt: new Date().toISOString(),
      },
    ];
  }
  return [];
}

export function collectWebRevocationDraftCandidates(
  identity: SessionIdentity,
): RevocationDraftCandidate[] {
  if (typeof window === "undefined") return [];
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch (error) {
    console.warn("[web-session-fence] unable to collect revocation drafts", error);
    return [];
  }

  const candidates: RevocationDraftCandidate[] = [];
  const seenDraftKeys = new Set<string>();
  collectOfflineQueueDraftCandidates(candidates, seenDraftKeys);

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    candidates.push(...collectStorageKeyDraftCandidate(storage, key, identity, seenDraftKeys));
  }
  return candidates;
}

